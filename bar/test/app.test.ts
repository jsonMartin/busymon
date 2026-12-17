import { expect, spyOn, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import synthetic from "./fixtures/synthetic-feed.json";
import manifest from "../src/appmeta/manifest.json";
import schema from "../src/appmeta/settings.json";
import { tileColors } from "../src/colors";
import { DEMO_CATALOGUE, DEMO_COLS, DEMO_RAM_TOTAL, demoBody } from "../src/demo";
import { LATE_MS, MEMORY_PRESSURE_LEVEL, SampleWindow, STALE_MS, pageMetricIds } from "../src/samples";
import { LAYOUT_SLOTS, RAM_PRESSURE_HISTORY, WIDGETS, normalizeSettings, rotationPages } from "../src/settings";
import type { Layout, Page } from "../src/settings";
import { catalogue, project, snapshot, windowFor } from "./feed";
import { fixed, renderMessage, renderTiles, TILE_IDS } from "../src/tiles";
import { EMPTY_ADDED_PAGES, LEGACY_PAGES, mockFirmwareFetch, stubStorage } from "./firmware-fetch";

type Input = { key: string; action: string };
type Companion = () => Response | Promise<Response>;
const NO_MAC_A = "1d97b340ac79584f1f27dbeaf92d97c990ba7629ed5edefa8ab3b1e90d63961f";
const NO_MAC_B = "b0ba8eb01e5193fe6b5154579429f4768f59329f220cad50e90305ed7f94e7c7";
function hasDemo(tiles: Iterable<XpmBitmapElement>): boolean {
  return [...tiles].some((tile) => tile.id === "demo");
}

function rgbHash(tile: XpmBitmapElement): string {
  const [, geometry, ...lines] = tile.data.split("\n");
  const [width, height, colors] = geometry.split(" ").map(Number);
  const palette = new Map(lines.slice(0, colors).map((line) => [line[0], line.slice(5)]));
  const rows = lines.slice(colors);
  expect(rows).toHaveLength(height);
  const rgb = rows.map((row) => {
    expect(row).toHaveLength(width);
    return Array.from(row, (pixel) => palette.get(pixel)!).join("");
  }).join("");
  return Bun.CryptoHasher.hash("sha256", Buffer.from(rgb, "hex"), "hex");
}

function refused(): never {
  throw new Error("Companion connection refused");
}

async function withApp(
  name: string,
  companion: Companion,
  testApp: (app: {
    advance: (now: number) => Promise<void>;
    send: (event: Input) => Promise<void>;
    respondWith: (next: Companion) => void;
    display: Map<string, XpmBitmapElement>;
    draws: XpmBitmapElement[][];
    clears: (string[] | "app")[];
    feedRequests: URL[];
    errors: string[];
    storage: Storage;
    setTime: (now: number) => void;
    setSettings: (next: Record<string, unknown>) => void;
  }) => Promise<void>,
  values: Record<string, unknown> = {},
  metricsFor: (epoch: number) => unknown = (epoch) => catalogue(epoch, DEMO_COLS, DEMO_RAM_TOTAL),
  // Tests written before automatic rotation page only with the dial.
  stored: Record<string, string> | Storage = { rotate: "off" },
): Promise<void> {
  const globals = globalThis as typeof globalThis & {
    __BUSY_ADDR__?: string;
    listen?: (type: string, handler: (event: Input) => void) => () => void;
  };
  const original = {
    address: globals.__BUSY_ADDR__, listen: globals.listen, now: Date.now,
    interval: globalThis.setInterval, error: console.error,
  };
  const unbound = Promise.withResolvers<void>();
  const display = new Map<string, XpmBitmapElement>();
  const draws: XpmBitmapElement[][] = [];
  const clears: (string[] | "app")[] = [];
  const feedRequests: URL[] = [];
  const errors: string[] = [];
  let now = 0;
  let tick = () => {};
  let input = (_event: Input) => {};

  const storage = typeof stored.getItem === "function" ? stored as Storage : stubStorage(stored as Record<string, string>);
  globalThis.localStorage = storage;
  globals.__BUSY_ADDR__ = "localhost";
  globals.listen = (_type, handler) => {
    input = handler;
    return () => unbound.resolve();
  };
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void) => { tick = callback; }) as typeof setInterval;
  console.error = (error) => { errors.push(String(error)); };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/v2/metrics") {
      feedRequests.push(url);
      const response = await companion();
      if (!response.ok) return response;
      const { epoch } = await response.json() as { epoch: number };
      return Response.json(metricsFor(epoch));
    }
    if (url.pathname === "/v2/samples") {
      feedRequests.push(url);
      const response = await companion();
      return response.ok ? Response.json(project(await response.json(), url)) : response;
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: { ...LEGACY_PAGES, ...values } });
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { elements } = await request.json() as { elements: XpmBitmapElement[] };
      draws.push(elements);
      for (const tile of elements) display.set(tile.id, tile);
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") {
      const { application_name, element_ids: ids } = await request.json() as { application_name: string; element_ids?: string[] };
      if (application_name !== manifest.id) throw new Error("Display clear must be scoped to BusyMon");
      clears.push(ids ?? "app");
      if (ids) {
        for (const id of ids) display.delete(id);
      } else {
        display.clear();
      }
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });
  try {
    await import(`../src/main?app-${name}`);
    await Bun.sleep(0);
    await testApp({
      advance: async (time) => {
        now = time;
        tick();
        await Bun.sleep(0);
      },
      send: async (event) => {
        input(event);
        await Bun.sleep(0);
      },
      respondWith: (next) => { companion = next; },
      display, draws, clears, feedRequests, errors, storage,
      setTime: (time) => { now = time; },
      setSettings: (next) => { values = next; },
    });
  } finally {
    input({ key: "back", action: "short" });
    await Promise.race([unbound.promise, Bun.sleep(50)]);
    restoreFetch();
    globals.__BUSY_ADDR__ = original.address;
    globals.listen = original.listen;
    Date.now = original.now;
    globalThis.setInterval = original.interval;
    console.error = original.error;
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

test("poll timeouts and late failures each log once until a good sample", async () => {
  const timeout = `${manifest.id}: Companion request timed out`;
  const unavailable = `${manifest.id}: Companion HTTP 503`;
  const fail = () => new Response(null, { status: 503 });
  await withApp("poll-error-log", () => Response.json(demoBody(1)), async ({ advance, respondWith, errors }) => {
    for (const started of [1_000, 4_000]) {
      const reply = Promise.withResolvers<Response>();
      respondWith(() => reply.promise);
      await advance(started);
      await advance(started + LATE_MS);
      reply.resolve(fail());
      await Bun.sleep(0);
    }
    expect(errors).toEqual([timeout, unavailable]);

    respondWith(() => Response.json({ ...demoBody(1), age: null, rows: [] }));
    await advance(6_000);
    respondWith(fail);
    await advance(7_000);
    expect(errors).toEqual([timeout, unavailable]);

    respondWith(() => Response.json({ ...demoBody(2), age: STALE_MS }));
    await advance(8_000);
    respondWith(fail);
    await advance(9_000);
    expect(errors).toEqual([timeout, unavailable]);

    respondWith(() => Response.json(demoBody(3)));
    await advance(10_000);
    respondWith(fail);
    await advance(11_000);
    expect(errors).toEqual([timeout, unavailable, unavailable]);
  });
});

test("catalogue-only replies keep companion errors deduplicated", async () => {
  await withApp("catalogue-error-log", refused, async ({ advance, respondWith, errors }) => {
    respondWith(() => Response.json({ epoch: 1 }));
    await advance(1_000);
    respondWith(refused);
    await advance(2_000);
    expect(errors).toEqual([`${manifest.id}: Companion connection refused`]);
  }, {}, (epoch) => catalogue(epoch, []));
});

test("the companion error history evicts only the oldest entry at capacity", async () => {
  await withApp("poll-error-limit", () => Response.json(demoBody(1)), async ({ advance, respondWith, errors }) => {
    const statuses = [...Array.from({ length: 17 }, (_, index) => 500 + index), 515, 500];
    for (const [index, status] of statuses.entries()) {
      respondWith(() => new Response(null, { status }));
      await advance((index + 1) * 1_000);
    }
    expect(errors).toEqual([...statuses.slice(0, 17), 500].map((status) => `${manifest.id}: Companion HTTP ${status}`));
  });
});

test("a refused companion starts DEMO at three seconds, and OK out of it shows the two No Mac frames", async () => {
  await withApp("cold", refused, async ({ advance, display, clears, send }) => {
    await advance(2_999);
    expect([...display.keys()]).toEqual([...TILE_IDS]);
    await advance(3_000);
    expect(display.has("demo")).toBe(true);
    await send({ key: "ok", action: "short" });
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expect(clears).toEqual([[...TILE_IDS.slice(1), "demo"]]);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await advance(5_999);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await advance(6_000);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_B);
    await advance(9_000);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
  });
});

test("the first launch welcomes the user for three seconds, then DEMO starts; later launches skip the welcome", async () => {
  const items = new Map([["rotate", "off"]]);
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  } as Storage;
  const welcome = rgbHash(renderMessage(["WELCOME TO", "BUSYMON"]));
  await withApp("welcome", refused, async ({ advance, display }) => {
    await advance(1_000);
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(welcome);
    await advance(2_999);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(welcome);
    await advance(3_000);
    expect(display.has("demo")).toBe(true);
  }, {}, undefined, storage);
  expect(storage.getItem("welcomed")).toBe("1");
  await withApp("welcome-again", refused, async ({ advance, display }) => {
    await advance(1_000);
    expect([...display.keys()]).toEqual([...TILE_IDS]);
  }, {}, undefined, storage);
});

