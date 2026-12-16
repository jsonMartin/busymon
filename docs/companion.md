# The companion

The companion, `busymon-companion`, is the program that runs on your Mac. It takes a reading once a second, keeps the latest 600 in memory, and serves them to the BUSY Bar over the USB link. It runs as your regular user and needs no elevated privileges.

- [How the parts fit](#how-the-parts-fit)
- [Where readings come from](#where-readings-come-from)
- [Readings on a Mac](#readings-on-a-mac)
- [The feed](#the-feed)
- [Security model](#security-model)
- [Privacy](#privacy)
- [Known limits](#known-limits)

## How the parts fit

```mermaid
flowchart LR
  subgraph mac [Your Mac]
    source[Source<br/>one reading a second] --> history[History<br/>latest 600 samples, in memory]
    history --> listener[Listener<br/>10.0.4.21:47210]
  end
  subgraph bar [BUSY Bar]
    app[BusyMon app] --> display[Display]
  end
  app -- "GET /v2/metrics and /v2/samples, over USB" --> listener
```

The BUSY Bar appears to the Mac as a USB network interface. The Mac's end of that link is `10.0.4.21` and the Bar's end is `10.0.4.20`. The Bar app polls the companion, then applies your display units, colors and layout. The companion knows nothing about pages or settings.

## Where readings come from

| Source | Where the readings come from |
| --- | --- |
| Native | [macmon](https://crates.io/crates/macmon) 0.12.2, linked in as a library and sampled in-process. CPU and per-core utilization are busy Mach CPU ticks divided by all CPU ticks. GPU utilization is the graphics driver's Device Utilization. |
| Synthetic | Built-in scenarios with fixed or cycling values, used for screenshots and tests. See [Synthetic capture data](../companion/README.md#synthetic-capture-data). |

A metric appears in the feed after its first successful reading. A Mac without a given sensor has no such metric, and the Bar app shows a dash for that reading.

## Readings on a Mac

| Widget | What to expect |
| --- | --- |
| CPU, per-core CPU, GPU, RAM, network | Works |
| Memory pressure | Works where macOS reports it |
| Power | Works. Uses chip power when system power is unavailable. |
| Power split | Shows CPU, GPU and Neural Engine power where available. The total (**P**) requires a system power reading and uses a fixed scale for the Mac. |
| SSD | Works. Uses aggregate disk I/O when internal SSD rates are unavailable. |
| Temperatures | Works where sensors are available |
| Fans | Works where fans report speeds |

## The feed

The companion serves two read-only HTTP routes on `10.0.4.21:47210`:

| Route | Returns |
| --- | --- |
| `GET /v2/metrics` | The catalogue of readings this Mac has |
| `GET /v2/samples` | A window of samples for the metrics you ask for, at 1-second or 5-second steps |

The full reference, with request parameters, response shapes and cursor rules, is in the [companion README](../companion/README.md#get-v2metrics).

## Security model

The companion listens on `10.0.4.21:47210` after confirming that an active Mac interface has `10.0.4.21/24`, that the Bar reports `usb` transport, and that the interface MAC matches the firmware's `usb_mac`. It repeats the checks and closes the listener if they fail, then retries after five seconds.

The listener serves `GET /v2/metrics` and `GET /v2/samples` to the TCP peer at `10.0.4.20`. It returns `403` for other peers, `404` for unknown paths, `405` for other methods on those routes, and `400` for malformed requests. The listener never parses request bodies. Before a `400` or `405` reply, it discards up to 64 KiB already queued on the socket without waiting for more.

The listener binds to `10.0.4.21:47210` and answers `403` to any peer whose source address is not `10.0.4.20`. Access from a second device has not been tested. See [Known limits](#known-limits).

## Privacy

The companion keeps the latest 600 readings in memory and writes no history to disk. It serves samples to the Bar's USB address, `10.0.4.20`, after checking the USB link. The Bar app requests samples from `10.0.4.21` and calls its own firmware. BusyMon sends no data to the internet during use.

The readings are system and hardware metrics: utilization overall and per core, memory, power, temperatures, fan speeds, and disk and network rates. The companion does not collect process names, file contents or the contents of network traffic.

When you run the companion in a terminal, it prints a status line after each successful `/v2/samples` response, with the sample age and, when available, the current GPU utilization and disk write rates. That line is the quickest way to see whether samples are flowing. The login item that the installer creates discards that output.

## Known limits

- The companion supports Apple Silicon Macs.
- Network readings include the Bar's USB traffic and traffic on macOS's `awdl0` interface.
- The companion recognizes the Bar by its address, its reported `usb` transport and the interface's MAC address, but does not check that the interface is a USB device. While the Bar is unplugged, a network that gives the Mac `10.0.4.21/24` could pose as the Bar and read the companion's readings. If that matters to you, run the companion only while the Bar is connected. The login item restarts the companion when it stops, so to start and stop the companion yourself, install with the `--no-autostart` option and press Ctrl+C in its terminal to stop it. A stricter check is on the [roadmap](../ROADMAP.md).
- A process on the Mac that keeps opening idle connections to the companion's port can delay the Bar's readings. It cannot read them.
- Prebuilt companion downloads are unavailable. A prebuilt Mac download would need Developer ID signing and notarization first, so the companion is distributed as source.
