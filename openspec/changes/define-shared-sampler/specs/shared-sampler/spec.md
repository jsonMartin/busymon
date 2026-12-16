# Shared sampler

## ADDED Requirements

### Requirement: One sampler per user
One kernel-released exclusive lock SHALL allow at most one sampler per user. Each owner starts a new generation. Fix lock, socket and config paths per user.

#### Scenario: Two starts race
- **WHEN** login and transient starts race
- **THEN** one samples. A losing login job waits without sampling. A losing transient client joins the winner.

#### Scenario: The owner crashes
- **WHEN** the owner process dies
- **THEN** a waiter takes the lock with a new generation. Clients drop cursors and resubscribe.

### Requirement: Legacy companion and consent
The service SHALL suspend sampling and USB on legacy jobs, competing collectors or ambiguity. Report conflicts locally. Require explicit user action to register, enable, replace or remove login jobs or stop legacy jobs. Stop the new owner before restoring prior job state on authorized rollback.

#### Scenario: A legacy KeepAlive job is running
- **WHEN** a legacy job loads at any time, the port is occupied or a probe is inconclusive
- **THEN** pause reads and USB, report conflict and retry with backoff without exiting.

#### Scenario: Roll back
- **WHEN** the user stops the service and re-enables the legacy job
- **THEN** the Bar resumes its feed from the legacy companion, and the config file is unchanged.

### Requirement: Sole native reader
Only the owner SHALL run existing native readers and mappings. Wrap macmon 0.12.2 in one adapter. Reserve each GPU window for IOAccelerator followed immediately by macmon’s implicit read. Clients never trigger reads.

#### Scenario: Snapshot
- **WHEN** a client asks for current values
- **THEN** return the latest batch without extra reads.

#### Scenario: macmon reports negative power
- **WHEN** a tick's macmon result has negative CPU, GPU or ANE watts
- **THEN** emit null in batches and Bar rows. Keep zeros.

### Requirement: Batched monotonic samples
The owner SHALL publish one batch per second with sequence increasing by one, sleep-inclusive monotonic time and one value per descriptor. Keep each capture time and UTC generation start. Expire fields independently to null (missing). Zero is measured. Reset rate baselines on wake, source change or reset.

#### Scenario: The Mac sleeps
- **WHEN** the Mac sleeps for a minute and wakes
- **THEN** the next batch's monotonic time shows the gap, and the Bar rows omit the missed ticks.

### Requirement: Descriptors and extensions
Descriptors SHALL include ID, name, unit, attributes, optional maximum, availability, timing and kind (gauge, rate or category). Apply the existing ID validator. Reserve `ext.` for out-of-tree extensions. Reject collisions and changed meanings. Clients ignore unknown IDs. Preserve `cpu` and `gpu` as ratios (`1`), `mem.used` in `By`, `disk.0.r` in `By/s` and `power.ane` in `W`.

#### Scenario: Collision
- **WHEN** a registration changes units or meaning or claims another namespace
- **THEN** reject it and keep the original descriptor.

#### Scenario: A sensor is absent
- **WHEN** a Mac lacks a fan or a power sensor
- **THEN** its descriptor reports it as unavailable or unsupported, and its values are null, never zero.

### Requirement: Versioned local protocol
Use only a same-user local socket. Peers SHALL first negotiate the highest common version or return a typed refusal. Discover limits and capabilities before subscribing. Ignore unknown optional fields. Refuse missing required capabilities and unauthorized scopes. Bound and length-prefix frames.

#### Scenario: Incompatible or hostile peer
- **WHEN** a peer offers no version the service supports, runs as another user, or sends an oversize or malformed frame
- **THEN** the service refuses or closes that connection without reading an oversize body, and other clients and sampling continue.

#### Scenario: Scope refusal
- **WHEN** a client requests an unknown scope or lacks its explicit grant
- **THEN** deny it without interrupting ordinary subscriptions.

