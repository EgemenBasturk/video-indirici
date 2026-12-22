// background.js: video (HLS) inerken istenen altyazının ertelenmesi.
// Video işi sürerken basePts henüz yok → istek job.pendingSubtitles'a girer;
// offscreen 'save' basePts ile gelince altyazı o basePts ile indirilir.
//   node --test tests/subtitle-defer.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
const pageUrl = "https://belgesel.example/izle/3";
const master = "https://cdn.example/s3/master.m3u8";
const variant = "https://cdn.example/s3/720p/index.m3u8";
const subTr = { id: "s1", lang: "tr", name: "Türkçe", source: "hls", url: "https://cdn.example/s3/subs/tr/index.m3u8", format: "vtt", isDefault: true };
const subEn = { id: "s2", lang: "en", name: "English", source: "hls", url: "https://cdn.example/s3/subs/en/index.m3u8", format: "vtt", isDefault: false };
const event = { addListener() {} };

// Sahte chrome ile background.js'i yükler. store: chrome.storage.session içeriği.
// rename(item): Chrome'un vereceği tam yol (çakışmada " (1)" vb.). lateName: yol
// search'te boş kalır, yalnızca bu kadar ms sonra onChanged filename deltası ile gelir.
// history: önceden (popup'tan doğrudan) yapılmış indirmeler.
async function setup({ job = null, rename = item => "/Users/k/Downloads/" + item.filename, lateName = 0, history = [], os = "linux" } = {}) {
  const store = {
    "videos:1": [{
      url: master, type: "hls", pageUrl, title: "Belgesel",
      meta: { status: "done", isMaster: true, variants: [{ url: variant, height: 720 }], subtitles: [subTr, subEn] }
    }],
    hls: job
  };
  const handlers = [], downloads = [], offscreenCalls = [], closed = [], changed = [];
  const records = history.map((h, i) => ({ id: 100 + i, state: "complete", exists: true, startTime: "2026-12-22T10:00:0" + i + "Z", ...h }));
  const pick = keys => keys == null ? structuredClone(store)
    : Object.fromEntries([].concat(keys).filter(k => k in store).map(k => [k, structuredClone(store[k])]));
  const chrome = {
    runtime: {
      id: "test", getURL: p => "chrome-extension://test/" + p,
      getPlatformInfo: async () => ({ os }),
      onMessage: { addListener: fn => handlers.push(fn) },
      getContexts: async () => [{}],
      // background → offscreen: altyazıyı çevirip Blob adresi döndürür.
      sendMessage: async msg => {
        if (msg.target === "subtitleOffscreen") {
          offscreenCalls.push(msg);
          return { ok: true, url: "data:text/plain;base64,MQ==", extension: "srt" };
        }
        return { ok: true };
      }
    },
    offscreen: { createDocument: async () => {}, closeDocument: async () => { closed.push(true); } },
    tabs: { get: async () => ({ url: pageUrl }), onUpdated: event, onRemoved: event },
    action: { setBadgeText: async () => {} },
    downloads: {
      onChanged: { addListener: fn => changed.push(fn) }, cancel: async () => {},
      download: async item => {
        downloads.push(item);
        const record = { id: downloads.length, url: item.url, state: "in_progress", exists: true, filename: "", startTime: new Date().toISOString() };
        records.push(record);
        const path = rename(item);
        if (!lateName) record.filename = path;
        else setTimeout(() => { record.filename = path; changed.forEach(fn => fn({ id: record.id, filename: { previous: "", current: path } })); }, lateName);
        return record.id;
      },
      search: async q => records.filter(r => (q.id == null || r.id === q.id) && (q.url == null || r.url === q.url))
        .sort((a, b) => String(b.startTime).localeCompare(String(a.startTime))).slice(0, q.limit ?? Infinity).map(r => ({ ...r }))
    },
    storage: { session: {
      get: async keys => pick(keys),
      set: async data => { Object.assign(store, structuredClone(data)); },
      remove: async keys => { [].concat(keys).forEach(k => delete store[k]); }
    } },
    webRequest: { onHeadersReceived: event, onBeforeRequest: event },
    declarativeNetRequest: { updateSessionRules: async () => {} },
    i18n: { getMessage: key => key === "subUnavailable" ? "Bu altyazı artık yok." : "" }
  };
  const app = new Function("chrome", source + "\nreturn { queue: () => hlsQueue };")(chrome);
  // Kuyruk boşalana kadar bekle (kuyruğa iş eklendikçe yeni zincir oluşur).
  async function drain() {
    for (let i = 0; i < 20; i++) {
      const q = app.queue();
      await q.catch(() => {});
      await new Promise(r => setImmediate(r));
      if (q === app.queue()) return;
    }
  }
  function send(msg, from) {
    return new Promise(resolve => {
      const sender = { id: "test", url: chrome.runtime.getURL(from) };
      const answered = handlers.map(fn => fn(msg, sender, resolve)).some(r => r === true);
      if (!answered) resolve(undefined);
    });
  }
  const askSubtitle = (sub, extra = {}) => send({ target: "subtitle", action: "download", tabId: 1, subtitle: sub,
    filename: "Belgesel" + (sub.lang ? "." + sub.lang : "") + ".srt", ...extra }, "popup.html");
  const save = basePts => send({ target: "hls", action: "save", id: "j1", blob: "blob:video", mime: "video/mp4", basePts }, "offscreen.html");
  await drain(); // açılıştaki kuyruk görevi
  return { store, downloads, offscreenCalls, closed, askSubtitle, save, send, drain, records };
}

