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
function setup(fetch, storage) {
  const chrome = { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ok:true}) } };
  return new Function("chrome", "muxjs", "fetch", "navigator",
    code("offscreen.js") + "\n" + code("analyze.js") +
    "\nreturn {createMp4Writer, createOutput, assemble, previewSegment, parsePlaylist}")(chrome, muxjs, fetch, {storage});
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
  assert.equal(output.blob().type,"video/mp2t");
  assert.deepEqual([...new Uint8Array(await output.blob().arrayBuffer())],[0,1,2,3,4]);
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
  // Dördüncü parça bozuk olursa geçici dosyadaki ilk üçü de geri gelmeli.
  const saved = [];
  const storage = {getDirectory:async () => ({getFileHandle:async () => ({
    createWritable:async () => ({write:async part => saved.push(part),close:async () => {}}),
    getFile:async () => new Blob(saved)
  })})};
  const out = setup(null,storage).createOutput(() => assert.fail("Tekrar indirilmemeli"));
  for (const [index,part] of parts.entries()) await out.append(part,index);
  assert.equal(saved.length,3);
  const bad = Buffer.from("bozuk");
  await out.append(bad,3);
  await out.append(parts[0],4);
  assert.equal(out.blob().type,"video/mp2t");
  assert.deepEqual(Buffer.from(await out.blob().arrayBuffer()),Buffer.concat([...parts,bad,parts[0]]));
  await out.dispose();
});
