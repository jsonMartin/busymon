# Dormant prebuilt companion verifier

## Why

BusyMon 1.1.0 keeps the source installer while the release verifier and its recovery behavior are tested with inert fixtures.

## What Changes

- Add the internal, exact-tag verification and installation lifecycle for macOS arm64.
- Exercise the verifier and lifecycle through temporary prefixes and simulated signer and service results.
- Keep Cargo as the public installer and uninstaller. Signing, artifact publication and the public installer switch are covered by the separate prebuilt companion publication draft.

## Capabilities

### New Capabilities

- `prebuilt-companion` adds internal verification and installation of a selected artifact.

### Modified Capabilities

## Impact

`install.sh` and the installer self-checks.
