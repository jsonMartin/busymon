# Tasks

## 1. Measurement interfaces

- [ ] Extract the collector and ring. Validate batched readers, namespace, duplicate and replacement cases, independent policies and typed failure.
- [ ] Verify 250/500 ms overlap, 900/1,000 ms arbitration, fixed Bar timing under custom policy, shared reset and delta paths, lag or failure and the reserved ring. Run `cargo test --workspace --locked`.
- [ ] Verify both GPU startup orders and owner crash recovery. Demonstrate which native readers can run sub-second, measure CPU and energy against 1 s, and qualify the contract before freezing it.

## 2. Feed and consumption

- [ ] Check legacy bytes and deployed parser at both steps with extras and supplemental requests. Exercise extra-ID round trips and old-companion fallback. Run `bun test` in `bar/` and verify physical USB, invalid peers, request-time link loss and retry cancellation.
- [ ] Link the unsigned Swift host with regenerated bindings. Exercise registration, policy and scheduler configuration, native and synthetic sessions, process isolation and Rust/Swift result parity including the UTC anchor and sleep-inclusive elapsed time.
- [ ] Verify locked and untracked override sources with Cargo metadata. Run `bash tools/test-install.sh` and test a locked Git install of the companion from the candidate revision.
