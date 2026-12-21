# Chrome Web Store mağaza metni

Bu belgedeki metinler Chrome Web Store geliştirici panosundaki alanlara olduğu
gibi yapıştırılmak üzere yazıldı. İzin gerekçeleri ve veri kullanımı
formunun dili İngilizce, mağaza açıklamaları Türkçe ve İngilizce.

İzinler (v0.5 manifest): `webRequest`, `storage`, `downloads`, `offscreen`,
`declarativeNetRequestWithHostAccess`, host izni `<all_urls>`. Ayrıca tüm
http/https sayfalarında içerik betikleri çalışır.

---

## 0. İsim (manifest'ten otomatik gelir)

| Dil | İsim | Popup başlığı |
|---|---|---|
| TR | Video İndirici – Yakala (HLS & MP4) | Yakala |
| EN | Video Downloader – Yakala (HLS & MP4) | Yakala |

## 1. Kısa açıklama (en fazla 132 karakter)

**TR** (118 karakter)
> Sayfadaki videoları otomatik bulur; HLS akışlarını kalite seçerek MP4 olarak, MP4 ve WebM dosyalarını doğrudan indirir.

**EN** (112 karakter)
> Finds videos on the page automatically. Saves HLS streams as MP4 in your chosen quality, MP4 and WebM files directly.

## 2. Detaylı açıklama

### TR

```
Yakala, açık olan sekmede oynatılan videoları kendiliğinden bulur ve tek tıkla bilgisayarınıza kaydeder.

ÖZELLİKLER
• Otomatik tespit: Videoyu oynatmanız yeterli. Eklenti, sayfanın yüklediği video adreslerini ve akış listelerini tanır; uzantısı gizlenmiş listeleri içeriğinden ayırt eder.
• HLS, MP4 ve WebM: Doğrudan video dosyalarını ve parçalı HLS akışlarını (standart AES-128 dahil) indirir.
• Kalite seçimi: Birden fazla kalite varsa çözünürlüğü ve tahmini dosya boyutunu görerek seçersiniz.
• MP4 çıktı: HLS parçaları yeniden kodlanmadan birleştirilir ve çoğu oynatıcıda açılan tek bir MP4 dosyası olarak kaydedilir. Ayrı ses listesi varsa sese eklenir.
• Önizleme: Her video için küçük resim, süre ve boyut gösterilir; aynı videonun farklı kaynakları tek kartta toplanır.
• Reklam ayıklama: Sayfadaki ana videoya göre çok kısa olan veya reklam sunucusundan gelen videolar "muhtemelen reklam" olarak işaretlenir ve istenirse gizlenir.
• İlerleme ve iptal: Uzun indirmeler popup kapalıyken de sürer; ilerlemeyi görebilir ve istediğiniz an durdurabilirsiniz.

GİZLİLİK
Hiçbir kullanıcı verisi toplanmaz, saklanmaz veya üçüncü taraflara gönderilmez. Tüm işlem cihazınızda yapılır. Eklentinin ağ istekleri yalnızca sayfada bulunan videoların kendi sunucularına gider (önizleme ve indirme için). Hesap, analiz veya reklam hizmeti yoktur.

SINIRLAR
• YouTube'da çalışmaz.
• DRM ile korunan (şifreli lisanslı) içerikleri indirmez ve bu korumayı aşmaya çalışmaz.
• Canlı yayınlarda yalnızca o an listede bulunan bölüm alınır.

ÖNEMLİ
Yalnızca indirme hakkınız olan içerikleri indirin: kendi videolarınız, açık lisanslı içerikler veya sahibinin indirmeye izin verdiği videolar. Sitelerin kullanım koşullarına ve telif haklarına uymak kullanıcının sorumluluğundadır.
```

### EN

```
Yakala detects the videos playing in the current tab and saves them to your computer in one click.

FEATURES
• Automatic detection: Just play the video. The extension recognizes the video addresses and stream playlists the page loads, and identifies playlists by their content even when the file extension is hidden.
• HLS, MP4 and WebM: Downloads direct video files and segmented HLS streams (including standard AES-128).
• Quality selection: When several qualities are available, pick one by resolution and estimated file size.
• MP4 output: HLS segments are joined without re-encoding and saved as a single MP4 file that opens in most players. A separate audio playlist is merged in.
• Preview: Each video shows a thumbnail, duration and size; different sources of the same video are grouped into one card.
• Ad filtering: Videos much shorter than the main video on the page, or served from ad servers, are marked as "likely ad" and can be hidden.
• Progress and cancel: Long downloads continue while the popup is closed; you can watch the progress and stop at any time.

PRIVACY
No user data is collected, stored or sent to third parties. All processing happens on your device. The extension's network requests go only to the servers hosting the videos found on the page (for previews and downloads). There are no accounts, analytics or ads.

LIMITATIONS
• Does not work on YouTube.
• Does not download DRM-protected (encrypted, licensed) content and does not try to bypass such protection.
• For live streams, only the part currently in the playlist is saved.

IMPORTANT
Only download content you have the right to download: your own videos, openly licensed content, or videos whose owner allows downloading. Complying with each site's terms of use and copyright is the user's responsibility.
```

## 3. Kategori önerisi

