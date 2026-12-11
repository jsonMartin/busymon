# Troubleshooting

Start with the symptom you see on the Bar.

Commands below use `./install.sh` from a checkout. If you installed with the one-command form, use `curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash -s -- OPTIONS` instead, with the same options.

- [The display says DEMO](#the-display-says-demo)
- [The display says NO MAC](#the-display-says-no-mac)
- [A widget is empty or has no graph](#a-widget-is-empty-or-has-no-graph)
- [`busymon-companion`: command not found](#busymon-companion-command-not-found)
- [The installer stops](#the-installer-stops)
- [Start at login does not start it](#start-at-login-does-not-start-it)
- [Still stuck](#still-stuck)

## The display says DEMO

DEMO means the Bar app has not received a current sample from the companion, so it is showing simulated readings. Every DEMO screen carries the **DEMO** label.

Run `busymon-companion doctor` on the Mac for a report on the USB link, listener, startup, and firewall. The report gives the reason and a suggested next step for each check that needs attention.

1. Check that the Bar is connected to the Mac by USB, with a cable that carries data.
2. Check that the companion is running. If it is not set to start at login, run it in a terminal: `~/.local/bin/busymon-companion` after the installer, or `~/.cargo/bin/busymon-companion` after `cargo install`. Run only one companion at a time.
3. If the macOS Application Firewall asked about incoming connections and you chose Deny, allow incoming connections for `busymon-companion` in the firewall's settings.

Live readings replace DEMO by themselves when the first current sample arrives. You do not need to restart the Bar app.

## The display says NO MAC

**NO MAC** appears in two cases:

- You pressed OK in DEMO. Press OK again to return to DEMO.
- Live readings were showing and then fresh samples stopped. The screen appears when the newest sample is 15 seconds old.

For the second case, check the cable and whether the companion is still running. Press OK on the NO MAC screen to see the DEMO while you look.

## A widget is empty or has no graph

Not every Mac has every sensor. A reading that the companion has never taken is absent from the feed, and the Bar shows a dash in its place. See [Readings on a Mac](companion.md#readings-on-a-mac).

A series with no readings has no graph, and missing samples leave gaps in a graph.

## `busymon-companion`: command not found

The command is not on your `PATH`.

- The installer puts it in `~/.local/bin`, or in `DIR/bin` if you passed `--prefix DIR`. It prints the line to add to your shell's `PATH` when it finishes.
- `cargo install` puts it in `~/.cargo/bin`.

Add that directory to your `PATH`, or run the command by its full path.

## The installer stops

Run it with `--dry-run` to see what it would do without changing anything.

- **"The rustup download failed" or "does not match its pinned checksum".** The installer could not fetch Rust or refused what it fetched, and stopped before running it. Install Rust from [rustup](https://rustup.rs/), open a new terminal, and run the installer again.
- **"rustup could not install Rust".** rustup started but did not finish, for example because the connection dropped. If rustup is present, run `"${CARGO_HOME:-$HOME/.cargo}/bin/rustup" default stable` to finish it. Then run the installer again.
- **"rustc --version failed".** If the installer prints a `rustup default stable` command, copy the whole command so it uses the same `CARGO_HOME` and `RUSTUP_HOME`. Then run the installer again.
- **"Cannot add the Cargo bin directory to PATH because it contains a colon".** Set `CARGO_HOME` to a path without a colon and run the installer again.
- **"Install Apple command line developer tools with xcode-select --install".** macOS could not open Apple's installer, for example in a remote session. Run `xcode-select --install` at the Mac, finish it, and run the installer again.
- **"The selected Apple developer tools ... are incomplete or unusable".** Finish any Apple developer-tools installation that is already open. If the selected tools are broken, reinstall Command Line Tools or select a working Xcode installation, then rerun the installer. If you set `DEVELOPER_DIR`, clear or correct it first.
- **"Apple command line developer tools are still missing after 30 minutes".** Apple's installer was cancelled or did not finish. Run `xcode-select --install` at the Mac, finish it, and run the installer again.
- **"BusyMon requires Rust 1.88 or newer."** Update Rust, for example with `rustup update`.
- **It refuses to run as root.** The install is per user. Run it without `sudo`.
- **"BusyMon requires a native arm64 shell on an Apple Silicon Mac."** The companion does not support Intel Macs. On an Apple Silicon Mac, this message means the terminal is running under Rosetta: run `arch -arm64 ./install.sh`, or turn off **Open using Rosetta** for the terminal app.

## Start at login does not start it

Check that the login item is loaded:

```sh
launchctl print gui/$(id -u)/io.github.jsonmartin.busymon-companion
```

Run the install command you originally used again to rewrite and reload the login item. If you installed with `--prefix DIR`, pass the same `--prefix DIR`, or the login item will point at a second copy under `~/.local`.

The login item discards the companion's output. To watch it, remove the login item and run the companion in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh | bash -s -- --no-autostart
~/.local/bin/busymon-companion
```

From a checkout, use `./install.sh --no-autostart` for the first line.

If you installed with `--prefix DIR`, pass the same `--prefix` and run `DIR/bin/busymon-companion`.

The companion prints `BusyMon listening on 10.0.4.21:47210 for 10.0.4.20` when it has verified the Bar's USB link, or a line saying the USB listener is unavailable and that it will retry in 5 seconds. Run your original install command again, without `--no-autostart`, to restore start at login.

## Still stuck

Open an issue at [github.com/jsonMartin/busymon/issues](https://github.com/jsonMartin/busymon/issues) with your macOS version, what the Bar's display shows, and the companion's output from the terminal.
