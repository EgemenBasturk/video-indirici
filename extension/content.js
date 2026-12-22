// src özelliği göreli yolları tam adrese çevirir. Blob adresleri yalnızca
// sayfanın içinde anlamlıdır. Gerçek ağ isteklerini worker ayrıca izler.
function report(element) {
  if (element.matches("track[src]")) {
    if (["subtitles","captions"].includes(element.kind) && /^https?:/i.test(element.src)) {
      chrome.runtime.sendMessage({kind:"subtitle", source:"track", url:element.src,
        lang:element.srclang || null, name:element.label, isDefault:element.default});
    }
    return;
  }
  if (!element.matches("video[src], video source[src]")) return;
  if (!element.getAttribute("src").trim() || !/^https?:/i.test(element.src)) return;
  chrome.runtime.sendMessage({
    kind: "video", url: element.src, mime: element.getAttribute("type") || "video/unknown"
  });
}

function scan(root) {
  // Eklenen düğüm bir oynatıcı veya oynatıcıyı içeren bir kutu olabilir.
  if (root instanceof Element) report(root);
  root.querySelectorAll("video[src], video source[src], track[src]").forEach(report);
}

// İlk taramadan sonra sadece değişen kısımları incelemek daha ucuzdur.
const observer = new MutationObserver(records => {
  for (const record of records) {
    if (record.type === "attributes") report(record.target);
    for (const node of record.addedNodes) {
      if (node instanceof Element) scan(node);
    }
  }
});
observer.observe(document, {
  subtree: true, childList: true, attributes: true, attributeFilter: ["src", "type", "kind", "srclang", "label", "default"]
});
scan(document);

// detect-main.js sayfanın dünyasında (MAIN world) fetch/XHR yanıtlarının içeriğine
// bakar ve bulduğu playlistleri window.postMessage ile bize yollar. Biz de
// background'a iletiriz. Sayfa da postMessage atabildiği için gelen veriyi doğrula.
const RELAY_MIMES = new Set(["application/vnd.apple.mpegurl", "application/dash+xml"]);

window.addEventListener("message", event => {
  const data = event.data;
  if (event.source !== window || !data || data.source !== "video-indirici") return;
  if (typeof data.url !== "string" || !/^https?:/i.test(data.url)) return;
  const subtitle = data.kind === "subtitle" && ["text/vtt","application/x-subrip"].includes(data.mime);
  if (!subtitle && !RELAY_MIMES.has(data.mime)) return;
  try {
    chrome.runtime.sendMessage({ kind: subtitle ? "subtitle" : "video", url: data.url, mime: data.mime })?.catch?.(() => {});
  } catch {
    // Eklenti yeniden yüklendiyse bağlam geçersiz olur; sessizce geç.
  }
});

// Bu betik detect-main.js'ten geç yüklenebilir (document_idle). Arada bulunanları
// tekrar göndermesini iste.
window.postMessage({ source: "video-indirici-content", type: "replay" }, "*");