const runningJob = (extra = {}) => ({ id: "j1", tabId: 1, url: variant, pageUrl, title: "Belgesel",
  filename: "Belgesel.mp4", hosts: [], running: true, done: 3, total: 10, ...extra });

test("(1) video sürerken altyazı istenir → hemen inmez, pendingSubtitles'ta 1 kayıt; aynı altyazı iki kez → yine 1", async () => {
  const app = await setup({ job: runningJob() });
  const first = await app.askSubtitle(subTr);
  assert.equal(first?.ok, true);
  await app.drain();
  assert.equal(app.offscreenCalls.length, 0, "offscreen'e gitmemeli");
  assert.equal(app.downloads.length, 0, "indirme olmamalı");
  assert.equal(app.store.hls.pendingSubtitles.length, 1);
  assert.equal(app.store.hls.pendingSubtitles[0].subtitle.url, subTr.url);

  await app.askSubtitle(subTr);
  await app.drain();
  assert.equal(app.store.hls.pendingSubtitles.length, 1, "aynı altyazı tekrar eklenmemeli");
  assert.equal(app.store.hls.running, true, "video işi bozulmamalı");
});

test("(2) 'save' basePts=900000 ile gelir → altyazı offscreen'e basePts=900000 ile gider ve indirilir", async () => {
  const app = await setup({ job: runningJob() });
  await app.askSubtitle(subTr);
  await app.askSubtitle(subEn);
  await app.drain();
  assert.equal(app.store.hls.pendingSubtitles.length, 2);

  const saved = await app.save(900000);
  assert.equal(saved?.ok, true);
  await app.drain();
  assert.deepEqual(app.offscreenCalls.map(c => [c.subtitle.url, c.basePts]), [[subTr.url, 900000], [subEn.url, 900000]]);
  assert.deepEqual(app.downloads.map(d => d.filename), ["Belgesel.mp4", "Belgesel.tr.srt", "Belgesel.en.srt"],
    "önce video, sonra altyazılar");
  assert.equal(app.store.hls.basePts, 900000);
  assert.equal(app.store.hls.pendingSubtitles, undefined, "kuyruk temizlenmeli");
  assert.equal(app.closed.length, 0, "video indirmesi sürerken offscreen kapanmamalı");

  // save'den sonra (video dosyası yazılırken) istenen altyazı beklemeden, aynı basePts ile iner.
  await app.askSubtitle(subTr);
  await app.drain();
  assert.equal(app.offscreenCalls.at(-1).basePts, 900000);
  assert.equal(app.downloads.length, 4);
});

test("(2b) TS yedeğine düşen video: basePts 0 ile iner", async () => {
  const app = await setup({ job: runningJob() });
  await app.askSubtitle(subTr);
  await app.send({ target: "hls", action: "save", id: "j1", blob: "blob:video", mime: "video/mp2t", basePts: 900000 }, "offscreen.html");
  await app.drain();
  assert.equal(app.offscreenCalls[0].basePts, 0);
  assert.equal(app.downloads[0].filename, "Belgesel.ts");
});

