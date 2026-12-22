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
  const variants = [], segments = [], renditions = [], subtitles = [];
  const audioGroups = new Map();
  let map = null, rangeText = null;
  function range(text, url, previous) {
    if (!text) return null;
    const match = /^(\d+)(?:@(\d+))?$/.exec(text);
    if (!match) throw Error("Geçersiz bayt aralığı.");
    const start = match[2] !== undefined ? Number(match[2]) :
      previous?.url === url && previous.range ? previous.range.end + 1 : NaN;
    const end = start + Number(match[1]) - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) throw Error("Geçersiz bayt konumu.");
    return {start, end};
  }
  let variant, key = null, sequence = 0n;
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("#EXT-X-MEDIA:")) {
      const fields = attributes(line);
      if (fields.URI && ["AUDIO","SUBTITLES"].includes(fields.TYPE)) {
        renditions.push(resolveUrl(fields.URI, base));
      }
      if (fields.TYPE === "SUBTITLES" && fields.URI) {
        const url = resolveUrl(fields.URI,base);
        if (!subtitles.some(sub => sub.url === url)) subtitles.push({
          id:"s"+(subtitles.length+1), url, lang:fields.LANGUAGE || null,
          name:fields.NAME || fields.LANGUAGE || "", source:"hls",format:"vtt",isDefault:fields.DEFAULT === "YES"
        });
      }
      if (fields.TYPE === "AUDIO" && fields.URI && fields["GROUP-ID"]) {
        const group = fields["GROUP-ID"];
        if (!audioGroups.has(group) || fields.DEFAULT === "YES") {
          audioGroups.set(group,{ url:resolveUrl(fields.URI,base), name:fields.NAME, language:fields.LANGUAGE ?? null });
        }
      }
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
      const fields = attributes(line);
      const url = resolveUrl(fields.URI, base);
      if (key && !key.iv) throw Error("Şifreli MAP için IV gerekli.");
      map = { url, range: range(fields.BYTERANGE, url, map), key };
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      rangeText = line.split(":")[1];
    } else if (!line.startsWith("#")) {
      const url = resolveUrl(line, base);
      if (variant) {
        variants.push({ ...variant, url });
        variant = null;
      } else {
        if (!map && /\.(m4s|mp4|cmfv|cmfa)$/i.test(new URL(url).pathname)) {
          throw Error("fMP4 desteklenmiyor.");
        }
        segments.push({ url, key, map, range:range(rangeText,url,segments.at(-1)), sequence: sequence++ });
        rangeText = null;
      }
    }
  }
  // Ses grubu tanımı varyant satırından sonra da gelebilir.
  for (const v of variants) {
    v.audio = audioGroups.get(v.audioGroup);
    v.hasSeparateAudio = Boolean(v.audio);
  }
  return { variants, segments, renditions, subtitles };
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
async function request(url, signal, playlist = false, range = null) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    signal.throwIfAborted();
    const controller = new AbortController();
    let timer;
    function reset() {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(Error("30 saniyedir veri gelmiyor.")), 30000);
    }
    reset();
    try {
      const response = await fetch(url, { headers:range ? {Range:"bytes="+range.start+"-"+range.end} : {}, signal: AbortSignal.any([signal, controller.signal]) });
      if (!response.ok) throw Error("HTTP " + response.status);
      if (!response.body) throw Error("Boş yanıt");
      // Başlıklardan sonra toplam süreyi değil baytlar arasındaki beklemeyi ölç.
      reset();
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value.byteLength) continue;
        reset();
        chunks.push(value);
        length += value.byteLength;
      }
      clearTimeout(timer);
      if (!length) throw Error("Boş yanıt");
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const part of chunks) {
        bytes.set(part, at);
        at += part.length;
      }
      let body = bytes;
      if (range) {
        if (response.status === 200) body = bytes.slice(range.start, range.end + 1);
        else if (!response.headers.get("content-range")?.startsWith("bytes " + range.start + "-" + range.end + "/")) throw Error("Yanlış Range yanıtı.");
        if (body.length !== range.end-range.start+1) throw Error("Eksik Range yanıtı.");
      }
      const data = playlist ? new TextDecoder().decode(body) : body.buffer;
      return { data, base: response.url || url };
    } catch (error) {
      controller.abort();
      signal.throwIfAborted();
      if (attempt === 3) throw Error("3 deneme başarısız. " + error.message);
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 300 * attempt));
  }
}

