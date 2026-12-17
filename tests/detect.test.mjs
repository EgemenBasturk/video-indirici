// detect-main.js'i sahte bir "window" içinde (node:vm) çalıştırıp sınar.
// Çalıştır: node --test tests/detect.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const CODE = readFileSync(new URL("../extension/detect-main.js", import.meta.url), "utf8");
const PAGE = "https://dizi.example/izle/bolum-1";

const M3U8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg0.jpg\n#EXT-X-ENDLIST\n";
const MPD = '<?xml version="1.0"?>\n<!-- yorum -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>';

function makeResponse(body, { url = "", headers = {}, status = 200 } = {}) {
  const res = new Response(body, { status, headers });
  if (url) Object.defineProperty(res, "url", { value: url });
  return res;
}

// routes: url -> () => Response | Error
function setup(routes = {}) {
  const posted = [];
  const listeners = [];
  const fetchCalls = [];

  async function fakeFetch(input) {
    const url = typeof input === "string" ? input : input.url;
    fetchCalls.push(url);
    const route = routes[url];
    if (!route) throw new TypeError("Failed to fetch");
    const value = route();
    if (value instanceof Error) throw value;
    return value;
  }

  class FakeXHR {
    constructor() { this._listeners = {}; this.responseType = ""; }
    open(method, url) { this._url = url; }
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    getResponseHeader(name) { return this._headers?.[name.toLowerCase()] ?? null; }
    send() {
      const r = routes[new URL(this._url, PAGE).href]?.xhr;
      if (!r) return;
      this.status = 200;
      this.responseURL = new URL(this._url, PAGE).href;
      this._headers = r.headers || {};
      if (this.responseType === "arraybuffer") this.response = new TextEncoder().encode(r.body).buffer;
      else { this.responseText = r.body; this.response = r.body; }
      for (const fn of this._listeners.load || []) fn.call(this, {});
    }
  }

  let inner; // vm içinden görünen "window" (dışarıdaki nesnenin proxy'si)
  const win = {
    fetch: fakeFetch,
    XMLHttpRequest: FakeXHR,
    location: { href: PAGE },
    postMessage(data) {
      posted.push(data);
      for (const fn of listeners) fn({ source: inner, data });
    },
    addEventListener(type, fn) { if (type === "message") listeners.push(fn); },
    Response, TextDecoder, TextEncoder, URL, Uint8Array, Promise, Symbol, Object,
    Number, String, Map, Function, TypeError
  };
  win.window = win;
  vm.createContext(win);
  inner = vm.runInContext("window", win);
  vm.runInContext(CODE, win);
  return { win, posted, fetchCalls };
}

const tick = () => new Promise(r => setTimeout(r, 20));
// vm içinde oluşan nesneler başka bir realm'den gelir; düz nesneye çevir.
const found = posted => posted.filter(m => m.source === "video-indirici").map(m => ({ ...m }));

test("sahte .txt uzantılı ve text/plain m3u8 HLS olarak bulunur, URL mutlak olur", async () => {
  const { win, posted } = setup({
    "https://cdn.example/a/playlist.txt": () =>
      makeResponse(M3U8, { url: "https://cdn.example/a/playlist.txt", headers: { "content-type": "text/plain" } })
  });
  await win.fetch("https://cdn.example/a/playlist.txt");
  await tick();
  assert.deepEqual(found(posted), [{
    source: "video-indirici", url: "https://cdn.example/a/playlist.txt", mime: "application/vnd.apple.mpegurl"
  }]);
});

test("sayfa aynı Response nesnesini alır ve gövdesini sorunsuz okur", async () => {
  const original = makeResponse(M3U8, { url: "https://cdn.example/p.jpg", headers: { "content-type": "image/jpeg" } });
  const { win, posted } = setup({ "https://cdn.example/p.jpg": () => original });
  const res = await win.fetch("https://cdn.example/p.jpg");
  assert.equal(res, original);
  assert.equal(await res.text(), M3U8);
  await tick();
  assert.equal(found(posted).length, 1);
});

test("göreli URL, response.url boşsa sayfa adresine göre çözülür; uzantısız octet-stream", async () => {
  const { win, posted } = setup({
    "/api/stream?id=42": () => makeResponse(M3U8, { headers: { "content-type": "application/octet-stream" } })
  });
  await win.fetch("/api/stream?id=42");
  await tick();
  assert.equal(found(posted)[0].url, "https://dizi.example/api/stream?id=42");
});

test("BOM ve boşlukla başlayan m3u8 de tanınır", async () => {
  const { win, posted } = setup({
    "https://cdn.example/x": () => makeResponse("\uFEFF \n" + M3U8, { url: "https://cdn.example/x" })
  });
  await win.fetch("https://cdn.example/x");
  await tick();
  assert.equal(found(posted).length, 1);
});

test("xml başlıklı MPD DASH olarak bulunur", async () => {
  const { win, posted } = setup({
    "https://cdn.example/manifest": () => makeResponse(MPD, { url: "https://cdn.example/manifest", headers: { "content-type": "text/xml" } })
  });
  await win.fetch("https://cdn.example/manifest");
  await tick();
  assert.equal(found(posted)[0].mime, "application/dash+xml");
});

