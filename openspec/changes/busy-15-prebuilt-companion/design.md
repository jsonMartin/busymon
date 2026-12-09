# Design

## Local signing and distribution

Use a local developer Mac keychain. The hardcoded Team ID is independent of the download. Check local signing inputs against the pin.

The single-executable ZIP works with bundled macOS tools and is accepted for notarization. The ZIP and standalone binary have no stapled ticket. An uncached Mac needs Apple's verification service.

GitHub Actions signing is outside scope.

## Release readiness

The first focused slice covers exact-tag download and signature checks. The default stays on the existing source install until both signed assets are published at the pinned tag. The gate for release and signing work is 🔴. Release preparation requires an independent full-diff review against the previous release tag.

The versioned tag, platform-qualified asset and checksum conventions are reusable for a future Linux companion.
