# Linux companion notes

These tables and checks support the stage-one [Linux companion change](../../openspec/changes/add-linux-companion/proposal.md).

## Shared core

Use a public GPL-3.0-only Cargo workspace with `busymon-core` in `core/` and the existing `busymon-companion` binary. In the separate extraction, core owns `Metric`, `Observation`, `SampleSource::sample(&mut self)`, common descriptors, `History`, `Step`, v2 serialization and HTTP parsing and serving. Expose the target-specific USB adapters so a caller can use the Mac collector without opening a listener. Move Mach, IOKit, macmon and Mac fan types behind the macOS target boundary. Keep the Mac first sample delay, GPU-before-macmon order, cadence, backoff, timebase, native values and installer behavior. Inject clocks for fixture replay. [Sampler][main] · [Metrics][metrics] · [Mac installer][install]

## Wire contract

| Part | Existing v2 behavior |
| --- | --- |
| Transport | TCP `10.0.4.21:47210`, USB peer `10.0.4.20`. Replies use HTTP/1.1, `Content-Length`, `Connection: close` and `Cache-Control: no-store`; success is JSON. |
| Metrics request | `GET /v2/metrics` accepts no query, including a bare `?`. |
| Samples request | `GET /v2/samples` requires `step=1\|5` and `m` once each, plus optional decimal `u64` `after` once, default 0. `m` is a distinct, nonempty list of raw comma-separated IDs. An ID is at most 32 ASCII characters with one to three nonempty dot-delimited segments using `a-z0-9_-`. No unknown fields or encoded separators. The Bar selects up to 48 IDs; the server allows a 4,096-byte head and 32 headers. |
| Errors | Empty bodies. `403` for a denied peer, `404` for an unknown path, `405` with `Allow: GET` for the wrong method, `400` for invalid headers or query. Accept at most one literal `Content-Length: 0`, reject `Transfer-Encoding`, and read only headers. Invalid USB verification closes the connection. |
| Catalogue | `v: 2`, random initial 53-bit `epoch`, `features: []`, and `metrics` sorted by family, optional numeric instance and full ID. Register the descriptor on the first finite reading, latch its first positive finite `max`, and advance the epoch once per batch that changes the catalogue, wrapping at 53 bits. Omit absent `attrs` and `max`. |
| Sample projection | Echo `v`, `epoch` and `step`. `cols` and `missing` each preserve request order. `cur` contains latest one-second values in column order at both steps. `age` is whole milliseconds since the newest sample, or null before publishing. Before publishing, `last` is 0, all requested IDs are missing and `cols`, `cur` and `rows` are empty. |
| Cursors and windows | `last` tracks the newest one-second cursor or latest closed five-second bucket. Cursors start at 1 per step. `rows` are tuples `[cursor, ...values]` over the latest 72 positions in order and strictly after `after`. Gaps have no row. Five-second rows average available readings per column. A column without values is null. The cursor can advance during an outage on step 5. Gaps use existing rounding when elapsed time exceeds 1.5 seconds. The client drops its projection on epoch mismatch and restarts its window when the step or projection changes. |

[HTTP parser and server][http] · [History and projections][history] · [Bar polling][bar-poll] · [Bar validation][bar-feed]

## Metric mapping

