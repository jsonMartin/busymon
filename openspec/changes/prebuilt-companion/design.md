# Design

## Local signing and distribution

Use the local developer Mac keychain. Keep identities and notarization credentials out of Git. Check the signing Team ID against the verifier's independent pin. Use a locked build from the approved tag commit and preserve the accepted ZIP bytes through draft acceptance and publication.

The single-executable ZIP has no stapled ticket. An uncached Mac needs Apple's verification service. Enable prebuilt distribution only after the exact assets pass acceptance. Keep the existing Cargo install as the documented default until the public download passes its smoke check.

The BUSY Bar Apps Catalog remains the distribution channel for the Bar app.
