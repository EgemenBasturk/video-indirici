// CODECS ve URI gibi tırnaklı alanların içinde de virgül olabilir.
function attributes(line) {
  const fields = {};
  for (const match of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    fields[match[1]] = match[2].replace(/^"|"$/g, "");
  }
  return fields;
}

function resolveUrl(path, base) {
  if (!path) throw Error("Listede adres eksik.");
  const url = new URL(path, base);
  if (!/^https?:$/.test(url.protocol)) throw Error("Adres türü desteklenmiyor.");
  return url.href;
}

// Ayrıştırma ağdan bağımsız. Kalite seçimi eklendiğinde variants doğrudan
// popup'a gönderilebilir. Anahtar bilgileri ise bu belgede kalır.
function parsePlaylist(text, base) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim());
  if (lines.shift() !== "#EXTM3U") throw Error("Geçerli bir M3U8 listesi bulunamadı.");
  const variants = [], segments = [];
  let variant, key = null, sequence = 0n;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const fields = attributes(line);
      variant = { bandwidth: Number(fields.BANDWIDTH) || 0, resolution: fields.RESOLUTION ?? null, codecs: fields.CODECS ?? null };
    } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      sequence = BigInt(line.split(":")[1]);
    } else if (/^#EXT-X-(SESSION-)?KEY:/.test(line)) {
      const fields = attributes(line);
      if ((fields.KEYFORMAT && fields.KEYFORMAT !== "identity") ||
          !["NONE", "AES-128"].includes(fields.METHOD)) {
        throw Error("SAMPLE-AES veya DRM korumalı yayın desteklenmiyor.");
      }
      // SESSION-KEY yalnızca ön yükleme ipucudur. Her medya listesi
      // kendi anahtarını belirler. NONE şifrelemeyi sonlandırır.
      if (line.startsWith("#EXT-X-KEY:")) {
        key = fields.METHOD === "NONE" ? null : { url: resolveUrl(fields.URI, base), iv: fields.IV };
      }
    } else if (line.startsWith("#EXT-X-MAP:")) {
      throw Error("EXT-X-MAP / fMP4 desteklenmiyor.");
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      throw Error("Bayt aralıklı yayın desteklenmiyor.");
    } else if (!line.startsWith("#")) {
      const url = resolveUrl(line, base);
      if (variant) {
        variants.push({ ...variant, url });
        variant = null;
      } else {
        if (/\.(m4s|mp4|cmfv|cmfa)$/i.test(new URL(url).pathname)) {
          throw Error("fMP4 desteklenmiyor.");
        }
        segments.push({ url, key, sequence: sequence++ });
      }
    }
  }
  return { variants, segments };
}

// HLS'te açık IV yoksa medya sıra numarası 16 bayta soldan sıfırla
// tamamlanır. BigInt, uzun sıra numaralarında basamak kaybını önler.
function makeIv(value, sequence) {
  const hex = value ?? "0x" + sequence.toString(16);
  if (!/^0x[0-9a-f]{1,32}$/i.test(hex)) throw Error("Geçersiz AES IV değeri.");
  return Uint8Array.from(hex.slice(2).padStart(32, "0").match(/../g), pair => parseInt(pair, 16));
}

async function importKey(bytes) {
  if (bytes.byteLength !== 16) throw Error("AES-128 anahtarı 16 bayt olmalı.");
  return crypto.subtle.importKey("raw", bytes, "AES-CBC", false, ["decrypt"]);
}

function decrypt(bytes, key, segment) {
  const iv = makeIv(segment.key.iv, segment.sequence);
  return crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, bytes);
}

// Bazı dizi siteleri parçaları resim gibi gösterir: TS verisinin önüne
// sahte bir PNG/JPG başlığı ekler. TS paketleri 188 baytlıktır ve her biri
// 0x47 baytıyla başlar. Art arda üç paket başı bulunan ilk yerden keseriz.
function stripFakeHeader(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x47 || bytes.length < 188 * 3) return buffer;
  const limit = Math.min(bytes.length - 188 * 2, 64 * 1024);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
      return buffer.slice(i);
    }
  }
  return buffer; // TS imzası yok: olduğu gibi bırak, aşağıdaki fMP4 kontrolü karar versin.
}

