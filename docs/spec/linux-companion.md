# BusyMon v1.1 Linux companion

The installed BUSY Bar app polls a Linux host over USB at the same address, with the same HTTP feed it uses on Mac. Start with CPU, per-core CPU, RAM, aggregate disk I/O and network rates. Add temperatures, fans and supported GPU readings after that path works. A Linux host can serve useful readings without optional sensors or elevated privileges.

## Shared core

```mermaid
flowchart LR
    Mac["Mac collector"] -->|observations| History["Core history and metric catalogue"]
    Linux["Linux collector"] -->|observations| History
    History -->|v2 responses| Feed["Shared HTTP server"]
    USB["Companion USB adapter"] -->|verified listener| Feed
    Bar["Installed BUSY Bar app"] -->|polls over USB| Feed
```

Create one public Cargo workspace with GPL-3.0-only `busymon-core` in `core/` and the existing `busymon-companion` binary. Core owns `Metric`, `Observation`, the existing `SampleSource::sample(&mut self)` contract, the common descriptor constructors, `History`, `Step`, the v2 JSON projections, and the common HTTP parser and server loop. Keep sampling outside the history lock and keep timestamps injectable for fixture replay. Give the HTTP loop the narrow USB interface it needs for discovery, bind and revalidation. The companion owns the USB adapters, CLI, and process entry point. The collector is selected at compile time.

Core includes a platform-neutral API and target-gated collector modules. The macOS module moves the existing sampler, Mach and IOKit reads, and Mac-to-observation mapping behind `SampleSource`, preserving the first sample delay, GPU-before-macmon order, cadence, backoff, timebase and existing values. Mac framework and macmon dependencies are target-specific. The Linux module implements the same trait using its own counter baselines and sensor selection. Strip `macmon::FanMetric` from the common descriptor path. Pro can use the public Rust core and Mac collector without starting the companion or opening a socket. Its Swift bindings, interval extensions, license work and consumption of a future core tag are outside this change. [Current sample loop][sample-loop] · [Current Mac mapping][mac-map] · [Current descriptor definitions][descriptors]

The Mac Pro plan calls for a separate public extraction PR. The Linux draft starts with this spec on `develop`, which now starts at `3dd28ee6ba092cb46ad0d515c5d50a3862085278`. The Linux implementation follows on the same draft after the public extraction lands. The extraction's owner and order must be confirmed before either lane moves shared code. Keep the existing Mac source install command and installer behavior working with the workspace layout. [Existing Mac source install][mac-install]

## HTTP contract parity

