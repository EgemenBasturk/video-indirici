# v0.4 Kod İncelemesi — mux.js ile HLS → MP4

**Kapsam:** `git diff` (commit `d01ccf6` üstündeki çalışma kopyası): `extension/offscreen.js`, `background.js`, `analyze.js`, `popup.js`, `tests/mp4.test.cjs`.
**Yöntem:** Kod okuma + gerçek mux.js (`extension/vendor/mux.min.js` 6.3.0) ve gerçek `offscreen.js` kodu ile scratchpad'de deney (proje dosyaları değiştirilmedi). ffmpeg ile B-frame'li H.264 + AAC TS parçaları üretip `createMp4Writer`'dan geçirdim; çıktıyı ffprobe, headless Chrome ve macOS AVFoundation ile kontrol ettim.

## Özet

| # | Önem | Bulgu |
|---|---|---|
| 1 | **Kritik (macOS)** | Çıktı fragmanlı MP4. Chrome/VLC/ffmpeg oynatıyor; macOS AVFoundation (QuickTime, Finder önizleme) süreyi ~27 saat görüyor ve kare çözemiyor. |
| 2 | **Orta** (v0.2'den kalma) | 30 sn zaman aşımı gövde indirmesini de kapsıyor. 6 paralel istekle ~6 Mbps altındaki bağlantılarda yüksek kaliteli yayınlar hiç inmiyor. |
| 3 | **Orta** | Başarılı yolda bile tüm yayın OPFS'e yedekleniyor (1 GB bölümde +1 GB gereksiz disk yazımı), her parça döngüde sırayla `await` ediliyor. |
| 4 | Küçük | Ses ya da görüntü izi olmayan yayınlar her zaman `.ts` yedeğine düşüyor ve "mp4'e çevrilemedi" diye raporlanıyor. Ayrı sesli varyant, master analiz edilmemişse sessiz video olarak iniyor. |
| 5 | Küçük | Yedekten kurtarma (OPFS yoksa) bütün önceki parçaları sırayla ve ilerleme göstermeden yeniden indiriyor. |
| 6 | Küçük | Anahtar isteği bir kez başarısız olursa reddedilmiş promise önbellekte kalıyor. O anahtarı kullanan bütün parçalar yeniden denenmeden düşüyor. |
| 7 | Küçük | Tarayıcı çökerse `hls-backup.ts` OPFS'te kalıyor. Ancak bir sonraki tamamlanan işte siliniyor. |
| — | Test | `tests/mp4.test.cjs` içindeki "kesintisiz DTS" doğrulaması kendini doğruluyor (joinTimeline zaten bunu yazıyor). Paket sayısı ve A/V farkı kontrol edilmiyor. |

Sorulan 5 başlıktan **zaman damgası birleştirme (3)**, **bellek bırakma (1)**, **sıralama/kilitlenme (2)** ve **offscreen/SW ömrü (5)** konularında hata bulamadım; ayrıntılar en altta. Deney sonuçları da orada.

---

## 1. Kritik (macOS kullanıcısı için): Fragmanlı MP4, AVFoundation'da açılmıyor

**Yer:** `extension/offscreen.js:219-243` (`createMp4Writer`). Çıktı = `initSegment` (moov, örnek tablosu boş, `mvex` var) + her parça için `moof`/`mdat` çiftleri.

**Ne buldum:**
- 10 dakikalık (600 sn, 100 parça) çıktıda kutu yapısı: `ftyp`, `moov`, 200× `moof`, 200× `mdat`.
- `mvhd.duration = 65536` (90 kHz'de ~0,73 sn), `mehd` yok. `tkhd`/`mdhd` süreleri mux.js tarafından 0xFFFFFFFF ("bilinmiyor") yazılmış. Bu MSE için normaldir, ama dosya olarak oynatılınca sorun çıkarır.
- **AVFoundation** (QuickTime Player'ın kullandığı çatı), Swift ile `AVURLAsset` testi:
  - Süre **97.397 sn (~27 saat)**. Video izi 47.721 sn, yani 0xFFFFFFFF/90000.
  - `AVAssetImageGenerator` 1., 300. ve 590. saniyede **"Cannot Open"** veriyor.
  - `AVAssetReader` 0 video örneği okuyor.
  - Aynı TS'nin `ffmpeg -c copy` ile normal MP4'e çevrilmiş hali: süre 600,02 sn, bütün kareler okunuyor.
- **Chrome** aynı dosyada süreyi 600,07 sn okuyor (headless test). ffprobe/VLC de sorunsuz.
- Yalnızca süre alanlarını gerçek değerlerle yamamak (`mvhd`/`tkhd`/`mdhd`) AVFoundation'da süreyi düzeltiyor (606 sn), ama **kareler yine açılmıyor**. ffmpeg'in kendi fragmanlı çıktısı (`empty_moov`) da AVFoundation'da sadece ilk fragmanı görüyor. Yani kök sorun, fragmanlı yapının kendisi.

**Somut senaryo:** Kullanıcı macOS'ta 45 dakikalık bölümü indiriyor, Finder'da çift tıklıyor. QuickTime ya açmıyor ya da yanlış süre gösterip oynatmıyor. Chrome'a sürükleyince ise oynuyor.

Not: QuickTime Player'ı arayüzden açıp denemedim. Bulgu, QuickTime'ın kullandığı AVFoundation API'leriyle alınan sonuçlara dayanıyor.

**Öneri:** Fragmanlı olmayan MP4 üretmek gerekiyor: tek `moov` içinde `stbl` tabloları, ardından tek `mdat`.
- `joinTimeline` zaten her `trun`'u ayrıştırıyor. Örnek süreleri, boyutları, bayrakları (anahtar kare) ve CTS değerleri buradan toplanabilir.
- Sonunda `stts`, `ctts`, `stss`, `stsz`, `stsc`, `co64` tabloları yazılır, `mvhd`/`tkhd`/`mdhd` süreleri gerçek değerle doldurulur.
- `mdat` içeriği zaten Blob'larda duruyor; `moov` dosyanın sonuna konabilir (`ftyp` + `mdat` Blob'ları + `moov`). Böylece veri yeniden kopyalanmaz.

Kısa vadeli seçenek: README'ye "QuickTime değil VLC/IINA kullanın" notu eklemek.

---

## 2. Orta (önceden var): Zaman aşımı gövdeyi de kapsıyor, yavaş bağlantıda iş tamamen düşüyor

**Yer:** `extension/offscreen.js:106-110`. `AbortSignal.timeout(30000)` hem `fetch` hem `response.arrayBuffer()` için geçerli. Paralellik `offscreen.js:172`'de 6. Kod v0.2'den beri böyle (bu diff'te değişmedi), ama v0.4'ün asıl yolunu doğrudan etkiliyor.

**Senaryo:**
- 1080p, ~5 Mbps, 6 sn'lik parça ≈ 3,75 MB.
- 6 istek aynı anda çalışınca bant genişliği altıya bölünür: 6 × 3,75 MB = 22,5 MB'ın 30 sn'de inmesi için ~6 Mbps gerekir.
- 5 Mbps'lik bir bağlantıda her istek 30. saniyede kesilir. 3 deneme de aynı nedenle düşer, sonuç "3 deneme başarısız. … TimeoutError" olur.
- Bu durumda kullanıcı yüksek kaliteli yayınları hiç indiremez. Popup varsayılan olarak en yüksek kaliteyi seçtiği için en sık görülecek durum bu.

**Öneri:** Zaman aşımını "veri gelmeden geçen süre" olarak uygulamak. hls-downloader'daki `fetch-loader.ts` bunu yapıyor: her yeni veri parçasında sayaç sıfırlanıyor (bkz. `research/RAPOR.md` §3.2).

---

## 3. Orta: Başarılı yolda bile bütün yayın OPFS'e yazılıyor

**Yer:** `extension/offscreen.js:255-272` (`backup`) ve `:306` (`await backup(bytes, index)`).
- `index >= 2` olan her parça, MP4 dönüşümü başarılı olsa bile `hls-backup.ts`'e yazılıyor.
- İş bitince `discardBackup` (`:251-254`) yazılanları `abort` ile atıyor.

**Senaryo:** 1 GB'lık bölüm indirilirken:
- MP4 Blob'ları ~1 GB tutuyor (Chrome bunları bellek sınırını aşınca diske taşır).
- OPFS yedeği +1 GB.
- İndirilen dosya +1 GB.
- Yani diskte geçici olarak ~3 GB gerekiyor. Ayrıca her parçanın diske yazılması ana döngüde `await` ediliyor, yani transmux → diske yaz → sıradaki parça zinciri sıralı ilerliyor.

Disk dolarsa yedek sessizce kapanıyor (`:266-268`), MP4 yine üretiliyor. Bu yüzden doğruluk hatası değil, kaynak ve hız sorunu.

**Öneri:** Yedek sadece "ilk N parçada sorun çıkmadıysa sonradan da çıkmaz" varsayımını kurtarmak için var. Pratikte geç hatalar (iz değişimi, `#EXT-X-DISCONTINUITY`) sıklıkla reklam geçişlerinde olur. Seçenekler:
- **(a)** Yedeği kaldırmak. Geç hatada `reload` ile yeniden indirmek ya da hatanın olduğu yerde iki ayrı dosya kaydetmek.
- **(b)** Yedeği sadece playlist `#EXT-X-DISCONTINUITY` içeriyorsa açmak.

---

## 4. Küçük: Tek izli yayınlar hep `.ts` oluyor, ayrı sesli varyant sessiz iniyor

**Yer:** `extension/offscreen.js:226-227`. Init segmentinde video **ve** ses izi zorunlu tutuluyor.
- **Senaryo A:** Sessiz bir tanıtım yayını ya da sadece ses içeren bir yayın (radyo/podcast HLS). İlk parçada `throw` → bütün iş `.ts` olarak kaydediliyor ve popup "mp4'e çevrilemedi" diyor. Dosya aslında sağlam ve mux.js tek izi MP4'e çevirebilirdi.
- **Senaryo B:** Ayrı sesli bir yayında master'ın analizi 15 sn'de bitmedi (`meta.status: "error"`, `variants: []`).
  - Oynatıcının istediği varyant (medya listesi) kendi kartıyla listede görünüyor, `parent` boş.
  - `background.js:197-200`'deki kontrol `meta.variants` üzerinden çalıştığı için bunu yakalayamıyor. `offscreen.js:137`'deki kontrol de sadece master'dan geçilince çalışıyor.
  - Sonuç: sadece görüntü inen bir `.ts`, ve "mp4'e çevrilemedi" mesajı. Kullanıcı sessiz bir video alıyor.

**Öneri:** Tek izi kabul etmek (sadece "iz kümesi değişti" durumunu hata saymak). Medya listesinde sadece video parçası geldiğinde (ilk parçada ses izi yoksa) "Bu yayının sesi ayrı" uyarısı vermek.

## 5. Küçük: OPFS yoksa kurtarma sessiz ve sıralı yeniden indirme yapıyor

**Yer:** `extension/offscreen.js:286`. `for (let i = 0; i < index; i++) ts.push(new Blob([await reload(i)]))`.
- 900 parçalı bir bölümde hata 850. parçada olursa 850 parça teker teker (paralellik yok) yeniden iniyor.
- Bu sırada `progress` gönderilmiyor, popup "850/900" ekranında dakikalarca donmuş gibi görünüyor.
- İptal çalışıyor (sinyal `load`'a geçiyor).

## 6. Küçük: Başarısız anahtar isteği önbellekte kalıyor

**Yer:** `extension/offscreen.js:151`. `keys.set(address, request(...).then(importKey))`.
- 3 deneme sonunda reddedilen promise Map'te kalıyor.
- Aynı anahtarı kullanan bütün sonraki parçalar (çoğu yayında hepsi) tekrar denemeden aynı hatayla düşüyor.
- Senaryo: anahtar sunucusu 2 sn boyunca 503 veriyor ve 3 deneme (300+600 ms bekleme) bu süreye sığıyor. Bütün indirme boşa gidiyor.

**Öneri:** Hata durumunda `keys.delete(address)`.

## 7. Küçük: Çökmede yedek dosya kalıyor

**Yer:** Dosyayı sadece `background.js:180-183` (`finish`) siliyor. Tarayıcı indirme sırasında çökerse `storage.session` temizlenir. Açılışta `job.running` olmadığı için `finish` çağrılmaz ve `hls-backup.ts` (en kötü ~1 GB) bir sonraki tamamlanan işe kadar OPFS'te kalır. Açılış rutininde (`background.js` sonundaki `serializeHls` bloğu) iş yoksa dosyayı silmek yeterli.

---

## Hata bulunmayan başlıklar (kontrol ettim)

### Zaman damgası birleştirme — doğru (deneyle doğrulandı)
`joinTimeline` (`offscreen.js:195-215`): her izin ilk `tfdt` değeri korunuyor, sonrakiler önceki bitişe ekleniyor. Mux.js `keepOriginalTimestamps:false` ile ses izini video'nun başlangıç DTS'ine göre hizalıyor, bu yüzden ilk göreli fark korunuyor. Deney sonuçları:

| Kaynak | Paket (video/ses) | A/V başlangıç farkı | Son paket − ilk paket |
|---|---|---|---|
| 25 fps, B-frame=3, sürekli PTS, 10×2 sn | 500/939 → **500/939** | 21,3 ms → **21,3 ms** | — |
| Aynısı, her parçada sıfırlanan PTS (`-reset_timestamps 1`) | 500/939 → **500/939** | 21,3 ms → **21,3 ms** | — |
| 29,97 fps, B-frame=3, 44,1 kHz, 100×6 sn (10 dk) | 17982/25841 → **17982/25841** | 23,2 ms → **23,2 ms** | video 599,966 → **599,966** sn; ses 600,0036 → **600,0036** sn |

- Örnek düşmüyor, 10 dakikada kayma yok.
- B-frame'de ilk kare DTS'ten başlıyor ve CTS (`trun` v0, işaretsiz) ile sunuluyor. Video, kaynakta olduğu gibi sesten ~2 kare geç sunuluyor; ek bir kayma yok.
- **Test önerisi:** `tests/mp4.test.cjs:71-75`'teki DTS süreklilik kontrolü `joinTimeline` tarafından zaten garanti ediliyor, yani hiçbir şey test etmiyor. Yerine kaynak TS ile çıktının `nb_read_packets` sayılarını ve ilk/son PTS farklarını karşılaştırmak, gerçek bir hatayı (örn. her parçada ses karesi düşmesi) yakalar.

### Bellek: parçalar bırakılıyor
- `parts[i] = null` (`:177`), pencere en fazla 6 (`schedule(i+6)` sadece tüketim sonrası, `:180`).
- `bytes` her turdan sonra erişilemez oluyor. MP4 verisi Blob'a kopyalanıyor (`:232`), yani renderer belleğinde değil, Chrome'un Blob deposunda (gerekirse diske taşınıyor) duruyor.
- İlk 3 parçanın `ts` kopyası `index===2`'de diske yazılıp `ts.length = 0` ile bırakılıyor (`:270`).
- Object URL (`:333`) revoke edilmiyor, ama `finish` → `closeDocument` (`background.js:178`) belgeyle birlikte bırakıyor. Bu da indirme `complete`/`interrupted` olduktan sonra çağrılıyor, doğru sıra.
- Analizdeki MediaSource URL'si `analyze.js:157` `finally` içinde revoke ediliyor.
- Kaynak tüketimi için bkz. bulgu #3.

### Sıralama / yarış / iptal: kilitlenme yok
- Her `parts[i]` kendi başına çözülen bir promise ve hatalar değer olarak yakalanıyor (`:169`), yani beklenmeyen bir red ya da kilitlenme yok.
- Ana döngü sırayla bekliyor. Hata, sırası geldiğinde fırlatılıyor; `finally` → `dispose`, `.catch` → `controller.abort()` → diğer 5 istek kesiliyor.
- İptal yolu: popup → background `cancel` → offscreen `stop` (`abort`) → `finish` belgeyi kapatıyor. Belgeden geç gelen `failure`/`progress` mesajları `job.id`/`running` kontrolüyle (`background.js:230`) yok sayılıyor.
- `startJob` offscreen'e `start` gönderirken offscreen hemen yanıt veriyor (`:331`). Arkasından gelen `hosts` mesajı `serializeHls` kuyruğunda `startJob` bitince işleniyor; karşılıklı bekleme yok.

### Offscreen ömrü ve SW uykusu: sorun yok
- `BLOBS` gerekçeli offscreen belgesi Chrome tarafından kendiliğinden kapatılmıyor (sadece `AUDIO_PLAYBACK` sessizlikte kapanır).
- SW uyusa bile: iş durumu `storage.session`'da, DNR kuralı oturum kuralı, mesaj dinleyicileri üst seviyede. Offscreen'in her `send` çağrısı SW'yi uyandırıyor.
- SW yeniden başlarken `paused` varsayılan olarak `true` (`background.js:320`). Açılış rutini, belge yaşıyorsa iş sürerken analiz kuyruğunu açmıyor; belge yoksa işi "İndirme belgesi kapandı" ile kapatıyor.
- Her parçada `progress` mesajı (storage yazımı) gidiyor; tek tek çağrılar 5 dakikalık sınıra yaklaşmıyor.
- Analizler iş başlamadan önce `allSettled` ile bekleniyor (`background.js:213`), yani `finish`'in `closeDocument`'ı çalışan bir analizi öldürmüyor.

### Yedek `.ts` yolu: çalışıyor (bulgu #4/#5 dışında)
- Hata ilk 3 parçadaysa: RAM'deki `ts` kullanılıyor.
- Hata ≥3. parçadaysa: OPFS dosyası `close` → `getFile()` anlık görüntüsü + o anki parça + sonrakiler. Sıra doğru.
- Disk yazımı ortada düştüyse (`stream = null`), yarım dosya kullanılmıyor, `reload` yoluna geçiliyor. Bu doğru.
- Background `mime === "video/mp2t"` ile uzantıyı `.ts` yapıyor ve dosyayı indirme tamamlandıktan sonra siliyor (`background.js:243-246`, `:180-183`).
