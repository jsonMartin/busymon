import { expect, test } from "bun:test";
import { AlertEvaluator } from "../src/alerts";
import type { AlertEvent } from "../src/alerts";
import { MAX_IDS, MEMORY_PRESSURE_LEVEL, SampleWindow, pageMetricIds } from "../src/samples";
import { normalizeSettings, RAM_PRESSURE_HISTORY } from "../src/settings";
import { catalogue, snapshot, windowFor } from "./feed";

const cpuRule = { enabled: true, sustain: 3, cooldown: 6 };

function fixture(config: unknown = cpuRule) {
  const { alerts } = normalizeSettings({ alerts: config });
  const ids = [alerts.metric];
  const feed = windowFor(ids);
  const evaluator = new AlertEvaluator(alerts);
  const reply = (body: ReturnType<typeof snapshot>, arrivedAt: number | undefined) => {
    let offered = false;
    let event: AlertEvent | undefined;
    try {
      feed.accept(body, arrivedAt, (sample) => {
        offered = true;
        event = evaluator.evaluate(sample);
      });
    } finally {
      if (!offered) evaluator.interrupt();
    }
    return event;
  };
  const at = (last: number, value: number | null, rows: readonly (readonly (number | null)[])[] = [], age: number | null = 0,
    epoch = 1) => reply(snapshot(epoch, last, ids, [value], rows, age), last * 1_000);
  return { evaluator, ids, at, reply, feed };
}

test("new and upgraded installs default off and retain saved settings", () => {
  const defaults = { enabled: false, metric: "cpu", threshold: 90, sustain: 30, cooldown: 60, output: "led" };
  expect(normalizeSettings().alerts).toEqual(defaults);
  const saved = { display: { show_percent: true }, ram: { source: "alternate" }, rotation: { dwell: 20 } };
  const { alerts, ...unchanged } = normalizeSettings(saved);
  expect(alerts).toEqual(defaults);
  expect(unchanged.showPercent).toBe(true);
  expect(unchanged.rotation.dwell).toBe(20);
  expect(unchanged.widgets.ram.source).toBe("alternate");
  const { alerts: configured, ...rest } = normalizeSettings({ ...saved, alerts: { enabled: true } });
  expect(configured).toEqual({ ...defaults, enabled: true });
  expect(rest).toEqual(unchanged);
});

test("accepts only supported metrics and integer settings within range", () => {
  const alerts = (config: unknown) => normalizeSettings({ alerts: config }).alerts;
  for (const [threshold, sustain, cooldown] of [[1, 1, 600], [99, 600, 1]]) {
    const config = { enabled: true, metric: "cpu", threshold, sustain, cooldown };
    expect(alerts(config)).toEqual({ ...config, output: "led" });
  }
  for (const invalid of [
    { enabled: "true" }, { metric: "gpu" }, { threshold: 0 }, { threshold: 100 },
    { threshold: 90.5 }, { sustain: 0 }, { sustain: 601 }, { sustain: NaN },
    { cooldown: 0 }, { cooldown: 601 }, { cooldown: "60" }, { output: "unsupported" },
  ]) {
    expect(alerts({ ...cpuRule, ...invalid }).enabled).toBe(false);
  }
});

