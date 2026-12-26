# Releasing BusyMon

A release ships in three places: the `main` branch with a version tag, a GitHub release, and the BUSY Bar Apps Catalog. The catalog is the only way Bar users get the new app, so a release is not done until the catalog update is merged.

Work happens on `develop`. A release is a PR from a release branch into `main`, and `main` is synced back into `develop` afterwards.

## 1. Prepare the release branch

- [ ] Raise `version` in `bar/src/appmeta/manifest.json`. The catalog rejects a version that is not higher than the published one, and it rejects suffixes such as `-beta`.
- [ ] Check `api_version` in the same file. It must not be newer than the API of the latest release firmware, which the Bar reports as `api_semver` at `http://10.0.4.20/api/version` over USB.

## 2. Refresh the media

Do this whenever the screens changed in the release.

- [ ] Recapture `bar/screenshots/*.png` (72 x 16 PNG) from a BUSY Bar or the official BUSY Bar Emulator. The catalog accepts nothing else.
- [ ] Look at every screenshot against the release's default settings. A screenshot that shows a non-default setting needs a caption that says so.
- [ ] Regenerate the enlarged copies in `docs/media/screens`. The command is in [the media README](media/README.md).
- [ ] Run `tools/render-hero.sh` to redraw the README hero from `bar/screenshots/1.png`.
- [ ] Update the README and docs captions and alt text for every image that changed.

## 3. Pass the release gate on the exact commit

Run every check on the PR's head commit. A later push, even a docs-only one, needs the checks again.

- [ ] In `bar/`: `bun run typecheck` and `bun test`.
- [ ] In `companion/`: `cargo test --locked` and `cargo clippy --locked --all-targets -- -D warnings`.
- [ ] From the top folder: `bash tools/test-install.sh`.
- [ ] From the top folder: `bash tools/test-prebuilt-install.sh`.
- [ ] From the top folder: `bash tools/test-release-companion.sh`.
- [ ] A deep review of the whole diff since the previous tag, on top of the per-PR reviews.

## 4. Pre-release device test

Use the exact release candidate on a physical Bar and an Apple Silicon test Mac. Record the candidate SHA, firmware and API versions, commands and exit codes. The host operator runs the commands. The owner operates the dial and buttons and confirms what the Bar displays and plays.

