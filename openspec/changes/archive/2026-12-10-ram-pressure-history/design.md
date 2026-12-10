# Design

## Narrow DEMO tile

On a four-column DEMO page, draw the yellow DEMO badge in the first pressure-history tile's five-row header. It temporarily replaces the RAM label and number, leaving the history, pressure marks and swap marker visible. Live readings restore the normal header. Other tiles and layouts retain their badge behavior.

## Reproduce the offscreen captures

From `bar/`, run the renderer test with a capture directory. The four states are rendered at each graph width. The critical and swap frames use the same pressure history so the `S` is the visible difference.

```sh
capture_dir=$(mktemp -d)
BUSYMON_RAM_CAPTURE_DIR="$capture_dir" bun test test/ram-pressure-history.test.ts
for frame in "$capture_dir"/*.ppm; do
  magick "$frame" -scale 1000% -strip -define png:exclude-chunk=time,date "${frame%.ppm}.png"
done
(cd "$capture_dir" && shasum -a 256 *.png)
```

See the [development sideload instructions](../../../../CONTRIBUTING.md#install-a-development-build-on-a-bar).

## Non-goals

Pressure-only fill and a segmented tank are outside scope because both omit history.
