// Süreyi önizlemeden önce hesaplıyoruz. Örneğin desteklenmeyen fMP4
// parçaları yüzünden kare alınamasa da süre ve tahminler kullanılabilir.
function mediaDuration(text) {
  let seconds = 0;
  for (const match of text.matchAll(/^\s*#EXTINF:\s*(\d+(?:\.\d+)?)(?=\s*,|\s*$)/gm)) {
    seconds += Number(match[1]);
  }
  return seconds || null;
}

function variantList(variants, duration) {
  return variants.map(({ url, bandwidth, resolution, codecs, hasSeparateAudio, audio }) => ({
    ...(hasSeparateAudio ? { hasSeparateAudio: true, audio:{name:audio.name,language:audio.language} } : {}),
    url, bandwidth, resolution,
    height: Number(resolution?.split(/x/i)[1]) || null, codecs,
    estSize: duration && bandwidth ? Math.round(bandwidth * duration / 8) : null
  })).sort((a, b) => b.bandwidth - a.bandwidth);
}

// Her analiz kendi kuralıyla yalnızca o an gereken sunuculara erişir.
async function readMedia(message, url, signal, playlist = false, range = null) {
  signal.throwIfAborted();
  const result = await chrome.runtime.sendMessage({
    action: "analysisHosts", id: message.id, host: new URL(url).hostname
  });
  if (!result?.ok) throw Error(result?.error || "Analiz oturumu kapandı.");
  return request(url, signal, playlist, range);
}

// Önizleme sonradan başarısız olsa da ayrıştırılan bağlantıları koru.
function inspectPlaylist(list, meta) {
  const parsed = parsePlaylist(list.data, list.base);
  const parts = new Set(meta.partUrls);
  for (const segment of parsed.segments) {
    parts.add(segment.url);
    if (segment.map) parts.add(segment.map.url);
  }
  meta.partUrls = [...parts];
  if (parsed.subtitles.length) meta.subtitles = parsed.subtitles;
  if (parsed.renditions.length) meta.renditions = parsed.renditions;
  return parsed;
}

async function previewSegment(message, meta, signal) {
  let list = await readMedia(message, message.url, signal, true);
  meta.duration = mediaDuration(list.data);
  let parsed = inspectPlaylist(list, meta);
  if (parsed.variants.length) {
    meta.isMaster = true;
    const audio = parsed.variants.find(v => v.audio)?.audio;
    if (audio) meta.audio = {name:audio.name, language:audio.language};
    meta.hasSeparateAudio = parsed.variants.some(v => v.hasSeparateAudio);
    meta.variants = variantList(parsed.variants, null);
    // Altyazı listelerinin parça adreslerini öğrenerek tek tek VTT
    // dosyalarının popup içinde bağımsız seçeneklere dönüşmesini önle.
    for (const sub of parsed.subtitles) {
      try {
        const listing = await readMedia(message,sub.url,signal,true);
        inspectPlaylist(listing,meta);
      } catch { signal.throwIfAborted(); }
    }
    // Küçük varyantın süresi diğer kaliteler için de yaklaşık aynıdır.
    list = await readMedia(message, meta.variants.at(-1).url, signal, true);
    meta.duration = mediaDuration(list.data);
    meta.variants = variantList(parsed.variants, meta.duration);
    parsed = inspectPlaylist(list, meta);
  }
  const segment = parsed.segments[Math.floor(parsed.segments.length / 2)];
  if (!segment) throw Error("Önizleme için parça bulunamadı.");
  async function load(item) {
    const {data} = await readMedia(message,item.url,signal,false,item.range);
    if (!item.key) return data;
    const raw = await readMedia(message,item.key.url,signal);
    return decrypt(data,await importKey(raw.data),item);
  }
  const data = await load(segment);
  if (segment.map) {
    const init = new Uint8Array(await load(segment.map));
    const tracks = muxjs.mp4.probe.tracks(init);
    if (tracks.length && tracks.every(t => t.type === "audio")) return {audioOnly:true};
    return {codec:tracks.map(t => t.codec).join(","), chunks:[init,new Uint8Array(data)]};
  }
  return stripFakeHeader(data);
}

// Ses önizlemede kullanılmıyor. Sadece görüntü izini seçerek tarayıcıya
// gerçek AVC profilini bildirebiliriz. Yeniden kodlama yapılmaz.
function transmux(bytes) {
  const mux = new muxjs.mp4.Transmuxer({ remux: false });
  const chunks = [];
  let codec, hasAudio = false;
  mux.on("data", part => {
    if (part.type === "audio") hasAudio = true;
    if (part.type !== "video") return;
    if (!codec) {
      codec = muxjs.mp4.probe.tracks(part.initSegment)[0].codec;
      chunks.push(part.initSegment);
    }
    chunks.push(part.data);
  });
  try {
    mux.push(new Uint8Array(bytes));
    mux.flush();
    if (!codec && hasAudio) return {audioOnly:true};
    if (!codec) throw Error("Parçada görüntü izi bulunamadı.");
    return { codec, chunks };
  } finally {
    mux.dispose();
  }
}

function waitEvent(target, name, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function finish(event) {
      target.removeEventListener(name, finish);
      target.removeEventListener("error", finish);
      signal.removeEventListener("abort", finish);
      if (event.type === name) resolve();
      else reject(signal.reason || Error("Video açılamadı veya kodek desteklenmiyor."));
    }
    target.addEventListener(name, finish);
    target.addEventListener("error", finish);
    signal.addEventListener("abort", finish);
  });
}

