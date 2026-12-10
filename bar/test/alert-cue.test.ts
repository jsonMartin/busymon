import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import schema from "../src/appmeta/settings.json";
import { normalizeSettings, SETTINGS_VERSION } from "../src/settings";
import { renderMessage, TILE_IDS } from "../src/tiles";
import { catalogue, project, snapshot } from "./feed";
import { EMPTY_ADDED_PAGES, mockFirmwareFetch, stubStorage } from "./firmware-fetch";

const cols = ["cpu", "gpu"];
const empty = { layout: "full", slot_1: "none" };
const alert = { enabled: true, metric: "cpu", threshold: 90, sustain: 1, cooldown: 1, output: "led" };
const expectedPulse = { ...renderMessage(["CPU HIGH", "LIMIT 90%"]), timeout: 2 };

test("firmware settings use the upgrade-safe version and CPU alert defaults", () => {
  expect(schema.version).toBe(SETTINGS_VERSION);
  const fields = schema.fields.alerts.fields;
  expect(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default])))
    .toEqual(normalizeSettings().alerts);
});

function alertApp() {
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
  let now = 0;
  let last = 1;
  let cpu = 0.8;
  let gpu = 0.1;
  let nextSample: Promise<void> | undefined;
  let nextDraw: Promise<void> | undefined;
  let poll = () => {};
  let close = () => {};
  let options = alert;

  firmware.__BUSY_ADDR__ = "localhost";
  firmware.listen = (_, handler) => {
    close = () => handler({ key: "back", action: "short" });
    return () => unbound.resolve();
  };
  globalThis.localStorage = stubStorage({ rotate: "off" });
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void) => { poll = callback; }) as typeof setInterval;
  console.error = (message) => { errors.push(String(message)); };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/v2/metrics") return Response.json(catalogue(1, cols));
    if (url.pathname === "/v2/samples") {
      projections.push(url);
      const body = project(snapshot(1, last, cols, [cpu, gpu], []), url);
      const gate = nextSample;
      nextSample = undefined;
      await gate;
      return Response.json(body);
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: {
      page_1: { layout: "full", slot_1: "gpu" }, page_2: empty, page_3: empty,
      page_4: empty, page_5: empty, ...EMPTY_ADDED_PAGES, alerts: options,
    } });
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { elements } = await request.json() as { elements: XpmBitmapElement[] };
      const gate = nextDraw;
      nextDraw = undefined;
      await gate;
      for (const element of elements) {
        display.set(element.id, element);
        if (element.timeout) pulses.push(element);
      }
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") {
      const { element_ids } = await request.json() as { element_ids: string[] };
      for (const id of element_ids) display.delete(id);
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });

  return {
    display, pulses, projections, errors, closed: unbound.promise,
    back: () => close(),
    holdSample: (gate: Promise<void>) => { nextSample = gate; },
    holdDraw: (gate: Promise<void>) => { nextDraw = gate; },
    setOptions: (values: Partial<typeof alert>) => { options = { ...options, ...values }; },
    advance: async (at: number, cursor: number, value: number) => {
      now = at;
      last = cursor;
      cpu = value;
      gpu = cursor / 10;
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
  } finally {
    delayed.resolve();
    await app.dispose();
  }
});

test("applying a changed output cancels an active cue and removes the off-page projection", async () => {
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
    expect(app.projections.at(-1)?.searchParams.get("m")).toBe("gpu");
    expect(app.pulses).toHaveLength(1);
  } finally {
    await app.dispose();
  }
});

test("short Back drops a pulse queued behind another draw before clearing the display", async () => {
  const app = alertApp();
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
  } finally {
    drawing.resolve();
    await app.dispose();
  }
});
