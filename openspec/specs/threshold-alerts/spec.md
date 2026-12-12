# Threshold alerts

## Purpose

Give BusyMon users an optional local cue when CPU use or critical memory pressure stays high on their connected Mac, including when another widget is on screen.

## Requirements

### Requirement: Opt-in rule settings

BusyMon SHALL provide opt-in threshold alerts for live readings on its USB connection while the Bar app is running.

#### Scenario: Configure an alert

- **WHEN** a user configures alerts
- **THEN** BusyMon SHALL offer an on/off switch, a metric selector, sustain and cooldown in seconds, and **LED only** (the default output) or **LED + chime**. Alerts start off on both new installs and upgrades. Preserve the user's existing settings on upgrade. Start with one selected metric at a time. Offer CPU utilization with an integer threshold from 1 to 99%, defaulting to 90%, and the Mac's reported critical memory-pressure state (`mem.pressure.level` value `4`). Values `1` and `2` clear that rule. The initial rule selects CPU, with a 30-second sustain (1–600 seconds) and a 60-second cooldown (1–600 seconds).

#### Scenario: Reserve the selected input

- **WHEN** the rule is enabled
- **THEN** The alert trigger is independent of widget colors, display units and page layout. Keep the selected alert metric in the current feed projection while alerts are enabled, even if no configured page displays it. Reserve its place before filling the existing metric limit with optional series.

#### Scenario: New install or upgrade

- **WHEN** BusyMon is installed or upgraded
- **THEN** alerts remain off by default and existing settings are preserved.

#### Scenario: Selected metric is off-page

- **WHEN** no configured page displays the enabled alert metric
- **THEN** the USB current projection still includes it, reserved ahead of the existing 48-ID cap.

### Requirement: Crossing, local cue and cooldown

BusyMon SHALL emit one local cue per qualifying fresh crossing, subject to sustain, cooldown and the output deadline.

#### Scenario: Sustain and clear

- **WHEN** a fresh clear is followed by a high reading
- **THEN** BusyMon SHALL start CPU sustain on the first fresh reading strictly over the limit. A fresh reading at or below the limit ends a CPU excursion. Memory-pressure sustain starts on the first fresh critical reading after a fresh noncritical reading. A duration of N seconds requires a fresh current confirmation N step-1 cursor intervals after the first high. The first and confirming highs bookend N+1 consecutive high positions in one epoch.

#### Scenario: Present the local cue

- **WHEN** a crossing qualifies
- **THEN** BusyMon SHALL blink once and, in **LED + chime**, play one short chime at the Bar's existing volume. Show a two-second pulse on the front LED matrix with a readable metric label so the cue makes sense without sound or color. The cue clears itself and the normal page resumes. No button press is required to acknowledge it. Recovery is a fresh reading on the clear side of the threshold and is silent.

#### Scenario: A slow display delays output

- **WHEN** a crossing qualifies while the display is busy
- **THEN** BusyMon SHALL keep only the newest waiting cue. Discard a waiting cue when the metric clears, the reading becomes stale or invalid, or the feed is interrupted. A discarded cue starts no cooldown. Separate timely pulses with the normal page.

#### Scenario: Recovery before the chime

- **WHEN** a fresh current reading clears the alert while the display acknowledgement is pending
- **THEN** BusyMon SHALL let the blink finish and keep its cooldown. It SHALL discard the unplayed chime for that crossing, even if the metric rises again before the acknowledgement. A chime already playing may finish.

#### Scenario: The output deadline expires

- **WHEN** three seconds have elapsed on the Bar since BusyMon confirmed a crossing
- **THEN** BusyMon SHALL start neither a waiting blink nor a chime for that crossing, even if the display acknowledges the blink late. A blink already sent may finish and retains its cursor-based cooldown. Wall-clock changes do not move this deadline.

#### Scenario: Start and enforce cooldown

- **WHEN** a cue fires or another crossing starts
- **THEN** BusyMon SHALL start cooldown from the confirming cursor when it starts the cue. The cooldown expires at that cursor plus the configured seconds. A sustained excursion fires once even if it outlasts cooldown. Suppress the entire crossing if its first high cursor precedes expiry. A crossing whose first high equals or follows expiry can qualify once sustain is proven. A fresh clear and a new high are required after a suppressed crossing.

#### Scenario: Cooldown across missing positions and epochs

- **WHEN** the cursor advances across a same-epoch gap, or a new epoch begins while cooldown is active
- **THEN** Same-epoch cursor advancement counts toward cooldown across the gap. A new epoch starts the full configured cooldown again at its first sample cursor if the last observed cursor in the previous epoch had yet to expire it. The rule requires a fresh current clear in the new epoch. Cooldown that had already expired stays expired.

