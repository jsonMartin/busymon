## ADDED Requirements

### Requirement: Opt-in rule settings

BusyMon SHALL provide free, opt-in threshold alerts for the single Mac on its USB connection while the Bar app is running.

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

BusyMon SHALL emit one local cue per qualifying fresh crossing, subject to sustain and cooldown.

#### Scenario: Sustain and clear

- **WHEN** a fresh clear is followed by a high reading
- **THEN** After a fresh clear reading, BusyMon SHALL start sustain on the first fresh reading strictly over the limit. A fresh reading at or below the limit ends a CPU excursion. Use the equivalent critical-to-noncritical rule for memory pressure. Trigger when a confirming fresh sample proves at least the configured sustain duration since the first high sample.

#### Scenario: Present the local cue

- **WHEN** a crossing qualifies
- **THEN** BusyMon SHALL blink once and, in **LED + chime**, play one short chime at the Bar's existing volume. Use a brief pulse on the front LED matrix with a readable metric label so the cue makes sense without sound or color. The cue clears itself and the normal page resumes. No button press is required to acknowledge it. Recovery is a fresh reading on the clear side of the threshold and is silent.

#### Scenario: Start and enforce cooldown

- **WHEN** a cue fires or another crossing starts
- **THEN** BusyMon SHALL start cooldown when the cue fires on the Bar. A sustained excursion fires once even if it outlasts cooldown. Suppress that entire crossing if its earliest possible sample time is before expiry, even when its reply arrives after expiry. A crossing whose earliest possible sample time equals or follows expiry qualifies. A fresh clear and a new high are required after a suppressed crossing.

#### Scenario: Short excursion clears

- **WHEN** 80% at second 0, 95% at seconds 1–2, 90% at second 3
- **THEN** Zero cues. Equality clears the short excursion.

#### Scenario: Sustained high produces a cue

- **WHEN** 95% at seconds 4–8
- **THEN** Silence through second 7, then one blink at second 8. One chime only in **LED + chime**.

#### Scenario: Crossing begins during cooldown

- **WHEN** 80% at second 9, 95% at seconds 10–15
- **THEN** Zero additional cues. This crossing started during cooldown and remains silent after it.

#### Scenario: A fresh crossing qualifies

- **WHEN** 80% at second 16, 95% at seconds 17–21
- **THEN** Silence through second 20, then one new cue at second 21.

#### Scenario: High continues or alerts are disabled

- **WHEN** an alerted excursion lasts beyond cooldown or the sequence is replayed with alerts off
- **THEN** the first run emits exactly one cue for that excursion and the disabled run emits none.

#### Scenario: Uncertain arrival does not bypass cooldown

- **WHEN** a crossing's earliest possible sample time precedes expiry and its reply arrives after expiry
- **THEN** the crossing is suppressed. An earliest possible sample time exactly at expiry qualifies once sustain is proven.

#### Scenario: Controlled timeline

- **WHEN** a scripted single-host USB `/v2` feed carries explicit CPU and memory pressure, with another live widget visible and no CPU widget on any page
- **THEN** the CPU timeline uses one-second samples, 90% threshold, three seconds of sustain, six seconds of cooldown, `age=0`, coincident send and receive readings at the listed times, and a 1 ms clock error bound. Record the confirming cursor and cue latency on the physical Bar.

### Requirement: Validated live samples and rearming

BusyMon SHALL evaluate validated `step=1` current (`cur`) samples from the connected companion, keyed by `(epoch, last)`. History may only preserve continuity across a single missed poll.

#### Scenario: Advance or rearm the evaluator

- **WHEN** the Bar receives a current sample or the feed is interrupted
- **THEN** A new consecutive current cursor in the same epoch advances the rule. During an armed high excursion, an advance of two cursors also preserves sustain if the same validated reply contains exactly the intervening cursor's history row with a valid high value, the two surrounding current values are fresh and high, and no stale interval occurred. History alone cannot start or confirm an alert. Ignore duplicates without extending freshness. Any two-cursor advance outside that exception disarms the rule until a fresh current clear before another crossing can qualify. A larger jump, stale data, invalid or missing current data, catalogue epoch change, companion restart or DEMO also disarms the rule. A historical clear alone cannot rearm it. Existing cooldown continues through interruptions.

#### Scenario: One missed poll with complete high history

- **WHEN** the controlled timeline starts high at second 4, misses the poll at second 5, and the fresh same-epoch reply at second 6 includes the high row for cursor 5 alongside high current cursor 6
- **THEN** preserve the first high at second 4, stay silent through second 7 and emit one cue at second 8 if the other timing checks pass.

#### Scenario: Missed crossing during cooldown

- **WHEN** the last current reading is clear, the missed cursor is high during cooldown, and the next fresh current is high after cooldown expires
- **THEN** disarm the rule and suppress the crossing even if history contains the missed high. Further high readings cannot qualify. Require a fresh current clear before a subsequent crossing can qualify.

#### Scenario: Critical pressure input