test("OK out of DEMO shows No Mac even after a stale sample, and OK starts DEMO again", async () => {
  const ok = { key: "ok", action: "short" };
  await withApp("stale-decline", refused, async ({ advance, send, respondWith, display }) => {
    await advance(3_000);
    expect(display.has("demo")).toBe(true);
    // A sample taken five seconds ago is not current: DEMO stays, and the usual No Mac deadline moves to 14 seconds.
    respondWith(() => Response.json({ ...demoBody(1), age: 5_000 }));
    await advance(4_000);
    await send(ok);
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await send(ok);
    expect(display.has("demo")).toBe(true);
  }, {}, (epoch) => ({ ...DEMO_CATALOGUE, epoch }));
});

test.each([[1_499, false], [1_500, true], [2_000, true]] as const)(
  "with alerts off, a first sample aged %i ms followed by an outage keeps the startup cutoff",
  async (age, expectDemo) => {
    const first = () => Response.json({ ...demoBody(1), age });
    await withApp(`first-age-${age}`, first, async ({ advance, display, respondWith }) => {
      respondWith(refused);
      await advance(3_000);
      expect(display.has("demo")).toBe(expectDemo);
    }, {}, (epoch) => ({ ...DEMO_CATALOGUE, epoch }));
  },
);

test("a companion whose first sample is already stale still lets DEMO start at three seconds", async () => {
  const stale = () => Response.json({ ...demoBody(1), age: STALE_MS });
  await withApp("stale-cold", stale, async ({ advance, display }) => {
    await advance(2_999);
    expect(hasDemo(display.values())).toBe(false);
    await advance(3_000);
    expect(hasDemo(display.values())).toBe(true);
  }, {}, (epoch) => ({ ...DEMO_CATALOGUE, epoch }));
});

test("OK pressed as the welcome ends, before the next frame lands, does not start DEMO over live readings", async () => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  } as Storage;
  await withApp("welcome-ok", () => Response.json(demoBody(1)), async ({ advance, send, display, draws }) => {
    await advance(1_000);
    await advance(2_000);
    // The tick that ends WELCOME starts a redraw; OK arrives while the welcome frame is still the last one drawn.
    const ending = advance(3_000);
    await send({ key: "ok", action: "short" });
    await ending;
    await advance(3_500);
    expect(draws.some((elements) => hasDemo(elements))).toBe(false);
    expect(hasDemo(display.values())).toBe(false);
  }, {}, undefined, storage);
});

test("an outage after a live sample shows missing values at 10 seconds and No Mac at 15", async () => {
  await withApp("outage", () => Response.json(demoBody(1)), async ({ advance, display, respondWith }) => {
    const cpu = () => display.get(TILE_IDS[0])!.data.split("\n").slice(-16)[2];
    expect(cpu()).not.toEndWith("-----");
    respondWith(refused);
    for (const time of [10_000, 14_999]) {
      await advance(time);
      expect([...display.keys()]).toEqual([...TILE_IDS]);
      expect(cpu()).toEndWith("-----");
    }
    await advance(15_000);
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
  });
});

test("repeated empty catalogues still start DEMO and allow NO MAC", async () => {
  await withApp("empty-catalogue", () => Response.json({ epoch: 1 }), async ({ advance, display, send }) => {
    await advance(2_000);
    await advance(3_000);
    expect(display.has("demo")).toBe(true);
    await send({ key: "ok", action: "short" });
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await send({ key: "ok", action: "short" });
    expect(display.has("demo")).toBe(true);
  }, {}, (epoch) => catalogue(epoch, []));
});

test("stale feed replies do not extend the NO MAC deadline or end DEMO", async () => {
  let body = demoBody(1);
  await withApp("stale-samples", () => Response.json(body), async ({ advance, display, send }) => {
    for (const age of [10_000, 14_999, 15_000]) {
      body = { ...body, age, rows: [] };
      await advance(age);
      if (age < 15_000) expect(display.size).toBe(TILE_IDS.length);
    }
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await send({ key: "ok", action: "short" });
    body = { ...body, age: 30_000 };
    await advance(16_000);
    expect(display.has("demo")).toBe(true);
    body = demoBody(2);
    await advance(17_000);
    expect(display.has("demo")).toBe(false);
  });
});

test.each([true, false])("a late catalogue is retried before sampling with alerts enabled = %j", async (enabled) => {
  await withApp(`late-catalogue-${enabled}`, refused, async ({ advance, setTime, respondWith, feedRequests, errors }) => {
    const reply = Promise.withResolvers<Response>();
    respondWith(() => reply.promise);
    await advance(500);
    setTime(500 + LATE_MS);
    reply.resolve(Response.json(demoBody(1)));
    await Bun.sleep(0);
    expect(errors.at(-1)).toBe(`${manifest.id}: Companion request timed out`);

    feedRequests.length = 0;
    respondWith(() => Response.json(demoBody(2)));
    await advance(2_500);
    expect(feedRequests.map((url) => url.pathname)).toEqual(["/v2/metrics", "/v2/samples"]);
  }, { alerts: { enabled } });
});

test("a new epoch refreshes the catalogue and full window before repainting", async () => {
  let snapshot = demoBody(1);
  await withApp("epoch", () => Response.json(snapshot), async ({ advance, display, draws, feedRequests }) => {
    const previous = draws.length;
    feedRequests.length = 0;
    snapshot = { ...demoBody(2), epoch: 2 };
    await advance(1000);
    expect(feedRequests.map((url) => [url.pathname, url.searchParams.get("after")])).toEqual([
      ["/v2/samples", "1"], ["/v2/metrics", null], ["/v2/samples", null],
    ]);
    const cpuInk = (tile: XpmBitmapElement) => tile.data.split("\n").slice(-16)[2];
    expect(display.size).toBe(4);
    expect(cpuInk(display.get(TILE_IDS[0])!)).not.toEndWith("-----");
    const cpuDraws = draws.slice(previous).flat().filter((tile) => tile.id === TILE_IDS[0]);
    expect(cpuDraws).toHaveLength(1);
    expect(cpuInk(cpuDraws[0])).not.toEndWith("-----");
  });
});

test("a fan-only page starts sampling when the catalogue first reports its fans", async () => {
  const empty = { slot_1: "none", slot_2: "none", slot_3: "none", slot_4: "none" };
  const values = {
    ...EMPTY_ADDED_PAGES,
    page_1: { layout: "full", slot_1: "fans" },
    page_2: empty, page_3: empty, page_4: empty, page_5: empty,
  };
  const fans = synthetic.catalogue.metrics.filter(({ name }) => name === "hw.fan.speed");
  let epoch = 1;
  await withApp("fans", () => Response.json({ ...synthetic.full, epoch }), async ({ advance, display, feedRequests }) => {
    expect(feedRequests.every(({ pathname }) => pathname === "/v2/metrics")).toBe(true);
    expect(display.get(TILE_IDS[0])!.data.split("\n").slice(-16)[2]).toEndWith("-----");
    feedRequests.length = 0;
    epoch++;
    await advance(1000);
    expect(feedRequests.map(({ pathname }) => pathname)).toEqual(["/v2/metrics", "/v2/samples"]);
    expect(feedRequests[1].searchParams.get("m")).toBe("fan.0,fan.1");
    expect(display.get(TILE_IDS[0])!.data).toContain("B c #4DA3FF");
  }, values, (epoch) => ({ v: 2, epoch, metrics: epoch === 1 ? [] : fans }));
});

test.each(["fans", "none"] as const)("a fanless Mac keeps sampling with the only slot set to %s", async (slot) => {
  const empty = { layout: "full", slot_1: "none" };
  const values = {
    ...EMPTY_ADDED_PAGES,
    page_1: { ...empty, slot_1: slot },
    page_2: empty, page_3: empty, page_4: empty, page_5: empty,
  };
  const cols = ["cpu"];
  let body = snapshot(1, 1, cols, [0.2], [[1, 0.2]]);
  await withApp(`fanless-${slot}`, () => Response.json(body), async ({ advance, display, feedRequests }) => {
    for (let second = 1; second <= 3; second++) {
      const last = second + 1;
      body = snapshot(1, last, cols, [0.2], [[last, 0.2]]);
      await advance(second * 1_000);
    }
    const request = feedRequests.filter(({ pathname }) => pathname === "/v2/samples").at(-1);
    const tile = display.get(TILE_IDS[0])!;
    expect({ requested: request?.searchParams.get("m"), showsNoMac: rgbHash(tile) === NO_MAC_A })
      .toEqual({ requested: "cpu", showsNoMac: false });
    const page: Page | undefined = slot === "fans" ? { layout: "full", slots: ["fans"] } : undefined;
    expect(tile.data).toBe(renderTiles(new SampleWindow().frame(0), page)[0].data);
  }, values, (epoch) => catalogue(epoch, cols));
});

test("the No Mac renderer matches both pixel snapshots", () => {
  expect(rgbHash(renderMessage(["NO MAC", "RUN COMPANION"]))).toBe(NO_MAC_A);
  expect(rgbHash(renderMessage(["NO MAC", "OK > DEMO"]))).toBe(NO_MAC_B);
});

