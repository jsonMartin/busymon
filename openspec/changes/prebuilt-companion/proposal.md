# Publish the prebuilt Mac companion

## Why

Give Apple Silicon users a companion install that can run without a compiler.

## What Changes

BusyMon 1.1.0 keeps the public Cargo installer. Its internal verifier and lifecycle are covered by the archived verifier change. This draft covers a future signed and notarized release, acceptance of the exact assets, and enabling the public prebuilt path.

## Capabilities

### New Capabilities

### Modified Capabilities

- `prebuilt-companion` adds release preparation, exact-artifact acceptance and public distribution.

## Impact

The companion build and version reporting, GitHub release assets, source install documentation and the public entry point.
