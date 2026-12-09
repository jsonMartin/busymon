## ADDED Requirements

### Requirement: Versioned Apple Silicon release

The release SHALL provide a signed, notarized Apple Silicon companion for macOS 15 or newer. Installation and updates on the prebuilt path use tools included with macOS.

#### Scenario: Define and package the release

- **WHEN** a companion release is prepared
- **THEN** Use the existing `companion-vX.Y.Z` tag namespace. The prebuilt minimum is Apple Silicon on macOS 15. The current public setup gives no macOS minimum. Keep the explicit source path available on older Apple Silicon macOS versions where it works today. The release tag, the package version in `companion/Cargo.toml`, signed `CFBundleShortVersionString` and the binary's `--version` output must agree. Embed the version in `__TEXT,__info_plist` before signing so the installer can read it through the code-signing requirement without executing the candidate. `busymon-companion --version` prints `busymon-companion X.Y.Z` and exits before starting the sampler or listener.

#### Scenario: Publish the exact asset pair

- **WHEN** the prebuilt package is attached to an exact tag
- **THEN** The release SHALL contain only one companion ZIP for macOS arm64, with its SHA-256 sidecar:

  - `busymon-companion-vX.Y.Z-macos-arm64.zip` — One top-level entry named `busymon-companion`, a signed, thin arm64 Mach-O executable.
  - `busymon-companion-vX.Y.Z-macos-arm64.zip.sha256` — One line with the lowercase SHA-256 digest of the published ZIP, two spaces and the exact ZIP basename.

#### Scenario: Matching release versions

- **WHEN** the tag and binary are prepared
- **THEN** the Cargo version, tag, signed embedded version and standalone `--version` agree. The version command exits before the sampler or listener starts.

#### Scenario: Tagged build and signing

- **WHEN** a tagged build is signed locally and the draft assets are verified
- **THEN** `git rev-parse "$tag^{commit}"` matches the expected source SHA. Record the locked build command above, `file -b "$candidate"` reporting a thin arm64 Mach-O executable, and `codesign -dvvv "$candidate"` showing the expected identifier, Developer ID Application, Team ID, runtime flag and secure timestamp. Record the `notarytool` submission ID and `Accepted` status, `shasum -a 256 "$zip"` matching the sidecar, and exit 0 from the installer verification command.

### Requirement: Local build, signing and release integrity

Release preparation SHALL bind the signed ZIP to the expected tag commit and separate tag creation, local preparation, draft staging and publication.

#### Scenario: Build from the approved source commit

- **WHEN** a local build is prepared
- **THEN** Tag creation and release preparation are separate gated steps. Use a local Apple Silicon Mac. Resolve `refs/tags/$tag^{commit}` and build the expected companion source SHA from a clean checkout. Reject a missing tag, mismatched SHA or version, or a tag outside the companion namespace. Build with `MACOSX_DEPLOYMENT_TARGET=15.0 cargo build --manifest-path companion/Cargo.toml --release --locked --target aarch64-apple-darwin`. Check the Mach-O architecture and compiled and embedded versions. Record the source SHA and SHA-256 of the unsigned executable.

#### Scenario: Sign and notarize the local build

- **WHEN** the recorded unsigned executable is ready
- **THEN** Sign only the local build after checking its recorded digest. Use a local developer Mac keychain, selecting the Developer ID Application signing identity with `BUSYMON_SIGNING_IDENTITY` and the expected Apple Team with `BUSYMON_TEAM_ID`. Sign with the identifier `io.github.jsonmartin.busymon-companion`, Hardened Runtime and a secure timestamp. Confirm the signer and embedded version. Build the ZIP with `ditto`, check the archive shape and size limits, and submit with `xcrun notarytool submit "$zip" --keychain-profile "$BUSYMON_NOTARY_PROFILE" --wait`. Require `Accepted`, review the notary log and verify a positive ticket for the extracted binary. Keep the accepted ZIP unchanged and generate its SHA-256 sidecar.