async function capture(message, meta, signal) {
  const video = document.createElement("video");
  video.hidden = video.muted = true;
  video.preload = "metadata";
  document.body.append(video);
  let objectUrl;
  try {
    if (message.type === "hls") {
      const bytes = await previewSegment(message, meta, signal);
      signal.throwIfAborted();
      const preview = bytes.chunks || bytes.audioOnly ? bytes : transmux(bytes);
      if (preview.audioOnly) {
        meta.kind = "audio";
        meta.thumb = null;
        return;
      }
      const {codec, chunks} = preview;
      const source = new MediaSource();
      objectUrl = URL.createObjectURL(source);
      video.src = objectUrl;
      await waitEvent(source, "sourceopen", signal);
      const buffer = source.addSourceBuffer('video/mp4; codecs="' + codec + '"');
      for (const chunk of chunks) {
        buffer.appendBuffer(chunk);
        await waitEvent(buffer, "updateend", signal);
      }
      source.endOfStream();
    } else {
      video.src = message.url;
    }
    if (video.readyState < 1) await waitEvent(video, "loadedmetadata", signal);
    if (!objectUrl && Number.isFinite(video.duration)) meta.duration = video.duration;
    meta.width = video.videoWidth || null;
    meta.height = video.videoHeight || null;
    // TS parçası sıfırdan başlamayabilir. Tamponun içindeki ilk birkaç
    // kareyi geçerek siyah açılış karesine denk gelme olasılığını azalt.
    if (objectUrl) {
      if (!video.buffered.length) throw Error("Oynatılabilir kare bulunamadı.");
      const start = video.buffered.start(0);
      video.currentTime = start + Math.min(0.25, (video.buffered.end(0) - start) / 2);
      // play() beklerken de süre dolabilir. Abort ile videoyu durdurmak
      // bekleyen oynatma isteğini reddeder ve finally kaynakları bırakır.
      signal.throwIfAborted();
      signal.addEventListener("abort", () => video.pause(), { once: true });
      await video.play();
      video.pause();
    } else if (meta.duration) {
      video.currentTime = meta.duration * 0.1;
    }
    if (video.seeking) await waitEvent(video, "seeked", signal);
    if (video.readyState < 2) await waitEvent(video, "loadeddata", signal);
    if (!video.videoWidth) throw Error("Görüntü boyutu alınamadı.");
    meta.width = video.videoWidth;
    meta.height = video.videoHeight;
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = Math.max(1, Math.round(200 * meta.height / meta.width));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      meta.thumb = canvas.toDataURL("image/jpeg", 0.7);
    } catch (error) {
      // Çapraz kaynaklı bir kare okunamasa da süre ve boyut geçerlidir.
      if (error.name !== "SecurityError") throw error;
    }
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

async function analyze(message) {
  const meta = { ...message.meta, status: "done", error: null };
  const controller = new AbortController();
  // play() gibi AbortSignal almayan çağrıları da aynı süreyle sınırla.
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = Error("Analiz 15 saniyede tamamlanamadı.");
        controller.abort(error);
        reject(error);
      }, 15000);
    });
    await Promise.race([capture(message, meta, controller.signal), timeout]);
  } catch (error) {
    meta.status = "error";
    meta.error = error.message;
  } finally {
    clearTimeout(timer);
  }
  return meta;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.target !== "offscreen" || message.action !== "analyze" ||
      sender.id !== chrome.runtime.id) return;
  analyze(message).then(reply);
  return true;
});
