# Design

## Rule and cursor

Evaluate one USB rule from validated live step-1 samples. Alert freshness uses the age measured by the Mac as it prepares the reply. The rule counts one-second cursor intervals within an epoch. Widget freshness and NO MAC keep their existing timing.

Emit the event before starting the matrix and optional audio cue. Start cooldown from the confirming cursor when the app starts the cue. Cursor advancement counts through gaps within the epoch. If cooldown is still active when the epoch changes, count a full cooldown from the first sample of the new epoch and require a fresh current clear to rearm.

## Firmware boundary

The pinned BusyMon build requires HTTP API `27.12.0` and locks `@busy-app/busy-lib` to `0.21.1`. The firmware's JS reference lists local display drawing and audio playback and stop, and describes the firmware-managed settings fields. That supports a front-matrix pulse and a candidate chime path. Use the front matrix for the visual cue. BUSY documents that one JS app runs at a time, so the cue applies while BusyMon is open.

The CPU cue uses the existing 72×16 message renderer. It shows `CPU HIGH` and `LIMIT <threshold>%` for two seconds. A relative firmware timeout bounds the matrix element, and an app timer restores the regular page. Short Back and applied settings changes cancel queued output and clear the active cue through the app's serialized draw path.

Long Back, mode changes and web Stop use firmware exit behavior. Validate each exit on hardware.