#### Scenario: Bind the draft and publication to the tested assets

- **WHEN** the accepted release is staged or about to publish
- **THEN** Staging a draft release is a separate gated step. Stage only the verified pair. The release notes link the tagged source and record commit SHA, architecture, ZIP SHA-256 and notary submission ID. Keep the release in draft until acceptance records both downloaded asset IDs and SHA-256 digests. Publication is a separate gated step. Before publishing, re-resolve the tag to the expected source SHA and compare both current draft assets with the tested IDs and digests. A mismatch blocks publication and invalidates the acceptance evidence. Confirm both assets are public at that exact tag before advancing the documented default installer. Use a new tag when correcting published bytes.

#### Scenario: Keep signing inputs local

- **WHEN** local release preparation needs signing credentials
- **THEN** Signing inputs SHALL come from local configuration or environment variables. The expected Team ID for signing must match the installer's public pin. Private keys and stored notarization credentials stay in the local keychain. Certificate names, signing identities, credentials and keys stay out of Git. Stop preparation if keychain access or notarization needs interactive authentication. The signed binary and checksum are release artifacts.

#### Scenario: Release rejection

- **WHEN** release input, signing or post-acceptance checks fail
- **THEN** A tag/version mismatch, substituted local build, missing signing inputs or failed notarization produces no publishable release. A changed tag or draft asset after acceptance blocks publication. On the first release, the existing source install remains available and stays documented if preparation fails. On later releases, the default still selects the previous published companion tag.

### Requirement: Exact-tag installer and archive validation

The installer SHALL validate the selected release and archive before using the candidate.

#### Scenario: Select release and entry point

- **WHEN** the install runs for a chosen source or release
- **THEN** Keep `install.sh` and the `companion/install.sh` forwarding entry point, including the guard against a truncated script piped into Bash. Validate the prefix as today and require Darwin, a native arm64 shell and a non-root user. Apply the macOS 15 or newer gate to prebuilt installation only. The source build and uninstall retain their existing platform checks. Default to the specific published companion tag pinned in the reviewed installer. `--ref companion-vX.Y.Z` selects an exact published release, with `refs/tags/` accepted as a tag prefix. Reject branch names, commit SHAs and prerelease tags on this path. Advance the default only after both assets are publicly available. This also keeps the repo-wide latest-release selection from mixing companion and Bar releases.

#### Scenario: Bound and check downloaded assets

- **WHEN** the installer downloads the release pair
- **THEN** Download both exact assets from `https://github.com/jsonMartin/busymon/releases/download/<tag>/` over HTTPS, including HTTPS redirects, into a private temporary directory. Limit the ZIP download to 17 MiB and the sidecar to 256 bytes. Require the single expected checksum record and verify the digest before reading the ZIP. Require exactly one regular-file entry named `busymon-companion`. Stream that entry into a new private regular file without unpacking archive paths and abort if actual output exceeds 16 MiB. Require a thin arm64 Mach-O executable. The checksum detects corruption and mix-ups. The signature is the publisher and version check.

#### Scenario: Select an explicit tag

- **WHEN** an exact `companion-vX.Y.Z` tag is supplied on the prebuilt path
- **THEN** accept the literal tag or its `refs/tags/` form. Reject branch names, SHAs and prereleases on the prebuilt path.

#### Scenario: Validate the archive

- **WHEN** the two assets are downloaded
- **THEN** require the canonical checksum record and a digest match before opening the archive. Stream its one exact regular-file entry within the output cap.

### Requirement: Pinned publisher and signed version verification

Before executing the candidate or changing a live file, the installer SHALL require `/usr/bin/codesign --verify --strict --check-notarization -R "=$requirement" "$candidate"` to succeed. The requirement SHALL use the hardcoded public Apple Team ID.

#### Scenario: Verify publisher, ticket and version

