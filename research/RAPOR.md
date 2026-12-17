# Araştırma Raporu — Açık Kaynak HLS İndirme Eklentisi İncelemesi

**İncelenen proje:** [puemos/hls-downloader](https://github.com/puemos/hls-downloader) (MIT lisans, ~2.8k yıldız, son push 2026-12-15)
**Klon:** `research/kaynak/hls-downloader/` (commit `1f05a85`, `--depth 1`)
**Neden bu proje:** En popüler, aktif bakımı olan açık kaynak HLS eklentisi. Aynı koddan hem **MV2** (Firefox) hem **MV3** (Chrome) build alıyor; MV3'te tam bizim planladığımız gibi *offscreen document* kullanıyor. TypeScript + Redux ile yazılmış, okunabilir.

> Not: Aşağıdaki tüm `dosya:satır` yolları `research/kaynak/hls-downloader/` köküne göredir.
> Not 2: `research/kaynak/hls-downloader` kendi `.git` klasörüne sahip. Ana repoya yanlışlıkla "embedded repo" olarak eklenmesin diye `research/.gitignore` içine `kaynak/` yazdım.

---

## 0. Büyük resim (tek paragraf)

Background (service worker) `webRequest.onCompleted` ile **tüm ağ trafiğini dinler**, `.m3u8` olan cevapları yakalar ve sekme bazında listeye ekler. Kullanıcı popup'tan kalite seçince, background m3u8'i `m3u8-parser` kütüphanesiyle parse eder, segmentleri `fetch()` ile **paralel** indirir, gerekiyorsa AES-128 ile Web Crypto API'de çözer, parçaları **OPFS / IndexedDB**'ye yazar. En sonda bir **offscreen document** açılır; içinde bir Web Worker **ffmpeg.wasm** ile parçaları tek bir `.mp4`'e birleştirir (`-c copy`, yeniden kodlama yok), `URL.createObjectURL` ile blob URL üretir ve background bunu `chrome.downloads.download()` ile diske kaydeder.

```
[Sayfa] --m3u8 isteği--> webRequest.onCompleted (SW) --> Redux store (playlists)
                                                           |
[Popup] --kalite seç--> download-job-epic: parse -> fetch segment xN -> AES çöz -> OPFS'e yaz
                                                           |
                       offscreen.html -> Worker(ffmpeg.wasm) -> output.mp4 -> blob: URL
                                                           |
                                       chrome.downloads.download({url: blob:...})
```

---

## 1. manifest.json izinleri ve neden gerektikleri

Repoda iki manifest var: `src/assets/manifest.json` (MV2, Firefox) ve `src/assets/manifest.chrome.json` (MV3, Chrome). Hangisinin kopyalanacağını `scripts/copy-assets.mjs:13-15` seçiyor. Bizi ilgilendiren MV3 olanı:

`src/assets/manifest.chrome.json:17-38`

| İzin | Neden gerekli |
|---|---|
| `webRequest` | Ağ isteklerini **gözlemlemek** için (engellemek değil). `.m3u8` yakalamanın kalbi. MV3'te *blocking* webRequest yok ama sadece izleme serbest. |
| `host_permissions: ["http://*/*","https://*/*"]` | webRequest'in hangi sitelerde çalışacağı + background'dan `fetch()` ile başka domain'lere (CDN) CORS'a takılmadan istek atabilmek. Bu olmadan segment indirme CORS hatası verir. |
| `downloads` | Birleşmiş dosyayı `chrome.downloads.download()` ile diske yazmak (`src/background/src/services/disk-backed-fs.ts:1162`). |
| `offscreen` | MV3 service worker'da DOM yok → `URL.createObjectURL` ve uzun süreli Worker yok. Offscreen document açmak için gerekli (bkz. bölüm 5). |
| `storage` | Ayarları (`concurrency`, `fetchAttempts` vs.) `chrome.storage.local`'a yazmak (`src/background/src/persistState.ts:5-16`). |
| `unlimitedStorage` | Video parçaları yüzlerce MB/GB olabilir; IndexedDB/OPFS kotasını kaldırır. |
| `tabs` | Yakalanan isteğin hangi sekmeye ait olduğunu, sekme başlığı ve URL'sini almak (`tabs.get(details.tabId)` — `addPlaylistListener.ts:47`). Dosya adı sayfa başlığından üretiliyor. |
| `background.type: "module"` | SW'yi ES module olarak yükler (Vite `es` formatında build ediyor — `src/background/vite.config.ts:17-26`). |
| `content_security_policy ... 'wasm-unsafe-eval'` | **ffmpeg.wasm** çalıştırabilmek için şart. MV3'te varsayılan CSP WebAssembly derlemeyi yasaklar. |
| `web_accessible_resources: assets/**` | ffmpeg-core.js / .wasm dosyalarının extension URL'si üzerinden yüklenebilmesi. |
| `minimum_chrome_version: "111"` | `chrome.offscreen` API'si Chrome 109+, `runtime.getContexts` 116+; güvenli taban. |

**Dikkat:** Content script **yok**. Bu eklenti sayfanın DOM'una hiç dokunmuyor; sadece ağı izliyor.

---

## 2. Video URL'lerini nasıl tespit ediyor?

**Yöntem: sadece `webRequest`** — fetch/XHR hook yok, DOM tarama yok.

`src/background/src/listeners/addPlaylistListener.ts:13-85`

```ts
webRequest.onCompleted.addListener(async (details) => {
  if (details.tabId < 0) return;                       // :15  sekmeye ait olmayan istekleri at
  if (details.initiator && isBlocked(details.initiator)) return; // :20 blocklist (tiktok.com, douyin.com)
  const contentType = details.responseHeaders?.find(h => h.name.toLowerCase()==="content-type")...; // :24-28
  if (!isHlsResponse(details.url, contentType)) return; // :30
  if (statusCode < 200 || >= 300) return;              // :34-39
  ...
  store.dispatch(playlistsSlice.actions.addPlaylist({ id: details.url, uri: details.url, initiator: tab.url, pageTitle: tab.title }));
}, { types: ["xmlhttprequest", "media"], urls: ["http://*/*","https://*/*"] }, ["responseHeaders"]);
```

Önemli detaylar:
- **`onCompleted`** kullanıyor (istek bittikten sonra). Böylece `statusCode` ve `Content-Type` belli oluyor; 404'ler eleniyor.
- **`types: ["xmlhttprequest","media"]`**: hls.js/video.js gibi oynatıcılar m3u8'i XHR/fetch ile çeker (`fetch()` da webRequest'te `xmlhttprequest` tipinde görünür). Safari tarzı native `<video src=x.m3u8>` ise `media` tipinde gelir.
- **`["responseHeaders"]`**: Content-Type'ı okuyabilmek için bu ekstra bilgi isteniyor.

