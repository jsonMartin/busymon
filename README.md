<h1 align="center">BusyMon</h1>

<p align="center"><strong>How busy is your machine? Monitor it on your desk.</strong></p>

<p align="center">
  See what your Mac is doing during a build or a render without switching windows.<br>
  A small companion samples your Mac once a second, and your <a href="https://busy.app/">BUSY Bar</a> shows CPU, GPU, memory,<br>
  power, disk, temperatures, fans and network over USB.
</p>

<p align="center">
  Tested on Apple Silicon Macs. <strong>Linux and Windows support is coming soon.</strong> No computer nearby? The Bar runs a labeled DEMO by itself.
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="docs/setup.md">Setup guide</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/troubleshooting.md">Troubleshooting</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <img alt="BusyMon 1.2.0 shows CPU at 78%, GPU at 63% and RAM at 64% above their history graphs" src="docs/media/feature-live.png" width="860">
</p>

<p align="center"><sub>The default three-column page with simulated readings. <a href="docs/media/tour.gif">Watch the 30-second tour from version 1.1.</a></sub></p>

> [!IMPORTANT]
> **macOS on Apple Silicon is the only fully tested and supported platform. Linux and Windows support is coming soon and has not been fully tested yet.**

<p align="center">
  <a href="LICENSE"><img alt="License: GPL-3.0-only" src="https://img.shields.io/badge/license-GPL--3.0--only-2ea44f"></a>
  <img alt="Live readings need an Apple Silicon Mac" src="https://img.shields.io/badge/companion-Apple%20Silicon%20Mac-555">
  <a href="ROADMAP.md"><img alt="Linux and Windows support is coming soon" src="https://img.shields.io/badge/Linux%20%26%20Windows-coming%20soon-1f6feb"></a>
  <a href="https://github.com/jsonMartin/busymon/releases"><img alt="Latest version" src="https://img.shields.io/github/v/tag/jsonMartin/busymon?label=version"></a>
</p>

## Quick start

