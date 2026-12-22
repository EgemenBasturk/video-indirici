// Altyazı dönüştürücü (v1.1). Saf fonksiyonlar: DOM ve chrome.* kullanmaz.
// Tarayıcıda global (toSrt, mergeHlsVtt, decodeText, langLabel), Node'da module.exports.
//
//   toSrt(text, { format })  → SRT metni; ASS/TTML için null (olduğu gibi kaydedilir)
//   mergeHlsVtt(segments, { basePts }) → parçalı HLS WebVTT'yi tek VTT metnine birleştirir
//   decodeText(bytes)        → UTF-8 / UTF-16 (BOM) / geçersiz UTF-8 ise windows-1254
//   langLabel(code)          → dilin kendi dilindeki adı: "Türkçe", "English" …

// ─── Zaman ──────────────────────────────────────────────────────────────────
// "01:02:03.456", "02:03.456", "01:02:03,456" → saniye (ondalık). Geçersizse NaN.
const TIME_RE = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d)[.,](\d{1,3})$/;
function parseTime(text) {
  const m = TIME_RE.exec(String(text).trim());
  if (!m) return NaN;
  const ms = Number(m[4].padEnd(3, "0"));
  return (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + ms;
}
// milisaniye → "HH:MM:SS,mmm" (SRT) ya da "HH:MM:SS.mmm" (VTT)
function formatTime(ms, sep = ",") {
  ms = Math.max(0, Math.round(ms));
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return pad(h) + ":" + pad(m) + ":" + pad(s) + sep + pad(ms % 1000, 3);
}
// "start --> end [ayarlar]" satırı → { start, end } (ms) ya da null
function parseTiming(line) {
  const m = /^\s*(\S+)\s+-->\s+(\S+)/.exec(line);
  if (!m) return null;
  const start = parseTime(m[1]), end = parseTime(m[2]);
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}

// ─── Metin ──────────────────────────────────────────────────────────────────
function normalizeNewlines(text) {
  return String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00A0", lrm: "\u200E", rlm: "\u200F" };
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

// VTT cue metni → SRT metni: <i><b><u> korunur (sınıfsız), <c>/<v>/<lang>/<ruby>
// ve zaman etiketleri atılır, <rt> (ruby okunuşu) içeriğiyle atılır, entity'ler çözülür.
function cleanVttText(text) {
  return decodeEntities(text
    .replace(/<rt(?:\.[^>\s]*)?>[\s\S]*?<\/rt>/gi, "")
    .replace(/<(\/?)([ibu])(?:\.[^>\s]*)?(?:\s[^>]*)?>/gi, (m, slash, tag) => "\u0001" + slash + tag.toLowerCase() + "\u0002")
    .replace(/<[^>]*>/g, "")
    .replace(/\u0001/g, "<").replace(/\u0002/g, ">"))
    .split("\n").map(l => l.replace(/[ \t]+$/, "")).join("\n")
    .replace(/^\n+|\n+$/g, "");
}

function isBlankText(text) {
  return !text.replace(/<\/?[ibu]>/g, "").replace(/[\s\u00A0]/g, "");
}

// ─── Ayrıştırıcılar ─────────────────────────────────────────────────────────
// Blok = boş satırla ayrılmış satırlar.
function blocksOf(text) {
  return normalizeNewlines(text).split(/\n[ \t]*\n+/).map(b => b.replace(/^\n+/, "")).filter(Boolean).map(b => b.split("\n"));
}

// VTT → [{ start, end, text }] (ms). Başlık, NOTE, STYLE, REGION blokları atılır.
function parseVtt(text) {
  const cues = [];
  const blocks = blocksOf(text);
  blocks.forEach((lines, index) => {
    if (index === 0 && /^WEBVTT/.test(lines[0])) {
      // Başlık bloğu; WEBVTT satırıyla ilk cue arasında boş satır yoksa cue'yu kaçırma.
      const at = lines.findIndex(l => l.includes("-->"));
      if (at < 0) return;
      lines = lines.slice(Math.max(1, at - 1));
      if (!lines[0].includes("-->") && /^(X-TIMESTAMP-MAP|WEBVTT)/.test(lines[0])) lines = lines.slice(1);
    }
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0])) return;
    const at = lines.findIndex(l => l.includes("-->"));
    if (at < 0 || at > 1) return; // en fazla bir id satırı
    const timing = parseTiming(lines[at]);
    if (!timing) return;
    const body = cleanVttText(lines.slice(at + 1).join("\n"));
    if (isBlankText(body)) return;
    cues.push({ ...timing, text: body });
  });
  return cues;
}

// SRT → [{ start, end, text }]. Sıra numarası yok sayılır; nokta ya da virgül kabul.
function parseSrt(text) {
  const cues = [];
  for (const lines of blocksOf(text)) {
    const at = lines.findIndex(l => l.includes("-->"));
    if (at < 0 || at > 1) continue;
    const timing = parseTiming(lines[at]);
    if (!timing) continue;
    const body = lines.slice(at + 1).map(l => l.replace(/[ \t]+$/, "")).join("\n").replace(/^\n+|\n+$/g, "");
    if (isBlankText(body)) continue;
    cues.push({ ...timing, text: body });
  }
  return cues;
}

