# Video İndirici v0.4

## Chrome'a yükleme

1. Chrome'da `chrome://extensions` adresini aç.
2. Sağ üstten **Geliştirici modu** seçeneğini aç.
3. **Paketlenmemiş öğe yükle** düğmesine bas ve içinde `manifest.json` bulunan **extension/** klasörünü seç. Derleme gerekmez.
4. Önceden açık olan video sayfasını yenile ve videoyu oynat. Araç çubuğundaki eklenti simgesine tıklayarak listeyi aç.

**İndir** MP4 ve WebM dosyalarını sayfa başlığıyla kaydeder. DASH için yalnızca **URL kopyala** kullanılabilir. Blob adresleri yerine tarayıcının yaptığı ağ istekleri izlenir. DRM çözme ve YouTube desteği kapsam dışıdır.

Rozet sekmedeki benzersiz bağlantı sayısını gösterir. Sekme değiştirince liste korunur. Sayfa yeniden yüklenince veya sekme kapanınca da kayıtlar silinir. Arka planda yeni istekler gelirse liste tekrar dolabilir. Adresler oturum belleğinde tutulur. Kopyaladığın bağlantılar geçici erişim bilgileri içerebilir.

## Otomatik analiz ve önizleme

Video bulunduğunda eklenti indirme düğmesine basılmadan da ağ isteği yapar. MP4 ve WebM için sürenin %10'undaki kareye gider. HLS için en düşük bant genişlikli listenin orta parçasını ve gerekiyorsa AES-128 anahtarını alır. Analiz istekleri de aşağıda açıklanan Referer ve Origin başlıklarını kullanır.

Aynı sayfadan en fazla iki analiz çalışır. HLS indirme başlarken çalışan analizler tamamlanır, kalanlar indirme bitince devam eder. Analiz başına süre sınırı 15 saniyedir. Sunucu görüntünün okunmasına izin vermezse küçük resim boş kalabilir. Süre EXTINF toplamıdır. Tahmini boyut, saniye cinsinden süre ile bit/s cinsinden BANDWIDTH çarpımının sekize bölünmesiyle hesaplanır.

Önizleme ve HLS indirmelerinde MPEG-TS parçalarını fMP4 olarak paketlemek için [mux.js 6.3.0](https://www.npmjs.com/package/mux.js/v/6.3.0) kullanılır. npm paketindeki `dist/mux.min.js` dosyası yerel olarak `vendor/mux.min.js` yolundan yüklenir. [Apache 2.0 lisansı](vendor/LICENSE-muxjs) aynı klasördedir. Derleme gerekmez.

## HLS indirme

Chrome 116 veya üstünde HLS satırındaki **İndir** düğmesine bas. Ana listede kalite seçebilirsin. Varsayılan seçim en yüksek BANDWIDTH değerine sahip varyanttır. Çıktı **başlık.mp4** olarak kaydedilir. Eklenti aynı TS parçalarındaki H.264 görüntüyü ve AAC sesi yeniden kodlamadan MP4'e paketler. En fazla altı parça paralel indirilir ve liste sırasıyla işlenir. Ayrı bir ses listesi gerektiren kalite seçilirse indirme durur.

MP4 dönüşümü başarısız olursa eklenti **başlık.ts** dosyasını kaydeder ve sonucu indirme panelinde bildirir. TS dosyasını VLC ile açabilirsin. İlk üç parçadan sonra TS yedeği eklentiye özel geçici disk alanına (OPFS) aktarılır. İş bitince yedek silinir. Geçici alan kullanılamazsa ve dönüşüm sonradan başarısız olursa önceki parçalar yeniden istenir. Bu durumda bağlantıların hâlâ geçerli olması gerekir.

Popup kapalıyken de indirme sürer. Tekrar açarak parça sayısını ve yüzdeyi görebilir, **İptal** ile durdurabilirsin. Aynı anda tek HLS işi çalışır. Eklenti, liste, parça ve anahtar sunucularına yaptığı isteklerde sayfa adresini (sorgu dahil) Referer, sayfa kökenini Origin olarak gönderir. Geçici kural iş sonunda kaldırılır.

MPEG-TS ve standart AES-128 desteklenir. Girdi olarak fMP4, bayt aralıkları, SAMPLE-AES ve DRM desteklenmez. Ayrı ses izleri birleştirilmez. Canlı yayında yalnızca o an listedeki parçalar alınır. Büyük videolarda MP4 çıktısı ve geçici TS yedeği için yeterli boş alan gerekir.

## Service worker logları

1. `chrome://extensions` sayfasında **Video İndirici** kartını bul.
2. **Görünümleri incele** bölümündeki **service worker** bağlantısına tıkla.
3. Açılan DevTools penceresinde **Console** sekmesini seç. Video sayfasını yenileyip oynatırken **Video bulundu** kayıtlarını izle. Her yeni adres için sekme kimliği, tür ve sayı görünür.
4. Kodu değiştirince eklenti kartındaki yenile düğmesine bas ve video sayfasını da yenile.

Filtreyi geliştirmek için `background.js` içindeki `isVideoUrl` ile başla. Örneğin worker konsolunda `isVideoUrl("https://example.org/a.ts", "video/mp2t")` sonucu `false`, `isVideoUrl("https://example.org/play", "video/webm")` sonucu `true` olmalı.


## Yerel testler

Proje kökünde `node --test tests/` çalıştır. `ffmpeg` ve `ffprobe` varsa test üç sesli TS parçası üretir, MP4 süresini, iki izi ve zaman damgalarının sürekliliğini doğrular. Bu araçlar eklentinin çalışması için gerekmez.