test("(3) video işi yokken altyazı doğrudan basePts=0 ile iner ve belge kapanır", async () => {
  const app = await setup();
  const result = await app.askSubtitle(subTr);
  assert.equal(result?.ok, true, result?.error);
  await app.drain();
  assert.equal(app.offscreenCalls.length, 1);
  assert.equal(app.offscreenCalls[0].basePts, 0);
  assert.deepEqual(app.downloads.map(d => d.filename), ["Belgesel.tr.srt"]);
  assert.equal(app.closed.length, 1, "iş yoksa offscreen kapatılmalı");
});

test("(4) başka sayfanın HLS işi sürerken altyazı isteği hata verir, kuyruğa girmez", async () => {
  const app = await setup({ job: runningJob({ tabId: 2, url: "https://baska.example/x.m3u8", pageUrl: "https://baska.example/izle" }) });
  const result = await app.askSubtitle(subTr);
  assert.equal(result?.ok, false);
  assert.match(result.error, /devam eden HLS/);
  await app.drain();
  assert.equal(app.offscreenCalls.length, 0);
  assert.equal(app.downloads.length, 0);
  assert.equal(app.store.hls.pendingSubtitles, undefined);
});

// Video iptal edilirse bekleyen altyazılar da bırakılır (kullanıcı durmak istedi).
test("(5) video iptal edilirse bekleyen altyazı inmez ve iş temizlenir", async () => {
  const app = await setup({ job: runningJob() });
  await app.askSubtitle(subTr);
  await app.drain();
  await app.send({ target: "hls", action: "cancel", id: "j1" }, "popup.html");
  await app.drain();
  assert.equal(app.offscreenCalls.length, 0);
  assert.equal(app.store.hls.pendingSubtitles, undefined);
});

// Video hata ile biterse altyazı kaybolmaz: başlangıç zamanı bilinmediği için basePts=0 ile iner.
test("(6) video başarısız olursa bekleyen altyazı yine iner (basePts=0)", async () => {
  const app = await setup({ job: runningJob() });
  await app.askSubtitle(subTr);
  await app.drain();
  await app.send({ target: "hls", action: "failure", id: "j1", error: "HTTP 403" }, "offscreen.html");
  await app.drain();
  assert.equal(app.offscreenCalls.length, 1);
  assert.equal(app.offscreenCalls[0].basePts, 0);
  assert.equal(app.store.hls.pendingSubtitles, undefined);
});

// ─── Altyazı adı = videonun gerçek kayıt adı ───
const mp4 = "https://cdn.example/s3/film.mp4";
const subFile = { id: "f1", lang: "tr", name: "Türkçe", source: "file", url: "https://cdn.example/s3/film.tr.vtt", format: "vtt", isDefault: false };
const subNoLang = { id: "f2", lang: null, name: "", source: "track", url: "https://cdn.example/s3/cc.vtt", format: "vtt", isDefault: false };
function addMp4(app) {
  app.store["videos:1"].push({ url: mp4, type: "mp4", pageUrl, title: "Film", meta: { status: "done", subtitles: [subFile, subNoLang] } });
}

test("ad: video 'Bölüm 3 (1).mp4' kaydedilince bekleyen altyazı 'Bölüm 3 (1).tr.srt', overwrite", async () => {
  const app = await setup({ job: runningJob({ filename: "Bölüm 3.mp4" }),
    rename: () => "/Users/k/Downloads/Diziler/Bölüm 3 (1).mp4" });
  await app.askSubtitle(subTr, { filename: "Bölüm 3.tr.srt" });
  await app.save(900000);
  await app.drain();
  assert.equal(app.downloads[0].filename, "Bölüm 3.mp4");
  assert.equal(app.downloads[0].conflictAction, undefined, "video uniquify (varsayılan) kalmalı");
  assert.equal(app.downloads[1].filename, "Bölüm 3 (1).tr.srt");
  assert.equal(app.downloads[1].conflictAction, "overwrite");
  assert.equal(app.store.hls.savedPath, "/Users/k/Downloads/Diziler/Bölüm 3 (1).mp4");
  assert.deepEqual(Object.keys(app.store["saved:1"]).sort(), [master, variant].sort());
  // Video bittikten sonra aynı karttan ⬇ ile istenen altyazı da aynı adı alır.
  await app.askSubtitle(subEn, { filename: "Bölüm 3.en.srt" });
  await app.drain();
  assert.equal(app.downloads.at(-1).filename, "Bölüm 3 (1).en.srt");
});

