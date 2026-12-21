#!/usr/bin/env node
// tests/fixtures klasörünü yerel HTTP'den sunar: gerçek fetch akışını (eklenti,
// offscreen, Referer kuralı) sınamak için. Bağımlılık yok.
//
//   node tests/serve-fixtures.mjs [port] [--require-referer[=önek]] [--cors]
//
//   port               varsayılan 8765
//   --require-referer  Referer başlığı yoksa ya da önekle başlamıyorsa 403.
//                      Önek verilmezse "http://localhost:<port>/" beklenir.
//                      (X/Twitter vb. CDN'lerin hotlink korumasını taklit eder.)
//   --cors             Access-Control-Allow-Origin: * ekler (varsayılan kapalı:
//                      sayfa bağlamından fetch'in CORS'a takıldığını da görebilmek için).
//
// Örnek: http://localhost:8765/fmp4-split/master.m3u8
// Klasör isteği basit bir dosya listesi döndürür.
// Önce: bash tests/make-fixtures.sh
import http from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const args = process.argv.slice(2);
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8765);
const refArg = args.find((a) => a.startsWith("--require-referer"));
const refPrefix = refArg ? (refArg.split("=")[1] || `http://localhost:${port}/`) : null;
const cors = args.includes("--cors");

const TYPES = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".mpd": "application/dash+xml",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".ts": "video/mp2t",
  ".html": "text/html; charset=utf-8",
};

export function createServer({ root = ROOT, requireReferer = null, allowCors = false, log = console.log } = {}) {
  return http.createServer(async (req, res) => {
    const done = (code, body = "", headers = {}) => {
      log(`${code} ${req.method} ${req.url} ref=${req.headers.referer ?? "-"}`);
      res.writeHead(code, { ...(allowCors ? { "Access-Control-Allow-Origin": "*" } : {}), ...headers });
      res.end(body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return done(405, "method");
    if (requireReferer && !(req.headers.referer ?? "").startsWith(requireReferer)) {
      return done(403, "referer gerekli\n", { "Content-Type": "text/plain" });
    }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { return done(400); }
    const file = path.join(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) return done(403, "yol\n");
    let st;
    try { st = await fs.stat(file); } catch { return done(404, "yok\n"); }
    if (st.isDirectory()) {
      const names = (await fs.readdir(file)).sort();
      const base = rel.endsWith("/") ? rel : rel + "/";
      const html = names.map((n) => `<a href="${base}${encodeURIComponent(n)}">${n.replace(/[<>&]/g, "")}</a>`).join("<br>\n");
      return done(200, html, { "Content-Type": "text/html; charset=utf-8" });
    }
    const type = TYPES[path.extname(file)] ?? "application/octet-stream";
    // Range desteği (206): bazı yollar (mp4 başlığı okuma vb.) bunu kullanır.
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    let start = 0, end = st.size - 1, code = 200;
    const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = +m[1]; end = m[2] ? Math.min(+m[2], end) : end; }
      else { start = Math.max(0, st.size - +m[2]); }
      if (start > end) return done(416, "", { "Content-Range": `bytes */${st.size}` });
      code = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["Content-Length"] = end - start + 1;
    log(`${code} ${req.method} ${req.url} ref=${req.headers.referer ?? "-"}`);
    res.writeHead(code, { ...(allowCors ? { "Access-Control-Allow-Origin": "*" } : {}), ...headers });
    if (req.method === "HEAD") return res.end();
    createReadStream(file, { start, end }).pipe(res);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await fs.access(ROOT); } catch {
    console.error(`${ROOT} yok. Önce: bash tests/make-fixtures.sh`);
    process.exit(1);
  }
  createServer({ requireReferer: refPrefix, allowCors: cors }).listen(port, "127.0.0.1", () => {
    console.log(`fixtures: http://localhost:${port}/  (kök: ${ROOT})`);
    console.log(`  master: http://localhost:${port}/fmp4-split/master.m3u8`);
    console.log(`  muxed : http://localhost:${port}/fmp4-muxed/index.m3u8`);
    if (refPrefix) console.log(`  Referer şartı: "${refPrefix}" ile başlamalı, yoksa 403`);
  });
}
