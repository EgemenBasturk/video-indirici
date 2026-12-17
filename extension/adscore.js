// Reklam puanı: bir video kaydının reklam olma olasılığını kabaca tahmin eder.
// Saf fonksiyondur: ağ, DOM veya chrome.* kullanmaz. Popup ve testler kullanır.
//
// Nasıl çalışır? Puan BASE_SCORE'dan başlar, her sinyal kendi ağırlığını ekler
// (eksi ağırlık = "ana içerik" kanıtı), sonuç 0..1 arasına sıkıştırılır.
// Puan AD_THRESHOLD ve üstündeyse "Muhtemelen reklam" denir.
//
// Süre bilinmiyorsa (analiz sürüyor / başarısız) karar VERİLMEZ:
// { score: null, isAd: false, unknown: true } döner. Süre en güçlü sinyal
// olduğu için onsuz yalnızca URL'ye bakıp kartı soldurmak istemiyoruz.

// ─── Ayarlanabilir ağırlıklar ───────────────────────────────────────────────
// Bunları değiştirip `node --test tests/adscore.test.mjs` ile sonucu görebilirsin.

// Hiç sinyal yokken başlangıç puanı. Düşük: varsayılan olarak "içerik" say.
const BASE_SCORE = 0.2;

// Bu puan ve üstü reklam sayılır.
const AD_THRESHOLD = 0.6;

const WEIGHTS = {
  // Süre ≤ 60 sn: pre-roll reklamların neredeyse hepsi 6/15/30 sn. Çok güçlü.
  durationVeryShort: 0.55,
  // 60–180 sn: uzun reklam ya da fragman olabilir. Orta.
  durationShort: 0.2,
  // > 600 sn (10 dk): dizi/film bölümü. Güçlü "ana içerik" kanıtı (eksi).
  durationLong: -0.6,
  // Adres bilinen bir reklam sunucusunda (AD_DOMAINS). Güçlü.
  adDomain: 0.45,
  // URL'de vast / vmap / preroll / "ad" kalıpları (AD_URL_PATTERNS). Orta.
  adUrlPattern: 0.25,
  // Doğrudan dosya (mp4/webm) ve 5 MB'tan küçük. Zayıf: kısa klip de olabilir.
  smallFile: 0.15
};

// Süre sınırları (saniye) ve küçük dosya sınırı (bayt).
const VERY_SHORT_SECONDS = 60;
const SHORT_SECONDS = 180;
const LONG_SECONDS = 600;
const SMALL_FILE_BYTES = 5 * 1000 * 1000;

// ─── Bilinen reklam alan adları ─────────────────────────────────────────────
// Alt alan adları da eşleşir: "doubleclick.net" → "pubads.g.doubleclick.net".
// Yeni bir ağ görürsen (DevTools > Network) buraya eklemen yeterli.
const AD_DOMAINS = [
  "doubleclick.net",          // Google Ad Manager / DFP
  "googlesyndication.com",    // Google AdSense
  "googleadservices.com",     // Google Ads
  "imasdk.googleapis.com",    // Google IMA SDK (video reklam oynatıcısı)
  "adservice.google.com",     // Google reklam servisi
  "2mdn.net",                 // Google'ın reklam videosu CDN'i
  "amazon-adsystem.com",      // Amazon reklamları
  "adnxs.com",                // Xandr / AppNexus
  "springserve.com",          // SpringServe (VAST)
  "spotxchange.com",          // SpotX
  "spotx.tv",
  "aniview.com",              // Aniview video reklam
  "vidoomy.com",              // Vidoomy
  "teads.tv",                 // Teads
  "smartadserver.com",        // Smart AdServer
  "adform.net",               // Adform
  "rubiconproject.com",       // Magnite
  "pubmatic.com",             // PubMatic
  "innovid.com",              // Innovid (video reklam)
  "tremorhub.com",            // Tremor
  "serving-sys.com",          // Sizmek
  "flashtalking.com",         // Flashtalking
  "adsrvr.org",               // The Trade Desk
  "admatic.com.tr",           // AdMatic (Türkiye)
  "exoclick.com",             // ExoClick (korsan sitelerde yaygın)
  "popads.net",               // PopAds
  "propellerads.com"          // PropellerAds
];

