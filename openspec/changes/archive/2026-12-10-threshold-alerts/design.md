# Design

## Rule and cursor

Evaluate one USB rule from validated live step-1 samples. Alert freshness uses the age measured by the Mac as it prepares the reply. The rule counts one-second cursor intervals within an epoch. Widget freshness and NO MAC keep their existing timing.

Emit the event before starting the matrix and optional audio cue. Start cooldown from the confirming cursor when the app starts the cue. Cursor advancement counts through gaps within the epoch. If cooldown is still active when the epoch changes, count a full cooldown from the first sample of the new epoch and require a fresh current clear to rearm.

## Firmware boundary

The BusyMon build requires HTTP API `27.12.0` and locks `@busy-app/busy-lib` to `0.21.1`. The cue uses the firmware-managed settings, front matrix and audio API. It applies while BusyMon is open.

The 72×16 message renderer shows `CPU HIGH` with `LIMIT <threshold>%`, or `MEM PRESSURE` with `CRITICAL`. The app restores the regular page two seconds after a successful cue draw. A three-second firmware timeout clears the cue if the app cannot redraw. LED only is the default. LED + chime plays `sounds/threshold-chime.snd` once after drawing, at the Bar's current volume. The original two-note chime is 420 ms of raw mono 44.1 kHz signed 16-bit little-endian PCM.

Short Back and applied settings changes invalidate queued output immediately. BusyMon serializes drawing, playback and cancellation so a cancelled draw cannot start a chime and an in-flight play request settles before a stop. BusyMon only requests the global audio stop while its own chime could still be starting or playing.

Long Back, mode changes and web Stop use firmware exit behavior. In the emulator (firmware `1.5.1`, API `27.16.0`), the matrix clears immediately and a chime already playing finishes within 0.42 seconds. Short Back clears the matrix and interrupts the chime. The physical release check verifies the same behavior on all four exits.