- **WHEN** the candidate is ready for signature verification
- **THEN** Build the requirement with the hardcoded public Apple Team ID and stable signing identifier `io.github.jsonmartin.busymon-companion`. Require an Apple-issued Developer ID Application certificate, `notarized`, and signed `info[CFBundleShortVersionString]` matching the requested tag. Keep `--check-notarization` for the online revocation check. A cached positive ticket may satisfy the OS check. Fail if macOS cannot establish a positive ticket. Keep Gatekeeper and quarantine policy enabled. Reserve `--version` for post-verification reporting and smoke tests. A missing or invalid Team ID pin SHALL fail before downloading or invoking the candidate.

#### Scenario: Matching prebuilt companion

- **WHEN** the candidate meets the pinned Team ID, stable identity, signed version and ticket requirement
- **THEN** the verifier accepts it before any install action.

#### Scenario: Invalid identity or missing pin

- **WHEN** the verified signature belongs to a different Team, the candidate is unsigned, or the compiled-in Team ID is a placeholder
- **THEN** reject before executing or changing live state. A placeholder fails even before download.

#### Scenario: Installer rejection

- **WHEN** incomplete, malformed or substituted assets are supplied
- **THEN** Exercise an unavailable or truncated download, mismatching sidecar, duplicate expected filename, a symlink entry, and output over 16 MiB. Separately exercise a non-arm64 executable, a signed and notarized wrong-signer build, a correctly signed build without a ticket, an unreachable uncached ticket, and a validly signed and notarized older version. Use a matching checksum for the substituted ZIP cases. Each fails with a specific error, zero candidate executions and compiler calls, and unchanged prior binary, plist and running job.

### Requirement: Per-user installation, rollback and source compatibility

Installation SHALL preserve the per-user prefix and LaunchAgent lifecycle and protect the prior installation.

#### Scenario: Activate verified bytes with rollback

- **WHEN** a verified prebuilt candidate is ready to install
- **THEN** Complete validation before stopping the prior LaunchAgent or touching live files. Stage the verified bytes beside `<prefix>/bin/busymon-companion` and replace it by atomic rename. Serialize changes to the per-user LaunchAgent across install and uninstall. For automatic start, check that the expected target reaches and maintains running state over a bounded startup check after `bootstrap`. A loaded job that exits or repeatedly restarts fails. If applying the install or reaching the requested launch state fails, restore the previous binary, plist and loaded state where applicable and report any restoration failure. Clean up temporary files on success or failure.

#### Scenario: Preserve per-user lifecycle

- **WHEN** the installer is run for a selected prefix
- **THEN** The default prefix remains `~/.local`. The LaunchAgent remains `io.github.jsonmartin.busymon-companion` in `~/Library/LaunchAgents`, with the selected binary as `ProgramArguments[0]`, `RunAtLoad` and `KeepAlive`. Preserve the `BUSYMON_LAUNCH_AGENTS_DIR` test override and its write-without-loading behavior. Resolve the install location before comparing the selected prefix with `ProgramArguments[0]`, including equivalent paths to the same directory. `--no-autostart` removes the managed plist and unloads its job only if the plist points to the selected binary. `--uninstall --prefix DIR` unloads and removes the matching agent and removes the selected binary without downloading anything or requiring Cargo, including when upgrading from or removing an older Cargo-installed copy. Leave legacy Cargo bookkeeping and the Rust toolchain alone. `--dry-run` shows the selected tag and planned file and service actions without network requests, toolchain activity, file writes or `launchctl` calls. Repeating an install or uninstall is safe.

#### Scenario: Preserve explicit source installation

- **WHEN** an install fails or a user explicitly builds a source checkout
- **THEN** Failed downloads, malformed archives, failed verification and version mismatches exit nonzero and identify the failed step and selected tag. The same command can be retried after the error is resolved. The default path has no compiler fallback. Building from source requires `./install.sh --from-source` in an explicit checkout and uses the same local install and uninstall lifecycle. Update CONTRIBUTING.md with Rust 1.88 or newer and Apple command line tools as prerequisites, and instructions for checking out a source tag or commit before running the flag. A Git SHA pin on the former standalone installer becomes a checkout-and-build operation. Update the public companion instructions to describe binary installation when the release is available.

