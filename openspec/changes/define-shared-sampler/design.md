# Design

## Ownership

Each installation owns distinct command paths and has one updater. Select one executable, one user login job and one protected lock at `~/Library/Application Support/BusyMon/sampler.lock`. Resolve the chosen executable through its verified installation, never an arbitrary PATH entry. Open the lock without following symlinks, then acquire an exclusive nonblocking flock before discovery or sampling. A login owner can wait without collecting. A losing transient start connects to the winner. Each acquisition creates a fresh generation. Never unlink a live lock.

Check legacy jobs, running companions and the USB listener before starting, on takeover and while collecting. A loaded legacy job can restart even when idle. If ownership is uncertain, suspend native reads and USB serving and expose only local conflict status. Recheck with backoff. A legacy binary ignores this lock, so detection cannot prevent all races. Require a consented migration or refuse coexistence. Preserve the previous installation and job state for rollback.

## Sampling

Keep host and per-core CPU ticks, IOAccelerator device utilization, disk0 counters, battery detection, power selection, scale and macmon. macmon is pinned to 0.12.2 behind an adapter. Only that adapter maps `macmon::Metrics` to observations, and it keeps the rule that negative CPU, GPU and ANE watts are no reading. Schedule the direct GPU read immediately before macmon's implicit read in one reserved window. No other participating reader may access that property. Outside programs can still disturb it. There is no request that samples on demand.

A batch holds a sequence number within the generation, the `CLOCK_MONOTONIC` time, and one value per descriptor in catalogue order. `CLOCK_MONOTONIC` keeps running through sleep. Descriptors supply the following fields.

- ID, name, unit and attributes.
- an optional maximum.
- availability: `available`, `unavailable` or `unsupported`.
- timing: a 1,000 ms interval, and whether the value is a `gauge` or a `rate`.

Values that are not finite become null, never zero.

## Protocol

The service listens on a Unix socket for each user, in a user-owned directory with mode 0700. Check owner, path and peer identity in both directions. A matching user ID or signature alone grants no extension access. Require explicit scope grants. Keep extension data out of the host ring and diagnostics. Enforce separate expiry even when disconnected. The negotiation frame has a fixed 4 KiB ceiling. A frame is a 4-byte big-endian length followed by UTF-8 JSON. The service checks the length before it reads the body. The client's first frame lists the versions it supports. The service answers with the highest version both support, its generation, capabilities, units, granted scopes and limits, or with a typed refusal.

Support status, catalogue, snapshot, window, subscribe and preference operations. Deliver descriptors before data. A window message reads pages from the 600-sample ring. Serve Bar data only for the verified active user, even across login switches. Each subscriber has a bounded queue. When the queue fills, the service drops that subscriber's oldest batches and sends one lag notice with the skipped sequence range.

## Bar feed

The `/v2` projections, the ID validator, the status codes and the verified-link listener move unchanged, including `power_scale`. The 48-ID cap stays a limit in the Bar client. The service does not enforce it.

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

Preserve unknown keys, JSON types and numeric text at every depth. Reject duplicate keys, revision exhaustion and unsafe paths. Use a user-owned directory (0700) with owner-only files (0600). Never write credentials or readings. A sandboxed client that cannot open the file uses the same operations through the service.

## Clients

The CLI prints status, catalogue, snapshots and windows as JSON. Streams use one JSON object per line. Send diagnostics to stderr. The TUI renders the same data with ratatui. Before building the TUI, prove 1 Hz redraw, resize handling and terminal restoration after a panic.