| Route or field | Current Mac companion | Linux source and fallback |
| --- | --- | --- |
| Transport and success response | TCP `10.0.4.21:47210`; BUSY Bar peer `10.0.4.20`; HTTP/1.1 `200`, JSON, length, `Connection: close`, `Cache-Control: no-store`. [Listener][listen] · [Response][response] | Same shared server on a verified Linux USB interface. No listener until verification succeeds. |
| `GET /v2/metrics` | Takes no query, including a bare `?`. [Request parser][requests] | Same parser. |
| `GET /v2/samples` | Exactly one `step=1\|5` and `m`; optional `after` once, ASCII decimal `u64`, default 0. `m` is a nonempty list of distinct raw comma-separated IDs, each at most 32 ASCII characters, with one to three nonempty segments of `a-z0-9_-`. Reject unknown keys and encoded separators. The Bar requests at most 48 IDs. The server limits the head to 4,096 bytes and 32 headers. [Request parser][requests] · [ID rule][id-rule] · [Bar projection][bar-projection] | Same parser and limits. |
| Errors | Empty bodies. `403` for another accepted peer, `404` for an unknown route, `405` with `Allow: GET` for other methods on known routes, `400` for malformed heads, framing or query. At most one literal `Content-Length: 0`; reject any `Transfer-Encoding`; read only headers. [Peer check][peer] · [Request parser][requests] · [Response][response] | Same parser and response behavior. Local link validation failure closes the connection without a feed. Off-interface traffic is excluded by the Linux device bind. |
| `v`, `epoch` on both routes | `v: 2`. Start with a random 53-bit epoch, increment once per tick with a catalogue change, and wrap within that bit width. A client drops its projection on epoch mismatch. [Epoch seed][epoch] · [Registration][registration] · [Bar validation][bar-validation] | Same process epoch and recovery rules. |
| `features`, `metrics` on `/v2/metrics` | `features: []`; sort `metrics` by family, optional numeric instance, then full ID. Register on the first finite reading and retain the descriptor for the process. An empty history has an empty catalogue. [Sort][sort] · [Registration][registration] | Same registry. A never-readable Linux metric is absent. |
| Descriptor `id`, `name`, `unit`, `attrs`, `max` | Stable ID, semantic name, raw unit, optional attributes and positive finite ceiling. Omit absent optional keys. Latch the first valid ceiling and change the epoch when a ceiling first appears after registration. [Descriptor][descriptors] · [Registration][registration] | Construct supported descriptors with the same names, units and attributes below. Use the kernel total for RAM and a documented sensor ceiling for a fan when available. |
| `step`, `last` | Echo step. Cursor starts at 1 per step. At step 1, `last` is the newest tick. At step 5, it is the latest closed bucket and may advance during an outage. `last: 0` before any sample. [Snapshot][snapshot] | Same cursor calculation. |
| `age` | Whole milliseconds since newest 1-second sample, or `null` before the first sample. Mac uses a monotonic clock that includes sleep. [Clock][clock] · [Snapshot][snapshot] | Linux `CLOCK_BOOTTIME` includes suspend. Use this clock for push and response age. [Linux clock semantics][linux-clock] |
| `cols`, `missing`, `cur` | Known IDs and unknown IDs each in request order. `cur` is the latest one-second sample aligned to `cols` at both steps. Before the first sample all IDs are missing and both `cols` and `cur` are empty. [Snapshot][snapshot] | Same projection. Known but unreadable measurements are `null`. Omit unsupported IDs from the catalogue. |
| `rows` | At most 72 positions ending at `last`, in ascending order and strictly greater than `after`. A row is `[cursor, ...values]` in column order. An absent row is a gap. Steps of five average available values per column, returning `null` for a column with no values. Request a fresh window when step, projection or epoch changes. [Snapshot][snapshot] · [Row encoding][rows] · [Bar validation][bar-validation] | Same history and serialization. Both platforms target 1 Hz and retain the latest 600 samples in memory. When the elapsed time exceeds 1.5 s, the existing rounding may leave one or more empty tick positions. [Clock][clock] · [Registration][registration] |

### Metric parity

A never-read value omits its descriptor and appears in `missing` if requested. Once registered, a failure produces `null` for that tick. Zero from a valid device is a reading. The installed app uses its current dashes and graph gaps for unavailable readings, labels aggregate disk fallback `DISK I/O`, and keeps its existing `NO MAC` wording if the feed goes stale. [Bar metric selection][bar-projection] · [Bar value handling][bar-dashes] · [Bar connection state][bar-state]

