# Core library

## Purpose

Expose shared aggregate measurements and bounded live projections to native hosts without requiring network service or storage.

## ADDED Requirements

### Requirement: Shared measurement session
The core SHALL expose explicit start and stop, native and deterministic synthetic sources, current readings and bounded windows. Hosts share one session across views. Stopping or releasing the last handle SHALL stop collection, close the feed and cancel retries.

#### Scenario: Start, observe and stop
- **WHEN** a host starts a session, then stops it while USB is disconnected
- **THEN** readings work without a listener, unavailable sensors yield no fabricated zeros, and a pending retry cannot bind after shutdown.

### Requirement: Versioned metric readers
A reader SHALL expose sample-now, declare its shared physical path and MAY emit a batch. Each descriptor SHALL give ID, display name, semantic identity, unit, platforms, sampling cost, minimum useful interval and a read class: gauge, private-baseline delta or shared destructive reset. Breaking reader contract changes SHALL require a new major version.

#### Scenario: One physical read provides several metrics
- **WHEN** a host requests one supported metric in a batch
- **THEN** the session samples the shared reader once and publishes its results with declared metadata. Unsupported platforms report unavailable without invoking it.

### Requirement: Registry identity
The registry SHALL reserve `ext.` for extension metrics and reject built-in registrations under it. Duplicate IDs SHALL require explicit logged `replaces <id>` with matching semantic identity and unit. Replacements SHALL preserve canonical physical-path, read-class and timing constraints. Changed meaning or unit SHALL use a new ID.

#### Scenario: Duplicate or explicit replacement
- **WHEN** a built-in reader uses `ext.`, a duplicate is implicit or changes meaning or unit, or a replacement would break canonical path, read-class or timing constraints
- **THEN** it is rejected and the original stays active.
- **WHEN** a valid replacement is registered
- **THEN** exactly one reader is active for the ID and the replacement is logged.

### Requirement: Injected policy and scheduler
Hosts SHALL inject `Policy` and `Scheduler` at startup. Policy methods SHALL default rates, floor, retention and limits without global mutable settings. The companion SHALL use the default fixed scheduler and 1 s floor. Supplemental dispatch SHALL respect the policy floor and the minima of all descriptors affected by the read. Only declared readers qualify for sub-second operation.

#### Scenario: Default and custom sessions
- **WHEN** a custom host requests 100 ms for a reader with a 250 ms minimum
- **THEN** that reader runs no faster than 250 ms, untouched settings use defaults and the other session's 1 s schedule remains intact.

### Requirement: Reserved Bar reads
Core SHALL own the canonical Bar clock at 1 s. Injected `Policy` and `Scheduler` govern supplemental reads only and SHALL NOT move, drop or shorten a canonical read. Core SHALL allow one in-flight read per physical path. On-demand and custom reads SHALL stay distinct and SHALL NOT double-count or reset a canonical measurement or alter its baseline.

#### Scenario: A supplemental read conflicts with a scheduled read
- **WHEN** a read requested at 900 ms would violate a 250 ms minimum before the reserved 1,000 ms measurement, including through a different ID on that path
- **THEN** the core returns the last observation with its original time or unavailable, leaving the 1,000 ms read intact. Use the same result if the reader is not yet due, even for gauges.

#### Scenario: A supplemental read is still running
- **WHEN** a read started at 250 ms remains in flight at 500 ms and another request on that path satisfies its 250 ms minimum
- **THEN** the second caller waits for or shares the in-flight result without starting another read or displacing the reserved Bar sample.

### Requirement: In-memory views and subscription
Core SHALL always own the live ring and protect the Bar's 600-sample window from host policy. The pure 1 s and 5 s projections SHALL be callable in-process. Aggregate subscriptions SHALL deliver metadata with or before the first reading. A lagging subscriber SHALL receive a gap indication. Persistence can subscribe independently without blocking or replacing live storage.

#### Scenario: A history consumer stalls
- **WHEN** a subscriber fails or stalls while writing history
- **THEN** sampling, live views and both Bar steps continue without waiting on that subscriber. The subscriber is told when observations were lost.

### Requirement: Isolated process measurements
Current-user process measurements SHALL use a separate opt-in core API, without elevation, and stay outside scalar registration, subscriptions and stores.

#### Scenario: A host requests process readings
- **WHEN** the host requests the separate API with consent
- **THEN** it obtains transient current-user results or an unavailable outcome. No process record enters an aggregate window or a feed.

### Requirement: Single GPU owner
Compatible local hosts SHALL share exclusive GPU ownership independent of the listener. A non-owner SHALL skip all paths that reset the counter. Ownership SHALL be released on owner exit or crash.

#### Scenario: Either host starts first
- **WHEN** a second host starts or the owner stops or crashes
- **THEN** the non-owner keeps independent readings and can acquire ownership with a fresh baseline after release.

### Requirement: Typed native bindings
Core SHALL own bindings for start/stop, registry, policy and scheduler configuration, subscriptions, windows, sample-now and process reads. Feed SHALL own USB controls. Rust hosts SHALL implement the injected traits and readers. Swift SHALL configure and inspect those Rust implementations without supplying callbacks. Session bindings SHALL expose matching owned data, typed failures, a UTC start anchor and monotonic nanoseconds that include system sleep. In-process reads need no USB.

#### Scenario: A Swift host links the locked archive
- **WHEN** Swift uses regenerated bindings against the matched arm64 archive and reads a synthetic window
- **THEN** its ordered samples, units, UTC anchor, sleep-inclusive elapsed times and unavailable values match Rust. Before sampling, the current value and window are empty.
