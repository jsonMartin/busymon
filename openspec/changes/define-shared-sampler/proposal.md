# Define the shared sampler

## Why

Reading GPU statistics can restart the measurement window, including when macmon reads it indirectly. One sampler supplies the Bar, terminal and native clients. A shared file lets the terminal and native clients update preferences without losing each other’s changes.

## What Changes

- A sampler service for each user owns every native read at 1 Hz, including all direct and implicit GPU reads. An exclusive lock chooses the one instance that runs it.
- The existing Rust readers keep their behavior. A single adapter calls macmon 0.12.2.
- Clients reach the service only through a versioned local protocol with negotiation, bounded frames and flow control.
- `GET /v2/metrics` and `GET /v2/samples` stay byte-identical on the verified USB link.
- Build the standalone JSON CLI and ratatui TUI in parallel with the native client’s migration.
- A config contract defines one JSON file for each user, which the TUI and the native client both read and write.

## Capabilities

### New Capabilities

- `shared-sampler`: the service, its protocol and clients, the Bar feed and shared preferences.

### Modified Capabilities

None.

## Supersedes

This proposal supersedes parts of `extract-busymon-core`.

- One service per user and its lock replace per-host measurement sessions and in-process client bindings.
- The same lock replaces competing GPU readers that handed ownership between them.
- The 1 Hz clock replaces supplemental schedulers. Separate process measurements are outside this change.
- The unchanged `/v2` feed replaces the opt-in extra metrics query.

Its rules for batching, descriptors, missing values, the `ext.` prefix and lag carry over here. Release pinning is unaffected.

## Impact

The companion gains a service mode while preserving the installed command and synthetic mode. The Bar app, its install path and the `/v2` format do not change.

## Non-goals

- A separate change covers native client migration.
- Comparative profiling waits for beta.
- Linux readers are outside this change.
- Packaging, signing and distribution remain separate.
- USB API changes and faster sampling are out of scope.

## Open questions

- What are the socket path and discovery rule?
- Which shared container or authorized service path can a sandboxed client use for discovery and preferences?
- What frame and queue bounds pass the largest supported catalogue fixture?
- Does the ratatui proof pass on the supported terminals?
