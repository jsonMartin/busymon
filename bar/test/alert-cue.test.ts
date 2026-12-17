import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import schema from "../src/appmeta/settings.json";
import { POLL_MS } from "../src/samples";
import { normalizeSettings, SETTINGS_VERSION } from "../src/settings";
import { renderMessage, TILE_IDS } from "../src/tiles";
import { catalogue, project, snapshot } from "./feed";
import { EMPTY_ADDED_PAGES, mockFirmwareFetch, stubStorage } from "./firmware-fetch";

const cols = ["cpu", "gpu", "mem.pressure.level"];
const empty = { layout: "full", slot_1: "none" };
const alert = { enabled: true, metric: "cpu", threshold: 90, sustain: 1, cooldown: 1, output: "led" };
const expectedPulse = { ...renderMessage(["CPU HIGH", "LIMIT 90%"]), timeout: 5 };
const memoryPulse = { ...renderMessage(["MEM PRESSURE", "CRITICAL"]), timeout: 5 };
const chimeRequest = { application_name: "io.github.jsonmartin.busymon", path: "sounds/threshold-chime.snd" };

test("firmware settings keep upgrade-safe defaults and expose both metrics and outputs", () => {
  expect(schema.version).toBe(SETTINGS_VERSION);
  const fields = schema.fields.alerts.fields;
  expect(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default])))
    .toEqual(normalizeSettings().alerts);
  expect(fields.metric.options.map(({ value }) => value)).toEqual(["cpu", "mem.pressure.level"]);
  expect(fields.output.options.map(({ value }) => value)).toEqual(["led", "chime"]);
  expect(fields.threshold).toMatchObject({ type: "integer", min: 1, max: 99 });
  expect(fields.sustain).toMatchObject({ type: "integer", min: 1, max: 600 });
  expect(fields.cooldown).toMatchObject({ type: "integer", min: 1, max: 600 });
  expect(schema.fields.alerts.description).toContain("Restart BusyMon");
});

function alertApp(initial: Partial<typeof alert> = {}, layout: "full" | "split" | "three" = "full") {
  const firmware = globalThis as typeof globalThis & {
    __BUSY_ADDR__?: string;
    listen: typeof listen;
  };
  const original = {
    addr: firmware.__BUSY_ADDR__, listen: firmware.listen, interval: globalThis.setInterval,
    now: Date.now, error: console.error, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  };
  const unbound = Promise.withResolvers<void>();
  const display = new Map<string, XpmBitmapElement>();
  const displayFrames: { at: number; size: number; tile?: XpmBitmapElement }[] = [];
  const recordFrame = () => displayFrames.push({ at: performance.now(), size: display.size, tile: display.get(TILE_IDS[0]) });
  const pulses: XpmBitmapElement[] = [];
  const projections: URL[] = [];
  const errors: string[] = [];
  const outputs: string[] = [];
  const audio: unknown[] = [];
  let now = 0;
  let epoch = 1;
  let last = 1;
  let cpu = 0.8;
  let gpu = 0.1;
  let pressure: number | null = 1;
  let age: number | null = 0;
  let nextSample: Promise<void | Response> | undefined;
  let nextDraw: Promise<void | Response> | undefined;
  let nextDrawAck: Promise<void> | "timeout" | undefined;
  let firmwareExpiry: ReturnType<typeof setTimeout> | undefined;
  let nextPlay: Promise<void | Response> | undefined;
  let nextClear: Response | undefined;
  let poll = () => {};
  let close = () => {};
  let options = { ...alert, ...initial };

  firmware.__BUSY_ADDR__ = "localhost";
  firmware.listen = (_, handler) => {
    close = () => handler({ key: "back", action: "short" });
    return () => unbound.resolve();
  };
  globalThis.localStorage = stubStorage({ rotate: "off" });
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void, delay: number) => {
    if (delay === POLL_MS) {
      poll = callback;
      return;
    }
    return original.interval(callback, delay);
  }) as typeof setInterval;
  console.error = (message) => { errors.push(String(message)); };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/v2/metrics") return Response.json(catalogue(epoch, cols));
    if (url.pathname === "/v2/samples") {
      projections.push(url);
      const body = project(snapshot(epoch, last, cols, [cpu, gpu, pressure], [], age), url);
      const gate = nextSample;
      nextSample = undefined;
      return (await gate) ?? Response.json(body);
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: {
      gpu: { visibility: layout === "three" ? "balanced" : "always" },
      page_1: layout === "three" ? { layout, slot_1: "cpu", slot_2: "gpu", slot_3: "ram" }
        : { layout, slot_1: "gpu", slot_2: layout === "split" ? "ram" : "none" }, page_2: empty, page_3: empty,
      page_4: empty, page_5: empty, ...EMPTY_ADDED_PAGES, alerts: options,
    } });
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { elements } = await request.clone().json() as { elements: XpmBitmapElement[] };
      const gate = nextDraw;
      nextDraw = undefined;
      const ack = nextDrawAck;
      nextDrawAck = undefined;
      const rejected = await gate;
      if (rejected) return rejected;
      for (const element of elements) {
        display.set(element.id, element);
        if (element.timeout) {
          pulses.push(element);
          outputs.push("pulse");
          if (ack) {
            firmwareExpiry = setTimeout(() => {
              if (display.get(element.id) !== element) return;
              display.delete(element.id);
              recordFrame();
            }, element.timeout * 1_000);
          }
        }
      }
      recordFrame();
      if (ack === "timeout") {
        await new Promise<never>((_, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
        });
      }
      await ack;
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") {
      const { application_name, element_ids } = await request.json() as { application_name: string; element_ids?: string[] };
      if (application_name !== chimeRequest.application_name) throw new Error("Display clear must be scoped to BusyMon");
      if (nextClear) {
        const rejected = nextClear;
        nextClear = undefined;
        return rejected;
      }
      if (element_ids) {
        if ([...display.values()].some(({ timeout }) => timeout) && element_ids.some((id) => !display.has(id))) {
          throw new Error("Alert cleanup named absent elements");
        }
        for (const id of element_ids) display.delete(id);
      } else {
        if (!display.size) {
          return Response.json({ error: "this application_name is currently not displaying anything" }, { status: 400 });
        }
        display.clear();
      }
      outputs.push("clear");
      recordFrame();
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/audio/play" && request.method === "POST") {
      audio.push(await request.clone().json());
      outputs.push("play");
      const gate = nextPlay;
      nextPlay = undefined;
      return (await gate) ?? Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/audio/play" && request.method === "DELETE") {
      outputs.push("stop");
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });

  return {
    display, displayFrames, pulses, projections, errors, audio, outputs, closed: unbound.promise,
    back: () => close(),
    holdSample: (gate: Promise<void | Response>) => { nextSample = gate; },
    holdDraw: (gate: Promise<void | Response>) => { nextDraw = gate; },
    holdDrawAck: (gate: Promise<void> | "timeout") => { nextDrawAck = gate; },
    holdPlay: (gate: Promise<void | Response>) => { nextPlay = gate; },
    rejectClear: (result: Response) => { nextClear = result; },
    setEpoch: (value: number) => { epoch = value; },
    setAge: (value: number) => { age = value; },
    setOptions: (values: Partial<typeof alert>) => { options = { ...options, ...values }; },
    advance: async (at: number, cursor: number, value: number, pressureLevel: number | null = 1) => {
      now = at;
      last = cursor;
      cpu = value;
      gpu = (cursor % 11) / 10;
      pressure = pressureLevel;
      poll();
      await Bun.sleep(0);
    },
    dispose: async () => {
      close();
      await Promise.race([unbound.promise, Bun.sleep(50)]);
      if (firmwareExpiry !== undefined) clearTimeout(firmwareExpiry);
      firmware.__BUSY_ADDR__ = original.addr;
      firmware.listen = original.listen;
      globalThis.setInterval = original.interval;
      Date.now = original.now;
      console.error = original.error;
      if (original.storage) Object.defineProperty(globalThis, "localStorage", original.storage);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
      restoreFetch();
    },
  };
}

