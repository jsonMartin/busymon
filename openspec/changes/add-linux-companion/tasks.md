## 1. Shared contract

- [ ] Check Mac byte parity, native sampling, public USB integration and locked Git install.
- [ ] Replay two procfs and sysfs fixtures through shared HTTP goldens and the Bar reader.
- [ ] Test collection and USB timing with deterministic clocks, including a second-read jump.

## 2. Linux acceptance

- [ ] Prove the musl slice on the installed Bar, then verify 32 CPUs and two fans with a full synthetic window.
- [ ] Verify counter resets, sparse CPUs, sensor failures, USB isolation, reconnect, suspend and sample-free logs.
- [ ] Verify installer ownership, systemd and foreground paths, and static linkage.
- [ ] Run workspace build, test, clippy and fmt, plus focused Bar tests. Record resource and power measurements.