### Requirement: Bounded delivery
Each subscriber SHALL have a bounded queue. No subscriber SHALL block sampling or the Bar feed. The service SHALL publish descriptors before the first batch.

#### Scenario: A subscriber stalls
- **WHEN** a client stops reading
- **THEN** drop its oldest batches, send one lag notice with the skipped range and allow paged recovery with gaps for expired batches.

### Requirement: Unchanged Bar feed
Only the active user's service SHALL serve `GET /v2/metrics` and `GET /v2/samples` with unchanged bytes, validation and status codes. Bind TCP only after Bar verification on `10.0.4.21:47210` for `10.0.4.20`. Close on failed revalidation. Exclude extension data and all identities, including process and app names.

#### Scenario: User switch
- **WHEN** the active user changes or becomes unknown
- **THEN** close the old listener. Only a verified active user may revalidate USB and bind.

#### Scenario: Same inputs, same bytes
- **WHEN** the current companion and the service receive identical synthetic batches, epoch and clock
- **THEN** their responses match byte for byte at steps 1 and 5 with 72 slots. This covers the 600-sample ring, `after` cursors, gaps, `missing`, `age` and the 48-ID client limit without adding a server cap. Keep `cur` at the latest one-second sample and average available values in closed five-second buckets.

#### Scenario: The Bar is not verified
- **WHEN** the USB link is absent or verification fails
- **THEN** no TCP listener exists, and local sampling continues.

### Requirement: Standalone clients
The CLI SHALL print status, catalogue, snapshots and windows as JSON and stream newline-delimited JSON, and a TUI SHALL render live values. Both SHALL work offline through the same protocol without hardware, an account or an installed login job.

#### Scenario: No service is running
- **WHEN** a live client starts without an owner
- **THEN** it starts the selected transient owner when safe, or reports the conflict. The transient owner exits after the last client unless recording is enabled.

### Requirement: Recording choice
The service SHALL gate new disk history on explicit opt-in via `settings.history_recording` (default off). First interactive CLI/TUI onboarding while undecided SHALL recommend recording without preselection and explain stored system metrics, local storage path and disk cap. Settings SHALL offer this choice anytime, recording status, disk use, span, cap and separate delete.

#### Scenario: Decision
- **WHEN** the key is absent
- **THEN** treat it as undecided. An explicit false declines without repeat prompts.

#### Scenario: No choice
- **WHEN** no confirmed opt-in exists, including skipped onboarding or an unattended first run
- **THEN** persist no samples. Live output continues. Scripts never prompt.

#### Scenario: Recording changes
- **WHEN** enabled
- **THEN** keep the owner recording new ticks after clients close, without installing a login job. On disable stop immediately, discard pending writes and keep prior history. Never backfill.

#### Scenario: Logout
- **WHEN** login starts without an owner
- **THEN** show recording as stopped until service restart. Offer automatic login start only by separate opt-in.

### Requirement: Local system history
The service SHALL store only built-in system samples in owner-only files, excluding process identities and `ext.` data. Roll up older data and evict oldest buckets within a positive `settings.history_mib`. Zero SHALL pause without erasure. Writes SHALL never delay sampling or USB. Erase and budget changes SHALL require separate user confirmations.

#### Scenario: Unconfirmed edits
- **WHEN** a file edit requests recording or a new budget
- **THEN** require explicit confirmation even after restart. Missing or invalid consent stops writes without erasure.

#### Scenario: Storage pressure
- **WHEN** a positive budget shrinks or writes stall or fail
- **THEN** bound storage or suspend writes and report gaps.

#### Scenario: Erase
- **WHEN** the user confirms full erasure
- **THEN** clear stored samples, rollups and queued batches. No restart or late flush restores them.

### Requirement: History ranges
The local API SHALL serve the entire retained system range to verified same-user readers including out-of-tree readers, with live units, availability, nulls and gaps. Requests specify UTC [start, end), resolution and metric IDs. Without an owner return unavailable without starting collection.

