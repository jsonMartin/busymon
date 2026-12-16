# Define the shared sampler

## Why

Share one GPU window and prevent lost edits.

## What Changes

- One locked 1 Hz service owns native reads, including macmon 0.12.2.
- Expose live data and opt-in history via versioned local IPC.
- Build JSON CLI and ratatui TUI alongside native migration with shared settings.

## Capabilities

### New Capabilities

- `shared-sampler` covers the service, clients, USB feed, preferences and history.

## Supersedes

Replace `extract-busymon-core` sessions, bindings and schedules with one service and clock per user. Keep lag reporting and release pins. Omit process sampling and extra USB queries.

## Impact

Preserve all current behavior, including commands, synthetic mode, Bar setup and USB format.

## Non-goals

- Native migration is separate.
- Comparative profiling waits for beta.
- Linux readers are separate.
- Packaging, signing and distribution are separate.
- USB changes and faster sampling are excluded.

## Open questions

- How do clients discover the socket and reach settings under sandbox restrictions?
- What frame and queue bounds fit the largest catalogue fixture?
- Does the ratatui proof pass on supported terminals?
- How can capable Bars request a host-only busy flag without changing existing v2 bytes?
- May local clients retain one daily top app under explicit consent?