test("reserves off-page CPU at step 1 before optional series and keeps RAM pressure", () => {
  const coreIds = Array.from({ length: MAX_IDS }, (_, i) => `cpu.${i}`);
  const ramIds = ["mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL];
  const cat = catalogue(1, ["cpu", ...ramIds]);
  const cores = coreIds.map((id, i) => ({
    id, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": i },
  }));
  const pages = [{ layout: "split", slots: [RAM_PRESSURE_HISTORY, "cores"] }] as const;
  for (const step of [1, 5] as const) {
    const feed = new SampleWindow(step);
    feed.acceptCatalogue({ ...cat, metrics: [...cat.metrics, ...cores] });
    feed.configurePages(pages, "used", "cpu");
    const url = new URL(feed.url());
    const ids = url.searchParams.get("m")!.split(",");
    const reserved = step === 1 ? ["cpu"] : [];
    expect(ids).toEqual([...reserved, ...ramIds, ...coreIds.slice(0, MAX_IDS - ramIds.length - reserved.length)]);
    expect(pageMetricIds(pages, feed.metrics, "used")).toEqual([...ramIds, ...coreIds.slice(0, MAX_IDS - ramIds.length)]);
  }
});

test("reserves off-page critical pressure at the metric cap and deduplicates it for RAM", () => {
  const coreIds = Array.from({ length: MAX_IDS }, (_, i) => `cpu.${i}`);
  const cat = catalogue(1, [MEMORY_PRESSURE_LEVEL, "mem.used"]);
  const feed = new SampleWindow();
  feed.acceptCatalogue({ ...cat, metrics: [...cat.metrics, ...coreIds.map((id, i) => ({
    id, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": i },
  }))] });
  feed.configurePages([{ layout: "full", slots: ["cores"] }], "used", MEMORY_PRESSURE_LEVEL);
  const requested = new URL(feed.url()).searchParams.get("m")!.split(",");
  expect(requested).toEqual([MEMORY_PRESSURE_LEVEL, ...coreIds.slice(0, MAX_IDS - 1)]);

  feed.configurePages([{ layout: "split", slots: ["ram", "cores"] }], "used", MEMORY_PRESSURE_LEVEL);
  const shared = new URL(feed.url()).searchParams.get("m")!.split(",");
  expect(shared).toEqual([MEMORY_PRESSURE_LEVEL, "mem.used", ...coreIds.slice(0, MAX_IDS - 2)]);
});

test("the controlled timeline emits only at seconds 7 and 20", () => {
  const { at, evaluator } = fixture();
  const disabled = fixture({ ...cpuRule, enabled: false });
  const clears = new Map([[0, 0.8], [3, 0.9], [9, 0.8], [16, 0.8]]);
  const events: { second: number; event: AlertEvent }[] = [];
  for (let second = 0; second <= 32; second++) {
    const value = clears.get(second) ?? 0.95;
    const event = at(second + 1, value);
    if (event) {
      events.push({ second, event });
      expect(evaluator.cueStarted(event)).toBe(true);
    }
    expect(disabled.at(second + 1, value)).toBeUndefined();
  }
  expect(events).toEqual([
    { second: 7, event: { metric: "cpu", value: 0.95, epoch: 1, last: 8 } },
    { second: 20, event: { metric: "cpu", value: 0.95, epoch: 1, last: 21 } },
  ]);
});

test.each([1, 3, 600])("%i seconds of sustain needs N+1 consecutive high cursor positions", (sustain) => {
  const { at } = fixture({ ...cpuRule, sustain });
  at(1, 0.9);
  for (let last = 2; last < sustain + 2; last++) expect(at(last, 0.95)).toBeUndefined();
  expect(at(sustain + 2, 0.95)).toEqual({ metric: "cpu", value: 0.95, epoch: 1, last: sustain + 2 });
});

test.each([7, 8])("credits same-epoch gaps towards cooldown and checks the first high at cursor %i", (last) => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 5 });
  at(1, 0.8);
  at(2, 0.98);
  expect(evaluator.cueStarted(at(3, 0.98)!)).toBe(true);
  at(last - 1, 0.8);
  expect(at(last, 0.98)).toBeUndefined();
  expect(at(last + 1, 0.98)?.last).toBe(last === 8 ? 9 : undefined);
});

