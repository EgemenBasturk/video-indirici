#!/usr/bin/env bash
# fMP4 HLS test fixture'larını üretir (ffmpeg gerekir). Çıktı: tests/fixtures/
# İkili dosyalar commit edilmez (.gitignore: tests/fixtures/).
#
#   bash tests/make-fixtures.sh          # yoksa üret
#   bash tests/make-fixtures.sh --force  # sil, yeniden üret
#
# Üretilenler:
#   fmp4-split/  master.m3u8 → video 360p + 720p (sessiz) + ayrı AUDIO grubu
#                (EXT-X-MEDIA URI'li), her liste kendi EXT-X-MAP init.mp4'ü ile.
#                X/Twitter'ın ayrı ses yapısına benzer.
#                Ayrıca SUBTITLES grubu: subs/tr ve subs/en, 2 sn'lik parçalı WebVTT,
#                X-TIMESTAMP-MAP=LOCAL:00:00:10.000,MPEGTS:0 (cue'lar 10 sn ileri
#                yazılır; birleştirince video zamanına denk gelir), sınırda tekrar eden cue.
#   fmp4-muxed/  index.m3u8 → ses+görüntü aynı .m4s parçalarında, tek media playlist.
#   subs/        tek dosya altyazılar: tr-1254.srt (windows-1254, CRLF), en.vtt (UTF-8).
#   src.mp4      kaynak (10 sn, H.264 B-frame'li + AAC), referans için.
# Mevcut .ts testleri (tests/*.test.cjs) bu klasörü kullanmaz.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)/fixtures"
DUR=10
SEG=2

command -v ffmpeg >/dev/null || { echo "ffmpeg bulunamadı (brew install ffmpeg)" >&2; exit 1; }

if [[ "${1:-}" == "--force" ]]; then rm -rf "$ROOT"; fi
if [[ -f "$ROOT/fmp4-split/master.m3u8" && -f "$ROOT/fmp4-muxed/index.m3u8" && -f "$ROOT/subs/tr-1254.srt" ]]; then
  echo "zaten var: $ROOT (yeniden üretmek için --force)"; exit 0
fi
mkdir -p "$ROOT"

FF=(ffmpeg -hide_banner -loglevel error -y)
# B-frame'li H.264: bf=2, sabit GOP (SEG sn'de bir anahtar kare) → parçalar keyframe'de bölünür
X264=(-c:v libx264 -preset veryfast -profile:v high -pix_fmt yuv420p
      -bf 2 -g 50 -keyint_min 50 -sc_threshold 0 -r 25)

# 1) Kaynak: test deseni + 440 Hz sinüs, 1280x720@25
"${FF[@]}" -f lavfi -i "testsrc2=size=1280x720:rate=25:duration=$DUR" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=$DUR" \
  "${X264[@]}" -c:a aac -b:a 128k -ac 2 -shortest "$ROOT/src.mp4"

HLS=(-f hls -hls_time "$SEG" -hls_playlist_type vod -hls_segment_type fmp4
     -hls_flags independent_segments)

# 2) fmp4-split: her rendition ayrı klasörde, kendi init.mp4'ü
S="$ROOT/fmp4-split"; mkdir -p "$S/v360" "$S/v720" "$S/audio"
for spec in "v360:640x360:800k" "v720:1280x720:2500k"; do
  IFS=: read -r name size br <<<"$spec"
  "${FF[@]}" -i "$ROOT/src.mp4" -map 0:v:0 -an "${X264[@]}" -s "$size" -b:v "$br" \
    "${HLS[@]}" -hls_fmp4_init_filename init.mp4 \
    -hls_segment_filename "$S/$name/seg%d.m4s" "$S/$name/index.m3u8"
done
"${FF[@]}" -i "$ROOT/src.mp4" -map 0:a:0 -vn -c:a aac -b:a 128k -ac 2 \
  "${HLS[@]}" -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$S/audio/seg%d.m4s" "$S/audio/index.m3u8"

