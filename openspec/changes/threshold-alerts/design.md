# Design

## Rule and clock

Evaluate a single USB rule from live samples. Keep the elapsed-time bounds separate from widget freshness and NO MAC. Emit the in-process event before starting the matrix and optional audio cue.

## Firmware boundary

The pinned BusyMon build requires HTTP API `27.12.0` and locks `@busy-app/busy-lib` to `0.21.1`. The firmware's JS reference lists local display drawing and audio playback and stop, and describes the firmware-managed settings fields. That supports a front-matrix pulse and a candidate chime path. Use the front matrix for the visual cue. BUSY documents that one JS app runs at a time, so the cue applies while BusyMon is open.

Long Back force-quits outside the app. Validate each firmware exit on hardware.