test("a changed epoch restarts an active cooldown from its first sample and requires a current clear", () => {
  const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1, cooldown: 5 });
  at(1, 0.8);
  at(2, 0.98);
  evaluator.cueStarted(at(3, 0.98)!);
  at(7, 0.8);

  feed.acceptCatalogue(catalogue(2, ids));
  at(0, null, [], null, 2);
  const next = (last: number, value: number) => at(last, value, [], 0, 2);
  expect(next(40, 0.98)).toBeUndefined();
  next(41, 0.8);
  expect(next(42, 0.98)).toBeUndefined();
  expect(next(43, 0.98)).toBeUndefined();
  next(44, 0.8);
  expect(next(45, 0.98)).toBeUndefined();
  expect(next(46, 0.98)?.last).toBe(46);
});

test("a cursor that expired cooldown before an epoch change cannot restart it", () => {
  const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1, cooldown: 2 });
  at(1, 0.8);
  at(2, 0.98);
  evaluator.cueStarted(at(3, 0.98)!);
  at(6, 0.98);

  feed.acceptCatalogue(catalogue(2, ids));
  expect(at(1, 0.98, [], 0, 2)).toBeUndefined();
  expect(at(2, 0.98, [], 0, 2)).toBeUndefined();
  at(3, 0.8, [], 0, 2);
  at(4, 0.98, [], 0, 2);
  expect(at(5, 0.98, [], 0, 2)?.last).toBe(5);
});

test("a queued cue cannot carry an already expired cooldown into a new epoch", () => {
  const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1, cooldown: 2 });
  at(1, 0.8);
  at(2, 0.98);
  const cue = at(3, 0.98)!;
  expect(at(5, 0.98, [[4, 0.98]])).toBeUndefined();
  expect(evaluator.cueStarted(cue)).toBe(true);

  feed.acceptCatalogue(catalogue(2, ids));
  at(1, 0.8, [], 0, 2);
  expect(at(2, 0.98, [], 0, 2)).toBeUndefined();
  expect(at(3, 0.98, [], 0, 2)?.last).toBe(3);
});

test("a slow draw keeps only the newest waiting crossing and preserves the active draw", () => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 2, output: "chime" });
  const crossing = (start: number) => {
    at(start, 0.8);
    at(start + 1, 0.95);
    return at(start + 2, 0.95);
  };
  const first = crossing(1)!;
  evaluator.setCueInFlight(first);
  const second = crossing(4)!;
  const third = crossing(7)!;
  expect([first?.last, second?.last, third?.last]).toEqual([3, 6, 9]);
  expect(evaluator.pendingCue).toBe(third);
  expect(evaluator.cueStarted(first)).toBe(false);
  evaluator.setCueInFlight(undefined);
  expect(evaluator.cueStarted(second)).toBe(false);
  expect(evaluator.pendingCue).toBe(third);
  expect(evaluator.cueStarted(third)).toBe(true);
  expect(evaluator.pendingCue).toBeUndefined();
});

test("slow output cannot replay five minutes of crossings after recovery", () => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 1 });
  for (let cursor = 1; cursor <= 300; cursor += 3) {
    at(cursor, 0.8);
    at(cursor + 1, 0.95);
    expect(at(cursor + 2, 0.95)?.last).toBe(cursor + 2);
  }
  expect(evaluator.pendingCue?.last).toBe(300);
  at(301, 0.8);
  expect(evaluator.pendingCue).toBeUndefined();
});

test.each(["clear", "stale", "invalid", "gap", "interruption"])("%s discards an unsent cue without cooldown", (cause) => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 60 });
  at(1, 0.8);
  at(2, 0.95);
  const event = at(3, 0.95)!;
  if (cause === "clear") at(4, 0.9);
  if (cause === "stale") at(3, 0.95, [], 3_000);
  if (cause === "invalid") at(4, null);
  if (cause === "gap") at(6, 0.95);
  if (cause === "interruption") evaluator.interrupt();
  expect(evaluator.pendingCue).toBeUndefined();
  expect(evaluator.cueStarted(event)).toBe(false);
  at(7, 0.8);
  at(8, 0.95);
  expect(at(9, 0.95)?.last).toBe(9);
});

