function unsupported(url) {
  try { return /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com)$/i.test(new URL(url).hostname.replace(/\.$/,"")); }
  catch { return false; }
}

// Popup: sekmede bulunan videoları kart olarak gösterir.
// Kural: sayfadan gelen hiçbir değer (başlık, URL, hata metni) HTML olarak
// yorumlanmaz. Tüm metinler textContent / value / title ile yazılır.

const HLS_EXTENSION = "mp4"; // TS yedeği gerekirse son uzantıyı background belirler.

// ─── Küçük yardımcılar ──────────────────────────────────────────────────────
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Simgeler sabit, bizim yazdığımız yollar; sayfa verisi içermez.
const ICONS = {
  video: "M4 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zm13 4 4-2.5v9L17 14z",
  copy: "M9 9h10v12H9zM5 3h10v4H7v10H5z",
  edit: "M4 17.2V20h2.8l8.3-8.3-2.8-2.8zM19.7 7.3a1 1 0 0 0 0-1.4l-1.6-1.6a1 1 0 0 0-1.4 0l-1.3 1.3 2.8 2.8z"
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function fileName(title, type) {
  // Başlıktaki yol ayraçlarını ve dosya sistemlerinin yasakladığı
  // karakterleri kaldır. Uzantıyı bağlantının türünden al.
  const clean = String(title || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim();
  const base = Array.from(clean).slice(0, 60).join("").replace(/[. ]+$/, "") || "Video";
  return base + "." + type;
}

function formatSize(bytes) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  while (bytes >= 1000 && index < units.length - 1) {
    bytes /= 1000;
    index++;
  }
  return bytes.toLocaleString("tr-TR", { maximumFractionDigits: 1 }) + " " + units[index];
}

// 83.4 → "1:23", 5025 → "1:23:45"
function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = n => String(n).padStart(2, "0");
  return h ? h + ":" + pad(m) + ":" + pad(s % 60) : m + ":" + pad(s % 60);
}

function variantLabel(v, index) {
  const name = v.height ? v.height + "p" : v.resolution || "Kalite " + (index + 1);
  if (v.estSize) return name + " · ~" + formatSize(v.estSize);
  if (v.bandwidth) return name + " · " + Math.round(v.bandwidth / 1000).toLocaleString("tr-TR") + " kb/s";
  return name;
}

function safeThumb(value) {
  return typeof value === "string" && /^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(value) ? value : null;
}

function variantsOf(item) {
  const list = item.meta?.isMaster && Array.isArray(item.meta.variants) ? item.meta.variants : [];
  return list
    .filter(v => v && typeof v.url === "string" && /^https?:/i.test(v.url))
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
}

// ─── Durum ──────────────────────────────────────────────────────────────────
let tabId;
let job;
let items = [];
let hideAds = false;
const cards = new Map();   // kayıt url → kart
const titles = new Map();  // kayıt url → kullanıcının düzenlediği ad
const choices = new Map(); // master url → seçilen varyant url

// ─── İskelet ────────────────────────────────────────────────────────────────
const ui = {};
function buildShell() {
  const header = el("header");
  const logo = el("img");
  logo.src = "icons/48.png";
  logo.alt = "";
  ui.count = el("span", "count", "0");
  const toggle = el("label", "switch");
  toggle.title = "Muhtemelen reklam olan videoları listeden gizle";
  ui.hideAds = el("input");
  ui.hideAds.type = "checkbox";
  toggle.append(ui.hideAds, el("span", "track"), el("span", null, "Reklamları gizle"));
  header.append(logo, el("h1", null, "Video İndirici"), ui.count, toggle);

  // Mevcut ilerleme/iptal paneli (kimlikler eskisiyle aynı).
  ui.job = el("section", "job");
  ui.job.id = "job";
  ui.job.hidden = true;
  ui.cancel = el("button", "cancel", "İptal");
  ui.cancel.id = "cancel";
  ui.filename = el("b", "filename");
  ui.filename.id = "filename";
  ui.progressText = el("div", "progress-text");
  ui.progressText.id = "progressText";
  ui.progress = el("progress");
  ui.progress.setAttribute("aria-label", "HLS indirme");
  ui.job.append(ui.cancel, ui.filename, ui.progressText, ui.progress);

  ui.empty = el("p", "empty", "Henüz video bulunamadı. Videoyu oynatmayı veya sayfayı yenilemeyi deneyin.");
  ui.list = el("ul", "cards");
  ui.hiddenNote = el("p", "hidden-note");
  ui.status = el("div", "status");
  ui.status.setAttribute("role", "status");

  const main = el("main");
  main.append(ui.job, ui.empty, ui.list, ui.hiddenNote, ui.status);
  document.body.append(header, main);

  ui.hideAds.addEventListener("change", () => {
    hideAds = ui.hideAds.checked;
    chrome.storage.local.set({ hideAds }).catch?.(() => {});
    render();
  });
}

