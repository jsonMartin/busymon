# BusyMon v1.1 release hygiene

Make a failed BusyMon setup diagnosable from the Mac and describe the dial and buttons where users discover the app. Keep the catalog install and update path established for the current submission. [BUSY-17 (release hygiene, doctor and controls)](https://linear.app/jsonmartin/issue/BUSY-17/busymon-v11-release-hygiene-ci-on-every-pr-a-doctor-setup-check-a)

## CI ownership

[BUSY-6 (repo hygiene)](https://linear.app/jsonmartin/issue/BUSY-6/busymon-repo-hygiene-sweep-tests-ci-dependencies) owns CI on every PR into `develop` through [PR #2 (repo hygiene)](https://github.com/jsonMartin/busymon/pull/2). At `956463b86632303da254bb95f6934367aae6a12d`, its workflow targets `develop` and runs `cargo test --locked`, `cargo clippy --locked --all-targets -- -D warnings` and `bun test`. The repo hygiene PR still needs `bun run build` from `bar/` and `bash tools/test-install.sh` from the repo root on Apple Silicon macOS 15 or newer, with a real companion build. Verify all five commands ran on a PR into `develop` before claiming CI coverage. [Workflow at the checked head](https://github.com/jsonMartin/busymon/blob/956463b86632303da254bb95f6934367aae6a12d/.github/workflows/hygiene.yml)

BUSY-17 (release hygiene, doctor and controls) owns doctor and the next catalog controls check. If PR #2 (repo hygiene) is dropped or lands without the required checks, bring the CI requirement back to Jason for a scope decision. CI workflow changes are 🔴 and Jason merges them himself.

## Setup diagnosis

Run `busymon-companion doctor` from the installed executable, on `PATH` or by full path. Dispatch before starting the sampler or the USB listener. Bare invocation and `--synthetic` keep their current behavior. Doctor reads local state and makes bounded GET requests over the verified USB interface. It requires no elevated privileges and makes no changes to the Mac or Bar. Bar app installation and updates use the [BUSY Bar Apps Catalog](https://apps.busy.app/). Building and uploading a development package remains in [CONTRIBUTING.md](../../CONTRIBUTING.md).

Print one verdict per check with an evidence line and a next step for each failure or unknown. Use `FAIL` for confirmed problems, `UNKNOWN` for inconclusive checks and `PASS` for verified checks. Use exit 1 for a confirmed failure, 2 when there is an unresolved check and no failure, and 0 when all applicable checks pass. A missing automatic start configuration is informational because `--no-autostart` and a manual Cargo install are supported.

| Check | Evidence and verdict | Next step |
| --- | --- | --- |
| Companion and LaunchAgent | Confirm the invoked executable. Read the per-user plist at `~/Library/LaunchAgents/io.github.jsonmartin.busymon-companion.plist` and use `launchctl print gui/$(id -u)/io.github.jsonmartin.busymon-companion` for the job's PID and state. A configured job with a missing target or confirmed unloaded, stopped or disabled state fails. A missing plist and a confirmed absent job mean automatic start is off. An unreadable or unrecognized result is unknown. Check for a listener on `10.0.4.21:47210` separately and match its PID, UID and executable path to the expected companion. Classify a listener as manual only when its same-user PID differs from the GUI job's PID or the job is confirmed absent. A running process can be retrying USB with no listener. | Enable a disabled login item in System Settings before rerunning the installer with the original prefix. Retry an unavailable GUI domain in the user's logged-in session. Start the installed companion manually only when no matching process is running. For a running process with no listener, check USB and the companion's reported bind or verification error. |
| USB link | Reuse `local_link()` and `verify_bar()` from [usb.rs](../../companion/src/usb.rs). They check the active `10.0.4.21/24` interface, the Bar's `usb` transport at `10.0.4.20` and the matching MAC. Confirmed interface absence or a valid identity mismatch fails. A failed OS query, an undecodable reply or a malformed identity such as an empty MAC gives `UNKNOWN`. Keep malformed replies separate from valid mismatches, even where the existing verifier reports both as verification failure. Skip further firmware requests until USB verification succeeds. Keep the existing interface binding, direct connection and response limits. | Connect the Bar with a USB data cable. If the interface is up but the Bar does not answer, reseat the cable and rerun. For ambiguous interfaces, disconnect any competing adapter and rerun. |
| Bar app installation | After USB verification, use firmware's documented `GET /api/apps/list`. Match `io.github.jsonmartin.busymon` in `apps`. A valid, complete list without that ID fails. An unsupported, unavailable, truncated or malformed reply is unknown, including when USB has failed. Bound the larger inventory response separately from the small USB identity replies. | Install BusyMon from the catalog if it is absent. For an unknown result, check the Bar's Apps mode or the Apps tab at `http://10.0.4.20` once USB is reachable. |
| Version compatibility | Show the companion build version, installed Bar app version and its minimum HTTP API version. Read `api_semver` from firmware's documented `GET /api/version` and compare it as a version with the app's `api_version`. A firmware API below the installed app minimum fails. If the app is missing and the firmware API is below the known catalog minimum `27.12.0`, report the firmware failure before suggesting an app install. The installed app identifier and version must map unambiguously to a catalog build and the serving process must map to an identified companion build previously tested with that app. Use verified installed release identity or an executable digest bound to that serving process. The invoked command's version or matching semver strings alone cannot establish the pair. If either build cannot be identified, report feed compatibility as `UNKNOWN`. The Mac binary, Bar package and firmware have independent version numbers. | Update firmware when its API is too old. For a confirmed feed mismatch, update the Bar app from the catalog and the companion through its setup instructions. If the pair is unknown, open BusyMon and confirm fresh live readings. |
| Firewall policy and inbound reachability | Use the read-only `socketfilterfw` queries for global state, block-all and the rule for the executable that actually serves the feed. Give policy and observed inbound TCP reachability separate verdicts. An enabled firewall with Block all incoming connections enabled fails policy even if the app rule allows traffic. With Block all off, a confirmed block on the serving executable fails. An explicit allow with Block all off or a confirmed disabled firewall passes policy. Missing or unreadable policy evidence is unknown. Only an established TCP connection from `10.0.4.20` on `10.0.4.21:47210` owned by the verified serving PID passes observed inbound reachability. An empty snapshot or a socket owned by another process yields `UNKNOWN`. | Disable Block all incoming connections or allow the serving companion, as applicable, in System Settings → Network → Firewall → Options. For unknown reachability, open BusyMon with the companion running and confirm fresh readings replace DEMO or NO MAC. |

The connected Bar documented the app inventory and version endpoints in its own `/openapi.yaml`. Firmware `1.5.1` returned `{"api_semver":"27.16.0"}` and listed BusyMon `1.0.1` with minimum API `27.12.0`. This proves that the endpoints and fields are available on that firmware. A supported-firmware fallback uses the USB Apps tab and live readings as manual checks. [BUSY HTTP API and versioned reference](https://docs.busy.app/bar/dev/http-api)

## Controls in the next catalog update

After the current catalog submission is accepted, verify the `controls` block in the next catalog update against the app build at that update's `sourcecode.location.commit_sha`. The current v1.0.0 entry in [PR #429 (BusyMon catalog submission)](https://github.com/busy-app/busy-apps-catalog/pull/429) already has all four fields at `16cbba428193834a984ca3df7a65dfea9bf512fa`. Carry the fields forward and update their text where the next build warrants it. The next authorized catalog update needs its own new PR, a new pinned source commit, a higher `version` in `appmeta/manifest.json`, and the changelog for that version. [Catalog update rules](https://github.com/busy-app/busy-apps-catalog/blob/main/CONTRIBUTING.md#updating-your-app) Keep the frozen entry and submission out of this work.

The [catalog manifest schema](https://github.com/busy-app/busy-apps-catalog/blob/main/schema/catalog-manifest.schema.json) accepts strings for `start`, `encoder`, `ok` and `back` under `controls`. The [control validator](https://github.com/busy-app/busy-apps-catalog/blob/main/tools/lib_controls.py) allows 2–120 characters per entry. The mapping below comes from the [input handler](../../bar/src/main.ts) and [user controls guide](../configuration.md#controls).

```yaml
controls:
  start: While readings are showing, press Start to toggle automatic page rotation. BusyMon remembers the choice.
  encoder: Turn to switch pages. During ROTATE ON, turn clockwise to lengthen the interval, counterclockwise to shorten.
  ok: Press OK to switch between DEMO and NO MAC.
  back: Press Back to exit BusyMon. It reopens on the same page.
```

## Acceptance proof

1. Exercise the real command through one focused fixture test, `cargo test --manifest-path companion/Cargo.toml --locked doctor`. Use captured, redacted job, process, firewall and firmware responses at the OS and HTTP boundaries. Assert the verdict, actionable text, exit status and calls from dispatch. Neither sampler nor listener may start in this mode.

   | Fixture | Expected proof |
   | --- | --- |
   | Configured and running job, matching USB identity, known compatible app with `api_version: 27.12.0`, firmware with `api_semver: 27.16.0`, positive inbound evidence | Applicable checks pass and exit 0. |
   | Configured job's executable is absent, or the job is stopped or disabled | Agent fails with the appropriate repair. An unrecognized `launchctl` error instead yields `UNKNOWN`. |
   | GUI job running but no listener | Report job and listener separately. Diagnose USB or bind failure without suggesting a second companion. |
   | Plist and job absent, with a verified same-user manual listener | Automatic start is informational. The manual launch gets no failure or reinstall instruction. |
   | No USB link, then a separate mismatched-MAC case | USB fails. Dependent Bar app and version results are unknown. Neither `/api/apps/list` nor `/api/version` is called. An empty or malformed MAC yields `UNKNOWN` and also suppresses both calls. |
   | `{"apps":[]}`, then an unsupported, oversized or malformed inventory reply | Only the valid empty list proves the app missing. The other replies direct the user to confirm it manually. |
   | Known app requiring `27.12.0` with API `27.9.0`, app absent at API `27.9.0`, and a different, unidentified serving build at API `27.16.0` | The first two direct a firmware update before app installation. Feed compatibility is unknown in the third even if the invoked binary is the known build. |
   | Firewall blocks the serving executable, Block all is set with a per-app allow, and a permitted executable has no verified inbound socket or only one owned by a different PID | The first two fail policy with the precise Firewall Options step. The final case passes policy and yields `UNKNOWN` for reachability, resulting in exit 2 if the other checks pass. |

2. On an Apple Silicon Mac and a physical USB Bar, run the installed command with the LaunchAgent running, then with the companion intentionally launched by hand. Verify the app inventory and API minimum against the real device, unplug USB to verify the failure, and confirm fresh readings on the Bar after reconnecting. On a test Mac, verify the per-app firewall block and allow outcomes and restore the starting rule. Capture the exact command output, including any unknowns, and confirm doctor performs no writes or service changes.
3. At the next authorized catalog update, run `python -m tools.validate_manifest applications/io.github.jsonmartin.busymon/manifest.yml` from the catalog checkout. Check the candidate build's Start toggle, dial page and interval actions, OK between DEMO and NO MAC, and Back/reopen page on the Bar. The existing Bun input fixtures cover those behaviors at the spec base.

## 🚦 Owner decision

🚦 Risk: 🟡 Med (the command name and diagnostic output become part of user setup).

| Choice | Impact |
| --- | --- |
| **A. Approve `busymon-companion doctor`** | The current installer, custom prefixes, Cargo installs and the planned packaged companion all use the existing executable. Unknowns point to manual confirmation without claiming a fault. |
| B. Require `busymon doctor` | A shorter name requires a new executable or alias and corresponding install, update and uninstall behavior. That expands the packaging work before users can run doctor. |

Recommend A because it gives users one setup check on the binary they already install. The 🟡 choice is for the command and diagnostic output. Any implementation that changes CI workflows is 🔴 and Jason merges it himself. Jason's approval gates implementation on the same draft PR. Catalog submission waits for the next authorized update after the current review is accepted.