test("a fresh clear silences a dispatched cue after interruption but preserves its cooldown", () => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, output: "chime" });
  at(1, 0.8);
  at(2, 0.98);
  const cue = at(3, 0.98)!;
  evaluator.setCueInFlight(cue);
  evaluator.interrupt();
  at(4, 0.8);
  expect(at(5, 0.98)).toBeUndefined();
  expect(at(6, 0.98)).toBeUndefined();
  expect(evaluator.cueStarted(cue)).toBe(false);
  evaluator.setCueInFlight(undefined);

  at(7, 0.8);
  expect(at(8, 0.98)).toBeUndefined();
  expect(at(9, 0.98)).toBeUndefined();
  at(10, 0.8);
  expect(at(11, 0.98)).toBeUndefined();
  expect(at(12, 0.98)?.last).toBe(12);
});

test.each(["before restart", "after the new clear", "after both new highs"])(
  "a blink acknowledged %s keeps its cooldown across a restart", (when) => {
    const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1, output: "chime" });
    at(6, 0.8);
    at(7, 0.95);
    const cue = at(8, 0.95)!;
    evaluator.setCueInFlight(cue);
    const acknowledge = () => {
      expect(evaluator.cueStarted(cue)).toBe(when === "before restart");
      evaluator.setCueInFlight(undefined);
    };
    if (when === "before restart") acknowledge();

    feed.acceptCatalogue(catalogue(2, ids));
    at(0, null, [], null, 2);
    const next = (last: number, value: number) => at(last, value, [], 0, 2);
    next(1, 0.8);
    if (when === "after the new clear") acknowledge();
    expect(next(2, 0.95)).toBeUndefined();
    expect(next(3, 0.95)).toBeUndefined();
    if (when === "after both new highs") acknowledge();
    next(6, 0.8);
    expect(next(7, 0.95)).toBeUndefined();
    expect(next(8, 0.95)?.last).toBe(8);
  },
);

test("a new epoch's clear silences the old chime without reviving an expired cooldown", () => {
  const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1, cooldown: 2, output: "chime" });
  at(1, 0.8);
  at(2, 0.98);
  const cue = at(3, 0.98)!;
  evaluator.setCueInFlight(cue);
  at(5, 0.98, [[4, 0.98]]);

  feed.acceptCatalogue(catalogue(2, ids));
  at(1, 0.8, [], 0, 2);
  expect(at(2, 0.98, [], 0, 2)).toBeUndefined();
  const next = at(3, 0.98, [], 0, 2)!;
  expect(next.last).toBe(3);
  expect(evaluator.cueStarted(cue)).toBe(false);
  evaluator.setCueInFlight(undefined);
  expect(evaluator.pendingCue).toBe(next);
});

test("a rejected blink releases its reserved cooldown after a restart", () => {
  const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1 });
  at(1, 0.8);
  at(2, 0.95);
  evaluator.setCueInFlight(at(3, 0.95)!);
  feed.acceptCatalogue(catalogue(2, ids));
  at(1, 0.8, [], 0, 2);
  evaluator.setCueInFlight(undefined);
  at(2, 0.95, [], 0, 2);
  expect(at(3, 0.95, [], 0, 2)?.last).toBe(3);
});

test.each(["rejected", "accepted", "cleared", "stale", "interrupted"])(
  "a crossing confirmed during a reserved cooldown stays conditional (%s)", (outcome) => {
    const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 3 });
    at(1, 0.8);
    at(2, 0.95);
    const first = at(3, 0.95)!;
    evaluator.setCueInFlight(first);
    at(4, 0.8);
    at(5, 0.95);
    // Cooldown expires at 6, but the crossing started at 5.
    expect(at(6, 0.97)).toBeUndefined();
    expect(evaluator.pendingCue).toBeUndefined();
    if (outcome === "accepted") expect(evaluator.cueStarted(first)).toBe(false);
    if (outcome === "cleared") at(7, 0.8);
    if (outcome === "stale") at(7, 0.97, [], 3_000);
    if (outcome === "interrupted") evaluator.interrupt();
    evaluator.setCueInFlight(undefined);
    expect(evaluator.pendingCue).toEqual(outcome === "rejected"
      ? { metric: "cpu", epoch: 1, last: 6, value: 0.97 } : undefined);
  },
);

