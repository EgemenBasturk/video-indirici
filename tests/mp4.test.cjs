const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const os = require("node:os");

// Tarayıcıya dağıtılan gerçek paketi CommonJS bağımlılığı olmadan yükle.
const code = file => fs.readFileSync(path.join(__dirname, "../extension", file), "utf8");
const browser = {window:{}};
vm.runInNewContext(code("vendor/mux.min.js"), browser);
const {muxjs} = browser;
function setup(fetch) {
  const chrome = { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ok:true}) } };
  return new Function("chrome", "muxjs", "fetch",
    code("defrag.js") + "\n" + code("offscreen.js") + "\n" + code("analyze.js") +
    "\nreturn {createMp4Writer, createOutput, assemble, previewSegment, parsePlaylist}")(chrome, muxjs, fetch);
}
const available = ["ffmpeg","ffprobe"].every(tool => spawnSync(tool, ["-version"]).status === 0);
const base = "https://media.example/list.m3u8";

test("Ayrı ses grubu yalnızca URI taşıyan eşleşmiş varyantı engeller", async () => {
  const text = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=900,AUDIO="tr"
high.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=400,AUDIO="main"
low.m3u8
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="tr",URI="audio.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main"`;
  const api = setup(async url => new Response(url === base ? text :
    url.endsWith(".ts") ? "a" : "#EXTM3U\n#EXTINF:2,\na.ts"));
  await assert.rejects(api.assemble("https://media.example/high.m3u8",
    new AbortController().signal, async () => {}, [base]), /Ayrı ses kanallı yayın/);
  const meta = {};
  const {signal} = new AbortController();
  await api.previewSegment({url:base},meta,signal);
  assert.equal(meta.hasSeparateAudio,true);
  assert.equal(meta.variants[0].hasSeparateAudio,true);
  assert.ok(!meta.variants[1].hasSeparateAudio);
  await assert.rejects(api.assemble(base,signal,async () => {}), /Ayrı ses kanallı yayın henüz desteklenmiyor/);
});

test("İlk parça dönüşmezse tüm TS baytları sıralı kalır", async () => {
  const output = setup().createOutput();
  for (let i = 0; i < 5; i++) await output.append(Uint8Array.of(i),i);
  assert.equal((await output.blob()).type,"video/mp2t");
  assert.deepEqual([...new Uint8Array(await (await output.blob()).arrayBuffer())],[0,1,2,3,4]);
  await output.dispose();
});

test("Üç TS parçasından kesintisiz sesli MP4 ve geç hatada TS yedeği", {skip: !available}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"hls-mp4-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  // Her saniyede anahtar kare ve her parçada sıfırlanan zaman damgası.
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=25",
    "-f","lavfi","-i","sine=frequency=440:sample_rate=48000","-t","3",
    "-c:v","libx264","-g","25","-sc_threshold","0","-c:a","aac",
    "-f","segment","-segment_time","1","-reset_timestamps","1",path.join(dir,"%d.ts")]);
  assert.equal(fs.readdirSync(dir).length,3);
  const parts = [0,1,2].map(i => fs.readFileSync(path.join(dir,i+".ts")));
  const writer = setup().createMp4Writer(muxjs.mp4);
  for (const part of parts) writer.append(part);
  const blob = writer.blob();
  writer.dispose();
  assert.equal(blob.type,"video/mp4");
  const name = path.join(dir,"out.mp4");
  fs.writeFileSync(name, Buffer.from(await blob.arrayBuffer()));
  const report = JSON.parse(execFileSync("ffprobe",["-v","error","-show_entries",
    "format=duration:stream=codec_type:packet=stream_index,dts,duration","-of","json",name]));
  assert.deepEqual(report.streams.map(s => s.codec_type).sort(),["audio","video"]);
  assert.ok(Math.abs(Number(report.format.duration)-3) < 0.15,report.format.duration);
  const next = new Map();
  for (const {stream_index:id,dts,duration} of report.packets) {
    if (next.has(id)) assert.equal(dts,next.get(id));
    next.set(id,dts+duration);
  }
  assert.equal(next.size,2);
  // Geç hatada sadece bırakılan parçalar yeniden alınmalı.
  const loaded = [], progress = [];
  const out = setup().createOutput(i => { loaded.push(i); return parts[i]; }, n => progress.push(n));
  for (const part of parts) await out.append(part);
  assert.deepEqual(loaded, []);
  const bad = Buffer.from("bozuk");
  await out.append(bad);
  await out.append(parts[0]);
  const backup = await out.blob();
  assert.deepEqual(loaded, [0,1,2]);
  assert.deepEqual(progress, [0,3]);
  assert.equal(backup.type,"video/mp2t");
  assert.deepEqual(Buffer.from(await backup.arrayBuffer()),Buffer.concat([...parts,bad,parts[0]]));
  await out.dispose();
});

test("Beş B-kareli TS → tek mdat, hızlı başlangıç, kaynakla aynı paket sayısı ve A/V farkı", {skip:!available}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mp4-faststart-"));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir, "out.mp4");
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=25",
    "-f","lavfi","-i","sine=sample_rate=48000","-t","10","-c:v","libx264","-bf","3",
    "-g","50","-sc_threshold","0","-c:a","aac","-f","segment","-segment_time","2",path.join(dir,"%d.ts")]);
  const parts = Array.from({length:5}, (_, i) => fs.readFileSync(path.join(dir,i+".ts")));
  const playlist = "#EXTM3U\n" + parts.map((_,i) => "#EXTINF:2,\n"+i+".ts").join("\n");
  const api = setup(async url => new Response(url === base ? playlist : parts[Number(url.at(-4))]));
  const blob = await api.assemble(base,new AbortController().signal,async () => {});
  assert.equal(blob.type,"video/mp4");
  const data = Buffer.from(await blob.arrayBuffer());
  fs.writeFileSync(file,data);
  const boxes = new Function(code("defrag.js") + "\nreturn mp4Boxes")();
  assert.deepEqual(boxes(data).map(b => b.name),["ftyp","moov","mdat"]);
  const movie = boxes(boxes(data)[1].bytes.subarray(8));
  assert.ok(!movie.some(b => b.name === "mvex"));
  function probe(name) {
    return JSON.parse(execFileSync("ffprobe",["-v","error","-show_entries",
      "format=format_name,duration:stream=index,codec_type,has_b_frames:packet=stream_index,pts_time,duration_time",
      "-of","json",name]));
  }
  const result = probe(file);
  assert.match(result.format.format_name,/mov,mp4/);
  assert.ok(Math.abs(Number(result.format.duration)-10)<0.15,result.format.duration);
  assert.deepEqual(result.streams.map(s => s.codec_type).sort(),["audio","video"]);
  assert.ok(result.streams.some(s => s.has_b_frames>0));
  const sources = parts.map((_,i) => probe(path.join(dir,i+".ts")));
  function timing(reports,type) {
    const packets = reports.flatMap(r => r.packets.filter(p =>
      p.stream_index === r.streams.find(s => s.codec_type === type).index));
    return {count:packets.length, start:Math.min(...packets.map(p => +p.pts_time)),
      end:Math.max(...packets.map(p => +p.pts_time + +p.duration_time))};
  }
  const video = timing([result],"video"), audio = timing([result],"audio");
  const originalV = timing(sources,"video"), originalA = timing(sources,"audio");
  assert.equal(video.count,originalV.count);
  assert.equal(audio.count,originalA.count);
  for (const key of ["start","end"]) {
    assert.ok(Math.abs(video[key]-audio[key]-(originalV[key]-originalA[key]))<0.002);
  }
  execFileSync("ffmpeg",["-v","error","-xerror","-i",file,"-f","null","-"]);
  t.diagnostic(JSON.stringify({duration:result.format.duration,video,audio}));
  if (process.platform === "darwin" && fs.existsSync("/usr/bin/avmediainfo")) {
    const info = execFileSync("/usr/bin/avmediainfo",[file,"--brief"],{encoding:"utf8"});
    const duration = Number(info.match(/Duration: ([0-9.]+) seconds/)?.[1]);
    assert.ok(Math.abs(duration-10)<0.15,info);
    assert.match(info,/Movie analyzed with 0 error/);
    t.diagnostic(info.slice(0,600));
  }

});

for (const type of ["audio","video"]) {
  test("Tek izli MP4 üretimi: "+type, {skip:!available}, async () => {
    const input = type === "audio" ? ["sine=sample_rate=44100","-c:a","aac"] :
      ["testsrc2=size=160x90:rate=25","-c:v","libx264"];
    const bytes = execFileSync("ffmpeg",["-v","error","-f","lavfi","-i",...input,"-t","1","-f","mpegts","pipe:1"]);
    const api = setup(async url => new Response(url === base ? "#EXTM3U\n#EXTINF:1,\ns.ts" : bytes));
    let track;
    const blob = await api.assemble(base,new AbortController().signal,async () => {},[],v => {track=v;});
    assert.equal(blob.type,"video/mp4");
    assert.equal(track,type);
    const info = execFileSync("ffprobe",["-v","error","-show_entries","stream=codec_type",
      "-of","csv=p=0","pipe:0"],{input:Buffer.from(await blob.arrayBuffer())});
    assert.equal(info.toString().trim(),type);
  });
}
