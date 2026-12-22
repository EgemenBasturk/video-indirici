// Offscreen belgesi yalnızca runtime API'sini kullanabilir. Durumu
// kaydetmeden veya popup'a yanıt vermeden önce kullanıcı diline çevir.
const messageKeys = new Map(Object.entries({
  "Önce devam eden HLS indirmesini bitirin.": "busy",
  "Sayfayı yenileyip tekrar deneyin.": "refresh",
  "İndirme belgesi yanıt vermedi.": "docNoReply",
  "İptal edildi.": "cancelled",
  "İndirildi.": "saved",
  "MP4 kaydedildi. Yayında yalnızca ses var.": "onlyAudio",
  "MP4 kaydedildi. Yayında ses izi yok.": "onlyVideo",
  "mp4'e çevrilemedi, .ts kaydedildi": "savedTs",
  "Dosya kaydı kesildi.": "interrupted",
  "Bu tür için önizleme desteklenmiyor.": "unsupportedPreview",
  "Analiz belgesi yanıt vermedi.": "analysisReply",
  "İndirme belgesi kapandı. Tekrar deneyin.": "docClosed",
  "Analiz oturumu kapandı.": "analysisClosed",
  "Önizleme için parça bulunamadı.": "noPreviewSegment",
  "Parçada görüntü izi bulunamadı.": "noVideoTrack",
  "Oynatılabilir kare bulunamadı.": "noFrame",
  "Görüntü boyutu alınamadı.": "noDimensions",
  "Video açılamadı veya kodek desteklenmiyor.": "unsupportedCodec",
  "Analiz 15 saniyede tamamlanamadı.": "analysisTimeout",
  "Listede adres eksik.": "missingUrl",
  "Adres türü desteklenmiyor.": "urlType",
  "Geçerli bir M3U8 listesi bulunamadı.": "badPlaylist",
  "Geçersiz bayt aralığı.": "badRange",
  "Geçersiz bayt konumu.": "badOffset",
  "SAMPLE-AES veya DRM korumalı yayın desteklenmiyor.": "drm",
  "Şifreli MAP için IV gerekli.": "missingIv",
  "fMP4 desteklenmiyor.": "badFmp4",
  "Geçersiz AES IV değeri.": "badIv",
  "AES-128 anahtarı 16 bayt olmalı.": "badKey",
  "30 saniyedir veri gelmiyor.": "idle",
  "Boş yanıt": "emptyResponse",
  "Yanlış Range yanıtı.": "wrongRange",
  "Eksik Range yanıtı.": "shortRange",
  "3 deneme başarısız. ": "attempts",
  "Geçersiz liste zinciri.": "chain",
  "Listede parça bulunamadı.": "noSegments",
  "Boş medya listesi.": "emptyPlaylist",
  "Yayın içinde init segmenti değişti.": "initChanged",
  "Yayın izleri değişti.": "tracksChanged",
  "MP4 parçası üretilemedi.": "noMp4Segment",
  "İndirme durduruldu.": "stopped",
  "Geçersiz MP4 kutusu.": "badBox",
  "Eksik MP4 örneği.": "sampleMissing",
  "MP4 örnekleri veri sınırını aşıyor.": "outOfBounds",
  "MP4 izi boş.": "emptyTrack",
  "Video önizlemesi oluşturmak ve HLS parçalarını Blob olarak birleştirmek.": "offscreenReason"
}));
function userMessage(text) {
  const key = messageKeys.get(text);
  if (key) return chrome.i18n?.getMessage(key) || text;
  const prefix = "3 deneme başarısız. ";
  if (text?.startsWith(prefix)) return userMessage(prefix) + userMessage(text.slice(prefix.length));
  return text;
}
function unsupported(url) {
  try { return /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com)$/i.test(new URL(url).hostname.replace(/\.$/,"")); }
  catch { return false; }
}

// URL'nin sorgu kısmı imza veya başka bir dosya adı içerebilir.
// Bu yüzden sadece yolun sonuna bakar, indirme için tam URL'yi saklarız.
function isVideoUrl(url, contentType = "") {
  let address;
  try {
    address = new URL(url);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(address.protocol)) return false;

  const path = address.pathname;
  // Yayın parçaları da video/* dönebilir. MIME kontrolünden önce ele!
  if (/\.(ts|m4s)$/i.test(path)) return false;

  // Yeni uzantıları buraya ekleyebilirsin. $ yolun sonunu belirtir.
  if (/\.(mp4|webm|m3u8|mpd)$/i.test(path)) return true;

  // Uzantısız adreslerde yanıt başlığına güveniyoruz.
  // Örneğin "video/mp4; charset=utf-8" içindeki parametreleri at.
  const mime = normalizeMime(contentType);
  return mime.startsWith("video/") || [
    "application/vnd.apple.mpegurl", "application/x-mpegurl", "application/dash+xml"
  ].includes(mime);
}

