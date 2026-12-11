# Design

## Rule and cursor

Evaluate one USB rule from validated live step-1 samples. Alert freshness uses the age measured by the Mac as it prepares the reply. The rule counts one-second cursor intervals within an epoch. Widget freshness and NO MAC keep their existing timing.

Emit the event before starting the matrix and optional audio cue. Once the cue draw is sent, a feed interruption or epoch change no longer prevents its timer and optional chime from starting after acknowledgement. Short Back and alert settings changes can still cancel it.

An acknowledged cue starts cooldown from the confirming cursor if the evaluator is still in that epoch and the cooldown has time left. An acknowledgement after the evaluator accepts a new epoch leaves that epoch's pending event and cooldown alone. For an already active cooldown, cursor advancement counts through gaps within an epoch. If cooldown is still active when the epoch changes, count a full cooldown from the first sample of the new epoch and require a fresh current clear to rearm.

## Firmware boundary

The BusyMon build requires HTTP API `27.12.0` and locks `@busy-app/busy-lib` to `0.21.1`. The cue uses the firmware-managed settings, front matrix and audio API. It applies while BusyMon is open.

The 72×16 message renderer shows `CPU HIGH` with `LIMIT <threshold>%`, or `MEM PRESSURE` with `CRITICAL`. The app schedules the regular page redraw two seconds after `DisplayDraw` acknowledges the cue. A five-second firmware timeout clears the cue if the app cannot redraw. LED only is the default. LED + chime plays `sounds/threshold-chime.snd` once after drawing, at the Bar's current volume. The original two-note chime is 420 ms of raw mono 44.1 kHz signed 16-bit little-endian PCM.

On emulator firmware `1.5.1`, the SDK's abort threw at the configured three-second timeout and the draw kept waiting. An acknowledgement held for 4.1 seconds let the cue expire before the widget returned and exposed Loading for about 1.1 seconds on a single-tile page. Short Back waits for a pending display draw before clearing the display and unbinding input, so a draw that never settles can block that cleanup.

A slow replacement draw can also expose Loading. If the cue appears immediately, a 2,500 ms acknowledgement, a 2,000 ms hold and 750 ms to show the replacement can leave a 250 ms gap after the five-second timeout.

Short Back and applied settings changes invalidate queued output immediately. BusyMon serializes display writes and starts audio independently after the cue draw. It only requests the global audio stop while its own chime could still be starting or playing, including while playback acknowledgement is pending.

Long Back, mode changes and web Stop use firmware exit behavior. In the emulator (firmware `1.5.1`, API `27.16.0`), the matrix clears immediately and a chime already playing finishes within 0.42 seconds. Short Back clears the matrix and interrupts the chime. The physical release check verifies the same behavior on all four exits.
