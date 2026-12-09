# Roadmap

BusyMon is a long-lived project. Version 1 shipped in December 2026, and work continues after it. This file tracks what is planned. Ideas and requests are welcome as [GitHub issues](https://github.com/jsonMartin/busymon/issues).

| Section | What it means |
| --- | --- |
| [Version 1](#version-1-december-2026) | Shipped in version 1 |
| [Soon after version 1](#soon-after-version-1) | Small additions that may follow the release closely |
| [Next](#next) | Planned, in rough order of intent |
| [Considering](#considering) | Ideas being weighed, with no commitment |

The **Version 1** section lists what ships in version 1. Later sections cover work in review and planned additions. The [README](README.md) and [docs](docs/) describe only what ships today.

## Version 1: December 2026

What version 1 is:

- Eleven widgets: CPU, per-core CPU, GPU, RAM, memory pressure, power, power split, SSD, temperatures, fans and network
- Nine pages, each with one of five layouts and a widget of your choice in each slot
- A fixed color or your own threshold colors and levels for every widget
- Page rotation by page, widget pair or single widget, with the interval set in the Bar's settings or with the dial
- DEMO with simulated, labeled readings when no companion answers
- A companion for Apple Silicon Macs that samples once a second, keeps readings in memory and serves them to the Bar's address on its USB link
- An installer for the companion with a dry run, start at login and an uninstall

The last work that went into the release:

- [x] Network speeds in bytes or bits per second, temperatures in Celsius or Fahrenheit, and a Show units switch
- [x] Network and SSD graphs that scale to the busiest second on screen, with a small floor so an idle Mac stays flat
- [x] Turn the dial while ROTATE ON is showing to change the rotation interval
- [x] Full-width readings anchored to the edges: the first starts right after the title and the second ends at the right edge
- [x] Taller full-width network, SSD and temperature graphs, drawn as lines
- [x] A new icon
- [x] Full-width graphs that hold each burst for a second, give both network or SSD lines one scale, and fit temperatures to the readings on screen
- [x] A welcome on first launch, and DEMO that starts by itself when the companion does not answer
- [x] Temperature lines in fixed colors, purple for CPU and blue for GPU, with the readings colored by level
- [x] Updated catalog screenshots

## Soon after version 1

- Version 1.0.1 sets a fixed ceiling for the Power split total on Macs. Estimated scales for Linux and Windows follow once the Mac scale is working.
- Graph styles you can choose per widget, such as lines or mirrored lanes, on every layout
- A richer RAM page that splits memory into app, wired and compressed, with swap

## Next

- **Linux and Windows companions.** Both are written and in review. The Linux companion is tested over a simulated link, and the Windows companion compiles but has not been run on Windows. They follow version 1, each with its own installer path.
- **Manage pages on the Bar.** Pick a layout, then a widget for each slot, and keep any number of pages in any order. Each widget's own settings stay in the Bar's settings.
- **Threshold alerts in BusyMon.** When a reading passes a level you set, BusyMon jumps to its page and highlights it.
- **Recent peaks on narrow tiles and the grid.** CPU, GPU, RAM, memory pressure and power mark their highest reading of the last minute, with a dotted line on graphs and a marker on the grid's meter. A tile that shows 15 seconds of history, or none, then still shows how now compares with the last minute.
- **A menu bar app.** The companion becomes a menu bar app with start at login and a status display, on macOS first, then Linux, starting with Omarchy, and possibly Windows. The BUSY Bar becomes optional: the app is useful on its own and drives the Bar when one is connected.
- **Usage analysis.** Describes in plain language how your system has been performing and which apps use the most resources. It runs offline on your Mac with Apple's Foundation Models by default, and you can choose to route it to another AI provider instead.
- **Wi-Fi connection.** Use BusyMon without the cable, with your Mac and Bar on the same local network. You turn on HTTP API access and set a password in the Bar's web interface. BusyMon stores the Bar's address and that password, keeping the password in the Keychain on macOS, and sends it in the `X-API-Token` header that the [BUSY HTTP API](https://docs.busy.app/bar/dev/http-api) requires over Wi-Fi. It falls back cleanly when the Bar drops off the network.
- **A stricter Bar check in the companion.** The companion will confirm that its interface is the Bar's USB connection and refuse other connections without waiting on them. See [Known limits](docs/companion.md#known-limits).

## Considering

- The companion as a data source for other BUSY Bar apps
- Threshold alerts that take over the Bar while another app is open, if the firmware allows it
- A log scale for network graphs, so small traffic stays visible next to large bursts
- Longer graph windows, such as 6 or 10 minutes, with the companion keeping each interval's peak
- Low, average and high readings as numbers on a full-width page
- Signed, notarized companion downloads, so installing needs no Rust toolchain
- A message other than **NO MAC** when the companion runs on a PC
