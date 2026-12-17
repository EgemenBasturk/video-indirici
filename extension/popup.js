const list = document.querySelector("ul");
const statusLine = document.querySelector("[role=status]");

function fileName(title, type) {
  // Başlıktaki yol ayraçlarını ve dosya sistemlerinin yasakladığı
  // karakterleri kaldır. Uzantıyı bağlantının türünden al.
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim();
  const base = Array.from(clean).slice(0, 60).join("").replace(/[. ]+$/, "") || "Video";
  return base + "." + type;
}

function formatSize(bytes) {
  if (!bytes) return "Boyut bilinmiyor";
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000;
    index++;
  }
  return bytes.toLocaleString("tr-TR", { maximumFractionDigits: 1 }) + " " + units[index];
}

function render(items) {
  list.replaceChildren();
  document.querySelector("#count").textContent = items.length;
  document.querySelector("#empty").hidden = items.length > 0;
  for (const item of items) {
    const row = document.querySelector("template").content.firstElementChild.cloneNode(true);
    // Sayfadan gelen değerleri HTML olarak yorumlamadan göster.
    row.querySelector("strong").textContent = item.type.toUpperCase();
    row.querySelector(".size").textContent = formatSize(item.size);
    const address = row.querySelector(".url");
    address.textContent = address.title = item.url;
    const download = row.querySelector(".download");
    if (["mp4", "webm"].includes(item.type)) {
      download.onclick = async () => {
        try {
          await chrome.downloads.download({ url: item.url, filename: fileName(item.title, item.type) });
          statusLine.textContent = "İndirme başlatıldı.";
        } catch {
          statusLine.textContent = "İndirme başlatılamadı. Bağlantıyı kontrol edin.";
        }
      };
    } else {
      // Yayın listesi tek başına oynatılabilir video dosyası değildir.
      download.disabled = true;
      download.textContent = item.type === "video" ? "Tür belirsiz" : "v0.2'de";
    }
    row.querySelector(".copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        statusLine.textContent = "URL kopyalandı.";
      } catch {
        statusLine.textContent = "URL kopyalanamadı.";
      }
    };
    list.append(row);
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const key = "videos:" + tab.id;
  // Popup açıkken yeni istekler ve sonradan gelen boyutlar da görünsün.
  chrome.storage.session.onChanged.addListener(changes => {
    if (changes[key]) render(changes[key].newValue || []);
  });
  render((await chrome.storage.session.get(key))[key] || []);
}
init().catch(() => { statusLine.textContent = "Sekmenin video listesi okunamadı."; });
