# Media

The opening shot of the promo video uses BUSY's product photo of the BUSY Bar.

Every image in the README and docs lives here under a fixed name. To swap one, replace the file and keep the name. Then update the caption and alt text for that image if what it shows has changed.

| File | Used in | What it is now | Swap for |
| --- | --- | --- | --- |
| `tour.gif` | README tour link | The final promo video as a GIF: 29.5 seconds, 960 x 540, 12 frames a second. Simulated readings. | A newer cut of the video. See below. |
| `feature-live.png` | README hero and "Why BusyMon" | Promo still 2 with the panel redrawn from `bar/screenshots/1.png`: CPU, GPU and RAM tiles with full labels. Simulated readings. | Run `tools/render-hero.sh` after `bar/screenshots/1.png` changes |
| `feature-colors.png` | README, "Why BusyMon" | Promo still 3: color follows utilization, with the 1.0.0 default levels in its legend | A newer still |
| `feature-thresholds.png` | README, "Why BusyMon" | Promo still 4: custom threshold colors | A newer still |
| `feature-layouts.png` | README, "Why BusyMon", and the configuration guide | Promo still 5: the five layouts | A newer still |
| `screens/1.png` to `screens/11.png` | README and the configuration guide | The front screenshots in `bar/screenshots`, enlarged ten times. Screens 1–8 show default pages with simulated Mac readings in the BUSY Bar Emulator. Screens 9 and 10 show the two NO MAC prompts. Screen 11 shows the optional RAM pressure history widget on a custom full-width page with simulated readings. | Regenerate after the screenshots change |

## Regenerating the enlarged screenshots

```sh
for i in 1 2 3 4 5 6 7 8 9 10 11; do
  magick bar/screenshots/$i.png -filter point -resize 1000% -strip docs/media/screens/$i.png
done
```

## Redrawing the panel in `feature-live.png`

After `bar/screenshots/1.png` changes, run `tools/render-hero.sh` from the top folder. It redraws only the still's LED panel, so the headline, caption and background stay as they are. To change those, re-render the still from the promo project.

## A video hero

GitHub plays a video in a README only when the file is uploaded through GitHub itself. Drag the MP4 into the README editor on github.com, which gives a `https://github.com/user-attachments/assets/...` address, and put that address on a line of its own in place of the `tour.gif` image tag. A video in the repository is shown as a link, not played.

## Captions to update after a swap

The README hero's LED panel uses `bar/screenshots/1.png` with simulated readings. When replacing the hero or a gallery image, update its caption and alt text to match what the replacement shows.
