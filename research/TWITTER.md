# X (Twitter) videoları: yapı ve bizim tespit

Tarih: 2026-12-21. Giriş gerektiren hiçbir sayfa açılmadı; canlı bir tweet'ten
playlist çekilmedi. Aşağıda **[doğrulandı]** bir kaynakta açıkça geçenleri,
**[çıkarım]** kaynakların bir araya getirilmesiyle varılan ama elle bir tweet
üzerinde denenmesi gerekenleri gösterir.

## 1. Video nereden gelir

API'deki her video medyasında `video_info.variants[]` listesi bulunur. Her
öğenin bir `url` alanı vardır; `bitrate` ve `content_type` alanları da olabilir.
yt-dlp her öğeyi ikiye ayırır: URL'de `.m3u8` geçiyorsa HLS master olarak,
geçmiyorsa doğrudan http (mp4) varyantı olarak işler. mp4'lerde çözünürlüğü
URL'deki `WxH` kısmından okur. **[doğrulandı: yt-dlp `twitter.py`,
`_extract_variant_formats`, `extract_from_video_info`]**

| Tür | URL biçimi (video.twimg.com) | Ne olduğu |
|---|---|---|
| HLS master | `…/ext_tw_video/<id>/pu/pl/<hash>.m3u8?…` ya da `…/amplify_video/<id>/pl/…m3u8` | Web oynatıcının kullandığı yol |
| Doğrudan mp4 | `…/vid/avc1/<W>x<H>/<hash>.mp4?tag=…` | API'de var. Web oynatıcı çoğunlukla bunu **istemez** [çıkarım] |
| GIF | `…/tweet_video/<hash>.mp4` | Sesi olmayan tek bir mp4. HLS yok, `<video src>` ile doğrudan oynar [çıkarım] |

Küçük resim `pbs.twimg.com/ext_tw_video_thumb/…` ya da `amplify_video_thumb/…`
adresinden gelir; video sunucusundan değil. **[doğrulandı: yt-dlp test verisi]**

## 2. HLS master: ses ayrı, fMP4