- **Birincil:** Araçlar (Tools)
- Gerekçe: Eklenti bir indirme aracıdır. "Eğlence" gibi içerik tüketimini çağrıştıran kategoriler yerine **Araçlar** önerilir.
- Dil: Türkçe (birincil), İngilizce listeleme ayrıca eklenir.

## 4. Tek amaç beyanı (Single purpose)

> This extension has a single purpose: to find the video files and HLS video streams that the current web page loads, and let the user save a selected one to their computer as a video file. All of its features (detection, quality selection, preview, ad marking, progress display) serve this one purpose.

## 5. İzin gerekçeleri (Store formu, EN)

**webRequest**
> Used to observe the URLs and response headers (Content-Type) of requests made by the current tab, so the extension can recognize video files and HLS/DASH playlists the page loads. The extension only reads request metadata; it does not block or modify page requests, and nothing is sent off the device.

**storage**
> Used to keep the list of videos found in each tab (chrome.storage.session, cleared when the browser closes) and the state of the current download, and to remember one user setting, "Hide ads" (chrome.storage.local). No personal data is stored.

**downloads**
> Used to save the video the user chooses to their computer via the browser's download manager, with a file name based on the video title.

**offscreen**
> An offscreen document is used to download HLS segments, join them and package them into a single MP4 file in the background, so long downloads keep running while the popup is closed. The service worker cannot do this work itself because it needs DOM APIs (Blob URLs) and may be suspended.

**declarativeNetRequestWithHostAccess**
> Some video servers only answer requests that carry the page's Referer/Origin headers. While the extension fetches a video's playlist or segments (to build its preview or to download it), it adds a temporary session rule that sets these two headers only on the extension's own requests to that video's servers, and removes the rule when the work ends. Requests made by web pages are never modified.

**Host permission (`<all_urls>`)**
> Videos can be hosted on any website and are often served from a different domain (CDN) than the page. Host access is needed to detect video requests on the page the user is viewing, to run the detection content script that recognizes playlists by their content, and to download the playlist, segments and keys from the video's servers. The extension does not read or collect page content, browsing history or personal data, and sends nothing to any server of its own.

**Content scripts (all http/https pages)** — gerekirse "host permission" gerekçesine ek olarak:
> A small content script recognizes HLS/DASH playlists by their content (for example when the file extension is hidden) and lists video elements on the page. It only reports video URLs to the extension's own popup; it does not change the page or send data anywhere.

## 6. Uzaktan kod (Remote code)

**Are you using remote code?** → **No, I am not using remote code.**

> All JavaScript is included in the extension package. The only third-party library, mux.js 6.3.0 (Apache-2.0), is bundled locally in vendor/mux.min.js. The extension does not load or execute scripts from any server, and does not use eval or new Function. Network requests only download video data (playlists, segments, keys), which is treated as media, never as code.

## 7. Veri kullanımı (Data usage) formu

**What user data do you plan to collect from users now or in the future?**
Hiçbir kutu işaretlenmez:

| Kategori | Cevap |
|---|---|
| Personally identifiable information | ☐ Hayır |
| Health information | ☐ Hayır |
| Financial and payment information | ☐ Hayır |
| Authentication information | ☐ Hayır |
| Personal communications | ☐ Hayır |
| Location | ☐ Hayır |
| Web history | ☐ Hayır |
| User activity | ☐ Hayır |
| Website content | ☐ Hayır |

Not: Eklenti video adreslerini yalnızca cihazda, oturum belleğinde tutar ve hiçbir yere göndermez. Google'ın tanımında "collect" cihaz dışına aktarımı ifade ettiği için bu kategoriler işaretlenmez.

**Sertifikalar** (üçü de işaretlenir):
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases.
- ☑ I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** depodaki `PRIVACY.md` dosyasının GitHub adresi
`https://github.com/EgemenBasturk/video-indirici/blob/main/PRIVACY.md`
(depo herkese açık olmalı; değilse GitHub Pages ya da başka bir herkese açık adres gerekir).

## 8. Görseller

`bash store/shots/render.sh` ile yeniden üretilir.

| Dosya | Boyut | İçerik |
|---|---|---|
| `store/ekran-1-grup-kalite.png` | 1280x800 | Uydurma bir sayfa + popup: aynı videonun 3 kaynağı tek kartta, kalite menüsü açık |
| `store/ekran-2-indirme.png` | 1280x800 | HLS indirme ilerlemesi, reklamlar gizli |
| `store/tanitim-440x280.png` | 440x280 | Küçük tanıtım kutusu |
| `store/marquee-1400x560.png` / `-en.png` | 1400x560 | Büyük tanıtım görseli (marquee), TR / EN |
| `store/video/tanitim.mp4` / `tanitim-en.mp4` | 1280x720, 25 fps, 29,5 sn, sessiz | Tanıtım videosu (Store'a YouTube bağlantısı olarak eklenir; dosyayı yüklemek gerekir) |

Video: `bash store/video/render.sh` (sahne: `store/video/sahne.html`, kayıt: `store/video/kaydet.mjs`).

Tüm başlıklar, adresler (`*.example`) ve görseller uydurmadır; gerçek site, marka
veya telifli içerik yoktur. Kaynak: `store/shots/` (`shot.html`,
`popup-frame.html`, `tanitim.html`).
