# Gizlilik Politikası — Video İndirici

Son güncelleme: 21 Aralık 2026

**Özet:** Video İndirici hiçbir kişisel veya kullanıcı verisi toplamaz, hiçbir
sunucuya göndermez ve üçüncü taraflarla paylaşmaz. Tüm işlem cihazınızda,
tarayıcınızın içinde yapılır.

## Toplanan veriler

Yok. Eklentinin bir hesabı, sunucusu, analitik/izleme aracı veya reklamı yoktur.

## Cihazda tutulan bilgiler

Eklenti çalışmak için şu bilgileri yalnızca tarayıcınızın yerel deposunda tutar:

| Depo | İçerik | Ne zaman silinir |
|---|---|---|
| `chrome.storage.session` | Her sekmede bulunan video adresleri, başlıkları ve önizleme bilgileri (süre, çözünürlük, küçük resim); devam eden indirmenin durumu | Sekme kapanınca, sayfa yeniden yüklenince veya tarayıcı kapanınca |
| `chrome.storage.local` | Tek bir ayar: "Reklamları gizle" açık mı | Eklenti kaldırılınca |

HLS indirmeleri sırasında parçalar yalnızca geçici olarak bellekte tutulur ve
dosya kaydedilince bırakılır.
Bu bilgiler hiçbir zaman cihazınızdan dışarı gönderilmez.

## Ağ istekleri

Eklentinin yaptığı ağ istekleri yalnızca açık sayfada bulunan videoların kendi
sunucularına gider: önizleme için akış listesi ya da dosyanın küçük bir bölümü, indirme için
liste, parçalar ve (varsa) standart AES-128 anahtarı. Bazı sunucular bunu
gerektirdiği için bu isteklere sayfanın adresi Referer/Origin olarak eklenir.
Başka hiçbir sunucuyla, eklenti geliştiricisinin bir sunucusu da dahil,
iletişim kurulmaz.

## Üçüncü taraflar

Yok. Eklentide yer alan tek üçüncü taraf kitaplık (mux.js, Apache-2.0)
pakete gömülüdür ve yalnızca cihazda video verisini işler.

## İletişim

Sorular ve bildirimler için GitHub üzerinden konu (issue) açabilirsiniz:
https://github.com/EgemenBasturk/video-indirici/issues

---

# Privacy Policy — Video Downloader (Video İndirici)

Last updated: December 21, 2026

**Summary:** Video Downloader does not collect any personal or user data, does
not send data to any server and does not share data with third parties. All
processing happens on your device, inside your browser.

## Data collected

None. The extension has no account, server, analytics/tracking or ads.

## Information kept on your device

To work, the extension keeps the following only in your browser's local storage:

| Storage | Contents | Removed when |
|---|---|---|
| `chrome.storage.session` | Video addresses, titles and preview details (duration, resolution, thumbnail) found in each tab; the state of the current download | The tab is closed, the page reloads or the browser closes |
| `chrome.storage.local` | One setting: whether "Hide ads" is on | The extension is removed |

During HLS downloads, segments are kept only temporarily in memory and are
released once the file is saved. This information never leaves your device.

## Network requests

The extension's network requests go only to the servers hosting the videos
found on the open page: the playlist or a small part of the file for previews; the
playlist, segments and (if present) a standard AES-128 key for downloads.
Because some servers require it, the page address is added to these requests
as Referer/Origin. No other server is contacted, including any server of the
extension's developer.

## Third parties

None. The only third-party library (mux.js, Apache-2.0) is bundled in the
package and only processes video data on your device.

## Contact

For questions or reports, please open an issue on GitHub:
https://github.com/EgemenBasturk/video-indirici/issues