test("only the same reply's valid intervening high bridges one missed poll", () => {
  for (const [rows, expected] of [[[[6, 0.95]], 8], [[], undefined], [[[6, 0.9]], undefined]] as const) {
    const { at } = fixture();
    at(4, 0.9);
    at(5, 0.95);
    expect(at(7, 0.95, rows)).toBeUndefined();
    expect(at(8, 0.95)?.last).toBe(expected);
  }
});

test("a missed crossing during cooldown cannot qualify after expiry", () => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1, cooldown: 5 });
  at(1, 0.8);
  at(2, 0.98);
  evaluator.cueStarted(at(3, 0.98)!);
  at(6, 0.8);
  expect(at(8, 0.98, [[7, 0.98]])).toBeUndefined();
  expect(at(9, 0.98)).toBeUndefined();
  at(10, 0.8);
  at(11, 0.98);
  expect(at(12, 0.98)?.last).toBe(12);
});

test("startup, larger gaps, feed interruptions and catalogue changes require a fresh current clear", () => {
  for (const cause of ["startup", "gap", "interrupt", "epoch"]) {
    const { at, evaluator, feed, ids } = fixture({ ...cpuRule, sustain: 1 });
    if (cause !== "startup") {
      at(1, 0.9);
      at(2, 0.98);
    }
    const epoch = cause === "epoch" ? 2 : 1;
    const last = cause === "gap" ? 5 : epoch === 2 || cause === "startup" ? 1 : 3;
    if (cause === "interrupt") evaluator.interrupt();
    if (cause === "epoch") feed.acceptCatalogue(catalogue(epoch, ids));
    const rows = cause === "gap" ? [[3, 0.98], [4, 0.98]] : [];
    expect(at(last, 0.98, rows, 0, epoch)).toBeUndefined();
    expect(at(last + 1, 0.98, [], 0, epoch)).toBeUndefined();
    at(last + 2, 0.9, [], 0, epoch);
    at(last + 3, 0.98, [], 0, epoch);
    expect(at(last + 4, 0.98, [], 0, epoch)?.last).toBe(last + 4);
  }
});

test("duplicates never advance, a stale duplicate disarms, and history cannot rearm", () => {
  const { at } = fixture({ ...cpuRule, sustain: 1 });
  at(1, 0.9);
  at(2, 0.98);
  expect(at(2, 0.98)).toBeUndefined();
  expect(at(2, 0.98, [], 3_000)).toBeUndefined();
  expect(at(2, 0.9)).toBeUndefined();
  expect(at(4, 0.98, [[3, 0.9]])).toBeUndefined();
  expect(at(5, 0.98)).toBeUndefined();
  at(6, 0.9);
  at(7, 0.98);
  expect(at(8, 0.98)?.last).toBe(8);
});

test("late arrivals use Mac-reported age, with a strict 3000 ms boundary", () => {
  for (const [age, expected] of [[2_999, 3], [3_000, undefined], [null, undefined]] as const) {
    const { at, reply, ids, feed } = fixture({ ...cpuRule, sustain: 1 });
    at(1, 0.9);
    at(2, 0.98);
    expect(reply(snapshot(1, 3, ids, [0.98], [], age), undefined)?.last).toBe(expected);
    expect(feed.sampleTime).toBe(2_000);
    expect(feed.url()).toEndWith("&after=2");
  }
});