| ID | Wire name, unit and attributes | Current Mac source | Linux source and fallback |
| --- | --- | --- | --- |
| `cpu`, `cpu.N` | `system.cpu.utilization`, `1` (0–1); per-core `cpu.logical_number: N` | Aggregate and per-core busy Mach tick ratios. [Mac CPU][mac-cpu] | `/proc/stat` aggregate and sparse logical IDs. First, reset or invalid interval is unavailable. |
| `gpu` | `hw.gpu.utilization`, `1` (0–1); `hw.id: gpu0`, `hw.gpu.task: general` | Driver `Device Utilization %` ÷ 100. [Mac GPU][mac-gpu] | AMD or NVIDIA as specified below. Intel utilization is unavailable in v1.1. |
| `mem.used` | `system.memory.usage`, `By`; `system.memory.state: used`, `max` is total bytes | macmon used and total RAM. [Mac mapping][mac-map] | `MemTotal - MemAvailable` from `/proc/meminfo`. Convert kernel kB using 1,024. Missing or inconsistent input leaves the reading unavailable. |
| `mem.pressure` | `busymon.memory.pressure`, `1` (0–1) | macmon pressure percent ÷ 100. [Mac mapping][mac-map] | Omit. Linux PSI measures time stalled. RAM usage and PSI are different measurements from the Mac pressure percentage. |
| `mem.pressure.level` | `busymon.memory.pressure.level`, `1` (state codes 1, 2, 4) | XNU pressure from macmon, mapped to normal, warning and critical. [Mac mapping][mac-map] | Omit. No Linux state mapping in v1.1. |
| `disk.0.r`, `disk.0.w` | `system.disk.io`, `By/s`; `disk.io.direction: read\|write`, `system.device.name: disk0` on Mac | Internal, solid-state, whole `disk0` IOKit byte deltas. [Mac SSD][mac-ssd] | Omit. An arbitrary Linux drive cannot be identified as the Mac's internal SSD. The Bar uses the aggregate pair below. |
| `disk.r`, `disk.w` | `system.disk.io`, `By/s`; `disk.io.direction: read\|write` | macmon aggregate disk rates. [Mac mapping][mac-map] | `/proc/diskstats` sector deltas of device-backed whole disks identified by `/sys/dev/block`; unavailable without a valid interval. |
| `temp.cpu`, `temp.gpu` | `hw.temperature`, `Cel`; `hw.id: cpu0\|gpu0` | macmon average CPU and GPU temperatures. [Mac mapping][mac-map] | Linux CPU package and selected GPU temperature from the sources below. Omit unavailable channels independently. |
| `fan.N` | `hw.fan.speed`, `rpm`; `hw.id: fanN`, optional rated `max` | macmon fan speed and rated RPM. [Fan descriptors][fan] · [Mac mapping][mac-map] | Read hwmon `fanN_input`. Only set `max` when the driver documents a rated ceiling. Keep zero RPM. Omit unreadable channels until the first valid value. |
| `net.rx`, `net.tx` | `system.network.io`, `By/s`; `network.io.direction: receive\|transmit` | macmon network rates including USB and `awdl0`. [Mac mapping][mac-map] · [Mac feed docs][mac-feed] | `/proc/net/dev` byte deltas of device-backed interfaces identified by `/sys/class/net`; include the Bar's USB traffic. Unavailable without a valid interval. |
| `power.sys` | `hw.host.power`, `W` | macmon system total when positive and finite. [Mac mapping][mac-map] | Omit. A Linux CPU package counter is not host power. |
| `power.chip` | `busymon.chip.power`, `W` | macmon chip total. [Mac mapping][mac-map] | Omit for v1.1. Prototype RAPL measures a hardware-specific scope and may require elevated access. |
| `power.cpu`, `power.gpu`, `power.ane`, `power.dram` | `hw.power`, `W`; `hw.id` is `cpu0\|gpu0\|ane0\|mem0`; `hw.type` is `cpu\|gpu\|busymon.ane\|memory` | macmon component estimates, with DRAM available only when positive and finite. [Mac mapping][mac-map] · [Descriptor mappings][metric-map] | Omit in v1.1. Keep board power and package energy out of the component split until their scopes can be verified. |

## Linux collection

- Use `/proc/stat` fields through `steal`, ignoring `guest` and `guest_nice` because Linux already counts them in user and nice. Busy is the sum of user, nice, system, IRQ and softirq deltas divided by the total, which also includes idle, iowait and steal. Treat a backwards iowait alone as a zero iowait delta, and invalidate other counter regressions or a zero total. Use the kernel CPU number even with gaps or hotplug. `/proc/loadavg` is a possible future 1-, 5- and 15-minute system-load source. V2 has no load ID or widget, so v1.1 does not read or publish it. [Linux procfs documentation][proc]
- Read receive and transmit bytes and disk read/write sectors once per tick. Convert disk sectors to bytes using 512 bytes per sector and divide by actual elapsed seconds. Count only device-backed, whole disks and non-loopback, device-backed network interfaces. This excludes partitions, loop or RAM disks, stacked devices and virtual network overlays where counting both layers would repeat traffic. Key baselines by device identity (major/minor plus resolved block path, and ifindex plus resolved net device). A new, removed or reset source contributes no delta until it has a comparable pair. Sum valid directions independently; when no source in a direction has a valid pair, use `null`. Drop rate baselines across a missed tick or suspend. [Kernel disk accounting][diskstats] · [Block-sector units][blockstat] · [Kernel network statistics][netstats]
- Read known CPU package sensors via hwmon: Intel `coretemp` package labels, AMD `k10temp` `Tdie` where exposed, or a CPU-labelled package channel on other systems. Use a fallback only where the driver documents it as a physical temperature. Report the hottest readable package value in Celsius (millidegrees ÷ 1,000). Match fans by resolved hardware device and numeric sensor channel, assign ordinals at startup, and retain those ordinals across unavailable readings. Skip channels whose available fault flag is set. Sensor discovery runs once at startup in v1.1. [Kernel hwmon ABI][hwmon] · [Intel coretemp][coretemp] · [AMD k10temp][k10temp]
- Use the existing 1 Hz sampler pacing. A failed optional family leaves its own values unavailable and core readings continue. If a tick has no valid readings across all families, skip publishing it so the Bar sees aging data. Discard affected baselines on failed reads, and resume from fresh pairs. Keep the collection work independent of USB connectivity.

