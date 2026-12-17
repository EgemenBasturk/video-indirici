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

function observe(tabId, url, contentType, size) {
  if (tabId < 0 || !isVideoUrl(url, contentType)) return;
  enqueue(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return; // İstek işlenirken sekme kapanmış olabilir.
    const key = tabKey(tabId);
    const list = (await session.get(key))[key] || [];
    const item = list.find(entry => entry.url === url);
    const type = videoType(url, contentType);
    if (item) {
      // Aynı adres önce DOM'dan, sonra boyut bilgisiyle ağdan gelebilir.
      const nextSize = size ?? item.size;
      const nextType = contentType && type !== "video" ? type : item.type;
      if (nextSize === item.size && nextType === item.type) return;
      Object.assign(item, { size: nextSize, type: nextType });
    } else {
      list.push({ url, pageUrl: tab.url, type, size: size ?? null, title: tab.title || "Video" });
      // İmzalı URL'leri loglara yazmadan tespiti izleyebiliriz.
      console.info("Video bulundu", { tabId, type, count: list.length });
    }
    await session.set({ [key]: list });
    await badge(tabId, list.length);
  });
}

// Oynatıcılar fetch veya XHR kullanabilir. Yalnızca media isteklerini
// seçmek bunları kaçırır. Hiçbir dinleyici isteği durdurmaz veya değiştirmez.
const filter = { urls: ["<all_urls>"] };
chrome.webRequest.onBeforeRequest.addListener(({ tabId, url }) => {
  observe(tabId, url);
}, filter);

chrome.webRequest.onHeadersReceived.addListener(details => {
  const { tabId, url, responseHeaders = [], statusCode } = details;
  const header = name => responseHeaders.find(h => h.name.toLowerCase() === name)?.value;
  // 206 yanıtında Content-Length yalnızca istenen aralığın uzunluğudur.
  const total = header("content-range")?.match(/\/(\d+)$/)?.[1];
  const bytes = Number(total ?? (statusCode === 200 ? header("content-length") : undefined));
  observe(tabId, url, header("content-type"), Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null);
}, filter, ["responseHeaders"]);

chrome.runtime.onMessage.addListener((message, sender) => {
  // Sekme kimliği sayfadan değil Chrome'un verdiği göndericiden gelir.
  if (message?.kind === "video" && sender.tab && typeof message.url === "string") {
    observe(sender.tab.id, message.url, message.mime);
  }
});

async function clearTab(id) {
  await session.remove(tabKey(id));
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
chrome.tabs.onRemoved.addListener(id => enqueue(() => session.remove(tabKey(id))));

// İki sayfa aynı CDN'yi farklı Referer ile kullanabilir. Bu nedenle tek
// HLS işi yürütürüz. Durumu oturumda saklayarak worker uykusundan koruruz.
const ruleId = 202;
const dnr = chrome.declarativeNetRequest;
const getJob = async () => (await session.get("hls")).hls;
const putJob = hls => session.set({ hls });
const removeHeaders = () => dnr.updateSessionRules({ removeRuleIds: [ruleId] });

async function prepareHosts(job, hosts) {
  const domains = [...new Set([...job.hosts, ...hosts])];
  if (domains.length === job.hosts.length) return;
  const page = new URL(job.pageUrl);
  page.hash = "";
  // Yalnızca eklentinin ilgili sunuculara yaptığı fetch'ler değişsin.
  // Kuralı tek işlemde yenilemek önceki sunucuları da kapsamda tutar.
  await dnr.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId,
      condition: {
        initiatorDomains: [chrome.runtime.id], requestDomains: domains,
        resourceTypes: ["xmlhttprequest"]
      },
      action: { type: "modifyHeaders", requestHeaders: [
        { header: "Referer", operation: "set", value: page.href },
        { header: "Origin", operation: "set", value: page.origin }
      ] }
    }]
  });
  await putJob({ ...job, hosts: domains });
}

async function finish(job, status) {
  // Belge kapanınca Blob adresleri ve devam eden istekler de bırakılır.
  // Chrome dosyayı yazarken belgeyi erken kapatmamak gerekir.
  try {
    await removeHeaders();
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
    await putJob({ ...job, hosts: [], running: false, status });
  }
}

async function startJob(message) {
  const key = tabKey(message.tabId);
  const item = (await session.get(key))[key]?.find(v => v.url === message.url && v.type === "hls");
  if (!item || !/^https?:\/\//i.test(item.pageUrl)) throw Error("Sayfayı yenileyip tekrar deneyin.");
  const job = {
    id: crypto.randomUUID(), tabId: message.tabId, url: item.url, pageUrl: item.pageUrl,
    filename: message.filename, hosts: [], running: true, done: 0, total: 0
  };
  await putJob(job);
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html", reasons: ["BLOBS"],
      justification: "HLS parçalarını birleştirip indirme için Blob adresi oluşturmak."
    });
    const started = await chrome.runtime.sendMessage({ target: "offscreen", action: "start", id: job.id, url: job.url });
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
    case "progress": return putJob({ ...job, done: message.done, total: message.total });
    case "failure": return finish(job, message.error);
    case "cancel":
      if (job.downloadId != null) await chrome.downloads.cancel(job.downloadId);
      else await chrome.runtime.sendMessage({ target: "offscreen", action: "stop" }).catch(() => {});
      return finish(job, "İptal edildi.");
    case "save": {
      // Artık yalnızca yerel Blob okunacak, CDN başlıkları gerekmiyor.
      await removeHeaders();
      const downloadId = await chrome.downloads.download({ url: message.blob, filename: job.filename });
      return putJob({ ...job, downloadId });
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
    () => reply({ ok: true }), error => reply({ ok: false, error: error.message })
  );
  return true;
});

chrome.downloads.onChanged.addListener(delta => {
  const state = delta.state?.current;
  if (!["complete", "interrupted"].includes(state)) return;
  serializeHls(async () => {
    const job = await getJob();
    if (job?.running && job.downloadId === delta.id) {
      await finish(job, state === "complete" ? "İndirildi." : "Dosya kaydı kesildi.");
    }
  });
});

// Worker uyanınca önceki belge çökmüşse kilitli bir iş ve geçici kural
// bırakma. Yaşayan belgenin yürüttüğü indirmeye ise dokunma.
serializeHls(async () => {
  const job = await getJob();
  if (!job?.running) return;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (!contexts.length) await finish(job, "İndirme belgesi kapandı. Tekrar deneyin.");
});