function normalizeMime(value = "") {
  return value.split(";")[0].trim().toLowerCase();
}

// Bilinmeyen video biçimlerine yanlışlıkla .mp4 uzantısı vermeyelim.
function videoType(url, contentType) {
  const path = new URL(url).pathname.toLowerCase();
  const mime = normalizeMime(contentType);
  if (mime.endsWith("mpegurl") || path.endsWith(".m3u8")) return "hls";
  if (mime === "application/dash+xml" || path.endsWith(".mpd")) return "dash";
  if (mime === "video/webm" || path.endsWith(".webm")) return "webm";
  if (mime === "video/mp4" || path.endsWith(".mp4")) return "mp4";
  return "video";
}

// Worker uykuya geçince belleği silinir. Listeyi tarayıcı oturumunda tutuyoruz.
const session = chrome.storage.session;
const tabKey = id => "videos:" + id;

// İki istek aynı anda eski listeyi okuyup birbirinin kaydını ezmesin.
// Temizleme de aynı sıraya girer. Hata olursa sonraki işler devam eder.
let pending = Promise.resolve();
function enqueue(job) {
  pending = pending.then(job).catch(error => console.error("Kayıt hatası", error));
}

function badge(tabId, count) {
  return chrome.action.setBadgeText({ tabId, text: count ? String(count) : "" });
}

function bareUrl(url) {
  return url.split(/[?#]/, 1)[0];
}

function visibleCount(list) {
  return list.filter(item => !item.meta?.parent).length;
}

function subtitleFormat(url, mime) {
  const byMime = {"text/vtt":"vtt", "application/x-subrip":"srt", "text/srt":"srt","application/ttml+xml":"ttml"};
  const ext = bareUrl(url).match(/\.(vtt|srt|ass|ssa|ttml|dfxp)$/i)?.[1].toLowerCase();
  return byMime[normalizeMime(mime)] || ({ssa:"ass",dfxp:"ttml"})[ext] || ext || null;
}

function subtitleName(lang) {
  if (!lang) return "";
  try {
    const name = new Intl.DisplayNames([lang],{type:"language"}).of(lang);
    return name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
  } catch { return lang; }
}

function guessLang(url) {
  const aliases = {tr:"tr",tur:"tr",turkish:"tr","türkçe":"tr",en:"en",eng:"en",english:"en",
    de:"de",deu:"de",german:"de",fr:"fr",fra:"fr",french:"fr",es:"es",spa:"es",spanish:"es"};
  const address = new URL(url);
  let text = address.pathname + " " + address.search;
  try { text = decodeURIComponent(text); } catch {}
  return text.toLowerCase().split(/[^a-züç]+/).map(token => aliases[token]).find(Boolean) || null;
}

function attachSubtitles(list,pool) {
  // Master'ın kendisine ait seçeneklerini koru. Dosya havuzunu en uzun
  // ana videoya bağla, süreler sonradan öğrenilirse sahipliği yeniden hesapla.
  const owners = list.filter(v => !v.meta?.parent && (v.meta?.isMaster || ["mp4","webm"].includes(v.type)));
  owners.sort((a,b) => (b.meta?.duration || 0) - (a.meta?.duration || 0));
  for (const item of list) {
    if (!item.meta) continue;
    const subs = (item.meta.subtitles || []).filter(s => s.source === "hls");
    if (item === owners[0]) {
      for (const sub of pool) if (!subs.some(s => s.url === sub.url)) subs.push(sub);
    }
    item.meta.subtitles = subs;
  }
}

function observeSubtitle(tabId,url,format,details = {}) {
  if (tabId < 0 || typeof url !== "string" || !/^https?:\/\//i.test(url) || unsupported(url)) return;
  enqueue(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || unsupported(tab.url)) return;
    const key = tabKey(tabId), poolKey = "subs:"+tabId, partKey = "parts:"+tabId;
    const stored = await session.get([key,poolKey,partKey]);
    const parts = new Set(stored[partKey]);
    if (parts.has(url) || parts.has(bareUrl(url))) return;
    const pool = stored[poolKey] || [];
    const old = pool.find(s => s.url === url);
    const lang = details.lang || old?.lang || guessLang(url);
    const sub = {id:old?.id || crypto.randomUUID(), url, lang, format:format || old?.format || null,
      name:details.name || old?.name || subtitleName(lang), source:details.source === "track" ? "track" : old?.source || "file",
      isDefault:details.source === "track" ? !!details.isDefault : !!old?.isDefault};
    if (old) Object.assign(old,sub); else pool.push(sub);
    const list = (stored[key] || []).filter(v => v.url !== url);
    attachSubtitles(list,pool);
    await session.set({[key]:list,[poolKey]:pool});
    await badge(tabId,visibleCount(list));
  });
}

function observe(tabId, url, contentType, size) {
  const format = subtitleFormat(url,contentType);
  if (format) return observeSubtitle(tabId,url,format);
  if (tabId < 0 || unsupported(url) || !isVideoUrl(url, contentType)) return;
  enqueue(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || unsupported(tab.url)) return; // İstek işlenirken sekme kapanmış olabilir.
    const key = tabKey(tabId);
    const partKey = "parts:" + tabId;
    const stored = await session.get([key, partKey, "subs:"+tabId]);
    const pool = stored["subs:"+tabId] || [];
    if (pool.some(sub => sub.url === url)) return;
    const list = stored[key] || [];
    const known = new Set(stored[partKey]);
    const item = list.find(entry => entry.url === url);
    const type = videoType(url, contentType);
    const path = new URL(url).pathname;
    const directType = type === "video" ? item?.type : type;
    const tiny = item?.type !== "hls" && ["mp4", "webm"].includes(directType)
      && size != null && size < 65536;
    if (tiny || /(?:^|\/)init(?:[./_-]|$)|\.(?:m4i|cmfv)$/i.test(path) || known.has(bareUrl(url)) || known.has(url)) {
      if (tiny) known.add(url);
      if (item) list.splice(list.indexOf(item), 1);
      if (tiny || item) {
        await session.set({[key]:list, [partKey]:[...known]});
        await badge(tabId,visibleCount(list));
      }
      return;
    }
    if (item) {
      // Aynı adres önce DOM'dan, sonra boyut bilgisiyle ağdan gelebilir.
      const nextSize = size ?? item.size;
      // İçerik taramasının bulduğu gizli HLS listesini genel bir
      // video/mp4 başlığıyla tekrar doğrudan dosyaya çevirmeyelim.
      const nextType = contentType && type !== "video" && item.type !== "hls" ? type : item.type;
      if (nextSize === item.size && nextType === item.type) return;
      if (nextType !== item.type) {
        item.meta = emptyMeta();
        groupVariants(list);
      }
      Object.assign(item, { size: nextSize, type: nextType });
    } else {
      list.push({ url, pageUrl: tab.url, type, size: size ?? null, title: tab.title || "Video", meta: emptyMeta() });
      groupVariants(list);
      // İmzalı URL'leri loglara yazmadan tespiti izleyebiliriz.
      console.info("Video bulundu", { tabId, type, count: list.length });
    }
    attachSubtitles(list,pool);
    await session.set({ [key]: list });
    if (!item) scheduleAnalysis(key, list.at(-1));
    else if (item.meta?.status === "pending") scheduleAnalysis(key, item);
    await badge(tabId, visibleCount(list));
  });
}