**1.** Install the BusyMon app on your BUSY Bar from the BUSY Bar Apps Catalog first: see [step 1 of Install](#bar-app).

**2.** Install the companion on your Apple Silicon Mac:

```bash
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash
```

**3.** Connect the Bar by USB and start it on the Bar: switch to **Apps**, select **BusyMon** and press **Start / Pause**.

The installer sets up Rust and Apple's command line developer tools if they are missing. If Apple's installer opens, choose **Install** and leave the command running. [Install](#install) has the full requirements and every option.

## Install

You need a BUSY Bar with current firmware and an Apple Silicon Mac. The companion builds with [Rust](https://rustup.rs/) 1.88 or newer and Apple's developer tools. The installer sets up either prerequisite if it is missing.

> **Try it first.** Put only the Bar app on the Bar (step 1) and open it. With no companion answering, BusyMon starts a labeled DEMO of every page after about three seconds.

<a name="bar-app"></a>**1. Install BusyMon from the [BUSY Bar Apps Catalog](https://apps.busy.app/).** Bar app updates also come from the catalog.

**2. Install the companion on your Mac.** One command builds the companion and sets it to start at login.

```sh
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash
```

**3. Plug in and open.** Connect the BUSY Bar by USB. On the Bar, switch the mode selector to **Apps**, select BusyMon and press **Start / Pause**. Choose **Allow** if macOS asks about incoming connections. You are connected when the yellow **DEMO** label disappears and the readings keep updating. If the label stays, see [Troubleshooting](docs/troubleshooting.md).

<details>
<summary>What the installer does, and its options</summary>

The installer builds `busymon-companion` with Cargo, puts it in `~/.local/bin`, and sets it to start at login. The companion and its login item are installed for your user, and the script refuses to run as root. Apple's own installer installs the developer tools system-wide when needed. The Mac metrics reader, macmon, is compiled into the companion.

- Add `-s -- --dry-run` after `bash` to see everything it would do while changing nothing.
- Add `-s -- --uninstall` after `bash` to remove it again.
- Add `-s -- --no-autostart` after `bash` to run the companion yourself. If you installed with `--prefix DIR`, include the same `--prefix DIR` to remove its login item.
- If Apple's developer tools are missing, the script opens Apple's installer and waits for it to finish. Choose **Install** in that window, or press Ctrl+C in Terminal to stop waiting. If the selected tools are incomplete or unusable, finish the installation or repair the tools, then rerun the script.
- If Cargo is missing, the script runs `brew install rust` when Homebrew is available. Otherwise, it installs Rust for your user with [rustup](https://rustup.rs/) 1.29.0 after verifying its SHA-256 against a pinned value. It leaves your shell profile alone.
- Prefer to read it first? It is one file, [`install.sh`](install.sh). From the top folder of a checkout, `./install.sh` does the same and builds your local copy.
- The Bar needs HTTP API 27.12.0 or newer. A Bar with older firmware refuses the app.

The first run also downloads the companion's dependencies. Allow extra time if your Mac needs Rust and Apple's developer tools.

To install by hand, run `cargo install --git https://github.com/jsonMartin/busymon --locked busymon-companion`, then run `~/.cargo/bin/busymon-companion`. The [setup guide](docs/setup.md) covers every option, [checking and restarting the companion](docs/setup.md#check-stop-and-start-the-companion), updating and uninstalling.

</details>

## Why BusyMon

- **A glance, not a window.** Your Mac's load sits on your desk in color, with no menu bar clutter and nothing to bring to the front.
- **Color that means something.** CPU and GPU readings run from green through amber to red as the Mac works harder, and each graph column takes the color of its own reading.
- **Make each page your own.** Put CPU and GPU side by side, or give RAM pressure history the full display to see when memory came under strain.
- **More room for active graphs.** [Hide the GPU when idle](docs/configuration.md#hide-when-idle) so CPU and RAM share the page. The GPU returns when work picks up.
- **Made for the Bar's controls.** Turn the dial to change pages, and press Start to turn rotation off or on.
- **Private by design.** Readings travel over the Bar's USB link, and BusyMon sends no data to the internet.

<table>
  <tr>
    <td width="50%"><img alt="Centered CPU, GPU and RAM tiles with separate history graphs and two pixels between tiles" src="docs/media/feature-live.png"></td>
    <td width="50%"><img alt="The default gradient stays green through 30%, reaches amber at 50% and red at 85%" src="docs/media/feature-colors.png"></td>
  </tr>
  <tr>
    <td width="50%"><img alt="Custom CPU and GPU colors stay cyan through 20%, turn violet at 40% and pink at 60%" src="docs/media/feature-thresholds.png"></td>
    <td width="50%"><img alt="Centered three- and four-column pages above full-width RAM pressure history, a split page and a 2 x 2 grid" src="docs/media/feature-layouts.png"></td>
  </tr>
</table>

<p align="center"><sub>These examples use simulated readings. The top row shows the default colors. The bottom row shows custom CPU and GPU colors and a choice of layouts.</sub></p>

<details>
<summary><strong>See the 72 by 16 display up close</strong></summary>

| | |
| --- | --- |
| ![Simulated CPU, GPU, and memory readings in three columns](docs/media/screens/1.png)<br>Page 1: CPU, GPU and memory | ![CPU, GPU, memory, and power in a 2 x 2 grid](docs/media/screens/2.png)<br>Page 2: CPU, GPU, memory and power |
| ![Network page with upload and download rates and a line graph](docs/media/screens/3.png)<br>Page 3: network | ![Temperatures page with CPU and GPU readings and a line graph](docs/media/screens/5.png)<br>Page 5: temperatures |

The Bar's display is 72 by 16 pixels. These captures show the default BusyMon pages with simulated Mac readings in the BUSY Bar Emulator. The images from [`bar/screenshots`](bar/screenshots) are enlarged ten times. The [configuration guide](docs/configuration.md) shows the other pages and widgets.

</details>

<details>
<summary><strong>Make it yours:</strong> what you can change</summary>

Change BusyMon's settings on the Bar (start BusyMon and select **Setup**) or in the Bar's web interface. The colors themselves are edited in the web interface. The [configuration guide](docs/configuration.md) has the details.

| You can change | Choices |
| --- | --- |
| Each page's layout | Full width, split, three columns, four columns, or a 2 x 2 grid |
| Each slot's widget | Any widget, including RAM pressure history, or empty |
| Hide when idle | Always show CPU, GPU, RAM, Network and SSD by default, or choose when each appears |
| Units | Network in bytes or bits per second, temperatures in Celsius or Fahrenheit, units shown or hidden |
| Colors | Per widget: one fixed color, or your own low, mid and high colors and the levels where they start |
| Rotation | Every 2 to 60 seconds, by page, by widget pair, or one widget at a time, with any page left out |

</details>

## Questions

<details>
<summary>Which computers work?</summary>

Live readings need an Apple Silicon Mac connected by USB. That is the only platform BusyMon has been tested on. Linux and Windows support is coming soon: both companions are written and in review, and the [roadmap](ROADMAP.md) has their status. Intel Macs are not supported. DEMO runs on the Bar by itself.

</details>

<details>
<summary>Does the companion need root or <code>sudo</code>?</summary>

No. It runs as your regular user, and the installer refuses to run as root.

</details>

<details>
<summary>Does it work over Wi-Fi?</summary>

Not yet. BusyMon uses the USB cable today. A Wi-Fi connection is on the [roadmap](ROADMAP.md).

</details>

<details>
<summary>The Bar shows DEMO or NO MAC. What now?</summary>

The Bar is not getting samples. [Troubleshooting](docs/troubleshooting.md) walks through the cable, the companion and the firewall prompt.

</details>

<details>
<summary>Why build from source instead of downloading an app?</summary>

A prebuilt Mac download would need Developer ID signing and notarization first, so the companion is distributed as source. Building with Cargo also lets you read what you run.

</details>

## Documentation

| Guide | What it covers |
| --- | --- |
| [Setup](docs/setup.md) | Requirements, the Bar app, the installer and its options, updating, uninstalling |
| [Configuration and pages](docs/configuration.md) | Pages, layouts, widgets, units, colors, rotation, controls, DEMO |
| [The companion](docs/companion.md) | How the parts fit, the security model, privacy, known limits |
| [Troubleshooting](docs/troubleshooting.md) | DEMO and NO MAC, empty widgets, installer and login item problems |
| [Companion feed reference](companion/README.md) | The `/v2/metrics` and `/v2/samples` HTTP routes |
| [Roadmap](ROADMAP.md) | What shipped, what is next, what is being considered |

## Privacy and security

- **Readings stay local.** The companion keeps the latest 600 readings in memory and serves them only to the Bar's address on the USB link, after checking that link. BusyMon sends no data to the internet during use.
- **One limit to know about.** The checks do not verify the physical USB device. While the Bar is unplugged, a network that gives the Mac `10.0.4.21/24` could pose as the Bar and read the companion's readings. If that matters to you, run the companion only while the Bar is connected: install with the `--no-autostart` option, start it yourself, and press Ctrl+C to stop it.

The companion guide has the full [security model](docs/companion.md#security-model) and [known limits](docs/companion.md#known-limits).

## Roadmap

Coming soon: Linux and Windows support. After that: managing pages on the Bar itself, a menu bar app, and a Wi-Fi connection. See [ROADMAP.md](ROADMAP.md).

## Contributing

Feedback and bug reports are welcome in Issues. [CONTRIBUTING.md](CONTRIBUTING.md) covers build and test commands and how contributions are licensed.

## License

Copyright (C) 2026 jsonMartin

BusyMon is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3 only, as published by the Free Software Foundation. It comes with no warranty. See [LICENSE](LICENSE) for the full text.

<details>
<summary>Third-party credits</summary>

- [macmon](https://crates.io/crates/macmon) 0.12.2 (MIT) provides the in-process Mac metrics reader.
- [`@busy-app/busy-lib`](https://www.npmjs.com/package/@busy-app/busy-lib) (MIT, © 2025 Flipper FZCO) provides the BUSY Bar firmware client.
- [openapi-fetch](https://www.npmjs.com/package/openapi-fetch) 0.14.1 (MIT, © 2023 Drew Powers) is bundled with `busy-lib`.

The Bar package carries both MIT notices in `appmeta/THIRD-PARTY-LICENSES.txt`.

</details>
