# Yakala – Video İndirici (HLS & MP4)

Açık sekmede oynatılan videoları kendiliğinden bulan ve tek tıkla
bilgisayarınıza kaydeden bir Chrome eklentisi. HLS akışlarını kalite seçerek
indirir ve yeniden kodlamadan tek bir **MP4** dosyası olarak kaydeder.

![Popup: aynı videonun kaynakları tek kartta, kalite menüsü açık](store/ekran-1-grup-kalite.png)

## Ne yapar

- **Otomatik tespit:** Videoyu oynatmanız yeterli. Sayfanın yüklediği video
  dosyaları ve akış listeleri, uzantısı gizlenmiş olsalar bile listelenir.
- **HLS, MP4, WebM:** Doğrudan dosyaları ve parçalı HLS akışlarını (standart
  AES-128 dahil) indirir.
- **Kalite seçimi:** Çözünürlük ve tahmini boyutu görerek seçersiniz.
- **MP4 çıktı:** HLS parçaları ve ayrı ses listesi tek bir MP4'te birleştirilir.
- **Önizleme:** Küçük resim, süre ve boyut. Aynı videonun farklı kaynakları tek
  kartta toplanır.
- **Altyazı:** Sayfadaki altyazılar (HLS, dosya, `<track>`) videoyla
  senkron **.srt** olarak iner. Dosya adı videonunkiyle otomatik eşleşir
  (`Bölüm 3 (1).mp4` → `Bölüm 3 (1).tr.srt`; dil bilinmiyorsa `Bölüm 3 (1).srt`),
  böylece VLC/IINA altyazıyı kendiliğinden yükler. Aynı adlı eski altyazının
  üzerine yazılır.
- **Reklam ayıklama:** Muhtemel reklamlar işaretlenir, istenirse gizlenir.
- **Gizlilik:** Hiçbir veri toplanmaz ya da gönderilmez. Ayrıntılar:
  [PRIVACY.md](PRIVACY.md).

## Kurulum

**Chrome Web Store:** _(yayınlanınca bağlantı buraya eklenecek)_

**Geliştirici modu ile (kaynaktan):**

1. Bu depoyu indirin ya da klonlayın.
2. Chrome'da `chrome://extensions` adresini açın.
3. Sağ üstten **Geliştirici modu**'nu açın.
4. **Paketlenmemiş öğe yükle**'ye basın ve `extension/` klasörünü seçin.
   Derleme gerekmez.
5. Video sayfasını yenileyip videoyu oynatın, sonra araç çubuğundaki eklenti
   simgesine tıklayın.

Chrome 116 veya üstü gerekir.

## Desteklenmeyenler

- **DRM** ile korunan (şifreli lisanslı) içerikler indirilmez; eklenti bu
  korumayı aşmaya çalışmaz.
- **YouTube**'da çalışmaz.
- DASH akışları için şimdilik yalnızca adres kopyalanabilir.
- Canlı yayınlarda yalnızca o an listede olan bölüm alınır.
- Altyazı videoyla aynı ada sahip olur ama **klasörü** izlemez: Chrome'da
  "Her dosyanın nereye kaydedileceğini sor" açıksa ve video başka bir klasöre
  kaydedildiyse altyazı İndirilenler klasörüne iner (Chrome sınırı); elle
  videonun yanına taşıyın.

> Yalnızca indirme hakkınız olan içerikleri indirin. Sitelerin kullanım
> koşullarına ve telif haklarına uymak kullanıcının sorumluluğundadır.

## Geliştiriciler için

| Konu | Nasıl |
|---|---|
| Testler | `node --test tests/` (Node 20+; `ffmpeg`/`ffprobe` varsa medya testleri de çalışır) |
| fMP4 test dosyaları | `bash tests/make-fixtures.sh` → `tests/fixtures/` (git'e eklenmez) |
| Yerel test sunucusu | `node tests/serve-fixtures.mjs [port] [--require-referer] [--cors]` |
| Store paketi | `bash scripts/paketle.sh` (Store'a yüklenecek zip'i üretir) |
| Popup önizlemesi | `extension/dev/popup-preview.html` dosyasını tarayıcıda açın |
| Store görselleri | `bash store/shots/render.sh` → `store/*.png` |

Teknik ayrıntılar (HLS işleme, analiz, Referer kuralı, service worker
kayıtları): [extension/README.md](extension/README.md). Mağaza metinleri ve
izin gerekçeleri: [store/LISTING.md](store/LISTING.md).

### Lisans

[MIT](LICENSE). Pakete gömülü [mux.js](https://github.com/videojs/mux.js)
6.3.0 Apache-2.0 lisanslıdır (`extension/vendor/LICENSE-muxjs`); ayrıntılar
[NOTICE](NOTICE) dosyasında.

---

## English

**Yakala (Video Downloader)** is a Chrome extension that detects the
videos playing in the current tab and saves them in one click. It downloads
HLS, MP4 and WebM, lets you pick the quality, and joins HLS streams (including
a separate audio playlist) into a single MP4 without re-encoding.
No data is collected or sent anywhere ([privacy policy](PRIVACY.md)).

**Install:** Chrome Web Store link _(coming soon)_, or load the `extension/`
folder via `chrome://extensions` → Developer mode → *Load unpacked*.

**Subtitles** download as synced .srt files named after the saved video
(`Episode 3 (1).mp4` → `Episode 3 (1).en.srt`), so VLC/IINA load them
automatically. Limit: if Chrome asks where to save and you pick another folder,
the subtitle still goes to the Downloads folder.

**Not supported:** DRM-protected content (no bypassing), YouTube.
Only download content you have the right to download.

**Development:** `node --test tests/`, `bash tests/make-fixtures.sh`,
`bash scripts/paketle.sh`. License: MIT; bundled mux.js is Apache-2.0 (see NOTICE).