async function assemble(url, signal, send, candidates = [], reportTrack = () => {}, reportOrigin = () => {}) {
  let segments, audio;
  // Her yeni sunucu için başlık kuralı hazır olmadan fetch başlatma.
  const prepare = urls => send("hosts", { hosts: [...new Set(urls.map(u => new URL(u).hostname))] });
  // Ana listenin analizi yetişmediyse doğrudan seçilen kalite URL'si
  // ses grubunu söylemez. Sekmedeki olası ana listeleri önceden denetle.
  for (const candidate of candidates) {
    await prepare([candidate]);
    const { data, base } = await request(candidate, signal, true);
    if (!data.includes("#EXT-X-STREAM-INF:")) continue;
    const options = parsePlaylist(data, base).variants;
    const selected = options.find(v => v.url === url);
    if (selected) audio = selected.audio;
    if (selected) break;
  }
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
    audio = chosen.audio || audio;
    url = chosen.url;
  }
  if (audio || segments.some(s => s.map)) {
    const lists = [segments];
    if (audio) {
      await prepare([audio.url]);
      const list = await request(audio.url,signal,true);
      lists.push(parsePlaylist(list.data,list.base).segments);
    }
    return assembleTracks(lists, signal, prepare, send);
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
      if (!keys.has(address)) {
        const pending = request(address, signal).then(r => importKey(r.data));
        keys.set(address, pending);
        pending.catch(() => keys.delete(address));
      }
      key = await keys.get(address);
    }
    const { data } = await request(segment.url, signal, false, segment.range);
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
  const output = createOutput(load, async done => {
    await send("progress", { done, total, recovering: true });
    // Kurtarma havuzunu açmadan önce önden başlayan isteklerin bitmesini bekle.
    if (done === 0) await Promise.all(parts.slice(-6));
  });
  try {
    for (let i = 0; i < total; i++) {
      const { bytes, error } = await parts[i];
      parts[i] = null;
      if (error) throw error;
      signal.throwIfAborted();
      if (i === 0 && typeof muxjs !== "undefined") {
        // Klasik MP4 sıfırdan başlar. WebVTT haritası ise kaynak TS saatini kullanır.
        const origin = tsPresentationOrigin(bytes);
        if (origin != null) reportOrigin(origin);
      }
      schedule(i + 6);
      await output.append(bytes);
      await send("progress", { done: i + 1, total });
    }
    signal.throwIfAborted();
    const blob = await output.blob();
    reportTrack(output.singleTrack());
    return blob;
  } finally {
    await output.dispose();
  }
}

function tsPresentationOrigin(bytes) {
  try {
    const timing = muxjs.mp2t.tools.inspect(new Uint8Array(bytes));
    const starts = [timing?.video?.[0]?.pts,timing?.audio?.[0]?.pts].filter(Number.isFinite);
    return starts.length ? Math.min(...starts) : null;
  } catch { return null; }
}

// Yalnızca küçük fragman başlıkları ve Blob dilimleri saklanır.
// Zaman çizelgesini defragMp4 her izin gerçek örnek sürelerinden kurar.
async function assembleTracks(lists, signal, prepare, send) {
  const total = lists.reduce((n,list) => n + list.length,0);
  let done = 0;
  const sources = [];
  const keys = new Map();
  async function read(item) {
    const {data} = await request(item.url, signal, false, item.range);
    if (!item.key) return data;
    if (!keys.has(item.key.url)) keys.set(item.key.url, request(item.key.url, signal)
      .then(r => importKey(r.data)).catch(error => { keys.delete(item.key.url); throw error; }));
    return decrypt(data, await keys.get(item.key.url), item);
  }
  await send("progress",{done,total});
  for (const list of lists) {
    if (!list.length) throw Error("Boş medya listesi.");
    await prepare(list.flatMap(s => [s.url,s.key?.url,s.map?.url,s.map?.key?.url].filter(Boolean)));
    const map = list[0].map;
    const writer = map ? null : createMp4Writer(muxjs.mp4);
    try {
      const source = map ? {init:new Uint8Array(await read(map)), fragments:[]} : null;
      for (let i=0; i<list.length; i+=6) {
        const batch = list.slice(i,i+6);
        for (const s of batch) {
          if (JSON.stringify(s.map) !== JSON.stringify(map)) throw Error("Yayın içinde init segmenti değişti.");
        }
        for (const data of await Promise.all(batch.map(read))) {
          if (source) source.fragments.push(compactFragment(new Uint8Array(data)));
          else writer.append(stripFakeHeader(data));
          await send("progress",{done:++done,total});
        }
      }
      sources.push(source || writer.source());
    } finally { writer?.dispose(); }
  }
  return defragMp4(sources[0].init,sources[0].fragments,sources.slice(1));
}

function createMp4Writer(mp4) {
  const mux = new mp4.Transmuxer({ remux: true, keepOriginalTimestamps: false });
  const fragments = [];
  let signature, init, singleTrack;
  mux.on("data", part => {
    const tracks = mp4.probe.tracks(part.initSegment);
    const current = JSON.stringify(tracks);
    if (!tracks.length || (signature && signature !== current)) throw Error("Yayın izleri değişti.");
    if (!signature) {
      init = part.initSegment;
      signature = current;
      singleTrack = tracks.length === 1 ? tracks[0].type : null;
    }
    fragments.push(compactFragment(part.data));
  });
  return {
    append(bytes) {
      const before = fragments.length;
      mux.push(new Uint8Array(bytes));
      mux.flush();
      if (fragments.length === before) throw Error("MP4 parçası üretilemedi.");
    },
    source: () => ({init, fragments:fragments.slice()}),
    singleTrack: () => singleTrack,
    blob: () => defragMp4(init, fragments),
    dispose() { mux.dispose(); fragments.length = 0; }
  };
}

