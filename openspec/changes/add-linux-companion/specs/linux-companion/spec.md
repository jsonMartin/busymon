## ADDED Requirements

### Requirement: Shared v2 feed

The Linux companion SHALL use the separate GPL-3.0-only `busymon-core` workspace extraction for target-gated `SampleSource` collectors and USB adapters, observations, history and v2 HTTP. The binary owns CLI and activation. The extraction preserves Mac collection, the public USB adapter and locked Git installation. The [companion notes](../../../../../docs/research/linux-companion-notes.md) specify mappings and verification details.

#### Scenario: Existing client reads a Linux window

- **WHEN** the unchanged installed Bar polls `10.0.4.21:47210` from `10.0.4.20`
- **THEN** the server serves the same read-only `GET /v2/metrics` and `GET /v2/samples` schemas, parser bounds, HTTP statuses, and caching and framing rules.
- **AND** it keeps 600 samples in memory at 1 Hz and returns at most 72 cursor positions for step 1 or step 5, preserving gaps, epoch, projection, latest values, age and exclusive `after`.
- **AND** unsupported metrics stay absent and registered but unavailable values are null. A valid zero remains a reading.

#### Scenario: Mac extraction compatibility

- **WHEN** validating the separate core extraction on supported Apple Silicon
- **THEN** synthetic feed bytes match with fixed clocks, epochs and scenarios. The native sampler test passes, and a Cargo integration test imports the public USB adapter and exercises both firmware probes with a physical Bar without starting the listener.
- **AND** the documented locked Git install works with a local Git URL pinned to the extraction SHA and an isolated install destination. The installer self-check leaves normal user destinations untouched.

### Requirement: Linux collectors

The Linux collector SHALL read CPU ratios from `/proc/stat`, RAM from `/proc/meminfo`, disk and network counters from `/proc/diskstats` and `/proc/net/dev`, and package temperatures and fans from hwmon. Follow the metric and device filters in the companion notes.

#### Scenario: Counter or sensor becomes unavailable

- **WHEN** a counter resets, a device is replaced, or a sensor disappears
- **THEN** invalidate the affected baseline, retain registered IDs and require comparable counter pairs before publishing rates. Check disk identity and `diskseq` where exposed before and after reading counters. Missing optional telemetry does not stop other metrics.

#### Scenario: A read fails while the device remains attached

- **WHEN** a CPU, disk or network family read fails
- **THEN** clear its affected baselines and leave its readings unavailable while other families continue. The next valid counter snapshot starts a new baseline. The following comparable snapshot may yield a rate.

### Requirement: Suspend-aware sample publication

The Linux collector SHALL sample independently of USB and collect outside the history lock. Read `CLOCK_MONOTONIC` and then `CLOCK_BOOTTIME` once under that lock. The same boottime reading SHALL validate the suspend interval and timestamp the sample. Use boottime for response age and share the lock with five-second bucket closure.

#### Scenario: Suspend between ticks

- **WHEN** the boottime delta from the preceding tick exceeds its monotonic delta by more than 50 ms, even if the cursor would advance only one position
- **THEN** discard pending GPU results and reset CPU, disk and network baselines before the current tick computes rates.
- **AND** a missed tick resets affected baselines. A tick with no valid readings leaves history to age.

#### Scenario: Suspend during collection or publication

- **WHEN** boottime advances over monotonic by more than 50 ms since collection started, including while waiting for the history lock
- **THEN** discard the staged sample and pending GPU results and reset the baselines.
- **AND** a sample that passes uses the same `CLOCK_BOOTTIME` reading for its publication timestamp. If suspend begins after that read, the timestamp remains before sleep and age includes that interval. A deterministic clock test catches a second boottime read.

#### Scenario: Five-second bucket closure and publication race

- **WHEN** a sample for tick five and the response that closes its bucket contend for the history lock
- **THEN** if publication wins, the closable bucket includes that sample. If closure wins after the bucket can close, a subsequent publication cannot amend its row.
- **AND** a deterministic test verifies both lock orderings and confirms the next step-5 request with `after` skips the closed cursor.

### Requirement: GPU power and release gating

The collector SHALL select one eligible PCI GPU at startup and keep that identity for the process. Read utilization, temperature, fans and fan ceilings only with `power/control=on` and `power/runtime_status=active`. Use the driver sources and helper bounds in the companion notes. Omit unsupported channels.

#### Scenario: NVIDIA helper output is queued

- **WHEN** a pending helper result is ready to publish
- **THEN** recheck both power conditions on the same selected GPU and verify the result is unused, at most 1.25 seconds from query start and from the same suspend interval. If any check fails, discard it without publishing.

#### Scenario: NVIDIA helper release acceptance

