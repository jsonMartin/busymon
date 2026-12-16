# Design

## Ownership

Use distinct command paths and one updater per installation. Select one verified executable without PATH lookup and one login job. Before discovery or sampling, open `~/Library/Application Support/BusyMon/sampler.lock` without following symlinks and take a nonblocking exclusive flock. Never unlink a live lock.

Check legacy jobs, running companions and the USB listener on startup, takeover and throughout collection. An idle loaded job may restart and ignores the lock. Detection cannot exclude all races. Require consent for migration or refuse coexistence. Preserve installation and job state for rollback. During conflict expose only local conflict status.

## Sampling

Keep host and per-core CPU ticks, IOAccelerator utilization, disk0, battery detection, power selection and scale. Only the pinned adapter maps `macmon::Metrics`. Outside readers can still disturb GPU readings.

Serve only the active user's verified USB link. Keep the 48-ID limit in the Bar client alone.

Use catalogue order, `CLOCK_MONOTONIC` across sleep and null for nonfinite values. Descriptors use 1,000 ms intervals.

## Protocol

Use a user-owned 0700 directory and verify path, owner and both peers. Require explicit extension grants even for matching UIDs or signatures. Exclude extension data from host storage and diagnostics. Enforce independent expiry after disconnect.

Prefix UTF-8 JSON with a four-byte big-endian length. Check it before allocation. Limit negotiation to 4 KiB. Return version, generation, capabilities, units, grants and limits or a typed refusal. Support status, catalogue, snapshot, subscribe, preferences and paged windows from the 600-sample ring. Verify the active USB user across login changes.

## Local system history

Store only system batches in owner-only files, separate from config and the ring. Preserve UTC capture ranges, generation and sequence across clock changes. Keep counts and extrema with gauge or rate means, and durations per state for categories. Never average category codes. Return actual resolution and coverage. Page results within negotiated bounds. Reserve space for indexes, journals and compaction before accepting writes. Report unavailable intervals separately from measured zero. A history read never starts sampling.

Initial sizing assumes one day at 1 Hz, minute buckets through day 30 and hourly through day 365. A 256 MiB budget can shorten retention. These are sizing assumptions, not guaranteed durations.

## Config

`~/Library/Application Support/BusyMon/config.json` is one UTF-8 JSON object for each user:

```json
{"schema_version": 1, "revision": 4,
 "settings": {"temperature_unit": "celsius"},
 "ext.example": {"level": 2}}
```

| Setting | Type | Default | Valid values |
| --- | --- | --- | --- |
| `temperature_unit` | string | `"celsius"` | `"celsius"`, `"fahrenheit"` |

`revision` runs from 0 to 2^53 − 1. Adding an optional setting with a default keeps schema 1. Changing a setting's type or meaning needs a new schema version and a pure, ordered migration step. A reader migrates in memory, and only the next successful write stores the migrated form.

A write carries the base revision and the prior values of each edited key, distinguishing absent from null. Reject a future revision. The writer takes an exclusive lock on `config.lock` and rereads the file under it. If any of those keys changed since the writer read them, the write fails as stale. Otherwise the writer completes these steps.

1. Merge the changes onto the current document.
2. Increment `revision`.
3. Write a temporary file in the same directory and sync it.
4. Rename the temporary file over the original.
5. Sync the directory.

Preserve unknown keys, JSON types and numeric text at every depth. Reject duplicate keys, revision exhaustion and unsafe paths. Use a user-owned directory (0700) with owner-only files (0600). Never write credentials or readings to config. A sandboxed client that cannot open the file uses the same operations through the service.

## Clients

Send CLI diagnostics to stderr. Use ratatui for the TUI.

Before building the TUI, prove 1 Hz redraw, resize handling and terminal restoration after a panic.
