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
| Git and Bun | To build the Bar package yourself. |
| A Rust toolchain | The companion is built from source with Cargo. Prebuilt downloads are unavailable. Rust 1.88 or newer is required. The installer installs Rust if it is missing. |
| Apple's command line developer tools | The installer asks macOS to install them if they are missing. You can also run `xcode-select --install` yourself. |

No Mac nearby? The Bar app runs by itself in [DEMO](configuration.md#demo-and-no-mac) with simulated readings.

## 1. Install the Bar app

BusyMon installs on the Bar as a `.tgz` package through the Bar's web interface.

1. Get the package. Download its `.tgz` from the [BUSY Bar Apps Catalog](https://apps.busy.app/) if BusyMon is listed there, or [build it yourself](#build-the-package-yourself).
2. Connect the BUSY Bar to your Mac by USB and open `http://10.0.4.20`.
3. Go to the **Apps** tab and click **Add app**.
4. Select the `.tgz` file, click **Upload**, then click **Install app**.

These are the steps in BUSY's own guide, [Manage apps on BUSY Bar](https://docs.busy.app/bar/apps-and-integrations/manage-apps).

### Build the package yourself

This needs Git and [Bun](https://bun.sh/). Node.js is not needed. If your Mac has no Git, the first `git` command opens Apple's developer tools installer. Finish it and run the command again.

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

1. Checks for Apple's command line developer tools and Rust, and sets up whichever is missing, as described below.
2. Builds `busymon-companion` with `cargo install --locked` and puts it in `~/.local/bin`. The first run also downloads the companion's dependencies.
3. Sets the companion to start at login. See [Start at login](#start-at-login).

The companion and its login item are installed for your user only, and the script refuses to run as root. Apple's developer tools, if they are needed, are installed system-wide by Apple's own installer. You can read the script in [`install.sh`](../install.sh).

| Option | What it does |
| --- | --- |
| `--dry-run` | Prints the commands it would run and the login item it would write, and changes nothing. |
| `--prefix DIR` | Installs under `DIR`, an absolute path, instead of `~/.local`. The command lands in `DIR/bin`. |
| `--no-autostart` | Installs the command only, and removes the login item for that install path if an earlier run created it. You start the companion yourself. If you installed with `--prefix DIR`, pass the same `--prefix DIR` here, or the existing login item is left in place and the installer says so. |
| `--uninstall` | Removes the command and the login item. Needs Cargo. |
| `--ref REF` | Builds that tag or commit of the public repository instead of its latest code. It works when the installer is piped into `bash` or run from a file saved by itself. In a checkout, the installer always builds the local source. |
| `--help` | Lists the options. |

What the installer does about Apple's developer tools: if they are missing, it says so and runs `xcode-select --install`, which opens Apple's installer. Choose **Install** in that window. The script checks every five seconds and continues when the tools are in place, for up to 30 minutes. Press Ctrl+C to stop waiting.

If Cargo is unavailable, the installer runs `brew install rust` when Homebrew is installed. Otherwise it downloads `rustup-init` 1.29.0 from `static.rust-lang.org` and runs it after checking its SHA-256 against the value in the script. Rustup installs stable Rust with the minimal profile and leaves your shell profile alone. It uses `~/.rustup` and `~/.cargo` by default, or `RUSTUP_HOME` and `CARGO_HOME` if set. On later runs, the installer looks for Cargo in `~/.cargo/bin`, or in `$CARGO_HOME/bin` if set, when Cargo is off your `PATH`.

To remove Rust that the installer set up this way, uninstall the companion first, then run `"${CARGO_HOME:-$HOME/.cargo}/bin/rustup" self uninstall` with the same `CARGO_HOME` and `RUSTUP_HOME` you used to install it.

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

### Check, stop and start the companion

Because the login item restarts the companion whenever it exits, quitting it with `kill` or Activity Monitor only restarts it. Use `launchctl` instead:

| To | Run |
| --- | --- |
| Check that it is running | `launchctl print gui/$(id -u)/io.github.jsonmartin.busymon-companion \| grep 'state ='`, which shows `state = running` |
| Restart it | `launchctl kickstart -k gui/$(id -u)/io.github.jsonmartin.busymon-companion` |
| Stop it until you log in again | `launchctl bootout gui/$(id -u)/io.github.jsonmartin.busymon-companion` |
| Start it again after stopping it | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.jsonmartin.busymon-companion.plist` |

After `bootout`, the companion starts again at your next login. If `bootstrap` right after `bootout` reports error 5, wait a second and run it again. To stop it from starting at login at all, run the installer with `--no-autostart`.

Once the Bar is connected and the companion has verified the USB link, it listens on the Mac's side of that link, `10.0.4.21:47210`, and `lsof -nP -iTCP:47210 -sTCP:LISTEN` shows it. Without the Bar, a running companion retries every 5 seconds and has no listening port.

## Update

Run the installer again. It replaces the command and reloads the login item. If you installed with `--prefix` or `--no-autostart`, pass the same options again. With the one-command form, run the same `curl` command. With a checkout:

```sh
cd busymon
git pull
./install.sh
```

Update the Bar app by uploading a newer package in the Bar's web interface: **Apps**, then BusyMon, then **Update app**. With a checkout and the Bar connected by USB, `bun run busy-cli app install` from `busymon/bar` installs the package you last built instead.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash -s -- --uninstall
```

From a checkout, `./install.sh --uninstall` does the same. This unloads the companion's login item and removes it and the command. It leaves your Rust toolchain alone. If you installed with `--prefix`, pass the same `--prefix` to uninstall; the installer prints the exact uninstall command when it finishes. Uninstalling uses Cargo to remove the command, so keep Rust until you are done.

If you installed by hand with Cargo, run `cargo uninstall busymon-companion`.

Delete the Bar app in the Bar's web interface: **Apps**, then BusyMon, then **Delete app**. If your Bar's web interface does not offer **Delete app**, connect the Bar by USB and run `bun run busy-cli app uninstall` from `busymon/bar`. The CLI removes the app but keeps its settings on the Bar.