test("off-page CPU produces one two-second cue even when the confirming reply exceeds the widget timeout", async () => {
  const app = alertApp();
  const delayed = Promise.withResolvers<void>();
  try {
    await import("../src/main?cpu-cue-expiry");
    await Bun.sleep(0);
    expect(app.projections.at(-1)?.searchParams.get("m")).toBe("cpu,gpu");
    expect(app.projections.at(-1)?.searchParams.get("step")).toBe("1");

    await app.advance(1_000, 2, 0.95);
    const widget = app.display.get(TILE_IDS[0]);
    expect(widget).toBeDefined();
    expect(app.pulses).toEqual([]);

    app.holdSample(delayed.promise);
    await app.advance(2_000, 3, 0.95);
    await app.advance(3_600, 3, 0.95);
    delayed.resolve();
    await Bun.sleep(0);
    expect(app.pulses).toEqual([expectedPulse]);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Companion request timed out"]);

    await Bun.sleep(2_050);
    expect(app.display.get(TILE_IDS[0])).toEqual(widget);
    expect(app.pulses).toHaveLength(1);
    await app.advance(4_000, 4, 0.95);
    expect(app.projections.at(-1)?.searchParams.get("after")).toBe("2");
    expect(app.pulses).toHaveLength(1);
    expect(app.audio).toEqual([]);
  } finally {
    delayed.resolve();
    await app.dispose();
  }
});

test("a late epoch change refreshes the catalogue and restores live alerts without updating widgets", async () => {
  const app = alertApp({ output: "chime" });
  const delayed = async (at: number, cursor: number, cpu: number) => {
    const gate = Promise.withResolvers<void>();
    app.holdSample(gate.promise);
    await app.advance(at, cursor, cpu);
    await app.advance(at + 1_600, cursor, cpu);
    gate.resolve();
    await Bun.sleep(0);
  };
  try {
    await import("../src/main?late-epoch-change");
    await Bun.sleep(0);
    const widget = app.display.get(TILE_IDS[0]);
    expect(widget).toBeDefined();
    app.setEpoch(2);
    app.setAge(2_500);
    await delayed(1_000, 1, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(widget);

    await delayed(3_000, 2, 0.8);
    await delayed(5_000, 3, 0.95);
    expect(app.outputs).toEqual([]);
    await delayed(7_000, 4, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);
    expect(app.projections.map((url) => url.searchParams.get("after"))).toEqual([null, "1", null, null, null]);
  } finally {
    await app.dispose();
  }
});

test("an output edit cancels the LED cue and a later rule disable removes the reserved input", async () => {
  const app = alertApp();
  try {
    await import("../src/main?cpu-cue-output-change");
    await Bun.sleep(0);
    await app.advance(8_000, 2, 0.95);
    await app.advance(9_000, 3, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);

    app.setOptions({ output: "chime" });
    await app.advance(10_000, 4, 0.95);
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.display.get(TILE_IDS[0])).toBeDefined();
    await app.advance(11_000, 5, 0.95);
    expect(app.projections.at(-1)?.searchParams.get("m")).toBe("cpu,gpu");
    expect(app.audio).toEqual([]);
    expect(app.outputs).not.toContain("stop");

    app.setOptions({ enabled: false });
    await app.advance(20_000, 6, 0.95);
    await app.advance(21_000, 7, 0.95);
    expect(app.projections.at(-1)?.searchParams.get("m")).toBe("gpu");
    expect(app.pulses).toHaveLength(1);
  } finally {
    await app.dispose();
  }
});