// Oynatıcılar fetch veya XHR kullanabilir. Yalnızca media isteklerini
// seçmek bunları kaçırır. Hiçbir dinleyici isteği durdurmaz veya değiştirmez.
const filter = { urls: ["<all_urls>"] };
chrome.webRequest.onBeforeRequest.addListener(({ tabId, url, initiator }) => {
  if (unsupported(initiator)) return;
  observe(tabId, url);
}, filter);

chrome.webRequest.onHeadersReceived.addListener(details => {
  const { tabId, url, responseHeaders = [], statusCode } = details;
  if (unsupported(details.initiator)) return;
  const header = name => responseHeaders.find(h => h.name.toLowerCase() === name)?.value;
  // 206 yanıtında Content-Length yalnızca istenen aralığın uzunluğudur.
  const total = header("content-range")?.match(/\/(\d+)$/)?.[1];
  const bytes = Number(total ?? (statusCode === 200 ? header("content-length") : undefined));
  observe(tabId, url, header("content-type"), Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null);
}, filter, ["responseHeaders"]);

chrome.runtime.onMessage.addListener((message, sender) => {
  // Sekme kimliği sayfadan değil Chrome'un verdiği göndericiden gelir.
  if (!unsupported(sender.url) && message?.kind === "subtitle" && sender.tab && typeof message.url === "string") {
    observeSubtitle(sender.tab.id,message.url,subtitleFormat(message.url,message.mime),message);
  }
  if (!unsupported(sender.url) && message?.kind === "video" && sender.tab && typeof message.url === "string") {
    observe(sender.tab.id, message.url, message.mime);
  }
});

async function clearTab(id) {
  forgetQueued(tabKey(id));
  await session.remove([tabKey(id), "parts:" + id, "subs:" + id, "saved:" + id]);
  await badge(id, 0).catch(() => {}); // Kapanan sekmenin rozeti zaten yoktur.
}

chrome.tabs.onUpdated.addListener((id, change) => {
  // Yenilemede de eski sayfanın bağlantılarını temizle.
  if (change.status === "loading") enqueue(() => clearTab(id));
  // Sayfa başlığı ilk ağ isteğinden sonra belli olabilir.
  if (change.title) enqueue(async () => {
    const key = tabKey(id);
    const list = (await session.get(key))[key];
    if (list?.length) {
      for (const item of list) item.title = change.title;
      await session.set({ [key]: list });
    }
  });
});

