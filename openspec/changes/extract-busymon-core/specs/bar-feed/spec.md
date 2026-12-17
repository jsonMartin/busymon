# Bar feed

## Purpose

Serve the deployed Bar unchanged and let capable clients request new aggregate metrics without per-metric changes.

## ADDED Requirements

### Requirement: Stable legacy projections
`busymon-feed` SHALL preserve `GET /v2/metrics` and `GET /v2/samples` wire behavior. Only canonical 1 s batches drive legacy or extended views. Preserve catalogue order, units, value precision, age, epochs, missing IDs, unavailable cells and gaps.

#### Scenario: Legacy and supplemental reads
- **WHEN** baseline and extracted feeds receive identical inputs and clock/epoch settings, including a supplemental request at 900 ms ahead of the 1,000 ms Bar read
- **THEN** legacy bodies match byte for byte at steps 1 and 5. Supplemental reads never become rows, move `last`, change `cur` or reset a baseline.
- **AND** `cur` is the newest 1 s sample, each step projects 72 positions and the 5 s window averages the available values in each closed bucket.

#### Scenario: Cursors, gaps and recovery
- **WHEN** the Bar reuses `last` as `after` with the same step and IDs
- **THEN** return available rows in ascending order above that cursor, with columns in request order. Omit gap rows, use null for unavailable cells and list unknown IDs in `missing`.
- **AND** before sampling, age is null, `last` is zero and the IDs are missing. Collector recovery preserves the epoch and cursor if the catalogue is unchanged. A new session or catalogue change invalidates the prior window.

### Requirement: Opt-in extra metrics
A host SHALL opt in aggregate readers for Bar display. Each advertised ID SHALL pass the deployed `m` validator, at most three segments and 32 bytes. Extended queries use `extras=1`, discovery uses `extra_metrics`, and every descriptor SHALL round-trip through `m` at both steps. The extended catalogue has its own epoch.

#### Scenario: An extra becomes available
- **WHEN** a capable client opts in and requests a new eligible ID
- **THEN** it gets the descriptor and can read it by ID with the normal columns, units and bucket rules. Invalid or private IDs are never advertised. Default polling keeps its original catalogue, epoch and values.

#### Scenario: The companion predates extras
- **WHEN** an old companion returns HTTP 400 to a valid extended query
- **THEN** the client falls back once to ordinary polling and starts its cursor again. Switching catalogue views always starts a fresh cursor.

### Requirement: Verified USB
The feed SHALL serve only the verified USB link on `10.0.4.21:47210` for peer `10.0.4.20`. Preserve request validation and status behavior. Expose explicit start, stop and status on the shared session.

#### Scenario: Disconnect, invalid requests and bind conflict
- **WHEN** link verification fails before a reply, a request is invalid, or a port is already held
- **THEN** send no feed data without a verified link. Preserve 400/403/404/405 and appropriate headers, never consume bodies, and report bind failure without interrupting local samples.
- **WHEN** USB returns and serving remains enabled
- **THEN** the existing retry path can resume the feed.
