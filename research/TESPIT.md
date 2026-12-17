# Dizi Sitelerinin Video Gizleme Numaraları ve Bizim Tespitimiz

v0.1 sadece **URL uzantısına** (`.mp4/.m3u8/.mpd`) ve **Content-Type** başlığına bakıyordu. Dizi siteleri bu ikisini de kolayca yanıltır. Yeni yaklaşım: `extension/detect-main.js` sayfanın kendi dünyasında (MAIN world) `fetch` ve `XMLHttpRequest`'i sarar ve **yanıtın içeriğine** bakar. Gövde `#EXTM3U` ile başlıyorsa HLS, ilk 1 KB'ta `<MPD` geçiyorsa DASH sayılır. Ne bulduysa `content.js` üzerinden background'a gönderir.

## Numaralar

| # | Numara | Nasıl görünür | Çözüyor muyuz? |
|---|---|---|---|
| 1 | **Sahte uzantı / MIME** | Playlist `playlist.txt`, `video.jpg`, `/api/source?id=42` gibi bir adresten `text/plain`, `image/jpeg` ya da `application/octet-stream` olarak gelir. | ✅ **Evet.** Bu yeni tespitin asıl amacı. Uzantı ve MIME'a bakmadan içeriği okuyoruz. |
| 2 | **Player bir iframe içinde** | Sayfa `dizi.com`, oynatıcı ise `player.baska-domain.com/embed/...` iframe'inde çalışır (çoğu zaman iç içe 2–3 iframe). | ✅ **Evet.** Bunun için manifestte `all_frames: true` ve `match_about_blank: true` olmalı. Mesaj, oynatıcının bulunduğu çerçeveden gelir. Background sekmeyi `sender.tab`'dan bilir, bu yüzden liste yine doğru sekmeye düşer. |
| 3 | **Segmentleri resim gibi göstermek** | m3u8 içinde `seg-001.jpg`, `.png`, `.html` gibi adresler olur. Bazı sitelerde gerçek TS verisinin önüne birkaç yüz baytlık sahte PNG başlığı da eklenir. | ⚠️ **Kısmen.** Tespit tarafında sorun yok: segmentleri okumuyoruz. İlk bayt `0x47` (TS) ise ya da veride NUL varsa veriyi binary sayıp atlıyoruz. Sahte PNG başlığını soymak ise **indirme/birleştirme** aşamasının işi (v0.2): TS senkron baytını (`0x47`, her 188 baytta bir) arayıp oradan kesmek gerekir. |
| 4 | **Referer / Origin kontrolü** | CDN, isteği gönderen sayfa `player.site.com` değilse 403 döner. Adres eklentiden açılınca çalışmaz. | ❌ **Tespiti etkilemez ama indirmeyi etkiler.** URL'yi buluruz, background'dan `fetch` atınca 403 alabiliriz. Çözüm v0.2+: indirmeyi sayfanın içinden yapmak (content script, aynı origin) ya da `declarativeNetRequest` ile `Referer` başlığını yeniden yazmak. |
| 5 | **Packed / obfuscated player JS** | Video adresi `eval(function(p,a,c,k,e,d){...})`, base64, XOR ya da AES ile gizlenmiş JS içinde üretilir. Statik HTML'de veya regex'le bulunamaz. | ✅ **Evet, dolaylı yoldan.** JS ne kadar karışık olursa olsun, sonunda oynatıcı playlist'i `fetch`/XHR ile **ister**. Biz o anı yakalıyoruz; şifreyi çözmemize gerek kalmıyor. |
| 6 | **Playlist'i JS ile üretip `blob:` olarak vermek** | Site m3u8 metnini JS'te oluşturur (veya şifreli yanıtı çözer), `URL.createObjectURL` ile `blob:` adresi yapar ve oynatıcıya verir. | ❌ **Şu an hayır.** `blob:` adresleri sadece sayfa içinde anlamlı ve background'a gidemiyor, bu yüzden `http(s)` dışındaki adresleri göndermiyoruz. İleride playlist **metnini** de gönderip segment adreslerini oradan almak gerekir. |
| 7 | **Kısa ömürlü imzalı URL'ler** | `...m3u8?token=abc&expires=1734...`; birkaç dakika sonra 403 verir. | ⚠️ Tespit eder, ama kullanıcı geç indirirse URL ölmüş olur. Popup'ta "sayfayı yenile" uyarısı gösterilebilir. |
| 8 | **DRM (Widevine vb.)** | Manifestte `#EXT-X-KEY:METHOD=SAMPLE-AES` + `KEYFORMAT="com.widevine..."` ya da MPD'de `ContentProtection`. | 🚫 **Kapsam dışı.** Tespit edilebilir, ama indirilmemeli. Popup "DRM korumalı" demeli. |
| 9 | **WebSocket / WebRTC / Service Worker ile veri** | Playlist fetch/XHR yerine başka bir kanaldan gelir. | ❌ Nadir. Şu an kapsam dışı. |

## Bilinen sınırlar ve tasarım kararları

- **Sayfayı bozmama:** `fetch` sarmalayıcısı orijinal promise'i **aynen** döndürür. İnceleme yan dalda yapılır: `response.clone()` alınır, akıştan en fazla 2 KB okunur ve kopya iptal edilir. Sayfanın kendi `Response`'una dokunulmaz. Bir hata çıkarsa yutulur. XHR'de prototipe sadece bir `load` dinleyicisi eklenir. `fetch.toString()` orijinali döndürür, böylece "native mi?" kontrolü yapan anti-tamper kodlar takılmaz.
- **Okunmayan yanıtlar:** `Content-Length ≥ 2MB`; `video/*` ve `audio/*` (ama `audio/mpegurl` okunur); `json`; `opaque` (no-cors) yanıtlar; 2xx/206 dışındaki durumlar.
- **Zamanlama:** `detect-main.js` `document_start`'ta çalışır, `content.js` ise daha geç yüklenebilir. Aradaki mesajlar kaybolmasın diye `content.js` açılınca bir `replay` isteği atar. `detect-main.js` de o ana kadar bulduklarını yeniden gönderir.
- **Güvenlik:** Sayfa da `postMessage` atabilir, yani sahte bir URL listeye sokabilir. `content.js` sadece `event.source === window` olan, `http(s)` adresli ve iki MIME'dan birini taşıyan mesajları iletir. En kötü ihtimalle listede sahte bir satır görünür. Ayrıcalıklı bir işlem tetiklenmez.
- **Pahalı yol yok:** Binary segmentler okunmaz. Sadece akıştan ilk parçayı okuruz, ardından kopyayı iptal ederiz.

## Kullanıcının kendi deneyebileceği

DevTools → Network panelini aç, videoyu başlat, sonra panel odaktayken **Cmd+F** (Windows: Ctrl+F) ile açılan *Search* kutusuna `#EXTM3U` yaz. Bu arama yanıt gövdelerinin içinde de arar (üstteki *Filter* kutusu ise sadece URL'de arar), böylece sahte uzantılı playlist hangi istekteyse bulunur. Sonra o isteğin *Headers* sekmesinde `Referer` başlığına bak (numara #4).
