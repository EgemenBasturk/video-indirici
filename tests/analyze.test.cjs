// Gerçek Chrome ağına dokunmadan aynı ayrıştırıcıyı ve mesaj akışını çalıştır.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const code = name => fs.readFileSync(path.join(__dirname, "../extension", name + ".js"), "utf8");
const root = "https://cdn.example/master.m3u8";
const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:CODECS="avc1.42E01E,mp4a.40.2",RESOLUTION=1280x720,BANDWIDTH=1200000
high.m3u8`;
const media = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:4.25,ilk
a.ts
#EXTINF:5.5,
b.ts
#EXTINF:2.25,
c.ts`;
const event = { addListener() {} };
function setup(fetch) {
  const chrome = { runtime: { onMessage: event, sendMessage: async () => ({ ok: true }) } };
  return new Function("chrome", "fetch", code("offscreen") + "\n" + code("analyze") +
    "\nreturn { mediaDuration, variantList, parsePlaylist, previewSegment }")(chrome, fetch);
}

test("EXTINF toplamı, CRLF ve süre bulunmayan liste", () => {
  const {mediaDuration} = setup();
  assert.equal(mediaDuration(media.replaceAll("\n", "\r\n")), 12);
  assert.equal(mediaDuration(master), null);
});

test("Varyantlar yüksekten düşüğe, CODECS içindeki virgül ve bayt tahmini", () => {
  const {variantList, parsePlaylist} = setup();
  const {variants} = parsePlaylist(master, root);
  assert.deepEqual(variantList(variants, 12), [
    {url:"https://cdn.example/high.m3u8", bandwidth:1200000, resolution:"1280x720",
      height:720, codecs:"avc1.42E01E,mp4a.40.2", estSize:1800000},
    {url:"https://cdn.example/low/index.m3u8", bandwidth:400000, resolution:"640x360",
      height:360, codecs:null, estSize:600000}
  ]);
  assert.equal(variantList(variants, null)[0].estSize, null);
});

test("Önizleme en düşük kaliteyi ve ortadaki parçayı alır", async () => {
  const calls = [];
  const {previewSegment} = setup(async url => {
    calls.push(url);
    return new Response(url === root ? master : url.endsWith(".ts") ? "ts" : media);
  });
  const meta = {};
  await previewSegment({url:root}, meta, new AbortController().signal);
  assert.deepEqual(calls, [root, "https://cdn.example/low/index.m3u8", "https://cdn.example/low/b.ts"]);
  assert.equal(meta.duration, 12);
  assert.equal(meta.variants[0].estSize, 1800000);
});

test("Desteklenmeyen parçada süre ve varyantlar korunur", async () => {
  const {previewSegment} = setup(async url => new Response(url === root ? master : media.replace("a.ts","a.m4s")));
  const meta = {};
  await assert.rejects(previewSegment({url:root}, meta, new AbortController().signal), /fMP4/);
  assert.equal(meta.duration, 12);
  assert.equal(meta.variants.length, 2);
});

test("Sonradan gelen master gruplar ve listede olmayan varyant indirilebilir", async () => {
  const url = "https://cdn.example/high.m3u8";
  const item = {url:root, type:"hls", pageUrl:"https://page.example/show", title:"Dizi",
    meta:{isMaster:true, variants:[{url}]}};
  const store = {"videos:1":[item]};
  const sent = [];
  let changed, saved;
  const chrome = {
    runtime:{onMessage:event, getContexts:async () => [{}], sendMessage:async msg => sent.push(msg)},
    tabs:{onUpdated:event,onRemoved:event},
    offscreen:{closeDocument:async () => {}},
    action:{}, downloads:{onChanged:{addListener(fn){changed=fn;}},download:async args => {saved=args;return 7;}},
    storage:{session:{get:async () => store, set:async fields => Object.assign(store, fields)}},
    webRequest:{onBeforeRequest:event,onHeadersReceived:event},
    declarativeNetRequest:{updateSessionRules:async () => {}}
  };
  const api = new Function("chrome", code("background") +
    "\nreturn { groupVariants, startJob, handleHls, hlsQueue, drained:() => hlsQueue }")(chrome);
  await api.hlsQueue;
  const child = {url,meta:{isMaster:false}};
  api.groupVariants([child,item]);
  assert.equal(child.meta.parent, root);
  item.meta.variants[0].hasSeparateAudio = true;
  await assert.rejects(api.startJob({url,tabId:1}), /Ayrı ses kanallı yayın/);
  item.meta.variants[0].hasSeparateAudio = false;
  await api.startJob({url,tabId:1});
  assert.equal(sent[0].url,url);
  assert.equal(store.hls.pageUrl,item.pageUrl);
  assert.equal(store.hls.filename,"Dizi.mp4");
  await api.handleHls({id:store.hls.id,action:"save",mime:"video/mp2t",blob:"blob:test"});
  assert.equal(saved.filename,"Dizi.ts");
  changed({id:7,state:{current:"complete"}});
  await api.drained();
  assert.equal(store.hls.status,"mp4'e çevrilemedi, .ts kaydedildi");
});

test("Kuyruk iki analizle sınırlı, aynı URL tek istek, kurallar ayrı ve geçici", async () => {
  const sent = [], rules = new Set(), releases = [];
  const store = {};
  const chrome = {
    runtime:{
      onMessage:event, getContexts:async () => [{}],
      sendMessage(msg) {
        sent.push(msg.url);
        return new Promise(resolve => releases.push(() => resolve({...msg.meta, status:"done"})));
      }
    },
    tabs:{onUpdated:event,onRemoved:event}, downloads:{onChanged:event},
    storage:{session:{get:async () => store, set:async fields => Object.assign(store, fields)}},
    webRequest:{onBeforeRequest:event,onHeadersReceived:event},
    declarativeNetRequest:{async updateSessionRules({removeRuleIds,addRules = []}) {
      removeRuleIds.forEach(id => rules.delete(id));
      addRules.forEach(rule => rules.add(rule.id));
    }}
  };
  const api = new Function("chrome", code("background") +
    "\nreturn {scheduleAnalysis, emptyMeta, hlsQueue}")(chrome);
  await api.hlsQueue;
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const list = store["videos:1"] = [1,2,3].map(i => ({
    url:root + "?v=" + i, type:"hls", pageUrl:"https://page.example/", meta:api.emptyMeta()
  }));
  for (const item of [...list, list[0]]) api.scheduleAnalysis("videos:1",item);
  await turn();
  assert.equal(sent.length,2);
  assert.deepEqual(rules,new Set([301,302]));
  releases.shift()();
  await turn();
  assert.deepEqual(sent,list.map(v => v.url));
  releases.forEach(release => release());
  await turn();
  assert.equal(rules.size,0);
  assert.ok(list.every(v => v.meta.status === "done"));
});
