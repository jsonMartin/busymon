# Design

Use the regular ten-row graph area for two passes. Draw RAM usage first, then pressure in fixed green, amber or red according to each sample's macOS pressure level. Keep only the current RAM text ink from the regular RAM palette so the combined tile fits the 32-color XPM limit.

Use the plain RAM header for narrow layouts. Derive the lower-right reading's units from the displayed RAM header. Move the first-tile DEMO badge into the header on four-column pages. Use the same header placement when the corner reading is enabled on the first tile of a three-column page.

The narrow-tile toggle is additive and defaults to off. Existing settings remain readable at version 1.

## Reproduce the offscreen captures

From `bar/`, run the renderer test with a capture directory to render normal, warning and critical DEMO frames at each graph width with the toggle off and on.

```sh
capture_dir=$(mktemp -d)
BUSYMON_RAM_CAPTURE_DIR="$capture_dir" bun test test/ram-pressure-history.test.ts
for frame in "$capture_dir"/*.ppm; do
  magick "$frame" -scale 1000% -strip -define png:exclude-chunk=time,date "${frame%.ppm}.png"
done
```

See the [development sideload instructions](../../../../CONTRIBUTING.md#install-a-development-build-on-a-bar).