HLS olup olmadığına karar veren fonksiyon — `src/core/src/use-cases/is-hls-response.ts:1-18`:

```ts
const HLS_TYPES = new Set(["application/vnd.apple.mpegurl","application/x-mpegurl","audio/mpegurl","audio/x-mpegurl"]);
return HLS_TYPES.has(mime) || /\.m3u8?$/i.test(url.pathname);
```

Yani **ya MIME tipi ya da uzantı**. Bu, sizin `isVideoUrl()` için iyi bir başlangıç şablonu: uzantıyı sadece `pathname` üzerinde test etmek (query string'i hariç tutmak) önemli; `?token=...` olan URL'lerde regex'i bozmuyor. Uzantısız ama doğru MIME dönen CDN'ler de yakalanıyor.

Yakalandıktan sonra ikon değişiyor (`addPlaylistListener.ts:60-78`) — biz bunun yerine rozet sayısı (`action.setBadgeText`) kullanmayı planlıyoruz, aynı yer.

**Sekme takibi:** `src/background/src/listeners/setTabListener.ts:5-15` aktif sekmeyi store'a yazıyor; popup sadece o sekmeye ait playlistleri gösteriyor.

**Ayrıca:** "Direct" sekmesi kullanıcının m3u8 URL'sini elle yapıştırmasına izin veriyor (`src/popup/src/modules/Direct/`). Tespit kaçırılan siteler için iyi bir yedek.

---

## 3. HLS m3u8 parse + segment indirme + birleştirme

### 3.1 Parse — kütüphane: `m3u8-parser` (video.js ekibinin)

`src/background/src/services/m3u8-parser.ts`

- **Master playlist** (kalite listesi): `parseMasterPlaylist` — `:103` ve sonrası. `parser.manifest.playlists` → her kalite (BANDWIDTH, RESOLUTION, FPS); `mediaGroups.AUDIO / SUBTITLES` → ayrı ses ve altyazı izleri.
- **Media playlist** (segment listesi): `parseLevelPlaylist` — `:25-102`.
  - Her segmentin göreli URI'si `url-toolkit`'in `buildAbsoluteURL(baseurl, segment.uri)` ile mutlak URL'e çevriliyor (`:90`). **Bu adımı unutmak en sık yapılan hata** — m3u8 içindeki `seg-1.ts` gibi yollar m3u8'in kendi URL'sine göre çözülmeli.
  - `#EXT-X-MAP` (fMP4 init segmenti) varsa ayrı fragment olarak başa ekleniyor (`:42-75`).
  - `#EXT-X-BYTERANGE` destekleniyor → indirmede `Range` header'ı (`src/background/src/services/fetch-loader.ts:208-236`).
  - `#EXT-X-KEY METHOD=AES-128` varsa, IV playlist'te yoksa RFC 8216'ya göre medya sıra numarasından üretiliyor (`:80-87`).

### 3.2 Segment indirme

Akışın tamamı RxJS "epic" içinde: `src/core/src/controllers/download-job-epic.ts:98-117`

```ts
from(fragments).pipe(
  mergeMap(async (fragment) => {
    const data = await downloadSingleFactory(jobLoader)(fragment, fetchAttempts);   // fetch
    const decrypted = await decryptSingleFragmentFactory(jobLoader, decryptor)(fragment.key, data, ...); // AES
    await writeToBucketFactory(fs)(jobId, fragment.index, decrypted, signal);       // diske
    return jobsSlice.actions.incDownloadStatus({ jobId });                          // ilerleme +1
  }, store$.value.config.concurrency),   // <-- aynı anda kaç segment (varsayılan 2)
)
```

- **Paralellik:** `mergeMap(fn, concurrency)` → aynı anda N segment. Varsayılan `concurrency: 2` (`src/core/src/store/slices/config-slice.ts:79`). Biz düz JS'te bunu basit bir "worker pool" ile yaparız (bkz. bölüm 6).
- **Sıra korunması:** Paralel indirince parçalar karışık sırada biter; bu yüzden her parça **index'i ile** saklanıyor, birleştirmede index sırasıyla okunuyor.
- **Retry:** `fetchAttempts` kadar tekrar, `Retry-After` header'ına saygı, 30 sn veri gelmezse istek iptali (`fetch-loader.ts:58`, `:80-90`).
- **İptal:** `AbortController` (`download-job-epic.ts:34`) — kullanıcı iptal edince tüm fetch'ler kesiliyor.
- **Şifre çözme:** `src/background/src/services/crypto-decryptor.ts:1-24` — `crypto.subtle.importKey("raw", key, "aes-cbc")` + `crypto.subtle.decrypt`. Bu, HLS standardındaki **AES-128 clear-key** şifrelemesi (anahtar m3u8'de açıkça verilen URL'den, oynatıcının da aynı şekilde aldığı yerden çekiliyor). **Widevine/FairPlay gibi DRM ile alakası yok**; DRM'li içerikte bu yöntem çalışmaz ve bizim kapsamımızda da yok.

### 3.3 Geçici depolama — OPFS / IndexedDB

Segmentler RAM'de tutulmuyor (1 saatlik 1080p film = birkaç GB). Diske yazılıyor:
- **OPFS** (Origin Private File System): `src/background/src/services/opfs-storage.ts:89-99` — `navigator.storage.getDirectory()` → `getFileHandle(name,{create:true})` → `createWritable()`.
- Eski/yedek yol: **IndexedDB** (`idb` kütüphanesi) — `disk-backed-fs.ts:499-520`.

### 3.4 Birleştirme — kütüphane: **ffmpeg.wasm** (`@ffmpeg/ffmpeg` 0.12.x)

mux.js **kullanılmıyor**. Her şey ffmpeg.wasm ile.

- Yükleme: `src/background/src/services/disk-backed-fs.ts:422-442` (`FFmpegSingleton`, core/wasm dosyaları `assets/ffmpeg/` altında eklentiyle birlikte paketleniyor — CDN'den indirilmiyor, MV3 uzaktan kod yasağı yüzünden **zorunlu**).
- Parçaları ffmpeg sanal dosya sistemine yazıp bir concat listesi oluşturuyor: `disk-backed-fs.ts:678-720` → `concatf:video.concat.txt`.
- Container tespiti: ilk parça fMP4 mü MPEG-TS mi (`detectFmp4`, `:694`).
- ffmpeg argümanları: `src/background/src/services/ffmpeg-muxer.ts:80-125`, çalıştırma `:156`.
  - Video + ayrı ses: `-map 0:v:0? -map 1:a:0? -c:v copy -c:a copy`
  - Sadece video: `-map 0:v? -map 0:a? -c copy`
  - **`-c copy` = yeniden kodlama yok**, sadece paketleme (remux). Hızlı, kalite kaybı yok.
- Yeni yol: `src/background/src/workers/disk-mux-worker.ts:41-60` — ffmpeg core'u bir Web Worker içinde doğrudan yükleyip girdileri OPFS'ten mount ediyor, çıktıyı yine OPFS'e yazıyor (RAM'e hiç tam dosya almadan). Worker'ı başlatan: `src/background/src/services/disk-mux-client.ts:95`.

> **Basit alternatif (bizim v0.2 için):** Segmentler **MPEG-TS** (`.ts`) ise, TS formatı "art arda eklenebilir" bir formattır. Parçaları sırayla `new Blob([seg0, seg1, ...], {type:"video/mp2t"})` diye birleştirip `.ts` olarak indirmek **ffmpeg olmadan** çalışır (VLC/mpv oynatır). `.mp4` istenirse o zaman mux.js (TS→fMP4 transmux, ~100KB) veya ffmpeg.wasm (~30MB) gerekir. fMP4 segmentlerde ise `init.mp4 + seg1.m4s + seg2.m4s...` düz birleştirme de çoğu oynatıcıda çalışır.

---

## 4. `blob:` URL'li siteleri nasıl çözüyor?

**Kısaca: Hiç uğraşmıyor, çünkü gerek yok.** Bu çok önemli bir kavram:

- Bir sitede `<video src="blob:https://site.com/abc-123">` görüyorsanız, bu genelde **MediaSource Extensions (MSE)** demektir. hls.js / dash.js / Shaka gibi oynatıcılar m3u8'i ve segmentleri **normal HTTP istekleriyle** indirir, sonra JS'te `sourceBuffer.appendBuffer()` ile `<video>`'ya besler. `blob:` URL sadece bu MediaSource nesnesinin *takma adıdır*; arkasında indirilebilir bir dosya yoktur.
- Dolayısıyla `blob:` URL'yi indirmeye çalışmak yerine **ağ katmanında asıl m3u8 isteğini yakalamak** gerekir. hls-downloader'ın `webRequest` yaklaşımı (bölüm 2) bunu otomatik olarak yapıyor: oynatıcı m3u8'i istediği an yakalanıyor.
- Content script ile DOM taraması yapan bir eklenti `blob:` görür ve takılır — bu yüzden PLAN.md'deki "content script `<video>` tarar" kısmı sadece **direkt mp4** siteleri için işe yarar; `blob:` gördüğünde "bu sayfada MSE var, ağ listesine bak" diye işaretlemek yeterli.

Bu eklentinin **yapmadığı**, ama başka eklentilerin kullandığı ek yöntemler:
1. **MAIN world fetch/XHR hook:** Content script'i `world: "MAIN"` ile sayfaya enjekte edip `window.fetch` ve `XMLHttpRequest.prototype.open`'ı sarmalamak. webRequest'in göremediği durumlarda (ör. m3u8 içeriği JS ile üretilip `blob:`/`data:` olarak oynatıcıya verildiğinde) işe yarar.
2. **MSE hook:** `MediaSource.prototype.addSourceBuffer` / `SourceBuffer.prototype.appendBuffer`'ı sarmalayıp oynatıcının beslediği byte'ları kaydetmek ("ne oynatıldıysa onu kaydet"). Video baştan sona oynatılmadan tamamlanmaz; zayıf ama son çare. (EME/DRM'li içerikte bu byte'lar zaten şifrelidir — kapsam dışı.)

---

## 5. MV3 kısıtları ve nasıl aşıyorlar

| Kısıt | Etkisi | hls-downloader'ın çözümü |
|---|---|---|
| **Service worker'da DOM yok** → `URL.createObjectURL`, `document`, `<a download>` yok | Birleştirilmiş dosya için blob URL üretilemez; `chrome.downloads.download` ise bir URL ister. | **Offscreen document** açıyor, blob URL'yi orada üretiyor (`disk-backed-fs.ts:1240-1292`, reason: `BLOBS`). |
| **SW ~30 sn boşta kalınca ölür**, tek istek en fazla 5 dk | Uzun ffmpeg işi / indirme yarıda kalabilir; global değişkenler sıfırlanır. | Ağır iş (ffmpeg) offscreen document + Worker'da. İndirme sırasında her Redux değişikliğinde `chrome.storage.local.set` çağrılıyor (`src/background/src/index.ts:34-36`) — extension API çağrıları boşta kalma sayacını sıfırladığı için bu, yan etki olarak SW'yi canlı tutuyor (benim çıkarımım, kodda açık bir keep-alive yok). |
| **Uzak kod yasak** | ffmpeg.wasm'ı CDN'den yükleyemezsiniz. | `assets/ffmpeg/ffmpeg-core.js` + `.wasm` paket içinde; CSP'de `'wasm-unsafe-eval'`. |
| **Blocking webRequest yok** | İstekleri değiştiremezsiniz. | Gerek yok; sadece gözlem (`onCompleted`). |
| **State bellekte kaybolur** | SW yeniden başlayınca yakalanan liste gider. | Sadece `config` kalıcı (`persistState.ts:5-16`). Playlist listesi bilinçli olarak kalıcı değil (FUNCTIONALITIES.md:38). Segmentler OPFS'te kalıcı, açılışta temizlik epic'i var. |

**Offscreen document deseni** (kopyalamaya değer):
1. Var mı kontrol: `chrome.runtime.getContexts({contextTypes:["OFFSCREEN_DOCUMENT"]})` — `disk-backed-fs.ts:1246-1265`.
2. Yoksa oluştur; aynı anda iki kez oluşturmayı engellemek için `offscreenCreation` promise'i paylaşılıyor — `:1266-1292`. (Chrome aynı anda **tek** offscreen document'e izin verir.)
3. Mesajlaşma: background `{target:"offscreen", type:"prepare-download", ...}` gönderir; offscreen tarafı `src/background/src/offscreen.ts:26-88` dinler, `return true` ile async cevap döner. İlerleme `offscreen-progress` mesajlarıyla geri akar (`offscreen.ts:99-111`).
4. Offscreen'de `URL.createObjectURL(blob)` → background `chrome.downloads.download({url, filename, saveAs, conflictAction:"uniquify"})` (`disk-backed-fs.ts:1162-1167`). İndirme bitince blob URL `URL.revokeObjectURL` ile serbest bırakılıyor (`disk-backed-fs.ts:474-475`, download listener + lease takibiyle).

