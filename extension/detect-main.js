// Sayfanın kendi dünyasında (MAIN world) document_start anında çalışır.
// Oynatıcının fetch/XHR ile aldığı yanıtların İLK birkaç yüz karakterine bakar:
// uzantı ya da MIME sahte olsa bile içerik "#EXTM3U" ise HLS, "<MPD" ise DASH'tir.
// Kural: sayfanın gördüğü davranış asla değişmez. Biz sadece kopyaya (clone) bakarız,
// her hata sessizce yutulur.
(function installVideoDetector(win) {
  const FLAG = Symbol.for("video-indirici.detect");
  if (!win || win[FLAG]) return; // Aynı çerçevede iki kez kurulmasın.
  try {
    Object.defineProperty(win, FLAG, { value: true });
  } catch {
    return;
  }

  const SOURCE = "video-indirici";
  const MAX_BYTES = 2 * 1024 * 1024; // Content-Length bundan büyükse bakma.
  const PEEK_BYTES = 2048;           // Gövdeden en fazla bu kadar oku.
  const MIMES = { vtt:"text/vtt", srt:"application/x-subrip", hls: "application/vnd.apple.mpegurl", dash: "application/dash+xml" };

  const found = new Map(); // url -> mime (aynı URL bir kez gönderilir)

  // Metnin başına bakıp türü söyler. Dışarıdan test edilebilsin diye saf fonksiyon.
  function classify(text) {
    if (typeof text !== "string" || !text) return null;
    const head = text.replace(/^\uFEFF/, "").trimStart().slice(0, 200);
    if (/^WEBVTT(?:\s|$)/.test(head)) return "vtt";
    if (/^\d+\r?\n\d\d:\d\d:\d\d,\d{3} -->/.test(head)) return "srt";
    if (head.startsWith("#EXTM3U")) return "hls";
    // MPD'den önce <?xml ...?> ve yorum satırları olabilir; biraz daha geniş bak.
    if (text.slice(0, 1024).includes("<MPD")) return "dash";
    return null;
  }

  // Başlıklara bakarak "okumaya değer mi?" kararı.
  function worthPeeking(contentType, contentLength) {
    const length = Number(contentLength);
    if (contentLength != null && contentLength !== "" && Number.isFinite(length) && length >= MAX_BYTES) {
      return false;
    }
    const mime = String(contentType || "").split(";")[0].trim().toLowerCase();
    // Gerçek medya parçaları (video/mp2t, video/mp4, audio/aac...) okunmaz.
    // "audio/mpegurl" gibi playlist türleri hariç.
    if (/^(video|audio)\//.test(mime) && !mime.includes("mpegurl")) return false;
    if (mime.includes("json") || mime.startsWith("font/")) return false;
    return true; // text/*, image/* (sahte), octet-stream, boş ...
  }

  function looksBinary(bytes) {
    if (!bytes || !bytes.length) return true;
    if (bytes[0] === 0x47) return true; // MPEG-TS senkron baytı
    const n = Math.min(bytes.length, 64);
    for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
    return false;
  }

  function decodeHead(bytes) {
    if (looksBinary(bytes)) return "";
    try {
      return new TextDecoder("utf-8").decode(bytes.subarray(0, PEEK_BYTES));
    } catch {
      return "";
    }
  }

  function absolute(url) {
    try {
      const resolved = new URL(String(url), win.location && win.location.href);
      return /^https?:$/.test(resolved.protocol) ? resolved.href : null;
    } catch {
      return null;
    }
  }

  function announce(url, mime) {
    try {
      win.postMessage({ source: SOURCE, url, mime, ...([MIMES.vtt,MIMES.srt].includes(mime) ? {kind:"subtitle"} : {}) }, "*");
    } catch {}
  }

  function report(rawUrl, kind) {
    const url = absolute(rawUrl);
    if (!url || !kind || found.has(url)) return;
    const mime = MIMES[kind];
    found.set(url, mime);
    announce(url, mime);
  }

  // content.js sonradan yüklenirse kaçırdıklarını tekrar ister.
  try {
    win.addEventListener("message", event => {
      const data = event && event.data;
      if (event.source !== win || !data || data.source !== SOURCE + "-content" || data.type !== "replay") return;
      for (const [url, mime] of found) announce(url, mime);
    });
  } catch {}

  // Akıştan sadece ilk parçayı (en fazla PEEK_BYTES) okur, gerisini iptal eder.
  async function readHead(response) {
    const body = response.body;
    if (!body || typeof body.getReader !== "function") {
      const buffer = await response.arrayBuffer();
      return new Uint8Array(buffer, 0, Math.min(buffer.byteLength, PEEK_BYTES));
    }
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (total < PEEK_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        total += value.length;
        // İlk parça zaten binary ise devam etmeye gerek yok.
        if (chunks.length === 1 && looksBinary(value)) break;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    const out = new Uint8Array(Math.min(total, PEEK_BYTES));
    let offset = 0;
    for (const chunk of chunks) {
      const part = chunk.subarray(0, out.length - offset);
      out.set(part, offset);
      offset += part.length;
      if (offset >= out.length) break;
    }
    return out;
  }

  async function inspectResponse(response, requestUrl) {
    if (!response || response.type === "opaque" || response.type === "opaqueredirect") return;
    if (!response.ok && response.status !== 206) return;
    const headers = response.headers;
    if (!worthPeeking(headers && headers.get("content-type"), headers && headers.get("content-length"))) return;
    const url = response.url || requestUrl;
    if (!absolute(url) || found.has(absolute(url))) return;
    const copy = response.clone(); // Sayfanın gövdesine dokunmuyoruz.
    report(url, classify(decodeHead(await readHead(copy))));
  }

  // --- fetch ---
  const originalFetch = win.fetch;
  if (typeof originalFetch === "function") {
    const wrappedFetch = function fetch(input, init) {
      const result = originalFetch.apply(this, arguments);
      try {
        let requestUrl = "";
        try {
          requestUrl = input && typeof input === "object" && "url" in input ? input.url : String(input);
        } catch {}
        // Aynı promise'i döndürüyoruz; yan dalda sessizce inceliyoruz.
        Promise.resolve(result).then(
          response => inspectResponse(response, requestUrl).catch(() => {}),
          () => {}
        );
      } catch {}
      return result;
    };
    try {
      Object.defineProperty(wrappedFetch, "toString", {
        value: () => Function.prototype.toString.call(originalFetch)
      });
    } catch {}
    win.fetch = wrappedFetch;
  }

  // --- XMLHttpRequest ---
  const XHR = win.XMLHttpRequest;
  const proto = XHR && XHR.prototype;
  if (proto && typeof proto.open === "function" && typeof proto.send === "function") {
    const URL_KEY = Symbol("video-indirici.url");
    const originalOpen = proto.open;
    const originalSend = proto.send;

    function onLoad() {
      try {
        const xhr = this;
        if (xhr.status < 200 || xhr.status >= 300) return;
        const url = xhr.responseURL || xhr[URL_KEY];
        if (!absolute(url) || found.has(absolute(url))) return;
        let contentType = null;
        let contentLength = null;
        try {
          contentType = xhr.getResponseHeader("content-type");
          contentLength = xhr.getResponseHeader("content-length");
        } catch {}
        if (!worthPeeking(contentType, contentLength)) return;

        const type = xhr.responseType;
        if (type === "" || type === "text") {
          const text = xhr.responseText;
          if (typeof text === "string" && text.length < MAX_BYTES) report(url, classify(text.slice(0, PEEK_BYTES)));
        } else if (type === "arraybuffer") {
          const buffer = xhr.response;
          if (buffer && buffer.byteLength < MAX_BYTES) {
            report(url, classify(decodeHead(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, PEEK_BYTES)))));
          }
        } else if (type === "blob") {
          const blob = xhr.response;
          if (blob && blob.size < MAX_BYTES && typeof blob.slice === "function") {
            blob.slice(0, PEEK_BYTES).arrayBuffer()
              .then(buffer => report(url, classify(decodeHead(new Uint8Array(buffer)))))
              .catch(() => {});
          }
        }
        // "json" ve "document" türleri playlist olamaz; atla.
      } catch {}
    }

    proto.open = function open(method, url) {
      try {
        this[URL_KEY] = url;
      } catch {}
      return originalOpen.apply(this, arguments);
    };
    proto.send = function send() {
      try {
        this.addEventListener("load", onLoad);
      } catch {}
      return originalSend.apply(this, arguments);
    };
  }

  // Testlerden erişim için (sayfada zararsız, sadece saf fonksiyonlar).
  try {
    Object.defineProperty(win, Symbol.for("video-indirici.detect.internals"), {
      value: Object.freeze({ classify, worthPeeking })
    });
  } catch {}
})(typeof window !== "undefined" ? window : globalThis);
