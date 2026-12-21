#!/usr/bin/env node
// Tanıtım videosunu kare kare kaydeder (bağımlılık yok: Node 22+ WebSocket + DevTools protokolü).
//
//   node store/video/kaydet.mjs --lang tr --out store/video/tanitim.mp4
//   node store/video/kaydet.mjs --serve          # sadece sunucu: sahneyi tarayıcıda elle aç
//
// Akış: depo kökünü yerel HTTP'den sunar (iframe'ler aynı kökenden olsun diye),
// headless Chrome'u açar, sahne.html'de her kare için __frame(t) çağırır, PNG
// ekran görüntüsünü doğrudan ffmpeg'e borular (ara kare diske yazılmaz;
// --frames <klasör> verilirse ayrıca oraya da yazar).
import http from "node:http";
import { spawn } from "node:child_process";
import { createReadStream, promises as fs, existsSync, mkdtempSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, def) => { const i = process.argv.indexOf("--" + name); return i > 0 ? process.argv[i + 1] : def; };
const LANG = arg("lang", "tr");
const OUT = path.resolve(arg("out", path.join(ROOT, "store/video", LANG === "en" ? "tanitim-en.mp4" : "tanitim.mp4")));
const FPS = Number(arg("fps", 25));
const FRAMES_DIR = arg("frames", null);

// ─── Statik sunucu ──────────────────────────────────────────────────────────
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    if (!(await fs.stat(file)).isFile()) throw 0;
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const SCENE = `${BASE}/store/video/sahne.html?lang=${LANG}`;
if (process.argv.includes("--serve")) {
  console.log(`sahne: ${SCENE}  (?t=<sn> ile o ana atla)`);
  await new Promise(() => {});
}

// ─── Chrome ─────────────────────────────────────────────────────────────────
function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  const list = d => { try { return readdirSync(d); } catch { return []; } };
  for (const d of list(cache).filter(n => n.startsWith("chromium_headless_shell-")).sort().reverse()) {
    for (const sub of list(path.join(cache, d))) {
      const p = path.join(cache, d, sub, "chrome-headless-shell");
      if (existsSync(p)) return p;
    }
  }
  return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
}

const profile = mkdtempSync(path.join(os.tmpdir(), "yakala-kayit-"));
const chrome = spawn(findChrome(), [
  "--headless", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--no-first-run",
  "--force-device-scale-factor=1", "--window-size=1280,720", "--remote-debugging-port=0",
  `--user-data-dir=${profile}`, "about:blank"
], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  chrome.stderr.on("data", d => { buf += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) resolve(m[1]); });
  chrome.on("exit", c => reject(new Error("chrome çıktı: " + c + "\n" + buf)));
  setTimeout(() => reject(new Error("chrome açılmadı\n" + buf)), 15000);
});
const port = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find(t => t.type === "page");

// ─── DevTools protokolü ─────────────────────────────────────────────────────
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error("sayfa hatası: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

const cleanup = () => { try { chrome.kill(); } catch {} server.close(); fs.rm(profile, { recursive: true, force: true }).catch(() => {}); };
try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await send("Page.enable");
  await send("Page.navigate", { url: SCENE });
  const t0 = Date.now();
  while (!(await evaluate("window.__ready === true").catch(() => false))) {
    if (Date.now() - t0 > 20000) throw new Error("sahne hazır olmadı: " + SCENE);
    await new Promise(r => setTimeout(r, 100));
  }
  const duration = await evaluate("window.__duration");
  const total = Math.round(duration * FPS);

  if (FRAMES_DIR) await fs.mkdir(FRAMES_DIR, { recursive: true });
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  const ffmpeg = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-tune", "animation",
    "-pix_fmt", "yuv420p", "-r", String(FPS), "-movflags", "+faststart", OUT
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const ffDone = new Promise((r, j) => ffmpeg.on("exit", c => (c === 0 ? r() : j(new Error("ffmpeg kodu " + c)))));

  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    await evaluate(`window.__frame(${t})`);
    const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1280, height: 720, scale: 1 } });
    const png = Buffer.from(data, "base64");
    if (FRAMES_DIR) await fs.writeFile(path.join(FRAMES_DIR, String(i).padStart(5, "0") + ".png"), png);
    if (!ffmpeg.stdin.write(png)) await new Promise(r => ffmpeg.stdin.once("drain", r));
    if (i % FPS === 0) process.stdout.write(`\r${LANG}: ${(t).toFixed(0)}/${duration} sn`);
  }
  ffmpeg.stdin.end();
  await ffDone;
  process.stdout.write(`\r${LANG}: ${total} kare → ${OUT}\n`);
} finally {
  ws.close();
  cleanup();
}