- X, ses ve görüntüyü önceden birleştirilmiş olarak vermeyi bırakıp **ayrı
  video ve ses HLS** listelerine geçti. Ses listeleri, master'daki
  `EXT-X-MEDIA:TYPE=AUDIO` gruplarıdır. Grup adı bitrate'i taşır (yt-dlp
  `hls-audio-64000`, `hls-audio-128000` gibi format id'lerinden okur). yt-dlp
  video ve sesi ayrı indirip birleştirir (`hls-900+hls-audio-64000-Audio`).
  **[doğrulandı: yt-dlp PR #9257, issue #9202]**
- Parçalar `.m4s`, yani fMP4/CMAF. Her media playlist'in bir `EXT-X-MAP`
  init'i vardır. **[doğrulandı: VDH forumu "m3u8 + .m4s"]** Daha eski (≈2019)
  yapıda 9 parçalık `.ts` HLS kullanılıyordu. **[doğrulandı: Mozilla bug 1572705]**
- Beklenen master biçimi **[çıkarım]**:
  ```
  #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-128000",NAME="Audio",URI="/…/pl/mp4a/128000/<hash>.m3u8"
  #EXT-X-STREAM-INF:BANDWIDTH=…,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="audio-128000"
  /…/pl/avc1/1280x720/<hash>.m3u8
  ```
  URI'ler kökten başlar (`/ext_tw_video/…`), bu yüzden master URL'ine göre
  çözülmeleri gerekir.
- **Önemli:** Video varyant listesinde ses yok. Sadece varyantı indirirsek
  dosya **sessiz** çıkar. Bu, REVIEW-v0.4'teki "master analiz edilmemişse ayrı
  sesli varyant sessiz iner" bulgusunun X'teki karşılığı.

## 3. Bizim tespit bunları yakalar mı

| Ne | webRequest (background.js) | detect-main.js | Not |
|---|---|---|---|
| master `.m3u8` | ✔ Yolu `.m3u8` ile bitiyor; query önemli değil (`pathname` bakılıyor) | ✔ Oynatıcı fetch/XHR ile çekiyor, `#EXTM3U` | Asıl indirilecek öğe bu |
| video/ses media `.m3u8` | ✔ Ayrı öğe olarak da düşer | ✔ | `meta.parent` dolmazsa popup'ta kalabalık yapar, ses listesi "videosuz" öğe olarak görünür |
| `.m4s` parçaları | ✘ Bilerek eleniyor (background.js:14) | ✘ İkili veri, peek atlanıyor | Doğru davranış |
| GIF `tweet_video/*.mp4` | ✔ `.mp4` ya da `video/mp4` | — | DOM taraması da yakalar (`<video src>`) |
| `vid/…/*.mp4` | Sadece sayfa isterse | — | Web oynatıcı genelde istemez, liste yalnızca API'de |

- **Oynatma:** Video MSE üzerinden oynatılır, `<video>` öğesinin `src`'si
  `blob:` olur. **[doğrulandı: Mozilla bug 1572705 "HLS playlist … through
  MSE"]** Bu yüzden DOM taraması işe yaramaz; yakalayan webRequest ve
  detect-main.js olur.
- **Referer:** Belgelenmiş bir zorunluluk bulamadım. Bir PieFed geliştiricisi
  sunucudan aldığı 403'ün Referer yüzünden olduğundan şüphelendi, ama aynı URL
  aynı sunucudan çıplak `curl` ile denendiğinde **200** döndü. Yani en azından
  bazı URL'ler Referer'sız açılıyor. **[doğrulandı: scribe.disroot.org yazısı]**
  Bizim declarativeNetRequest Referer kuralı zaten sayfanın adresini
  gönderiyor, yani her iki durumda da çalışırız. Bazı URL'lerde `tag=…`/imza
  bulunabilir, bu yüzden URL'leri değiştirmeden kullanmak gerekir **[çıkarım]**.
- **CORS:** Offscreen'den yapılan fetch eklenti kökeninden çıkar ve
  `host_permissions` ile CORS'a takılmaz. Sayfa bağlamından fetch gerekmiyor.

## 4. Yapılacaklar (v0.5)

1. Bir media playlist (EXT-X-MAP'li) seçildiğinde, aynı sekmedeki master'dan
   AUDIO grubunu bulup **sesi de indirip birleştirmek**. Bunu sınamak için
   `tests/fixtures/fmp4-split` bu yapının birebir benzeridir.
2. Popup'ta master varken video/ses media listelerini gizlemek. Gizleme
   `meta.parent` ile çalışıyor; ses listesi için de bir parent bağı gerekir.
3. GIF'ler sessiz ve kısa olduğu için adscore'da "kısa = reklam" sayılabilir.
   `video.twimg.com/tweet_video/` reklam sayılmamalı (istisna ya da
   `durationVeryShort` cezasını kaldırmak).
4. Elle doğrulama (giriş yapmış kullanıcı, kendi tarayıcısında): DevTools
   Network'te `m3u8` filtresi → master'ı aç → `EXT-X-MEDIA` ve `EXT-X-MAP`
   satırlarını görüp yukarıdaki [çıkarım]ları teyit etmek.

## Kaynaklar

- yt-dlp `yt_dlp/extractor/twitter.py` (master dalı, 2026-12-21'de okundu): https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/twitter.py
- yt-dlp PR #9257, "Extract bitrate for HLS audio formats": https://github.com/yt-dlp/yt-dlp/pull/9257
- yt-dlp issue #9202, "twitter: not best audio": https://github.com/yt-dlp/yt-dlp/issues/9202
- Mozilla Bug 1572705 (Twitter, HLS + MSE): https://bugzilla.mozilla.org/show_bug.cgi?id=1572705
- VDH Q&A, "HLS using fragmented mp4" (Twitter .m4s): https://groups.google.com/g/video-downloadhelper-q-and-a/c/0X9OC4sqLm4
- PieFed, video.twimg.com 403 / curl 200: https://scribe.disroot.org/post/8732460
- HLS spec, EXT-X-MAP / EXT-X-MEDIA: https://datatracker.ietf.org/doc/html/draft-pantos-hls-rfc8216bis
