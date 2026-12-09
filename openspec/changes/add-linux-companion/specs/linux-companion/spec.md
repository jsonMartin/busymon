## ADDED Requirements

### Requirement: Shared v2 feed

The Linux companion SHALL use the separate GPL-3.0-only `busymon-core` workspace extraction for target-gated `SampleSource` collectors and USB adapters, observations, history and v2 HTTP. The binary owns CLI and activation. The extraction preserves Mac collection, the public USB adapter and locked Git installation. The [companion notes](../../../../../docs/research/linux-companion-notes.md) specify mappings and verification details.

#### Scenario: Existing client reads a Linux window

- **WHEN** the unchanged installed Bar polls `10.0.4.21:47210` from `10.0.4.20`
- **THEN** the server serves the same read-only `GET /v2/metrics` and `GET /v2/samples` schemas, parsing, HTTP statuses, and caching and framing rules.
- **AND** it keeps 600 samples in memory at 1 Hz and returns at most 72 cursor positions for step 1 or step 5, preserving gaps, epoch, projection, latest values, age and exclusive `after`.
- **AND** unsupported metrics stay absent and registered but unavailable values are null. A valid zero remains a reading.

### Requirement: Linux collectors

The Linux collector SHALL read CPU ratios from `/proc/stat`, RAM from `/proc/meminfo`, disk and network counters from `/proc/diskstats` and `/proc/net/dev`, and package temperatures and fans from hwmon. Follow the metric and device filters in the companion notes.

#### Scenario: Counter or sensor becomes unavailable

- **WHEN** a counter resets, a device is replaced, or a sensor disappears
- **THEN** invalidate the affected baseline, retain registered IDs and require comparable counter pairs before publishing rates. Check disk identity and `diskseq` where exposed before and after reading counters. Missing optional telemetry does not stop other metrics.

### Requirement: Suspend-aware sample publication

The Linux collector SHALL sample independently of USB and collect outside the history lock. Read `CLOCK_MONOTONIC` and then `CLOCK_BOOTTIME` once under that lock. The same boottime reading SHALL validate the suspend interval and timestamp the sample. Use boottime for response age and share the lock with five-second bucket closure.

#### Scenario: Suspend or missed sampling interval

- **WHEN** boottime advances over monotonic by more than 50 ms, including while waiting to publish
- **THEN** discard staged samples and pending GPU results across suspend and reset CPU, disk and network baselines. A suspend after the shared clock read keeps the pre-suspend timestamp and ages it across sleep.
- **AND** a missed tick resets affected baselines. A tick with no valid readings leaves history to age.

### Requirement: GPU power and release gating

The collector SHALL keep one eligible PCI GPU identity per process. Read GPU utilization, temperature and fan channels only with `power/control=on` and `power/runtime_status=active`. Use the driver sources and NVIDIA helper bounds in the companion notes. Omit unsupported channels.

#### Scenario: NVIDIA helper release acceptance

- **WHEN** measuring a working, eligible NVIDIA helper at idle with the physical Bar polling at 1 Hz
- **THEN** 300 consecutive ticks publish fresh utilization from distinct successful queries, mean CPU is at most 1.0% of one logical core, and peak RSS is at most 16 MiB. Include parent and reaped-child CPU and bound RSS by the parent plus the largest helper high-water mark.
- **AND** the enabled half of a matched idle-power trial proves the same fresh publication cadence during measurement. Repeat with collection disabled and power policy fixed. A no-op or stalled helper fails.
- **AND** every GPU, including unselected GPUs, that runtime-suspends at baseline suspends within one sample interval of baseline and stays suspended. For GPUs that stay active, mean idle power does not increase beyond stated measurement uncertainty. Use non-waking measurements. An unmeasured GPU or failed criterion leaves the helper disabled in the release binary.

### Requirement: Verified unprivileged USB

The Linux companion SHALL bind the listener and probes to the unique active `10.0.4.21/24` interface with the verified Bar USB hardware tuple. Use `SO_BINDTODEVICE` and bind probe source to the host address. Run without root or capabilities and keep sample values and firmware payloads out of logs. The installer leaves networking alone.

#### Scenario: USB verification and renewal

- **WHEN** `/api/transport` reports `usb`, the `usb_mac` from `/api/status/device` matches the interface MAC, and both probes and the final local check share the same USB identity and suspend interval
- **THEN** verification lasts five boottime seconds. Keep 100 ms local checks. Pause serving at expiry until both probes pass again. On failed verification or identity change, close the listener and retry discovery after five seconds.
- **AND** a generic USB NIC, wrong peer, probe mismatch or denied interface bind never receives the feed.

#### Scenario: Bar receives a truncated USB response

- **WHEN** USB verification expires or the host suspends mid-write and the Bar reader receives a truncated response
- **THEN** the Bar feed reader keeps the last accepted sample and its freshness timestamp unchanged. Exercise the actual reader in the acceptance test.
- **AND** the writer closes without sending extra bytes or an HTTP error at the next failed check. Each nonblocking write rechecks the admitting identity, suspend interval and deadline, including between headers and body. Use one 500 ms budget capped by verification expiry. Bytes already authorized may arrive.

### Requirement: Static package and first live slice

The Linux build SHALL produce a locked `x86_64-unknown-linux-musl` release binary without a dynamic interpreter or shared dependencies. An idempotent checksum-verifying installer SHALL preserve unrelated, symlinked and user-modified destinations. Offer an optional `NoNewPrivileges=true` systemd user unit with explicit activation and foreground operation without a user manager.

#### Scenario: First poll from the installed Bar

- **WHEN** the unchanged Bar starts after an unprivileged musl slice fills the 72-position window over verified physical USB
- **THEN** its first step-1 fetch accepts all 72 rows in under 1,500 ms including parsing and renders live CPU, per-CPU, RAM, disk and network readings that change under controlled load. Check step 5 through the HTTP harness before optional collectors.
