// extension/subtitles.js birim testleri: node --test tests/subtitles.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const { toSrt, mergeHlsVtt, decodeText, langLabel, parseTime } = require("../extension/subtitles.js");

const srtBlocks = srt => srt.trim().split(/\n\n/).map(b => b.split("\n"));

test("VTT → SRT: başlık, cue id'li/id'siz, saatsiz zaman, cue ayarları", () => {
  const vtt = [
    "WEBVTT - örnek",
    "Kind: captions",
    "",
    "giris",
    "00:01.000 --> 00:03.500 line:90% align:start position:10%",
    "Merhaba",
    "",
    "01:02.500 --> 01:04.000",
    "İkinci cue",
    "",
    "1:00:00.250 --> 1:00:02.000 size:50%",
    "Bir saat sonra"
  ].join("\n");
  assert.equal(toSrt(vtt, { format: "vtt" }), [
    "1", "00:00:01,000 --> 00:00:03,500", "Merhaba", "",
    "2", "00:01:02,500 --> 00:01:04,000", "İkinci cue", "",
    "3", "01:00:00,250 --> 01:00:02,000", "Bir saat sonra", ""
  ].join("\n"));
});

test("VTT → SRT: çok satırlı cue, <v>/<c.renk>/<ruby>/zaman etiketleri temizlenir, <i><b><u> kalır", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Ayşe Kaya>Nasılsın?</v>\n<v.yan Ali>İyiyim, <c.yellow.bg_black>sen</c>?\n\n" +
    "00:00:03.000 --> 00:00:04.000\n<i.vurgu>eğik</i> <b>kalın</b> <u>altı</u> <00:00:03.500><c>karaoke</c>\n\n" +
    "00:00:05.000 --> 00:00:06.000\n<ruby>漢<rt>kan</rt>字<rt>ji</rt></ruby> <lang en>word</lang>\n";
  const blocks = srtBlocks(toSrt(vtt));
  assert.deepEqual(blocks[0].slice(2), ["Nasılsın?", "İyiyim, sen?"]);
  assert.deepEqual(blocks[1].slice(2), ["<i>eğik</i> <b>kalın</b> <u>altı</u> karaoke"]);
  assert.deepEqual(blocks[2].slice(2), ["漢字 word"]);
});

test("VTT → SRT: HTML entity'ler çözülür", () => {
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nTom &amp; Jerry &lt;3 a&nbsp;b &#305; &#x15F; &bilinmeyen;\n";
  assert.deepEqual(srtBlocks(toSrt(vtt))[0].slice(2), ["Tom & Jerry <3 a\u00A0b ı ş &bilinmeyen;"]);
});

test("VTT → SRT: boş cue, NOTE/STYLE/REGION blokları atılır; BOM ve CRLF", () => {
  const vtt = "\uFEFFWEBVTT\r\n\r\nSTYLE\r\n::cue { color: red }\r\n\r\nREGION\r\nid:alt width:40%\r\n\r\n" +
    "NOTE bu bir not\r\n00:00:09.000 --> 00:00:10.000 değil\r\n\r\n" +
    "00:00:01.000 --> 00:00:02.000\r\n\r\n" +                         // boş cue (gövdesiz)
    "00:00:02.000 --> 00:00:03.000\r\n<c> </c>&nbsp;\r\n\r\n" +       // yalnızca boşluk
    "00:00:04.000 --> 00:00:05.000\r\nDolu\r\n";
  const srt = toSrt(vtt);
  assert.equal(srt, "1\n00:00:04,000 --> 00:00:05,000\nDolu\n");
  assert.ok(!srt.includes("\r"));
});

test("VTT: WEBVTT satırından hemen sonra (boş satırsız) gelen cue kaçırılmaz", () => {
  assert.equal(toSrt("WEBVTT\n00:00:01.000 --> 00:00:02.000\nyapışık\n"), "1\n00:00:01,000 --> 00:00:02,000\nyapışık\n");
});

test("SRT normalleştirme: numara düzeltilir, nokta → virgül, boşlar atılır, biçim otomatik", () => {
  const srt = "\uFEFF7\r\n00:00:01.5 --> 00:00:02,000\r\nBir\r\nİki\r\n\r\n\r\n9\r\n00:00:03,000 --> 00:00:04,000\r\n   \r\n\r\n" +
    "00:00:05,000 --> 00:00:06,000\r\n<font color=\"#ff0\">numarasız</font>\r\n";
  assert.equal(toSrt(srt), "1\n00:00:01,500 --> 00:00:02,000\nBir\nİki\n\n2\n00:00:05,000 --> 00:00:06,000\n<font color=\"#ff0\">numarasız</font>\n");
});

test("ASS ve TTML → null (olduğu gibi kaydedilir)", () => {
  assert.equal(toSrt("[Script Info]\nTitle: x\n"), null);
  assert.equal(toSrt('<?xml version="1.0"?>\n<tt xmlns="http://www.w3.org/ns/ttml"></tt>'), null);
  assert.equal(toSrt("whatever", { format: "ass" }), null);
  assert.equal(toSrt("whatever", { format: "ttml" }), null);
});

test("parseTime: saatli, saatsiz, virgüllü, geçersiz", () => {
  assert.equal(parseTime("01:02:03.456"), 3723456);
  assert.equal(parseTime("02:03.4"), 123400);
  assert.equal(parseTime("00:00:01,000"), 1000);
  assert.ok(Number.isNaN(parseTime("1:2")));
});

