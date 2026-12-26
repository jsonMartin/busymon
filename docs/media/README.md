# Media

The opening shot of the promo video uses BUSY's product photo of the BUSY Bar.

Every image in the README and docs lives here under a fixed name. To swap one, replace the file and keep the name. Then update the caption and alt text for that image if what it shows has changed.

## BusyMon 1.2.0

The screenshots and feature images use simulated readings from the BUSY Bar Emulator. The tour was recorded with BusyMon 1.1.0 and a synthetic companion feed.

| File | Where it appears | What it shows |
| --- | --- | --- |
| `tour.gif` | README tour link | The 30-second tour at 960 × 540 and 12 frames per second. It includes RAM pressure history, an optional CPU alert, layouts and the setup check. |
| `feature-live.png` | README hero and “Why BusyMon” | The default CPU, GPU and RAM page from `bar/screenshots/1.png` in the opening feature frame. |
| `feature-colors.png` | README, “Why BusyMon” | The default gradient stays green through 30%, reaches amber at 50% and red at 85%. |
| `feature-thresholds.png` | README, “Why BusyMon” | Custom CPU and GPU colors stay cyan through 20%, reach violet at 40% and pink at 60%. RAM keeps its default colors. |
| `feature-layouts.png` | README and configuration guide | Centered three- and four-column pages, full-width RAM pressure history, a split page and a 2 × 2 grid. |
| `screens/1.png` to `screens/12.png` | README and configuration guide | Screens 1–8 show default pages. Screens 9 and 10 show the NO MAC prompts. Screen 11 shows a custom full-width RAM pressure history page. Screen 12 shows page 1 with the idle GPU hidden using the optional Balanced setting. |

The CPU alert in the tour uses an 85% limit and a two-second sustain. Alerts are off by default. See [Threshold alerts](../configuration.md#threshold-alerts) for the settings.

## Regenerating the enlarged screenshots

```sh
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  magick bar/screenshots/$i.png -filter point -resize 1000% -strip docs/media/screens/$i.png
done
```

## Redrawing the panel in `feature-live.png`

After `bar/screenshots/1.png` changes, run `tools/render-hero.sh` from the top folder. It redraws only the still's LED panel, so the headline, caption and background stay as they are. To change those, re-render the still from the promo project.

## A video hero

GitHub plays a video in a README only when the file is uploaded through GitHub itself. Drag the MP4 into the README editor on github.com, which gives a `https://github.com/user-attachments/assets/...` address, and put that address on a line of its own in place of the `tour.gif` image tag. A video in the repository is shown as a link, not played.

## Captions to update after a swap

The README hero's LED panel uses `bar/screenshots/1.png` with simulated readings. When replacing the hero or a gallery image, update its caption and alt text to match what the replacement shows.
