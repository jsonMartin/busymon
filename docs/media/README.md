# Media

The opening shot of the promo video uses BUSY's product photo of the BUSY Bar.

Every image in the README and docs lives here under a fixed name. To swap one, replace the file and keep the name. Then update the caption and alt text for that image if what it shows has changed.

| File | Used in | What it is now | Swap for |
| --- | --- | --- | --- |
| `tour.gif` | README tour link | The final promo video as a GIF: 29.5 seconds, 960 x 540, 12 frames a second. Simulated readings. | A newer cut of the video. See below. |
| `feature-live.png` | README hero and "Why BusyMon" | Promo still 2 with the panel redrawn from `bar/screenshots/1.png`: CPU, GPU and RAM tiles with full labels. Simulated readings. | Redraw after `bar/screenshots/1.png` changes. See below. |
| `feature-colors.png` | README, "Why BusyMon" | Promo still 3: color follows utilization, with the 1.0.0 default levels in its legend | A newer still |
| `feature-thresholds.png` | README, "Why BusyMon" | Promo still 4: custom threshold colors | A newer still |
| `feature-layouts.png` | README, "Why BusyMon", and the configuration guide | Promo still 5: the five layouts | A newer still |
| `screens/1.png` to `screens/10.png` | README and the configuration guide | The catalog screenshots in `bar/screenshots`, enlarged ten times. Screen 1 uses simulated readings. Screens 2–8 show live readings rendered by BusyMon on an Apple Silicon Mac. Screens 9 and 10 show NO MAC. | Regenerate after the catalog screenshots change |

## Regenerating the enlarged screenshots

```sh
for i in 1 2 3 4 5 6 7 8 9 10; do
  magick bar/screenshots/$i.png -filter point -resize 1000% -strip docs/media/screens/$i.png
done
```

## Redrawing the panel in `feature-live.png`

The still's 72 x 16 panel starts at (168, 355), with each LED a 22-pixel cell whose first two rows and columns are the gap color `#060607`. To show a new catalog screenshot in the same frame:

```sh
magick bar/screenshots/1.png -alpha off -filter point -resize 1584x352! /tmp/panel.png
magick -size 22x22 xc:none -fill '#060607' -draw 'rectangle 0,0 1,21' -draw 'rectangle 0,0 21,1' /tmp/led.png
magick -size 1584x352 tile:/tmp/led.png /tmp/gaps.png
magick /tmp/panel.png /tmp/gaps.png -composite /tmp/panel.png
magick docs/media/feature-live.png /tmp/panel.png -geometry +168+355 -composite -strip docs/media/feature-live.png
```

## A video hero

GitHub plays a video in a README only when the file is uploaded through GitHub itself. Drag the MP4 into the README editor on github.com, which gives a `https://github.com/user-attachments/assets/...` address, and put that address on a line of its own in place of the `tour.gif` image tag. A video in the repository is shown as a link, not played.

## Captions to update after a swap

The README hero uses `screens/1.png` with simulated readings. When replacing the hero or a gallery image, update its caption and alt text to match what the replacement shows.
