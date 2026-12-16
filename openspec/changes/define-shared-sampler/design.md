# Design

## Ownership

Use distinct commands, one updater, one verified binary selected without PATH lookup and one login job. Before discovery or sampling open `~/Library/Application Support/BusyMon/sampler.lock` without following symlinks and take a nonblocking exclusive flock. Never unlink a live lock.

Probe legacy jobs, companions and USB listeners at start, takeover and during collection. Idle jobs can restart outside the lock. Preserve installation and job state for rollback. Races remain possible. Expose only local conflict status.

## Sampling

Keep host and per-core CPU ticks, IOAccelerator utilization, disk0, battery detection, power selection and scale. Only the pinned adapter maps `macmon::Metrics`. Outside readers can still disturb GPU readings.

Use catalogue order, `CLOCK_MONOTONIC` across sleep and null for nonfinite values. Descriptors use 1,000 ms intervals.

## Protocol

Use a user-owned 0700 directory and verify path, owner and both peers. Require explicit extension grants even for matching UIDs or signatures. Exclude extension data from host storage and diagnostics. Enforce independent expiry after disconnect.

Prefix UTF-8 JSON with a four-byte big-endian length. Check it before allocation. Limit negotiation to 4 KiB. Return version, generation, capabilities, units, grants and limits or a typed refusal. Support status, catalogue, snapshot, subscribe, preferences and paged windows from the 600-sample ring. Verify the active USB user across login changes.

## Local system history

Keep UTC ranges, generation and sequence across clock changes. Store counts, extrema and means for gauges and rates, durations per state for categories. Include indexes, journals and compaction in the budget. Bound the writer queue.

Size for one day at 1 Hz, minutes through day 30 and hours through day 365. The budget may shorten retention.

Initial baseline for gauges and rates uses p10–p90 of at least 60 complete prior minute means per metric in 24 hours. Flag the last closed host CPU minute only above p90. Exclude gaps and the comparison minute. Use local calendar days, including clock changes. Peak is the highest valid CPU or GPU temperature. Use the worst observed `mem.pressure.level`.

## Config

`~/Library/Application Support/BusyMon/config.json` is one UTF-8 JSON object for each user:

```json
{"schema_version": 1, "revision": 4,
 "settings": {"temperature_unit": "celsius"},
 "ext.example": {"level": 2}}
```

| Setting | Type | Default | Valid values |
| --- | --- | --- | --- |
| `history_recording` | boolean | false | Absent means undecided. |
| `history_mib` | integer | 256 | 0–4096 MiB. |
| `temperature_unit` | string | `"celsius"` | `"celsius"`, `"fahrenheit"` |

File edits alone cannot enable recording or change the cap.

Use revisions 0 to 2^53 − 1. Optional defaulted keys keep schema 1. Type or meaning changes require a new version and pure ordered migration.

Submit base revision and prior edited values, distinguishing absent from null. Under exclusive `config.lock`, reread and reject newer-than-current revisions, changed target keys or revision exhaustion. Merge edits, increment revision, sync a same-directory temporary file, rename over the original and sync the directory.

Preserve numeric text. Use owner-only files (0600) under a user-owned 0700 directory. Exclude credentials and readings.

## Clients

Send CLI diagnostics to stderr. Gate TUI work on the ratatui proof.