### GPU driver matrix

The feed has one GPU ID. Select one supported PCI device at startup, preferring an eligible boot VGA device and otherwise the lowest PCI address among eligible devices. Keep its identity for the process, so `gpu` and `temp.gpu` refer to the same card even across power transitions. Read only active hardware when the driver's runtime-power state is available. Omit the metric on unsupported, suspended or unreadable hardware.

| Hardware and driver | Utilization source | Temperature source and limit |
| --- | --- | --- |
| AMD `amdgpu` | DRM device's `gpu_busy_percent`, accept 0–100 and divide by 100 | Same device's hwmon `temp1_input` (edge or primary GPU sensor). [Linux amdgpu ABI][amdgpu] |
| NVIDIA proprietary driver | Optional installed `nvidia-smi`, fixed CSV query for `utilization.gpu` on the selected PCI ID | Same query for `temperature.gpu`. Run only when sysfs reports runtime active or runtime PM is disabled with status `unsupported`. If power status is missing or ambiguous, skip the query. [NVIDIA CLI reference][nvidia] |
| Intel `i915` or `xe` | Unavailable. Frequency, residency and per-client engine counters are different measurements from device busy share. | Same device's GPU package temperature only where its documented hwmon channel exists. [Intel i915 hwmon ABI][i915-hwmon] · [Intel Xe hwmon ABI][xe-hwmon] · [DRM client statistics][drm-stats] |
| NVIDIA Nouveau, AMD `radeon`, other or no supported driver | Unavailable in v1.1 | Unavailable in v1.1. |

The NVIDIA adapter runs the executable directly with fixed arguments, with at most one in-flight call, a 250 ms deadline and bounded output, and kills and reaps a timed-out child. Check the prior result on the next tick only when fresh and still for the selected device. Missing utility, driver denial, timeout, `N/A` or malformed output leaves only the affected GPU readings unavailable. Compare against an NVML adapter if the helper alone misses the idle budget. NVML would require runtime driver library loading or a different artifact. Verify real GPU idle and suspend behavior before claiming NVIDIA support.

## USB and permissions

Use the kernel's USB Ethernet interface. The BUSY Bar provides `10.0.4.20` over USB. Expect the Linux interface to have `10.0.4.21/24`; if the network manager does not supply it, the user configures that address on the verified USB interface without adding a gateway or DNS. The companion and installer do not change network configuration. Record the actual USB driver and address assignment on the test host before documenting distro-specific steps. [BUSY Bar HTTP API][busy-api]

Identify the unique up and running interface with that address and mask, confirm that its sysfs device ancestry belongs to USB, and record name, ifindex and link MAC. For both the listener and the outgoing firmware probe sockets, apply `SO_BINDTODEVICE` before bind; the probe also binds source `10.0.4.21`. Preserve the Mac's read-only `/api/transport` check for `usb` and `/api/status/device` check that `usb_mac` equals the host interface MAC. Reuse the existing IPv4 HTTP probe limits (750 ms and 4,096 bytes per call), with proxies and redirects disabled. Linux gets the MAC by interface index from the kernel. Share the five-second active probe and retry schedule, 100 ms local revalidation, post-header local confirmation before serving, and peer-IP check. If the local binding or identity changes, stop serving and validate again before rebinding. A kernel or policy that disallows interface binding fails closed. [Current USB probes][usb] · [Current HTTP loop][listen] · [Linux unprivileged socket binding change][bind-device]

Run as an ordinary user on kernels with unprivileged device binding (upstream 5.7 or later, or a distro backport). Use the existing host network namespace, read-only access to procfs and sysfs and standard user permissions for optional GPU telemetry. The systemd user unit sets `NoNewPrivileges=true`. The companion needs no raw USB device access, capabilities, root, writable sensor files or relaxed perf restrictions. A local firewall that blocks the approved USB interface is a setup error. Leave LAN, Wi-Fi and remote access out of this release. The link checks constrain the transport and peer. They do not provide cryptographic authentication.

## Packaging and resource budget

