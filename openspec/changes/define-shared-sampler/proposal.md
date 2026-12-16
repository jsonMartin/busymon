# Define the shared sampler

## Why

GPU reads reset the window. Share one sampler and avoid lost settings edits.

## What Changes

- One locked 1 Hz service owns native reads, including macmon 0.12.2.
- Use a versioned local protocol for live readings and opt-in system history.
- Build JSON CLI and ratatui TUI alongside native migration with shared settings.

## Capabilities

### New Capabilities

- `shared-sampler` covers the service, clients, USB feed, preferences and history.

## Supersedes

Replace sessions and bindings in `extract-busymon-core` with one service per user. One clock replaces supplemental schedules. Keep batching, descriptors, gaps, `ext.`, lag reporting and release pins. Omit process measurements and extra USB queries.

## Impact

Preserve all current behavior, including installed commands, synthetic mode, Bar installation and the verified USB format.

## Non-goals

- Native migration is separate.
- Comparative profiling waits for beta.
- Linux readers are separate.
- Packaging, signing and distribution are separate.
- USB changes and faster sampling are excluded.

## Open questions

- How do clients discover the socket?
- Which shared container or service path can sandboxed clients use for discovery and settings?
- What frame and queue bounds fit the largest catalogue fixture?
- Does the ratatui proof pass on supported terminals?