// Sekmeler arasında geçmek listeyi silmez: video zaten yüklendiyse
// geri dönünce ağ isteği tekrarlanmaz, liste boş kalırdı.
// Liste yalnızca sayfa yenilenince (yukarıda) veya sekme kapanınca silinir.
chrome.tabs.onRemoved.addListener(id => enqueue(() => clearTab(id)));

// İki sayfa aynı CDN'yi farklı Referer ile kullanabilir. Bu nedenle tek
// HLS işi yürütürüz. Durumu oturumda saklayarak worker uykusundan koruruz.
const ruleId = 202;
const dnr = chrome.declarativeNetRequest;
const getJob = async () => (await session.get("hls")).hls;
const putJob = hls => session.set({ hls });
const removeHeaders = () => dnr.updateSessionRules({ removeRuleIds: [ruleId] });

async function prepareHosts(job, hosts, id = ruleId) {
  const domains = [...new Set([...job.hosts, ...hosts])];
  if (domains.length === job.hosts.length) return;
  const page = new URL(job.pageUrl);
  page.hash = "";
  // Yalnızca eklentinin ilgili sunuculara yaptığı fetch'ler değişsin.
  // Kuralı tek işlemde yenilemek önceki sunucuları da kapsamda tutar.
  await dnr.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{
      id,
      condition: {
        initiatorDomains: [chrome.runtime.id], requestDomains: domains,
        resourceTypes: id === ruleId ? ["xmlhttprequest"] : ["xmlhttprequest", "media"]
      },
      action: { type: "modifyHeaders", requestHeaders: [
        { header: "Referer", operation: "set", value: page.href },
        { header: "Origin", operation: "set", value: page.origin }
      ] }
    }]
  });
  if (id === ruleId) await putJob({ ...job, hosts: domains });
  else job.hosts = domains;
}

// ─── Kayıt yolu (altyazı adını videonun gerçek dosya adıyla eşlemek için) ───
const SAVED_PATH_TIMEOUT = 10000;
const pathWaiters = new Map(); // downloadId → filename geldiğinde çağrılacaklar
chrome.downloads.onChanged.addListener(delta => {
  const name = delta.filename?.current;
  if (name && pathWaiters.has(delta.id)) pathWaiters.get(delta.id).forEach(fn => fn(name));
});

// Chrome'un indirme için belirlediği tam yolu döndürür; zaman aşımında null.
// Ad hemen belli olabilir (search) ya da sonradan onChanged ile gelir.
async function waitForSavedPath(downloadId, timeout = SAVED_PATH_TIMEOUT) {
  if (downloadId == null || !chrome.downloads.search) return null;
  return new Promise(resolve => {
    let done = false, timer, poll;
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer); clearTimeout(poll);
      const list = (pathWaiters.get(downloadId) || []).filter(fn => fn !== finish);
      list.length ? pathWaiters.set(downloadId, list) : pathWaiters.delete(downloadId);
      resolve(value || null);
    };
    pathWaiters.set(downloadId, [...(pathWaiters.get(downloadId) || []), finish]);
    timer = setTimeout(() => finish(null), timeout);
    const check = async () => {
      const [item] = await chrome.downloads.search({ id: downloadId }).catch(() => []);
      if (item?.filename) return finish(item.filename);
      if (!done) poll = setTimeout(check, 250);
    };
    check();
  });
}

// saved:<tabId> = { videoUrl|masterUrl|varyantUrl: tam yol }
async function rememberSavedPath(job, savedPath) {
  const savedKey = "saved:" + job.tabId, key = tabKey(job.tabId);
  const stored = await session.get([savedKey, key]);
  const map = stored[savedKey] || {};
  const item = (stored[key] || []).find(v => v.url === job.url || v.meta?.variants?.some(o => o.url === job.url));
  for (const url of [job.url, item?.url, ...(item?.meta?.variants || []).map(o => o.url)]) if (url) map[url] = savedPath;
  await session.set({ [savedKey]: map });
}