- Target `x86_64-unknown-linux-musl` as the first static Linux artifact. Prefer a locked Cargo release build on a Linux host with an existing musl toolchain and static HTTP probe dependencies. Check `file` and `readelf -lW -dW` for no dynamic interpreter or needed shared libraries, and test the binary on each supported distro. Static musl avoids a glibc floor. A glibc artifact would need an oldest supported build image and a separate compatibility check, so use it only if the static slice fails and the packaging choice is reapproved. The optional NVIDIA utility remains supplied by the user's driver.
- Keep Linux packaging under `companion/linux/` with a user unit and an idempotent script that installs a locally supplied, checksum-verified binary to `~/.local/bin/busymon-companion` and the unit under `~/.config/systemd/user/`. Default to explicit user activation and retain a foreground path for non-systemd distros or sessions without a user manager. Uninstall stops and removes only the service and binary it installed. Initial test candidates are Debian/Ubuntu and Fedora on x86-64, with an ordinary login session and the USB interface available. List only tested distro/driver combinations as verified. Hold arm64 artifacts, distribution packages and uploads for separate decisions.
- Budget on the representative x86-64 host with at most 32 logical CPUs: mean process CPU ≤1.0% of one logical core and peak RSS ≤16 MiB at 1 Hz with a physical Bar polling. Warm up for 10 minutes to fill the 600-sample history, then measure 5 minutes with the machine idle and the Bar live. Compute CPU from process CPU-time deltas over elapsed time and collect peak sampled RSS via `pidstat -u -r -p <pid> 1 300` or host procfs if pidstat is unavailable. Include child CPU and sample concurrent process-tree RSS when testing NVIDIA; record driver state, OS, CPU count, sample age and reconnect behavior. Measure both with USB attached and disconnected. These are acceptance targets pending measurement.

## Prior art

The local prototypes at `70cded4` and `723f568` predate the public 1.0.0 history. Reuse their procfs field choices, whole-device filtering, sysfs test-tree pattern and device-bound curl socket approach. The prototype handles sparse CPU input, counts 512-byte sectors, reads hwmon values and has tests for the idle GPU guard and firmware probe errors. Redo counter reset handling, dense per-core projection, USB ancestry validation, core boundaries and hardware coverage. Retain negative iowait handling without accepting all counter regressions. Its one-time sensor discovery keeps fan ordinals stable and is a reasonable first-release tradeoff. Its powercap counters and single AMD GPU path do not establish power or other GPU vendor coverage. The alternate PC support branch is earlier Linux work, the Windows branch is a separate platform, and the PC documentation branch records prototype expectations. Read these references without moving their history into the feature branch. [Prototype references follow from `723f568:companion/src/linux.rs:15–104,132–251,262–370,411–553` and `723f568:companion/src/usb/linux.rs:12–99`.]

## Verification and sequencing

1. Coordinate the shared extraction. Before any behavior changes, compare the original and extracted Mac synthetic feed byte for byte with fixed clocks, epochs and scenarios. Keep Mac native mapping tests, existing HTTP and history tests, the source install self-check and the installed Bar's parser tests. Review the extraction independently in its own public draft. On the approved Linux host, prove address assignment, unprivileged interface binding and the two firmware checks in the first USB slice before expanding collection and packaging.
2. Prove the Linux slice with at least two fixture trees under `core/tests/fixtures/linux/` containing `proc/` and `sys/`, including relative symlinks that have the same shape as the kernel trees. Replay at fixed times through `LinuxCollector → SampleSource → History → HTTP`; the first full interval must supply CPU, RAM, disk and network. Use one shared HTTP/JSON golden harness for the Mac synthetic observations and Linux fixtures. Include startup, catalogue changes, known null and unknown IDs, five-second buckets, gaps, restart and `after`; cover invalid input through existing parser tests and exercise actual Bar parsing against the fixture response. A recorded fixture must come from a permitted Linux host, include only needed file contents, and scrub device names or identities while preserving the relationships before checking it in. Label hand-authored fixtures accurately.
3. Expand fixture coverage to counter regressions and disappearance, sparse cores, hotplug, suspend, absent hwmon, stable fan numbering and GPU driver output. Assert disabled or denied probes never fabricate readings. Check the USB adapter with fixture discovery and mocked probe results. Prove the actual network path on hardware.
4. Record exact head SHA and commands from both macOS and Linux. Run `cargo build --workspace --locked`, `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo fmt --all -- --check`, plus the focused Bar feed tests and Linux fixture replay. Run an existing cross-target toolchain check if one is already available, and separately produce the native Linux musl release artifact. Bertha currently has Rust 1.100.1 and target support for `aarch64-apple-darwin` and `x86_64-pc-windows-msvc`; it lacks installed Linux Rust targets. Docker is installed on Bertha. Linux execution and package checks need an approved Linux environment with an existing toolchain.
5. On a linked Linux host with a physical BUSY Bar, record distro, kernel, CPU, GPU and driver, firmware, USB driver, address assignment and service user. Prove install/start/stop/uninstall and a repeated install from the release artifact. Observe the existing app polling and rendering CPU/RAM and disk/network as idle readings and then during controlled loads. Compare timings and raw values with ordinary Linux counters. Check unavailable, partly available and zero values, 1 s and 5 s graph windows, restart, suspend/resume, USB unplug/replug and listener isolation with a second network interface. Record the two firmware responses, fix any mismatch before declaring USB support, and capture the relevant Bar evidence privately. Prove each GPU and distro combination before advertising it.

