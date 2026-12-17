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