test("aynı URL iki kez istense de bir kez gönderilir", async () => {
  const url = "https://cdn.example/m.txt";
  const { win, posted } = setup({ [url]: () => makeResponse(M3U8, { url }) });
  await win.fetch(url);
  await tick();
  await win.fetch(url);
  await tick();
  assert.equal(found(posted).length, 1);
});

test("Content-Length >= 2MB olan yanıt okunmaz", async () => {
  const url = "https://cdn.example/big.txt";
  const { win, posted } = setup({
    [url]: () => makeResponse(M3U8, { url, headers: { "content-length": String(3 * 1024 * 1024) } })
  });
  const res = await win.fetch(url);
  await tick();
  assert.equal(found(posted).length, 0);
  assert.equal(res.bodyUsed, false);
});

test("video/mp2t segmenti okunmaz; resim kılığındaki TS segmenti binary diye atlanır", async () => {
  const ts = new Uint8Array(188); ts[0] = 0x47;
  const { win, posted } = setup({
    "https://cdn.example/s1.ts": () => makeResponse(ts, { url: "https://cdn.example/s1.ts", headers: { "content-type": "video/mp2t" } }),
    "https://cdn.example/s2.png": () => makeResponse(ts, { url: "https://cdn.example/s2.png", headers: { "content-type": "image/png" } })
  });
  const a = await win.fetch("https://cdn.example/s1.ts");
  const b = await win.fetch("https://cdn.example/s2.png");
  await tick();
  assert.equal(found(posted).length, 0);
  assert.equal((await a.arrayBuffer()).byteLength, 188);
  assert.equal((await b.arrayBuffer()).byteLength, 188);
});

test("normal HTML/JS yanıtları raporlanmaz", async () => {
  const { win, posted } = setup({
    "https://dizi.example/app.js": () => makeResponse("var EXTM3U = 1;", { url: "https://dizi.example/app.js", headers: { "content-type": "text/javascript" } })
  });
  await win.fetch("https://dizi.example/app.js");
  await tick();
  assert.equal(found(posted).length, 0);
});

test("fetch hatası sayfaya aynen iletilir", async () => {
  const boom = new TypeError("ağ hatası");
  const { win } = setup({ "https://cdn.example/err": () => boom });
  await assert.rejects(win.fetch("https://cdn.example/err"), e => e === boom);
});

test("404 yanıtı raporlanmaz", async () => {
  const url = "https://cdn.example/404.m3u8";
  const { win, posted } = setup({ [url]: () => makeResponse(M3U8, { url, status: 404 }) });
  const res = await win.fetch(url);
  await tick();
  assert.equal(res.status, 404);
  assert.equal(found(posted).length, 0);
});

test("clone() hata fırlatsa bile sayfa etkilenmez", async () => {
  const url = "https://cdn.example/weird";
  const { win, posted } = setup({
    [url]: () => {
      const r = makeResponse(M3U8, { url });
      r.clone = () => { throw new Error("klonlanamaz"); };
      return r;
    }
  });
  const res = await win.fetch(url);
  assert.equal(await res.text(), M3U8);
  await tick();
  assert.equal(found(posted).length, 0);
});

test("Request nesnesiyle yapılan fetch de incelenir", async () => {
  const url = "https://cdn.example/req.m3u8";
  const { win, posted } = setup({ [url]: () => makeResponse(M3U8) });
  await win.fetch(new Request(url));
  await tick();
  assert.equal(found(posted)[0]?.url, url);
});

test("XHR (text) ve XHR (arraybuffer) ile gelen playlistler bulunur", async () => {
  const { win, posted } = setup({
    "https://dizi.example/v/1.txt": { xhr: { body: M3U8, headers: { "content-type": "text/plain" } } },
    "https://dizi.example/v/2.bin": { xhr: { body: MPD, headers: {} } }
  });
  const x1 = new win.XMLHttpRequest();
  x1.open("GET", "/v/1.txt");
  x1.send();
  const x2 = new win.XMLHttpRequest();
  x2.responseType = "arraybuffer";
  x2.open("GET", "https://dizi.example/v/2.bin");
  x2.send();
  await tick();
  assert.deepEqual(found(posted).map(m => [m.url, m.mime]), [
    ["https://dizi.example/v/1.txt", "application/vnd.apple.mpegurl"],
    ["https://dizi.example/v/2.bin", "application/dash+xml"]
  ]);
});

test("content.js'in replay isteği bulunanları tekrar gönderir", async () => {
  const url = "https://cdn.example/r.txt";
  const { win, posted } = setup({ [url]: () => makeResponse(M3U8, { url }) });
  await win.fetch(url);
  await tick();
  win.postMessage({ source: "video-indirici-content", type: "replay" });
  assert.equal(found(posted).length, 2);
  assert.equal(found(posted)[1].url, url);
});

test("iki kez yüklenirse fetch iki kez sarılmaz", async () => {
  const url = "https://cdn.example/d.txt";
  const { win, posted } = setup({ [url]: () => makeResponse(M3U8, { url }) });
  vm.runInContext(CODE, win);
  win.postMessage({ source: "video-indirici-content", type: "replay" });
  await win.fetch(url);
  await tick();
  assert.equal(found(posted).length, 1);
});