test("DEMO advances during a stalled poll and every draw carries the approved badge, including empty tiles", async () => {
  const stalled = Promise.withResolvers<Response>();
  const values = {
    page_3: { layout: "three", slot_1: "cpu", slot_2: "gpu", slot_3: "ram" },
    page_5: { layout: "grid", slot_1: "cpu", slot_2: "gpu", slot_3: "ram", slot_4: "none" },
  };
  await withApp("badge", refused, async ({ advance, send, respondWith, draws, clears, display }) => {
    const ok = { key: "ok", action: "short" };
    await send(ok);
    expect([...display.keys()]).toEqual([...TILE_IDS]);
    await advance(3_000);
    // Leave the automatic DEMO, so OK below starts it again from NO MAC.
    await send(ok);
    await send({ key: "start", action: "short" });
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    let since = draws.length;
    await send(ok);
    let polls = 0;
    respondWith(() => {
      polls++;
      return stalled.promise;
    });
    for (const [index, [slot, x, y]] of [
      // Three- and four-column pages are centered, 1 and 3 pixels in from the panel edge.
      [0, 3, 0], [0, 0, 0], [0, 1, 0], [0, 0, 0], [2, 0, 9],
    ].entries()) {
      if (index > 0) await send({ key: "encoder", action: "clockwise" });
      const beforeTick = draws.length;
      await advance(4_000 + index * 1_000);
      if (index === 0) expect(draws.length).toBeGreaterThan(beforeTick);
      const pageDraws = draws.slice(since);
      expect(pageDraws.length).toBeGreaterThan(0);
      expect(display.get(TILE_IDS[slot])).toMatchObject({ x, y });
      for (const elements of pageDraws) {
        const overlay = elements.filter((element) => element.id === "demo");
        expect(overlay).toHaveLength(1);
        expect(overlay[0]).toMatchObject({ x: 0, y: 9, z_index: 50 });
        expect(overlay[0].data.split("\n").slice(2)).toEqual([
          ". c #FFB000", "* c #000000",
          ".................", ".**..***.*.*..*..", ".*.*.*...***.*.*.", ".*.*.**..***.*.*.",
          ".*.*.*...*.*.*.*.", ".**..***.*.*..*..", ".................",
        ]);
      }
      since = draws.length;
    }
    expect(polls).toBe(1);
    await send({ key: "back", action: "short" });
    expect(clears.at(-1)).toBe("app");
    expect(display.size).toBe(0);
    stalled.resolve(Response.json(demoBody(1)));
  }, values);
});

test("the screen overlay fades independently of the page and restarts bright on DEMO entry", async () => {
  await withApp("demo-fade", refused, async ({ advance, send, display }) => {
    for (const [time, opacity] of [
      [3_000, 80], [7_999, 80], [8_000, 80], [8_500, 50], [9_000, 20],
      [11_999, 20], [12_000, 20], [12_500, 50], [13_000, 80], [19_000, 20],
    ]) {
      await advance(time);
      expect(display.get("demo")?.opacity).toBe(opacity);
    }
    await send({ key: "encoder", action: "clockwise" });
    expect(display.get("demo")?.opacity).toBe(20);
    await send({ key: "ok", action: "short" });
    expect(display.has("demo")).toBe(false);
    await send({ key: "ok", action: "short" });
    expect(display.get("demo")?.opacity).toBe(80);
  });
});

test("OK returns to No Mac after an empty live response and the first real sample exits DEMO", async () => {
  const ok = { key: "ok", action: "short" };
  const body = { ...demoBody(1), epoch: 2 };
  await withApp("recover", refused, async ({ advance, send, respondWith, draws, display, feedRequests }) => {
    await advance(3_000);
    expect(display.has("demo")).toBe(true);

    respondWith(() => Response.json({ ...body, last: 0, age: null, cur: body.cur.map(() => null), rows: [] }));
    await advance(4_000);
    expect(display.has("demo")).toBe(true);
    await send(ok);
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    await send(ok);
    expect(display.has("demo")).toBe(true);

    respondWith(() => Response.json(body));
    await advance(5_000);
    const { pages, widgets } = normalizeSettings(LEGACY_PAGES);
    const live = new SampleWindow();
    live.acceptCatalogue({ ...DEMO_CATALOGUE, epoch: 2 });
    live.configure(pageMetricIds(pages, live.metrics));
    live.accept(project(body, feedRequests.at(-1)!), 5_000);
    expect([...display.values()]).toEqual(renderTiles(live.frame(5_000), pages[0], widgets));
    const count = draws.length;
    await send(ok);
    expect(draws).toHaveLength(count);
  }, {}, (epoch) => ({ ...DEMO_CATALOGUE, epoch }));
});

test("firmware and renderer share threshold defaults and preserve custom power thresholds", () => {
  const { widgets } = normalizeSettings();
  for (const widget of WIDGETS) {
    const fields = schema.fields[widget].fields;
    for (const key of ["show", "mode", "fixed", "low", "mid", "high", "t1", "t2"] as const) {
      expect(fields[key].default).toBe(widgets[widget][key]);
    }
  }
  for (const widget of ["cpu", "gpu", "ram", "cores"] as const) {
    const colors = tileColors([], widget, widgets[widget], false);
    expect([0.2999, 0.335, 0.4999, 0.5, 0.8499, 0.85].map((value) => colors.first(value).ink))
      .toEqual(["G", "D", "I", "Y", "O", "R"]);
  }
  const power = normalizeSettings({ power: { fixed: "#998877", t1: 10, t2: 20 } }).widgets.power;
  expect(power).toMatchObject({ mode: "fixed", t1: 10, t2: 20 });
  const palette: string[] = [];
  expect(tileColors(palette, "power", power, false).first(250).ink).toBe("G");
  expect(palette).toContain("G c #998877");
  expect(tileColors([], "power", { ...power, mode: "thresholds" }, false).first(20).ink).toBe("R");
});

