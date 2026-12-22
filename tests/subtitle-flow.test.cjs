const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {once} = require("node:events");
const code = name => fs.readFileSync(path.join(__dirname,"../extension",name+".js"),"utf8");
const fixture = path.join(__dirname,"fixtures/fmp4-split/master.m3u8");
const event = {addListener(){}};
const pageUrl = "https://player.example/watch";

async function setup() {
  const store = {}, rules = new Map(), downloads = [], handlers = [];
  let before, headers;
  const chrome = {
    runtime:{id:"test",getURL:path=>"chrome-extension://test/"+path,
      onMessage:{addListener:fn=>handlers.push(fn)},getContexts:async()=>[{}]},
    offscreen:{closeDocument:async()=>{}},
    tabs:{get:async()=>({url:pageUrl}),onUpdated:event,onRemoved:event},
    action:{setBadgeText:async()=>{}}, downloads:{onChanged:event,download:async item=>downloads.push(item)},
    storage:{session:{get:async()=>structuredClone(store),set:async data=>Object.assign(store,structuredClone(data))}},
    webRequest:{onHeadersReceived:{addListener:fn=>headers=fn},onBeforeRequest:{addListener:fn=>before=fn}},
    declarativeNetRequest:{updateSessionRules:async({removeRuleIds,addRules=[]})=>{
      removeRuleIds.forEach(id=>rules.delete(id));addRules.forEach(rule=>rules.set(rule.id,rule));
    }}
  };
  function dispatch(msg,from) {
    return new Promise((resolve,reject)=>{
      const responded=handlers.some(fn=>fn(msg,{id:"test",url:chrome.runtime.getURL(from)},resolve)===true);
      if (!responded) reject(Error("Yanıtlanmayan mesaj "+JSON.stringify(msg)));
    });
  }
  const offChrome={runtime:{id:"test",onMessage:{addListener:fn=>handlers.push(fn)},sendMessage:msg=>dispatch(msg,"offscreen.html")}};
  async function mediaFetch(url, options) {
    const domain=new URL(url).hostname;
    const rule=[...rules.values()].find(r=>r.condition.requestDomains.includes(domain));
    assert.ok(rule,"İstekten önce CDN kuralı kurulmalı");
    const h=Object.fromEntries(rule.action.requestHeaders.map(x=>[x.header,x.value]));
    return fetch(url,{...options,headers:{...options.headers,...h}});
  }
  class BlobReader {
    async readAsDataURL(blob) {
      this.result="data:"+blob.type+";base64,"+Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.onload();
    }
  }
  const media=new Function("chrome","fetch","FileReader",code("subtitles")+"\n"+code("offscreen")+"\n"+code("analyze")+
    "\nreturn {previewSegment,subtitleBlob}")(offChrome,mediaFetch,BlobReader);
  chrome.runtime.sendMessage=async msg=>{
    if(msg.action==="analyze"){
      const meta={...msg.meta,status:"done"};
      if(msg.type==="hls"){
        try { await media.previewSegment(msg,meta,new AbortController().signal); }
        catch(error){meta.status="error";meta.error=error.message;}
      }
      return meta;
    }
    return dispatch(msg,"background.js");
  };
  const app=new Function("chrome",code("background")+"\nreturn {start:hlsQueue,async drain(){await pending;while(running.size||queue.length)await new Promise(r=>setImmediate(r));await pending;}}")(chrome);
  await app.start;
  return {store,rules,downloads,dispatch,observe:url=>before({tabId:1,url}),
    header:(url,mime)=>headers({tabId:1,url,statusCode:200,responseHeaders:[{name:"Content-Type",value:mime}]}),
    drain:app.drain};
}

test("WebRequest SRT ve uzantısız VTT dosyalarını videoya bağlar",async()=>{
  const app=await setup();
  app.observe(pageUrl+".english.srt");
  app.observe(pageUrl+".mp4");
  app.header(pageUrl+"?v=tr","text/vtt; charset=UTF-8");
  await app.drain();
  const list=app.store["videos:1"];
  assert.equal(list.length,1);
  assert.deepEqual(list[0].meta.subtitles.map(s=>[s.lang,s.format,s.source]),[["en","srt","file"],["tr","vtt","file"]]);
});

