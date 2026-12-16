import { expect, jest, test } from "bun:test";
import { AGGREGATE_COLS, catalogue, project, snapshot, windowFor } from "./feed";
import { renderTiles, TILE_IDS } from "../src/tiles";
import { normalizeSettings } from "../src/settings";
import type { Page } from "../src/settings";
import manifest from "../src/appmeta/manifest.json";
import { mockFirmwareFetch } from "./firmware-fetch";

function columns(gpu: number | null, write: number | null): (number | null)[] {
  return [null, gpu, null, null, write, null, null, null, null, null];
}

function feed(epoch: number, last: number, cur: ReturnType<typeof columns>, rows: (number | null)[][], age: number | null = 0) {
  return snapshot(epoch, last, AGGREGATE_COLS, cur, rows, age);
}

const pixels = (tile: { data: string }) => tile.data.split("\n").slice(-16);

test("updates cursor gaps, distinguishes missing from zero, and requests a full snapshot on epoch change", () => {
  const cache = windowFor(AGGREGATE_COLS);
  const page: Page = { layout: "split", slots: ["gpu", "disk"] };
  const { widgets } = normalizeSettings({ gpu: { mode: "thresholds", t1: 50, t2: 80 } });
  const gpuAndWrite = (row: readonly (number | null)[] | undefined) => [row?.[2] ?? null, row?.[5] ?? null];
  expect(cache.url()).toContain("/v2/samples?step=1&m=");
  expect(cache.url()).not.toContain("&after=");
  cache.accept(feed(1, 0, columns(null, null), [], null), 0);
  cache.accept(feed(1, 2, columns(0, 0), [[1, ...columns(0.49, null)], [2, ...columns(0, 0)]]), 0);
  const [gpu, disk] = renderTiles(cache.frame(0), page, widgets);
  expect(pixels(gpu)[15].slice(-2)).toBe("iG");
  expect(pixels(disk)[11].slice(-2)).toBe(".W");
  expect(pixels(disk)[0].slice(-7)).toBe("W.W.WWW");
  expect(cache.url()).toEndWith("&after=2");
  cache.accept(feed(1, 4, columns(0.8, null), [[4, ...columns(0.8, null)]]), 2000);
  const fresh = cache.frame(2000);
  expect(fresh.history.slice(-4).map(gpuAndWrite)).toEqual([[0.49, null], [0, 0], [null, null], [0.8, null]]);
  expect(pixels(renderTiles(fresh, page, widgets)[0])[8].slice(-2)).toBe(".R");
  // Fetched up to 1 s old and polled once a second, a healthy reading reaches 2 s; it shows until 3 s.
  const healthy = cache.frame(4999);
  expect(healthy.current).toBeDefined();
  expect(healthy.history.slice(-1).map(gpuAndWrite)).toEqual([[0.8, null]]);
  const stale = cache.frame(5000);
  expect(stale.current).toBeUndefined();
  expect(stale.history.slice(-2).map(gpuAndWrite)).toEqual([[0.8, null], [null, null]]);
  expect(pixels(renderTiles(stale, page, widgets)[0])[2].slice(-5)).toBe("-----");

  expect(() => cache.accept(feed(1, 5, columns(2, 40), []), 4000)).toThrow("Invalid metric value");
  expect(cache.url()).toEndWith("&after=4");
  cache.accept(feed(2, 2, columns(0.52, null), []), 4000);
  expect(cache.url()).toEndWith("/v2/metrics");
  cache.acceptCatalogue(catalogue(2, AGGREGATE_COLS));
  expect(cache.url()).not.toContain("&after=");
  expect(cache.frame(4000).history.every((row) => row === undefined)).toBe(true);
  cache.accept(feed(2, 2, columns(0.52, null), [[1, ...columns(0.51, null)], [2, ...columns(0.52, null)]]), 5000);
  expect(cache.url()).toEndWith("&after=2");
  expect(pixels(renderTiles(cache.frame(5000), page, widgets)[0])[11].slice(-2)).toBe("YY");
  cache.accept(feed(2, 80, columns(0.2, 2), [[80, ...columns(0.2, 2)]], 3100), 84_000);
  expect(cache.frame(84_000).history.flatMap((row) => row ? [row[2]] : [])).toEqual([0.2]);
  expect(cache.frame(84_000).current).toBeUndefined();
});