// Altyazının sahibi olan videonun bilinen kayıt yolu: önce bu işin yolu, sonra
// saved:<tabId> haritası, en son popup'ın doğrudan indirdiği mp4/webm'ler (geçmiş).
async function savedPathFor(message, owner, videoJob, sameVideo) {
  if (sameVideo && videoJob?.savedPath) return videoJob.savedPath;
  const urls = [...new Set([owner.url, ...(owner.meta?.variants || []).map(v => v.url),
    ...(Array.isArray(message.videos) ? message.videos : [])].filter(u => typeof u === "string" && /^https?:\/\//i.test(u)))];
  const savedKey = "saved:" + message.tabId;
  const map = (await session.get(savedKey))[savedKey] || {};
  const hit = urls.find(u => map[u]);
  if (hit) return map[hit];
  // Popup videoyu az önce başlatmış olabilir: kayıt adı henüz boşsa onu bekle.
  let best = null;
  for (const url of urls) {
    // En yeni kayıt silinmiş/kesilmiş olabilir: son birkaç kayıttan ilk geçerli olanı al.
    const found = await chrome.downloads.search?.({ url, orderBy: ["-startTime"], limit: 10 }).catch(() => []) ?? [];
    const item = found.find(d => d.state !== "interrupted" && d.exists !== false);
    if (!item) continue;
    if (!best || String(item.startTime) > String(best.startTime)) best = item;
  }
  if (!best) return null;
  return best.filename || await waitForSavedPath(best.id);
}

// Altyazı dosya adı: "<video temel adı>.<lang>.<uzantı>", dil yoksa "<ad>.<uzantı>".
// Temel ad videonun gerçek kayıt yolundan (klasörsüz, uzantısız); yoksa popup'ın adından.
const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
// macOS'ta Finder, VLC'ye dosya yolunu NFD (ayrışık: "o"+"¨") olarak verir; VLC
// klasördeki altyazı adlarını bayt bayt karşılaştırdığı için NFC (Chrome'un yazdığı)
// "Bölüm.tr.srt" eşleşmez ve altyazı otomatik yüklenmez. Altyazı adını NFD yazmak
// bunu çözer (video adı NFC kalabilir; dosya sistemi ikisini aynı dosya sayar).
// Windows/Linux'ta yollar NFC gelir: orada dokunma.
let platformOs;
async function isMac() {
  // Bilinmiyorsa (API yok/hata) NFC'de kal: en kötü ihtimalle eski davranış.
  if (platformOs === undefined) {
    try { platformOs = (await chrome.runtime.getPlatformInfo())?.os ?? null; }
    catch { platformOs = null; }
  }
  return platformOs === "mac";
}

function subtitleFilename({ savedPath, requested, lang, extension, nfd = false }) {
  const code = LANG_TAG.test(String(lang || "")) && !/^und$/i.test(lang) ? lang : null;
  let base;
  if (savedPath) {
    base = String(savedPath).split(/[\\/]/).pop().replace(/\.[^.]*$/, "");
  } else {
    base = String(requested || "").split(/[\\/]/).pop().replace(/\.(srt|vtt|ass|ssa|ttml|dfxp|txt)$/i, "");
    const tail = base.match(/\.([a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i);
    if (tail && (/^und$/i.test(tail[1]) || (code && tail[1].toLowerCase() === code.toLowerCase()))) base = base.slice(0, -tail[0].length);
  }
  base = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "") || "subtitle";
  const name = base + (code ? "." + code : "") + "." + (extension || "srt");
  return nfd ? name.normalize("NFD") : name;
}

// Video sonrasında kuyruğa alınan altyazı: hata olursa kullanıcı popup'taki
// iş satırında görsün (eskiden yalnızca konsola gidiyordu).
function queueSubtitle(message) {
  serializeHls(() => downloadSubtitle(message)).catch(async error => {
    console.error("Altyazı", error);
    const job = await getJob();
    if (job) await putJob({ ...job, status: [job.status, chrome.i18n.getMessage("subtitleFailed") || "Altyazı indirilemedi.",
      userMessage(error.message)].filter(Boolean).join(" · ") });
  });
}

// cancelled: kullanıcı videoyu iptal ettiyse bekleyen altyazılar da bırakılır.
// Hata ile bittiyse altyazılar yine iner (başlangıç zamanı bilinmediği için basePts=0).
async function finish(job, status, { cancelled = false } = {}) {
  const { pendingSubtitles = [], ...rest } = job;
  // Belge kapanınca Blob adresleri ve devam eden istekler de bırakılır.
  // Chrome dosyayı yazarken belgeyi erken kapatmamak gerekir.
  try {
    await removeHeaders();
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
    await putJob({ ...rest, hosts: [], running: false, status:userMessage(status) });
    paused = false;
    pump();
  }
  if (!cancelled) for (const pending of pendingSubtitles) queueSubtitle(pending);
}

async function startJob(message) {
  const key = tabKey(message.tabId);
  const list = (await session.get(key))[key] || [];
  // Oynatıcı yalnızca bir kaliteyi istemiş olabilir. Diğer kalitelerin
  // URL'leri ana kayıtta doğrulanır, indirme seçilen adresten yapılır.
  // Popup doğrudan kalite URL'sini yolladığında medya listesi ses
  // grubunu içermediği için ana kaydın bilgisini burada denetliyoruz.
  const item = list.find(v => v.url === message.url && v.type === "hls") ||
    list.find(v => v.type === "hls" && v.meta?.variants.some(variant => variant.url === message.url));
  if (!item || !/^https?:\/\//i.test(item.pageUrl)) throw Error("Sayfayı yenileyip tekrar deneyin.");
  const job = {
    id: crypto.randomUUID(), tabId: message.tabId, url: message.url, pageUrl: item.pageUrl, title: item.title,
    filename: message.filename || (item.title.replace(/[\\/:*?"<>|]/g, "_") + ".mp4"), hosts: [], running: true, done: 0, total: 0
  };
  paused = true;
  try {
    await putJob(job);
    // Ayrı kural kimlikleri aynı CDN'deki başlık çakışmasını tek başına
    // önlemez. Çalışan analizlerin kurallarını kaldırmasını bekle.
    await Promise.allSettled([...running.values()].map(task => task.promise));
    await ensureDocument();
    // URL tek başına bir medya listesi olabilir. Analiz başarısızsa
    // aynı sekmedeki olası ana listeleri indirme öncesinde doğrula.
    const known = list.find(v => v.meta?.variants?.some(option => option.url === job.url));
    const candidates = known ? [known.url] : item.meta?.isMaster ? [] : list.filter(v =>
      v.type === "hls" && v.url !== job.url && v.meta?.status !== "done" &&
      !v.meta?.variants?.length && !v.meta?.parent).map(v => v.url);
    const started = await chrome.runtime.sendMessage({
      target: "offscreen", action: "start", id: job.id, url: job.url, candidates
    });
    if (!started) throw Error("İndirme belgesi yanıt vermedi.");
  } catch (error) {
    await finish(job, error.message);
    throw error;
  }
}

async function handleHls(message) {
  const job = await getJob();
  if (message.action === "start") {
    if (job?.running) throw Error("Önce devam eden HLS indirmesini bitirin.");
    return startJob(message);
  }
  // İptal edilen bir işten geç gelen mesaj yeni işi değiştirmesin.
  if (!job?.running || job.id !== message.id) return;
  switch (message.action) {
    case "hosts": return prepareHosts(job, message.hosts);
    case "progress": return putJob({ ...job, done: message.done, total: message.total, recovering: Boolean(message.recovering) });
    case "failure": return finish(job, message.error);
    case "cancel":
      if (job.downloadId != null) await chrome.downloads.cancel(job.downloadId);
      else await chrome.runtime.sendMessage({ target: "offscreen", action: "stop" }).catch(() => {});
      return finish(job, "İptal edildi.", { cancelled: true });
    case "save": {
      // Artık yalnızca yerel Blob okunacak, CDN başlıkları gerekmiyor.
      await removeHeaders();
      // Dosyanın gerçek türünü dönüşüm tamamlanınca öğreniyoruz.
      const fallback = message.mime === "video/mp2t";
      const filename = job.filename.replace(/\.(ts|mp4)$/i, "") + (fallback ? ".ts" : ".mp4");
      const downloadId = await chrome.downloads.download({ url: message.blob, filename });
      // Chrome çakışmada " (1)" ekleyebilir ya da kullanıcı başka ad seçebilir: altyazı
      // adı bu gerçek yoldan türetilir. Kuyruğun içinde bekliyoruz ki bu arada gelen
      // altyazı istekleri de yolu hazır bulsun (en fazla SAVED_PATH_TIMEOUT).
      const savedPath = await waitForSavedPath(downloadId);
      const { pendingSubtitles = [], ...rest } = (await getJob()) || job;
      await putJob({ ...rest, downloadId, filename, fallback, basePts:fallback ? 0 : message.basePts ?? 0, savedPath, singleTrack: message.singleTrack ?? null, recovering: false });
      if (savedPath) await rememberSavedPath(job, savedPath);
      // Video sürerken istenen altyazılar artık doğru başlangıç zamanıyla (basePts) inebilir.
      // Bu kuyruğun içindeyiz; altyazıları sıranın sonuna ekle ki bu iş önce bitsin.
      for (const pending of pendingSubtitles) queueSubtitle(pending);
      return;
    }
  }
}

// Başlatma, iptal ve hızlı ilerleme mesajları birbirini geçmesin.
let hlsQueue = Promise.resolve();
function serializeHls(task) {
  const result = hlsQueue.then(task);
  hlsQueue = result.catch(error => console.error("HLS", error));
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== "hls") return;
  // Sayfadan gelen video bildirimleri indirme komutu veremez.
  const from = ["start", "cancel"].includes(message.action) ? "popup.html" : "offscreen.html";
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL(from)) return;
  serializeHls(() => handleHls(message)).then(
    () => reply({ ok: true }), error => reply({ ok: false, error: userMessage(error.message) })
  );
  return true;
});

chrome.downloads.onChanged.addListener(delta => {
  const state = delta.state?.current;
  if (!["complete", "interrupted"].includes(state)) return;
  serializeHls(async () => {
    const job = await getJob();
    if (job?.running && job.downloadId === delta.id) {
      let success = "İndirildi.";
      if (job.singleTrack === "audio") success = "MP4 kaydedildi. Yayında yalnızca ses var.";
      if (job.singleTrack === "video") success = "MP4 kaydedildi. Yayında ses izi yok.";
      if (job.fallback) success = "mp4'e çevrilemedi, .ts kaydedildi";
      await finish(job, state === "complete" ? success : "Dosya kaydı kesildi.");
    }
  });
});

// İki analiz aynı anda belge açmaya çalışırsa tek oluşturma işlemini paylaşır.
let opening;
function ensureDocument() {
  if (!opening) {
    opening = (async () => {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
      if (!contexts.length) await chrome.offscreen.createDocument({
        url: "offscreen.html", reasons: ["BLOBS"],
        justification: userMessage("Video önizlemesi oluşturmak ve HLS parçalarını Blob olarak birleştirmek.")
      });
    })().finally(() => { opening = null; });
  }
  return opening;
}

function emptyMeta() {
  return {
    status: "pending", error: null, duration: null, thumb: null,
    width: null, height: null, isMaster: false, hasSeparateAudio: false, variants: [], parent: null
  };
}

// Yeni kayıt veya analiz sonucu hangi sırayla gelirse gelsin aynı grupları üret.
function groupVariants(list) {
  const parents = new Map();
  const renditions = new Map();
  for (const item of list) {
    if (item.meta?.isMaster) {
      for (const url of item.meta.renditions || []) renditions.set(url,item.url);
      for (const variant of item.meta.variants) parents.set(variant.url, item.url);
    }
  }
  for (const item of list) {
    if (item.meta && !item.meta.isMaster) {
      item.meta.parent = parents.get(item.url) || renditions.get(item.url) || null;
      if (renditions.has(item.url)) item.meta.kind = "audio";
    }
  }
}

const slots = [301, 302];
const queue = [];
const running = new Map();
let paused = true;

// Sayfadan ayrılınca artık gösterilmeyecek önizlemeleri başlatma.
function forgetQueued(key) {
  for (let i = queue.length - 1; i >= 0; i--) {
    queue[i].keys.delete(key);
    if (!queue[i].keys.size) queue.splice(i, 1);
  }
  for (const task of running.values()) task.keys.delete(key);
}

function scheduleAnalysis(key, item) {
  // Aynı URL iki sekmede bekliyorsa sonucu ikisine de dağıt.
  const existing = [...running.values(), ...queue].find(task => task.url === item.url);
  if (existing) {
    existing.keys.add(key);
    if (queue.includes(existing)) existing.type = item.type;
    return;
  }
  queue.push({ keys: new Set([key]), url: item.url, type: item.type, pageUrl: item.pageUrl, hosts: [] });
  pump();
}

function pump() {
  if (paused) return;
  for (const id of slots) {
    if (running.has(id)) continue;
    // Aynı sayfanın analizleri aynı başlık değerlerini kullanabilir.
    const other = running.values().next().value;
    const index = queue.findIndex(task => !other || other.pageUrl === task.pageUrl);
    if (index < 0) return;
    const [task] = queue.splice(index, 1);
    running.set(id, task);
    task.promise = runAnalysis(id, task).finally(() => {
      running.delete(id);
      pump();
    });
  }
}

async function runAnalysis(id, task) {
  const { url, type, pageUrl } = task;
  let meta = emptyMeta();
  try {
    if (!["hls", "mp4", "webm"].includes(type)) throw Error("Bu tür için önizleme desteklenmiyor.");
    await ensureDocument();
    await prepareHosts(task, [new URL(url).hostname], id);
    const result = await chrome.runtime.sendMessage({
      target: "offscreen", action: "analyze", id, url, type, pageUrl, meta
    });
    if (!result) throw Error("Analiz belgesi yanıt vermedi.");
    meta = result;
  } catch (error) {
    meta.status = "error";
    meta.error = error.message;
  } finally {
    await dnr.updateSessionRules({ removeRuleIds: [id] }).catch(error => console.error("Analiz kuralı", error));
  }
  // Eski listeyi yazmak, analiz sürerken bulunan videoları silerdi.
  enqueue(async () => {
    for (const key of task.keys) {
      const list = (await session.get(key))[key] || [];
      const item = list.find(v => v.url === url && v.meta?.status === "pending");
      if (!item) continue;
      if (item.type !== type) {
        scheduleAnalysis(key, item);
        continue;
      }
      const {partUrls = [], ...details} = meta;
      item.meta = { ...details, error:userMessage(details.error) };
      const tabId = Number(key.slice("videos:".length));
      const partKey = "parts:" + tabId;
      const known = new Set((await session.get(partKey))[partKey]);
      for (const part of partUrls) {
        known.add(part);
        known.add(bareUrl(part));
      }
      const kept = list.filter(v => !known.has(v.url) && !known.has(bareUrl(v.url)));
      groupVariants(kept);
      const poolKey = "subs:"+tabId;
      const pool = ((await session.get(poolKey))[poolKey] || []).filter(sub =>
        !known.has(sub.url) && !known.has(bareUrl(sub.url)));
      attachSubtitles(kept,pool);
      await session.set({ [key]: kept, [partKey]: [...known], [poolKey]:pool });
      await badge(tabId,visibleCount(kept));
    }
  });
}

// Varyant, parça ve anahtar farklı sunucularda olabilir. Her yeni
// sunucunun kuralı kurulmadan offscreen isteğe başlamaz.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.action !== "analysisHosts" || sender.url !== chrome.runtime.getURL("offscreen.html")) return;
  const task = running.get(message.id);
  if (!task) {
    reply({ ok: false });
    return;
  }
  prepareHosts(task, [message.host], message.id).then(
    () => reply({ ok: true }), error => reply({ ok: false, error: userMessage(error.message) })
  );
  return true;
});

// Worker uyandığında kalıcı olmayan kuyruğu oturum kayıtlarından kur.
serializeHls(async () => {
  const job = await getJob();
  // Önceki sürüm çöktüyse OPFS'te kalmış olabilecek tek yedeği kaldır.
  if (!job?.running && globalThis.navigator?.storage?.getDirectory) {
    await navigator.storage.getDirectory().then(root => root.removeEntry("hls-backup.ts"))
      .catch(error => { if (error.name !== "NotFoundError") console.warn(error); });
  }
  await dnr.updateSessionRules({ removeRuleIds: [...slots, 401] });
  if (job?.running) {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!contexts.length) await finish(job, "İndirme belgesi kapandı. Tekrar deneyin.");
  } else {
    paused = false;
  }
  const stored = await session.get(null);
  for (const [key, list] of Object.entries(stored)) {
    if (!key.startsWith("videos:")) continue;
    for (const item of list) {
      if (item.meta?.status === "pending") scheduleAnalysis(key, item);
    }
  }
  pump();
});

// Başlık kuralları aynı CDN üzerinde çakışabileceğinden alt yazının ağ
// işlemini indirme komutlarıyla sırala ve analizler bitince başlat.
let subtitleJob;
async function downloadSubtitle(message) {
  const list = (await session.get(tabKey(message.tabId)))[tabKey(message.tabId)] || [];
  const owner = list.find(v => v.meta?.subtitles?.some(sub => sub.url === message.subtitle?.url));
  const sub = owner?.meta.subtitles.find(s => s.url === message.subtitle.url);
  if (!sub) throw Error(chrome.i18n.getMessage("subUnavailable"));
  const videoJob = await getJob();
  if (videoJob?.running && videoJob.pageUrl !== owner.pageUrl) throw Error(userMessage("Önce devam eden HLS indirmesini bitirin."));
  const sameVideo = videoJob?.tabId === message.tabId && (videoJob.url === owner.url ||
    owner.meta.variants?.some(v => v.url === videoJob.url));
  // HLS altyazısının zamanları videonun ilk karesine (basePts) göre hizalanır.
  // Video hâlâ iniyorsa bu değer henüz yok: isteği işe ekle, video kaydedilince inecek.
  if (sameVideo && videoJob.running && videoJob.basePts === undefined) {
    const pendingSubtitles = (videoJob.pendingSubtitles || []).filter(p => p.subtitle?.url !== message.subtitle.url);
    await putJob({ ...videoJob, pendingSubtitles: [...pendingSubtitles, message] });
    return;
  }
  paused = true;
  try {
    await Promise.allSettled([...running.values()].map(task => task.promise));
    subtitleJob = {pageUrl:owner.pageUrl,hosts:[]};
    await ensureDocument();
    const basePts = sameVideo ? videoJob.basePts ?? 0 : 0;
    const result = await chrome.runtime.sendMessage({target:"subtitleOffscreen",subtitle:sub,basePts});
    if (!result?.ok) throw Error(userMessage(result?.error || "İndirme durduruldu."));
    // Ad videonun gerçek dosya adıyla eşleşsin (VLC/IINA otomatik yükler); aynı adlı
    // eski dosya bu videonun altyazısıdır, " (1)" eklenmesin diye üzerine yazılır.
    const savedPath = await savedPathFor(message, owner, videoJob, sameVideo);
    const filename = subtitleFilename({ savedPath, requested: message.filename, lang: sub.lang, extension: result.extension, nfd: await isMac() });
    await chrome.downloads.download({url:result.url,filename,conflictAction:"overwrite"});
  } finally {
    subtitleJob = null;
    try { await dnr.updateSessionRules({removeRuleIds:[401]}); }
    finally {
      if (!videoJob?.running) {
        await chrome.offscreen.closeDocument().catch(() => {});
        paused = false;
        pump();
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message,sender,reply) => {
  if (sender.id !== chrome.runtime.id) return;
  let work;
  if (message.target === "subtitle" && message.action === "download" && sender.url === chrome.runtime.getURL("popup.html")) {
    work = serializeHls(() => downloadSubtitle(message));
  } else if (message.action === "subtitleHosts" && subtitleJob && sender.url === chrome.runtime.getURL("offscreen.html")) {
    work = prepareHosts(subtitleJob,message.hosts,401);
  } else return;
  work.then(() => reply({ok:true}),error => reply({ok:false,error:userMessage(error.message)}));
  return true;
});