# Master elle yazılır (ffmpeg'in var_stream_map çıktısından daha öngörülebilir).
# CODECS profil/seviyesi init.mp4+seg0 üzerinden ffprobe ile okunur (ör. avc1.64001f = High@3.1).
codec_of() { # $1 = rendition klasörü
  cat "$1/init.mp4" "$1/seg0.m4s" | ffprobe -v error -select_streams v:0 \
    -show_entries stream=profile,level -of default=nw=1:nk=1 -i - | paste -sd: - | awk -F: '{printf "avc1.%s00%02x", ($1=="High"?"64":"4d"), $2}'
}
bw_of() { # toplam bit/sn (playlist'teki tüm parçalar + init), %10 pay
  local dir="$1" bytes
  bytes=$(cat "$dir"/*.m4s "$dir"/init.mp4 | wc -c)
  echo $(( bytes * 8 / DUR * 11 / 10 ))
}
C360=$(codec_of "$S/v360" 2>/dev/null || true); [[ -n "$C360" ]] || C360=avc1.64001e
C720=$(codec_of "$S/v720" 2>/dev/null || true); [[ -n "$C720" ]] || C720=avc1.64001f
ABW=$(bw_of "$S/audio")
cat >"$S/master.m3u8" <<EOF
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-128000",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="audio/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Türkçe",LANGUAGE="tr",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,URI="subs/tr/index.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,URI="subs/en/index.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=$(( $(bw_of "$S/v360") + ABW )),RESOLUTION=640x360,CODECS="$C360,mp4a.40.2",AUDIO="audio-128000",SUBTITLES="subs"
v360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=$(( $(bw_of "$S/v720") + ABW )),RESOLUTION=1280x720,CODECS="$C720,mp4a.40.2",AUDIO="audio-128000",SUBTITLES="subs"
v720/index.m3u8
EOF

# Altyazılar (elle yazılır; ffmpeg'in webvtt HLS çıktısı sürüme göre değişiyor).
# Cue'lar video zamanında (sn); her parça [2k, 2k+2) aralığına değen cue'ları içerir,
# bu yüzden 1,6–2,6 sn'deki cue 0. ve 1. parçada tekrar eder (gerçek segmenter'lar gibi).
node - "$S" "$DUR" "$SEG" <<'JS'
const fs = require("fs"), path = require("path");
const [dir, dur, seg] = [process.argv[2], +process.argv[3], +process.argv[4]];
const cues = [
  [0.5, 1.8, "", "Merhaba, bu bir test videosu.", "Hello, this is a test video."],
  [1.6, 2.6, "", "Sınırda duran altyazı", "A cue across the boundary"],
  [3.0, 4.5, "", "Çok satırlı\n<i>ikinci satır</i>", "Multi-line\n<i>second line</i>"],
  [5.0, 6.4, "", "<v Anlatıcı>ğüşıöç İĞÜŞÖÇ &amp; <b>kalın</b>", "<v Narrator>Ampersand &amp; <b>bold</b>"],
  [7.0, 9.5, " line:90% align:start", "Son cue", "Last cue"]
];
const LOCAL = 10; // X-TIMESTAMP-MAP=LOCAL:00:00:10.000,MPEGTS:0 → yerel 10 sn = video 0 sn (fMP4 tfdt 0)
const t = s => { const ms = Math.round((s + LOCAL) * 1000); const p = (n, w = 2) => String(n).padStart(w, "0");
  return p(Math.floor(ms / 3600000)) + ":" + p(Math.floor(ms / 60000) % 60) + ":" + p(Math.floor(ms / 1000) % 60) + "." + p(ms % 1000, 3); };
["tr", "en"].forEach((lang, li) => {
  const out = path.join(dir, "subs", lang);
  fs.mkdirSync(out, { recursive: true });
  const n = Math.ceil(dur / seg);
  let list = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:" + seg + "\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n";
  for (let k = 0; k < n; k++) {
    const a = k * seg, b = Math.min(dur, a + seg);
    const body = cues.filter(c => c[0] < b && c[1] > a)
      .map((c, i) => `${lang}-${k}-${i}\n${t(c[0])} --> ${t(c[1])}${c[2]}\n${c[3 + li]}\n`).join("\n");
    fs.writeFileSync(path.join(out, `seg${k}.vtt`), "WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:10.000,MPEGTS:0\n\n" + body);
    list += `#EXTINF:${(b - a).toFixed(3)},\nseg${k}.vtt\n`;
  }
  fs.writeFileSync(path.join(out, "index.m3u8"), list + "#EXT-X-ENDLIST\n");
});
JS

# Tek dosya altyazılar: windows-1254 Türkçe SRT (CRLF) + UTF-8 VTT
mkdir -p "$ROOT/subs"
printf '1\r\n00:00:00,500 --> 00:00:01,800\r\nMerhaba, bu bir test videosu.\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,500\r\nğüşıöç İĞÜŞÖÇ\r\nÇok satırlı ikinci satır\r\n\r\n' \
  | iconv -f UTF-8 -t WINDOWS-1254 > "$ROOT/subs/tr-1254.srt"
cat > "$ROOT/subs/en.vtt" <<'VTT'
WEBVTT

NOTE fixture: tek dosya İngilizce altyazı

intro
00:00.500 --> 00:01.800 align:start
Hello, this is a test video.

00:03.000 --> 00:04.500
<c.yellow>Multi-line</c>
<i>second line</i> &amp; more
VTT

# 3) fmp4-muxed: ses+görüntü aynı parçada, tek media playlist
M="$ROOT/fmp4-muxed"; mkdir -p "$M"
"${FF[@]}" -i "$ROOT/src.mp4" -map 0:v:0 -map 0:a:0 -c copy \
  "${HLS[@]}" -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$M/seg%d.m4s" "$M/index.m3u8"

echo "hazır: $ROOT"
find "$ROOT" -name '*.m3u8' | sort
