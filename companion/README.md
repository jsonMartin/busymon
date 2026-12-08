# BusyMon companion

## Install

Use an Apple Silicon Mac with the Rust toolchain and Apple's command line developer tools. Install Rust with [rustup](https://rustup.rs/) if you need Cargo.

```sh
cargo install --git https://github.com/jsonMartin/busymon --locked busymon-companion
busymon-companion
```

You can also use the installer, which builds the companion and sets it to start at login: see [Setup](../docs/setup.md#with-the-installer). Cargo normally installs the command in `~/.cargo/bin`. Add that directory to your `PATH` if your shell cannot find the command.

When macOS Application Firewall prompts about incoming connections on first run, choose **Allow** so the Bar can reach the companion over USB. Keep the companion running in the terminal while using live readings. Press Ctrl+C to stop it.

## Feed

Run `cargo run --manifest-path companion/Cargo.toml` from the project root on a supported Apple Silicon Mac. The companion requires no elevated privileges. It samples with macmon 0.12.2 in-process at 1 Hz and keeps the latest 600 samples in memory. The Bar polls this endpoint over its USB Ethernet link and applies display units and settings.

## GET /v2/metrics

Use `http://10.0.4.21:47210/v2/metrics` to discover available readings. This path takes no query. Each metric appears after its first successful reading and stays registered for the lifetime of the companion. Metrics are sorted by family and numeric instance. An optional `max` such as total RAM or a fan's rated speed is latched when it first becomes available.

```json
{
  "v": 2,
  "epoch": 4835934278295,
  "features": [],
  "metrics": [
    {"id": "cpu", "name": "system.cpu.utilization", "unit": "1"},
    {"id": "mem.used", "name": "system.memory.usage", "unit": "By",
     "attrs": {"system.memory.state": "used"}, "max": 34359738368}
  ]
}
```

## GET /v2/samples

Use `http://10.0.4.21:47210/v2/samples?step=1&m=cpu,mem.used,fan.0` for a 72-second window. `step=5` returns a six-minute window at five-second steps. Supply `step` and `m` once each. Use raw commas between distinct metric IDs. `cols` lists the known IDs in request order, and `missing` lists the IDs the companion has yet to register. Add `after=<cursor>` for incremental rows, using the previous `last` for the **same step and metric list**. Start without `after` when the metric list or returned columns change. On a new epoch, refetch the catalogue and both windows. An epoch changes when the catalogue changes or the companion restarts.

```json
{
  "v": 2,
  "epoch": 4835934278295,
  "step": 5,
  "last": 3,
  "age": 412,
  "cols": ["cpu", "mem.used"],
  "missing": ["fan.0"],
  "cur": [0.12375, 22000000000],
  "rows": [[3, 0.1205, 21900000000]]
}
```

`cur` follows `cols`. The feed keeps raw precision for unit conversion and threshold comparisons. CPU and per-core utilization use busy Mach CPU ticks divided by all CPU ticks. GPU uses the driver's Device Utilization, read before macmon at each sample. Network rates include the Bar's own USB link and `awdl0`. The internal SSD (`disk.0.r`, `disk.0.w`) and all disks (`disk.r`, `disk.w`) have independent rates and history, as do system power (`power.sys`) and chip power (`power.chip`).

When `cols` includes `power.sys`, the response can also include `"power_scale": {"source": "table", "watts": 385.0}`. Watts are positive and finite. This optional metadata supplies the top of the Power split **P** graph without changing metric values, projections, cursors or the catalogue epoch. Older clients can ignore it.

The `table` source requires a matching chip brand and model identifier from macOS. It uses Apple's measured wall-power figures for the documented [Mac mini configurations](https://support.apple.com/en-us/103253) and [Mac Studio configurations](https://support.apple.com/en-us/102027). These measurements describe the whole computer under Apple's test conditions. The chip and model strings stay on the Mac. Other models, including laptops, use `peak_hold` once the companion sees a positive, finite system power reading. The scale rises with new peaks, holds them for 75 seconds, then halves the remaining distance to the current reading every 60 seconds of monotonic time between valid readings no more than 1.5 seconds apart. Decay pauses during gaps. A new peak on the first returning reading can raise the scale immediately.

`mem.pressure.level` carries the latest macOS memory-pressure state when available. Its values are `1` for normal, `2` for warning, and `4` for critical. Use `cur` for this state because historical five-second buckets average samples. `mem.pressure` remains the numeric pressure reading.

`age` is milliseconds since the newest sample measured with the Mac's monotonic clock. Before the first sample, `age` is null, `last` is `0`, `cols`, `cur` and `rows` are empty, and all requested IDs are `missing`.

Each `rows` entry begins with the cursor followed by the same columns. Cursors start at `1` for each step. For `step=1`, `last` is the latest sample cursor. For `step=5`, it is the latest closed bucket, which can advance during a sampling outage. A response includes available rows in the 72 positions ending at `last`, in ascending order and strictly above `after`. An absent row is a gap. A null column is an unavailable value. A 5-second bucket averages the available values in each column. It closes when its last tick receives a sample or can no longer receive one. `cur` always carries the newest 1-second sample. A sample interval greater than 1.5 seconds skips the appropriate number of single-second positions. The clock continues during Mac sleep so history keeps those gaps.

The listener starts after confirming the Mac's `10.0.4.21/24` interface, the firmware's `usb` transport, and the interface MAC against the firmware's `usb_mac`. It regularly repeats the checks, closes the listener when a check fails, and retries after five seconds. Only the Bar's TCP peer address `10.0.4.20` can receive the feed. Errors have empty bodies. `403` is a denied peer, `404` an unknown route, `405` a method other than `GET` on a feed route, and `400` malformed headers, body framing, or query values. Request bodies are never consumed. A response uses `Connection: close` and `Cache-Control: no-store`.

## Synthetic capture data

Run one companion at a time. From the project root, select a scenario with the same 1 Hz history, USB listener and peer checks as the native source.

```sh
cargo run --manifest-path companion/Cargo.toml -- --synthetic steady
cargo run --manifest-path companion/Cargo.toml -- --synthetic ramp
cargo run --manifest-path companion/Cargo.toml -- --synthetic missing
cargo run --manifest-path companion/Cargo.toml -- --synthetic mixed-pages
```

- `steady` supplies fixed values for every metric family, with 12 logical CPUs and two fans.
- `ramp` varies readings on a 20-sample cycle.
- `missing` omits GPU utilization, SSD writes, GPU temperature and RX from the catalogue. CPU is registered and reads null for the last three of every 12 samples.
- `mixed-pages` varies the readings around the approved mock values on a 20-sample cycle for the dial-paging capture.

Values use the same raw units as the native source. Each run begins at the first sample of the scenario. Allow the companion to collect history before capturing filled graphs.

## Checks

```sh
cargo test --manifest-path companion/Cargo.toml
cargo test --manifest-path companion/Cargo.toml -- --ignored --nocapture
```

The second command checks the native sampler on this Mac and performs the two read-only firmware probes on the connected Bar. Those checks run without opening the companion listener.
