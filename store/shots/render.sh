#!/usr/bin/env bash
# Store görsellerini headless Chrome ile üretir: store/*.png
#   bash store/shots/render.sh
# Chrome yolu: CHROME ortam değişkeni > Playwright headless shell > Google Chrome.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$(dirname "$DIR")"
CHROME="${CHROME:-$(ls "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell 2>/dev/null | tail -1)}"
[[ -x "$CHROME" ]] || CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
shot() { # $1 sayfa#kip  $2 genişlik  $3 yükseklik  $4 çıktı
  "$CHROME" --headless --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --force-device-scale-factor=1 --window-size="$2,$3" --virtual-time-budget=2500 \
    --screenshot="$OUT/$4" "file://$DIR/$1" >/dev/null 2>&1
  echo "$OUT/$4"
}
# 1) Popup kareleri (ara çıktı, shots/ altında; .gitignore'da)
shot2() { "$CHROME" --headless --disable-gpu --hide-scrollbars --allow-file-access-from-files \
    --force-device-scale-factor=1 --window-size=420,600 --virtual-time-budget=2500 \
    --screenshot="$DIR/$2" "file://$DIR/$1" >/dev/null 2>&1; }
shot2 "popup-frame.html#grup" popup-grup.png
shot2 "popup-frame.html#indirme" popup-indirme.png
# 2) 1280x800 kompozisyonlar + tanıtım kutusu
shot "shot.html#grup"    1280 800 ekran-1-grup-kalite.png
shot "shot.html#indirme" 1280 800 ekran-2-indirme.png
shot "tanitim.html"       440 280 tanitim-440x280.png
