# BusyMon v1.1 threshold alerts

🚦 **Decision for Jason before implementation.** Should BusyMon v1.1 offer a free, opt-in blink and optional chime for one Mac on the BUSY Bar, or reserve threshold alerts for BusyMon Pro?

| Option | What users get | Tradeoff |
| --- | --- | --- |
| **Recommended: free, single-Mac Bar alerts** | Anyone using the catalog app can get a local cue for a sustained threshold crossing while BusyMon is open. | The public app takes on alert settings and firmware support. Basic local alerts offer less reason on their own to upgrade to Pro. |
| Pro-only threshold alerts | Public v1.1 keeps its existing visual threshold colors. Users wait for Pro for a blink or chime. | Threshold alerts remain a paid differentiator, and public v1.1 avoids the alert settings and firmware work. A single-Mac user still has to be looking at the Bar to notice a threshold change. |

The free option makes the readings already on the desk actionable when the user is looking elsewhere. Its scope ends at the connected Mac and the running BusyMon app. Multi-machine monitoring and off-device alert delivery are separate product decisions. If Jason chooses Pro-only, the public v1.1 alert work stops here. The proposal below applies only if Jason approves the free scope and this spec. [BUSY-16 (threshold alerts with a Bar blink and chime)](https://linear.app/jsonmartin/issue/BUSY-16/busymon-v11-threshold-alerts-with-an-led-blink-andor-chime-on-the-busy)

## Proposed public behavior

- In the Bar's BusyMon settings, provide an on/off switch, a metric selector, sustain and cooldown in seconds, and **LED only** (the default output) or **LED + chime**. Alerts start off on both new installs and upgrades. Preserve the user's existing settings on upgrade. Start with one selected metric at a time. Offer CPU utilization with a percentage threshold (for example, above 90% for 30 seconds) and the Mac's critical memory-pressure state. The alert trigger is independent of widget colors, display units, which pages contain the metric, and which page is on screen.
- After a fresh reading at or below the limit, start timing on the first fresh reading strictly over it. For memory pressure, entering the reported critical state is the crossing and a fresh noncritical state is recovery. Trigger at the first fresh reading that confirms the metric has stayed over the limit for at least the configured sustain time. Falling to the limit or lower ends the excursion.
- Blink once and, in **LED + chime**, play one short chime at the Bar's existing volume. Use a brief pulse on the front LED matrix with a readable metric label so the cue makes sense without sound or color. The cue clears itself and the normal page resumes. No button press is required to acknowledge it. Recovery is a fresh reading on the clear side of the threshold and is silent.
- Start cooldown when the cue fires. A sustained excursion fires once even if it outlasts cooldown. An excursion that starts during cooldown stays silent and is never queued. A fresh clear-to-high crossing after cooldown can start a new sustain interval.
- Use consecutive, distinct current samples from the connected companion. Missing or null selected values, stale readings, a gap in sampling, a companion restart, and on-device DEMO all break the sustain interval. A repeated sample or history replay cannot advance the timer. On return, require a fresh clear reading before timing another crossing. An existing cooldown continues through feed interruptions. BusyMon uses a 3-second sample freshness limit, independent of when the NO MAC screen appears. [Bar sample window](../../bar/src/samples.ts) · [Feed format](../../companion/README.md)
- Keep the user's settings across app restarts. Begin each app session with no pending alert or saved cooldown and wait for a fresh clear reading before arming. Turning alerts off or changing the selected rule cancels any active cue and discards its pending crossing. Re-enabling or applying a changed rule also requires a fresh clear reading. Exiting BusyMon ends its output.

## Firmware boundary

The pinned BusyMon build requires HTTP API `27.12.0` and locks `@busy-app/busy-lib` to `0.21.1`. The firmware's JS reference lists local display drawing and audio playback and stop, and describes the firmware-managed settings fields. That supports a front-matrix pulse and a candidate chime path. The documented JS endpoints do not expose separate mode status-light control. BUSY documents that one JS app runs at a time, so the proposed cue applies while BusyMon is open. [BusyMon manifest](../../bar/src/appmeta/manifest.json) · [SDK lockfile](../../bar/package-lock.json) · [Firmware JS API and settings](https://github.com/busy-app/busybar-firmware/blob/dev/documentation/JavaScript%20Applications.dox.md#http-requests) · [BUSY JS app limits](https://docs.busy.app/bar/dev/js-apps#limitations)

The docs establish the routes. A focused physical Bar check must confirm that the target firmware can show and clear the pulse with normal rendering, play a packaged chime once at the configured volume, and stop the output on shutdown. Record the tested firmware and API versions. If the check fails for either output, bring the verified limitation back to Jason before changing what v1.1 promises. [BUSY guidance on stopping audio](https://docs.busy.app/bar/dev/js-apps/build#keeping-it-fast)

## Focused acceptance proof after approval

Use one Bar and the existing single-host USB feed. Drive the current-sample path with synthetic data from the companion side. Use a seconds-based CPU sequence with a 90% threshold, 3-second sustain and 6-second cooldown as test settings:

| Samples at 1 Hz | Expected result |
| --- | --- |
| 80% at second 0, 95% at seconds 1–2, 90% at second 3 | Zero cues. Equality clears the short excursion. |
| 95% at seconds 4–7 | One blink at second 7. One chime only in **LED + chime**. |
| 80% at second 8, 95% at seconds 9–14 | Zero additional cues. This crossing started during cooldown and remains silent after it. |
| 80% at second 15, 95% at seconds 16–19 | One new cue at second 19. |

In the focused check also hold an alerted excursion beyond cooldown, run the same sequence with alerts off, and verify the critical-memory predicate against reported levels. Interrupt a pending crossing with a sample repeated until stale, a missing metric, an epoch change, or DEMO. Restart BusyMon with CPU still high after a cue. After each interruption or restart, expect silence until a fresh clear reading and a new qualifying crossing.

Record the exact build and focused test commands, exit codes, input timeline, cue times and counts, and the build SHA. Capture a short video with audio from the physical Bar using the synthetic feed. Show both output modes, the cue clearing back to the page, and clean exit or mode switch without lingering sound. Record firmware/API versions and volume setting with the video. This is planned evidence.

## Catalog requirements

- Regular BusyMon Bar installs and updates use the [BUSY Bar Apps Catalog](https://apps.busy.app/). Building, USB development installs, and uploading a development package stay in [CONTRIBUTING.md](../../CONTRIBUTING.md).
- A future catalog update must describe the sustained crossing that makes the front LEDs blink and say that the chime plays only when enabled. Capture any new catalog screenshots from the build at the catalog entry's pinned `commit_sha`.
- This spec leaves [catalog PR #429 (BusyMon 1.0.0 submission)](https://github.com/busy-app/busy-apps-catalog/pull/429) untouched.