| ID | Existing name, units and attributes | Linux source or fallback |
| --- | --- | --- |
| `cpu`, `cpu.N` | `system.cpu.utilization`, `1` (0–1); `cpu.logical_number: N` for a core | `/proc/stat` aggregate and sparse kernel CPU numbers. |
| `gpu` | `hw.gpu.utilization`, `1` (0–1); `hw.id: gpu0`, `hw.gpu.task: general` | AMD or NVIDIA as listed below. |
| `mem.used` | `system.memory.usage`, `By`; `system.memory.state: used`, `max` is total bytes | `MemTotal - MemAvailable`, times 1,024 for bytes. Missing or inconsistent totals leave the value unavailable. |
| `disk.r`, `disk.w` | `system.disk.io`, `By/s`; `disk.io.direction: read\|write` | Whole device-backed disk sector deltas. |
| `temp.cpu`, `temp.gpu` | `hw.temperature`, `Cel`; `hw.id: cpu0\|gpu0` | CPU package hwmon and the selected GPU sensor. |
| `fan.N` | `hw.fan.speed`, `rpm`; `hw.id: fanN`, optional rated `max` | hwmon `fanN_input`. Set `max` only with a documented rated ceiling. |
| `net.rx`, `net.tx` | `system.network.io`, `By/s`; `network.io.direction: receive\|transmit` | Device-backed non-loopback byte counters, including the Bar link. |
| `mem.pressure`, `mem.pressure.level`, `disk.0.r`, `disk.0.w`, `power.sys`, `power.chip`, `power.cpu`, `power.gpu`, `power.ane`, `power.dram` | Existing Mac IDs | Omit. PSI, package energy, board power and a guessed internal SSD do not have matching semantics. Load average has no v2 ID. |

The Bar displays dashes and gaps for missing readings and `DSK` for aggregate full-width disk I/O. Its existing stale-feed wording remains. Default pages reserve 18 of 48 request slots for fixed metrics. That leaves 30 CPU cores without fans or 28 with two projected fans. The per-core peak reflects the projected cores. [Metric descriptors][metrics] · [Bar selection][bar-feed] · [Rendering][bar-tiles]

## Collection details

- CPU busy is the sum of user, nice, system, IRQ and softirq deltas divided by the total through steal. Idle, iowait and steal belong only in the denominator. Ignore guest fields already included by the kernel. Treat a backwards iowait delta as zero and reject other regressions and zero totals. [Linux procfs][proc]
- Use device-backed whole disks and exclude partitions, loop or RAM disks, and stacked devices. Key disk baselines by major/minor, resolved path and `diskseq` if exposed. Confirm identity before and after reading diskstats. A replacement may reuse an identity on a kernel without `diskseq`. Convert sectors using 512 bytes and actual elapsed seconds. Key network baselines by ifindex and resolved device. Exclude virtual overlays that double-count traffic. Sum valid deltas per direction. A direction without a valid pair is unavailable. [Disk accounting][disk] · [Block units][block] · [Disk generation][diskseq] · [Network statistics][net]
- Use the hottest physical CPU package reading in Celsius. Prefer Intel `coretemp` package labels and AMD `k10temp` `Tdie`; accept other driver-documented physical package channels. Convert millidegrees by dividing by 1,000. Discover fans once at startup by resolved device and numeric channel, retaining ordinals across outages. Honor sensor fault flags. [hwmon][hwmon]
- Select an eligible GPU at startup with a present supported source. Prefer utilization, then boot VGA, then the lowest PCI address. Keep that identity throughout the process. On AMD amdgpu accept `gpu_busy_percent` in 0–100, divide by 100 and use device hwmon `temp1_input` for the primary sensor. NVIDIA uses a fixed CSV query for `utilization.gpu` and `temperature.gpu` on that PCI ID. Intel i915 and xe supply only documented GPU-package hwmon temperature. Nouveau, radeon, unreadable channels and unknown power states supply no values. Discover GPU fan channels only on the selected GPU. The power guard also covers temperature and fan ceiling reads. [AMD GPU][amdgpu] · [NVIDIA CLI][nvidia] · [Kernel runtime power][rpm]
- Invoke the installed NVIDIA helper directly with fixed arguments. Allow one in flight, with a 250 ms deadline and bounded output, killing and reaping timeouts off the main sampling path. Consume a result once, within 1.25 seconds of query start, only for the same device and suspend interval, and only after rechecking `power/control=on` and `power/runtime_status=active`. Missing utility, denial, timeout and invalid or `N/A` values only affect the relevant GPU readings.

## USB, packaging and evidence