## Risks and decisions for Jason

| Decision | Recommended option | Other viable option and impact |
| --- | --- | --- |
| Shared extraction | Land the single public extraction into `develop` before Linux implementation, then use it in this draft. Confirm who owns it and its expected base. | Approve the extraction in this Linux draft instead. This changes the Pro plan's separate-PR decision and increases the Linux review scope. |
| Native test host | Relink hotrod if it can attach a physical BUSY Bar and has the required Rust/musl tools. | Link another x86-64 Linux host with USB and an existing toolchain. A build-only host can verify the artifact but leaves transport, deployment and performance claims unverified. |

Launch depends on successful unprivileged Linux USB proof and the static package check. The previous prototype is useful design evidence, and fixture parity can be proved before Linux hardware is available. Hardware exposure, address assignment, GPU support, distro support and resource targets stay unverified until measured. Spec approval and the shared extraction decision are required before implementation starts.

[sample-loop]: ../../companion/src/main.rs#L70-L129
[mac-map]: ../../companion/src/main.rs#L132-L163
[descriptors]: ../../companion/src/metrics.rs#L4-L23
[mac-install]: ../../companion/README.md#install
[listen]: ../../companion/src/http.rs#L13-L76
[response]: ../../companion/src/http.rs#L235-L253
[requests]: ../../companion/src/http.rs#L164-L233
[id-rule]: ../../companion/src/metrics.rs#L41-L53
[bar-projection]: ../../bar/src/samples.ts#L4-L61
[peer]: ../../companion/src/http.rs#L78-L100
[epoch]: ../../companion/src/main.rs#L202-L205
[registration]: ../../companion/src/history.rs#L60-L101
[sort]: ../../companion/src/metrics.rs#L31-L36
[snapshot]: ../../companion/src/history.rs#L104-L163
[clock]: ../../companion/src/history.rs#L10-L22
[rows]: ../../companion/src/history.rs#L173-L226
[bar-validation]: ../../bar/src/samples.ts#L174-L262
[bar-dashes]: ../../bar/src/tiles.ts#L108-L114
[bar-state]: ../../bar/src/main.ts#L10-L12
[mac-cpu]: ../../companion/src/native.rs#L68-L100
[mac-gpu]: ../../companion/src/main.rs#L37-L68
[mac-ssd]: ../../companion/src/native.rs#L147-L214
[fan]: ../../companion/src/metrics.rs#L160-L166
[mac-feed]: ../../companion/README.md#get-v2samples
[metric-map]: ../../companion/src/metrics.rs#L79-L152
[usb]: ../../companion/src/usb.rs#L12-L131
[proc]: https://docs.kernel.org/filesystems/proc.html
[diskstats]: https://docs.kernel.org/admin-guide/iostats.html
[blockstat]: https://docs.kernel.org/block/stat.html
[netstats]: https://docs.kernel.org/networking/statistics.html
[hwmon]: https://docs.kernel.org/hwmon/sysfs-interface.html
[coretemp]: https://docs.kernel.org/hwmon/coretemp.html
[k10temp]: https://docs.kernel.org/hwmon/k10temp.html
[amdgpu]: https://docs.kernel.org/gpu/amdgpu/thermal.html
[nvidia]: https://docs.nvidia.com/deploy/nvidia-smi/index.html
[i915-hwmon]: https://github.com/torvalds/linux/blob/master/Documentation/ABI/testing/sysfs-driver-intel-i915-hwmon
[xe-hwmon]: https://github.com/torvalds/linux/blob/master/Documentation/ABI/testing/sysfs-driver-intel-xe-hwmon
[drm-stats]: https://docs.kernel.org/gpu/drm-usage-stats.html
[linux-clock]: https://man7.org/linux/man-pages/man2/clock_gettime.2.html
[busy-api]: https://docs.busy.app/bar/dev/http-api
[bind-device]: https://github.com/torvalds/linux/commit/c427bfec18f2190b8f4718785ee8ed2db4f84ee6
