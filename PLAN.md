# Video İndirici — Chrome Eklentisi (MV3)

Amaç: dizi/film sitelerinde çalışan, ücretsiz video indirme eklentisi + scraping/reverse engineering öğrenmek.

## Kapsam
- ✅ Direkt dosya (.mp4/.webm), HLS (.m3u8), DASH (.mpd), blob: URL arkasındaki stream'ler
- ❌ DRM (Widevine: Netflix, Disney+, Spotify vb.) — korumayı aşmak yok
- ❌ YouTube (Web Store politikası + sürekli değişen şifreleme)

## Mimari
- background (service worker): webRequest ile ağı izler, video URL'lerini sekme bazında kaydeder, rozet sayısı
- content script: sayfadaki <video>/<source> etiketlerini tarar
- popup: bulunan videoların listesi + indir butonu
- offscreen document (v0.2+): HLS parçalarını birleştirme

## Sürümler
- v0.1: mp4 yakala + indir, popup listesi  ← şu an
- v0.2: HLS (.m3u8) indir + birleştir (.ts → tek dosya)
- v0.3: ilerleme çubuğu, kalite seçimi, güzel popup
- v0.4: DASH (.mpd)

## Klasörler / ekip (Herdr)
- extension/  → Codex worker (kod)
- research/   → Claude worker (açık kaynak eklenti incelemesi, rapor)
- Lider: plan, review, birleştirme, kullanıcıya anlatım

## Kullanıcının elle yapacakları
- isVideoUrl() filtresini (regex) geliştirmek
- popup tasarım kararları
- bir siteyi DevTools > Network'te kendisi incelemek

## v0.3 — Önizleme, kalite seçimi, reklam ayıklama

### Veri sözleşmesi (iki worker da buna uyar)
storage.session `videos:<tabId>` listesindeki her kayda background `meta` alanı ekler:
```js
item.meta = {
  status: "pending" | "done" | "error",
  error: "…" | null,
  duration: 2712.4 | null,          // saniye (HLS: EXTINF toplamı, mp4: video.duration)
  thumb: "data:image/jpeg;base64,…" | null,  // ~200px genişlik, kalite 0.7
  width: 1920 | null, height: 1080 | null,
  isMaster: true|false,             // HLS master playlist mi
  variants: [                       // master ise, yüksekten düşüğe
    { url, bandwidth, resolution: "1280x720", height: 720, codecs, estSize /* bayt, bandwidth*duration/8 */ }
  ],
  parent: "<master url>" | null     // bu kayıt bir master'ın varyantıysa (popup gizler)
}
```
- İndirme mesajı varyant URL'si alabilir: `{ action: "download", url: <seçilen varyant veya mp4 url>, title }`
- Reklam puanı: `extension/adscore.js` → `scoreItem(item) => { score: 0..1, isAd: bool, reasons: ["30 sn'den kısa", …] }` (saf fonksiyon, popup kullanır)

### İş bölümü
- Codex: analiz (background kuyruğu + offscreen: varyantlar, süre, önizleme; mux.js vendor), indirme varyant URL'si alır
- Claude: adscore.js + testleri, popup yeniden tasarım (kartlar), master/varyant gruplama görünümü