#### Scenario: Mixed tiers
- **WHEN** requested detail has expired
- **THEN** page available buckets with actual resolution and coverage. Never invent samples.

#### Scenario: Invalid query
- **WHEN** start ≥ end, resolution is unsupported, page limits are exceeded or an ID is unknown or under `ext.`
- **THEN** return a typed refusal.

### Requirement: Recorded context
Only after opt-in, the local history API SHALL provide usual bands for live charts, today's observed peak temperature and worst memory pressure since local midnight, and a host-only “busier than usual” flag. Show the daily summary and bands in terminal views. Native clients may use the flag. Defer Bar delivery until an explicit capability request preserves v2. Exclude app and process names from the API.

#### Scenario: Today
- **WHEN** a local day starts
- **THEN** reset daily extrema. Label partial coverage and unavailable sensors. Exclude stale values from the flag.

#### Scenario: Missing context
- **WHEN** recording is off, data is erased or coverage is inadequate
- **THEN** suppress affected context, show gaps and preserve live readings.

### Requirement: Compatible terminal defaults
New CLI/TUI views SHALL show recent readings and available context. The client default is 60 seconds, overridable without changing the protocol. Preserve existing CLI, companion and Bar behavior.

#### Scenario: Concurrent views
- **WHEN** opening a terminal during Bar rotation
- **THEN** the 600-sample ring and 72-second and six-minute views remain intact.

### Requirement: Shared config file
Terminal and native clients SHALL share `~/Library/Application Support/BusyMon/config.json`. Use UTF-8 JSON, integer `schema_version` 1, integer `revision` incremented per write and a `settings` object. Reject invalid known values on write and default them on read. If inaccessible, use the authorized service or report failure. Never fork config.

#### Scenario: History controls
- **WHEN** changing `history_recording` or `history_mib`
- **THEN** only the service SHALL commit the choice, using the same revision checks. Persist confirmations outside editable config in service-owned state. Require a matching opt-in before recording, including after restart.

#### Scenario: Missing or partial file
- **WHEN** the file is absent or omits a setting
- **THEN** default missing keys. Keep revision or use 0 for absent files without creating them.

### Requirement: Compatible preferences
Readers SHALL migrate supported older schemas in memory. Unsupported versions, malformed files and duplicate keys SHALL produce defaults and an error without modifying the file. Ignore but preserve unknown keys, types and values at every depth, including `ext.` out-of-tree extension keys.

#### Scenario: Unknown data survives a write
- **WHEN** `temperature_unit` changes beside unknown nested keys and `ext.` integers, strings and arrays
- **THEN** preserve values, JSON types and numeric text.

#### Scenario: Older supported schema
- **WHEN** a reader has an explicit migration from the stored version
- **THEN** reading alone leaves the original intact. The next successful write saves the migrated document and the requested edit together.

#### Scenario: Newer schema
- **WHEN** a client reads a file with `schema_version` 2
- **THEN** it uses the defaults, reports the version, and leaves the file byte for byte unchanged.

#### Scenario: Sandboxed client
- **WHEN** a sandboxed client writes a setting through the service
- **THEN** the file, the revision and any stale-writer result match a direct write.

### Requirement: Safe config writes
Writers SHALL reread under exclusive lock, reject stale edits, merge disjoint changes and replace atomically. Refuse symlinks and nonregular files on read and write.

#### Scenario: Concurrent writers
- **WHEN** two clients write from the same revision
- **THEN** merge disjoint edits serially. Reject changed target keys as stale until reread.

#### Scenario: Interrupted write
- **WHEN** a writer is killed at any point
- **THEN** the file holds either the complete previous document or the complete new one.

#### Scenario: Symlinked file
- **WHEN** the config file or its directory is a symlink
- **THEN** the read reports an error, and no write follows the link.
