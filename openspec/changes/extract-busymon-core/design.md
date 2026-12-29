# Design

`busymon-core` owns the readers, registry, session and pure projections. `busymon-feed` consumes the canonical batches and owns transport, serialization and USB bindings. Hosts own presentation. Measurement changes land in the public core before downstream pins move.

Use crate semver for the public reader contract. A breaking descriptor, dispatch or result change requires a new major contract version. A descriptor's semantic identity covers the measured quantity, source scope and aggregation. Replacements preserve these facts and all constraints on the physical collection path.

The native collector batches macmon results and has shared GPU resets and CPU and disk delta baselines. Describe those dependencies at the reader boundary. Core owns the canonical 1 s clock, reserves its window and serializes reads on each physical path. Supplemental scheduling cannot change canonical timing. Present independent gauges or deltas at sub-second cadence only after proving the native path and benchmarking CPU and energy against 1 s. Freeze the reader and scheduler contracts after that evidence.

Core's memory ring serves the wire projections. Subscribers may persist aggregates independently and receive an indication when they fall behind and lose observations. Each session captures a UTC wall-clock anchor when it starts and pairs it with elapsed time on a monotonic clock that includes sleep. Feed projections use only monotonic time. Rust hosts implement injected traits and readers in the Rust archive. Swift uses generated bindings to configure and inspect them. The native host links both crates into one arm64 archive and regenerates Swift, C headers and module maps from the same locked sources.

Check legacy parity against the [existing feed reference](../../../companion/README.md#get-v2metrics). Keep extended state separate and validate eligibility with the existing wire ID validator. An extension-aware client falls back once on 400 from an older companion.