function writeSrt(cues) {
  return cues.map((c, i) => (i + 1) + "\n" + formatTime(c.start) + " --> " + formatTime(c.end) + "\n" + c.text + "\n").join("\n");
}

function detectFormat(text) {
  const head = normalizeNewlines(text).trimStart().slice(0, 400);
  if (/^WEBVTT/.test(head)) return "vtt";
  if (/^\[Script Info\]/i.test(head)) return "ass";
  if (/^(<\?xml[^>]*>\s*)?<tt[\s>]/i.test(head)) return "ttml";
  return "srt";
}

// ─── Dışa açık fonksiyonlar ─────────────────────────────────────────────────
function toSrt(text, { format = null } = {}) {
  const kind = (format || detectFormat(text) || "").toLowerCase();
  if (kind === "ass" || kind === "ssa" || kind === "ttml" || kind === "dfxp") return null;
  const cues = kind === "vtt" ? parseVtt(text) : parseSrt(text);
  return writeSrt(cues);
}

// HLS altyazı parçaları (metin ya da bayt) → tek VTT.
// Her parçadaki X-TIMESTAMP-MAP=MPEGTS:<90 kHz>,LOCAL:<zaman> ofseti uygulanır:
//   mutlak = cue - LOCAL + (MPEGTS - basePts) / 90 kHz
// basePts verilmezse 0 (sözleşme). Video çıktısı 0'dan başlıyorsa, videonun ilk
// PTS'i basePts olarak verilmeli; yoksa altyazı MPEGTS kadar (ör. 10 sn) kayar.
// 33 bit PTS taşması ilk parçaya göre açılır. Parça sınırlarında tekrar eden
// (aynı başlangıç, bitiş ve metin) cue'lar bir kez yazılır.
const PTS_WRAP = 2 ** 33;
function mergeHlsVtt(segments, { basePts = 0 } = {}) {
  const seen = new Set();
  const cues = [];
  let firstPts = null;
  for (const segment of segments || []) {
    const text = typeof segment === "string" ? segment : decodeText(segment);
    const map = /X-TIMESTAMP-MAP=([^\n\r]*)/.exec(text);
    let offset = 0;
    if (map) {
      const mpegts = /MPEGTS:(\d+)/.exec(map[1]);
      const local = /LOCAL:((?:\d+:)?\d+:\d+[.,]\d+)/.exec(map[1]);
      let pts = mpegts ? Number(mpegts[1]) : 0;
      if (firstPts == null) firstPts = pts;
      // taşma: ilk parçadan yarım döngüden fazla gerideyse bir döngü ekle
      while (pts - firstPts < -PTS_WRAP / 2) pts += PTS_WRAP;
      const localMs = local ? parseTime(local[1]) : 0;
      offset = (pts - basePts) / 90 - (Number.isFinite(localMs) ? localMs : 0);
    }
    for (const cue of parseVtt(text)) {
      const start = cue.start + offset, end = cue.end + offset;
      const key = Math.round(start) + "|" + Math.round(end) + "|" + cue.text;
      if (seen.has(key)) continue;
      seen.add(key);
      cues.push({ start, end, text: cue.text });
    }
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return "WEBVTT\n\n" + cues.map(c => formatTime(c.start, ".") + " --> " + formatTime(c.end, ".") + "\n" + escapeVtt(c.text) + "\n").join("\n");
}
// Temizlenmiş metni tekrar VTT'ye yazarken & ve < (i/b/u dışı) kaçırılır.
function escapeVtt(text) {
  return text.replace(/&/g, "&amp;").replace(/<(?!\/?[ibu]>)/g, "&lt;");
}

function decodeText(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes instanceof ArrayBuffer ? bytes : (bytes?.buffer ?? []));
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return new TextDecoder("utf-8").decode(u8.subarray(3));
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder("utf-16le").decode(u8.subarray(2));
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder("utf-16be").decode(u8.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    return new TextDecoder("windows-1254").decode(u8);
  }
}

// Dilin kendi dilindeki adı, ilk harfi büyük: "tr" → "Türkçe", "en" → "English",
// "pt-BR" → "Português (Brasil)". Boş/"und" → null. Bilinmeyen kod → kodun kendisi.
const LANG_FALLBACK = { tr: "Türkçe", en: "English", de: "Deutsch", fr: "Français", es: "Español", it: "Italiano",
  ru: "Русский", ar: "العربية", ja: "日本語", ko: "한국어", zh: "中文", pt: "Português", nl: "Nederlands" };
function langLabel(code) {
  const raw = String(code || "").trim().replace(/_/g, "-");
  if (!raw || /^(und|unknown|mis|zxx)$/i.test(raw)) return null;
  let tag;
  try { tag = Intl.getCanonicalLocales(raw)[0]; } catch { return raw; }
  let name = null;
  try { name = new Intl.DisplayNames([tag], { type: "language", fallback: "none" }).of(tag) || null; } catch {}
  name = name || LANG_FALLBACK[tag.split("-")[0].toLowerCase()] || null;
  if (!name || name.toLowerCase() === tag.toLowerCase()) return LANG_FALLBACK[tag.split("-")[0].toLowerCase()] || raw;
  return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { toSrt, mergeHlsVtt, decodeText, langLabel, parseTime, formatTime };
}
