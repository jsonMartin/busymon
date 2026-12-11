## ADDED Requirements

### Requirement: Approved and signed release assets

A prebuilt companion release SHALL bind a locked Apple Silicon build and both verified assets to an approved companion tag and source commit. Tag creation, draft staging and publication SHALL remain separate approval steps.

#### Scenario: Prepare exact release bytes

- **WHEN** the approved tag is ready for release preparation
- **THEN** require the tag, Cargo version, signed embedded version and `busymon-companion --version` to agree. Version reporting exits before sampling or listening. Use local Developer ID Application signing with Hardened Runtime and a secure timestamp, require Apple notarization, and keep the accepted ZIP unchanged. Attach only the verifier's expected ZIP and canonical SHA-256 sidecar.

#### Scenario: Prevent publication of changed assets

- **WHEN** accepted draft assets are about to publish
- **THEN** compare the current tag commit and both asset IDs and digests with the acceptance evidence. Block publication on any mismatch. Correct previously published bytes under a new tag.

### Requirement: Exact-artifact acceptance before distribution

The release SHALL pass end-to-end checks with the exact draft assets before publication. The public prebuilt path SHALL use a pinned, published companion tag.

#### Scenario: Exercise the real prebuilt lifecycle

- **WHEN** the release is still in draft
- **THEN** verify positive and negative Apple trust results with Gatekeeper enabled on a clean macOS 15 Apple Silicon GUI VM. Use separate fresh snapshots for quarantined first launch and an unreachable uncached ticket. Exercise fresh install, reinstall, source upgrade and uninstall, running service validation and rollback. Confirm live readings from the exact draft binary with a physical USB Bar using the catalog app.

#### Scenario: Enable public distribution

- **WHEN** both accepted assets are public and their exact-tag download passes a smoke check
- **THEN** enable the prebuilt default and document the supported source build and removal path. Allow explicit exact companion tags on the prebuilt path. An artifact verification failure stops the prebuilt install without falling back to compilation. The catalog remains the Bar app's distribution channel.
