const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {once} = require("node:events");
const code = name => fs.readFileSync(path.join(__dirname,"../extension",name),"utf8");
for (const playlist of ["fmp4-split/master.m3u8","fmp4-muxed/index.m3u8"]) {
  test(playlist,{skip:!fs.existsSync(path.join(__dirname,"fixtures",playlist))},async t => {
    const {createServer} = await import("./serve-fixtures.mjs");
    const referer = "https://player.example/";
    const server = createServer({requireReferer:referer,log(){}});
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(() => server.close());
    const url = "http://127.0.0.1:"+server.address().port+"/"+playlist;
    const api = new Function("fetch","chrome",code("defrag.js")+"\n"+code("offscreen.js")+"\nreturn {assemble,mp4Boxes}")(
      (u,options) => fetch(u,{...options,headers:{...options.headers,Referer:referer}}),
      {runtime:{onMessage:{addListener(){}}}});
    const progress=[];
    const blob = await api.assemble(url,new AbortController().signal,async (action,msg) => {
      if(action==="progress") progress.push(msg);
    });
    assert.equal(progress.at(-1).done,progress.at(-1).total);
    const input=Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(api.mp4Boxes(input).map(b=>b.name),["ftyp","moov","mdat"]);
    const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"hls-v05-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,"out.mp4");
    fs.writeFileSync(file,input);
    const info=JSON.parse(execFileSync("ffprobe",["-v","error","-show_streams","-show_format","-of","json",file]));
    assert.deepEqual(info.streams.map(s=>s.codec_type).sort(),["audio","video"]);
    assert.ok(Math.abs(info.format.duration-10)<0.15,info.format.duration);
    assert.ok(Math.abs(info.streams[0].start_time-info.streams[1].start_time)<0.05);
    t.diagnostic("Süre "+info.format.duration+" sn, A/V farkı "+Math.abs(info.streams[0].start_time-info.streams[1].start_time)+" sn");
    execFileSync("ffmpeg",["-v","error","-xerror","-i",file,"-f","null","-"]);
  });
}

test("AES-128 MAP ve medya aynı dosyadan Range ile alınır", {
  skip:!fs.existsSync(path.join(__dirname,"fixtures/fmp4-muxed/init.mp4"))
}, async () => {
  const dir=path.join(__dirname,"fixtures/fmp4-muxed");
  const init=fs.readFileSync(path.join(dir,"init.mp4"));
  const fragment=fs.readFileSync(path.join(dir,fs.readdirSync(dir).filter(f=>f.endsWith(".m4s")).sort()[0]));
  const key=crypto.getRandomValues(new Uint8Array(16));
  const iv=new Uint8Array(16);
  const aes=await crypto.subtle.importKey("raw",key,"AES-CBC",false,["encrypt"]);
  const encrypted=await Promise.all([init,fragment].map(async bytes =>
    Buffer.from(await crypto.subtle.encrypt({name:"AES-CBC",iv},aes,bytes))));
  const data=Buffer.concat(encrypted);
  const playlist=['#EXTM3U','#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0x0',
    '#EXT-X-MAP:URI="data",BYTERANGE="'+encrypted[0].length+'@0"',
    '#EXT-X-BYTERANGE:'+encrypted[1].length+'@'+encrypted[0].length,'data'].join('\n');
  const ranges=[];
  const assemble=new Function("fetch","chrome",code("defrag.js")+"\n"+code("offscreen.js")+"\nreturn assemble")(
    async (url,options) => {
      if(url.endsWith("playlist")) return new Response(playlist);
      if(url.endsWith("key")) return new Response(key);
      const [start,end]=options.headers.Range.slice(6).split("-").map(Number);
      ranges.push([start,end]);
      return new Response(data.subarray(start,end+1),{status:206,headers:{
        "Content-Range":"bytes "+start+"-"+end+"/"+data.length}});
    },{runtime:{onMessage:{addListener(){}}}});
  const blob=await assemble("https://example.test/playlist",new AbortController().signal,async()=>{});
  assert.equal(blob.type,"video/mp4");
  assert.deepEqual(ranges,[[0,encrypted[0].length-1],[encrypted[0].length,data.length-1]]);
});