- [ ] Save the previous release's settings with `bun tools/settings.ts get`. On the test Mac, install the companion through the public path with `curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/<sha>/install.sh | bash -s -- --ref <sha>`. Confirm the login item is running. Upgrade the Bar app in place, save its settings again, and compare the existing values. Confirm that alerts default to off and live readings resume.
- [ ] With BusyMon showing live readings over USB, run `busymon-companion doctor`. Check that it verifies the USB interface and matches the Bar's MAC address. Unplug USB and confirm doctor reports the link failure. Reconnect and confirm verification passes and fresh readings resume. Also verify doctor with a manually started companion on the test Mac, running one companion at a time.
- [ ] Check Start, the dial, OK and Back against the catalog controls for this build. Run a full DEMO cycle with the RAM pressure history slot beside plain RAM. Confirm that the gray RAM-use shell and the colored pressure core vary independently and older columns retain their colors. Reconnect and confirm live readings resume.
- [ ] Verify alert timers and cue timing on real firmware with a scripted USB feed. Step the Bar's wall clock forward and backward in separate runs while polling and while a cue is active. Confirm that polling continues, alerts follow the sample cursors, and the LED and chime clear on schedule. Measure cue timing with the host's elapsed clock and restore the Bar's clock after the test.
- [ ] Hold a single-tile cue's draw acknowledgement past the SDK's three-second timeout. In a separate run, delay the replacement widget's pixels. Loading can appear if the replacement reaches the screen after the five-second cue timeout, even when the cue acknowledgement arrives within three seconds. Record any Loading between cue expiry and widget restoration, and whether short Back waits for the held draw. Emulator firmware `1.5.1` kept the draw pending after the SDK's abort threw, so confirm how the target firmware behaves.
- [ ] Replay a qualifying CPU crossing with CPU absent from every page and a critical-memory crossing. Check that the front LED cue appears once, the chime sounds once when selected at the Bar's current volume, and the normal page resumes. Verify the [exit criteria](../openspec/specs/threshold-alerts/spec.md#scenario-physical-cue-and-hardware-exits) for short Back, long Back, a mode switch and web Stop. Record the confirming cursor, cue latency, cue counts, volume and a short video with audio.
- [ ] Run the [alert display cleanup check](../openspec/specs/threshold-alerts/spec.md#scenario-clear-after-cue-expiry) on the physical Bar. Confirm that cleanup succeeds with no BusyMon elements and preserves another client's display.

## 5. Ship

- [ ] Squash-merge the release PR into `main` after the owner's approval.
- [ ] Tag the merge commit `vX.Y.Z` and publish a GitHub release with user-facing notes. Keep unannounced work out of the notes.
- [ ] Verify the release: run the README one-liner and the `--ref vX.Y.Z` form. `~/.local/.crates.toml` must record the tag, and the Bar must show live readings.

## 6. Update the catalog

Open a pull request to [busy-app/busy-apps-catalog](https://github.com/busy-app/busy-apps-catalog) from your fork. It may change only `applications/io.github.jsonmartin.busymon/manifest.yml`.

- [ ] Set `commit_sha` to the full 40-character SHA of the release commit.
- [ ] Replace `changelog` with what is new for Bar users, 10 to 4000 characters.
- [ ] Reread `description` and `short_description` against the release. The catalog refreshes them, and the screenshots, only when a new version publishes.
- [ ] Run `python -m tools.validate_manifest applications/io.github.jsonmartin.busymon/manifest.yml` in the catalog repository.
- [ ] Title the PR `Update BusyMon to X.Y.Z`, fill in the template and tick the authorship box.
- [ ] Wait for the catalog checks and a moderator's approval. The update reaches Bars after the merge.

## 7. Sync `develop`

- [ ] Open a PR that merges `main` into `develop`, so the next release starts from the shipped code.

# Releasing the prebuilt Mac companion

The companion ships separately from the Bar app, under `companion-vX.Y.Z` tags, as a signed and notarized download. Each release has two assets: `busymon-companion-vX.Y.Z-macos-arm64.zip`, which holds only the `busymon-companion` executable, and its `.sha256` file. The installer checks both, then the Developer ID signature, the Team ID pinned in `install.sh`, notarization, and the version signed into the binary.

The public installer keeps building from source until a signed release has passed acceptance. Making the download the default is a separate reviewed change that pins the accepted tag.

Signing runs on the maintainer's Mac from the login keychain. No signing key or notarization credential goes into Git or GitHub.

## Apple setup, once per Mac

1. Confirm that the Apple Developer Program membership of the pinned Team is active.
2. Confirm that the login keychain has a Developer ID Application certificate with its private key. `security find-identity -v -p codesigning` lists it as `Developer ID Application: <name> (<Team ID>)`. If it is missing, the Account Holder creates one in Xcode > Settings > Accounts > Manage Certificates, or under Certificates, Identifiers & Profiles on the Apple Developer site.
3. Save notarization credentials in the keychain as a profile named `busymon-notary`. With an App Store Connect API key (Users and Access > Integrations > Team Keys, Developer role), run `xcrun notarytool store-credentials busymon-notary --key <AuthKey_ID.p8> --key-id <key ID> --issuer <issuer ID>`, then move the `.p8` file to the Trash. Alternatively, run `xcrun notarytool store-credentials busymon-notary --apple-id <Apple ID> --team-id <Team ID>` and enter an app-specific password.

## Cut a release

Each numbered step needs the owner's approval.

1. **Tag.** Set `version` in `companion/Cargo.toml` and run `cargo update --workspace --manifest-path companion/Cargo.toml`, which records the new version in `Cargo.lock` without changing dependencies. Commit both files, merge the release into `main`, then tag that commit `companion-vX.Y.Z` and push the tag.
2. **Build, sign and notarize.** In a fresh clone with the tag checked out, run:

   ```sh
   BUSYMON_SIGNING_IDENTITY='Developer ID Application' BUSYMON_TEAM_ID=<pinned Team ID> \
     BUSYMON_NOTARY_PROFILE=busymon-notary tools/release-companion.sh companion-vX.Y.Z <full commit SHA>
   ```

   The script refuses a tag that is not at the given SHA, a checkout that is not at the tag or not clean, and a Team ID that differs from the installer's pin. It builds with `--locked` for macOS 15, with build paths remapped, and stops if any of your paths remain in the binary. It signs with Hardened Runtime and a secure timestamp, then zips the binary with `ditto`. It checks the signed executable extracted from the ZIP against the installer's size limit and signing requirement, submits the ZIP to Apple and waits for the result, then checks Apple's ticket for that executable. The assets, the notary log and `release-record.txt` land in `companion/target/companion-release/<tag>/` only when every check passes. A failed run leaves its work in a `.staging.*` folder beside it. To rehearse without an Apple account, set `BUSYMON_SIGNING_IDENTITY=-`. That signs ad hoc, skips notarization and names the folder and assets `-adhoc-rehearsal`, which the installer never downloads.
3. **Stage a draft.** Run `gh release create companion-vX.Y.Z --draft --verify-tag <zip> <zip>.sha256`. The notes give the commit SHA, `macOS arm64`, the ZIP's SHA-256 and the notary submission ID from `release-record.txt`.
4. **Accept the exact draft assets.** In an empty folder, download them with `gh release download companion-vX.Y.Z`. Record the tag's commit with `gh api repos/jsonMartin/busymon/commits/companion-vX.Y.Z --jq .sha > accepted-commit.txt`; it must be the commit you signed in step 2. Record both asset IDs and digests with `gh release view companion-vX.Y.Z --json assets --jq '.assets[] | [.name, .id, .digest] | @tsv' > accepted-assets.tsv`. The file must have exactly two rows, for the ZIP and its `.sha256`, each with an ID and a `sha256:` digest, and each digest must equal `shasum -a 256` of the downloaded file. Test those bytes on a clean macOS 15 Apple Silicon Mac with Gatekeeper on, and with a USB-connected Bar. The acceptance requirement is in `openspec/changes/prebuilt-companion`. Keep both records unchanged from here on.
5. **Publish.** Capture the current state into new files, never over the step 4 records: `gh api repos/jsonMartin/busymon/commits/companion-vX.Y.Z --jq .sha > publish-commit.txt` and `gh release view companion-vX.Y.Z --json assets --jq '.assets[] | [.name, .id, .digest] | @tsv' > publish-assets.tsv`. Then `diff accepted-commit.txt publish-commit.txt` and `diff accepted-assets.tsv publish-assets.tsv` must both print nothing. Together they compare the tag commit, both asset IDs and both digests. An upload of identical bytes still gets a new asset ID. Any difference blocks publication and voids the acceptance. If everything matches, run `gh release edit companion-vX.Y.Z --draft=false`. To correct published bytes, cut a new tag.

## Why a ZIP, and why no entitlements

- A bare executable has no bundle, so the version is signed into its `__TEXT,__info_plist` section. Neither a bare executable nor a ZIP can hold a stapled ticket. macOS asks Apple's ticket service about the executable the first time it checks it, which is the online check that `codesign --check-notarization` makes in the installer. A `.pkg` installer would need a second certificate (Developer ID Installer) and an administrator password, and BusyMon installs per user.
- `spctl --assess --type execute` assesses app bundles, so it is no test for a command-line tool. Use the installer's `codesign` requirement instead.
- The companion needs no Hardened Runtime exceptions. It uses no JIT and no DYLD environment variables, and it loads only system libraries. Its native sampling test passes when the test binary is signed with Hardened Runtime and no entitlements.
