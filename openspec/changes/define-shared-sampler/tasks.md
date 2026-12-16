# Tasks

## 1. Service and ownership

- [ ] Verify reuse rights for each file and dependency before integration. Test a short socket path and peer checks in both launch orders.

- [ ] Test simultaneous login and transient starts, owner crash, generation change and takeover.
- [ ] Use the `doctor` probes. Test a loaded KeepAlive job, late legacy start, occupied port and unknown state. Verify refusal and backoff.

## 2. Sampling and protocol

- [ ] Move the readers and the macmon 0.12.2 adapter behind the service. Keep the tests for negative watts, missing versus zero, and fan mapping passing. Assert the order of the GPU reads in a tick, and that no other code path reads the GPU.
- [ ] Add batches, descriptors and the `ext.` rule. Test sequence numbers, sleep gaps, availability and unknown IDs.
- [ ] Add the socket protocol. Test capability negotiation, scope denial and refusal, a peer under another user ID, oversize and malformed frames, paged windows and a subscriber that stops reading.

## 3. Bar feed

- [ ] Feed the current companion and the service identical synthetic inputs and compare the bytes of `/v2/metrics` and `/v2/samples`. Cover steps 1 and 5, `after`, gaps, missing IDs and 48 IDs. Run `cargo test --locked` in `companion/` and `bun test` in `bar/`.
- [ ] On a physical Bar, verify that no listener exists before verification, and check invalid peers, link loss and retry.

## 4. History

- [ ] Test budgets, stalled writes, crashes, erase mid-flush, denied erase and restart. Exclude processes and `ext.` data. Check bad IDs, tier gaps, clock changes and terminal defaults against unchanged Bar views.

## 5. Config

- [ ] Publish reader and writer fixtures covering absent files, schema 1, nested unknown keys, typed `ext.` values, invalid values, unsupported schemas, malformed JSON and symlinks.
- [ ] Race writers on identical and distinct keys. Kill the writer before and after rename.
- [ ] Include migration, duplicate-key, future-revision, null versus absent and revision exhaustion fixtures.
- [ ] Pass every fixture with the Rust reader and writer, both directly and through the service. The native client's change runs the same fixtures.

## 6. Clients and rollback

- [ ] Build the standalone JSON CLI with transient startup and last-client shutdown. Test offline use and no hardware.
- [ ] Build the ratatui proof. Check 1 Hz redraw, resize and panic cleanup at 80×24 and 140×45 before building TUI code in parallel with native migration.
- [ ] Test both installation orders and removal. Roll back to the legacy job and confirm that the Bar resumes with unchanged settings.