// Zaman aşımı yalnızca o denemeyi keser. Kullanıcı iptali bütün havuzu keser.
async function request(url, signal, playlist = false) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
      });
      if (!response.ok) throw Error("HTTP " + response.status);
      const data = playlist ? await response.text() : await response.arrayBuffer();
      if (!(playlist ? data.length : data.byteLength)) throw Error("Boş yanıt");
      return { data, base: response.url || url };
    } catch (error) {
      signal.throwIfAborted();
      if (attempt === 3) throw Error("3 deneme başarısız. " + error.message);
      await new Promise(resolve => setTimeout(resolve, 300 * attempt));
    }
  }
}

async function assemble(url, signal, send) {
  let segments;
  // Her yeni sunucu için başlık kuralı hazır olmadan fetch başlatma.
  const prepare = urls => send("hosts", { hosts: [...new Set(urls.map(u => new URL(u).hostname))] });
  const visited = new Set();
  for (;;) {
    if (visited.has(url) || visited.size >= 8) throw Error("Geçersiz liste zinciri.");
    visited.add(url);
    await prepare([url]);
    const { data, base } = await request(url, signal, true);
    const parsed = parsePlaylist(data, base);
    if (!parsed.variants.length) {
      segments = parsed.segments;
      break;
    }
    url = parsed.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0].url;
  }
  if (!segments.length) throw Error("Listede parça bulunamadı.");
  await prepare(segments.flatMap(s => s.key ? [s.url, s.key.url] : [s.url]));
  const total = segments.length;
  await send("progress", { done: 0, total });
  const parts = new Array(total);
  const keys = new Map();
  let next = 0, done = 0;
  async function worker() {
    while (next < total) {
      signal.throwIfAborted();
      // İlk await öncesinde sıra alarak aynı parçanın iki kez alınmasını önle.
      const index = next++;
      const segment = segments[index];
      let key;
      if (segment.key) {
        const address = segment.key.url;
        // Aynı anahtarı bekleyen altı iş tek bir isteği paylaşır.
        if (!keys.has(address)) keys.set(address, request(address, signal).then(r => importKey(r.data)));
        key = await keys.get(address);
      }
      const { data } = await request(segment.url, signal);
      parts[index] = stripFakeHeader(key ? await decrypt(data, key, segment) : data);
      // Bazı CDN adreslerinde uzantı yok. MP4 kutu imzasını çözme
      // sonrasında kontrol et ki hatalı bir .ts dosyası kaydedilmesin.
      const prefix = new Uint8Array(parts[index], 0, Math.min(8, parts[index].byteLength));
      if (["ftyp", "styp", "moof", "sidx"].includes(String.fromCharCode(...prefix.slice(4)))) {
        throw Error("fMP4 desteklenmiyor.");
      }
      await send("progress", { done: ++done, total });
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, total) }, worker));
  signal.throwIfAborted();
  // Tamamlanma sırası değişse de Blob daima liste sırasındadır.
  return new Blob(parts, { type: "video/mp2t" });
}

let active;
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== "offscreen" || sender.id !== chrome.runtime.id) return;
  if (message.action === "stop") {
    active?.abort();
    reply(true);
    return;
  }
  if (message.action !== "start") return;
  const controller = active = new AbortController();
  const send = async (action, fields = {}) => {
    const result = await chrome.runtime.sendMessage({ target: "hls", id: message.id, action, ...fields });
    if (!result?.ok) throw Error(result?.error || "İndirme durduruldu.");
  };
  // Mesaj kanalını tüm indirme boyunca açık tutmak yerine hemen yanıtla.
  reply(true);
  assemble(message.url, controller.signal, send)
    .then(blob => send("save", { blob: URL.createObjectURL(blob) }))
    .catch(error => {
      controller.abort();
      return send("failure", { error: error.message }).catch(() => {});
    });
});
