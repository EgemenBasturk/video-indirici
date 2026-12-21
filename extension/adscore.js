// Reklam puanı: bir video kaydının reklam olma olasılığını kabaca tahmin eder.
// Saf fonksiyondur: ağ, DOM veya chrome.* kullanmaz. Popup ve testler kullanır.
//
// Nasıl çalışır? Puan BASE_SCORE'dan başlar, her sinyal kendi ağırlığını ekler
// (eksi ağırlık = "ana içerik" kanıtı), sonuç 0..1 arasına sıkıştırılır.
// Puan AD_THRESHOLD ve üstündeyse reklam olasılığı yüksek kabul edilir.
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
  // > 600 sn (10 dk): dizi/film bölümü. Güçlü "ana içerik" kanıtı (eksi).
  durationLong: -0.6,
  // Sayfadaki en uzun videoya göre çok kısa (oran < RELATIVE_SHORT_RATIO). Güçlü.
  relativeShort: 0.55,
  // Sayfadaki en uzun video bu (ya da ona çok yakın). Ana içerik kanıtı (eksi).
  relativeMain: -0.4,
  // Adres bilinen bir reklam sunucusunda (AD_DOMAINS). Güçlü.
  adDomain: 0.45,
  // URL'de vast / vmap / preroll / "ad" kalıpları (AD_URL_PATTERNS). Orta.
  adUrlPattern: 0.25,
  // Doğrudan dosya (mp4/webm) ve 5 MB'tan küçük. Zayıf: kısa klip de olabilir.
  smallFile: 0.15
};

// Süre sınırları (saniye) ve küçük dosya sınırı (bayt).
const LONG_SECONDS = 600;

// Göreceli süre: sayfadaki en uzun videoya oranla.
// Örn. en uzun 45 dk ise, 30 sn'lik video oranı 30/2700 = 0.01 → reklam gibi.
const RELATIVE_SHORT_RATIO = 0.2;   // en uzunun %20'sinden kısaysa şüpheli
const MIN_LONGEST_SECONDS = 120;    // en uzun video bundan kısaysa karşılaştırma anlamsız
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
  const short = seconds < 60;
  const value = String(Math.round(short ? seconds : seconds / 60));
  return globalThis.chrome?.i18n?.getMessage(short ? "seconds" : "minutes", value)
    || value + (short ? " sn" : " dk");
}

// ─── SENİN FONKSİYONUN ──────────────────────────────────────────────────────
// Bu videonun süresini sayfadaki EN UZUN videoyla karşılaştırıp bir sinyal döndür.
//
//   duration : bu videonun süresi (saniye), hep > 0
//   longest  : sayfadaki en uzun videonun süresi (saniye) ya da null (bilinmiyor)
//
// Döndür:  { weight: <sayı>, reason: "<kısa Türkçe açıklama>" }
//          ya da sinyal yoksa null.
//
// İpuçları:
//   - longest null ise ya da MIN_LONGEST_SECONDS'tan kısaysa karşılaştırma yapma (null).
//     (Sayfada sadece kısa videolar varsa, örn. Twitter, hiçbirini reklam sayma!)
//   - oran = duration / longest
//   - oran < RELATIVE_SHORT_RATIO  → WEIGHTS.relativeShort ile "en uzun videonun %3'ü kadar" gibi bir neden
//   - arada kalırsa                → null
//   - Yüzde yazmak için: Math.round(oran * 100)
//
// Bittiğinde test et:  node --test tests/adscore.test.mjs
function relativeDurationSignal(duration, longest) {
  // 1) Karşılaştıracak bir şey yoksa ya da en uzun video bile kısaysa: sinyal yok
  if (longest == null || longest < MIN_LONGEST_SECONDS) return null;

  // 2) Oranı hesapla
  const oran = duration / longest;

  // 3) Çok kısaysa: reklam sinyali
  if (oran < RELATIVE_SHORT_RATIO) {
    return { weight: WEIGHTS.relativeShort, reason: (globalThis.chrome?.i18n?.getMessage("shortDuration",String(Math.round(oran*100))) || "en uzun videonun %" + Math.round(oran * 100) + "'i kadar") };
  }

  // 4) En uzunun kendisi (ya da ona çok yakın): ana içerik
  if (oran >= 0.9) {
    return { weight: WEIGHTS.relativeMain, reason: (globalThis.chrome?.i18n?.getMessage("longestVideo") || "sayfadaki en uzun video") };
  }

  // 5) Arada kalıyorsa
  return null;
}

// context.longestDuration: sayfadaki en uzun videonun süresi (popup hesaplar).
function scoreItem(item, context = {}) {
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
      reasons.push((globalThis.chrome?.i18n?.getMessage("adServer",String(domain)) || "Reklam sunucusu: " + domain));
    }
    const haystack = (host + url.pathname + url.search).toLowerCase();
    const pattern = AD_URL_PATTERNS.find(p => p.re.test(haystack));
    if (pattern) {
      score += WEIGHTS.adUrlPattern;
      reasons.push((globalThis.chrome?.i18n?.getMessage("urlContains",String(pattern.label)) || "URL'de " + pattern.label + " geçiyor"));
    }
  }

  // Küçük doğrudan dosya.
  const type = String((item && item.type) || "").toLowerCase();
  const size = Number(item && item.size);
  if (["mp4", "webm"].includes(type) && Number.isFinite(size) && size > 0 && size < SMALL_FILE_BYTES) {
    score += WEIGHTS.smallFile;
    reasons.push((globalThis.chrome?.i18n?.getMessage("smallFile") || "5 MB'tan küçük dosya"));
  }

  // Süre: yoksa karar verme.
  const meta = item && item.meta;
  const duration = meta && Number.isFinite(meta.duration) && meta.duration > 0 ? meta.duration : null;
  if (duration == null) {
    reasons.unshift(meta && meta.status === "error" ? (globalThis.chrome?.i18n?.getMessage("durationFailed") || "Süre okunamadı") : (globalThis.chrome?.i18n?.getMessage("durationUnknown") || "Süre henüz bilinmiyor"));
    return { score: null, isAd: false, unknown: true, reasons };
  }

  // Göreceli süre: sabit "60 sn" yerine sayfadaki en uzun videoyla karşılaştır.
  const signal = relativeDurationSignal(duration, context.longestDuration ?? null);
  if (signal) {
    score += signal.weight;
    reasons.unshift(formatSeconds(duration) + " — " + signal.reason);
  }
  // Tek başına çok uzun video her durumda ana içerik kanıtıdır.
  if (duration > LONG_SECONDS) {
    score += WEIGHTS.durationLong;
    reasons.push((globalThis.chrome?.i18n?.getMessage("longVideo") || "10 dakikadan uzun"));
  }

  score = Math.round(Math.min(1, Math.max(0, score)) * 100) / 100;
  return { score, isAd: score >= AD_THRESHOLD, unknown: false, reasons };
}

// Node testleri için dışa aktar; tarayıcıda global `scoreItem` olarak kalır.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { scoreItem, relativeDurationSignal, WEIGHTS, BASE_SCORE, AD_THRESHOLD, AD_DOMAINS };
}