// Normal yolda tüm yayını diske ikinci kez yazmayız. İlk üç parçadan
// sonra bir hata olursa bırakılan TS verilerini sıralı olarak geri alırız.
function createOutput(reload, progress = async () => {}) {
  let writer, fallback = false, count = 0;
  const ts = [];
  async function recover() {
    writer?.dispose();
    writer = null;
    fallback = true;
    if (count < 3) return;
    await progress(0);
    // Her grubu birlikte beklemek hata halinde sahipsiz Promise bırakmaz.
    for (let i = 0; i < count; i += 6) {
      const group = Array.from({ length: Math.min(6, count - i) }, (_, j) => reload(i + j));
      const parts = await Promise.all(group);
      for (const bytes of parts) ts.push(new Blob([bytes]));
      await progress(ts.length);
    }
  }
  return {
    async append(bytes) {
      if (!fallback) {
        try {
          writer ??= createMp4Writer(muxjs.mp4);
          writer.append(bytes);
        } catch {
          await recover();
        }
      }
      if (fallback || count < 2) ts.push(new Blob([bytes]));
      else if (count === 2) ts.length = 0;
      count++;
    },
    singleTrack: () => writer?.singleTrack(),
    async blob() {
      if (!fallback) {
        try {
          return writer.blob();
        } catch {
          // Son tablo hazırlanırken de bozuk bir trun görülebilir.
          await recover();
        }
      }
      return new Blob(ts, { type: "video/mp2t" });
    },
    dispose() { writer?.dispose(); }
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
  let singleTrack, basePts = 0;
  assemble(message.url, controller.signal, send, message.candidates, type => { singleTrack = type; }, pts => { basePts = pts; })
    .then(blob => send("save", { blob: URL.createObjectURL(blob), mime: blob.type, singleTrack, basePts }))
    .catch(error => {
      controller.abort();
      return send("failure", { error: error.message }).catch(() => {});
    });
});

// Alt yazı dosyaları küçük olduğundan Blob'u data URL olarak aktarıyoruz.
// Böylece dosya kaydı offscreen belgesinin ömrüne bağlı kalmaz.
async function subtitleBlob(sub, prepare, signal, basePts = 0) {
  async function read(url, playlist = false, range = null) {
    await prepare([new URL(url).hostname]);
    return request(url, signal, playlist, range);
  }
  let text;
  if (sub.source === "hls") {
    const list = await read(sub.url,true);
    const {segments} = parsePlaylist(list.data,list.base);
    if (!segments.length) throw Error("Listede parça bulunamadı.");
    const pieces = [];
    for (const segment of segments) {
      let {data} = await read(segment.url,false,segment.range);
      if (segment.key) {
        const raw = await read(segment.key.url);
        data = await decrypt(data,await importKey(raw.data),segment);
      }
      pieces.push(decodeText(new Uint8Array(data)));
    }
    text = mergeHlsVtt(pieces,{basePts});
  } else {
    text = decodeText(new Uint8Array((await read(sub.url)).data));
  }
  const srt = toSrt(text,{format:sub.format});
  const original = new URL(sub.url).pathname.match(/\.(ass|ssa|ttml|dfxp|vtt|srt)$/i)?.[1].toLowerCase();
  // "text/plain" verilirse Chrome (özellikle macOS) uzantıyı .txt yapar ve
  // oynatıcılar altyazıyı tanımaz. octet-stream'de verdiğimiz ad (.srt/.ass) korunur.
  // SRT'nin başına UTF-8 BOM: bazı oynatıcılar (eski VLC/Windows) Türkçe harfleri ancak böyle doğru okur.
  return {blob:new Blob(srt == null ? [text] : ["\uFEFF", srt],{type:"application/octet-stream"}),
    extension:srt == null ? original || sub.format || "txt" : "srt"};
}

chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (message.target !== "subtitleOffscreen" || sender.id !== chrome.runtime.id) return;
  const prepare = async hosts => {
    const result = await chrome.runtime.sendMessage({action:"subtitleHosts",hosts});
    if (!result?.ok) throw Error(result?.error || "İndirme durduruldu.");
  };
  subtitleBlob(message.subtitle,prepare,new AbortController().signal,message.basePts).then(async ({blob,extension}) => {
    const reader = new FileReader();
    const data = new Promise((resolve,reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
    });
    reader.readAsDataURL(blob);
    reply({ok:true,url:await data,extension});
  }).catch(error => reply({ok:false,error:error.message}));
  return true;
});