- **WHEN** measuring a working, eligible NVIDIA helper at idle with the physical Bar polling at 1 Hz
- **THEN** 300 consecutive ticks publish fresh utilization from distinct successful queries, mean CPU is at most 1.0% of one logical core, and peak RSS is at most 16 MiB. Divide the sum of parent and reaped-child CPU-time deltas by the five-minute wall-clock interval. Bound peak RSS by the sum of the parent and largest helper high-water marks.
- **AND** the enabled half of a matched idle-power trial proves the same 300-tick publication cadence during measurement. Repeat with collection disabled and power policy fixed. A no-op or stalled helper fails.
- **AND** every GPU, including unselected GPUs, that runtime-suspends at baseline suspends within one sample interval of baseline and stays suspended. For GPUs that stay active, mean idle power does not increase beyond stated measurement uncertainty. Use non-waking measurements. An unmeasured GPU or failed criterion leaves the helper disabled in the release binary.

### Requirement: Verified unprivileged USB

The Linux companion SHALL bind the listener and probes to the unique up and running `10.0.4.21/24` interface matching the Bar's USB vendor, product, class, subclass and protocol tuple. Use `SO_BINDTODEVICE` before binding and bind probe source to the host address. Run as an ordinary user without capabilities or raw USB device access.

#### Scenario: USB verification and renewal

- **WHEN** `/api/transport` reports `usb`, the `usb_mac` from `/api/status/device` matches the interface MAC, and both probes and the final local check share the same USB identity and suspend interval
- **THEN** and only then may the listener open or serving resume. Verification lasts five boottime seconds after the final check. Check local identity every 100 ms and limit each probe to 750 ms and 4,096 bytes without proxies or redirects.
- **AND** pause serving at expiry until fresh verification. On a failed check or identity change close the listener and retry discovery after five seconds. A generic USB NIC, wrong peer, probe mismatch or denied interface bind never receives the feed.

#### Scenario: Startup or renewal is interrupted

- **WHEN** suspend occurs between the two firmware probes, or the final local check fails
- **THEN** that probe pair does not authorize startup or renewal. The listener remains closed at startup and closes on failed renewal. A fresh probe pair and local check are necessary to resume.

#### Scenario: Bar receives a truncated USB response

- **WHEN** USB verification expires or the host suspends mid-write and the Bar reader receives a truncated response
- **THEN** the Bar feed reader keeps the last accepted sample and its freshness timestamp unchanged. Exercise the actual reader in the acceptance test.
- **AND** the writer closes without sending extra bytes or an HTTP error at the next failed check. Each nonblocking write rechecks the admitting identity, suspend interval and deadline, including between headers and body. Use one 500 ms budget capped by verification expiry. Bytes already authorized may arrive.

#### Scenario: Expiry or suspend before a write

- **WHEN** verification expires or the host suspends before the next write
- **THEN** the connection closes without an HTTP error. If no bytes were sent, it carries no response. If a response prefix was sent, its remaining bytes are withheld.
- **AND** fixture tests exercise expiry and suspend separately, both before the first response byte and after a partial write.

### Requirement: Linux network configuration and logging

The Linux companion and installer SHALL leave network and firewall configuration untouched. Read procfs and sysfs without write access. Linux diagnostics SHALL report link and service state only.

#### Scenario: Service runs with the installed Bar polling

- **WHEN** the service starts, serves requests, reconnects or encounters an error
- **THEN** sample values, firmware payloads and per-request telemetry stay out of stdout, stderr and the journal. The network interface and firewall remain as supplied by the host.

### Requirement: Static package and installer

The Linux build SHALL produce a locked `x86_64-unknown-linux-musl` release binary without a dynamic interpreter or needed shared libraries. Check the supplied binary against the expected SHA-256 emitted with the artifact build. The idempotent installer SHALL preserve unrelated, symlinked and user-modified destinations and their activation state. The optional systemd user unit uses `NoNewPrivileges=true`.

#### Scenario: Integrity or ownership check fails

- **WHEN** install, reinstall or uninstall finds a bad artifact checksum where applicable, or finds an unrelated, symlinked or user-edited binary or unit
- **THEN** preflight ends before any file or service change. Preserve both destination contents and service activation state.

#### Scenario: User installs or removes an owned package

- **WHEN** the binary and unit pass the applicable checks
- **THEN** installation atomically replaces only installer-owned files and records their digests. Activation is explicit and foreground use works without a user manager. Uninstall stops and removes only the owned items.

### Requirement: Installed Bar acceptance

The first Linux musl slice SHALL serve CPU, per-CPU, RAM, disk and network values over verified physical USB before optional collection or packaging expands.

#### Scenario: First poll from the installed Bar

- **WHEN** the unchanged Bar starts after an unprivileged musl slice fills the 72-position window over verified physical USB
- **THEN** its first step-1 fetch accepts all 72 rows in under 1,500 ms including parsing and renders the live readings. Compare idle and controlled-load readings with ordinary Linux counters. Check step 5 through the HTTP harness before optional collectors.

#### Scenario: Default Bar projection reaches its request limit

- **WHEN** the installed app with default pages polls a full 72-row synthetic window with 32 logical CPUs and two fans
- **THEN** fixed widgets stay live and the Bar projects 28 cores within its 48-ID request limit.
