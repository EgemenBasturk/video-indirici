// node --test tests/adscore.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { scoreItem, AD_THRESHOLD } = require("../extension/adscore.js");

const item = (url, duration, extra = {}) => ({
  url, type: extra.type || "hls", size: extra.size ?? null, title: "Bölüm",
  meta: duration === undefined
    ? { status: "pending", duration: null }
    : { status: "done", duration, ...extra.meta }
});

test("30 sn'lik mp4 reklam sayılır, nedeni yazılır", () => {
  const r = scoreItem(item("https://cdn.site.com/v/abc.mp4", 30, { type: "mp4", size: 2e6 }));
  assert.equal(r.isAd, true);
  assert.ok(r.score >= AD_THRESHOLD && r.score <= 1);
  assert.ok(r.reasons.some(x => x.includes("30 sn")));
  assert.ok(r.reasons.some(x => x.includes("5 MB")));
});

test("45 dakikalık bölüm ana içeriktir", () => {
  const r = scoreItem(item("https://cdn.site.com/hls/master.m3u8", 2700));
  assert.equal(r.isAd, false);
  assert.equal(r.unknown, false);
  assert.ok(r.score < 0.2);
  assert.ok(r.reasons[0].includes("ana içerik"));
});

test("uzun süre, reklam alan adından daha güçlüdür", () => {
  const r = scoreItem(item("https://pubads.g.doubleclick.net/x.m3u8", 2700));
  assert.equal(r.isAd, false);
});

test("bilinen reklam alan adı + orta süre reklamdır (alt alan adı eşleşir)", () => {
  const r = scoreItem(item("https://s0.2mdn.net/videoplayback/123/file.mp4", 120, { type: "mp4" }));
  assert.equal(r.isAd, true);
  assert.ok(r.reasons.some(x => x.includes("2mdn.net")));
});

test("VAST / preroll / /ads/ kalıpları yakalanır", () => {
  for (const url of [
    "https://x.com/vast/creative.mp4",
    "https://x.com/media/preroll_15.mp4",
    "https://x.com/ads/clip.m3u8",
    "https://ads.example.com/a.m3u8",
    "https://x.com/v.mp4?ad_id=5"
  ]) {
    const r = scoreItem(item(url, 100));
    assert.ok(r.reasons.some(x => x.startsWith("URL'de")), url);
  }
});

test("'download', 'upload', 'adaptive', 'road' gibi kelimeler 'ad' sayılmaz", () => {
  for (const url of [
    "https://x.com/download/ep1.mp4",
    "https://upload.x.com/adaptive/master.m3u8",
    "https://x.com/road-trip/index.m3u8"
  ]) {
    const r = scoreItem(item(url, 100));
    assert.ok(!r.reasons.some(x => x.startsWith("URL'de")), url);
  }
});

test("2 dakikalık sinyalsiz video reklam sayılmaz (fragman olabilir)", () => {
  const r = scoreItem(item("https://cdn.site.com/trailer.mp4", 120, { type: "mp4", size: 30e6 }));
  assert.equal(r.isAd, false);
});

test("süre yoksa (pending) karar verilmez: score null, unknown true", () => {
  const r = scoreItem(item("https://pubads.g.doubleclick.net/vast/x.mp4", undefined, { type: "mp4", size: 1e6 }));
  assert.equal(r.unknown, true);
  assert.equal(r.isAd, false);
  assert.equal(r.score, null);
  assert.equal(r.reasons[0], "Süre henüz bilinmiyor");
  // URL sinyalleri yine de bilgi olarak listelenir.
  assert.ok(r.reasons.some(x => x.includes("doubleclick")));
});

test("meta hiç yoksa veya hatalıysa da bilinmiyor", () => {
  assert.equal(scoreItem({ url: "https://a.com/x.mp4", type: "mp4" }).unknown, true);
  const r = scoreItem({ url: "https://a.com/x.mp4", type: "mp4", meta: { status: "error", error: "x", duration: null } });
  assert.equal(r.unknown, true);
  assert.equal(r.reasons[0], "Süre okunamadı");
});

test("bozuk girdi çökmez", () => {
  for (const bad of [null, undefined, {}, { url: "not a url", meta: { duration: 10 } }]) {
    const r = scoreItem(bad);
    assert.equal(typeof r.isAd, "boolean");
  }
});

test("puan her zaman 0..1 aralığında", () => {
  const r = scoreItem(item("https://pubads.g.doubleclick.net/vast/preroll.mp4", 15, { type: "mp4", size: 1e5 }));
  assert.equal(r.score, 1);
  const c = scoreItem(item("https://cdn.site.com/x.m3u8", 5000));
  assert.equal(c.score, 0);
});
