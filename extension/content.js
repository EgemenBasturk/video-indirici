// src özelliği göreli yolları tam adrese çevirir. Blob adresleri yalnızca
// sayfanın içinde anlamlıdır. Gerçek ağ isteklerini worker ayrıca izler.
function report(element) {
  if (!element.matches("video[src], video source[src]")) return;
  if (!element.getAttribute("src").trim() || !/^https?:/i.test(element.src)) return;
  chrome.runtime.sendMessage({
    kind: "video", url: element.src, mime: element.getAttribute("type") || "video/unknown"
  });
}

function scan(root) {
  // Eklenen düğüm bir oynatıcı veya oynatıcıyı içeren bir kutu olabilir.
  if (root instanceof Element) report(root);
  root.querySelectorAll("video[src], video source[src]").forEach(report);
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
  subtree: true, childList: true, attributes: true, attributeFilter: ["src", "type"]
});
scan(document);
