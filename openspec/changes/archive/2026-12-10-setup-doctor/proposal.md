# Setup doctor and develop CI

## Why

Make a failed setup diagnosable from the Mac and catch Bar packaging and source installer regressions before merging into `develop`.

## What Changes

- Add the read-only `busymon-companion doctor` command.
- Add the Bar build and source installer self-check to the existing `develop` workflow.

## Capabilities

### New Capabilities

- `release-hygiene`: Companion setup diagnostics and `develop` CI checks.

### Modified Capabilities

## Impact

Companion CLI, GUI LaunchAgent diagnostics, USB and firmware read paths, and the existing PR workflow.