// 3 parçalı HLS WebVTT: MPEGTS 900000 = 10 sn, LOCAL 0. Parça 1 ve 2'nin sınırındaki
// cue her iki parçada da var (tekrar), bir kez yazılmalı.
const seg = (cues, map = "X-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000") =>
  "WEBVTT\n" + map + "\n\n" + cues.map(([a, b, t]) => `${a} --> ${b}\n${t}\n`).join("\n");
const SEGMENTS = [
  seg([["00:00:00.500", "00:00:02.000", "Bir"], ["00:00:03.000", "00:00:04.500", "Sınırda"]]),
  seg([["00:00:03.000", "00:00:04.500", "Sınırda"], ["00:00:05.000", "00:00:06.000", "İki &amp; yarım"]]),
  seg([["00:00:08.000", "00:00:09.000", "<i>Üç</i>"]])
];

test("mergeHlsVtt: X-TIMESTAMP-MAP ofseti (900000 = +10 sn) uygulanır, tekrar eden cue tekilleşir", () => {
  const vtt = mergeHlsVtt(SEGMENTS);
  assert.match(vtt, /^WEBVTT\n\n/);
  assert.equal(toSrt(vtt), [
    "1", "00:00:10,500 --> 00:00:12,000", "Bir", "",
    "2", "00:00:13,000 --> 00:00:14,500", "Sınırda", "",
    "3", "00:00:15,000 --> 00:00:16,000", "İki & yarım", "",
    "4", "00:00:18,000 --> 00:00:19,000", "<i>Üç</i>", ""
  ].join("\n"));
});

test("mergeHlsVtt: basePts ile video başlangıcına hizalanır; LOCAL ofseti düşülür; bayt girişi", () => {
  const vtt = mergeHlsVtt(SEGMENTS, { basePts: 900000 });
  assert.match(vtt, /00:00:00\.500 --> 00:00:02\.000\nBir/);
  const shifted = seg([["00:00:12.000", "00:00:13.000", "Yerel"]], "X-TIMESTAMP-MAP=LOCAL:00:00:10.000,MPEGTS:180000");
  assert.match(mergeHlsVtt([new TextEncoder().encode(shifted)]), /00:00:04\.000 --> 00:00:05\.000\nYerel/);
});

test("mergeHlsVtt: X-TIMESTAMP-MAP'siz parça ofsetsiz; 33 bit PTS taşması açılır", () => {
  assert.match(mergeHlsVtt([seg([["00:00:01.000", "00:00:02.000", "Düz"]], "")]), /00:00:01\.000 --> 00:00:02\.000\nDüz/);
  const near = 2 ** 33 - 90000; // taşmadan 1 sn önce
  const a = seg([["00:00:00.000", "00:00:00.500", "önce"]], `X-TIMESTAMP-MAP=MPEGTS:${near},LOCAL:00:00:00.000`);
  const b = seg([["00:00:00.000", "00:00:00.500", "sonra"]], "X-TIMESTAMP-MAP=MPEGTS:90000,LOCAL:00:00:00.000");
  const srt = toSrt(mergeHlsVtt([a, b], { basePts: near }));
  assert.match(srt, /00:00:00,000 --> 00:00:00,500\nönce/);
  assert.match(srt, /00:00:02,000 --> 00:00:02,500\nsonra/);
});

test("decodeText: windows-1254 Türkçe SRT doğru çözülür", () => {
  // "ğüşıöç İĞÜŞÖÇ" windows-1254 baytları
  const bytes = Uint8Array.from([0xF0, 0xFC, 0xFE, 0xFD, 0xF6, 0xE7, 0x20, 0xDD, 0xD0, 0xDC, 0xDE, 0xD6, 0xC7]);
  assert.equal(decodeText(bytes), "ğüşıöç İĞÜŞÖÇ");
  const srt = Uint8Array.from([...Buffer.from("1\r\n00:00:01,000 --> 00:00:02,000\r\n"), ...bytes, 0x0D, 0x0A]);
  assert.equal(toSrt(decodeText(srt)), "1\n00:00:01,000 --> 00:00:02,000\nğüşıöç İĞÜŞÖÇ\n");
});

test("decodeText: UTF-8 (BOM'lu/BOM'suz), UTF-16 LE/BE BOM, ArrayBuffer", () => {
  const text = "ğüşıöç İĞÜŞÖÇ";
  const utf8 = new TextEncoder().encode(text);
  assert.equal(decodeText(utf8), text);
  assert.equal(decodeText(Uint8Array.from([0xEF, 0xBB, 0xBF, ...utf8])), text);
  const le = Buffer.from("\uFEFF" + text, "utf16le");
  assert.equal(decodeText(new Uint8Array(le)), text);
  const be = Buffer.from(le); be.swap16();
  assert.equal(decodeText(new Uint8Array(be)), text);
  assert.equal(decodeText(utf8.buffer.slice(utf8.byteOffset, utf8.byteOffset + utf8.byteLength)), text);
});

test("langLabel: kendi dilinde ad, bölge, boş/und, bilinmeyen", () => {
  assert.equal(langLabel("tr"), "Türkçe");
  assert.equal(langLabel("en"), "English");
  assert.equal(langLabel("de"), "Deutsch");
  assert.equal(langLabel("TR"), "Türkçe");
  assert.match(langLabel("pt-BR"), /^Português/);
  assert.equal(langLabel(null), null);
  assert.equal(langLabel("und"), null);
  assert.equal(langLabel("qqq-çöp"), "qqq-çöp");
});