test("Back clears only BusyMon's tiles while the companion request is still stalled", async () => {
  const firmware = globalThis as typeof globalThis & {
    __BUSY_ADDR__?: string;
    listen?: (type: string, handler: (event: { key: string; action: string }) => void) => () => void;
  };
  const original = { addr: firmware.__BUSY_ADDR__, listen: firmware.listen, error: console.error };
  const companion = Promise.withResolvers<Response>();
  const draw = Promise.withResolvers<Response>();
  const firstDraw = Promise.withResolvers<void>();
  const unbound = Promise.withResolvers<void>();
  const requests: string[] = [];
  const errors: string[] = [];
  const otherApp = "io.github.example.other";
  const display = new Map<string, Set<string>>([[otherApp, new Set([TILE_IDS[0]])]]);
  let input: (event: { key: string; action: string }) => void = () => {};

  firmware.__BUSY_ADDR__ = "localhost";
  firmware.listen = (_type, handler) => {
    input = handler;
    return () => unbound.resolve();
  };
  console.error = (error) => { errors.push(String(error)); };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: {} });
    if (url.pathname === "/v2/metrics") return Response.json(catalogue(1, AGGREGATE_COLS));
    requests.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/v2/samples") return companion.promise;
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { application_name, elements } = await request.json() as {
        application_name: string; elements: { id: string }[];
      };
      firstDraw.resolve();
      const response = await draw.promise;
      if (response.ok) display.set(application_name, new Set(elements.map(({ id }) => id)));
      return response;
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") {
      const { application_name, element_ids } = await request.json() as { application_name: string; element_ids?: string[] };
      const owned = display.get(application_name);
      if (element_ids) {
        if (element_ids.some((id) => !owned?.has(id))) {
          return Response.json({ error: "one of element_ids is non-existent" }, { status: 400 });
        }
        for (const id of element_ids) owned?.delete(id);
      } else {
        display.delete(application_name);
      }
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });

  try {
    jest.useFakeTimers();
    await import("../src/main");
    await firstDraw.promise;
    jest.advanceTimersByTime(1000);
    expect(errors).toEqual([]);
    jest.advanceTimersByTime(1000);
    expect(errors).toEqual([`${manifest.id}: Companion request timed out`]);
    input({ key: "back", action: "short" });
    jest.useRealTimers();
    await Bun.sleep(0);
    expect(requests).toEqual(["GET /v2/samples", "POST /api/display/draw"]);

    draw.resolve(Response.json({ result: "OK" }));
    await unbound.promise;
    expect(display.get(manifest.id)?.size ?? 0).toBe(0);
    expect(display.get(otherApp)).toEqual(new Set([TILE_IDS[0]]));
    expect(errors).toEqual([`${manifest.id}: Companion request timed out`]);

    companion.resolve(Response.json(feed(1, 1, columns(0.75, 50), [[1, ...columns(0.75, 50)]])));
    await Bun.sleep(0);
    expect(requests).toEqual([
      "GET /v2/samples", "POST /api/display/draw", "DELETE /api/display/draw",
    ]);
  } finally {
    input({ key: "back", action: "short" });
    jest.useRealTimers();
    draw.resolve(Response.json({ result: "OK" }));
    companion.resolve(Response.json({}));
    await Promise.race([unbound.promise, Bun.sleep(50)]);
    firmware.__BUSY_ADDR__ = original.addr;
    firmware.listen = original.listen;
    restoreFetch();
    console.error = original.error;
  }
});

test("healthy polls keep GPU readings visible between samples", async () => {
  const firmware = globalThis as typeof globalThis & {
    __BUSY_ADDR__?: string;
    listen: (type: string, handler: (event: { key: string; action: string }) => void) => () => void;
  };
  const original = { addr: firmware.__BUSY_ADDR__, listen: firmware.listen, interval: globalThis.setInterval, now: Date.now };
  firmware.__BUSY_ADDR__ = "localhost";
  const unbound = Promise.withResolvers<void>();
  const gpuFrames: string[][] = [];
  let now = 600;
  let last = 0;
  let poll = () => {};
  let back = () => {};
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void) => { poll = callback; }) as typeof setInterval;
  firmware.listen = (_type, handler) => {
    back = () => handler({ key: "back", action: "short" });
    return () => unbound.resolve();
  };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/v2/metrics") return Response.json(catalogue(1, AGGREGATE_COLS));
    if (url.pathname === "/v2/samples") {
      const reading = columns(0.5, 12_000_000);
      return Response.json(project(feed(1, ++last, reading, [[last, ...reading]], 600), url));
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") return Response.json({ version: 1, values: {} });
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { elements } = await request.json() as { elements: { id: string; data: string }[] };
      const gpu = elements.find(({ id }) => id === TILE_IDS[1]);
      if (gpu) gpuFrames.push(pixels(gpu));
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") return Response.json({ result: "OK" });
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });

  try {
    await import("../src/main?healthy-polls");
    await Bun.sleep(0);
    gpuFrames.length = 0;
    for (let i = 0; i < 3; i++) {
      now += 1000;
      poll();
      await Bun.sleep(0);
    }
    expect(gpuFrames).toHaveLength(3);
    expect(gpuFrames.every((frame) => !frame[2].endsWith("-----"))).toBe(true);
  } finally {
    back();
    await Promise.race([unbound.promise, Bun.sleep(50)]);
    firmware.__BUSY_ADDR__ = original.addr;
    firmware.listen = original.listen;
    restoreFetch();
    globalThis.setInterval = original.interval;
    Date.now = original.now;
  }
});