- The USB network interface must be up and running, with the exact prefix. Verify the hardware-recorded USB vendor and product IDs plus interface class, subclass and protocol. Pin probes and listener to this interface. The identity includes interface name and index, USB path and link MAC. The two read-only firmware probes require `usb` transport and an exact match of the host link MAC with `usb_mac`. Bound each call to 750 ms and 4,096 bytes, with no proxy or redirect. Record the USB driver, address assignment, app and firmware on hardware. If the network manager does not supply the host address, configure `10.0.4.21/24` on the verified interface without gateway or DNS. Run in the host network namespace with read-only procfs and sysfs. A Linux 5.7 or newer kernel or a backport must permit unprivileged device binding. [USB firmware checks][usb] · [Kernel binding change][bind] · [BUSY Bar HTTP API][busy]
- Package under `companion/linux/`. Verify the local binary against the expected SHA-256 emitted by its artifact build. Install the binary to `~/.local/bin/busymon-companion` and the optional unit to `~/.config/systemd/user/`. Track file ownership with digests, replace owned files atomically, and stop or remove only owned files. Failed integrity or ownership checks preserve both files and service activation, including for a user-edited unit or binary. Verify explicit start and stop, and foreground operation without a user manager. [systemd unit options][systemd]
- Record exact commit, commands and output. Run `cargo build --workspace --locked`, `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo fmt --all -- --check`, with focused Bar feed tests. Run cross-target builds where the toolchain already exists. Use `file` and `readelf -lW -dW` to verify the musl artifact. Record distro, kernel, architecture, service user, driver and measured budgets. Advertise only tested combinations.
- Replay at least two procfs and sysfs trees in `core/tests/fixtures/linux/` with realistic relative symlinks. Keep recorded fixtures limited to necessary readings and scrub device identifiers without losing relationships. Label hand-authored fixtures. Cover malformed HTTP, startup, catalogue and cursor behavior, unavailable values, disk replacement and sparse CPUs, GPU power gating and stale results. Verify timed and partial writes through the Bar reader. Capture the first full window, cursor, next `after`, live rendering and controlled load on the installed Bar. Verify recovery after fresh USB verification, restart, suspend and unplug/replug. Check zero readings, isolation with a second interface and sample-free journal output.
- On a representative x86-64 host with at most 32 logical CPUs, warm for 10 minutes and measure for 5 minutes at idle with the physical Bar polling. Divide the sum of parent and reaped-child CPU-time deltas by the wall-clock interval. Mean CPU must be at most 1.0% of one core and peak RSS at most 16 MiB, with helper costs included. Repeat with USB disconnected. Compare matched GPU power runs, showing publication on every measured enabled tick. Use runtime state, residency and non-waking idle-power measurements for every GPU on the host. [Process accounting][rusage]

[main]: ../../companion/src/main.rs#L70-L170
[metrics]: ../../companion/src/metrics.rs#L79-L166
[install]: ../../companion/README.md#install
[http]: ../../companion/src/http.rs#L13-L253
[history]: ../../companion/src/history.rs#L60-L163
[bar-poll]: ../../bar/src/main.ts#L194-L240
[bar-feed]: ../../bar/src/samples.ts#L4-L262
[bar-tiles]: ../../bar/src/tiles.ts#L356-L365
[usb]: ../../companion/src/usb.rs#L12-L131
[proc]: https://docs.kernel.org/filesystems/proc.html
[disk]: https://docs.kernel.org/admin-guide/iostats.html
[block]: https://docs.kernel.org/block/stat.html
[diskseq]: https://www.kernel.org/doc/Documentation/ABI/testing/sysfs-block
[net]: https://docs.kernel.org/networking/statistics.html
[hwmon]: https://docs.kernel.org/hwmon/sysfs-interface.html
[amdgpu]: https://docs.kernel.org/gpu/amdgpu/thermal.html
[nvidia]: https://docs.nvidia.com/deploy/nvidia-smi/index.html
[rpm]: https://docs.kernel.org/power/runtime_pm.html
[bind]: https://kernel.googlesource.com/pub/scm/linux/kernel/git/stable/linux/+/c427bfec18f2190b8f4718785ee8ed2db4f84ee6
[busy]: https://docs.busy.app/bar/dev/http-api
[systemd]: https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#StandardError=
[rusage]: https://man7.org/linux/man-pages/man2/getrusage.2.html
