# Tasks

## 1. Service and ownership

- [ ] Add the service mode with the lock, generations, the waiting login instance and the exiting transient instance. Test transient and login starts at the same moment, an owner crash and the takeover.
- [ ] Add legacy detection on the `doctor` probes. Test a loaded legacy KeepAlive job and a later legacy start, a listener held by another process and each unknown probe, and check that the service refuses, backs off and does not restart in a loop.

## 2. Sampling and protocol

- [ ] Move the readers and the macmon 0.12.2 adapter behind the service. Keep the tests for negative watts, missing versus zero, and fan mapping passing. Assert the order of the GPU reads in a tick, and that no other code path reads the GPU.
- [ ] Add batches, descriptors and the `ext.` rule. Test sequence numbers, sleep gaps, availability and unknown IDs.
- [ ] Add the socket protocol. Test capability negotiation, scope denial and refusal, a peer under another user ID, oversize and malformed frames, paged windows and a subscriber that stops reading.

## 3. Bar feed

- [ ] Feed the current companion and the service identical synthetic inputs and compare the bytes of `/v2/metrics` and `/v2/samples`. Cover steps 1 and 5, `after`, gaps, missing IDs and 48 IDs. Run `cargo test --locked` in `companion/` and `bun test` in `bar/`.
- [ ] On a physical Bar, verify that no listener exists before verification, and check invalid peers, link loss and retry.

## 4. Config

- [ ] Publish reader and writer fixtures for these cases:
  - a missing file;
  - a valid schema 1 file;
  - unknown nested data and typed `ext.` values;
  - invalid values;
  - an unsupported schema;
  - invalid JSON;
  - symlinks;
  - concurrent writers on the same key and on different keys;
  - a writer killed before the rename and a writer killed after it.
- [ ] Include migration, duplicate-key, future-revision, null versus absent and revision exhaustion fixtures.
- [ ] Pass every fixture with the Rust reader and writer, both directly and through the service. The native client's change runs the same fixtures.

## 5. Clients and rollback

- [ ] Build the standalone JSON CLI with transient startup and last-client shutdown. Test offline use and no hardware.
- [ ] Build the ratatui proof. Check 1 Hz redraw, resize and panic cleanup before building TUI code in parallel with native migration.
- [ ] Roll back to the legacy job, and confirm that the Bar resumes and the config file is unchanged.
