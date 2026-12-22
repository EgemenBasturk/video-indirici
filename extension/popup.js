function msg(key, values = []) { return chrome.i18n.getMessage(key, values.map(String)); }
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
  edit: "M4 17.2V20h2.8l8.3-8.3-2.8-2.8zM19.7 7.3a1 1 0 0 0 0-1.4l-1.6-1.6a1 1 0 0 0-1.4 0l-1.3 1.3 2.8 2.8z",
  info: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2zm0-8h-2V7h2z",
  download: "M11 4h2v8.2l3.3-3.3 1.4 1.4L12 16 6.3 10.3l1.4-1.4 3.3 3.3zM5 18h14v2H5z"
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
  return bytes.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 1 }) + " " + units[index];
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
  const name = v.height ? v.height + "p" : v.resolution || msg("quality") + " " + (index + 1);
  if (v.estSize) return name + " · ~" + formatSize(v.estSize);
  if (v.bandwidth) return name + " · " + Math.round(v.bandwidth / 1000).toLocaleString(document.documentElement.lang) + " kb/s";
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

// Kısa adres: "cdn.example.com/…/index.m3u8". Tam adres title'da durur.
function shortUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop() || "";
    return u.hostname + (u.pathname.split("/").filter(Boolean).length > 1 ? "/…/" : "/") + last;
  } catch {
    return String(url);
  }
}

// Kaydın en iyi bilinen yüksekliği / boyutu (master ise en iyi varyant).
function bestHeight(item) {
  return variantsOf(item)[0]?.height || item.meta?.height || 0;
}
function bestSize(item) {
  return variantsOf(item)[0]?.estSize || item.size || 0;
}

// ─── Gruplama ───────────────────────────────────────────────────────────────
// Aynı video sayfada çoğu zaman birkaç kaynaktan gelir (HLS master + mp4'ler).
// Süresi ±1 sn içinde aynı ve başlığı aynı kayıtlar tek kartta toplanır.
// Süresi bilinmeyenler (ya da başlıksızlar) gruplanmaz.
const SAME_DURATION = 1;