test("ad: filename deltası gecikmeli gelse de (onChanged) doğru ad", async () => {
  const app = await setup({ job: runningJob(), lateName: 300, rename: () => "/Users/k/Downloads/Belgesel (2).mp4" });
  await app.askSubtitle(subTr);
  await app.save(900000);
  await app.drain();
  for (let i = 0; i < 50 && app.downloads.length < 2; i++) { await new Promise(r => setTimeout(r, 20)); await app.drain(); }
  assert.equal(app.downloads[1].filename, "Belgesel (2).tr.srt");
  assert.equal(app.offscreenCalls[0].basePts, 900000);
});

test("ad: popup'tan doğrudan indirilen mp4'ün sonra ⬇ ile altyazısı aynı temel ad", async () => {
  const app = await setup({ history: [
    { url: mp4, filename: "/Users/k/Downloads/eski.mp4", state: "interrupted" },
    { url: mp4, filename: "/Users/k/Downloads/Film (3).mp4" },
    { url: mp4, filename: "/Users/k/Downloads/silinmis.mp4", exists: false }
  ] });
  addMp4(app);
  await app.askSubtitle(subFile, { filename: "Film.tr.srt", videos: [mp4] });
  await app.drain();
  assert.deepEqual(app.downloads.map(d => [d.filename, d.conflictAction]), [["Film (3).tr.srt", "overwrite"]]);
});

test("ad: video hiç inmediyse popup'ın adı; dil yoksa '<ad>.srt'", async () => {
  const app = await setup();
  addMp4(app);
  await app.askSubtitle(subFile, { filename: "Film.tr.srt", videos: [mp4] });
  await app.askSubtitle(subNoLang, { filename: "Film.srt", videos: [mp4] });
  await app.askSubtitle(subNoLang, { filename: "Film.und.srt", videos: [mp4] }); // eski popup biçimi
  await app.drain();
  assert.deepEqual(app.downloads.map(d => d.filename), ["Film.tr.srt", "Film.srt", "Film.srt"]);
  assert.ok(app.downloads.every(d => d.conflictAction === "overwrite"));
});

test("ad: dil yoksa kayıtlı videonun adıyla '<ad>.srt'", async () => {
  const app = await setup({ history: [{ url: mp4, filename: "C:\\Users\\k\\Downloads\\Film.v2 (1).mp4" }] });
  addMp4(app);
  await app.askSubtitle(subNoLang, { filename: "Film.srt", videos: [mp4] });
  await app.drain();
  assert.equal(app.downloads[0].filename, "Film.v2 (1).srt");
});

// macOS: Finder VLC'ye yolu NFD verir; altyazı adı NFD yazılmazsa VLC otomatik yüklemez.
// (Gerçek VLC 3.0.24 ile doğrulandı: NFD yol + NFC altyazı → bulamadı; NFD altyazı → buldu.)
test("ad: macOS'ta altyazı adı NFD yazılır, video adına dokunulmaz", async () => {
  const app = await setup({ os: "mac", job: runningJob({ filename: "Bölüm İzle - Türkçe.mp4" }) });
  await app.askSubtitle(subTr, { filename: "Bölüm İzle - Türkçe.tr.srt" });
  await app.save(900000);
  await app.drain();
  const video = app.downloads[0].filename, sub = app.downloads[1].filename;
  assert.equal(video, "Bölüm İzle - Türkçe.mp4".normalize("NFC"));
  assert.equal(sub, "Bölüm İzle - Türkçe.tr.srt".normalize("NFD"));
  assert.notEqual(sub, sub.normalize("NFC"), "ad gerçekten ayrışık (NFD) olmalı");
});

test("ad: Windows'ta altyazı adı NFC kalır", async () => {
  const app = await setup({ os: "win", job: runningJob({ filename: "Bölüm İzle - Türkçe.mp4" }),
    rename: item => "C:\\Users\\k\\Downloads\\" + item.filename });
  await app.askSubtitle(subTr, { filename: "Bölüm İzle - Türkçe.tr.srt" });
  await app.save(900000);
  await app.drain();
  assert.equal(app.downloads[1].filename, "Bölüm İzle - Türkçe.tr.srt".normalize("NFC"));
});
