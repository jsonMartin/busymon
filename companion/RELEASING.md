# Releasing the BusyMon companion

Build from the `companion/` directory on an Apple Silicon Mac.

```sh
cargo build --release --locked --target aarch64-apple-darwin
```

The binary is at `target/aarch64-apple-darwin/release/busymon-companion`. The companion's documented distribution path is a source install through Cargo. Gatekeeper may block a downloaded binary without Developer ID signing and notarization.

Developer ID signing and Apple notarization are required before distributing prebuilt Mac downloads.

Use `companion-vX.Y.Z` for companion releases and `bar-vX.Y.Z` for BUSY Bar app releases. Use the version of the component being released.