function groupKeyTitle(item) {
  return String(item.title || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
}

// Ana kaynak sırası: varyantlı HLS master > hatasız > indirilebilir tür >
// en yüksek çözünürlük > en büyük boyut > önizlemesi olan.
function rankSources(a, b) {
  const master = i => (i.type === "hls" && variantsOf(i).length ? 1 : 0);
  const ok = i => (i.meta?.status === "error" ? 0 : 1);
  const usable = i => (["hls", "mp4", "webm"].includes(i.type) ? 1 : 0);
  const thumb = i => (safeThumb(i.meta?.thumb) ? 1 : 0);
  return master(b) - master(a) || ok(b) - ok(a) || usable(b) - usable(a) ||
    bestHeight(b) - bestHeight(a) || bestSize(b) - bestSize(a) || thumb(b) - thumb(a);
}

function groupItems(list) {
  const groups = [];
  const open = []; // gruplanabilir gruplar: { title, anchor, members }
  for (const item of list) {
    const d = item.meta?.duration;
    const title = groupKeyTitle(item);
    if (!(Number.isFinite(d) && d > 0) || !title) {
      groups.push({ members: [item] });
      continue;
    }
    const found = open.find(g => g.title === title && Math.abs(g.anchor - d) <= SAME_DURATION);
    if (found) {
      found.members.push(item);
    } else {
      const g = { title, anchor: d, members: [item] };
      open.push(g);
      groups.push(g);
    }
  }
  for (const g of groups) {
    g.members = g.members.slice().sort(rankSources);
    g.primary = g.members[0];
    g.others = g.members.slice(1);
  }
  return groups;
}

// ─── Durum ──────────────────────────────────────────────────────────────────
let tabId;
let job;
let items = [];
let hideAds = false;
let cardOf = new Map();    // kayıt url → kart (gruptaki her üye aynı karta bakar)
const choices = new Map(); // master url → seçilen varyant url

// ─── İskelet ────────────────────────────────────────────────────────────────
const ui = {};
function buildShell() {
  const header = el("header");
  const logo = el("img");
  logo.src = "icons/logo.png"; // kenar boşluksuz logo (128.png Store kuralı gereği boşluklu)
  logo.alt = "";
  ui.count = el("span", "count", "0");
  const toggle = el("label", "switch");
  toggle.title = msg("hideAdsHint");
  ui.hideAds = el("input");
  ui.hideAds.type = "checkbox";
  toggle.append(ui.hideAds, el("span", "track"), el("span", null, msg("hideAds")));
  header.append(logo, el("h1", null, msg("brandName")), ui.count, toggle);

  // Mevcut ilerleme/iptal paneli (kimlikler eskisiyle aynı).
  ui.job = el("section", "job");
  ui.job.id = "job";
  ui.job.hidden = true;
  ui.cancel = el("button", "cancel", msg("cancel"));
  ui.cancel.id = "cancel";
  ui.filename = el("b", "filename");
  ui.filename.id = "filename";
  ui.progressText = el("div", "progress-text");
  ui.progressText.id = "progressText";
  ui.progress = el("progress");
  ui.progress.setAttribute("aria-label", msg("hlsDownload"));
  ui.job.append(ui.cancel, ui.filename, ui.progressText, ui.progress);

  ui.empty = el("p", "empty", msg("empty"));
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
// Sadece indirmeyi engelleyen hatalar kırmızı gösterilir.
function setStatus(text, isError = false) {
  ui.status.textContent = text;
  ui.status.classList.toggle("error", isError);
}

async function command(action, fields) {
  setStatus("");
  try {
    const result = await chrome.runtime.sendMessage({ target: "hls", action, ...fields });
    if (!result?.ok) setStatus(result?.error || msg("failed"), true);
  } catch {
    setStatus(msg("unavailable"), true);
  }
}

// Kartın indirilebilecek tüm video adresleri (seçili kalite önce).
function videoUrls(c) {
  return [selectedUrl(c.item), c.item.url, ...(c.group?.members || []).map(m => m.url)];
}

function selectedUrl(item) {
  const variants = variantsOf(item);
  if (!variants.length) return item.url;
  const chosen = choices.get(item.url);
  return variants.some(v => v.url === chosen) ? chosen : variants[0].url;
}

// Kartın adı: kullanıcının düzenlediği ad > ana kaynağın başlığı.
function titleOf(c) {
  return c.customTitle ?? c.item.title ?? "Video";
}

async function download(item, title) {
  const url = selectedUrl(item);
  if (["mp4", "webm"].includes(item.type)) {
    try {
      await chrome.downloads.download({ url, filename: fileName(title, item.type) });
      setStatus(msg("started"));
    } catch {
      setStatus(msg("startFailed"), true);
    }
  } else if (item.type === "hls") {
    // Varyant seçildiyse url o varyanttır; başlık da sözleşmedeki gibi gönderilir.
    await command("start", { tabId, url, title, filename: fileName(title, HLS_EXTENSION) });
  }
}

// ─── Altyazı (v1.1) ─────────────────────────────────────────────────────────
// Grubun altyazıları: ana kaynağınkiler önce, URL'ye göre tekil.
function subtitlesOf(group) {
  const seen = new Set();
  const list = [];
  for (const member of group.members) {
    const subs = Array.isArray(member.meta?.subtitles) ? member.meta.subtitles : [];
    for (const sub of subs) {
      if (!sub || typeof sub.url !== "string" || !/^https?:/i.test(sub.url) || seen.has(sub.url)) continue;
      seen.add(sub.url);
      list.push(sub);
    }
  }
  return list;
}

// Dilin kendi dilindeki adı. subtitles.js yüklüyse onun langLabel'ı, yoksa Intl.
function languageName(code) {
  if (typeof langLabel === "function") return langLabel(code);
  const tag = String(code || "").trim();
  if (!tag || /^und$/i.test(tag)) return null;
  try {
    const name = new Intl.DisplayNames([tag], { type: "language", fallback: "none" }).of(tag);
    return name ? name.charAt(0).toLocaleUpperCase(tag) + name.slice(1) : null;
  } catch {
    return null;
  }
}

function subtitleName(sub, index) {
  const name = typeof sub.name === "string" ? sub.name.trim() : "";
  const label = name || languageName(sub.lang) || msg("subtitleN", [index + 1]);
  // ASS/TTML SRT'ye çevrilmeden kaydedilir; biçimi belli olsun.
  return ["ass", "ttml"].includes(sub.format) ? label + " (" + sub.format.toUpperCase() + ")" : label;
}

const baseLang = code => String(code || "").toLowerCase().split(/[-_]/)[0];

// Varsayılan: tarayıcı diline uyan > isDefault > yok.
function defaultSubtitle(list) {
  const ui = baseLang(chrome.i18n.getUILanguage?.() || navigator.language);
  return list.find(s => ui && baseLang(s.lang) === ui) || list.find(s => s.isDefault === true) || null;
}

// Kartın seçimi: kullanıcı seçmediyse (undefined) varsayılan; "" = yok.
function selectedSubtitle(c) {
  const list = c.subs || [];
  if (c.subChoice === undefined) return defaultSubtitle(list);
  return list.find(s => s.url === c.subChoice) || null;
}

// "<video adı>.<lang>.srt", dil yoksa "<video adı>.srt" (ASS/TTML kendi uzantısıyla).
// Video gerçekten kaydedildiyse background bu adı Chrome'un verdiği dosya adıyla değiştirir.
function subtitleFileName(title, sub) {
  const base = fileName(title, "x").slice(0, -2);
  const lang = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(String(sub.lang || "")) && !/^und$/i.test(sub.lang) ? sub.lang : null;
  const ext = sub.format === "ass" ? "ass" : sub.format === "ttml" ? "ttml" : "srt";
  return base + (lang ? "." + lang : "") + "." + ext;
}

// quiet: video ile birlikte gönderilirken yalnızca hata gösterilir.
// videos: kartın video adresleri; background doğrudan indirilmiş mp4/webm'nin
// kayıt adını bunlarla chrome.downloads geçmişinde arar.
async function downloadSubtitle(sub, title, quiet = false, videos = []) {
  const subtitle = {
    id: sub.id ?? null, lang: sub.lang ?? null, name: sub.name ?? null, source: sub.source ?? null,
    url: sub.url, format: sub.format ?? null, isDefault: sub.isDefault === true
  };
  try {
    const result = await chrome.runtime.sendMessage({
      target: "subtitle", action: "download", tabId, subtitle, filename: subtitleFileName(title, sub),
      videos: [...new Set(videos.filter(u => typeof u === "string"))]
    });
    if (!result?.ok) setStatus(result?.error || msg("subtitleFailed"), true);
    else if (!quiet) setStatus(msg("subtitleStarted"));
  } catch {
    setStatus(msg("unavailable"), true);
  }
}

async function copyUrl(item) {
  try {
    await navigator.clipboard.writeText(selectedUrl(item));
    setStatus(msg("copied"));
  } catch {
    setStatus(msg("copyFailed"));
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
  let text = msg("reading");
  if (job.total) text = msg("progressCount", [job.done,job.total,Math.floor(100 * job.done / job.total)]);
  if (job.recovering) text = msg("retryTS") + text;
  if (job.downloadId != null) text += msg("saving");
  ui.progressText.textContent = job.running ? text : job.status;
}

// ─── Kart ───────────────────────────────────────────────────────────────────
function iconButton(name, label, className = "icon-btn") {
  const button = el("button", className);
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(name));
  return button;
}

// HLS/mp4/webm indirilebilir; HLS bir iş sürerken beklemeli.
function downloadState(item) {
  if (["mp4", "webm"].includes(item.type)) return { disabled: false, label: msg("download"), hint: "" };
  if (item.type === "hls") {
    const busy = Boolean(job?.running);
    return { disabled: busy, label: msg("download"), hint: busy ? msg("busy") : "" };
  }
  return { disabled: true, label: item.type === "video" ? msg("unknownType") : msg("dashSoon"), hint: "" };
}

// Analiz hatası indirmeyi engellemez: soluk ⓘ, tam metin ipucunda.
function problemOf(item) {
  if (item.meta?.status !== "error") return "";
  return msg("noPreview") + (item.meta.error ? ": " + item.meta.error : "");
}

function createCard() {
  const c = { expanded: false, rowsKey: "" };
  c.root = el("li", "card");

  c.thumb = el("div", "thumb");
  c.img = el("img");
  c.img.alt = "";
  c.img.hidden = true;
  c.placeholder = el("div", "placeholder");
  c.placeholder.append(icon("video"));
  c.duration = el("span", "duration");
  c.warn = el("span", "thumb-warn");
  c.warn.append(icon("info"));
  c.warn.setAttribute("role", "img");
  c.thumb.append(c.img, c.placeholder, c.duration, c.warn);

  const body = el("div", "body");
  const top = el("div", "top");
  c.type = el("span", "badge");
  c.adTag = el("span", "ad-tag", msg("likelyAd"));
  c.more = el("button", "more");
  c.more.setAttribute("aria-expanded", "false");
  c.copy = iconButton("copy", msg("copyUrl"));
  top.append(c.type, c.adTag, c.more, el("span", "spacer"), c.copy);

  const titleRow = el("div", "title-row");
  c.title = el("span", "title");
  c.input = el("input", "title-input");
  c.input.hidden = true;
  c.input.maxLength = 120;
  c.edit = iconButton("edit", msg("editName"));
  titleRow.append(c.title, c.input, c.edit);

  c.quality = el("select", "quality");
  c.quality.setAttribute("aria-label", msg("quality"));
  c.variantKey = "";

  // Altyazı: "CC" etiketi + menü + yalnızca altyazıyı indir.
  c.subRow = el("div", "sub-row");
  c.subRow.hidden = true;
  const cc = el("span", "cc", "CC");
  cc.title = msg("subtitles");
  cc.setAttribute("aria-hidden", "true");
  c.subSelect = el("select", "sub-select");
  c.subSelect.setAttribute("aria-label", msg("subtitles"));
  c.subGet = iconButton("download", msg("subtitleOnly"));
  c.subRow.append(cc, c.subSelect, c.subGet);
  c.subsKey = "";

  c.info = el("div", "info");
  c.note = el("div", "note");

  const actions = el("div", "actions");
  c.download = el("button", "download", msg("download"));
  actions.append(c.info, c.download);

  c.sources = el("ul", "sources");
  c.sources.hidden = true;

  body.append(top, titleRow, c.quality, c.subRow, c.note, actions);
  // Kaynak satırları kartın tam genişliğinde, önizlemenin altında.
  c.root.append(c.thumb, body, c.sources);

  // Olaylar her zaman en güncel ana kaydı kullanır (c.item).
  c.copy.onclick = () => copyUrl(c.item);
  c.download.onclick = async () => {
    // Seçimi tıklama anında al: indirme sürerken menü değişse de bu indirme etkilenmez.
    const sub = selectedSubtitle(c);
    const title = titleOf(c);
    await download(c.item, title);
    if (sub) await downloadSubtitle(sub, title, true, videoUrls(c));
  };
  c.subSelect.onchange = () => {
    c.subChoice = c.subSelect.value;
    updateCard(c, c.group, c.ad);
  };
  c.subGet.onclick = () => {
    const sub = selectedSubtitle(c);
    if (sub) downloadSubtitle(sub, titleOf(c), false, videoUrls(c));
  };
  c.more.onclick = () => {
    c.expanded = !c.expanded;
    updateCard(c, c.group, c.ad);
  };
  c.quality.onchange = () => {
    choices.set(c.item.url, c.quality.value);
    updateCard(c, c.group, c.ad);
  };
  const finishEdit = save => {
    if (c.input.hidden) return;
    const value = c.input.value.trim();
    if (save) c.customTitle = value && value !== c.item.title ? value : undefined;
    c.input.hidden = true;
    c.title.hidden = false;
    updateCard(c, c.group, c.ad);
  };
  // Düzenlerken kaleme basmak önce input'un blur'unu tetiklemesin.
  c.edit.addEventListener("mousedown", event => event.preventDefault());
  c.edit.onclick = () => {
    if (!c.input.hidden) return finishEdit(true);
    c.input.value = titleOf(c);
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

// Gruptaki diğer kaynaklar için kompakt satır.
function sourceRow(c, item) {
  const row = el("li", "source");
  const badge = el("span", "badge", String(item.type || "video").toUpperCase());
  badge.dataset.type = item.type || "video";
  const parts = [];
  const height = bestHeight(item);
  if (height) parts.push(height + "p");
  const size = bestSize(item);
  if (size) parts.push((variantsOf(item)[0]?.estSize ? "~" : "") + formatSize(size));
  const spec = el("span", "source-spec", parts.join(" · ") || "—");
  const link = el("span", "source-url", shortUrl(item.url));
  link.title = item.url;
  row.append(badge, spec, link);
  const problem = problemOf(item);
  if (problem) {
    const warn = el("span", "source-warn");
    warn.append(icon("info"));
    warn.title = problem;
    warn.setAttribute("role", "img");
    warn.setAttribute("aria-label", problem);
    row.append(warn);
  }
  const state = downloadState(item);
  const get = iconButton("download", state.disabled ? state.hint || state.label : msg("downloadSource"));
  get.disabled = state.disabled;
  get.onclick = () => download(item, titleOf(c));
  const copy = iconButton("copy", msg("copyUrl"));
  copy.onclick = () => copyUrl(item);
  row.append(get, copy);
  return row;
}

function updateCard(c, group, ad) {
  const item = group.primary;
  c.group = group;
  c.item = item;
  c.ad = ad;
  const meta = item.meta || {};
  const variants = variantsOf(item);
  const chosen = variants.find(v => v.url === selectedUrl(item));

  // Önizleme: ana kaynağın resmi > gruptaki herhangi bir resim >
  // (analiz sürüyorsa) iskelet > soluk video simgesi.
  const thumb = safeThumb(meta.thumb) ?? group.members.map(m => safeThumb(m.meta?.thumb)).find(Boolean) ?? null;
  if (thumb && c.img.src !== thumb) c.img.src = thumb;
  c.img.hidden = !thumb;
  c.placeholder.hidden = Boolean(thumb);
  c.thumb.classList.toggle("loading", !thumb && (!item.meta || meta.status === "pending"));
  const duration = meta.duration ?? group.members.map(m => m.meta?.duration).find(Number.isFinite);
  c.duration.textContent = formatDuration(duration);
  c.duration.hidden = !c.duration.textContent;
  const problem = problemOf(item);
  c.warn.hidden = !problem;
  c.warn.title = problem;
  c.warn.setAttribute("aria-label", problem);
  c.thumb.title = problem;

  c.type.textContent = String(item.type || "video").toUpperCase();
  c.type.dataset.type = item.type || "video";

  if (c.input.hidden) c.title.textContent = titleOf(c);
  c.title.title = titleOf(c);

  // Reklam görünümü: soluk kart + etiket; nedenler ipucunda.
  c.root.classList.toggle("is-ad", ad.isAd);
  c.adTag.hidden = !ad.isAd;
  c.adTag.title = ad.reasons.join("\n");
  c.root.title = ad.isAd ? msg("adChance",[Math.round(ad.score * 100)]) + "\n" + ad.reasons.join("\n") : "";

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

  // Altyazı menüsü: seçenekler yalnızca liste değişince yeniden kurulur.
  c.subs = subtitlesOf(group);
  const subsKey = c.subs.map(s => s.url + "|" + s.name + "|" + s.lang).join(" ");
  if (subsKey !== c.subsKey) {
    c.subsKey = subsKey;
    const none = el("option", null, msg("subtitleNone"));
    none.value = "";
    c.subSelect.replaceChildren(none, ...c.subs.map((sub, i) => {
      const option = el("option", null, subtitleName(sub, i));
      option.value = sub.url;
      return option;
    }));
  }
  c.subRow.hidden = c.subs.length === 0;
  const sub = selectedSubtitle(c);
  c.subSelect.value = sub ? sub.url : "";
  c.subGet.disabled = !sub;

  // Boyut + çözünürlük satırı.
  const parts = [];
  if (chosen?.estSize) parts.push("~" + formatSize(chosen.estSize));
  else if (item.size) parts.push(formatSize(item.size));
  const height = chosen?.height || meta.height;
  if (height && !chosen) parts.push(height + "p");
  c.info.textContent = parts.join(" · ") || msg("sizeUnknown");

  // Sadece "analiz sürüyor" notu kalır; analiz hatası ⓘ ile gösterilir.
  c.note.textContent = !item.meta || meta.status === "pending" ? msg("analyzing") : "";
  c.note.hidden = !c.note.textContent;

  const state = downloadState(item);
  c.download.textContent = state.label;
  c.download.disabled = state.disabled;
  c.download.title = state.hint;

  // "+N kaynak" ve açılır satırlar. Satırlar sadece içerik değişince yeniden kurulur.
  const others = group.others;
  c.more.hidden = others.length === 0;
  if (!others.length) c.expanded = false;
  c.more.textContent = msg("sourcesCount",[others.length]);
  c.more.title = c.expanded ? msg("hideSources") : msg("showSources");
  c.more.setAttribute("aria-expanded", String(c.expanded));
  c.more.classList.toggle("open", c.expanded);
  c.sources.hidden = !c.expanded;
  const rowsKey = c.expanded
    ? others.map(o => [o.url, o.type, o.size, o.meta?.status, o.meta?.error, bestHeight(o), bestSize(o)].join("|")).join("\n") + "|" + Boolean(job?.running) + "|" + titleOf(c)
    : "";
  if (rowsKey !== c.rowsKey) {
    c.rowsKey = rowsKey;
    c.sources.replaceChildren(...(c.expanded ? others.map(o => sourceRow(c, o)) : []));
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
  // Bağlam gruplamadan ÖNCE, tüm kayıtlardan hesaplanır.
  const durations = listed.map(i => i.meta?.duration).filter(d => Number.isFinite(d) && d > 0);
  const context = { longestDuration: durations.length ? Math.max(...durations) : null };
  // Reklam puanı grubun ana kaynağına göre.
  const visible = groupItems(listed).map((group, index) => ({ group, index, ad: scoreItem(group.primary, context) }));

  // Sıra: ana içerik (uzundan kısaya) → süresi bilinmeyenler → reklamlar
  // (olasılığı en yüksek olan en altta).
  const rank = v => (v.ad.isAd ? 2 : v.ad.unknown ? 1 : 0);
  visible.sort((a, b) =>
    rank(a) - rank(b) ||
    (rank(a) === 2 ? a.ad.score - b.ad.score : durationOf(b.group.primary) - durationOf(a.group.primary)) ||
    a.index - b.index);

  const shown = hideAds ? visible.filter(v => !v.ad.isAd) : visible;
  const hiddenCount = visible.length - shown.length;

  ui.count.textContent = visible.length;
  ui.empty.hidden = visible.length > 0;
  ui.hiddenNote.textContent = hiddenCount ? msg("hiddenCount",[hiddenCount]) : "";
  ui.hiddenNote.hidden = !hiddenCount;

  // Kart, üyelerinden birinin önceki kartıyla eşlenir: ana kaynak değişse de
  // (ör. analiz bitince) kart, düzenlenen ad ve açık satırlar korunur.
  const previous = cardOf;
  cardOf = new Map();
  const used = new Set();
  const shownSet = new Set(shown);
  const wanted = [];
  for (const entry of visible) {
    const { group, ad } = entry;
    let card = group.members.map(m => previous.get(m.url)).find(c => c && !used.has(c));
    if (!card) card = createCard();
    used.add(card);
    for (const m of group.members) cardOf.set(m.url, card);
    updateCard(card, group, ad);
    if (shownSet.has(entry)) wanted.push(card.root);
  }
  for (const node of Array.from(ui.list.children)) {
    if (!wanted.includes(node)) node.remove();
  }
  // Sıra değişmediyse DOM'a dokunma: odak ve açık menüler korunur.
  const current = Array.from(ui.list.children);
  if (current.length !== wanted.length || current.some((node, i) => node !== wanted[i])) {
    ui.list.append(...wanted);
  }
}

// ─── Başlangıç ──────────────────────────────────────────────────────────────
async function init() {
  document.documentElement.lang = chrome.i18n.getMessage("@@ui_locale").replace("_","-");
  document.title = msg("appName");
  buildShell();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (unsupported(tab.url)) {
    ui.empty.textContent = msg("unsupportedSite");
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
  setStatus(msg("listFailed"), true);
});
