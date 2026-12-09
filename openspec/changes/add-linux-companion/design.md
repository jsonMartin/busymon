## Architecture

```mermaid
flowchart LR
    Mac["Mac collector"] --> History["Shared metric catalogue and history"]
    Linux["Linux collector"] --> History
    History --> Feed["Shared v2 HTTP server"]
    USB["Verified USB adapter"] --> Feed
    Bar["Installed BUSY Bar app"] -->|USB requests| Feed
```

Use the separate GPL-3.0-only Cargo workspace extraction before implementing Linux. The `busymon-core` library in `core/` owns `Metric`, `Observation`, `SampleSource::sample(&mut self)`, common descriptors, `History`, `Step` and v2 HTTP. Select the collector and public USB adapter at compile time. The binary owns CLI and activation, so callers can sample the Mac without opening a listener.

Keep Mach, IOKit, macmon and its fan type behind the Mac target boundary. Preserve first sample delay, GPU-before-macmon ordering, cadence, backoff, timebase, native values and the Mac install path. Use the existing wire fields and Linux sources in the [companion notes](../../../docs/research/linux-companion-notes.md).

## Collection and time

Collect at 1 Hz outside the history lock and independent of USB. Compare clock deltas across ticks to catch suspend even without a cursor gap. Under the lock, compare the current paired clocks to collection start. The boottime reading that passes this check timestamps the sample. Share this lock with five-second closure so a publication cannot amend a closed row. Inject clocks to test both lock orders. Keep Mac timing behavior as it is.

Choose an eligible GPU at startup by present utilization source, boot VGA, then lowest PCI address. Keep that identity. The power guard applies before reading any GPU channel and again before publishing queued output. This lets devices with runtime suspend remain idle.

## USB and response lifetime

Use the host's USB Ethernet interface. Identify the Bar by interface name, ifindex, USB path and MAC plus the firmware checks. Pin the probes and listener to that link. The checks complete before listen and issue a boottime deadline that bounds each response. Per-write revalidation allows already-queued bytes to arrive and closes the stream at the first failed check. The Bar rejects an incomplete body while retaining its previous sample.

Unprivileged device binding needs Linux 5.7 or a distro backport that allows it. Read procfs and sysfs with existing user permissions. The physical link is the transport boundary. The collector requires no relaxed perf permissions. Address or firewall setup is external.

## Package and verification

Static musl linkage includes the HTTP probe dependencies. Preflight the binary checksum and both destination ownership checks before mutating files or service state. Track installed files by digest and replace owned contents atomically. Debian/Ubuntu and Fedora on x86-64 are test candidates. Advertise only verified combinations.

Prove the first musl slice with the unchanged Bar before optional sensors. Use fixtures for protocol, timing and counter coverage. Record exact commands, revision, hardware, firmware, OS, kernel, tools and measured values. Capture Bar behavior privately.