#### Scenario: Clean install, reinstall and removal

- **WHEN** the prebuilt package is installed and removed on a clean Apple Silicon Mac
- **THEN** `command -v cargo` and `xcode-select -p` both fail. Run the installer twice with a temporary absolute `--prefix` containing a space. Record `"$prefix/bin/busymon-companion" --version`, `plutil -lint "$plist"`, and `launchctl print "gui/$(id -u)/io.github.jsonmartin.busymon-companion"` showing `state = running` and the expected executable. Uninstall twice while the first job is still loaded. In a separate install, verify that `--no-autostart` unloads the job and leaves the binary runnable. Confirm the binary and matching plist are absent and `launchctl print` finds no job.

#### Scenario: Upgrade and remove a legacy install

- **WHEN** the prefix has a distinct older Cargo installation
- **THEN** Use the current Cargo-based installer to create a distinct older binary and loaded job in the test prefix. Make Cargo unavailable and upgrade with the signed ZIP. Record old and new digests, the running replacement and its version. Restore the legacy fixture and uninstall while its job is loaded using an equivalent prefix such as `DIR/.`. The legacy job, plist and binary are removed. A genuinely different prefix leaves the legacy job intact.

#### Scenario: Lifecycle safety

- **WHEN** dry-run, a different prefix, or an explicit source install is exercised
- **THEN** Confirm that `--dry-run` and `--dry-run --uninstall` leave file digests and LaunchAgent state unchanged and contact neither GitHub nor Apple. An uninstall under a different prefix leaves the existing agent intact. Run one explicit `--from-source` install with the documented prerequisites, then remove it with Cargo unavailable. Repeat source install and uninstall on one earlier Apple Silicon macOS version where the current installer first passes, and verify the prebuilt install there exits with the macOS 15 requirement before downloading or modifying anything.

#### Scenario: Rollback

- **WHEN** loading fails or the replacement does not stay running
- **THEN** Test with distinct old and new executables. Force `bootstrap` to fail, then separately let `bootstrap` succeed and the new job exit or restart. Both failures restore the prior binary digest, plist and running job.

### Requirement: Exact-artifact acceptance and catalog boundary

The release SHALL prove the exact draft assets from a clean Apple Silicon VM on macOS 15 with a GUI login before publication. The Bar app SHALL install and update exclusively through the BUSY Bar Apps Catalog. Building and uploading a development Bar package stays in CONTRIBUTING.md.

#### Scenario: Record exact draft evidence

- **WHEN** the clean-VM acceptance tests run
- **THEN** Obtain both files from the draft release outside the installer and supply those exact bytes at the test harness's download boundary. Record both draft asset IDs and digests. Exercise the public download after publication and before switching the documented default. Keep Gatekeeper enabled. Restore a fresh VM snapshot for the quarantined Terminal first launch and separately for the unreachable-ticket test, before any verification can warm the cache.

  Record the full tag commit, VM macOS version and `uname -m`, the exact commands and exit statuses, the asset digest and the following outputs. Keep this evidence with the implementation PR and its tracker issue.

#### Scenario: Live USB smoke check

- **WHEN** the exact draft ZIP is tested before publication with a physical USB Bar
- **THEN** Before publication, install the exact draft ZIP and run the catalog-installed BusyMon on a USB-connected Bar. Use an Apple Silicon Mac with the Bar attached if the VM cannot do USB. Record the asset SHA-256, Bar and companion versions, and the Bar leaving DEMO and continuing to show fresh changing samples from that companion.

#### Scenario: Clean VM with Gatekeeper enabled

- **WHEN** the draft installer is exercised on the clean VM
- **THEN** record the tag commit, macOS version, native architecture, asset IDs and digests, commands and exits. Use separate fresh snapshots for the first quarantined Terminal launch and unreachable uncached notarization.

#### Scenario: Published asset smoke check

- **WHEN** both assets are published
- **THEN** exercise the public download before switching the documented default.
