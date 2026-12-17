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

let tabId;
let job;
async function command(action, fields) {
  statusLine.textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ target: "hls", action, ...fields });
    if (!result?.ok) statusLine.textContent = result?.error || "İşlem başarısız.";
  } catch {
    statusLine.textContent = "İndirme hizmetine ulaşılamadı.";
  }
}

// Her parçada listeyi yeniden oluşturmak düğmelerin odağını kaybettirir.
function showJob() {
  const panel = document.querySelector("#job");
  panel.hidden = !job || (!job.running && job.tabId !== tabId);
  if (panel.hidden) return;
  document.querySelector("#filename").textContent = job.filename;
  const cancel = document.querySelector("#cancel");
  cancel.hidden = !job.running;
  cancel.onclick = () => command("cancel", { id: job.id });
  const bar = panel.querySelector("progress");
  bar.hidden = !job.running;
  bar.max = job.total || 1;
  bar.value = job.done;
  let text = "Liste okunuyor…";
  if (job.total) text = job.done + "/" + job.total + " parça · %" + Math.floor(100 * job.done / job.total);
  if (job.downloadId != null) text += " · Kaydediliyor…";
  document.querySelector("#progressText").textContent = job.running ? text : job.status;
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
    } else if (item.type === "hls") {
      download.disabled = Boolean(job?.running);
      download.onclick = () => command("start", {
        tabId, url: item.url, filename: fileName(item.title, "ts")
      });
    } else {
      // Yayın listesi tek başına oynatılabilir video dosyası değildir.
      download.disabled = true;
      download.textContent = item.type === "video" ? "Tür belirsiz" : "DASH desteklenmiyor";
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
  tabId = tab.id;
  const key = "videos:" + tabId;
  const initial = await chrome.storage.session.get([key, "hls"]);
  let items = initial[key] || [];
  job = initial.hls;
  showJob();
  render(items);
  chrome.storage.session.onChanged.addListener(changes => {
    const running = job?.running;
    if (changes.hls) {
      job = changes.hls.newValue;
      showJob();
    }
    if (changes[key]) items = changes[key].newValue || [];
    if (changes[key] || running !== job?.running) render(items);
  });
}
init().catch(() => { statusLine.textContent = "Sekmenin video listesi okunamadı."; });
