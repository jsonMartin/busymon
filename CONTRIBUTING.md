# Contributing

Feedback, bug reports and ideas are welcome in Issues. The [roadmap](ROADMAP.md) shows what is planned.

## Layout

| Path | What it is |
| --- | --- |
| `bar/` | The BUSY Bar app, in TypeScript |
| `companion/` | The companion that runs on your Mac, in Rust |
| `docs/` | User documentation |
| `install.sh` | The companion installer |
| `tools/test-install.sh` | The installer's self-check, for Apple Silicon Macs |

## Bar app

```sh
cd bar
bun install
bun test
bun run typecheck
bun run build
```

`bun run build` packages the app with the BUSY Bar CLI. The visual tests compare rendered pixels with approved image hashes, so a change to what the display shows needs its approved hashes updated in the same change.

### Install a development build on a Bar

These commands are for development. For regular installs and updates, use the [BUSY Bar Apps Catalog](https://apps.busy.app/).

Use Git and [Bun](https://bun.sh/) to build the package:

```sh
git clone https://github.com/jsonMartin/busymon
cd busymon/bar
bun install
bun run build
```

The package is `bar/dist/io.github.jsonmartin.busymon.tgz`, relative to the top of the checkout. Connect the Bar by USB and run this from `bar/`:

```sh
bun run busy-cli app install
```

You can also upload and install a newer development build from the **Apps** tab in the Bar's web interface. See [Manage apps on BUSY Bar](https://docs.busy.app/bar/apps-and-integrations/manage-apps).

## Companion

```sh
cargo test --manifest-path companion/Cargo.toml
cargo run --manifest-path companion/Cargo.toml
```

Run one companion at a time. To drive the Bar app with repeatable readings, use a [synthetic scenario](companion/README.md#synthetic-capture-data).

## Installer

```sh
shellcheck install.sh companion/install.sh tools/test-install.sh
bash tools/test-install.sh
```

The self-check builds the companion into a temporary folder and never touches your real login items or `~/.local`. It needs an Apple Silicon Mac running macOS 15 or newer, with working Apple developer tools and `cargo` and `rustc` on `PATH`. To exercise the script with simulated developer tools, Cargo and rustc, run `BUSYMON_TEST_SKIP_BUILD=1 bash tools/test-install.sh`.

### Prior verification

Earlier testing on Apple Silicon reported that the self-check built into a temporary folder. It found that `--dry-run` wrote nothing, an install produced the command and a valid login item file, a second install succeeded, and `--uninstall` removed both. Piping the script into `bash` with `--dry-run` selected the Git source.

Earlier installer testing also reported a run in a clean macOS 27 virtual machine on Apple Silicon with no developer tools, no Rust and no Homebrew. The piped script asked macOS for the developer tools and waited, installed Rust with the pinned rustup, built and installed the companion, and loaded the login item. `launchctl` reported it running. A second run succeeded with Cargo off the `PATH`, and the login item restarted the companion within 15 seconds of a kill. `--no-autostart` removed the login item, and `--uninstall` removed the command and login item. The test used a local checkout and installed the developer tools from the command line while the script waited. Shell profiles were unchanged. Clicking **Install** in Apple's window still needs verification.

A later test in the same VM used the GitHub command from the README at the time and built from GitHub with Rust and the dependencies already present. The recorded result was exit status 0 in 5 seconds. `launchctl` reported the login item running, and the uninstall command printed by the installer removed the command and login item.

## Reporting a bug

If you have found a bug or have a fix in mind, open an issue and say what you ran and what you saw. For the display, a screenshot from the BUSY Bar Emulator or a photo of the Bar helps.

## Security

Report a security problem privately through [GitHub's security advisories](https://github.com/jsonMartin/busymon/security/advisories/new) instead of a public issue. The companion's [security model](docs/companion.md#security-model) describes what it is meant to guarantee.

## Licensing and contributions

BusyMon is licensed under the [GNU General Public License, version 3 only](LICENSE) (GPL-3.0-only).

Contributions are accepted under the Apache License 2.0 as described in the [contribution terms](CLA.md). CLA Assistant prompts you to sign once with your GitHub account on your first pull request. Outside pull requests are held until the contributor signs.

Each contributor signs and contributes only as an individual, not on behalf of any employer, company or other organization.
