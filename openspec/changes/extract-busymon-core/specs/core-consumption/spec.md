# Core consumption

## Purpose

Keep companion installation working and use a reproducible shared crate revision downstream.

## ADDED Requirements

### Requirement: Resolved release pin
Consumers SHALL specify a public release tag and commit the resolved revision in `Cargo.lock`. The locked revision is the pin. Local overrides SHALL use untracked Cargo configuration.

#### Scenario: Default, override and restore
- **WHEN** a developer builds locked, adds a source-scoped local path patch, then removes it
- **THEN** Cargo resolves the locked revision, the chosen path and the original locked revision respectively.

### Requirement: Companion continuity
The companion SHALL remain a thin host with its package name, native and synthetic modes, USB retry and installer behavior. Normal Bar installation and updates SHALL continue through the BUSY Bar Apps Catalog.

#### Scenario: Existing users start or reinstall
- **WHEN** a user runs the installer or existing command
- **THEN** it preserves the supported invocation and dry-run, login and uninstall behavior.
