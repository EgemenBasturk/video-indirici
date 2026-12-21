#!/usr/bin/env bash
# Tanıtım videolarını üretir: store/video/tanitim.mp4 (TR) ve tanitim-en.mp4 (EN).
# 1280x720, 25 fps, sessiz, H.264 yuv420p, +faststart. Süre ~29,5 sn.
#   bash store/video/render.sh            # ikisi
#   bash store/video/render.sh en         # sadece EN
# İsteğe bağlı: KARELER=1 → ara kareler store/video/kareler-<dil>/ (git'e eklenmez)
# Gerekenler: Node 22+, ffmpeg, headless Chrome (Playwright headless shell ya da
# Google Chrome; CHROME ortam değişkeniyle de verilebilir).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
for lang in ${1:-tr en}; do
  out="$DIR/tanitim.mp4"; [[ $lang == en ]] && out="$DIR/tanitim-en.mp4"
  extra=(); [[ -n "${KARELER:-}" ]] && extra=(--frames "$DIR/kareler-$lang")
  node "$DIR/kaydet.mjs" --lang "$lang" --out "$out" ${extra[@]+"${extra[@]}"}
done