// ─── URL kalıpları ──────────────────────────────────────────────────────────
// Yol + sorgu + alan adı (küçük harf) üzerinde aranır. Sınırlar ([/_.-=?&])
// sayesinde "download", "upload", "adaptive", "head" gibi kelimeler eşleşmez.
const AD_URL_PATTERNS = [
  { re: /(^|[^a-z])vast([^a-z]|$)/, label: "'vast'" },     // VAST reklam şablonu
  { re: /(^|[^a-z])vmap([^a-z]|$)/, label: "'vmap'" },     // VMAP reklam planı
  { re: /pre-?roll|mid-?roll|post-?roll/, label: "'preroll'" },
  { re: /(^|[/_.\-=?&])ads?([/_.\-=?&]|$)/, label: "'ad'" }, // /ad/, /ads/, ad_id=, ads.site.com
  { re: /adserv(er|ing)?|advert/, label: "'adserver'" }
];

function hostMatches(hostname, domain) {
  return hostname === domain || hostname.endsWith("." + domain);
}

function formatSeconds(seconds) {
  return seconds < 60 ? Math.round(seconds) + " sn" : Math.round(seconds / 60) + " dk";
}

function scoreItem(item) {
  const reasons = [];
  let score = BASE_SCORE;

  let url = null;
  try {
    url = new URL(item && item.url);
  } catch {}

  // URL sinyalleri (süreden bağımsız).
  if (url) {
    const host = url.hostname.toLowerCase();
    const domain = AD_DOMAINS.find(d => hostMatches(host, d));
    if (domain) {
      score += WEIGHTS.adDomain;
      reasons.push("Reklam sunucusu: " + domain);
    }
    const haystack = (host + url.pathname + url.search).toLowerCase();
    const pattern = AD_URL_PATTERNS.find(p => p.re.test(haystack));
    if (pattern) {
      score += WEIGHTS.adUrlPattern;
      reasons.push("URL'de " + pattern.label + " geçiyor");
    }
  }

  // Küçük doğrudan dosya.
  const type = String((item && item.type) || "").toLowerCase();
  const size = Number(item && item.size);
  if (["mp4", "webm"].includes(type) && Number.isFinite(size) && size > 0 && size < SMALL_FILE_BYTES) {
    score += WEIGHTS.smallFile;
    reasons.push("5 MB'tan küçük dosya");
  }

  // Süre: yoksa karar verme.
  const meta = item && item.meta;
  const duration = meta && Number.isFinite(meta.duration) && meta.duration > 0 ? meta.duration : null;
  if (duration == null) {
    reasons.unshift(meta && meta.status === "error" ? "Süre okunamadı" : "Süre henüz bilinmiyor");
    return { score: null, isAd: false, unknown: true, reasons };
  }

  if (duration <= VERY_SHORT_SECONDS) {
    score += WEIGHTS.durationVeryShort;
    reasons.unshift(formatSeconds(duration) + " — 1 dakikadan kısa");
  } else if (duration <= SHORT_SECONDS) {
    score += WEIGHTS.durationShort;
    reasons.unshift(formatSeconds(duration) + " — 3 dakikadan kısa");
  } else if (duration > LONG_SECONDS) {
    score += WEIGHTS.durationLong;
    reasons.unshift(formatSeconds(duration) + " — uzun video, ana içerik");
  }

  score = Math.round(Math.min(1, Math.max(0, score)) * 100) / 100;
  return { score, isAd: score >= AD_THRESHOLD, unknown: false, reasons };
}

// Node testleri için dışa aktar; tarayıcıda global `scoreItem` olarak kalır.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { scoreItem, WEIGHTS, BASE_SCORE, AD_THRESHOLD, AD_DOMAINS };
}
