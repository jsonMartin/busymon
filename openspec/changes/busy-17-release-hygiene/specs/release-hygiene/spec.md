## ADDED Requirements

### Requirement: CI coverage on develop PRs

PRs into `develop` SHALL run the five companion, Bar and installer checks.

The merged repository hygiene workflow runs `cargo test --locked`, `cargo clippy --locked --all-targets -- -D warnings` and `bun test`. The CI follow-up still needs `bun run build` in `bar/` and `bash tools/test-install.sh` on Apple Silicon macOS 15 or newer with a real companion build. Confirm all five commands ran on a PR into `develop` before claiming full coverage. CI workflow changes are 🔴 changes.

#### Scenario: Confirm full workflow coverage

- **WHEN** a PR targets `develop`
- **THEN** confirm all five commands ran before claiming full CI coverage.

### Requirement: Read-only diagnostic and actionable verdicts

The installed companion SHALL expose `busymon-companion doctor` and report read-only setup diagnostics.

#### Scenario: Dispatch and preserve install boundaries

- **WHEN** the installed executable receives the doctor subcommand
- **THEN** The setup diagnostic entry point is `busymon-companion doctor`. Run it from the installed executable, on `PATH` or by full path. Dispatch before starting the sampler or the USB listener. Bare invocation and `--synthetic` keep their current behavior. Doctor reads local state and makes bounded GET requests over the verified USB interface. It requires no elevated privileges and makes no changes to the Mac or Bar. Bar app installation and updates use the BUSY Bar Apps Catalog. Building and uploading a development package remains in CONTRIBUTING.md.

#### Scenario: Choose verdicts and an exit code

- **WHEN** the diagnostic finishes the setup checks
- **THEN** Print one verdict per check with an evidence line and a next step for each failure or unknown. Use `FAIL` for confirmed problems, `UNKNOWN` for inconclusive checks and `PASS` for verified checks. Use exit 1 for a confirmed failure, 2 when there is an unresolved check and no failure, and 0 when all applicable checks pass. A missing automatic start configuration is informational because `--no-autostart` and a manual Cargo install are supported.

#### Scenario: Exercise actual doctor dispatch

- **WHEN** the focused test runs `cargo test --manifest-path companion/Cargo.toml --locked doctor` with captured, redacted OS and HTTP responses
- **THEN** assert the verdicts, actionable text, exit status and calls from dispatch, including that neither the sampler nor listener starts.

#### Scenario: Verified setup

- **WHEN** Configured and running job, matching USB identity, known compatible app with `api_version: 27.12.0`, firmware with `api_semver: 27.16.0`, positive inbound evidence
- **THEN** Applicable checks pass and exit 0.

#### Scenario: Physical USB, service and firewall verification

- **WHEN** the installed command runs on Apple Silicon with a physical USB Bar, first with the LaunchAgent and then with a manual companion
- **THEN** check real app inventory and API minimum, unplug USB to verify the failure, and confirm fresh readings after reconnecting. On a test Mac verify app firewall block and allow, then restore the original rule. Record exact output and unknowns and verify no writes or service changes.

### Requirement: Companion process and LaunchAgent

Doctor SHALL distinguish the per-user LaunchAgent, the companion process and the USB listener with evidence for each.

#### Scenario: Inspect the registered GUI service

- **WHEN** doctor checks automatic start
- **THEN** Confirm the invoked executable. Read the per-user plist at `~/Library/LaunchAgents/io.github.jsonmartin.busymon-companion.plist` and use `launchctl print gui/$(id -u)/io.github.jsonmartin.busymon-companion` for the job's PID and state. A configured job with a missing target or confirmed unloaded, stopped or disabled state fails. A missing plist and a confirmed absent job mean automatic start is off. An unreadable or unrecognized result is unknown.

#### Scenario: Attribute processes and listeners

- **WHEN** doctor checks who is running and serving the feed
- **THEN** Enumerate same-user processes by executable path independently of LaunchAgent state and the listening socket. Check for a listener on `10.0.4.21:47210` separately and match its PID, UID and executable path to the expected companion. A verified same-user listener is manual when its PID differs from the GUI job's PID or the job is confirmed absent or stopped with no PID. Still report the automatic-start failure for a configured stopped job. A running manual or GUI process can be retrying USB with no listener. If the process query is inconclusive, report `UNKNOWN`.