- **WHEN** the live memory rule sees code `4`, codes `1` or `2`, or absent or null pressure
- **THEN** code `4` is high, codes `1` and `2` clear, and absent or null values break sustain.

#### Scenario: Feed interruption

- **WHEN** a duplicate persists until stale, a cursor advance is larger than two, a skipped cursor is absent or clear in history, a metric is invalid or missing, the epoch changes in the same process, or DEMO starts
- **THEN** require a fresh current clear and following qualifying crossing, even if current remains high. On restart while high, the same rule applies.

### Requirement: Persisted settings and output cancellation

BusyMon SHALL keep the user's settings across app restarts and cancel active and pending output when the rule is disabled or changed.

#### Scenario: Session start and settings application

- **WHEN** the Bar app starts or a rule change is applied
- **THEN** Begin each app session with no pending alert or saved cooldown and wait for a fresh clear reading before arming. When BusyMon applies the setting on refresh or restart, disabling alerts or changing the alert configuration cancels the active cue and clears the crossing and cooldown. Re-enabling or applying the changed rule requires a fresh clear reading. The Bar's web settings direct users to restart to apply edits immediately. App-owned cancellation invalidates queued draws and playback before issuing any further request. Firmware-driven exit behavior must pass the physical checks before promising that every exit stops an active cue.

#### Scenario: Rule edit while high

- **WHEN** a settings refresh or restart applies a changed rule while the metric is high
- **THEN** cancel the active cue and clear crossing and cooldown. The changed rule waits for a new live clear.

### Requirement: Conservative sample timing

Alert timing SHALL use a dependable elapsed clock and conservative sample-time bounds, separate from widget freshness and NO MAC.

#### Scenario: Validate the clock

- **WHEN** the focused slice measures request, response and cooldown times
- **THEN** Measure the send and receive times on the same elapsed-time clock used for cooldown. The Bar currently derives elapsed time from wall time. Validate forward and backward clock changes in the focused slice. An interval affected by a clock change cannot prove sustain or a new crossing. Dependable elapsed timing on the target firmware is required before enabling alerts.

#### Scenario: Bound sample age and sustain

- **WHEN** a current sample is considered for an alert
- **THEN** The companion rounds `age` down to whole milliseconds while preparing its reply. Pad both Bar clock endpoints by `q`, a verified upper bound on clock read error at the selected resolution. For an accepted current sample, its earliest possible time is `send - q - age - 1 ms` and its latest possible time is `receive + q - age`. A sample is fresh only when the latest possible evaluation time minus the sample's earliest possible time is below 3 seconds. Set cooldown expiry from the latest possible cue-start time plus the configured cooldown. Fire only if the confirming sample's earliest time minus the first high sample's latest time reaches sustain and the validated `step=1` cursor chain from first high to confirmation spans at least that many one-second cursor intervals. A bridged cursor counts only if its actual high row passes validation. The independent count can block a premature cue, and never replaces the verified elapsed-clock bounds. This can defer a cue under jitter. It prevents transport delay from counting toward sustain. Keep this alert timing separate from the widget freshness estimate and NO MAC display.

#### Scenario: Transport delay makes a reply stale

- **WHEN** a reply takes 1,000 ms and reports 2,500 ms age
- **THEN** it is rejected as stale.

#### Scenario: Arrival jitter cannot prove sustain

- **WHEN** consecutive highs are 2,950 ms apart but the arrival estimate says 3,195 ms
- **THEN** the rule remains silent.

#### Scenario: Clock rounding cannot prove sustain

- **WHEN** first `(send, sample, prepare, receive)` is `(800, 900, 920, 950)` and final is `(3001000, 3000400, 3001200, 3001300)` in microseconds with consecutive highs and the Bar endpoints and ages floored to milliseconds
- **THEN** the actual 2,999.5 ms interval stays silent.

#### Scenario: Clock changes

- **WHEN** the Bar clock jumps forward during a three-second sustain after just two consecutive cursor intervals, or jumps backward during the crossing
- **THEN** a forward jump cannot qualify on the elapsed-clock calculation alone. The cursor count rejects the early cue. An interval affected by a detected jump cannot prove sustain or a new crossing, even when the cursor minimum is met. Output requires dependable elapsed timing on the target firmware.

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
- **THEN** show both output modes and return to the normal page. Verify that each exit ends both outputs and invalidated pending draw or play calls cannot start. Record build SHA, exact build and test commands, exit codes, timeline, confirming cursor and cue latency, cue times and counts, firmware and API versions and volume setting. Capture a short video with audio.

### Requirement: Catalog delivery and copy

Regular Bar app installs and updates SHALL use the BUSY Bar Apps Catalog. Building, USB development installs and uploading development packages remain in CONTRIBUTING.md. The current catalog submission remains untouched.

#### Scenario: Catalog alert copy and screenshots

- **WHEN** a catalog update includes a build with threshold alerts and updates its description or screenshots
- **THEN** describe the sustained crossing that blinks the front LEDs and say the chime plays only when enabled. New screenshots come from the build at the entry's pinned `commit_sha`.
