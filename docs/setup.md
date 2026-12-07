# Setup

BusyMon has two parts. The **Bar app** draws the display on your BUSY Bar. The **companion** is a small program on your Mac that takes a reading once a second and hands the readings to the Bar over the USB cable.

- [What you need](#what-you-need)
- [1. Install the Bar app](#1-install-the-bar-app)
- [2. Install the companion](#2-install-the-companion)
- [3. Connect and run](#3-connect-and-run)
- [Start at login](#start-at-login)
- [Update](#update)
- [Uninstall](#uninstall)

## What you need

| | |
| --- | --- |
| A BUSY Bar | Connected to the Mac by USB, with HTTP API 27.12.0 or newer. A Bar with an older version refuses the app, so update the Bar's firmware first. BusyMon does not use Wi-Fi yet; see the [roadmap](../ROADMAP.md). |
| An Apple Silicon Mac | Intel Macs are not supported. Linux and Windows companions are on the [roadmap](../ROADMAP.md). |
| Git and Bun | Only to build the Bar package yourself, until BusyMon is listed in the BUSY Bar apps catalog. |
| A Rust toolchain | The companion is built from source with Cargo. Prebuilt downloads are unavailable. Rust 1.88 or newer is required. |
| Apple's command line developer tools | Install them with `xcode-select --install`. |

No Mac nearby? The Bar app runs by itself in [DEMO](configuration.md#demo-and-no-mac) with simulated readings.

## 1. Install the Bar app

BusyMon installs on the Bar as a `.tgz` package through the Bar's web interface.

1. Get the package. Once BusyMon is listed in the [BUSY Bar Apps Catalog](https://apps.busy.app/), download its `.tgz` there, or [build it yourself](#build-the-package-yourself).
2. Connect the BUSY Bar to your Mac by USB and open `http://10.0.4.20`.
3. Go to the **Apps** tab and click **Add app**.
4. Select the `.tgz` file, click **Upload**, then click **Install app**.

These are the steps in BUSY's own guide, [Manage apps on BUSY Bar](https://docs.busy.app/bar/apps-and-integrations/manage-apps).

### Build the package yourself

This needs [Bun](https://bun.sh/).

```sh
git clone https://github.com/jsonMartin/busymon
cd busymon/bar
bun install
bun run build
```

From the top of the checkout, the package is `bar/dist/io.github.jsonmartin.busymon.tgz`. Upload it as above, or, with the Bar connected by USB, let the BUSY Bar CLI upload and install it:

```sh
bun run busy-cli app install
```

## 2. Install the companion

### With the installer

One command, with no checkout needed:

```sh
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash
```

Run this way, the installer builds the companion from the public repository. To pass an option, add `-s --` and the option after `bash`, for example `| bash -s -- --dry-run`.

If you have a checkout, run the installer from its top folder instead, and it builds your local copy. If you built the Bar package above, you are in `busymon/bar`, so run `cd ..` first.

```sh
./install.sh
```

The installer:

1. Checks for Apple's command line developer tools and Cargo, and tells you what is missing.
2. Builds `busymon-companion` with `cargo install --locked` and puts it in `~/.local/bin`. The first run also downloads the companion's dependencies, which takes longer depending on your connection. Once they are downloaded, a clean build took 3.4 to 4.4 seconds on the Apple Silicon Mac it was tested on.
3. Sets the companion to start at login. See [Start at login](#start-at-login).

It installs for your user only and refuses to run as root. Read it first if you like; it is one file, [`install.sh`](../install.sh).

| Option | What it does |
| --- | --- |
| `--dry-run` | Prints the commands it would run and the login item it would write, and changes nothing. |
| `--prefix DIR` | Installs under `DIR`, an absolute path, instead of `~/.local`. The command lands in `DIR/bin`. |
| `--no-autostart` | Installs the command only, and removes the login item if an earlier run created it. You start the companion yourself. |
| `--uninstall` | Removes the command and the login item. Needs Cargo. |
| `--ref REF` | Builds that tag or commit of the public repository instead of its latest code. It works when the installer is piped into `bash` or run from a file saved by itself. In a checkout, the installer always builds the local source. |
| `--help` | Lists the options. |

What the installer does about Rust: if Cargo is missing and Homebrew is installed, it says so and runs `brew install rust`. Without Homebrew it points you to [rustup](https://rustup.rs/) and stops. It never installs Homebrew or rustup for you, and it never pipes another project's script into a shell.

The companion links [macmon](https://crates.io/crates/macmon) in as a library, so there is no separate `macmon` to install.

### By hand with Cargo

```sh
cargo install --git https://github.com/jsonMartin/busymon --locked busymon-companion
```

Cargo normally installs the command in `~/.cargo/bin`. Add that directory to your `PATH` if your shell cannot find `busymon-companion`.

## 3. Connect and run

1. Connect the BUSY Bar to the Mac by USB.
2. If the companion is not set to start at login, run it in a terminal and leave it open. Press Ctrl+C to stop it. The command depends on how you installed it:
   - With the installer: `~/.local/bin/busymon-companion`, or `DIR/bin/busymon-companion` with `--prefix DIR`.
   - With Cargo: `~/.cargo/bin/busymon-companion`.
3. When the macOS Application Firewall asks about incoming connections, choose **Allow** so the Bar can reach the companion over USB.
4. Open **BusyMon** on the Bar: switch the mode selector to **Apps**, select BusyMon and press **Start / Pause**.

The first time, BusyMon shows a short welcome. Live readings replace DEMO as soon as the Bar receives a current sample from the companion. If the display stays in DEMO or shows **NO MAC**, see [Troubleshooting](troubleshooting.md).

The companion needs no elevated privileges.

## Start at login

The installer sets this up unless you pass `--no-autostart`. It creates one per-user LaunchAgent:

```
~/Library/LaunchAgents/io.github.jsonmartin.busymon-companion.plist
```

The installer prints the path before it writes the file, loads it with `launchctl`, and touches no other login item. The login item restarts the companion if it stops, and discards the companion's terminal output. To watch that output, see [Troubleshooting](troubleshooting.md#start-at-login-does-not-start-it).

## Update

Run the installer again. It replaces the command and reloads the login item. If you installed with `--prefix` or `--no-autostart`, pass the same options again. With the one-command form, run the same `curl` command. With a checkout:

```sh
cd busymon
git pull
./install.sh
```

Update the Bar app by uploading a newer package in the Bar's web interface: **Apps**, then BusyMon, then **Update app**.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash -s -- --uninstall
```

From a checkout, `./install.sh --uninstall` does the same. This unloads the companion's login item and removes it and the command. It leaves your Rust toolchain alone. If you installed with `--prefix`, pass the same `--prefix` to uninstall; the installer prints the exact uninstall command when it finishes. Uninstalling uses Cargo to remove the command, so keep Rust until you are done.

If you installed by hand with Cargo, run `cargo uninstall busymon-companion`.

Delete the Bar app in the Bar's web interface: **Apps**, then BusyMon, then **Delete app**.