#### Scenario: Guide LaunchAgent and listener repair

- **WHEN** a service or process check needs a next step
- **THEN** Enable a disabled login item in System Settings before rerunning the installer with the original prefix. Retry an unavailable GUI domain in the user's logged-in session. Suggest starting the installed companion manually only when the process check confirms no matching same-user executable is running. For a running process with no listener, check USB and the companion's reported bind or verification error.

#### Scenario: Stopped, disabled or missing executable

- **WHEN** Configured job's executable is absent, or the job is stopped or disabled
- **THEN** Agent fails with the appropriate repair. An unrecognized `launchctl` error instead yields `UNKNOWN`.

#### Scenario: Service retrying without a listener

- **WHEN** GUI job running but no listener, then no GUI job with a matching manual process retrying USB without a listener
- **THEN** Report job, matching process and listener separately. Diagnose USB or bind failure without suggesting a second companion.

#### Scenario: Stopped GUI job and verified manual listener

- **WHEN** GUI job confirmed stopped with no PID, with a verified same-user manual listener
- **THEN** Report automatic-start failure and the verified manual listener independently.

#### Scenario: Unconfigured autostart with a manual listener

- **WHEN** Plist and job absent, with a verified same-user manual listener
- **THEN** Automatic start is informational. The manual launch gets no failure or reinstall instruction.

### Requirement: Verified USB and bounded app inventory

Doctor SHALL verify the USB link to the Bar before any dependent firmware requests. It SHALL classify app installation using a bounded inventory response.

#### Scenario: Verify link and identity

- **WHEN** doctor checks USB
- **THEN** Reuse `local_link()` and `verify_bar()` from the USB module. They check the active `10.0.4.21/24` interface, the Bar's `usb` transport at `10.0.4.20` and the matching MAC. Confirmed interface absence or a valid identity mismatch fails. A failed OS query, an undecodable reply or a malformed identity such as an empty MAC gives `UNKNOWN`. Keep malformed replies separate from valid mismatches, even where the existing verifier reports both as verification failure. Skip further firmware requests until USB verification succeeds. Keep the existing interface binding, direct connection and response limits.

#### Scenario: Guide USB repair

- **WHEN** the link check cannot pass
- **THEN** Connect the Bar with a USB data cable. If the interface is up but the Bar does not answer, reseat the cable and rerun. For ambiguous interfaces, disconnect any competing adapter and rerun.

#### Scenario: Classify the inventory response

- **WHEN** the USB check passes or cannot pass
- **THEN** After USB verification, use firmware's documented `GET /api/apps/list`. Match `io.github.jsonmartin.busymon` in `apps`. A valid, complete list without that ID fails. An unsupported, unavailable, truncated or malformed reply is unknown, including when USB has failed. Bound the larger inventory response separately from the small USB identity replies.

  Install BusyMon from the catalog if it is absent. For an unknown result, check the Bar's Apps mode or the Apps tab at `http://10.0.4.20` once USB is reachable.

#### Scenario: Missing USB or mismatched identity

- **WHEN** No USB link, then a separate mismatched-MAC case
- **THEN** USB fails. Dependent Bar app and version results are unknown. Neither `/api/apps/list` nor `/api/version` is called. An empty or malformed MAC yields `UNKNOWN` and also suppresses both calls.

#### Scenario: Empty, unavailable or malformed inventory

- **WHEN** `{"apps":[]}`, then an unsupported, oversized or malformed inventory reply
- **THEN** Only the valid empty list proves the app missing. The other replies direct the user to confirm it manually.

### Requirement: Firmware versions and verified serving builds

Doctor SHALL report firmware API and feed compatibility using evidence from the installed Bar app and the identified serving companion build.

#### Scenario: Compare installed app and firmware API

- **WHEN** version evidence is available from the Bar
- **THEN** Show the companion build version, installed Bar app version and its minimum HTTP API version. Read `api_semver` from firmware's documented `GET /api/version` and compare it as a version with the app's `api_version`. A firmware API below the installed app minimum fails. If the app is missing and the firmware API is below the known catalog minimum `27.12.0`, report the firmware failure before suggesting an app install.

#### Scenario: Identify compatible builds or report unknown