test("a failed draw recovers without clearing guessed tile IDs or missing the next chime", async () => {
  const app = alertApp({ output: "chime" });
  try {
    await import("../src/main?cue-after-failed-draw");
    await Bun.sleep(0);
    expect([...app.display.keys()]).toEqual([TILE_IDS[0]]);

    app.holdDraw(Promise.resolve(Response.json({ error: "Draw conflict" }, { status: 409 })));
    await app.advance(1_000, 2, 0.95);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Draw conflict"]);
    await app.advance(2_000, 3, 0.95);

    expect(app.outputs).toEqual(["clear", "pulse", "play"]);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    expect(app.audio).toEqual([chimeRequest]);
    expect(app.errors).toHaveLength(1);
  } finally {
    await app.dispose();
  }
});

test("a failed cue draw leaves the event available for the next successful display", async () => {
  const app = alertApp({ output: "chime" });
  try {
    await import("../src/main?retry-alert-draw");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDraw(Promise.resolve(Response.json({ error: "Draw conflict" }, { status: 409 })));
    await app.advance(2_000, 3, 0.95);
    expect(app.pulses).toEqual([]);
    expect(app.audio).toEqual([]);

    await app.advance(3_000, 4, 0.95);
    expect(app.pulses).toEqual([expectedPulse]);
    expect(app.audio).toEqual([chimeRequest]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Draw conflict"]);
  } finally {
    await app.dispose();
  }
});

test("repeated alert draw rejections keep the widget visible until the cue expires", async () => {
  const app = alertApp({ output: "chime" });
  try {
    await import("../src/main?repeated-alert-rejections");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    const widget = app.display.get(TILE_IDS[0]);
    expect(widget).toBeDefined();
    const first = app.displayFrames.length;

    app.holdDraw(Promise.resolve(Response.json({ error: "Draw conflict" }, { status: 409 })));
    await app.advance(2_000, 3, 0.95);
    const firstRejectionAt = performance.now();
    await Bun.sleep(1_000);
    app.holdDraw(Promise.resolve(Response.json({ error: "Draw rejected" }, { status: 405 })));
    await app.advance(3_000, 4, 0.95);
    expect(app.errors).toEqual([
      "io.github.jsonmartin.busymon: Draw conflict", "io.github.jsonmartin.busymon: Draw rejected",
    ]);
    expect(app.displayFrames.slice(first)).toEqual([]);
    expect(app.display.get(TILE_IDS[0])).toEqual(widget);

    await Bun.sleep(Math.max(0, firstRejectionAt + 3_050 - performance.now()));
    await app.advance(6_100, 5, 0.95);
    const updated = app.display.get(TILE_IDS[0]);
    expect(updated).toBeDefined();
    expect(updated?.data).not.toEqual(widget?.data);
    expect(app.displayFrames.slice(first).map(({ size }) => size)).toEqual([1]);
    expect(app.outputs).toEqual([]);
    expect(app.audio).toEqual([]);
  } finally {
    await app.dispose();
  }
});

test("a rejected alert draw cannot retry after the reading clears", async () => {
  const app = alertApp({ output: "chime" });
  const rejected = Promise.withResolvers<Response>();
  try {
    await import("../src/main?recovered-draw-405");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDraw(rejected.promise);
    await app.advance(2_000, 3, 0.95);
    await app.advance(3_000, 4, 0.8);
    rejected.resolve(Response.json({ error: "Rejected" }, { status: 405 }));
    await Bun.sleep(0);
    expect(app.pulses).toEqual([]);
    expect(app.audio).toEqual([]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Rejected"]);
  } finally {
    rejected.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test.each([false, true])("a late draw rejection preserves the next first high (restart %j)", async (restart) => {
  const app = alertApp({ output: "chime", cooldown: 6 });
  const draw = Promise.withResolvers<Response>();
  try {
    await import(`../src/main?rejected-after-high-${restart}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDraw(draw.promise);
    await app.advance(2_000, 3, 0.95);
    if (restart) app.setEpoch(2);
    const clear = restart ? 1 : 4;
    await app.advance(3_000, clear, 0.8);
    await app.advance(4_000, clear + 1, 0.95);
    draw.resolve(Response.json({ error: "Draw conflict" }, { status: 409 }));
    await Bun.sleep(0);
    expect(app.outputs).toEqual([]);
    await app.advance(5_000, clear + 2, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Draw conflict"]);
  } finally {
    draw.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test("a lost display reply still suppresses a crossing that started during cooldown", async () => {
  const app = alertApp({ output: "chime", cooldown: 6 });
  const ack = Promise.withResolvers<void>();
  try {
    await import("../src/main?lost-reply-during-crossing");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    await app.advance(3_000, 4, 0.8);
    await app.advance(4_000, 5, 0.95);
    ack.reject(new Error("Connection lost"));
    await Bun.sleep(0);
    await app.advance(5_000, 6, 0.95);
    expect(app.outputs).toEqual(["pulse", "clear"]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Connection lost"]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("an already-empty display lets a failed draw recover and short Back finish", async () => {
  const app = alertApp();
  try {
    await import("../src/main?clear-expired-element");
    await Bun.sleep(0);
    app.display.clear();
    app.holdDraw(Promise.resolve(Response.json({ error: "Draw conflict" }, { status: 409 })));
    await app.advance(1_000, 2, 0.8);
    expect(app.display.size).toBe(0);

    await app.advance(2_000, 3, 0.8);
    expect([...app.display.keys()]).toEqual([TILE_IDS[0]]);
    app.display.clear();
    app.back();
    await app.closed;
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Draw conflict"]);
  } finally {
    await app.dispose();
  }
});

test("short Back reports other display-clear errors", async () => {
  const app = alertApp();
  try {
    await import("../src/main?clear-other-error");
    await Bun.sleep(0);
    app.rejectClear(Response.json({ error: "Invalid clear" }, { status: 400 }));
    app.back();
    await app.closed;
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Invalid clear"]);
  } finally {
    await app.dispose();
  }
});

test("a cue plays its chime even when clearing the previous layout fails", async () => {
  const app = alertApp({ output: "chime" }, "split");
  try {
    await import("../src/main?cue-clear-conflict");
    await Bun.sleep(0);
    expect(app.display.size).toBe(2);
    await app.advance(1_000, 2, 0.95);
    app.rejectClear(Response.json({ error: "Clear conflict" }, { status: 409 }));
    await app.advance(2_000, 3, 0.95);
    expect(app.pulses).toEqual([expectedPulse]);
    expect(app.audio).toEqual([chimeRequest]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Clear conflict"]);
  } finally {
    await app.dispose();
  }
});

test("DEMO needs a timely sample under 1,500 ms, while live alerts accept ages under 3,000 ms", async () => {
  const app = alertApp();
  const demo = () => app.display.has("demo");
  try {
    app.setAge(3_000);
    await import("../src/main?cue-demo-freshness");
    await Bun.sleep(0);
    await app.advance(3_100, 2, 0.8);
    expect(demo()).toBe(true);

    app.setAge(2_999);
    for (const [time, cursor, value] of [[4_000, 3, 0.8], [6_000, 4, 0.95], [8_000, 5, 0.95]]) {
      const delayed = Promise.withResolvers<void>();
      app.holdSample(delayed.promise);
      await app.advance(time, cursor, value);
      await app.advance(time + 1_600, cursor, value);
      delayed.resolve();
      await Bun.sleep(0);
      expect(demo()).toBe(true);
      expect(app.pulses).toEqual([]);
    }

    await app.advance(10_000, 6, 0.8);
    await app.advance(11_000, 7, 0.95);
    app.setAge(1_500);
    await app.advance(12_000, 8, 0.95);
    expect(demo()).toBe(true);
    expect(app.pulses).toEqual([]);
    app.setAge(1_499);
    await app.advance(13_000, 9, 0.8);
    expect(demo()).toBe(false);
    app.setAge(2_999);
    await app.advance(14_000, 10, 0.95);
    await app.advance(15_000, 11, 0.95);
    expect(app.pulses).toEqual([expectedPulse]);
  } finally {
    await app.dispose();
  }
});

test.each([
  ["a fast draw", 0, false, undefined],
  ["a 1,200 ms acknowledgement", 1_200, false, undefined],
  ["a 2,500 ms acknowledgement", 2_500, false, undefined],
  ["pixels and acknowledgement delayed by 2,500 ms", 2_500, true, undefined],
  ["an epoch change during a draw delayed by 2,500 ms", 2_500, true, "epoch"],
  ["a failed poll during a draw delayed by 2,500 ms", 2_500, true, "poll"],
] as const)("a single widget shows a readable cue with %s", async (_case, delay, holdPixels, interruption) => {
  const app = alertApp({ output: "chime" });
  const ack = Promise.withResolvers<void>();
  try {
    await import(`../src/main?cue-ack-${delay}-${holdPixels}-${interruption}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    expect([...app.display.keys()]).toEqual([TILE_IDS[0]]);
    const widget = app.display.get(TILE_IDS[0]);
    const first = app.displayFrames.length;
    const requestedAt = performance.now();
    if (holdPixels) app.holdDraw(ack.promise);
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    if (interruption === "epoch") {
      app.setEpoch(2);
      await app.advance(3_000, 1, 0.95);
      expect(app.projections.slice(-2).map((url) => url.searchParams.get("after"))).toEqual(["3", null]);
    } else if (interruption === "poll") {
      app.holdSample(Promise.resolve(Response.json({ v: 0 })));
      await app.advance(3_000, 4, 0.95);
      expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Unsupported sample version or step"]);
    }
    await Bun.sleep(delay);
    expect(app.display.get(TILE_IDS[0])).toEqual(holdPixels ? widget : expectedPulse);
    expect(app.displayFrames).toHaveLength(first + (holdPixels ? 0 : 1));
    expect(app.outputs).toEqual(holdPixels ? [] : ["pulse"]);

    const acknowledgedAt = performance.now();
    ack.resolve();
    while (app.displayFrames.length < first + 2 && performance.now() < requestedAt + 5_000) {
      await Bun.sleep(10);
    }
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    const frames = app.displayFrames.slice(first);
    expect(frames.map(({ size }) => size)).toEqual([1, 1]);
    expect(frames[1].at - frames[0].at).toBeGreaterThanOrEqual(2_000);
    expect(frames[1].at - acknowledgedAt).toBeGreaterThanOrEqual(2_000);
    expect(frames[1].at - requestedAt).toBeLessThan(5_000);
    if (interruption) {
      const last = interruption === "epoch" ? 1 : 4;
      await app.advance(5_000, last + 1, 0.95);
      await app.advance(6_000, last + 2, 0.95);
      expect(app.pulses).toEqual([expectedPulse]);
    }
    expect(app.outputs).toEqual(["pulse", "play"]);
    expect(app.audio).toEqual([chimeRequest]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("a single widget returns before cue expiry while audio play is still pending", async () => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<void>();
  try {
    await import("../src/main?pending-audio-redraw");
    await Bun.sleep(0);
    expect([...app.display.keys()]).toEqual([TILE_IDS[0]]);
    await app.advance(1_000, 2, 0.95);
    app.holdPlay(playing.promise);
    const cueAt = performance.now();
    await app.advance(2_000, 3, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    expect(app.outputs).toEqual(["pulse", "play"]);

    await Bun.sleep(2_150);
    const restored = app.display.get(TILE_IDS[0]);
    expect(restored).toBeDefined();
    expect(restored?.timeout).toBeUndefined();
    expect(performance.now() - cueAt).toBeLessThan(3_000);
    await app.advance(4_500, 4, 0.8);
    expect(app.display.get(TILE_IDS[0])?.data).not.toEqual(restored?.data);
    expect(app.errors).toEqual([]);
  } finally {
    playing.resolve();
    await app.dispose();
  }
});

test("a single widget returns before cue expiry when the redraw timeout never fires", async () => {
  const app = alertApp();
  const timeout = globalThis.setTimeout;
  let dropped = 0;
  globalThis.setTimeout = ((callback: () => void, delay: number, ...args: unknown[]) => {
    if (delay === 2_000) {
      dropped++;
      return timeout(() => {}, delay);
    }
    return timeout(callback, delay, ...args);
  }) as typeof setTimeout;
  try {
    await import("../src/main?missing-cue-timeout");
    await Bun.sleep(0);
    expect([...app.display.keys()]).toEqual([TILE_IDS[0]]);
    await app.advance(1_000, 2, 0.95);
    const cueAt = performance.now();
    await app.advance(2_000, 3, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    expect(dropped).toBe(1);

    await Bun.sleep(2_400);
    const restored = app.display.get(TILE_IDS[0]);
    expect(restored).toBeDefined();
    expect(restored?.timeout).toBeUndefined();
    expect(performance.now() - cueAt).toBeLessThan(3_000);
    await app.advance(4_600, 4, 0.8);
    expect(app.display.get(TILE_IDS[0])?.data).not.toEqual(restored?.data);
    expect(app.errors).toEqual([]);
  } finally {
    globalThis.setTimeout = timeout;
    await app.dispose();
  }
});

test("short Back drops a pulse queued behind another draw before clearing the display", async () => {
  const app = alertApp({ output: "chime" });
  const drawing = Promise.withResolvers<void>();
  try {
    await import("../src/main?cpu-cue-back");
    await Bun.sleep(0);
    app.holdDraw(drawing.promise);
    await app.advance(1_000, 2, 0.95);
    await app.advance(2_000, 3, 0.95);
    expect(app.pulses).toEqual([]);

    app.back();
    drawing.resolve();
    await app.closed;
    expect(app.display.size).toBe(0);
    expect(app.pulses).toEqual([]);
    expect(app.outputs).toEqual(["clear"]);
  } finally {
    drawing.resolve();
    await app.dispose();
  }
});

test.each(["clear", "unavailable", "expired", "late acknowledgement"])("%s prevents delayed alert output", async (cause) => {
  const app = alertApp({ output: "chime" });
  const draw = Promise.withResolvers<void>();
  try {
    await import(`../src/main?delayed-output-${cause}`);
    await Bun.sleep(0);
    if (cause !== "late acknowledgement") app.holdDraw(draw.promise);
    await app.advance(1_000, 2, 0.95);
    if (cause === "late acknowledgement") app.holdDrawAck(draw.promise);
    await app.advance(2_000, 3, 0.95);
    const expected = cause === "late acknowledgement" ? ["pulse"] : [];
    expect(app.outputs).toEqual(expected);
    if (cause === "clear") {
      await app.advance(3_000, 4, 0.8);
    } else if (cause === "unavailable") {
      app.holdSample(Promise.resolve(Response.json({}, { status: 503 })));
      await app.advance(3_000, 4, 0.95);
    } else {
      // The emulated wall clock stays frozen while the output deadline passes.
      await Bun.sleep(3_050);
    }
    draw.resolve();
    await Bun.sleep(0);
    expect(app.outputs).toEqual(expected);
    expect(app.audio).toEqual([]);
    if (cause === "unavailable") expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Companion HTTP 503"]);
  } finally {
    draw.resolve();
    await app.dispose();
  }
});

test.each(["503", "disconnect"])("one missed poll (%s) still accepts a verified high history row", async (failure) => {
  const app = alertApp({ output: "chime", sustain: 2 });
  try {
    await import(`../src/main?missed-poll-${failure}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdSample(failure === "503" ? Promise.resolve(Response.json({}, { status: 503 }))
      : Promise.reject(new Error("Disconnected")));
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual([]);
    app.holdSample(Promise.resolve(Response.json(snapshot(1, 4, ["cpu", "gpu"], [0.95, 0.1], [[3, 0.95, 0.1]]))));
    await app.advance(3_000, 4, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);
  } finally {
    await app.dispose();
  }
});

test("a visible blink keeps cooldown if its display request times out", async () => {
  const app = alertApp({ output: "chime", cooldown: 60 });
  try {
    await import("../src/main?timeout-after-pixels");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDrawAck("timeout");
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse"]);
    await Bun.sleep(3_050);
    expect(app.errors).toHaveLength(1);
    await app.advance(5_100, 4, 0.8);
    await app.advance(6_100, 5, 0.95);
    await app.advance(7_100, 6, 0.95);
    expect(app.pulses).toHaveLength(1);
    expect(app.audio).toEqual([]);
  } finally {
    await app.dispose();
  }
});

test("a cue request still times out when the firmware's AbortController cannot abort", async () => {
  const app = alertApp({ output: "chime", cooldown: 60 });
  const ack = Promise.withResolvers<void>();
  const original = globalThis.AbortController;
  // Firmware 1.5.1 defines AbortController with neither signal nor abort().
  globalThis.AbortController = class {} as typeof AbortController;
  try {
    await import("../src/main?stub-abort-controller");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse"]);
    await Bun.sleep(3_050);
    expect(app.errors).toHaveLength(1);
    await app.advance(5_100, 4, 0.8);
    await app.advance(6_100, 5, 0.95);
    await app.advance(7_100, 6, 0.95);
    expect(app.pulses).toHaveLength(1);
    expect(app.audio).toEqual([]);
  } finally {
    globalThis.AbortController = original;
    ack.resolve();
    await app.dispose();
  }
});

test("an ordinary widget draw times out without the SDK calling abort on firmware", async () => {
  const app = alertApp();
  const ack = Promise.withResolvers<void>();
  const original = globalThis.AbortController;
  globalThis.AbortController = class {} as typeof AbortController;
  try {
    app.holdDrawAck(ack.promise);
    await import("../src/main?widget-draw-timeout");
    await Bun.sleep(3_100);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: POST display/draw timed out"]);
    ack.reject(new Error("Late widget failure"));
    await app.advance(4_000, 2, 0.8);
    expect(app.outputs).toContain("clear");
    expect(app.errors).toHaveLength(1);
  } finally {
    globalThis.AbortController = original;
    ack.resolve();
    await app.dispose();
  }
});

test("a fresh clear silences a pending memory chime and lets the visible blink finish", async () => {
  const app = alertApp({ metric: "mem.pressure.level", output: "chime" });
  const ack = Promise.withResolvers<void>();
  try {
    await import("../src/main?pressure-clear-before-chime");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.8, 4);
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.8, 4);
    expect(app.display.get(TILE_IDS[0])).toEqual(memoryPulse);
    await app.advance(3_000, 4, 0.8, 2);
    ack.resolve();
    await Bun.sleep(0);
    expect(app.outputs).toEqual(["pulse"]);
    expect(app.display.get(TILE_IDS[0])).toEqual(memoryPulse);
    await Bun.sleep(2_100);
    expect(app.display.get(TILE_IDS[0])).toBeDefined();
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.outputs).toEqual(["pulse"]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("off-page critical pressure draws the labeled pulse and plays one chime at existing volume", async () => {
  const app = alertApp({ metric: "mem.pressure.level", output: "chime" });
  try {
    await import("../src/main?memory-cue");
    await Bun.sleep(0);
    expect(app.projections.at(-1)?.searchParams.get("m")).toBe("mem.pressure.level,gpu");
    expect(app.projections.at(-1)?.searchParams.get("step")).toBe("1");
    await app.advance(1_000, 2, 0.8, 4);
    await app.advance(2_000, 3, 0.8, 3);
    await app.advance(3_000, 4, 0.8, 4);
    expect(app.pulses).toEqual([]);
    await app.advance(4_000, 5, 0.8, 2);
    await app.advance(5_000, 6, 0.8, 4);
    await app.advance(6_000, 7, 0.8, 4);
    await app.advance(7_000, 8, 0.8, 4);
    await app.advance(8_000, 9, 0.8, 1);
    expect(app.pulses).toEqual([memoryPulse]);
    expect(app.audio).toEqual([chimeRequest]);
    expect(app.errors).toEqual([]);
    expect(app.outputs).toEqual(["pulse", "play"]);

    await Bun.sleep(550);
    app.back();
    await app.closed;
    expect(app.outputs).toEqual(["pulse", "play", "clear"]);
  } finally {
    await app.dispose();
  }
});

test("a restarted alert session waits for a fresh clear while the selected metric stays high", async () => {
  const app = alertApp({ output: "chime" });
  try {
    await app.advance(0, 1, 0.95);
    await import("../src/main?alert-session-high");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual([]);

    await app.advance(3_000, 4, 0.9);
    await app.advance(4_000, 5, 0.95);
    expect(app.outputs).toEqual([]);
    await app.advance(5_000, 6, 0.95);
    expect(app.pulses).toEqual([expectedPulse]);
    expect(app.audio).toEqual([chimeRequest]);
  } finally {
    await app.dispose();
  }
});

test("an output edit while the matrix draw is in flight prevents chime playback", async () => {
  const app = alertApp({ output: "chime" });
  const drawing = Promise.withResolvers<void>();
  try {
    await import("../src/main?audio-cancel-before-play");
    await Bun.sleep(0);
    await app.advance(8_000, 2, 0.95);
    app.holdDraw(drawing.promise);
    await app.advance(9_000, 3, 0.95);
    app.setOptions({ output: "led" });
    await app.advance(10_000, 4, 0.95);
    drawing.resolve();
    await Bun.sleep(0);
    expect(app.outputs).toEqual(["pulse"]);
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.errors).toEqual([]);
  } finally {
    drawing.resolve();
    await app.dispose();
  }
});

test.each(["settings", "short Back"])("%s stops a chime without waiting for its acknowledgement", async (cancel) => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<void>();
  try {
    await import(`../src/main?audio-stop-${cancel}`);
    await Bun.sleep(0);
    await app.advance(8_000, 2, 0.95);
    app.holdPlay(playing.promise);
    await app.advance(9_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);
    if (cancel === "settings") {
      app.setOptions({ output: "led" });
      await app.advance(10_000, 4, 0.95);
      expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
      expect(app.outputs).toEqual(["pulse", "play", "stop"]);
    } else {
      app.back();
      const closed = await Promise.race([app.closed.then(() => true), Bun.sleep(150).then(() => false)]);
      expect(closed).toBe(true);
      expect(app.display.size).toBe(0);
      expect(app.outputs.slice(2).sort()).toEqual(["clear", "stop"]);
    }
    expect(app.errors).toEqual([]);
  } finally {
    playing.resolve();
    await app.dispose();
  }
});

test.each([
  ["led", false, 0], ["chime", false, 0], ["led", true, 0], ["chime", true, 0],
  ["led", true, 1_000], ["chime", true, 1_000],
] as const)("two distinct %s cues, after restoration %j, clock step %i ms", async (output, afterRestore, step) => {
  const app = alertApp({ output });
  const ack = Promise.withResolvers<void>();
  try {
    await import(`../src/main?slow-cue-crossing-${output}-${afterRestore}-${step}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    const first = app.displayFrames.length;
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    if (afterRestore) {
      await app.advance(2_980, 3, 0.95);
      ack.resolve();
      await Bun.sleep(0);
    }
    await app.advance(3_000, 4, 0.8);
    await app.advance(4_000, 5, 0.95);
    if (afterRestore) {
      await app.advance(4_980, 5, 0.95);
      const restoreDeadline = performance.now() + 3_000;
      while (app.displayFrames.length < first + 2 && performance.now() < restoreDeadline) await Bun.sleep(10);
      expect(app.displayFrames.length).toBe(first + 2);
    } else {
      await app.advance(4_500, 5, 0.95);
      ack.resolve();
      await Bun.sleep(0);
    }
    await app.advance(5_000 + step, 6, 0.95);
    const cue = output === "led" ? ["pulse"] : ["pulse", "play"];
    // Only the early acknowledgement precedes the clear at cursor 4.
    const firstCue = afterRestore ? cue : ["pulse"];
    expect(app.outputs).toEqual(firstCue);
    const deadline = performance.now() + 3_000;
    while (app.pulses.length < 2 && performance.now() < deadline) await Bun.sleep(10);
    const frames = app.displayFrames.slice(first);
    expect(frames.map(({ tile }) => tile?.timeout)).toEqual([5, undefined, 5]);
    expect(frames[1].tile).toBeDefined();
    expect(frames[2].at - frames[1].at).toBeGreaterThanOrEqual(200);
    expect(app.outputs).toEqual([...firstCue, ...cue]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("a later alert plays its chime while the previous play promise is still pending", async () => {
  const app = alertApp({ output: "chime" });
  const first = Promise.withResolvers<Response>();
  try {
    await import("../src/main?second-chime");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdPlay(first.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.audio).toEqual([chimeRequest]);
    await Bun.sleep(2_050);

    await app.advance(4_200, 4, 0.8);
    await app.advance(5_200, 5, 0.95);
    await app.advance(6_200, 6, 0.95);
    expect(app.audio).toEqual([chimeRequest, chimeRequest]);

    first.resolve(Response.json({ error: "Late play rejection" }, { status: 404 }));
    await Bun.sleep(0);
    app.back();
    await app.closed;
    expect(app.outputs.filter((output) => output === "stop")).toHaveLength(1);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Late play rejection"]);
  } finally {
    first.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test("a late audio rejection never reaches the error handler after the request times out", async () => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<Response>();
  try {
    await import("../src/main?late-audio-rejection");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdPlay(playing.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);
    await Bun.sleep(3_050);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: POST audio/play timed out"]);
    const late = Response.json({ error: "Missing chime" }, { status: 404 });
    playing.resolve(late);
    await Bun.sleep(0);
    expect(late.bodyUsed).toBe(false);
  } finally {
    playing.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test.each([false, true])("a cue acknowledged after its deadline replays neither the cue nor a chime (cancelled %p)", async (cancelled) => {
  const app = alertApp({ output: "chime", cooldown: 60 });
  const ack = Promise.withResolvers<void>();
  try {
    await import(`../src/main?late-cue-ack-${cancelled}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse"]);
    await Bun.sleep(3_050);
    if (cancelled) {
      // A settings read after the deadline changes the rule, which cancels the cue.
      app.setOptions({ threshold: 85 });
      await app.advance(10_000, 4, 0.95);
      await Bun.sleep(10);
    }
    ack.resolve();
    await Bun.sleep(10);
    await app.advance(11_000, 5, 0.95);
    await Bun.sleep(10);
    // The page returns on the next poll instead of a second cue hold, and the chime window stays closed.
    expect(app.display.has(TILE_IDS[0])).toBe(true);
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.pulses).toHaveLength(1);
    expect(app.outputs).not.toContain("play");
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: POST display/draw timed out"]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("a chime already rejected before short Back leaves other audio alone", async () => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<Response>();
  try {
    await import("../src/main?audio-rejected");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdPlay(playing.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);

    playing.resolve(Response.json({ error: "Missing chime" }, { status: 404 }));
    await Bun.sleep(0);
    app.back();
    await app.closed;
    expect(app.outputs).toEqual(["pulse", "play", "clear"]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Missing chime"]);
  } finally {
    playing.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test.each(["lost reply", "timeout"])("a blink with a %s still needs a page before the next blink", async (failure) => {
  const app = alertApp({ output: "chime" });
  const ack = Promise.withResolvers<void>();
  try {
    await import(`../src/main?uncertain-pulse-${failure}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    const first = app.displayFrames.length;
    app.holdDrawAck(failure === "timeout" ? "timeout" : ack.promise);
    await app.advance(2_000, 3, 0.95);
    await app.advance(3_000, 4, 0.8);
    await app.advance(4_000, 5, 0.95);
    // The request timeout and the second crossing's output deadline use real timers.
    if (failure === "timeout") await Bun.sleep(2_000);
    await app.advance(5_000, 6, 0.95);
    if (failure === "lost reply") ack.reject(new Error("Connection lost"));
    const deadline = performance.now() + 2_500;
    while (app.pulses.length < 2 && performance.now() < deadline) await Bun.sleep(10);
    const frames = app.displayFrames.slice(first);
    expect(frames.map(({ size }) => size)).toEqual([1, 0, 1, 1]);
    expect(frames.map(({ tile }) => tile?.timeout)).toEqual([5, undefined, undefined, 5]);
    expect(frames[3].at - frames[2].at).toBeGreaterThanOrEqual(200);
    expect(app.outputs).toEqual(["pulse", "clear", "pulse", "play"]);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("a rejected widget restoration still separates queued pulses", async () => {
  const app = alertApp();
  const ack = Promise.withResolvers<void>();
  try {
    await import("../src/main?restore-conflict");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    const first = app.displayFrames.length;
    app.holdDrawAck(ack.promise);
    await app.advance(2_000, 3, 0.95);
    await app.advance(3_000, 4, 0.8);
    await app.advance(3_500, 4, 0.8);
    ack.resolve();
    await app.advance(4_000, 5, 0.95);
    await app.advance(5_000, 6, 0.95);
    app.holdDraw(Promise.resolve(Response.json({ error: "Restore conflict" }, { status: 409 })));
    const deadline = performance.now() + 3_000;
    while (!app.errors.length && performance.now() < deadline) await Bun.sleep(10);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Restore conflict"]);
    await app.advance(6_000, 7, 0.95);
    while (app.pulses.length < 2 && performance.now() < deadline) await Bun.sleep(10);
    const frames = app.displayFrames.slice(first);
    expect(frames.map(({ size }) => size)).toEqual([1, 0, 1, 1]);
    expect(frames.map(({ tile }) => tile?.timeout)).toEqual([5, undefined, undefined, 5]);
    expect(frames[3].at - frames[2].at).toBeGreaterThanOrEqual(200);
  } finally {
    ack.resolve();
    await app.dispose();
  }
});

test("short Back leaves other audio alone after firmware rejects playback without Response.clone", async () => {
  const app = alertApp({ output: "chime" });
  try {
    await import("../src/main?audio-firmware-404");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    const rejected = Response.json({ error: "Missing chime" }, { status: 404 });
    Object.defineProperty(rejected, "clone", { value: undefined });
    app.holdPlay(Promise.resolve(rejected));
    await app.advance(2_000, 3, 0.95);
    app.back();
    await app.closed;
    expect(app.outputs).toEqual(["pulse", "play", "clear"]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Missing chime"]);
  } finally {
    await app.dispose();
  }
});

test("disabling alerts prevents replay after a delayed 405", async () => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<Response>();
  try {
    await import("../src/main?audio-disabled-405");
    await Bun.sleep(0);
    await app.advance(8_000, 2, 0.95);
    app.holdPlay(playing.promise);
    await app.advance(9_000, 3, 0.95);
    app.setOptions({ enabled: false });
    await app.advance(10_000, 4, 0.8);
    playing.resolve(Response.json({ error: "Rejected" }, { status: 405 }));
    await Bun.sleep(0);
    expect(app.outputs).toEqual(["pulse", "play", "stop"]);
  } finally {
    playing.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});

test("a two-second-old startup sample followed by an outage still starts DEMO with alerts enabled", async () => {
  const app = alertApp();
  try {
    app.setAge(2_000);
    await import("../src/main?startup-age-enabled");
    await Bun.sleep(0);
    app.holdSample(Promise.resolve(new Response(null, { status: 503 })));
    await app.advance(3_100, 2, 0.95);
    expect(app.display.has("demo")).toBe(true);
  } finally {
    await app.dispose();
  }
});

test.each(["old", "late"])("a startup clear that is %s cannot arm alerts before a live reading", async (kind) => {
  const app = alertApp({ output: "chime" });
  const first = Promise.withResolvers<void>();
  try {
    if (kind === "old") app.setAge(1_500);
    else app.holdSample(first.promise);
    await import(`../src/main?startup-clear-${kind}`);
    await Bun.sleep(0);
    if (kind === "late") {
      await app.advance(1_500, 1, 0.8);
      first.resolve();
      await Bun.sleep(0);
    }
    await app.advance(1_700, 2, 0.99);
    await app.advance(2_700, 3, 0.99);
    expect(app.outputs).toEqual([]);
    app.setAge(0);
    await app.advance(3_700, 4, 0.99);
    await app.advance(4_700, 5, 0.99);
    const cleanup = kind === "old" ? ["clear"] : [];
    expect(app.display.has("demo")).toBe(false);
    expect(app.outputs).toEqual(cleanup);
    await app.advance(5_700, 6, 0.8);
    await app.advance(6_700, 7, 0.99);
    await app.advance(7_700, 8, 0.99);
    expect(app.outputs).toEqual([...cleanup, "pulse", "play"]);
  } finally {
    first.resolve();
    await app.dispose();
  }
});

test("Hide when idle restores an expanded page after activity during an alert", async () => {
  const app = alertApp({}, "three");
  try {
    await import("../src/main?idle-gpu-alert");
    await Bun.sleep(0);
    expect(app.display.size).toBe(2);
    await app.advance(1000, 2, 0.95);
    await app.advance(2000, 3, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    await app.advance(3000, 4, 0.95);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    await Bun.sleep(2050);
    expect(app.display.size).toBe(3);
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.pulses).toHaveLength(1);
  } finally {
    await app.dispose();
  }
});
