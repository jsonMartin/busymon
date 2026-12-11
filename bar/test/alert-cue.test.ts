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
const expectedPulse = { ...renderMessage(["CPU HIGH", "LIMIT 90%"]), timeout: 3 };
const memoryPulse = { ...renderMessage(["MEM PRESSURE", "CRITICAL"]), timeout: 3 };
const chimeRequest = { application_name: "io.github.jsonmartin.busymon", path: "sounds/threshold-chime.snd" };

test("firmware settings keep upgrade-safe defaults and expose both metrics and outputs", () => {
  expect(schema.version).toBe(SETTINGS_VERSION);
  const fields = schema.fields.alerts.fields;
  expect(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default])))
    .toEqual(normalizeSettings().alerts);
  expect(fields.metric.options.map(({ value }) => value)).toEqual(["cpu", "mem.pressure.level"]);
  expect(fields.output.options.map(({ value }) => value)).toEqual(["led", "chime"]);
});

function alertApp(initial: Partial<typeof alert> = {}, layout: "full" | "split" = "full") {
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
  const pulses: XpmBitmapElement[] = [];
  const projections: URL[] = [];
  const errors: string[] = [];
  const outputs: string[] = [];
  const audio: unknown[] = [];
  let now = 0;
  let last = 1;
  let cpu = 0.8;
  let gpu = 0.1;
  let pressure: number | null = 1;
  let age: number | null = 0;
  let nextSample: Promise<void> | undefined;
  let nextDraw: Promise<void | Response> | undefined;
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
    if (url.pathname === "/v2/metrics") return Response.json(catalogue(1, cols));
    if (url.pathname === "/v2/samples") {
      projections.push(url);
      const body = project(snapshot(1, last, cols, [cpu, gpu, pressure], [], age), url);
      const gate = nextSample;
      nextSample = undefined;
      await gate;
      return Response.json(body);
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: {
      page_1: { layout, slot_1: "gpu", slot_2: layout === "split" ? "ram" : "none" }, page_2: empty, page_3: empty,
      page_4: empty, page_5: empty, ...EMPTY_ADDED_PAGES, alerts: options,
    } });
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { elements } = await request.json() as { elements: XpmBitmapElement[] };
      const gate = nextDraw;
      nextDraw = undefined;
      const rejected = await gate;
      if (rejected) return rejected;
      for (const element of elements) {
        display.set(element.id, element);
        if (element.timeout) {
          pulses.push(element);
          outputs.push("pulse");
        }
      }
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
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/audio/play" && request.method === "POST") {
      audio.push(await request.json());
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
    display, pulses, projections, errors, audio, outputs, closed: unbound.promise,
    back: () => close(),
    holdSample: (gate: Promise<void>) => { nextSample = gate; },
    holdDraw: (gate: Promise<void | Response>) => { nextDraw = gate; },
    holdPlay: (gate: Promise<void | Response>) => { nextPlay = gate; },
    rejectClear: (result: Response) => { nextClear = result; },
    setAge: (value: number) => { age = value; },
    setOptions: (values: Partial<typeof alert>) => { options = { ...options, ...values }; },
    advance: async (at: number, cursor: number, value: number, pressureLevel: number | null = 1) => {
      now = at;
      last = cursor;
      cpu = value;
      gpu = cursor / 10;
      pressure = pressureLevel;
      poll();
      await Bun.sleep(0);
    },
    dispose: async () => {
      close();
      await Promise.race([unbound.promise, Bun.sleep(50)]);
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

test("live widgets and alerts share the sample age limit, and late replies leave DEMO silent", async () => {
  const app = alertApp();
  const demo = () => app.display.get(TILE_IDS[0])?.data.includes("* c #FFB000");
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
    expect(demo()).toBe(false);
    await app.advance(11_000, 7, 0.95);
    await app.advance(12_000, 8, 0.95);
    expect(app.pulses).toEqual([expectedPulse]);
  } finally {
    await app.dispose();
  }
});

test("a cue whose draw takes longer than two seconds still becomes visible and plays its chime", async () => {
  const app = alertApp({ output: "chime" });
  const drawing = Promise.withResolvers<void>();
  try {
    await import("../src/main?slow-cue-draw");
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdDraw(drawing.promise);
    await app.advance(2_000, 3, 0.95);
    await Bun.sleep(2_050);
    expect(app.outputs).toEqual([]);

    drawing.resolve();
    await Bun.sleep(0);
    expect(app.display.get(TILE_IDS[0])).toEqual(expectedPulse);
    expect(app.outputs).toEqual(["pulse", "play"]);
    expect(app.audio).toEqual([chimeRequest]);
  } finally {
    drawing.resolve();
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

test.each(["settings", "short Back"])("%s stops an in-flight chime after play settles", async (cancel) => {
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
      expect(app.outputs).toEqual(["pulse", "play"]);
    } else {
      app.back();
      await Bun.sleep(0);
      expect(app.display.size).toBe(0);
      expect(app.outputs).toEqual(["pulse", "play", "clear"]);
    }

    playing.resolve();
    if (cancel === "short Back") await app.closed;
    else await Bun.sleep(0);
    expect(app.outputs).toEqual(cancel === "short Back" ? ["pulse", "play", "clear", "stop"] : ["pulse", "play", "stop"]);
    expect(app.display.get(TILE_IDS[0])?.timeout).toBeUndefined();
    expect(app.errors).toEqual([]);
  } finally {
    playing.resolve();
    await app.dispose();
  }
});

test.each(["before", "after"])("a rejected chime does not stop other audio when Back comes %s the response", async (when) => {
  const app = alertApp({ output: "chime" });
  const playing = Promise.withResolvers<Response>();
  try {
    await import(`../src/main?audio-rejected-${when}`);
    await Bun.sleep(0);
    await app.advance(1_000, 2, 0.95);
    app.holdPlay(playing.promise);
    await app.advance(2_000, 3, 0.95);
    expect(app.outputs).toEqual(["pulse", "play"]);

    if (when === "before") app.back();
    playing.resolve(Response.json({ error: "Missing chime" }, { status: 404 }));
    if (when === "after") {
      await Bun.sleep(0);
      app.back();
    }
    await app.closed;
    expect(app.outputs).toEqual(["pulse", "play", "clear"]);
    expect(app.errors).toEqual(["io.github.jsonmartin.busymon: Missing chime"]);
  } finally {
    playing.resolve(Response.json({ result: "OK" }));
    await app.dispose();
  }
});
