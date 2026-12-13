# Releasing the BusyMon companion

Build from the `companion/` directory on an Apple Silicon Mac:

```sh
MACOSX_DEPLOYMENT_TARGET=15.0 cargo build --release --locked --target aarch64-apple-darwin
```

The binary is at `target/aarch64-apple-darwin/release/busymon-companion`. `busymon-companion --version` prints its version. The build also embeds that version in the binary's `__TEXT,__info_plist` section, which the release signature covers.

Prebuilt downloads are signed with Developer ID and notarized by Apple. To build, sign and notarize them with `tools/release-companion.sh`, see [Releasing the prebuilt Mac companion](../docs/releasing.md#releasing-the-prebuilt-mac-companion).

Use `companion-vX.Y.Z` for companion releases and `bar-vX.Y.Z` for BUSY Bar app releases. Use the version of the component being released.
