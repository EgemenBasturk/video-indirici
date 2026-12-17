// node --test tests/hls.test.cjs
// Tarayıcı ve dış ağ olmadan gerçek offscreen kodunu çalıştırıyoruz.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../extension/offscreen.js"), "utf8");
function load(fetch) {
  const chrome = { runtime: { onMessage: { addListener() {} } } };
  return new Function("chrome", "fetch", source +
    "\nreturn {parsePlaylist, assemble, decrypt, importKey, request}")(chrome, fetch);
}
const base = "https://media.example/list/main.m3u8";
const {parsePlaylist, decrypt, importKey} = load();

test("Anahtar değişimi, göreli URL ve iki IV biçimi", async () => {
  const {segments} = parsePlaylist(`#EXTM3U
#EXT-X-MEDIA-SEQUENCE:258
#EXT-X-KEY:METHOD=AES-128,URI="../a,b.key"
first.ts
#EXT-X-KEY:METHOD=AES-128,URI="b.key",IV=0xabc
second.ts
#EXT-X-KEY:METHOD=NONE
third.ts`, base);
  assert.equal(segments[0].key.url, "https://media.example/a,b.key");
  assert.equal(segments[2].key, null);
  const raw = crypto.getRandomValues(new Uint8Array(16));
  const enc = await crypto.subtle.importKey("raw", raw, "AES-CBC", false, ["encrypt"]);
  const dec = await importKey(raw);
  for (const [index, number] of [258, 0xabc].entries()) {
    const iv = new Uint8Array(16);
    new DataView(iv.buffer).setUint32(12, number);
    const bytes = await crypto.subtle.encrypt({name:"AES-CBC", iv}, enc, Buffer.from("deneme"));
    assert.equal(Buffer.from(await decrypt(bytes, dec, segments[index])).toString(), "deneme");
  }
});

test("Desteklenmeyen listeler reddedilir", () => {
  for (const tag of ['MAP:URI="init.mp4"', 'KEY:METHOD=SAMPLE-AES',
    'SESSION-KEY:METHOD=AES-128,KEYFORMAT="com.widevine"', 'BYTERANGE:100']) {
    assert.throws(() => parsePlaylist("#EXTM3U\n#EXT-X-" + tag + "\na.ts", base), /desteklenmiyor/);
  }
});

test("Yüksek bant genişliği, altı paralel istek ve sıralı Blob", async () => {
  let active = 0, peak = 0;
  const {assemble} = load(async url => {
    if (url === base) return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9\nlow\n#EXT-X-STREAM-INF:BANDWIDTH=12\nhi/list");
    if (url.endsWith("/hi/list")) return new Response("#EXTM3U\n" + Array.from("01234567", i => i + ".ts").join("\n"));
    assert.match(url, /\/list\/hi\/\d.ts$/);
    peak = Math.max(peak, ++active);
    const i = url.at(-4);
    await new Promise(resolve => setTimeout(resolve, 10 - Number(i)));
    active--;
    return new Response(i);
  });
  const blob = await assemble(base, new AbortController().signal, async () => {});
  assert.equal(peak, 6);
  assert.equal(await blob.text(), "01234567");
});

test("Üç başarısız deneme ve iptalden sonra yeni istek yok", async () => {
  let count = 0;
  const {request} = load(async () => { count++; return new Response("", {status:503}); });
  await assert.rejects(request(base, new AbortController().signal), /3 deneme/);
  await assert.rejects(request(base, AbortSignal.abort()), {name:"AbortError"});
  assert.equal(count, 3);
});

test("Yavaş akışta her dolu parça 30 saniyelik sayacı yeniler", async () => {
  // Gerçek zaman beklemeden başlık ve her veri parçası için 20 saniye geçsin.
  let clock = 0, deadline, resets = 0, fired;
  const timer = (fn, ms) => {
    assert.equal(ms,30000);
    fired = fn;
    deadline = clock + ms;
    return ++resets;
  };
  function tick() {
    clock += 20000;
    if (clock >= deadline) fired();
  }
  const fetch = async (_, {signal}) => {
    tick();
    let index = 0;
    return {ok:true, body:{getReader:() => ({async read() {
      tick();
      signal.throwIfAborted();
      return index++ < 3 ? {value:Uint8Array.of(index)} : {done:true};
    }})}};
  };
  const request = new Function("chrome","fetch","setTimeout","clearTimeout",source+"\nreturn request")(
    {runtime:{onMessage:{addListener(){}}}},fetch,timer,() => {});
  const {data} = await request(base,new AbortController().signal);
  assert.equal(clock,100000);
  assert.equal(resets,5);
  assert.deepEqual([...new Uint8Array(data)],[1,2,3]);
});