- **WHEN** doctor evaluates feed compatibility
- **THEN** The installed app identifier and version must map unambiguously to a catalog build and the serving process must map to an identified companion build previously tested with that app. Use verified installed release identity or an executable digest bound to that serving process. The invoked command's version or matching semver strings alone cannot establish the pair. If either build cannot be identified, report feed compatibility as `UNKNOWN`. The Mac binary, Bar package and firmware have independent version numbers.

#### Scenario: Guide version repair

- **WHEN** version evidence shows a mismatch or remains unknown
- **THEN** Update firmware when its API is too old. For a confirmed feed mismatch, update the Bar app from the catalog and the companion through its setup instructions. If the pair is unknown, open BusyMon and confirm fresh live readings.

  Check inventory and version paths against the target firmware's `/openapi.yaml`. When endpoint evidence is insufficient, use the USB Apps tab and live readings as manual checks.

#### Scenario: Old API or uncertain serving build

- **WHEN** Known app requiring `27.12.0` with API `27.9.0`, app absent at API `27.9.0`, and a different, unidentified serving build at API `27.16.0`
- **THEN** The first two direct a firmware update before app installation. Feed compatibility is unknown in the third even if the invoked binary is the known build.

### Requirement: Firewall policy and observed inbound TCP

Doctor SHALL give firewall policy and observed inbound TCP reachability separate verdicts.

#### Scenario: Read and evaluate firewall policy

- **WHEN** doctor checks firewall policy
- **THEN** Use the read-only `socketfilterfw` queries for global state, block-all and the rule for the executable that actually serves the feed. Give policy and observed inbound TCP reachability separate verdicts. An enabled firewall with Block all incoming connections enabled fails policy even if the app rule allows traffic. With Block all off, a confirmed block on the serving executable fails. An explicit allow with Block all off or a confirmed disabled firewall passes policy. Missing or unreadable policy evidence is unknown.

#### Scenario: Attribute inbound connectivity and guide repair

- **WHEN** doctor checks the live USB connection
- **THEN** Only an established TCP connection from `10.0.4.20` on `10.0.4.21:47210` owned by the verified serving PID passes observed inbound reachability. An empty snapshot or a socket owned by another process yields `UNKNOWN`.

  Disable Block all incoming connections or allow the serving companion, as applicable, in System Settings → Network → Firewall → Options. For unknown reachability, open BusyMon with the companion running and confirm fresh readings replace DEMO or NO MAC.

#### Scenario: Firewall policy and TCP evidence differ

- **WHEN** Firewall blocks the serving executable, Block all is set with a per-app allow, and a permitted executable has no verified inbound socket or only one owned by a different PID
- **THEN** The first two fail policy with the precise Firewall Options step. The final case passes policy and yields `UNKNOWN` for reachability, resulting in exit 2 if the other checks pass.

### Requirement: Controls in the next catalog update

After the current submission is accepted, the next catalog update SHALL verify its `controls` block against the app build pinned at `sourcecode.location.commit_sha`. The frozen v1.0.0 entry remains untouched.

#### Scenario: Prepare the next controls entry

- **WHEN** a new catalog update is prepared
- **THEN** Carry forward all four fields, adjusting the text where the next build warrants it. The next catalog update requires a separate new PR, a new pinned source commit, a higher `version` in `appmeta/manifest.json`, and the changelog for that version. Keep the frozen v1.0.0 entry and submission untouched.

  Each catalog control SHALL be a string of 2–120 characters. Use `start`, `encoder`, `ok` and `back` under `controls`. Keep the text aligned with the input handler and user controls guide.

  ```yaml
  controls:
  start: While readings are showing, press Start to toggle automatic page rotation. BusyMon remembers the choice.
  encoder: Turn to switch pages. During ROTATE ON, turn clockwise to lengthen the interval, counterclockwise to shorten.
  ok: Press OK to switch between DEMO and NO MAC.
  back: Press Back to exit BusyMon. It reopens on the same page.
  ```

#### Scenario: Verify the next catalog build

- **WHEN** the next catalog change is prepared
- **THEN** run `python -m tools.validate_manifest applications/io.github.jsonmartin.busymon/manifest.yml` from the catalog checkout. On the Bar, check Start toggle, dial page and interval, OK switching DEMO and NO MAC, and Back followed by reopening to the same page. The existing Bun input fixtures cover the baseline actions.
