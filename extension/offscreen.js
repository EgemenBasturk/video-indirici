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
  const audioGroups = new Set();
  let variant, key = null, sequence = 0n;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-MEDIA:")) {
      const fields = attributes(line);
      if (fields.TYPE === "AUDIO" && fields.URI && fields["GROUP-ID"]) audioGroups.add(fields["GROUP-ID"]);
    } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const fields = attributes(line);
      variant = { audioGroup: fields.AUDIO, bandwidth: Number(fields.BANDWIDTH) || 0, resolution: fields.RESOLUTION ?? null, codecs: fields.CODECS ?? null };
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
  // Ses grubu tanımı varyant satırından sonra da gelebilir.
  for (const v of variants) v.hasSeparateAudio = audioGroups.has(v.audioGroup);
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
    const chosen = parsed.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (chosen.hasSeparateAudio) throw Error("Ayrı ses kanallı yayın henüz desteklenmiyor");
    url = chosen.url;
  }
  if (!segments.length) throw Error("Listede parça bulunamadı.");
  await prepare(segments.flatMap(s => s.key ? [s.url, s.key.url] : [s.url]));
  const total = segments.length;
  await send("progress", { done: 0, total });
  const keys = new Map();
  async function load(index) {
    const segment = segments[index];
    let key;
    if (segment.key) {
      const address = segment.key.url;
      // Aynı anahtarı bekleyen altı iş tek bir isteği paylaşır.
      if (!keys.has(address)) keys.set(address, request(address, signal).then(r => importKey(r.data)));
      key = await keys.get(address);
    }
    const { data } = await request(segment.url, signal);
    const bytes = stripFakeHeader(key ? await decrypt(data, key, segment) : data);
    const prefix = new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength));
    if (["ftyp", "styp", "moof", "sidx"].includes(String.fromCharCode(...prefix.slice(4)))) {
      throw Error("fMP4 desteklenmiyor.");
    }
    return bytes;
  }

  // Yalnızca altı parça önden başlar. İlk istek yavaşsa diğer yüzlerce
  // parçanın bellekte birikmesini engellerken ağ paralelliğini koruyoruz.
  const parts = [];
  function schedule(index) {
    if (index < total) {
      // Sırası gelmeden reddedilen Promise yakalanmamış hata üretmesin.
      parts[index] = load(index).then(bytes => ({ bytes }), error => ({ error }));
    }
  }
  for (let i = 0; i < 6; i++) schedule(i);
  const output = createOutput(load);
  try {
    for (let i = 0; i < total; i++) {
      const { bytes, error } = await parts[i];
      parts[i] = null;
      if (error) throw error;
      signal.throwIfAborted();
      schedule(i + 6);
      await output.append(bytes, i);
      await send("progress", { done: i + 1, total });
    }
    signal.throwIfAborted();
    return output.blob();
  } finally {
    await output.dispose();
  }
}

// Bazı kaynaklar her TS başında zaman damgasını sıfırlar. mux.js 6.3'ün
// ürettiği her izde tfdt (başlangıç) = önceki başlangıç + trun süreleri.
// Ses ve görüntü farklı saatler kullanır. İlk göreli farkı ve karelerin
// sunum sırasını korumak için her izi kendi biriminde ilerletiyoruz.
function joinTimeline(data, ends, findBox) {
  const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const traf of findBox(data, ["moof", "traf"])) {
    const track = view(findBox(traf, ["tfhd"])[0]).getUint32(4);
    const time = view(findBox(traf, ["tfdt"])[0]);
    if (time.getUint8(0) !== 1) throw Error("Beklenmeyen MP4 zaman biçimi.");
    const start = ends.get(track) ?? time.getBigUint64(4);
    time.setBigUint64(4, start);
    let duration = 0;
    for (const bytes of findBox(traf, ["trun"])) {
      const run = view(bytes);
      const flags = run.getUint32(0) & 0xffffff;
      // mux.js ses için süre/boyut, video için ayrıca bayrak ve PTS farkı yazar.
      if (flags !== 0x301 && flags !== 0xf01) throw Error("Beklenmeyen MP4 örnek biçimi.");
      const stride = flags === 0x301 ? 8 : 16;
      for (let n = 0; n < run.getUint32(4); n++) duration += run.getUint32(12 + n * stride);
    }
    if (!duration) throw Error("Boş MP4 izi.");
    ends.set(track, start + BigInt(duration));
  }
}