test("fmp4-split master → TR/EN → zaman eşlemeli UTF-8 SRT", {
  skip:!fs.existsSync(fixture) || !fs.readFileSync(fixture,"utf8").includes("TYPE=SUBTITLES")
},async t=>{
  const {createServer}=await import("./serve-fixtures.mjs");
  const server=createServer({requireReferer:pageUrl,log(){}});
  server.listen(0,"127.0.0.1"); await once(server,"listening"); t.after(()=>server.close());
  const master="http://127.0.0.1:"+server.address().port+"/fmp4-split/master.m3u8";
  const app=await setup();
  app.observe(master); await app.drain();
  const list=app.store["videos:1"];
  const subs=list[0].meta.subtitles;
  assert.deepEqual(subs.map(s=>s.lang).sort(),["en","tr"]);
  const tr=subs.find(s=>s.lang==="tr");
  const vtt=app.store["parts:1"].find(url=>url.endsWith(".vtt"));
  assert.ok(vtt);
  app.observe(vtt); await app.drain();
  assert.deepEqual(app.store["subs:1"],[]);
  const result=await app.dispatch({target:"subtitle",action:"download",tabId:1,subtitle:tr,filename:"Test.tr.srt"},"popup.html");
  assert.ok(result.ok,result.error);
  assert.equal(app.rules.size,0);
  const file=app.downloads[0];
  assert.equal(file.filename,"Test.tr.srt");
  // text/plain olursa Chrome macOS'ta uzantıyı .txt yapıyor ve VLC altyazıyı görmüyor.
  assert.match(file.url,/^data:application\/octet-stream;/);
  const text=Buffer.from(file.url.split(",")[1],"base64").toString("utf8");
  assert.equal(text.charCodeAt(0),0xFEFF,"SRT UTF-8 BOM ile başlamalı");
  const get=async url=>(await fetch(url,{headers:{Referer:pageUrl}})).text();
  const playlist=await get(tr.url);
  const first=new URL(playlist.split(/\r?\n/).find(s=>s && !s.startsWith("#")),tr.url);
  const raw=await get(first);
  const seconds=value=>value.replace(",",".").split(":").reduce((n,s)=>60*n+Number(s),0);
  const pts=Number(raw.match(/MPEGTS:(\d+)/)[1])/90000;
  const local=seconds(raw.match(/LOCAL:([\d:.]+)/)[1]);
  const cue=seconds(raw.match(/^([\d:.]+) -->/m)[1]);
  const firstSrt=seconds(text.match(/^([\d:,]+) -->/m)[1]);
  assert.ok(Math.abs(firstSrt-(cue+pts-local))<0.001);
  t.diagnostic("İlk Türkçe SRT başlangıcı "+firstSrt+" s");
  const direct=new URL("/subs/tr-1254.srt",master).href;
  app.observe(direct);
  await app.drain();
  assert.equal(app.store["videos:1"].length,1);
  const standalone=app.store["videos:1"][0].meta.subtitles.find(s=>s.url===direct);
  assert.equal(standalone.lang,"tr");
  const saved=await app.dispatch({target:"subtitle",action:"download",tabId:1,
    subtitle:standalone,filename:"Dosya.tr.srt"},"popup.html");
  assert.ok(saved.ok,saved.error);
  assert.match(Buffer.from(app.downloads.at(-1).url.split(",")[1],"base64").toString("utf8"),/ğüşıöç/);
});

test("Gizli WebVTT ve SRT ile sonradan eklenen captions track etiketini tanır",()=>{
  const vm=require("node:vm");
  const window={addEventListener(){},postMessage(){}};
  vm.runInNewContext(code("detect-main"),{window});
  const {classify}=window[Symbol.for("video-indirici.detect.internals")];
  assert.equal(classify("\uFEFFWEBVTT\n\n"),"vtt");
  assert.equal(classify("1\r\n00:01:02,345 --> 00:01:03,000"),"srt");
  const sent=[];
  let changed;
  class Element {}
  class MutationObserver {constructor(callback){changed=callback;} observe(){}}
  vm.runInNewContext(code("content"),{window,Element,MutationObserver,document:{querySelectorAll:()=>[]},
    chrome:{runtime:{sendMessage:msg=>sent.push(msg)}}});
  const track=Object.assign(new Element(),{matches:s=>s==="track[src]",querySelectorAll:()=>[],
    kind:"captions",src:"https://cdn.example/opaque",srclang:"tr",label:"Türkçe",default:true});
  changed([{type:"childList",addedNodes:[track]}]);
  assert.equal(sent[0].source,"track");
  assert.equal(sent[0].lang,"tr");
  assert.equal(sent[0].name,"Türkçe");
  assert.equal(sent[0].isDefault,true);
});
