#!/usr/bin/env bash
# Redraws the LED panel of docs/media/feature-live.png (the README hero) from bar/screenshots/1.png.
# The still is a promo-video frame: the panel starts at (168, 355) and each LED is a 22-pixel cell
# whose first two rows and columns are the gap color #060607. Everything outside the panel is kept.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v magick >/dev/null || { echo 'Needs ImageMagick 7 (brew install imagemagick).' >&2; exit 1; }
[[ "$(magick identify -format '%wx%h' bar/screenshots/1.png)" == 72x16 ]] || { echo 'bar/screenshots/1.png must be 72x16.' >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
magick bar/screenshots/1.png -alpha off -filter point -resize 1584x352! "$work/panel.png"
magick -size 22x22 xc:none -fill '#060607' -draw 'rectangle 0,0 1,21' -draw 'rectangle 0,0 21,1' "$work/led.png"
magick -size 1584x352 "tile:$work/led.png" "$work/gaps.png"
magick "$work/panel.png" "$work/gaps.png" -composite "$work/panel.png"
magick docs/media/feature-live.png "$work/panel.png" -geometry +168+355 -composite -strip "$work/hero.png"
mv "$work/hero.png" docs/media/feature-live.png
echo 'Redrew docs/media/feature-live.png from bar/screenshots/1.png.'
