# Tasks

## 1. Service and ownership

- [ ] Verify reuse rights for each file and dependency before integration. Test a short socket path and peer checks in both launch orders.

- [ ] Test simultaneous login and transient starts, owner crash, generation change and takeover.
- [ ] Use the `doctor` probes. Test a loaded KeepAlive job, late legacy start, occupied port and unknown state. Verify refusal and backoff.

## 2. Sampling and protocol

- [ ] Move readers and adapter into the service. Test negative watts, missing versus zero, fans and exclusive GPU read order.
- [ ] Add batches, descriptors and the `ext.` rule. Test sequence numbers, sleep gaps, availability and unknown IDs.
- [ ] Test socket negotiation, scope refusal, foreign peers, oversize and malformed frames, paging and stalled readers.

## 3. Bar feed

- [ ] Compare companion and service bytes for identical synthetic `/v2/metrics` and `/v2/samples`. Cover steps 1 and 5, `after`, gaps, missing IDs and 48 IDs. Run `cargo test --locked` in `companion/` and `bun test` in `bar/`.
- [ ] On a physical Bar, verify that no listener exists before verification, and check invalid peers, link loss and retry.

## 4. History

- [ ] Test opt-in, skip, status, baselines, disable mid-flush, zero cap, unconfirmed edits, budgets, stalls, crashes, erase races, denial and restart. Exclude processes and `ext.` data. Check bad IDs, tier gaps, clock changes and terminal defaults against unchanged Bar views.

## 5. Config

- [ ] Publish reader and writer fixtures covering absent files, schema 1, nested unknown keys, typed `ext.` values, invalid values, unsupported schemas, malformed JSON and symlinks.
- [ ] Race writers on identical and distinct keys. Kill the writer before and after rename.
- [ ] Include migration, duplicate-key, future-revision, null versus absent and revision exhaustion fixtures.
- [ ] Run all Rust read/write fixtures directly and via the service. Reuse in native tests.

## 6. Clients and rollback

- [ ] Build the standalone JSON CLI with transient startup and last-client shutdown. Test offline use and no hardware.
- [ ] Build the ratatui proof. Check 1 Hz redraw, resize and panic cleanup at 80×24 and 140×45 before building TUI code in parallel with native migration.
- [ ] Test both installation orders and removal. Roll back to the legacy job and confirm that the Bar resumes with unchanged settings.
