# Tasks

- [x] Implement off-by-default rule settings, conservative timing, cursor evaluation and the local event.
- [x] Exercise the evaluator with controlled feed replies and an injected clock.
- [ ] Measure the elapsed clock on the target Bar before enabling alerts. Run a development timing probe with a scripted USB feed. Capture request send, reply receive, evaluation and cue-start readings and their clock continuity. Compare the clock's resolution and worst-case read error against an independent elapsed reference and record a supported bound for both endpoints. Step wall time forward and backward during an outstanding reply and across a high excursion. Verify a dependable elapsed clock stays unaffected, or the probe marks the affected interval unusable. Replay the stale reply, clock rounding and missed-poll scenarios. Record firmware and API versions, clock source, error bound, build and replay commands, expected and observed cursor and cue latency.
- [ ] Wire persisted settings, reserve the selected feed metric and consume the local event.
- [ ] Verify USB feed projection, display, audio and exit behavior on a physical Bar.
- [ ] Apply the catalog requirements when the catalog update includes a build with alerts.