// ─── İndirme / mesajlaşma ───────────────────────────────────────────────────
async function command(action, fields) {
  ui.status.textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ target: "hls", action, ...fields });
    if (!result?.ok) ui.status.textContent = result?.error || "İşlem başarısız.";
  } catch {
    ui.status.textContent = "İndirme hizmetine ulaşılamadı.";
  }
}

function selectedUrl(item) {
  const variants = variantsOf(item);
  if (!variants.length) return item.url;
  const chosen = choices.get(item.url);
  return variants.some(v => v.url === chosen) ? chosen : variants[0].url;
}

function titleOf(item) {
  return titles.get(item.url) ?? item.title ?? "Video";
}

async function download(item) {
  const url = selectedUrl(item);
  const title = titleOf(item);
  if (["mp4", "webm"].includes(item.type)) {
    try {
      await chrome.downloads.download({ url, filename: fileName(title, item.type) });
      ui.status.textContent = "İndirme başlatıldı.";
    } catch {
      ui.status.textContent = "İndirme başlatılamadı. Bağlantıyı kontrol edin.";
    }
  } else if (item.type === "hls") {
    // Varyant seçildiyse url o varyanttır; başlık da sözleşmedeki gibi gönderilir.
    await command("start", { tabId, url, title, filename: fileName(title, HLS_EXTENSION) });
  }
}

async function copyUrl(item) {
  try {
    await navigator.clipboard.writeText(selectedUrl(item));
    ui.status.textContent = "URL kopyalandı.";
  } catch {
    ui.status.textContent = "URL kopyalanamadı.";
  }
}

// ─── İlerleme paneli ────────────────────────────────────────────────────────
// Her parçada listeyi yeniden oluşturmak düğmelerin odağını kaybettirir.
function showJob() {
  ui.job.hidden = !job || (!job.running && job.tabId !== tabId);
  if (ui.job.hidden) return;
  ui.filename.textContent = job.filename;
  ui.cancel.hidden = !job.running;
  ui.cancel.onclick = () => command("cancel", { id: job.id });
  ui.progress.hidden = !job.running;
  ui.progress.max = job.total || 1;
  ui.progress.value = job.done;
  let text = "Liste okunuyor…";
  if (job.total) text = job.done + "/" + job.total + " parça · %" + Math.floor(100 * job.done / job.total);
  if (job.recovering) text = "TS için yeniden indiriliyor · " + text;
  if (job.downloadId != null) text += " · Kaydediliyor…";
  ui.progressText.textContent = job.running ? text : job.status;
}

