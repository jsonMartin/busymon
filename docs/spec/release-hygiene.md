# BusyMon v1.1 release hygiene

Make a failed BusyMon setup diagnosable from the Mac and describe the dial and buttons where users discover the app. Keep the catalog install and update path established for the current submission. [BUSY-17 (release hygiene, doctor and controls)](https://linear.app/jsonmartin/issue/BUSY-17/busymon-v11-release-hygiene-ci-on-every-pr-a-doctor-setup-check-a)

## CI ownership

[BUSY-6 (repo hygiene)](https://linear.app/jsonmartin/issue/BUSY-6/busymon-repo-hygiene-sweep-tests-ci-dependencies) owns CI on every PR into `develop` through [PR #2 (repo hygiene)](https://github.com/jsonMartin/busymon/pull/2). At `956463b86632303da254bb95f6934367aae6a12d`, its workflow targets `develop` and runs `cargo test --locked`, `cargo clippy --locked --all-targets -- -D warnings` and `bun test`. The repo hygiene PR still needs `bun run build` from `bar/` and `bash tools/test-install.sh` from the repo root on Apple Silicon macOS 15 or newer, with a real companion build. Verify all five commands ran on a PR into `develop` before claiming CI coverage. [Workflow at the checked head](https://github.com/jsonMartin/busymon/blob/956463b86632303da254bb95f6934367aae6a12d/.github/workflows/hygiene.yml)

BUSY-17 (release hygiene, doctor and controls) owns doctor and the next catalog controls check. If PR #2 (repo hygiene) is dropped, bring the CI requirement back to Jason for a scope decision. CI workflow changes are 🔴 and Jason merges them himself.

## Setup diagnosis

Run `busymon-companion doctor` from the installed executable, on `PATH` or by full path. Dispatch before starting the sampler or the USB listener. Bare invocation and `--synthetic` keep their current behavior. Doctor reads local state and makes bounded GET requests over the verified USB interface. It requires no elevated privileges and makes no changes to the Mac or Bar. Bar app installation and updates use the [BUSY Bar Apps Catalog](https://apps.busy.app/). Building and uploading a development package remains in [CONTRIBUTING.md](../../CONTRIBUTING.md).

Print one verdict per check with an evidence line and a next step for each failure or unknown. Use `FAIL` for confirmed problems, `UNKNOWN` for inconclusive checks and `PASS` for verified checks. Use exit 1 for a confirmed failure, 2 when there is an unresolved check and no failure, and 0 when all applicable checks pass. A missing automatic start configuration is informational because `--no-autostart` and a manual Cargo install are supported.

| Check | Evidence and verdict | Next step |
| --- | --- | --- |
| Companion and LaunchAgent | Confirm the invoked executable. Read the per-user plist at `~/Library/LaunchAgents/io.github.jsonmartin.busymon-companion.plist` for its configured executable and use `launchctl print gui/$(id -u)/io.github.jsonmartin.busymon-companion` for job state. A configured job with a missing target, or one confirmed unloaded or stopped, fails. A missing plist and job means automatic start is off. Report a manual listener when the same user's listening process on `10.0.4.21:47210` can be matched to the invoked executable. Otherwise explain that manual operation is unverified. An unavailable GUI domain or unreadable job state is unknown. | Start the installed executable by its printed path for manual use. To repair configured automatic start, rerun the companion installer with the original prefix. If the GUI domain is unavailable, retry in the installed user's logged-in Mac session. |
| USB link | Reuse `local_link()` and `verify_bar()` from [usb.rs](../../companion/src/usb.rs). They check the active `10.0.4.21/24` interface, the Bar's `usb` transport at `10.0.4.20` and the matching MAC. Explicit absence or mismatch fails. An OS query that cannot establish interface state, or a firmware reply that cannot be interpreted, leaves the relevant verdict unknown. Keep the existing interface binding, direct connection and response limits. | Connect the Bar with a USB data cable. If the interface is up but the Bar does not answer, reseat the cable and rerun. For ambiguous interfaces, disconnect any competing adapter and rerun. |
| Bar app installation | After USB verification, use firmware's documented `GET /api/apps/list`. Match `io.github.jsonmartin.busymon` in `apps`. A valid, complete list without that ID fails. An unsupported, unavailable, truncated or malformed reply is unknown, including when USB has failed. Bound the larger inventory response separately from the small USB identity replies. | Install BusyMon from the catalog if it is absent. For an unknown result, check the Bar's Apps mode or the Apps tab at `http://10.0.4.20` once USB is reachable. |
| Version compatibility | Show the companion build version, installed Bar app version and its minimum HTTP API version. Read `api_semver` from firmware's documented `GET /api/version` and compare it as a version with the app's `api_version`. An older firmware API fails. For the Mac-to-Bar feed, use the verified contract for the known Bar builds and the companion's `/v2` feed. The candidate release and catalog `1.0.0` can be marked compatible when verified for that feed. Report an unknown app build or ambiguous active companion build as unknown. The Mac binary, Bar package and firmware have independent version numbers. | Update firmware when its API is too old. For a confirmed feed mismatch, update the Bar app from the catalog and the companion through its setup instructions. If the pair is unknown, open BusyMon and confirm fresh live readings. |
| Firewall and inbound reachability | Use the read-only `socketfilterfw` queries for global state, block-all and the rule for the executable that actually serves the feed. An enabled firewall with a confirmed block on that executable fails. An explicit allow rule or disabled firewall establishes policy only. A read-only socket snapshot can prove reachability when it shows an established TCP connection on the companion's `10.0.4.21:47210` listener from `10.0.4.20`. Report unknown when there is no inbound evidence. A Mac-to-Bar reply or local listen socket only verifies one part of the path. | For a confirmed block, allow incoming connections for that companion in System Settings → Network → Firewall → Options. If block-all is enabled, review that option there as well. For unknown reachability, open BusyMon with the companion running and check that fresh live readings replace DEMO or NO MAC. |

The connected Bar documented the app inventory and version endpoints in its own `/openapi.yaml`. Firmware `1.5.1` returned `{"api_semver":"27.16.0"}` and listed BusyMon `1.0.1` with minimum API `27.12.0`. This proves that the endpoints and fields are available on that firmware. A supported-firmware fallback uses the USB Apps tab and live readings as manual checks. [BUSY HTTP API and versioned reference](https://docs.busy.app/bar/dev/http-api)

## Controls in the next catalog update

After the current catalog submission is accepted, verify the `controls` block in the next catalog update against the app build at that update's `sourcecode.location.commit_sha`. The current v1.0.0 entry in [PR #429 (BusyMon catalog submission)](https://github.com/busy-app/busy-apps-catalog/pull/429) already has all four fields at `16cbba428193834a984ca3df7a65dfea9bf512fa`. Carry the fields forward and update their text only where the next build warrants it. Keep the frozen entry and submission out of this work.

The [catalog manifest schema](https://github.com/busy-app/busy-apps-catalog/blob/main/schema/catalog-manifest.schema.json) accepts strings for `start`, `encoder`, `ok` and `back` under `controls`. The mapping below comes from the [input handler](../../bar/src/main.ts) and [user controls guide](../configuration.md#controls).

```yaml
controls:
  start: While readings are showing, press Start to toggle automatic page rotation. BusyMon remembers the choice.
  encoder: Turn the dial to switch pages. While ROTATE ON is showing, turn clockwise for a longer interval or counterclockwise for a shorter one.
  ok: Press OK to switch between DEMO and NO MAC.
  back: Press Back to exit BusyMon. It reopens on the same page.
```

## Acceptance proof

1. Exercise the real command through one focused fixture test, `cargo test --manifest-path companion/Cargo.toml --locked doctor`. Feed captured, redacted macOS job and firewall output plus firmware JSON into the check code. Assert the verdict, actionable text and exit status for these inputs.

   | Fixture | Expected proof |
   | --- | --- |
   | Configured and running job, matching USB identity, known compatible app with `api_version: 27.12.0`, firmware with `api_semver: 27.16.0`, positive inbound evidence | Applicable checks pass and exit 0. |
   | Configured job's executable is absent, or the job is stopped | Agent fails with the original-prefix repair. |
   | Plist and job absent, with a verified same-user manual listener | Automatic start is informational. The manual launch gets no failure or reinstall instruction. |
   | No USB link, then a separate mismatched-MAC case | USB fails. Dependent Bar app and version results are unknown. No inventory request is sent in either case. |
   | `{"apps":[]}`, then an unsupported or malformed inventory reply | Only the valid empty list proves the app missing. The other replies direct the user to confirm it manually. |
   | Known app requiring `27.12.0` paired with `27.11.0`, then an unverified app build paired with `27.16.0` | The first fails with a firmware update instruction. Feed compatibility is unknown in the second. |
   | Firewall explicitly blocks the serving executable, then a separate permitted executable without inbound evidence | The block fails with the precise Firewall Options step. Reachability is unknown in the second and produces exit 2 if the other checks pass. |

2. On an Apple Silicon Mac and a physical USB Bar, run the installed command with the LaunchAgent running, then with the companion intentionally launched by hand. Verify the app inventory and API minimum against the real device, unplug USB to verify the failure, and confirm fresh readings on the Bar after reconnecting. On a test Mac, verify the per-app firewall block and allow outcomes and restore the starting rule. Capture the exact command output, including any unknowns, and confirm doctor performs no writes or service changes.
3. At the next authorized catalog update, run `python -m tools.validate_manifest applications/io.github.jsonmartin.busymon/manifest.yml` from the catalog checkout. Check the candidate build's Start toggle, dial page and interval actions, OK between DEMO and NO MAC, and Back/reopen page on the Bar. The existing Bun input fixtures cover those behaviors at the spec base.

## 🚦 Owner decision

🚦 Risk: 🟡 Med (the command name and diagnostic output become part of user setup).

| Choice | Impact |
| --- | --- |
| **A. Approve `busymon-companion doctor`** | The current installer, custom prefixes, Cargo installs and the planned packaged companion all use the existing executable. Unknowns point to manual confirmation without claiming a fault. |
| B. Require `busymon doctor` | A shorter name requires a new executable or alias and corresponding install, update and uninstall behavior. That expands the packaging work before users can run doctor. |

Recommend A because it gives users one setup check on the binary they already install. Jason's approval gates implementation on the same draft PR. Catalog submission waits for the next authorized update after the current review is accepted.
