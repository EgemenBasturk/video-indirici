# Video İndirici v0.2

## Chrome'a yükleme

1. Chrome'da `chrome://extensions` adresini aç.
2. Sağ üstten **Geliştirici modu** seçeneğini aç.
3. **Paketlenmemiş öğe yükle** düğmesine bas ve içinde `manifest.json` bulunan **extension/** klasörünü seç. Derleme gerekmez.
4. Önceden açık olan video sayfasını yenile ve videoyu oynat. Araç çubuğundaki eklenti simgesine tıklayarak listeyi aç.

**İndir** MP4 ve WebM dosyalarını sayfa başlığıyla kaydeder. DASH için yalnızca **URL kopyala** kullanılabilir. Blob adresleri yerine tarayıcının yaptığı ağ istekleri izlenir. DRM çözme ve YouTube desteği kapsam dışıdır.

Rozet sekmedeki benzersiz bağlantı sayısını gösterir. Sekme değiştirince liste korunur. Sayfa yeniden yüklenince veya sekme kapanınca da kayıtlar silinir. Arka planda yeni istekler gelirse liste tekrar dolabilir. Adresler oturum belleğinde tutulur. Kopyaladığın bağlantılar geçici erişim bilgileri içerebilir.

## HLS indirme

Chrome 116 veya üstünde HLS satırındaki **İndir** düğmesine bas. Ana listede en yüksek BANDWIDTH değerine sahip varyant seçilir. Çıktı **başlık.ts** olarak kaydedilir. VLC ile açılır, MP4'e çevirme v0.3 için planlanıyor.

Popup kapalıyken de indirme sürer. Tekrar açarak parça sayısını ve yüzdeyi görebilir, **İptal** ile durdurabilirsin. Aynı anda tek HLS işi çalışır. Eklenti, liste, parça ve anahtar sunucularına yaptığı isteklerde sayfa adresini (sorgu dahil) Referer, sayfa kökenini Origin olarak gönderir. Geçici kural iş sonunda kaldırılır.

MPEG-TS ve standart AES-128 desteklenir. fMP4, bayt aralıkları, SAMPLE-AES ve DRM desteklenmez. Ayrı ses izleri birleştirilmez. Canlı yayında yalnızca o an listedeki parçalar alınır. Parçalar bellekte birleştirildiğinden büyük videolar RAM sınırına takılabilir.

## Service worker logları

1. `chrome://extensions` sayfasında **Video İndirici** kartını bul.
2. **Görünümleri incele** bölümündeki **service worker** bağlantısına tıkla.
3. Açılan DevTools penceresinde **Console** sekmesini seç. Video sayfasını yenileyip oynatırken **Video bulundu** kayıtlarını izle. Her yeni adres için sekme kimliği, tür ve sayı görünür.
4. Kodu değiştirince eklenti kartındaki yenile düğmesine bas ve video sayfasını da yenile.

Filtreyi geliştirmek için `background.js` içindeki `isVideoUrl` ile başla. Örneğin worker konsolunda `isVideoUrl("https://example.org/a.ts", "video/mp2t")` sonucu `false`, `isVideoUrl("https://example.org/play", "video/webm")` sonucu `true` olmalı.
