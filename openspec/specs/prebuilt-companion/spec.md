# Prebuilt companion specification

## Purpose

Verify a selected Mac companion artifact and recover from a failed activation while the public installer continues to use Cargo.

## Requirements

### Requirement: Public source installation

The public `install.sh` entry point and the forwarding `companion/install.sh` SHALL use the source installation and Cargo removal path. A truncated script received on stdin SHALL perform no installation actions.

#### Scenario: Choose the source

- **WHEN** a user runs the installer from a checkout or runs a standalone copy
- **THEN** the checkout builds its local companion and rejects `--ref`. The standalone copy installs from Git, accepting commit SHAs and tags, including `companion-vX.Y.Z` and its `refs/tags/` form, as source references.

#### Scenario: Bootstrap and remove the source installation

- **WHEN** a source install needs Apple developer tools or Rust
- **THEN** the installer retains the developer tools bootstrap and the checksum-pinned rustup bootstrap when Homebrew is unavailable. A source uninstall uses Cargo and maintains its install records. The source lifecycle does not acquire the internal prebuilt lock.

### Requirement: Internal exact-tag artifact verification

The internal lifecycle SHALL verify an exact macOS arm64 prebuilt release before changing installed files or starting the companion.

#### Scenario: Select and download exact assets

- **WHEN** an internal install selects a release
- **THEN** accept only `companion-vX.Y.Z` or its `refs/tags/` form. A live internal install requires macOS 15 or newer. Download the ZIP and SHA-256 sidecar from that exact GitHub release over HTTPS, including redirects, into a private temporary directory. Cap the ZIP at 17 MiB and the sidecar at 256 bytes. Verify the exact checksum record and digest before reading the archive.

#### Scenario: Check the executable

- **WHEN** the checksum matches
- **THEN** require a single regular-file ZIP entry named `busymon-companion` and stream it into a private file capped at 16 MiB. Require a thin arm64 Mach-O executable. Require strict Apple signature verification, the pinned Developer ID Application Team ID and identifier, notarization and a signed embedded version matching the tag.

#### Scenario: Reject an invalid pin or candidate

- **WHEN** the Team ID pin is missing or invalid, or an asset or signature check fails
- **THEN** fail before changing installed files or starting the candidate. Pin validation also runs in dry-run and precedes downloading.

### Requirement: Internal activation and recovery

The internal lifecycle SHALL serialize changes with a per-user lock and preserve the prior per-user installation if activation fails.

#### Scenario: Activate verified bytes

- **WHEN** verification succeeds
- **THEN** acquire a lock independent of `TMPDIR`, stage the executable beside its destination and replace it by rename. A loaded LaunchAgent must report the installed executable and the same running PID in three observations one second apart, with at most five attempts. A LaunchAgents directory override writes the plist without loading it.

#### Scenario: Remove the selected installation

- **WHEN** an internal uninstall runs
- **THEN** use the same lock, remove the binary and only the matching LaunchAgent, and leave Cargo records and Rust in place. Equivalent paths match the same agent. A held lock blocks both operations before installed files change and produces a recovery hint. Dry runs avoid downloads, writes and service calls.

#### Scenario: Recover from an activation failure

- **WHEN** activation fails or the process stops, restarts or points to another executable during observation
- **THEN** restore the prior binary, plist and loaded state and check the restored process with the same observation rules. Report failed recovery and preserve any remaining recovery copies. Report a lock cleanup failure with its path and recovery steps. A cleanup failure returns nonzero and preserves an earlier nonzero exit status.
