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
- [ ] A deep review of the whole diff since the previous tag, on top of the per-PR reviews.
- [ ] Upgrade a physical Bar in place. Save its settings with `bun tools/settings.ts get` before and after, and check that they match and that live readings resume.
- [ ] Run the [alert display cleanup check](../openspec/specs/threshold-alerts/spec.md#scenario-clear-after-cue-expiry) on the physical Bar. Confirm that cleanup succeeds with no BusyMon elements and preserves another client's display.
- [ ] Install the companion on a Mac through the public path, pinned to the head commit: `curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/<sha>/install.sh | bash -s -- --ref <sha>`. The login item must come back running and the Bar must show live readings.

## 4. Ship

- [ ] Squash-merge the release PR into `main` after the owner's approval.
- [ ] Tag the merge commit `vX.Y.Z` and publish a GitHub release with user-facing notes. Keep unannounced work out of the notes.
- [ ] Verify the release: run the README one-liner and the `--ref vX.Y.Z` form. `~/.local/.crates.toml` must record the tag, and the Bar must show live readings.

## 5. Update the catalog

Open a pull request to [busy-app/busy-apps-catalog](https://github.com/busy-app/busy-apps-catalog) from your fork. It may change only `applications/io.github.jsonmartin.busymon/manifest.yml`.

- [ ] Set `commit_sha` to the full 40-character SHA of the release commit.
- [ ] Replace `changelog` with what is new for Bar users, 10 to 4000 characters.
- [ ] Reread `description` and `short_description` against the release. The catalog refreshes them, and the screenshots, only when a new version publishes.
- [ ] Run `python -m tools.validate_manifest applications/io.github.jsonmartin.busymon/manifest.yml` in the catalog repository.
- [ ] Title the PR `Update BusyMon to X.Y.Z`, fill in the template and tick the authorship box.
- [ ] Wait for the catalog checks and a moderator's approval. The update reaches Bars after the merge.

## 6. Sync `develop`

- [ ] Open a PR that merges `main` into `develop`, so the next release starts from the shipped code.