test("RAM defaults to usage while saved system mode and memory pressure follow the current pressure band", () => {
  const ids = ["mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL];
  const memoryCatalogue = { ...DEMO_CATALOGUE, metrics: DEMO_CATALOGUE.metrics.filter(({ id }) => ids.includes(id)) };
  const cache = new SampleWindow();
  cache.acceptCatalogue(memoryCatalogue);
  const pages: Page[] = [{ layout: "split", slots: ["ram", "pressure"] }];
  expect(pageMetricIds([{ layout: "full", slots: ["ram"] }], cache.metrics)).toEqual([ids[0], ids[2]]);
  expect(pageMetricIds([{ layout: "full", slots: ["pressure"] }], cache.metrics)).toEqual([ids[1], ids[2]]);
  expect(pageMetricIds([{ layout: "full", slots: ["cpu"] }], cache.metrics)).toEqual(["cpu"]);
  expect(pageMetricIds(pages, new Map())).toEqual(ids.slice(0, 2));
  cache.configure(pageMetricIds(pages, cache.metrics));
  const saved = normalizeSettings({ ram: { mode: "system" } }).widgets;
  const fixed = normalizeSettings({
    ram: { mode: "fixed", fixed: "#998877" }, pressure: { mode: "fixed", fixed: "#998877" },
  }).widgets;
  const custom = normalizeSettings({
    ram: { mode: "thresholds", t1: 20, t2: 40 }, pressure: { mode: "thresholds", t1: 20, t2: 40 },
  }).widgets;
  const cases = [[1, "G"], [2, "Y"], [4, "R"], [3, "G"], [null, "G"]] as const;
  for (const [index, [level, ink]] of cases.entries()) {
    const values = [DEMO_RAM_TOTAL / 2, 0.75];
    const last = 2 * (index + 1);
    cache.accept(snapshot(1, last, ids, [...values, level], [[last - 1, ...values, 4], [last, ...values, 1]]), 0);
    const frame = cache.frame(0);
    const fixedTiles = renderTiles(frame, pages[0], fixed);
    const [usageRam, defaultPressure] = renderTiles(frame, pages[0]);
    expect(usageRam.data.split("\n").at(-14)).toContain("Y");
    expect(usageRam.data.split("\n").at(-1)!.slice(-2)).toBe("yy");
    const [ram, pressure] = renderTiles(frame, pages[0], saved);
    expect(defaultPressure).toEqual(pressure);
    for (const [index, tile] of [ram, pressure].entries()) {
      const pixels = tile.data.split("\n").slice(-16);
      expect(pixels[2]).toContain(ink);
      expect(pixels[15].slice(-2)).toBe(ink.toLowerCase().repeat(2));
      expect(pixels.join("\n").replaceAll(ink, "G").replaceAll(ink.toLowerCase(), "g")).toBe(
        fixedTiles[index].data.split("\n").slice(-16).join("\n"),
      );
    }
    for (const tile of renderTiles(frame, pages[0], custom)) {
      expect(tile.data.split("\n").at(-14)).toContain("R");
    }
    if (level === null) {
      const fallback = normalizeSettings({ ram: { mode: "system", fixed: "#998877" }, pressure: { fixed: "#998877" } }).widgets;
      expect(renderTiles(frame, pages[0], fallback)).toEqual(fixedTiles);
    }
  }
});

test.each(["ram", RAM_PRESSURE_HISTORY] as const)("the grid keeps the full %s header and reading under DEMO", (widget) => {
  const cols = ["mem.used"];
  const used = DEMO_RAM_TOTAL * 0.75;
  const window = windowFor(cols, 1, DEMO_RAM_TOTAL);
  expect(window.accept(snapshot(1, 1, cols, [used], [[1, used]]), 0)).toBe(true);
  const frame = window.frame(0);
  const page = { layout: "grid", slots: ["cpu", "gpu", widget, "power"] } as const;
  const tile = renderTiles(frame, page, undefined, { demo: true })[2];
  const [, geometry, ...lines] = tile.data.split("\n");
  const [width, , colors] = geometry.split(" ").map(Number);
  const header = lines.slice(colors, colors + 5);
  const readingWidth = 11;
  expect(width - readingWidth).toBeGreaterThanOrEqual(17);
  expect(header.map((row) => row.slice(-readingWidth).replace(/[^.l]/g, "#"))).toEqual([
    "###.###.#..", "..#.#.....#", ".#..###..#.", ".#....#.#..", ".#..###...#",
  ]);
  expect(header.map((row) => row.slice(0, 11))).toEqual([
    "ll...l..l.l", "l.l.l.l.lll", "ll..lll.lll", "l.l.l.l.l.l", "l.l.l.l.l.l",
  ]);
  expect(tile).toEqual(renderTiles(frame, page)[2]);
});

test("DEMO samples fill and advance a named history window", () => {
  const sequential = windowFor(DEMO_COLS, 1, DEMO_RAM_TOTAL);
  const seeded = windowFor(DEMO_COLS, 1, DEMO_RAM_TOTAL);
  seeded.accept(demoBody(72, 72), 72_000);
  for (let n = 1; n <= 200; n++) {
    expect(sequential.accept(demoBody(n), n * 1_000)).toBe(true);
    if (n > 72) seeded.accept(demoBody(n), n * 1_000);
    if (n >= 72) expect(seeded.frame(n * 1_000)).toEqual(sequential.frame(n * 1_000));
  }
  expect(seeded.frame(200_000).history.map((row) => row?.[0])).toEqual(
    Array.from({ length: 72 }, (_, index) => 129 + index),
  );
});

test("DEMO system power exceeds the sum of its components in current and historical readings", () => {
  const { cols, cur, rows } = demoBody(86);
  const total = cols.indexOf("power.sys");
  const parts = ["power.cpu", "power.gpu", "power.ane", "power.dram"].map((id) => cols.indexOf(id));
  const [, ...latest] = rows[rows.length - 1];
  for (const values of [cur, latest]) {
    const sum = parts.reduce((sum, index) => sum + values[index], 0);
    expect(values[total]).toBeGreaterThan(sum);
  }
});

test("the embedded manifest fields follow catalog format", () => {
  const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  expect(manifest.id).toMatch(/^[a-z0-9_-]+(\.[a-z0-9_-]+){2,}$/);
  expect(manifest.id.length).toBeLessThanOrEqual(63);
  expect(manifest.name).toMatch(/^[A-Za-z0-9 !?&'()+,\-./:#$%@_]{1,32}$/);
  expect(manifest.name).toBe(manifest.name.trim());
  expect(manifest.name).not.toContain("  ");
  expect(manifest.version).toMatch(version);
  expect(manifest.api_version).toMatch(version);
  expect(manifest).not.toHaveProperty("debug");
});

test("decimals round half up without the firmware's truncating toFixed", () => {
  expect([fixed(0.0659, 1), fixed(12.3, 1), fixed(0.04, 1), fixed(-1.25, 1), fixed(9.96, 1), fixed(42, 0), fixed(0.5, 2)])
    .toEqual(["0.1", "12.3", "0.0", "-1.2", "10.0", "42", "0.50"]);
});

// A companion whose newest sample advances with every poll.
function liveCompanion(n = 0): Companion {
  return () => Response.json(demoBody(++n));
}

// Empty page records fall back to the shipped default pages instead of the legacy pages the harness pins.
const DEFAULT_PAGE_VALUES = { page_1: {}, page_2: {}, page_3: {}, page_4: {}, page_5: {} };
const tileWidth = (display: Map<string, XpmBitmapElement>) =>
  Number(display.get(TILE_IDS[0])!.data.split("\n")[1].split(" ")[0]);

test("sampling the nine default pages preserves the first five rendered pages", () => {
  const renderFirstFive = (values = {}) => {
    const { pages, widgets } = normalizeSettings(values);
    const samples = new SampleWindow();
    samples.acceptCatalogue(synthetic.catalogue);
    samples.configurePages(pages);
    expect(samples.accept(project(synthetic.full, new URL(samples.url())), 0)).toBe(true);
    return pages.slice(0, 5).map((page) => renderTiles(samples.frame(0), page, widgets));
  };
  expect(renderFirstFive()).toEqual(renderFirstFive(EMPTY_ADDED_PAGES));
});

test("pairs and single rotation regroup the configured widgets in page order", () => {
  const slots = (mode: string, values = {}) =>
    rotationPages(normalizeSettings({ ...EMPTY_ADDED_PAGES, ...values, rotation: { mode } }))
      .map(({ layout, slots }) => [layout, ...slots]);
  expect(slots("pairs")).toEqual([
    ["split", "cpu", "gpu"], ["split", "ram", "power"], ["split", "net", "disk"], ["full", "temp"],
  ]);
  expect(slots("single", { gpu: { show: false } }).map(([, widget]) => widget))
    .toEqual(["cpu", "ram", "power", "net", "disk", "temp"]);
  expect(rotationPages(normalizeSettings())).toEqual(normalizeSettings().pages);
  // Network is only on page 3; leaving that page out keeps Network reachable but out of rotation.
  for (const mode of ["pairs", "single"]) {
    const views = rotationPages(normalizeSettings({ rotation: { mode }, page_3: { in_rotation: false } }));
    expect(views.filter((page) => !page.inRotation).flatMap((page) => page.slots)).toEqual(["net"]);
  }
});

test("pairs and single rotation include the widgets on pages 6 to 9", () => {
  const pairs = [["cpu", "gpu"], ["ram", "power"], ["net", "disk"], ["temp", "cores"],
    ["pressure", "power_split"], ["fans"]];
  const views = (mode: "pairs" | "single") => rotationPages(normalizeSettings({ rotation: { mode } }));
  expect(views("pairs").map(({ slots }) => slots)).toEqual(pairs);
  expect(views("single").map(({ slots }) => slots)).toEqual(pairs.flat().map((widget) => [widget]));
});

test("rotation skips pages left out of rotation and a dial turn restarts the dwell", async () => {
  const values = { page_2: { layout: "three", slot_1: "cpu", slot_2: "gpu", slot_3: "ram", in_rotation: false } };
  await withApp("rotate", liveCompanion(), async ({ advance, send, display }) => {
    for (let t = 1_000; t <= 4_000; t += 1_000) await advance(t);
    expect(display.size).toBe(4);
    await advance(5_000);
    expect(display.size).toBe(2);
    await send({ key: "encoder", action: "clockwise" });
    await advance(5_500);
    expect(display.size).toBe(1);
    for (let t = 6_000; t <= 9_000; t += 1_000) await advance(t);
    expect(display.size).toBe(1);
    await advance(10_000);
    expect(display.size).toBe(2);
  }, values, undefined, { rotate: "on" });
});

test("Start turns rotation off and on with a short notice and remembers the choice", async () => {
  await withApp("start-toggle", liveCompanion(), async ({ advance, send, display, storage }) => {
    await advance(1_000);
    expect(display.size).toBe(4);
    await send({ key: "start", action: "short" });
    expect(display.size).toBe(1);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(rgbHash(renderMessage(["ROTATE OFF", "TURN TO PAGE"])));
    expect(storage.getItem("rotate")).toBe("off");
    for (let t = 2_000; t <= 12_000; t += 1_000) await advance(t);
    expect(display.size).toBe(4);
    await send({ key: "start", action: "short" });
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(rgbHash(renderMessage(["ROTATE ON", "5S PER PAGE"])));
    expect(storage.getItem("rotate")).toBe("on");
    // The interval starts when the notice clears at 14 s, not when Start was pressed.
    for (let t = 13_000; t <= 18_000; t += 1_000) await advance(t);
    expect(display.size).toBe(4);
    await advance(19_000);
    expect(display.size).toBe(2);
  }, {}, undefined, { rotate: "on" });
});

test("the dial extends the Rotate On notice and saves its new interval once when it closes", async () => {
  await withApp("adjust-dwell", liveCompanion(), async ({ advance, display, send, setTime, storage }) => {
    const writes = spyOn(storage, "setItem");
    const dwellWrites = () => writes.mock.calls.filter(([key]) => key === "dwell");
    const expectToast = (title: string, hint: string) =>
      expect(display.get(TILE_IDS[0])?.data).toBe(renderMessage([title, hint]).data);
    await advance(1_000);
    await send({ key: "start", action: "short" });
    await send({ key: "encoder", action: "clockwise" });
    expectToast("ROTATE ON", "6S PER PAGE");
    setTime(2_000);
    await send({ key: "encoder", action: "clockwise" });
    expectToast("ROTATE ON", "8S PER PAGE");
    await advance(2_500);
    expectToast("ROTATE ON", "8S PER PAGE");
    expect(dwellWrites()).toEqual([]);
    await advance(3_500);
    expect(display.size).toBe(3);
    expect(dwellWrites()).toEqual([["dwell", "8 5"]]);
    await advance(11_499);
    expect(display.size).toBe(3);
    await advance(11_500);
    expect(display.size).toBe(4);

    await send({ key: "start", action: "short" });
    await send({ key: "encoder", action: "clockwise" });
    expectToast("ROTATE OFF", "TURN TO PAGE");
    await advance(13_000);
    expect(display.size).toBe(1);
    await send({ key: "encoder", action: "counterclockwise" });
    expect(display.size).toBe(4);
    expect(dwellWrites()).toEqual([["dwell", "8 5"]]);
  }, DEFAULT_PAGE_VALUES);
});

test("Back remembers the interval across relaunch and returning to it skips a storage write", async () => {
  const storage = stubStorage({ rotate: "off" });
  const writes = spyOn(storage, "setItem");
  const dwellWrites = () => writes.mock.calls.filter(([key]) => key === "dwell");
  const values = { rotation: { dwell: 7 } };
  await withApp("save-dwell-on-back", liveCompanion(), async ({ send, display }) => {
    await send({ key: "start", action: "short" });
    await send({ key: "encoder", action: "counterclockwise" });
    expect(display.get(TILE_IDS[0])?.data).toBe(renderMessage(["ROTATE ON", "6S PER PAGE"]).data);
    expect(dwellWrites()).toEqual([]);
    await send({ key: "back", action: "short" });
    expect(dwellWrites()).toEqual([["dwell", "6 7"]]);
  }, values, undefined, storage);
  await withApp("restore-dwell", liveCompanion(), async ({ send, display, advance }) => {
    await send({ key: "start", action: "short" });
    await send({ key: "start", action: "short" });
    expect(display.get(TILE_IDS[0])?.data).toBe(renderMessage(["ROTATE ON", "6S PER PAGE"]).data);
    await send({ key: "encoder", action: "clockwise" });
    await send({ key: "encoder", action: "counterclockwise" });
    await advance(1_500);
    expect(dwellWrites()).toEqual([["dwell", "6 7"]]);
  }, values, undefined, storage);
});

test.each(["pairs", "single"] as const)("%s rotation uses the dial interval until the firmware interval changes", async (mode) => {
  const values = { ...DEFAULT_PAGE_VALUES, rotation: { mode, dwell: 5 } };
  await withApp(`dwell-${mode}`, liveCompanion(), async ({ advance, send, display, setSettings, storage }) => {
    const label = () => display.get(TILE_IDS[0])!.data.split("\n").slice(-16, -11).map((row) => row.slice(0, 11));
    await advance(1_000);
    const first = label();
    expect(tileWidth(display)).toBe(mode === "pairs" ? 35 : 72);
    await send({ key: "start", action: "short" });
    await send({ key: "encoder", action: "clockwise" });
    await advance(2_500);
    expect(storage.getItem("dwell")).toBe("6 5");
    await advance(8_499);
    expect(label()).toEqual(first);
    await advance(8_500);
    expect(label()).not.toEqual(first);
    await advance(10_000);
    expect(storage.getItem("dwell")).toBe("6 5");

    setSettings({ ...values, rotation: { mode, dwell: 9 } });
    await advance(20_000);
    expect(storage.getItem("dwell")).toBe("");
    await send({ key: "start", action: "short" });
    await send({ key: "start", action: "short" });
    expect(display.get(TILE_IDS[0])?.data).toBe(renderMessage(["ROTATE ON", "9S PER PAGE"]).data);
  }, values);
});

test("a firmware interval change during adjustment replaces the pending dial interval", async () => {
  await withApp("dwell-refresh-during-adjustment", liveCompanion(), async ({ advance, display, send, setSettings, storage }) => {
    await advance(9_000);
    await send({ key: "start", action: "short" });
    await send({ key: "encoder", action: "clockwise" });
    setSettings({ rotation: { dwell: 10 } });
    await advance(10_000);
    expect(display.get(TILE_IDS[0])?.data).toBe(renderMessage(["ROTATE ON", "10S PER PAGE"]).data);
    await send({ key: "encoder", action: "counterclockwise" });
    expect(storage.getItem("dwell")).toBeNull();
    await advance(11_500);
    expect(storage.getItem("dwell")).toBe("8 10");
  });
});

test("the rotation interval starts when a page appears, not under NO MAC", async () => {
  await withApp("demo-dwell", refused, async ({ advance, send, setTime, display }) => {
    for (let t = 1_000; t <= 3_000; t += 1_000) await advance(t);
    await send({ key: "ok", action: "short" });
    for (let t = 4_000; t <= 6_000; t += 1_000) await advance(t);
    expect(display.size).toBe(1);
    setTime(6_900);
    await send({ key: "ok", action: "short" });
    expect([...display.keys()]).toEqual([...TILE_IDS, "demo"]);
    for (let t = 7_000; t <= 11_000; t += 1_000) await advance(t);
    expect([...display.keys()]).toEqual([...TILE_IDS, "demo"]);
    await advance(12_000);
    expect([...display.keys()]).toEqual([...TILE_IDS.slice(0, 2), "demo"]);
  }, {}, undefined, { rotate: "on" });
});

test("a settings reload keeps the widget turned to in single mode", async () => {
  const rotation = { mode: "single" };
  await withApp("reload-widget", liveCompanion(), async ({ advance, send, setSettings, display }) => {
    const label = () => display.get(TILE_IDS[0])!.data.split("\n").slice(-16, -11).map((row) => row.slice(0, 11));
    const ram = renderTiles(new SampleWindow().frame(0), { layout: "full", slots: ["ram"] })[0];
    const ramLabel = ram.data.split("\n").slice(-16, -11).map((row) => row.slice(0, 11));
    await send({ key: "encoder", action: "clockwise" });
    await send({ key: "encoder", action: "clockwise" });
    expect(label()).toEqual(ramLabel);
    setSettings({ rotation, gpu: { show: false } });
    for (let t = 1_000; t <= 10_000; t += 1_000) await advance(t);
    expect(label()).toEqual(ramLabel);
  }, { rotation });
});

test("pairs to pages keeps both RAM and Power when the grid contains both", async () => {
  await withApp("pair-to-page", liveCompanion(), async ({ advance, send, setSettings, display }) => {
    await send({ key: "encoder", action: "clockwise" });
    expect(tileWidth(display)).toBe(35);
    expect(display.size).toBe(2);
    setSettings({ ...DEFAULT_PAGE_VALUES, rotation: { mode: "pages" } });
    for (let t = 1_000; t <= 10_000; t += 1_000) await advance(t);
    expect(display.size).toBe(4);
    expect(tileWidth(display)).toBe(35);
  }, { ...DEFAULT_PAGE_VALUES, rotation: { mode: "pairs" } });
});

test("live recovery between ticks gives the cover a full rotation interval", async () => {
  await withApp("recover-dwell", refused, async ({ advance, send, setTime, respondWith, display }) => {
    for (let t = 1_000; t <= 3_000; t += 1_000) await advance(t);
    await send({ key: "ok", action: "short" });
    for (let t = 4_000; t <= 7_000; t += 1_000) await advance(t);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_B);
    const restart = Promise.withResolvers<Response>();
    respondWith(() => restart.promise);
    await advance(8_000);
    setTime(8_900);
    respondWith(liveCompanion(29));
    restart.resolve(Response.json(demoBody(29)));
    await Bun.sleep(0);
    expect(tileWidth(display)).toBe(22);
    for (let t = 9_000; t <= 13_000; t += 1_000) await advance(t);
    expect(tileWidth(display)).toBe(22);
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "on" });
});

test("the first NO MAC frame does not rotate an unseen page behind the message", async () => {
  const values = { ...DEFAULT_PAGE_VALUES, page_4: { layout: "split", slot_1: "disk", slot_2: "temp" } };
  await withApp("offline-edge", liveCompanion(), async ({ advance, send, setTime, respondWith, display }) => {
    respondWith(refused);
    for (let t = 1_000; t <= 14_000; t += 1_000) await advance(t);
    expect(display.size).toBe(1);
    expect(tileWidth(display)).toBe(72);
    expect(rgbHash(display.get(TILE_IDS[0])!)).not.toBe(NO_MAC_A);
    await advance(15_000);
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_A);
    setTime(15_100);
    await send({ key: "ok", action: "short" });
    expect([...display.keys()]).toEqual([TILE_IDS[0], "demo"]);
  }, values, undefined, { rotate: "on" });
});

test("a view replaced by a settings reload gets its own rotation interval", async () => {
  const rotation = { mode: "single" };
  const label = (tile: XpmBitmapElement) => tile.data.split("\n").slice(-16, -11).map((row) => row.slice(0, 14));
  const viewLabel = (widget: "cpu" | "ram") =>
    label(renderTiles(new SampleWindow().frame(0), { layout: "full", slots: [widget] })[0]);
  await withApp("reload-dwell", liveCompanion(), async ({ advance, send, setTime, setSettings, display }) => {
    for (let t = 1_000; t <= 5_000; t += 1_000) await advance(t);
    setTime(5_500);
    await send({ key: "encoder", action: "clockwise" });
    expect(label(display.get(TILE_IDS[0])!)).toEqual(viewLabel("ram"));
    setSettings({ ...DEFAULT_PAGE_VALUES, rotation, ram: { show: false } });
    for (let t = 6_000; t <= 11_000; t += 1_000) await advance(t);
    expect(label(display.get(TILE_IDS[0])!)).toEqual(viewLabel("cpu"));
  }, { ...DEFAULT_PAGE_VALUES, rotation }, undefined, { rotate: "on" });
});

test("a dial turn just after the Start notice gives the selected page its full interval", async () => {
  await withApp("notice-turn", liveCompanion(), async ({ advance, send, setTime, display }) => {
    await advance(1_000);
    await send({ key: "start", action: "short" });
    for (let t = 2_000; t <= 4_000; t += 1_000) await advance(t);
    await send({ key: "start", action: "short" });
    await advance(6_000);
    setTime(6_100);
    await send({ key: "encoder", action: "clockwise" });
    for (let t = 7_000; t <= 11_000; t += 1_000) await advance(t);
    expect(tileWidth(display)).toBe(35);
    await advance(11_100);
    expect(tileWidth(display)).toBe(72);
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "on" });
});

test("only widgets unique to excluded pages are held, even when first seen on an excluded page", () => {
  const values = { ...EMPTY_ADDED_PAGES, page_1: { in_rotation: false }, page_3: { in_rotation: false } };
  for (const mode of ["pairs", "single"]) {
    const pages = rotationPages(normalizeSettings({ ...values, rotation: { mode } }));
    expect(pages.filter((page) => page.inRotation).flatMap((page) => page.slots))
      .toEqual(["cpu", "gpu", "ram", "power", "disk", "temp"]);
    expect(pages.at(-1)?.inRotation).toBe(false);
    expect(pages.at(-1)?.slots).toEqual(["net"]);
  }
});

test("excluding a page with no unique widgets leaves the widget order and pairs alone", () => {
  const page_2 = { layout: "grid", slot_1: "ram", slot_2: "cpu", slot_3: "gpu", slot_4: "power" };
  const views = (mode: "pairs" | "single", in_rotation: boolean) =>
    rotationPages(normalizeSettings({ page_1: { in_rotation }, page_2, rotation: { mode } }))
      .map(({ slots, inRotation }) => ({ slots, inRotation }));
  expect([views("pairs", false), views("single", false)]).toEqual([views("pairs", true), views("single", true)]);
});

const staleBody = (age: number) => ({ ...demoBody(1), age, rows: [] });
const cpuDashed = (display: Map<string, XpmBitmapElement>) =>
  display.get(TILE_IDS[0])!.data.split("\n").slice(-16)[2].endsWith("-----");

test("a backward clock step cannot pass off a stale sample as live or hold off NO MAC", async () => {
  await withApp("clock-step", () => Response.json(staleBody(15_000)), async ({ advance, display, respondWith, send }) => {
    // A companion that only ever sends stale samples lets DEMO start by itself.
    await advance(15_000);
    expect(display.has("demo")).toBe(true);
    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(16_000);
    await advance(-14_000);
    pending.resolve(Response.json(staleBody(16_000)));
    await Bun.sleep(0);
    expect(display.has("demo")).toBe(true);
    await send({ key: "ok", action: "short" });
    // BusyMon's clock holds through the step, so it has been offline 16 s: the second NO MAC frame.
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(NO_MAC_B);
  });
});

test("a fresh sample on a slow request still ends DEMO", async () => {
  await withApp("latency", () => Response.json(staleBody(15_000)), async ({ advance, display, respondWith }) => {
    await advance(15_000);
    expect(display.has("demo")).toBe(true);
    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(16_000);
    await advance(17_400);
    pending.resolve(Response.json({ ...demoBody(17), age: 200 }));
    await Bun.sleep(0);
    expect(display.size).toBe(TILE_IDS.length);
    expect(display.has("demo")).toBe(false);
    expect(cpuDashed(display)).toBe(false);
  });
});

test("a delayed copy of the last sample cannot clear NO MAC", async () => {
  await withApp("repeat", () => Response.json(demoBody(1)), async ({ advance, display, respondWith }) => {
    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(14_000);
    await advance(15_000);
    expect(display.size).toBe(1);
    await advance(15_400);
    pending.resolve(Response.json(staleBody(14_000)));
    await Bun.sleep(0);
    expect(display.size).toBe(1);
  });
});

test("a delayed copy of the last sample cannot clear NO MAC after the columns change", async () => {
  await withApp("repeat-columns", () => Response.json(demoBody(1)), async ({ advance, setSettings, respondWith, display, feedRequests }) => {
    setSettings({ ram: { source: "pressure" } });
    respondWith(refused);
    for (let t = 1_000; t <= 13_000; t += 1_000) await advance(t);
    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(14_000);
    expect(feedRequests.at(-1)?.searchParams.get("m")?.split(",")).toContain("mem.pressure");
    expect(feedRequests.at(-1)?.searchParams.has("after")).toBe(false);
    await advance(15_000);
    expect(display.size).toBe(1);
    await advance(15_400);
    pending.resolve(Response.json(staleBody(14_000)));
    await Bun.sleep(0);
    expect(display.size).toBe(1);
  });
});

test("a backward clock step keeps an old reading dashed and NO MAC on time", async () => {
  await withApp("step-back", () => Response.json(demoBody(1)), async ({ advance, display, respondWith }) => {
    respondWith(refused);
    await advance(3_000);
    expect(cpuDashed(display)).toBe(true);
    await advance(-58_000);
    expect(cpuDashed(display)).toBe(true);
    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(-57_000);
    await advance(-87_000);
    pending.resolve(Response.json(staleBody(3_000)));
    await Bun.sleep(0);
    expect(cpuDashed(display)).toBe(true);
    respondWith(refused);
    await advance(-76_001);
    expect(display.size).toBe(TILE_IDS.length);
    await advance(-76_000);
    expect(display.size).toBe(1);
  });
});

test("a RAM slot can read memory pressure instead of memory used", () => {
  expect(normalizeSettings().widgets.ram.source).toBe("used");
  expect(schema.fields.ram.fields.source.default).toBe("used");
  expect(normalizeSettings({ ram: { source: "pressure" } }).pages[0].slots).toEqual(["cpu", "gpu", "pressure"]);
  expect(normalizeSettings({ ram: { source: "pressure", show: false } }).pages[0].slots).toEqual(["cpu", "gpu", null]);
  expect(normalizeSettings({ ram: { source: "swap" } }).widgets.ram.source).toBe("used");
});

test("firmware offers alternate RAM readings and the saved source keeps its RAM slot", () => {
  expect(schema.fields.ram.fields.source.options).toContainEqual({
    value: "alternate", label: "Alternate used and pressure",
  });
  const saved = JSON.parse(JSON.stringify({ ram: { source: "alternate" } }));
  const { pages, widgets } = normalizeSettings(saved);
  expect(widgets.ram.source).toBe("alternate");
  expect(pages).toEqual(normalizeSettings().pages);
  expect(normalizeSettings({ ram: { source: "alternate", show: false } }).pages[0].slots).toEqual(["cpu", "gpu", null]);
});

test("alternating RAM reuses each reading's label, colors and history in every layout", () => {
  const colors = { ram: { mode: "fixed", fixed: "#123456" }, pressure: { mode: "fixed", fixed: "#ABCDEF" } };
  const fixed = normalizeSettings(colors).widgets;
  const { widgets } = normalizeSettings({ ...colors, ram: { ...colors.ram, source: "alternate" } });
  const window = windowFor(DEMO_COLS, 1, DEMO_RAM_TOTAL);
  window.accept(demoBody(72, 72), 0);
  const frame = window.frame(0);
  for (const layout of Object.keys(LAYOUT_SLOTS) as Layout[]) {
    const remaining = Array<null>(LAYOUT_SLOTS[layout] - 1).fill(null);
    const used: Page = { layout, slots: [...remaining, "ram"] };
    const pressure: Page = { layout, slots: [...remaining, "pressure"] };
    const usedTiles = renderTiles(frame, used, fixed);
    const pressureTiles = renderTiles(frame, pressure, fixed);
    expect(pressureTiles).not.toEqual(usedTiles);
    expect(renderTiles(frame, used, widgets)).toEqual(usedTiles);
    expect(renderTiles(frame, used, widgets, { alternateRamPressure: true })).toEqual(pressureTiles);
    expect(renderTiles(frame, used, fixed, { alternateRamPressure: true })).toEqual(usedTiles);
  }
});

test("RAM switches every three seconds with rotation off and requests both metrics in every phase", async () => {
  const ids = ["mem.used", "mem.pressure"];
  const values = [DEMO_RAM_TOTAL / 2, 0.75];
  let position = 0;
  const companion = () => Response.json(snapshot(1, ++position, ids, values, []));
  const window = windowFor(ids, 1, DEMO_RAM_TOTAL);
  window.accept(snapshot(1, 1, ids, values, []), 0);
  const [used, pressure] = (["ram", "pressure"] as const).map((widget) =>
    renderTiles(window.frame(0), { layout: "full", slots: [widget] })[0]);
  await withApp("alternate-ram", companion, async ({ advance, display, feedRequests, respondWith }) => {
    const tile = () => display.get(TILE_IDS[0]);
    const requested = () => feedRequests.at(-1)?.searchParams.get("m")?.split(",");
    const requestedMetrics = [...ids, MEMORY_PRESSURE_LEVEL];
    await advance(2_999);
    expect(tile()).toEqual(used);
    expect(requested()).toEqual(requestedMetrics);

    const pending = Promise.withResolvers<Response>();
    respondWith(() => pending.promise);
    await advance(3_000);
    expect(tile()).toEqual(pressure);
    expect(requested()).toEqual(requestedMetrics);
    pending.resolve(companion());
    await Bun.sleep(0);
    respondWith(companion);

    await advance(5_999);
    expect(tile()).toEqual(pressure);
    await advance(6_000);
    expect(tile()).toEqual(used);
    expect(requested()).toEqual(requestedMetrics);
    expect(feedRequests.at(-1)?.searchParams.has("after")).toBe(true);

    await advance(9_000);
    expect(tile()).toEqual(pressure);
    await advance(10_000);
    expect(tile()).toEqual(pressure);
    await advance(12_000);
    expect(tile()).toEqual(used);
  }, {
    ...Object.fromEntries([2, 3, 4, 5].map((number) => [`page_${number}`, { layout: "full", slot_1: "none" }])),
    ...EMPTY_ADDED_PAGES,
    page_1: { layout: "full", slot_1: "ram" },
    ram: { source: "alternate" },
  });
});

test("a page chosen with the dial is saved once the dial rests, and BusyMon reopens on it", async () => {
  const realSetTimeout = globalThis.setTimeout;
  let rested: (() => void) | undefined;
  // The firmware client also sets 3 s request timeouts, so pick BusyMon's save by name.
  globalThis.setTimeout = ((callback: () => void, ms?: number) =>
    callback.name === "savePage" ? (rested = callback, undefined) : realSetTimeout(callback, ms)) as typeof setTimeout;
  try {
    await withApp("page-save", liveCompanion(), async ({ advance, send, storage }) => {
      await advance(1_000);
      for (let turn = 0; turn < 3; turn++) await send({ key: "encoder", action: "clockwise" });
      expect(storage.getItem("page")).toBeNull();
      rested!();
      expect(storage.getItem("page")).toBe("4 disk");
    }, DEFAULT_PAGE_VALUES);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  await withApp("page-restore", liveCompanion(), async ({ advance, send, display }) => {
    await advance(1_000);
    expect(display.size).toBe(1);
    await send({ key: "encoder", action: "counterclockwise" });
    await send({ key: "encoder", action: "counterclockwise" });
    await advance(2_000);
    expect(display.size).toBe(4);
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "off", page: "4 disk" });
  await withApp("page-restore-grid", liveCompanion(), async ({ advance, display }) => {
    await advance(1_000);
    expect(display.size).toBe(4);
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "off", page: "2 cpu,gpu,ram,power" });
});

test("the dial wraps between pages 1 and 9 and Back saves page 9 across relaunch", async () => {
  const storage = stubStorage({ rotate: "off" });
  const companion = () => Response.json(synthetic.full);
  const metrics = () => synthetic.catalogue;
  let fans: string | undefined;
  await withApp("nine-page-wrap", companion, async ({ send, display }) => {
    expect(display.size).toBe(3);
    await send({ key: "encoder", action: "counterclockwise" });
    expect(display.size).toBe(1);
    expect(tileWidth(display)).toBe(72);
    fans = display.get(TILE_IDS[0])!.data;
    await send({ key: "encoder", action: "clockwise" });
    expect(display.size).toBe(3);
    await send({ key: "encoder", action: "counterclockwise" });
    await send({ key: "back", action: "short" });
    expect(storage.getItem("page")).toBe("9 fans");
  }, DEFAULT_PAGE_VALUES, metrics, storage);
  await withApp("nine-page-restore", companion, async ({ display }) => {
    expect(display.get(TILE_IDS[0])!.data).toBe(fans);
  }, DEFAULT_PAGE_VALUES, metrics, storage);
});

test("the dial save keeps the selected page after two-second rotation moves on", async () => {
  const timeouts = spyOn(globalThis, "setTimeout");
  try {
    await withApp("page-save-after-rotation", liveCompanion(), async ({ advance, display, send, storage }) => {
      await send({ key: "encoder", action: "clockwise" });
      expect(display.size).toBe(4);
      const [save, delay] = timeouts.mock.calls.find(([callback]) => callback.name === "savePage")!;
      expect(delay).toBe(3_000);
      await advance(2_000);
      expect(display.size).toBe(1);
      expect(storage.getItem("page")).toBeNull();
      await advance(3_000);
      save();
      expect(storage.getItem("page")).toBe("2 cpu,gpu,ram,power");
      await send({ key: "back", action: "short" });
      expect(storage.getItem("page")).toBe("3 net");
    }, { ...DEFAULT_PAGE_VALUES, rotation: { dwell: 2 } }, undefined, { rotate: "on" });
  } finally {
    timeouts.mockRestore();
  }
});

test("a saved page keeps its number among pages with the same widgets, and follows them after the pages change", async () => {
  const twin = { ...DEFAULT_PAGE_VALUES, page_5: { layout: "four", slot_1: "cpu", slot_2: "gpu", slot_3: "ram", slot_4: "power", in_rotation: false } };
  await withApp("page-twin", liveCompanion(), async ({ advance, display }) => {
    await advance(1_000);
    expect(tileWidth(display)).toBe(15);
  }, twin, undefined, { rotate: "off", page: "5 cpu,gpu,ram,power" });
  await withApp("page-moved", liveCompanion(), async ({ advance, display }) => {
    await advance(1_000);
    expect(display.size).toBe(4);
    expect(tileWidth(display)).toBe(35);
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "off", page: "5 cpu,gpu,ram,power" });
});

test("automatic rotation saves no page, but Back saves the page on screen", async () => {
  await withApp("page-back", liveCompanion(), async ({ advance, send, display, storage }) => {
    for (let t = 1_000; t <= 5_000; t += 1_000) await advance(t);
    expect(display.size).toBe(4);
    expect(storage.getItem("page")).toBeNull();
    await send({ key: "back", action: "short" });
    expect(storage.getItem("page")).toBe("2 cpu,gpu,ram,power");
  }, DEFAULT_PAGE_VALUES, undefined, { rotate: "on" });
});

test("storage errors leave BusyMon opening, turning pages, toggling rotation and exiting", async () => {
  const fail = () => { throw new Error("storage unavailable"); };
  const broken = { getItem: fail, setItem: fail } as unknown as Storage;
  await withApp("storage-errors", liveCompanion(), async ({ advance, send, display, clears }) => {
    await advance(1_000);
    expect(display.size).toBe(3);
    await send({ key: "encoder", action: "clockwise" });
    await advance(2_000);
    expect(display.size).toBe(4);
    await send({ key: "start", action: "short" });
    expect(rgbHash(display.get(TILE_IDS[0])!)).toBe(rgbHash(renderMessage(["ROTATE OFF", "TURN TO PAGE"])));
    await send({ key: "back", action: "short" });
    expect(clears.at(-1)).toBe("app");
    expect(display.size).toBe(0);
  }, DEFAULT_PAGE_VALUES, undefined, broken);
});

const adaptivePage = { layout: "three", slot_1: "cpu", slot_2: "gpu", slot_3: "ram" };
const adaptiveSettings = { gpu: { visibility: "balanced" }, page_1: adaptivePage };

test("Hide when idle expands and restores the same page without losing the GPU feed", async () => {
  let cursor = 1;
  let gpu: number | null = 0;
  const cols = ["cpu", "gpu", "mem.used"];
  const reply = () => Response.json(snapshot(1, cursor, cols, [0.4, gpu, 500], [[cursor, 0.4, gpu, 500]]));
  await withApp("idle-gpu", reply, async ({ advance, display, feedRequests, clears, send, storage, errors }) => {
    const widths = () => Array.from(display.values(), tile => Number(tile.data.split("\n")[1].split(" ")[0]));
    const next = async (value: number | null) => {
      gpu = value;
      cursor++;
      await advance((cursor - 1) * 1000);
    };
    expect(widths()).toEqual([35, 35]);
    for (const value of [0.15, 0.15, 0.14, 0.15, 0.15]) await next(value);
    expect(widths()).toEqual([35, 35]);
    await next(0.15);
    expect(widths()).toEqual([22, 22, 22]);
    for (let i = 0; i < 14; i++) await next(0.05);
    await next(0.06);
    expect(widths()).toEqual([22, 22, 22]);
    for (let i = 0; i < 15; i++) await next(0.05);
    expect(widths()).toEqual([35, 35]);
    expect(clears.at(-1)).toEqual(["tile-2"]);
    expect(feedRequests.filter(u => u.pathname === "/v2/samples").every(u => u.searchParams.get("m")?.split(",").includes("gpu"))).toBe(true);
    await send({ key: "encoder", action: "clockwise" });
    for (let i = 0; i < 3; i++) await next(0.8);
    await send({ key: "encoder", action: "counterclockwise" });
    expect(widths()).toEqual([22, 22, 22]);
    for (let i = 0; i < 4; i++) await next(null);
    expect(widths()).toEqual([22, 22, 22]);
    await next(null);
    expect(widths()).toEqual([35, 35]);
    expect(errors).toEqual([]);
    await send({ key: "back", action: "short" });
    expect(storage.getItem("page")).toBe("1 cpu,gpu,ram");
  }, adaptiveSettings, epoch => catalogue(epoch, cols, 1000));
});

test("Hide when idle skips the interim dashed frame when settings finish before a layout-changing poll", async () => {
  const cols = ["cpu", "gpu", "mem.used"];
  const row = (n: number) => [n + 1, 0.42, n >= 8 && n < 16 ? 0.8 : 0, 630];
  const reply = (n: number, bridged = false) => Response.json(snapshot(1, n + 1, cols, row(n).slice(1),
    bridged ? [row(n - 1), row(n)] : [row(n)],
    n % 10 === 8 ? 1000 : 0));
  await withApp("idle-refresh", () => reply(0), async ({ advance, setTime, respondWith, display, draws }) => {
    for (let n = 1; n <= 30; n++) {
      if (n === 9 || n === 29) {
        respondWith(refused);
      } else if (n === 10 || n === 30) {
        const pending = Promise.withResolvers<Response>();
        respondWith(() => pending.promise);
        const before = draws.length;
        await advance(n * 1000);
        setTime(n * 1000 + 50);
        pending.resolve(reply(n, true));
        await Bun.sleep(0);
        expect(display.size).toBe(n === 10 ? 3 : 2);
        const frames = draws.slice(before);
        expect(frames.flat().filter(tile => tile.data.split("\n").slice(-16)[2].includes("-----"))).toHaveLength(0);
        expect(frames).toHaveLength(1);
        continue;
      } else respondWith(() => reply(n));
      await advance(n * 1000);
    }
  }, adaptiveSettings, epoch => catalogue(epoch, cols, 1000));
});

test("Hide when idle does not restart the rotation dwell when the layout expands", async () => {
  let cursor = 1;
  await withApp("auto-dwell", () => Response.json(snapshot(1, cursor, ["gpu"], [0.9], [])),
    async ({ advance, display }) => {
      expect(display.size).toBe(2);
      for (cursor = 2; cursor <= 5; cursor++) await advance((cursor - 1) * 1000);
      expect(display.size).toBe(3);
      await advance(5000);
      expect(display.size).toBe(1);
    }, { ...adaptiveSettings, page_2: { layout: "full", slot_1: "gpu" } },
    epoch => catalogue(epoch, ["gpu"]), { rotate: "on" });
});

function gpuVisibility() {
  const cache = windowFor(["gpu"]);
  const page = normalizeSettings(adaptiveSettings).pages[0];
  cache.configurePages([page]);
  const active = (time: number) => cache.visiblePage(page, time).slots.includes("gpu");
  const offer = (last: number, time: number, value: number, rows: (number | null)[][] = [], age = 0) => {
    cache.accept(project(snapshot(1, last, ["gpu"], [value], rows, age), new URL(cache.url())), time);
    return active(time);
  };
  return { cache, active, offer };
}

test("Hide when idle counts fresh consecutive cursors only and resets on restart", () => {
  const { cache, active, offer } = gpuVisibility();
  const sample = (last: number, time: number, age = 0) => offer(last, time, 0.2, [], age);
  expect(sample(1, 0)).toBe(false);
  expect(sample(1, 500)).toBe(false);
  expect(sample(2, 1000)).toBe(false);
  expect(sample(4, 3000)).toBe(false);
  expect(sample(5, 4000, LATE_MS)).toBe(false);
  expect(sample(6, 5000)).toBe(false);
  expect(sample(7, 6000)).toBe(false);
  expect(sample(8, 7000)).toBe(true);
  expect(active(11999)).toBe(true);
  expect(active(12000)).toBe(false);
  expect(sample(13, 12000)).toBe(false);
  expect(sample(14, 13000)).toBe(false);
  expect(sample(15, 14000)).toBe(true);
  cache.acceptCatalogue(catalogue(2, ["gpu"]));
  expect(active(14000)).toBe(false);
});

test("Hide when idle ignores startup history and cannot bridge two skipped cursors", () => {
  const { offer } = gpuVisibility();
  expect(offer(8, 0, 0.2, [[6, 0.2], [7, 0.2], [8, 0.2]])).toBe(false);
  expect(offer(9, 1000, 0.2)).toBe(false);
  expect(offer(12, 4000, 0.2, [[10, 0.2], [11, 0.2]])).toBe(false);
  expect(offer(13, 5000, 0.2)).toBe(false);
  expect(offer(14, 6000, 0.2)).toBe(true);
  expect(offer(15, 7000, 0)).toBe(true);
  expect(offer(17, 12000, 0.2, [[16, 0.2]], LATE_MS - 1)).toBe(false);
  expect(offer(18, 13000, 0.2)).toBe(true);
});

test("Hide when idle only adapts eligible configured pages and preserves RAM choices", () => {
  const page = (values: object) => rotationPages(normalizeSettings(values))[0];
  for (const widget of ["cpu", "gpu", "net", "disk", "ram"] as const) {
    expect(schema.fields[widget].fields.visibility.default).toBe("always");
  }
  expect(schema.fields.net.fields.direction.default).toBe("either");
  expect(schema.fields.disk.fields.direction.default).toBe("either");
  expect(page({}).idle).toBeUndefined();
  expect(page({ gpu: { visibility: "invalid" } }).idle).toBeUndefined();
  expect(page({ ...adaptiveSettings, gpu: { ...adaptiveSettings.gpu, show: false } }).idle).toBeUndefined();
  for (const mode of ["pairs", "single"]) {
    expect(page({ ...adaptiveSettings, rotation: { mode } }).idle).toBeUndefined();
  }
  expect(page({ ...adaptiveSettings, page_1: { ...adaptivePage, slot_2: "ram", slot_3: "gpu" } }).idle?.[2]?.widget).toBe("gpu");
  expect(page({ ...adaptiveSettings, page_1: { ...adaptivePage, slot_3: "pressure" } }).idle?.[1]?.widget).toBe("gpu");
  for (const slot_3 of ["ram", RAM_PRESSURE_HISTORY]) {
    const settings = { ...adaptiveSettings, page_1: { ...adaptivePage, slot_3 } };
    expect(page(settings).slots).toEqual(["cpu", "gpu", slot_3]);
    const pressure = page({ ...settings, ram: { source: "pressure" } });
    expect(pressure.idle?.[1]?.widget).toBe("gpu");
    expect(pressure.slots).toEqual(["cpu", "gpu", "pressure"]);
  }
});

test("Hide when idle keeps DEMO in three columns and starts live readings in split", async () => {
  await withApp("auto-demo", refused, async ({ advance, display, respondWith }) => {
    await advance(3000);
    expect(hasDemo(display.values())).toBe(true);
    expect(display.size).toBe(4);
    respondWith(() => Response.json(snapshot(1, 1, ["gpu"], [0.9], [])));
    await advance(4000);
    expect(hasDemo(display.values())).toBe(false);
    expect(display.size).toBe(2);
  }, adaptiveSettings, epoch => catalogue(epoch, ["gpu"]));
});

test("Hide when idle counts a skipped cursor only when its GPU reading is present", () => {
  const { offer } = gpuVisibility();
  const push = (last: number, value: number, rows: (number | null)[][] = []) => offer(last, last * 1000, value, rows);
  expect(push(1, 0.2)).toBe(false);
  expect(push(3, 0.2, [[2, null]])).toBe(false);
  expect(push(5, 0.2, [[4, 0.01]])).toBe(false);
  expect(push(5, 0.2)).toBe(false);
  expect(push(7, 0.2, [[6, 0.2]])).toBe(true);
  expect(push(8, 0.01)).toBe(true);
  for (let i = 10; i <= 22; i += 2) {
    expect(push(i - 2, 0.01)).toBe(true);
    expect(push(i, 0.01, [[i - 1, 0.01]])).toBe(i < 22);
  }
});

const fourGpu = { layout: "four", slot_1: "cpu", slot_2: RAM_PRESSURE_HISTORY, slot_3: "gpu", slot_4: "net" };

test("Hide when idle adapts four columns with GPU in any position, never grids or incomplete pages", () => {
  const rules = (page_1: object) => normalizeSettings({ ...adaptiveSettings, page_1 }).pages[0].idle;
  for (const slot of [1, 2, 3, 4]) {
    expect(rules({ ...fourGpu, slot_3: "disk", ["slot_" + slot]: "gpu" })?.[slot - 1]?.widget).toBe("gpu");
  }
  expect(rules({ ...fourGpu, layout: "grid" })).toBeUndefined();
  expect(rules({ ...fourGpu, slot_2: "gpu" })?.map(rule => rule?.widget)).toEqual([undefined, "gpu", "gpu", undefined]);
  expect(rules({ ...fourGpu, slot_4: "none" })).toBeUndefined();
  expect(normalizeSettings({ ...adaptiveSettings, page_1: fourGpu, net: { show: false } }).pages[0].idle).toBeUndefined();
});

test("Hide when idle widens four columns to three in order and restores GPU to its own slot", async () => {
  let cursor = 1;
  const cols = ["cpu", "gpu", "mem.used", MEMORY_PRESSURE_LEVEL, "net.tx", "net.rx"];
  const cache = windowFor(cols, 1, 1000);
  const values = { ...adaptiveSettings, page_1: fourGpu };
  const reply = () => {
    const data = [0.28, cursor <= 3 ? 0.8 : 0, 610, 2, 5400, 1200];
    const body = snapshot(1, cursor, cols, data, [[cursor, ...data]]);
    if (cache.sampleTime !== cursor * 1000) cache.accept(body, cursor * 1000);
    return Response.json(body);
  };
  await withApp("auto-four", reply, async ({ advance, display, clears, errors }) => {
    const frame = (page: Page) => renderTiles(cache.frame(cursor * 1000), page, normalizeSettings(values).widgets);
    const quiet: Page = { layout: "three", slots: ["cpu", RAM_PRESSURE_HISTORY, "net"] };
    expect([...display.values()]).toEqual(frame(quiet));
    for (cursor = 2; cursor <= 18; cursor++) {
      await advance((cursor - 1) * 1000);
      if (cursor === 3) expect([...display.values()]).toEqual(frame(normalizeSettings(values).pages[0]));
      if (cursor === 18) expect([...display.values()]).toEqual(frame(quiet));
    }
    expect(clears.at(-1)).toEqual(["tile-3"]);
    expect(errors).toEqual([]);
  }, values, epoch => catalogue(epoch, cols, 1000));
});
