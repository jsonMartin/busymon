import { expect, test } from "bun:test";
import { AlertEvaluator } from "../src/alerts";
import type { AlertClockReading, AlertEvent, VerifiedAlertClock } from "../src/alerts";
import { MEMORY_PRESSURE_LEVEL } from "../src/samples";
import { normalizeSettings } from "../src/settings";
import { catalogue, snapshot, windowFor } from "./feed";

const cpuRule = { enabled: true, sustain: 3, cooldown: 6 };
const stamp = (ms: number, continuity = 0): AlertClockReading => ({ ms, continuity });

function fixture(config: unknown = cpuRule) {
  const { alerts } = normalizeSettings({ alerts: config });
  const ids = [alerts.metric];
  const feed = windowFor(ids);
  let time: AlertClockReading | undefined;
  const clock: VerifiedAlertClock = { maxReadErrorMs: 1, read: () => time };
  const evaluator = new AlertEvaluator(alerts, clock);
  const reply = (body: ReturnType<typeof snapshot>, sent: AlertClockReading | undefined,
    received: AlertClockReading, evaluated = received) => {
    time = evaluated;
    let offered = false;
    let event: AlertEvent | undefined;
    try {
      feed.accept(body, received.ms, (sample) => {
        offered = true;
        event = evaluator.evaluate(sample, sent, received);
      });
    } finally {
      if (!offered) evaluator.interrupt();
    }
    return event;
  };
  const at = (second: number, value: number | null, rows: readonly (readonly number[])[] = [], epoch = 1) =>
    reply(snapshot(epoch, second + 1, ids, [value], rows), stamp(second * 1_000), stamp(second * 1_000));
  return { evaluator, ids, at, reply, feed, setClock: (reading: typeof time) => { time = reading; } };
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
    const config = { enabled: true, metric: MEMORY_PRESSURE_LEVEL, threshold, sustain, cooldown };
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

test("the controlled timeline emits only at seconds 8 and 21", () => {
  const { at, evaluator } = fixture();
  const disabled = fixture({ ...cpuRule, enabled: false });
  const clears = new Map([[0, 0.8], [3, 0.9], [9, 0.8], [16, 0.8]]);
  const events: { second: number; event: AlertEvent }[] = [];
  for (let second = 0; second <= 32; second++) {
    const value = clears.get(second) ?? 0.95;
    const event = at(second, value);
    if (event) {
      events.push({ second, event });
      evaluator.cueStarted(event);
    }
    expect(disabled.at(second, value)).toBeUndefined();
  }
  expect(events).toEqual([
    { second: 8, event: { metric: "cpu", value: 0.95, epoch: 1, last: 9 } },
    { second: 21, event: { metric: "cpu", value: 0.95, epoch: 1, last: 22 } },
  ]);
});

test("cooldown starts at cue onset and compares the first high's earliest time", () => {
  for (const offset of [-1, 0, 1]) {
    const { reply, evaluator, ids, setClock } = fixture({ ...cpuRule, sustain: 1 });
    const emitAt = (last: number, ms: number, value: number, delay = 0) =>
      reply(snapshot(1, last, ids, [value], []), stamp(ms), stamp(ms + delay));
    emitAt(1, 10_000, 0);
    emitAt(2, 11_000, 1);
    const first = emitAt(3, 12_500, 1)!;
    expect(first.last).toBe(3);
    setClock(stamp(13_000));
    evaluator.cueStarted(first);
    for (let last = 4; last <= 9; last++) emitAt(last, 13_000 + (last - 3) * 1_000, 0);
    // Expiry is 19,001 ms. Each reply arrives after expiry, but its earliest time can precede it.
    expect(emitAt(10, 19_003 + offset, 1, 5)).toBeUndefined();
    expect(emitAt(11, 20_100, 1)?.last).toBe(offset < 0 ? undefined : 11);
  }
});

test("only a valid intervening high from the same reply bridges a missed poll", () => {
  for (const [row, expected] of [[[[6, 0.95]], 9], [[], undefined], [[[6, 0.9]], undefined]] as const) {
    const { at } = fixture();
    at(3, 0.9);
    at(4, 0.95);
    expect(at(6, 0.95, row)).toBeUndefined();
    expect(at(7, 0.95)).toBeUndefined();
    expect(at(8, 0.95)?.last).toBe(expected);
  }
});

test("a missed crossing inside cooldown cannot qualify after expiry", () => {
  const { evaluator, at } = fixture();
  at(3, 0.8);
  for (let second = 4; second <= 7; second++) at(second, 0.95);
  const first = at(8, 0.95)!;
  expect(first.last).toBe(9);
  evaluator.cueStarted(first);
  for (let second = 9; second <= 13; second++) at(second, 0.8);
  expect(at(15, 0.95, [[15, 0.95]])).toBeUndefined();
  for (let second = 16; second <= 20; second++) expect(at(second, 0.95)).toBeUndefined();
  at(21, 0.8);
  for (let second = 22; second <= 25; second++) expect(at(second, 0.95)).toBeUndefined();
  expect(at(26, 0.95)?.last).toBe(27);
});

test("a session starting high ignores a historical clear and waits for a live clear", () => {
  const { at } = fixture();
  expect(at(1, 1, [[1, 0.1]])).toBeUndefined();
  for (let second = 2; second < 8; second++) expect(at(second, 1)).toBeUndefined();
  at(8, 0.9);
  for (let second = 9; second <= 12; second++) expect(at(second, 1)).toBeUndefined();
  expect(at(13, 1)?.last).toBe(14);
});

test("only pressure code 4 is high, codes 1 and 2 clear, and unavailable pressure disarms", () => {
  for (const invalid of [null, 3, undefined]) {
    const { at, feed, reply, ids } = fixture({ ...cpuRule, metric: MEMORY_PRESSURE_LEVEL });
    at(0, 1);
    at(1, 4);
    if (invalid === undefined) {
      reply({ ...snapshot(1, 3, [], [], []), missing: ids }, stamp(2_000), stamp(2_000));
      feed.configure([]);
      feed.configure(ids);
    } else {
      at(2, invalid);
    }
    for (let second = 3; second <= 8; second++) expect(at(second, 4)).toBeUndefined();
    at(9, 2);
    for (let second = 10; second <= 13; second++) expect(at(second, 4)).toBeUndefined();
    expect(at(14, 4)).toEqual({ metric: MEMORY_PRESSURE_LEVEL, value: 4, epoch: 1, last: 15 });
  }
});

test("duplicates never advance or extend freshness", () => {
  const { at, reply, ids } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  expect(reply(snapshot(1, 2, ids, [0.98], []), stamp(2_000), stamp(2_000))).toBeUndefined();
  expect(reply(snapshot(1, 2, ids, [0.8], []), stamp(3_997), stamp(3_997))).toBeUndefined();
  for (let last = 3; last <= 9; last++) {
    const now = stamp((last + 1) * 1_000);
    expect(reply(snapshot(1, last, ids, [0.98], []), now, now)).toBeUndefined();
  }
});

test("a larger cursor gap disarms even when all skipped readings are high", () => {
  const { at, ids, reply } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  // The clock has advanced by two seconds but the cursor has advanced by three.
  expect(reply(snapshot(1, 5, ids, [0.98], [[3, 0.98], [4, 0.98]]), stamp(3_000), stamp(3_000)))
    .toBeUndefined();
  for (let last = 6; last <= 11; last++) {
    const now = stamp((last - 2) * 1_000);
    expect(reply(snapshot(1, last, ids, [0.98], []), now, now)).toBeUndefined();
  }
});

test("feed interruption and catalogue change disarm without shortening cooldown", () => {
  const { at, feed, ids, evaluator } = fixture({ ...cpuRule, sustain: 1 });
  at(0, 0.8);
  at(1, 0.98);
  const first = at(3, 0.98, [[3, 0.98]])!;
  expect(first.last).toBe(4);
  evaluator.cueStarted(first);
  evaluator.interrupt();
  expect(at(4, 0.98)).toBeUndefined();
  feed.acceptCatalogue(catalogue(2, ids));
  expect(at(5, 0.98, [], 2)).toBeUndefined();
  at(6, 0.8, [], 2);
  for (let second = 7; second <= 11; second++) expect(at(second, 0.98, [], 2)).toBeUndefined();
  at(12, 0.8, [], 2);
  at(13, 0.98, [], 2);
  at(14, 0.98, [], 2);
  expect(at(15, 0.98, [], 2)?.epoch).toBe(2);
});

test("a catalogue epoch change during sustain discards the old crossing", () => {
  const { at, feed, ids } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  at(2, 0.98);
  feed.acceptCatalogue(catalogue(2, ids));
  for (let second = 3; second <= 8; second++) expect(at(second, 0.98, [], 2)).toBeUndefined();
  at(9, 0.8, [], 2);
  for (let second = 10; second < 14; second++) expect(at(second, 0.98, [], 2)).toBeUndefined();
  expect(at(14, 0.98, [], 2)?.epoch).toBe(2);
});

test("rejects a late reply at the freshness boundary despite a qualifying sustain", () => {
  for (const [received, evaluated, expected] of [
    [7_020, 7_496, 5], [7_020, 7_497, undefined], [8_000, 8_000, undefined],
  ] as const) {
    const { at, reply, ids } = fixture();
    at(0, 0.8);
    reply(snapshot(1, 2, ids, [0.98], []), stamp(1_450), stamp(1_450));
    reply(snapshot(1, 3, ids, [0.98], []), stamp(4_100), stamp(4_100));
    reply(snapshot(1, 4, ids, [0.98], [], 2_489), stamp(6_990), stamp(7_000));
    const event = reply(snapshot(1, 5, ids, [0.98], [], 2_500), stamp(7_000), stamp(received), stamp(evaluated));
    expect(event?.last).toBe(expected);
  }
});

test("cooldown remains conservative across detected forward and backward steps", () => {
  for (const offset of [-60_000, 60_000]) {
    const { at, evaluator, reply, ids } = fixture({ ...cpuRule, sustain: 1 });
    at(0, 0.8);
    at(1, 0.98);
    at(2, 0.98);
    const first = at(3, 0.98)!;
    expect(first.last).toBe(4);
    evaluator.cueStarted(first);
    for (let second = 4; second <= 15; second++) {
      const value = second === 4 || (second >= 8 && second <= 12) ? 0.8 : 0.98;
      const now = stamp(second * 1_000 + offset, 1);
      expect(reply(snapshot(1, second + 1, ids, [value], []), now, now)?.last)
        .toBe(second === 15 ? 16 : undefined);
    }
  }
});

test("clock steps cannot restart a proven expired cooldown", () => {
  for (const offset of [-60_000, 60_000]) {
    const { at, evaluator, reply, ids } = fixture({ ...cpuRule, sustain: 1 });
    at(0, 0.8);
    at(1, 0.98);
    at(2, 0.98);
    const first = at(3, 0.98)!;
    expect(first.last).toBe(4);
    evaluator.cueStarted(first);
    for (let second = 4; second < 100; second++) at(second, 0.8);
    for (let second = 100; second <= 104; second++) {
      const now = stamp(second * 1_000 + offset, 1);
      const value = second === 100 ? 0.8 : 0.98;
      expect(reply(snapshot(1, second + 1, ids, [value], []), now, now)?.last)
        .toBe(second === 103 ? 104 : undefined);
    }
  }
});

// Cooldown expiry is 9,001 ms. A late clear can predate it while the evaluation clock is already past it.
function lateClearAfterExpiry(sent: AlertClockReading | undefined) {
  const run = fixture({ ...cpuRule, sustain: 1 });
  run.at(0, 0.8);
  run.at(1, 0.98);
  run.at(2, 0.98);
  run.evaluator.cueStarted(run.at(3, 0.98)!);
  for (let second = 4; second <= 8; second++) run.at(second, 0.8);
  run.reply(snapshot(1, 10, run.ids, [0.8], []), sent, stamp(9_500));
  return run;
}

test.each([-60_000, 60_000])("the evaluation clock proves expiry before a %d ms step", (offset) => {
  for (const sent of [stamp(9_000), undefined]) {
    const { reply, ids } = lateClearAfterExpiry(sent);
    for (let second = 10; second <= 13; second++) {
      const now = stamp(second * 1_000 + offset, 1);
      const value = second === 10 ? 0.8 : 0.98;
      expect(reply(snapshot(1, second + 1, ids, [value], []), now, now)?.last)
        .toBe(second === 13 ? 14 : undefined);
    }
  }
});

test("proven expiry still suppresses a late high that may precede it on the same clock", () => {
  const { at, reply, ids } = lateClearAfterExpiry(stamp(9_000));
  expect(reply(snapshot(1, 11, ids, [0.98], [], 600), stamp(9_500), stamp(9_600))).toBeUndefined();
  for (let second = 11; second <= 13; second++) expect(at(second, 0.98)).toBeUndefined();
});

test("a missing cue-start reading recovers with a fresh cooldown and crossing", () => {
  const { at, evaluator, setClock } = fixture({ ...cpuRule, sustain: 1, cooldown: 1 });
  at(0, 0.8);
  at(1, 0.98);
  at(2, 0.98);
  const first = at(3, 0.98)!;
  expect(first.last).toBe(4);
  setClock(undefined);
  evaluator.cueStarted(first);
  at(4, 0.8);
  for (let second = 5; second <= 8; second++) expect(at(second, 0.98)).toBeUndefined();
  at(9, 0.8);
  at(10, 0.98);
  at(11, 0.98);
  expect(at(12, 0.98)?.last).toBe(13);
});

test("arrival jitter cannot manufacture sustain", () => {
  const { at, ids, reply } = fixture();
  at(0, 0.8);
  for (let second = 1; second <= 3; second++) at(second, 0.98);
  // Arrival differs by 3,195 ms. The samples are only 2,950 ms apart.
  expect(reply(snapshot(1, 5, ids, [0.98], []), stamp(3_950), stamp(4_195))).toBeUndefined();
  expect(at(5, 0.98)?.last).toBe(6);
});

test("whole-millisecond rounding cannot prove a 2,999.5 ms crossing", () => {
  const { ids, reply } = fixture();
  const ms = (us: number) => stamp(Math.floor(us / 1_000));
  reply(snapshot(1, 1, ids, [0.8], []), stamp(-1_000), stamp(-1_000));
  reply(snapshot(1, 2, ids, [0.98], []), ms(800), ms(950));
  reply(snapshot(1, 3, ids, [0.98], []), stamp(1_000), stamp(1_000));
  reply(snapshot(1, 4, ids, [0.98], []), stamp(2_000), stamp(2_000));
  expect(reply(snapshot(1, 5, ids, [0.98], []), ms(3_001_000), ms(3_001_300))).toBeUndefined();
  expect(reply(snapshot(1, 6, ids, [0.98], []), stamp(4_000), stamp(4_000))?.last).toBe(6);
});

test("the cursor count blocks an early cue even when elapsed bounds pass", () => {
  const { at, reply, ids } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  at(2, 0.98);
  expect(reply(snapshot(1, 4, ids, [0.98], []), stamp(4_100), stamp(4_100))).toBeUndefined();
  expect(reply(snapshot(1, 5, ids, [0.98], []), stamp(5_100), stamp(5_100))?.last).toBe(5);
});

test("detected forward and backward steps invalidate crossings even with enough cursors", () => {
  for (const offset of [-100, 100]) {
    for (const duringReply of [false, true]) {
      const { at, reply, ids } = fixture();
      at(0, 0.8);
      for (let second = 1; second <= 4; second++) at(second, 0.98);
      for (let second = 5; second <= 10; second++) {
        const now = stamp(second * 1_000 + offset, 1);
        const sent = duringReply && second === 5 ? stamp(second * 1_000) : now;
        expect(reply(snapshot(1, second + 1, ids, [0.98], []), sent, now)).toBeUndefined();
      }
      for (let second = 11; second <= 16; second++) {
        const now = stamp(second * 1_000 + offset, 1);
        const value = second === 11 ? 0.8 : 0.98;
        expect(reply(snapshot(1, second + 1, ids, [value], []), now, now)?.last)
          .toBe(second === 16 ? 17 : undefined);
      }
    }
  }
});

test("an unverified clock cannot start a crossing", () => {
  const { at, reply, ids } = fixture();
  at(0, 0.8);
  reply(snapshot(1, 2, ids, [0.98], []), undefined, stamp(1_000));
  for (let second = 2; second <= 8; second++) expect(at(second, 0.98)).toBeUndefined();
});

test("rule changes clear the crossing and cooldown, and an unchanged refresh preserves sustain", () => {
  const { at, evaluator } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  at(2, 0.98);
  evaluator.setRule(normalizeSettings({ alerts: cpuRule }).alerts);
  at(3, 0.98);
  at(4, 0.98);
  const pending = at(5, 0.98)!;
  expect(pending.last).toBe(6);
  evaluator.cueStarted(pending);
  evaluator.setRule(normalizeSettings().alerts);
  at(6, 0.98);
  evaluator.setRule(normalizeSettings({ alerts: { ...cpuRule, threshold: 92, sustain: 1 } }).alerts);
  evaluator.cueStarted(pending);
  for (let second = 7; second <= 8; second++) expect(at(second, 0.98)).toBeUndefined();
  at(9, 0.92);
  at(10, 0.98);
  at(11, 0.98);
  expect(at(12, 0.98)?.last).toBe(13);
});

test("editing an enabled rule while high requires a new clear", () => {
  const { at, evaluator } = fixture();
  at(0, 0.8);
  at(1, 0.98);
  evaluator.setRule(normalizeSettings({ alerts: { ...cpuRule, sustain: 1 } }).alerts);
  for (let second = 2; second <= 5; second++) expect(at(second, 0.98)).toBeUndefined();
  at(6, 0.8);
  at(7, 0.98);
  at(8, 0.98);
  expect(at(9, 0.98)?.last).toBe(10);
});

test("the feed parser offers only validated step-1 current replies and history", () => {
  const ids = ["cpu"];
  const feed = windowFor(ids);
  const rejected = () => { throw new Error("Unexpected alert input"); };
  expect(() => feed.accept(snapshot(1, 1, ids, [2], []), 0, rejected)).toThrow("Invalid metric value");
  expect(() => feed.accept(snapshot(1, 2, ids, [0.9], [[1, 0.9], [1, 0.9]]), 0, rejected))
    .toThrow("Invalid sample row position");
  expect(feed.accept(snapshot(1, 0, ids, [null], [], null), 0, rejected)).toBe(false);
  expect(feed.accept(snapshot(2, 1, ids, [0.9], []), 0, rejected)).toBe(false);
  const slower = windowFor(ids, 1, undefined, 5);
  expect(slower.accept(snapshot(1, 1, ids, [0.9], [], 0, 5), 0, rejected)).toBe(true);
});
