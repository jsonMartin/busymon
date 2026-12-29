# Extract the BusyMon core

## Why

Let native hosts reuse the companion's measurements and live windows while keeping the deployed Bar working.

## What Changes

- GPL-3.0-only `busymon-core` for readers, sampling and in-memory projections.
- GPL-3.0-only `busymon-feed` for verified USB and the stable `/v2` wire contract.
- Thin companion, typed UniFFI, tag and lockfile consumption, and opt-in extra metrics.

## Capabilities

### New Capabilities

- `core-library`: Measurement sessions, registry, scheduling and native bindings.
- `bar-feed`: Compatible USB feed and optional extra metrics.
- `core-consumption`: Reproducible builds and companion continuity.

### Modified Capabilities

None.

## Impact

The workspace changes. The companion interface and Bar install path remain compatible. Accounts, persistence and interpretation are out of scope.

## Open questions

- Keep `ext.` as a reserved extension namespace or use metadata? A prefix makes ownership visible and consumes part of the wire ID budget.
- Keep explicit logged same-meaning replacements or require new IDs? Replacement preserves client identity and adds validation and logging.
- Keep injected `Policy` or use startup configuration? The trait lets hosts inherit defaults and adds a public interface.
- Keep an injected scheduler trait or add per-metric options to the default? A trait accommodates custom timing and adds a contract to maintain.
