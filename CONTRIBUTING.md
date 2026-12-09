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

The self-check builds the companion into a temporary folder and never touches your real login items or `~/.local`. It needs an Apple Silicon Mac running macOS 15 or newer.

What has been run: the self-check does a real build into a temporary folder on an Apple Silicon Mac. It confirms that `--dry-run` writes nothing, that an install produces the command and a valid login item file, that a second install succeeds, and that `--uninstall` removes both. It also confirms that piping the script into `bash` with `--dry-run` selects the Git source.

The installer was also run in a clean macOS 27 virtual machine on Apple Silicon. Without Apple's developer tools, and then without Rust, it stopped with a message naming what to install. With both present, the piped form built and installed the companion in 8 seconds and loaded the login item, which `launchctl` reported as running. A second run succeeded, `--no-autostart` removed the login item, and `--uninstall` removed the command and the login item. That run built from a local copy of the repository, not from GitHub.

## Reporting a bug

If you have found a bug or have a fix in mind, open an issue and say what you ran and what you saw. For the display, a screenshot from the BUSY Bar Emulator or a photo of the Bar helps.

## Security

Report a security problem privately through [GitHub's security advisories](https://github.com/jsonMartin/busymon/security/advisories/new) instead of a public issue. The companion's [security model](docs/companion.md#security-model) describes what it is meant to guarantee.

## Licensing and contributions

BusyMon is licensed under the [GNU General Public License, version 3 only](LICENSE).

By opening a pull request, you license your contribution under the Apache License 2.0 (Apache-2.0).

Before a pull request can be merged, every contributor must sign the project's contributor agreement (linked once live) through CLA Assistant.

Until the contributor agreement is live, pull requests from outside contributors will be held without merging. Issues, bug reports, and feedback are welcome.