#### Scenario: The companion restarts during a blink

- **WHEN** the Bar sends a blink at cursor 8 with six seconds of cooldown, the companion restarts before cursor 14 and the first sample in the new epoch is a fresh clear at cursor 1
- **THEN** BusyMon SHALL count six seconds from cursor 1 regardless of when the display acknowledges the blink. The clear silences any unplayed chime. A crossing starting before cursor 7 stays suppressed. A new crossing starting at cursor 7 can qualify after a fresh clear. If the display rejects the draw, BusyMon SHALL release the reserved cooldown.

#### Scenario: The display rejects a blink after a new crossing starts

- **WHEN** a fresh clear and a new high arrive during a blink's reserved cooldown while the draw is still awaiting a reply, with or without a companion restart
- **THEN** BusyMon SHALL keep the first high and count sustain from its cursor if the display explicitly rejects the blink. If the crossing has already qualified, its original confirmation starts the three-second output deadline. A clear, stale reading or interruption still discards waiting output. A successful draw or an uncertain outcome such as a timeout suppresses the crossing that started during cooldown.

#### Scenario: Short excursion clears

- **WHEN** 80% at second 0, 95% at seconds 1–2, 90% at second 3
- **THEN** Zero cues. Equality clears the short excursion.

#### Scenario: Sustained high produces a cue

- **WHEN** 95% at seconds 4–8
- **THEN** Silence through second 6, then one blink at second 7. One chime only in **LED + chime**.

#### Scenario: Crossing begins during cooldown

- **WHEN** 80% at second 9, 95% at seconds 10–15
- **THEN** Zero additional cues. This crossing started during cooldown and remains silent after it.

#### Scenario: A fresh crossing qualifies

- **WHEN** 80% at second 16, 95% at seconds 17–21
- **THEN** Silence through second 19, then one new cue at second 20.

#### Scenario: High continues or alerts are disabled

- **WHEN** an alerted excursion lasts beyond cooldown or the sequence is replayed with alerts off
- **THEN** the first run emits exactly one cue for that excursion and the disabled run emits none.

#### Scenario: Delayed arrival during cooldown

- **WHEN** the confirming cue cursor is 8, cooldown is six seconds, and a fresh reply carrying the first high at cursor 13 is delayed in transit
- **THEN** the crossing stays suppressed despite the delay. A separate crossing beginning exactly at cursor 14 can qualify after a fresh clear and the configured sustain.

#### Scenario: Controlled timeline

- **WHEN** a scripted single-host USB `/v2` feed carries explicit CPU and memory pressure, with another live widget visible and no CPU widget on any page
- **THEN** the CPU timeline uses one-second samples, 90% threshold, three seconds of sustain, six seconds of cooldown and `age=0`. With cursor 1 at second 0, the confirming cursors are 8 and 21. Record the confirming cursor and cue latency on the physical Bar.

### Requirement: Validated live samples and rearming

BusyMon SHALL evaluate validated `step=1` current (`cur`) samples from the connected companion, keyed by `(epoch, last)`. History may only preserve continuity across a single missed poll.

#### Scenario: Advance or rearm the evaluator

- **WHEN** the Bar receives a current sample or the feed is interrupted
- **THEN** A new consecutive current cursor in the same epoch advances the rule. During an armed high excursion, an advance of two cursors also preserves sustain if the same validated reply contains the intervening cursor's history row with a valid high value and the two surrounding current values are fresh and high. History alone cannot start or confirm an alert. Ignore duplicates without advancing sustain or rearming. A stale duplicate disarms the rule. A two-cursor advance outside the bridge, a larger jump, stale data, invalid or missing current data, catalogue epoch change, companion restart or entering DEMO disarms the rule. A fresh current clear rearms it.

#### Scenario: One missed poll with complete high history

- **WHEN** the controlled timeline starts high at second 4, misses the poll at second 5, and the fresh same-epoch reply at second 6 includes the high row for cursor 6 alongside high current cursor 7
- **THEN** preserve the first high at second 4, stay silent through second 6 and emit one cue at second 7.

#### Scenario: Missed crossing during cooldown

- **WHEN** the last current reading is clear, the missed cursor is high during cooldown, and the next fresh current is high after cooldown expires
- **THEN** disarm the rule and suppress the crossing even if history contains the missed high. Further high readings cannot qualify. Require a fresh current clear before a subsequent crossing can qualify.

#### Scenario: Critical pressure input

- **WHEN** the live memory rule sees a pressure value
- **THEN** code `4` is high, codes `1` and `2` clear, and invalid, absent or null values disarm the rule until a fresh clear.

