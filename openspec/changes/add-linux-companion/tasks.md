## 1. Shared contract

- [ ] Consume the separate core extraction. Check byte-for-byte Mac synthetic feed parity with fixed clocks, epochs and scenarios. Keep native mapping, HTTP, history and Bar parser tests.
- [ ] On Apple Silicon run the native sampler and import the public USB adapter from a Cargo integration test. Exercise both firmware probes with a physical Bar without opening a listener. Run the locked Git install using a local Git URL pinned to the extraction commit and an isolated destination.
- [ ] Replay at least two procfs and sysfs trees through Linux collection, `SampleSource`, history and shared HTTP/JSON goldens. Exercise malformed input, startup, epochs, projection, nulls, five-second rows, gaps, restart and `after`. Pass the resulting responses through the Bar reader.

## 2. Timing and collection

- [ ] Test suspend between ticks and during collection or the lock wait. Test a second-read clock jump and both publication and five-second bucket closure orders.
- [ ] Test failed reads with devices still attached, resets, replacement during the disk identity check, sparse CPUs, hotplug, zero and unavailable readings, fan ordinals, mixed GPUs and stale or newly ineligible helper results.
- [ ] Test USB startup and renewal, including suspend between the probes. Test expiry and suspend separately before the first byte and after a partial write. Verify the actual Bar reader keeps the last accepted sample and freshness timestamp after truncation, and accepts a new sample after fresh verification.

## 3. Physical acceptance

- [ ] Prove the unprivileged musl slice first. Capture the installed Bar's full first window in under 1,500 ms, the cursor and next `after`, and live readings at idle and under load against ordinary Linux counters. Exercise step 5 through the HTTP harness before optional collection.
- [ ] Use a 72-row synthetic window with 32 logical CPUs and two fans. On the installed Bar with default pages verify fixed widgets stay live and exactly 28 cores are projected.
- [ ] Record USB identity and firmware checks. Verify isolation from a second interface, restart, unplug/replug and suspend recovery. Check stdout, stderr and the journal for link and service state only. Verify no network or firewall settings change.

## 4. Artifact and resource checks

- [ ] Inspect static linkage with `file` and `readelf -lW -dW`. Verify repeat install, bad digest, symlinked or unrelated destinations, and edited unit and binary on reinstall and uninstall. Check contents and activation state after failures. Check foreground and explicit user start and stop.
- [ ] Measure five-minute idle CPU and RSS after the ten-minute warm-up, with attached and disconnected USB. Verify an eligible NVIDIA helper publishes for all 300 measured ticks and passes the resource budgets while enabled. Verify the same cadence and every GPU's idle-power result in the matched enabled power trial.
- [ ] Run `cargo build --workspace --locked`, `cargo test --workspace --locked`, `cargo clippy --workspace --all-targets --locked -- -D warnings` and `cargo fmt --all -- --check`, with focused Bar feed tests. Run cross-target checks where the toolchain is already installed. Record exact revision, commands and outputs, artifact and hardware evidence, and tested distro and driver combinations.
