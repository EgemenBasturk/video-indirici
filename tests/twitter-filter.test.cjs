const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const code = name => fs.readFileSync(path.join(__dirname,"../extension",name+".js"),"utf8");
const fixture = path.join(__dirname,"fixtures/fmp4-split");
const base = "https://cdn.example/";
const event = {addListener(){}};

async function setup(playlists = {}) {
  const store = {}, badges = {};
  const chrome = {
    action:{setBadgeText:async ({tabId,text}) => {badges[tabId]=text;}},
    runtime:{onMessage:event,getContexts:async()=>[{}],sendMessage:async msg => {
      const meta = {...msg.meta,status:"done"};
      if (msg.type === "hls") {
        const parsed = inspect({base:msg.url,data:playlists[msg.url] ?? fs.readFileSync(path.join(fixture,new URL(msg.url).pathname),"utf8")},meta);
        meta.isMaster = parsed.variants.length > 0;
        meta.variants = parsed.variants;
      }
      return meta;
    }},
    tabs:{get:async()=>({url:"https://x.com/post"}),onUpdated:event,onRemoved:event},
    downloads:{onChanged:event},webRequest:{onBeforeRequest:event,onHeadersReceived:event},
    declarativeNetRequest:{updateSessionRules:async()=>{}},
    storage:{session:{get:async()=>structuredClone(store),set:async data=>Object.assign(store,structuredClone(data)),
      remove:async keys=>keys.forEach(key=>delete store[key])}}
  };
  const inspect = new Function("chrome",code("offscreen")+"\n"+code("analyze")+"\nreturn inspectPlaylist")(chrome);
  const api = new Function("chrome",code("background")+
    "\nreturn {observe,clearTab,start:hlsQueue, async drain(){await pending; while(running.size || queue.length) await new Promise(r=>setTimeout(r,1));await pending;}}")(chrome);
  await api.start;
  return {...api,store,badges};
}

test("Boyut sonradan gelince küçük dosya silinir ve tekrar eklenmez",async()=>{
  const api=await setup();
  const url=base+"clip.mp4";
  api.observe(1,url);
  await api.drain();
  assert.equal(api.store["videos:1"].length,1);
  api.observe(1,url,"video/mp4",827);
  api.observe(1,url);
  api.observe(2,url,"video/mp4",65536);
  for(const name of ["init.mp4","init/123","video.m4i","video.cmfv"]) api.observe(1,base+name,"video/mp4");
  await api.drain();
  assert.equal(api.store["videos:1"].length,0);
  assert.equal(api.store["videos:2"].length,1);
  await api.clearTab(1);
  api.observe(1,url);
  await api.drain();
  assert.equal(api.store["videos:1"].length,1);
});

for(const first of [true,false]) test("fmp4-split tek görünür kart, master önce: "+first,{
  skip:!fs.existsSync(fixture)
},async()=>{
  const api=await setup();
  const master=base+"master.m3u8", audio=base+"audio/index.m3u8", video=base+"v360/index.m3u8";
  const segment=base+"v360/"+fs.readdirSync(path.join(fixture,"v360")).find(n=>n.endsWith(".m4s"));
  // Farklı imzalarla görülen aynı CDN yolu da parça olarak tanınmalı.
  const disguised=base+"v360/opaque.mp4";
  const inspect=new Function("chrome",code("offscreen")+"\n"+code("analyze")+"\nreturn inspectPlaylist")({runtime:{onMessage:event}});
  const meta={};
  inspect({base:video,data:'#EXTM3U\n#EXT-X-MAP:URI="opaque.mp4?q=1"\n'+segment},meta);
  assert.ok(meta.partUrls.includes(disguised+"?q=1"));
  for(const url of first?[master,audio,video]:[video,audio,master]){
    api.observe(1,url);
    await api.drain();
  }
  api.observe(1,base+"audio/init.mp4","video/mp4");
  await api.drain();
  const list=api.store["videos:1"];
  assert.deepEqual(list.filter(v=>!v.meta.parent).map(v=>v.url),[master]);
  assert.equal(list.find(v=>v.url===audio).meta.kind,"audio");
  assert.ok(api.store["parts:1"].includes(segment));
  assert.equal(api.badges[1],"1");
});

test("Parçalar önce görülse de listeden çıkar, yeni sorguyla geri gelmez",async()=>{
  const master=base+"groups.m3u8",media=base+"media.m3u8";
  const api=await setup({
    [media]:'#EXTM3U\n#EXT-X-MAP:URI="header.mp4?sig=1"\npart.mp4?sig=2',
    [master]:'#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI="subs.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmedia.m3u8',
    [base+"subs.m3u8"]:"#EXTM3U\ns.vtt"
  });
  for(const name of ["header.mp4?sig=1","part.mp4?old","subs.m3u8"]) api.observe(1,base+name);
  await api.drain();
  api.observe(1,media); api.observe(1,master);
  await api.drain();
  api.observe(1,base+"part.mp4?new"); api.observe(1,base+"header.mp4");
  await api.drain();
  assert.deepEqual(api.store["videos:1"].map(v=>v.url).sort(),[master,media,base+"subs.m3u8"].sort());
  assert.equal(api.store["videos:1"].find(v=>v.url.endsWith("subs.m3u8")).meta.kind,"audio");
});

test("Tek başına ses listesi başarılı ve küçük resimsiz analiz edilir",{skip:!fs.existsSync(fixture)},async()=>{
  const browser={window:{}};
  require("node:vm").runInNewContext(code("vendor/mux.min"),browser);
  const chrome={runtime:{onMessage:event,sendMessage:async()=>({ok:true})}};
  const video={pause(){},removeAttribute(){},load(){},remove(){}};
  const analyze=new Function("chrome","fetch","document","muxjs",code("offscreen")+"\n"+code("analyze")+"\nreturn analyze")(
    chrome,async url=>new Response(fs.readFileSync(path.join(fixture,new URL(url).pathname))),
    {createElement:()=>video,body:{append(){}}},browser.muxjs);
  const result=await analyze({url:base+"audio/index.m3u8",type:"hls",meta:{}});
  assert.equal(result.status,"done");
  assert.equal(result.kind,"audio");
  assert.equal(result.thumb,null);
  assert.ok(result.duration>9);
});
