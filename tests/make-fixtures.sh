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
#   fmp4-muxed/  index.m3u8 → ses+görüntü aynı .m4s parçalarında, tek media playlist.
#   src.mp4      kaynak (10 sn, H.264 B-frame'li + AAC), referans için.
# Mevcut .ts testleri (tests/*.test.cjs) bu klasörü kullanmaz.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)/fixtures"
DUR=10
SEG=2

command -v ffmpeg >/dev/null || { echo "ffmpeg bulunamadı (brew install ffmpeg)" >&2; exit 1; }

if [[ "${1:-}" == "--force" ]]; then rm -rf "$ROOT"; fi
if [[ -f "$ROOT/fmp4-split/master.m3u8" && -f "$ROOT/fmp4-muxed/index.m3u8" ]]; then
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
#EXT-X-STREAM-INF:BANDWIDTH=$(( $(bw_of "$S/v360") + ABW )),RESOLUTION=640x360,CODECS="$C360,mp4a.40.2",AUDIO="audio-128000"
v360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=$(( $(bw_of "$S/v720") + ABW )),RESOLUTION=1280x720,CODECS="$C720,mp4a.40.2",AUDIO="audio-128000"
v720/index.m3u8
EOF

# 3) fmp4-muxed: ses+görüntü aynı parçada, tek media playlist
M="$ROOT/fmp4-muxed"; mkdir -p "$M"
"${FF[@]}" -i "$ROOT/src.mp4" -map 0:v:0 -map 0:a:0 -c copy \
  "${HLS[@]}" -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$M/seg%d.m4s" "$M/index.m3u8"

echo "hazır: $ROOT"
find "$ROOT" -name '*.m3u8' | sort