// ─── Kart ───────────────────────────────────────────────────────────────────
function createCard(url) {
  const c = { url };
  c.root = el("li", "card");

  c.thumb = el("div", "thumb");
  c.img = el("img");
  c.img.alt = "";
  c.img.hidden = true;
  c.placeholder = el("div", "placeholder");
  c.placeholder.append(icon("video"));
  c.duration = el("span", "duration");
  c.thumb.append(c.img, c.placeholder, c.duration);

  const body = el("div", "body");
  const top = el("div", "top");
  c.type = el("span", "badge");
  c.adTag = el("span", "ad-tag", "Muhtemelen reklam");
  c.copy = el("button", "icon-btn");
  c.copy.title = "URL kopyala";
  c.copy.setAttribute("aria-label", "URL kopyala");
  c.copy.append(icon("copy"));
  top.append(c.type, c.adTag, el("span", "spacer"), c.copy);

  const titleRow = el("div", "title-row");
  c.title = el("span", "title");
  c.input = el("input", "title-input");
  c.input.hidden = true;
  c.input.maxLength = 120;
  c.edit = el("button", "icon-btn");
  c.edit.title = "Dosya adını düzenle";
  c.edit.setAttribute("aria-label", "Dosya adını düzenle");
  c.edit.append(icon("edit"));
  titleRow.append(c.title, c.input, c.edit);

  c.quality = el("select", "quality");
  c.quality.setAttribute("aria-label", "Kalite");
  c.variantKey = "";

  c.info = el("div", "info");
  c.note = el("div", "note");

  const actions = el("div", "actions");
  c.download = el("button", "download", "İndir");
  actions.append(c.info, c.download);

  body.append(top, titleRow, c.quality, c.note, actions);
  c.root.append(c.thumb, body);

  // Olaylar her zaman en güncel kaydı kullanır (c.item).
  c.copy.onclick = () => copyUrl(c.item);
  c.download.onclick = () => download(c.item);
  c.quality.onchange = () => {
    choices.set(c.url, c.quality.value);
    updateCard(c, c.item, c.ad);
  };
  const finishEdit = save => {
    if (c.input.hidden) return;
    const value = c.input.value.trim();
    if (save) {
      if (value && value !== c.item.title) titles.set(c.url, value);
      else titles.delete(c.url);
    }
    c.input.hidden = true;
    c.title.hidden = false;
    updateCard(c, c.item, c.ad);
  };
  // Düzenlerken kaleme basmak önce input'un blur'unu tetiklemesin.
  c.edit.addEventListener("mousedown", event => event.preventDefault());
  c.edit.onclick = () => {
    if (!c.input.hidden) return finishEdit(true);
    c.input.value = titleOf(c.item);
    c.title.hidden = true;
    c.input.hidden = false;
    c.input.focus();
    c.input.select();
  };
  c.input.addEventListener("keydown", event => {
    if (event.key === "Enter") finishEdit(true);
    if (event.key === "Escape") { event.preventDefault(); finishEdit(false); }
  });
  c.input.addEventListener("blur", () => finishEdit(true));
  return c;
}

function updateCard(c, item, ad) {
  c.item = item;
  c.ad = ad;
  const meta = item.meta || {};
  const variants = variantsOf(item);
  const chosen = variants.find(v => v.url === selectedUrl(item));

  // Önizleme: resim > (analiz sürüyorsa) iskelet > video simgesi.
  const thumb = safeThumb(meta.thumb);
  if (thumb && c.img.src !== thumb) c.img.src = thumb;
  c.img.hidden = !thumb;
  c.placeholder.hidden = Boolean(thumb);
  c.thumb.classList.toggle("loading", !thumb && (!item.meta || meta.status === "pending"));
  c.duration.textContent = formatDuration(meta.duration);
  c.duration.hidden = !c.duration.textContent;

  c.type.textContent = String(item.type || "video").toUpperCase();
  c.type.dataset.type = item.type || "video";

  if (c.input.hidden) c.title.textContent = titleOf(item);
  c.title.title = titleOf(item);

  // Reklam görünümü: soluk kart + etiket; nedenler ipucunda.
  c.root.classList.toggle("is-ad", ad.isAd);
  c.adTag.hidden = !ad.isAd;
  c.adTag.title = ad.reasons.join("\n");
  c.root.title = ad.isAd ? "Reklam olasılığı %" + Math.round(ad.score * 100) + "\n" + ad.reasons.join("\n") : "";

  // Kalite menüsü: seçenekler sadece varyant listesi değişince yeniden kurulur.
  const key = variants.map(v => v.url + "|" + v.estSize).join(" ");
  if (key !== c.variantKey) {
    c.variantKey = key;
    c.quality.replaceChildren(...variants.map((v, i) => {
      const option = el("option", null, variantLabel(v, i));
      option.value = v.url;
      return option;
    }));
  }
  c.quality.hidden = variants.length === 0;
  if (chosen) c.quality.value = chosen.url;

  // Boyut + çözünürlük satırı.
  const parts = [];
  if (chosen?.estSize) parts.push("~" + formatSize(chosen.estSize));
  else if (item.size) parts.push(formatSize(item.size));
  const height = chosen?.height || meta.height;
  if (height && !chosen) parts.push(height + "p");
  c.info.textContent = parts.join(" · ") || "Boyut bilinmiyor";

  // Analiz durumu notu.
  if (!item.meta || meta.status === "pending") c.note.textContent = "Analiz ediliyor…";
  else if (meta.status === "error") c.note.textContent = "Önizleme alınamadı" + (meta.error ? ": " + meta.error : "");
  else c.note.textContent = "";
  c.note.hidden = !c.note.textContent;
  c.note.classList.toggle("error", meta.status === "error");

  // İndir düğmesi (eski kurallar korunur).
  c.download.textContent = "İndir";
  if (["mp4", "webm"].includes(item.type)) {
    c.download.disabled = false;
  } else if (item.type === "hls") {
    c.download.disabled = Boolean(job?.running);
    c.download.title = job?.running ? "Önce devam eden HLS indirmesini bitirin." : "";
  } else {
    c.download.disabled = true;
    c.download.textContent = item.type === "video" ? "Tür belirsiz" : "DASH yakında";
  }
}

