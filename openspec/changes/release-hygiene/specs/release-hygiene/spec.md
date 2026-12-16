## ADDED Requirements

### Requirement: Prebuilt installer check on develop PRs

PRs into `develop` SHALL run the prebuilt installer self-check once it is available.

#### Scenario: Complete installer workflow coverage

- **WHEN** a PR targets `develop` after the prebuilt installer is integrated
- **THEN** Run `bash tools/test-prebuilt-install.sh` on Apple Silicon macOS 15 or newer alongside the source installer self-check.

### Requirement: Controls in the next catalog update

After the current submission is accepted, the next catalog update SHALL verify its `controls` block against the app build pinned at `sourcecode.location.commit_sha`. The frozen v1.0.0 entry remains untouched.

#### Scenario: Prepare the next controls entry

- **WHEN** a new catalog update is prepared
- **THEN** Carry forward all four fields, adjusting the text where the next build warrants it. The next catalog update requires a separate new PR, a new pinned source commit, a higher `version` in `bar/src/appmeta/manifest.json`, and the changelog for that version. Keep the frozen v1.0.0 entry and submission untouched.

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