// Ağ ve Chrome API'lerinden bağımsız dönüştürücü. Aynı örnek bütün
// parçaları sırayla işler, iz tanımlarını yalnızca ilkinde yazar.
function createMp4Writer(mp4) {
  const mux = new mp4.Transmuxer({ remux: true, keepOriginalTimestamps: false });
  const chunks = [], ends = new Map();
  let signature;
  mux.on("data", part => {
    const tracks = mp4.probe.tracks(part.initSegment);
    const current = JSON.stringify(tracks);
    if (!tracks.some(t => t.type === "video") || !tracks.some(t => t.type === "audio") ||
        (signature && signature !== current)) throw Error("Ses veya görüntü izi eksik ya da değişti.");
    if (!signature) chunks.push(new Blob([part.initSegment]));
    signature = current;
    joinTimeline(part.data, ends, mp4.probe.findBox);
    // Küçük Blob'lar finalde tüm baytların yeniden kopyalanmasını önler.
    chunks.push(new Blob([part.data]));
  });
  return {
    append(bytes) {
      const before = chunks.length;
      mux.push(new Uint8Array(bytes));
      mux.flush();
      if (chunks.length === before) throw Error("MP4 parçası üretilemedi.");
    },
    blob: () => new Blob(chunks, { type: "video/mp4" }),
    dispose() { mux.dispose(); chunks.length = 0; }
  };
}

// İlk üç parçada hata olursa özgün TS verisi hâlâ elimizde. Daha sonra
// RAM'de ikinci bir film tutmamak için geçici OPFS dosyasına geçiyoruz.
function createOutput(reload) {
  let writer, file, stream, fallback = false;
  const ts = [];
  async function discardBackup() {
    if (stream) await stream.abort().catch(() => {});
    stream = file = null;
  }
  async function backup(bytes, index) {
    if (index < 2) return;
    try {
      if (index === 2) {
        const root = await navigator.storage.getDirectory();
        file = await root.getFileHandle("hls-backup.ts", { create: true });
        stream = await file.createWritable();
        for (const first of ts) await stream.write(first);
      } else if (stream) {
        await stream.write(bytes);
      }
    } catch {
      // Disk kotası dolsa bile MP4 dönüşümünü kesmeyelim.
      await discardBackup();
    } finally {
      ts.length = 0;
    }
  }
  async function recover(index) {
    if (index < 3) return;
    if (stream) {
      try {
        await stream.close();
        stream = null;
        ts.push(await file.getFile());
        return;
      } catch {
        await discardBackup();
      }
    }
    // Geçici disk kullanılamadıysa yalnızca bırakılmış parçaları tekrar al.
    for (let i = 0; i < index; i++) ts.push(new Blob([await reload(i)]));
  }
  return {
    async append(bytes, index) {
      if (fallback) {
        ts.push(new Blob([bytes]));
        return;
      }
      if (index < 3) ts.push(new Blob([bytes]));
      try {
        writer ??= createMp4Writer(muxjs.mp4);
        writer.append(bytes);
      } catch (error) {
        writer?.dispose();
        writer = null;
        fallback = true;
        await recover(index);
        if (index >= 3) ts.push(new Blob([bytes]));
        return;
      }
      await backup(bytes, index);
    },
    blob: () => fallback ? new Blob(ts, { type: "video/mp2t" }) : writer.blob(),
    async dispose() {
      writer?.dispose();
      await discardBackup();
    }
  };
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
    .then(blob => send("save", { blob: URL.createObjectURL(blob), mime: blob.type }))
    .catch(error => {
      controller.abort();
      return send("failure", { error: error.message }).catch(() => {});
    });
});