test("a late epoch change preserves widget readings and history until a timely reply", () => {
  const ids = ["cpu"];
  const feed = windowFor(ids);
  feed.accept(snapshot(1, 4, ids, [0.8], [[4, 0.8]]), 1_000);
  const newerEpoch = snapshot(2, 1, ids, [0.98], [[1, 0.98]]);

  expect(feed.accept(newerEpoch, undefined)).toBe(false);
  expect(feed.url()).toEndWith("&after=4");
  expect(feed.frame(3_600).current).toEqual([0.8]);
  expect(feed.frame(3_600).history.at(-1)).toEqual([4, 0.8]);
  expect(feed.frame(4_000).current).toBeUndefined();

  expect(feed.accept(newerEpoch, 4_000)).toBe(false);
  expect(feed.metrics.size).toBe(0);
});

test("null or stale input disarms until a fresh clear", () => {
  for (const [value, age] of [[null, 0], [0.98, null], [0.98, 3_000]] as const) {
    const { at } = fixture({ ...cpuRule, sustain: 1 });
    at(1, 0.9);
    at(2, 0.98);
    expect(at(3, value, [], age)).toBeUndefined();
    expect(at(4, 0.98)).toBeUndefined();
    expect(at(5, 0.98)).toBeUndefined();
    at(6, 0.9);
    at(7, 0.98);
    expect(at(8, 0.98)?.last).toBe(8);
  }
});

test("critical memory-pressure codes retain their evaluator behavior", () => {
  const { at } = fixture({ ...cpuRule, metric: MEMORY_PRESSURE_LEVEL, sustain: 1 });
  at(1, 1);
  at(2, 4);
  expect(at(3, 3)).toBeUndefined();
  expect(at(4, 4)).toBeUndefined();
  at(5, 2);
  at(6, 4);
  expect(at(7, 4)).toEqual({ metric: MEMORY_PRESSURE_LEVEL, value: 4, epoch: 1, last: 7 });
});

test("an unchanged refresh preserves sustain and a changed rule invalidates output and cooldown", () => {
  const { at, evaluator } = fixture({ ...cpuRule, sustain: 1 });
  at(1, 0.8);
  at(2, 0.98);
  expect(evaluator.setRule(normalizeSettings({ alerts: { ...cpuRule, sustain: 1 } }).alerts)).toBe(false);
  const pending = at(3, 0.98)!;
  expect(pending.last).toBe(3);
  expect(evaluator.setRule(normalizeSettings().alerts)).toBe(true);
  expect(evaluator.cueStarted(pending)).toBe(false);
  const changed = normalizeSettings({ alerts: { ...cpuRule, threshold: 92, sustain: 1 } }).alerts;
  expect(evaluator.setRule(changed)).toBe(true);
  expect(at(4, 0.98)).toBeUndefined();
  at(5, 0.92);
  at(6, 0.98);
  expect(evaluator.cueStarted(at(7, 0.98)!)).toBe(true);
  expect(evaluator.setRule({ ...changed, threshold: 93 })).toBe(true);
  expect(at(8, 0.98)).toBeUndefined();
  at(9, 0.93);
  at(10, 0.98);
  expect(at(11, 0.98)?.last).toBe(11);
});

test("the parser offers only validated step-1 replies", () => {
  const ids = ["cpu"];
  const feed = windowFor(ids);
  const rejected = () => { throw new Error("Unexpected alert input"); };
  expect(() => feed.accept(snapshot(1, 1, ids, [2], []), 0, rejected)).toThrow("Invalid metric value");
  expect(() => feed.accept(snapshot(1, 2, ids, [0.9], [[1, 0.9], [1, 0.9]]), 0, rejected))
    .toThrow("Invalid sample row position");
  expect(feed.accept(snapshot(2, 1, ids, [0.9], []), 0, rejected)).toBe(false);
  const slower = windowFor(ids, 1, undefined, 5);
  expect(slower.accept(snapshot(1, 1, ids, [0.9], [], 0, 5), 0, rejected)).toBe(true);
});