// ─── Liste ──────────────────────────────────────────────────────────────────
function durationOf(item) {
  const d = item.meta?.duration;
  return Number.isFinite(d) ? d : -1;
}

function render() {
  // Bir master'ın varyantı olan kayıtlar master kartında seçenek olarak var.
  // Master listede yoksa (ör. silinmiş) varyantı yine de göster.
  const urls = new Set(items.map(i => i.url));
  const listed = items
    .filter(i => i && typeof i.url === "string")
    .filter(i => !(i.meta?.parent && urls.has(i.meta.parent)));
  // Reklam puanı her videoyu sayfadaki en uzun videoyla karşılaştırır.
  const durations = listed.map(i => i.meta?.duration).filter(d => Number.isFinite(d) && d > 0);
  const context = { longestDuration: durations.length ? Math.max(...durations) : null };
  const visible = listed.map((item, index) => ({ item, index, ad: scoreItem(item, context) }));

  // Sıra: ana içerik (uzundan kısaya) → süresi bilinmeyenler → reklamlar
  // (olasılığı en yüksek olan en altta).
  const group = v => (v.ad.isAd ? 2 : v.ad.unknown ? 1 : 0);
  visible.sort((a, b) =>
    group(a) - group(b) ||
    (group(a) === 2 ? a.ad.score - b.ad.score : durationOf(b.item) - durationOf(a.item)) ||
    a.index - b.index);

  const shown = hideAds ? visible.filter(v => !v.ad.isAd) : visible;
  const hiddenCount = visible.length - shown.length;

  ui.count.textContent = visible.length;
  ui.empty.hidden = visible.length > 0;
  ui.hiddenNote.textContent = hiddenCount ? hiddenCount + " muhtemel reklam gizlendi." : "";
  ui.hiddenNote.hidden = !hiddenCount;

  const wanted = [];
  for (const { item, ad } of shown) {
    let card = cards.get(item.url);
    if (!card) {
      card = createCard(item.url);
      cards.set(item.url, card);
    }
    updateCard(card, item, ad);
    wanted.push(card.root);
  }
  for (const [url, card] of cards) {
    if (!wanted.includes(card.root)) {
      card.root.remove();
      if (!urls.has(url)) cards.delete(url);
    }
  }
  // Sıra değişmediyse DOM'a dokunma: odak ve açık menüler korunur.
  const current = Array.from(ui.list.children);
  if (current.length !== wanted.length || current.some((node, i) => node !== wanted[i])) {
    ui.list.append(...wanted);
  }
}

// ─── Başlangıç ──────────────────────────────────────────────────────────────
async function init() {
  buildShell();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (unsupported(tab.url)) {
    ui.empty.textContent = "Bu sitede desteklenmiyor";
    return;
  }
  tabId = tab.id;
  const key = "videos:" + tabId;
  const [initial, prefs] = await Promise.all([
    chrome.storage.session.get([key, "hls"]),
    chrome.storage.local.get("hideAds").catch(() => ({}))
  ]);
  hideAds = prefs?.hideAds === true;
  ui.hideAds.checked = hideAds;
  items = initial[key] || [];
  job = initial.hls;
  showJob();
  render();
  chrome.storage.session.onChanged.addListener(changes => {
    const running = job?.running;
    if (changes.hls) {
      job = changes.hls.newValue;
      showJob();
    }
    if (changes[key]) items = changes[key].newValue || [];
    if (changes[key] || running !== job?.running) render();
  });
}
init().catch(() => {
  if (!ui.status) buildShell();
  ui.status.textContent = "Sekmenin video listesi okunamadı.";
});