#### Scenario: Feed interruption

- **WHEN** a duplicate persists until stale, a cursor advance is larger than two, a skipped cursor is absent or clear in history, a metric is invalid or missing, the epoch changes in the same process, or DEMO starts
- **THEN** require a fresh current clear and following qualifying crossing, even if current remains high. On restart while high, the same rule applies.

### Requirement: Persisted settings and output cancellation

BusyMon SHALL keep the user's settings across app restarts and cancel active and pending output when the rule is disabled or changed.

#### Scenario: Session start and settings application

- **WHEN** the Bar app starts or a rule change is applied
- **THEN** Begin each app session with no pending alert or saved cooldown and wait for a fresh clear reading before arming. When BusyMon applies the setting on refresh or restart, disabling alerts or changing the alert configuration cancels the active cue and clears the crossing and cooldown. Re-enabling or applying the changed rule requires a fresh clear reading. The Bar's web settings direct users to restart to apply edits immediately. App-owned cancellation invalidates queued draws and playback before issuing any further request. Verify firmware-driven exits on the physical Bar.

#### Scenario: Rule edit while high

- **WHEN** a settings refresh or restart applies a changed rule while the metric is high
- **THEN** cancel the active cue and clear crossing and cooldown. The changed rule waits for a new live clear.

### Requirement: Companion-measured freshness

Alert freshness SHALL use only the age measured by the Mac as it prepares the reply. Sustain and cooldown SHALL use only step-1 cursor positions. Widget freshness and NO MAC keep their existing checks.

#### Scenario: Validate age at reply preparation

- **WHEN** a validated current sample is considered for an alert
- **THEN** An integer `age` below 3000 ms is fresh. An age of 3000 ms or greater, or null, disarms the rule.

#### Scenario: Delayed reply

- **WHEN** a reply takes 1,600 ms to reach the Bar and reports 2,500 ms age
- **THEN** the current sample is fresh for alerts. Its cursor advances sustain only if the validated cursor chain permits it. The widget poll still applies its existing timeout.

### Requirement: In-process alert event

The rule evaluator SHALL emit one in-process event when a crossing qualifies, before starting the local cue. The event carries `metric` (the selected feed ID), `value` (the confirming sample's value in feed units), and `epoch` and `last` (the confirming sample's identity). The local cue handler consumes this event.

#### Scenario: Crossing qualification or suppression

- **WHEN** the evaluator processes a qualifying or suppressed crossing
- **THEN** a qualifying crossing emits exactly one event with the confirming sample identity. A suppressed crossing emits none.

### Requirement: Firmware and physical verification

The alert outputs SHALL pass focused physical Bar verification on the target firmware before shipping.

#### Scenario: Verify target firmware

- **WHEN** the selected firmware and outputs are tested
- **THEN** A focused physical Bar check must confirm that the target firmware can show and clear the pulse with normal rendering, play a packaged chime once at the configured volume, and verify cleanup on short Back, long Back, a mode switch, and web Stop. Long Back force-quits outside the app, so an app cleanup handler alone cannot prove it. Record the tested firmware and API versions. A failed hardware check blocks shipping the affected output.

#### Scenario: Physical cue and hardware exits

- **WHEN** a synthetic USB feed drives the physical Bar, then short Back, long Back, a mode switch and web Stop are used in separate cases while the pulse and chime are active
- **THEN** show both output modes and return to the normal page. Confirm the LED cue clears immediately on each exit and short Back also stops the chime. After long Back, a mode switch or web Stop, a chime already playing may finish within 0.42 seconds. Verify that pending output invalidated by the exit never starts. Record build SHA, exact build and test commands, exit codes, timeline, confirming cursor and cue latency, cue times and counts, firmware and API versions and volume setting. Capture a short video with audio.

#### Scenario: Clear after cue expiry

- **WHEN** a scripted development session lets BusyMon's only cue element expire before a failed redraw, with another client's element still registered
- **THEN** verify that BusyMon treats the firmware's already-empty response as a successful scoped clear during recovery and on short Back. Confirm the other client's element survives.

### Requirement: Catalog delivery and copy

Regular Bar app installs and updates SHALL use the BUSY Bar Apps Catalog. Building, USB development installs and uploading development packages remain in CONTRIBUTING.md. The current catalog submission remains untouched.

#### Scenario: Catalog alert copy and screenshots

- **WHEN** a catalog update includes a build with threshold alerts and updates its description or screenshots
- **THEN** describe the sustained crossing that blinks the front LEDs and say the chime plays only when enabled. New screenshots come from the build at the entry's pinned `commit_sha`.
