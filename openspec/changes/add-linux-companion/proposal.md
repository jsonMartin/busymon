## Why

The installed BUSY Bar app needs Linux readings over its existing USB feed.

## What Changes

- Add an unprivileged Linux companion with the shared v2 feed, Linux collectors and verified USB binding.
- Package a static musl binary and user service.
- Prove the first slice with the unchanged installed Bar before adding optional sensors. Qualify GPU support per measured driver and power policy.
- Preserve wire and metric mappings in the [Linux companion notes](../../../docs/research/linux-companion-notes.md).

## Non-goals

- LAN, Wi-Fi and remote access.
- New Bar widgets, metric IDs and display changes.
- Pro integration and licensing.
- Arm64 and distribution packages.