**Gözlemlediğim bir zayıflık (bizim yapmamamız gereken):** `src/background/src/index.ts:15-39`'da webRequest listener'ı bir `async` IIFE içinde, `await getState()` **sonrasında** kaydediliyor. MV3 kuralı: event listener'lar SW'nin en üst seviyesinde, **senkron** kaydedilmeli; aksi halde SW uyutulduktan sonra gelen ilk olay kaçabilir. Biz `chrome.webRequest.onCompleted.addListener(...)` çağrısını dosyanın en üstünde, hiçbir `await` olmadan yapmalıyız.

---

## 6. Bizim eklentiye önerilen yaklaşım

hls-downloader çok kapsamlı (Redux, RxJS, React, Vite, monorepo). Bizim hedefimiz öğrenmek + sade kod; aynı **mimariyi** alıp **araçları** sadeleştirelim.

### v0.1 (şu an) — mp4 yakala
- `background.js`'in **en üstünde, senkron**: `chrome.webRequest.onCompleted.addListener(fn, {urls:["<all_urls>"], types:["media","xmlhttprequest","other"]}, ["responseHeaders"])`.
- `isVideoUrl(url, contentType)`: `is-hls-response.ts` desenini kopyala — MIME (`video/*`, `application/vnd.apple.mpegurl`, `application/x-mpegurl`, `application/dash+xml`) **veya** `new URL(url).pathname` üzerinde uzantı regex'i (`/\.(mp4|webm|m3u8|mpd)$/i`). Query string'i regex'e dahil etmeyin.
- `.ts`/`.m4s` segmentlerini **listeye eklemeyin** (yüzlerce satır olur) — sadece m3u8/mpd/mp4.
- Sekme bazlı liste: `Map<tabId, Map<url, info>>` + **`chrome.storage.session`**'a da yazın (SW ölünce kaybolmasın; hls-downloader bunu yapmıyor, biz daha iyi yapabiliriz). `chrome.tabs.onRemoved`'da temizleyin.
- Rozet: `chrome.action.setBadgeText({tabId, text: String(n)})`.
- Direkt mp4 indirme: `chrome.downloads.download({url})` — offscreen gerekmez.
- Content script: `<video>/<source>` tarayıp `http(s)` olan src'leri gönder; `blob:` görürse sadece "MSE oynatıcı var" bilgisi gönder.

### v0.2 — HLS
1. Popup'tan seçilen m3u8'i **offscreen document**'e gönder (indirme + birleştirmeyi orada yapın; SW 30 sn sorunu tamamen ortadan kalkar, DOM/Blob/Worker hepsi var). Manifest'e `"offscreen"` izni, reason: `"BLOBS"` (veya `"WORKERS"`).
2. Parse: başlangıçta elle yazılmış basit parser yeterli (satır satır oku; `#EXT-X-STREAM-INF` sonrası satır = kalite URL'i; `#` ile başlamayan satır = segment). Her URI için `new URL(satir, m3u8Url).href`. İleride `m3u8-parser` npm paketine geçilebilir (build adımı gerekir).
3. İndirme: 4–6 eşzamanlı `fetch` ile basit havuz; her sonucu `parts[index]`'e koy; retry 3; `AbortController` ile iptal.
4. AES-128 (`#EXT-X-KEY:METHOD=AES-128`) varsa `crypto.subtle` ile çöz — `crypto-decryptor.ts` ~20 satır, birebir uyarlanabilir. `METHOD=SAMPLE-AES` veya `KEYFORMAT="com.widevine..."` görürseniz **"DRM korumalı, desteklenmiyor"** deyip durun.
5. Birleştirme: **önce ffmpeg'siz** — `.ts` segmentler için `new Blob(parts, {type:"video/mp2t"})` → `.ts` dosyası. v0.3'te `.mp4` için mux.js (hafif) eklenebilir; ayrı ses izi birleştirme gerekirse ffmpeg.wasm (ağır, `'wasm-unsafe-eval'` CSP + paket içinde wasm).
6. `URL.createObjectURL(blob)` offscreen'de → URL'yi background'a mesajla → `chrome.downloads.download({url, filename})` → `chrome.downloads.onChanged` ile bitince `URL.revokeObjectURL`.
7. Bellek: birkaç yüz MB'a kadar RAM'de Blob sorun değil. Daha büyükleri için hls-downloader gibi OPFS'e yazmak (v0.3+).

### Dikkat edilecekler
- Bazı CDN'ler `Referer`/`Origin` kontrolü yapar; background/offscreen'den gelen istekte Referer sayfanınki olmaz → 403. Çözüm gerekirse `declarativeNetRequest` ile header kuralı (v0.3+, ayrı izin).
- `webRequest` `<all_urls>` izni Web Store incelemesinde gerekçe ister — kişisel kullanım/"Load unpacked" için sorun değil.
- hls-downloader bazı siteleri (`blocklist.json`: tiktok.com, douyin.com) bilinçli olarak engelliyor; kontrol `src/background/src/blocklist.ts:6-23`, alt alan adları da dahil (`hostname.endsWith("."+domain)`). Biz de PLAN.md'deki YouTube hariç tutmasını aynı desenle (`initiator` hostname kontrolü) uygulayabiliriz.

---

## Ek: Kurulu bir Chrome eklentisinin kaynağını kendin nasıl incelersin

1. **Eklenti ID'sini bul:** `chrome://extensions` → sağ üstte **Geliştirici modu**'nu aç → her kartta `ID: abcdef...` (32 harf) görünür.
2. **Dosyalar diskte (macOS):**
   ```
   ~/Library/Application Support/Google/Chrome/Default/Extensions/<ID>/<sürüm>/
   ```
   (Farklı profil kullanıyorsan `Default` yerine `Profile 1` vb.; Windows: `%LOCALAPPDATA%\Google\Chrome\User Data\Default\Extensions\`, Linux: `~/.config/google-chrome/Default/Extensions/`.)
   Okumak için bir yere kopyala, orijinali değiştirme (Chrome bütünlük kontrolü yapar, eklentiyi bozuk sayar):
   ```bash
   cp -R ~/Library/Application\ Support/Google/Chrome/Default/Extensions/<ID>/<sürüm> ~/video-indirici/research/incele-<isim>
   ```
   Alternatif: Web Store'daki eklentinin `.crx` dosyasını "CRX Viewer" türü araçlarla indirip zip olarak açmak.
3. **İlk bakılacak yer `manifest.json`:** `background.service_worker`, `content_scripts`, `permissions`, `host_permissions` → hangi dosyanın ne zaman çalıştığını söyler.
4. **Minified kodu aç:**
   ```bash
   npx prettier --write "incele-<isim>/**/*.js"
   ```
   Değişken adları (`a`, `b`, `e`) geri gelmez ama girinti/satır gelir. Sonra anahtar kelime ara:
   ```bash
   grep -rn "webRequest\|m3u8\|createDocument\|downloads.download\|MediaSource\|appendBuffer" incele-<isim>/
   ```
   Bir `.js.map` (source map) dosyası varsa orijinal kaynak içinde gömülü olabilir — `sourcesContent` alanına bak.
5. **DevTools ile canlı inceleme:**
   - `chrome://extensions` → eklenti kartında **"Service worker"** (veya "Inspect views: service worker") linkine tıkla → SW'nin kendi DevTools'u açılır: Console, Sources (breakpoint koyabilirsin), **Network** (SW'nin kendi attığı fetch'ler burada görünür), Application → Storage.
   - Popup'ı incelemek: popup'ı aç → içine sağ tık → **İncele**.
   - Offscreen document: `chrome://extensions` kartındaki "Inspect views" listesinde `offscreen.html` olarak görünür (açıkken).
   - Content script: sayfanın DevTools'u → Sources → sol panelde **Content scripts** sekmesi; Console'daki bağlam seçici (üstteki "top" menüsü) ile eklentinin dünyasına geçebilirsin.
   - `chrome://serviceworker-internals` → SW'nin ne zaman başladığını/durduğunu görmek için (MV3 ömür sorunlarını debug etmek için faydalı).
6. **Kendi eklentimizi karşılaştırmak için:** Aynı video sayfasında hem incelediğin eklentinin SW DevTools'unu hem sayfanın Network sekmesini (`m3u8` filtresiyle) açık tut; eklentinin hangi isteği yakaladığını birebir görürsün.
