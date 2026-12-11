import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import { AGGREGATE_COLS, INTERNAL_COLS, catalogue, project, snapshot as named, windowFor } from "./feed";
import { renderTiles, TILE_IDS } from "../src/tiles";
import { normalizeSettings } from "../src/settings";
import type { Page } from "../src/settings";
import approved from "./approved-pages.json";
import manifest from "../src/appmeta/manifest.json";
import { EMPTY_ADDED_PAGES, LEGACY_PAGES, mockFirmwareFetch, stubStorage } from "./firmware-fetch";

const order = ["A", "C", "D", "E", "F", "G", "I", "J", "K", "L"] as const;
// Keep the configured thresholds used by the approved page fixtures.
const approvedColorSettings = {
  ...LEGACY_PAGES,
  ...EMPTY_ADDED_PAGES,
  display: { show_percent: true },
  cpu: { mode: "thresholds", t1: 50, t2: 80 },
  gpu: { mode: "thresholds", t1: 50, t2: 80 },
  ram: { mode: "thresholds", t1: 60, t2: 85 },
  power: { mode: "thresholds", t1: 150, t2: 250 },
  // The approved pages predate unit letters, so with them off the pages must still match exactly.
  disk: { show_units: false },
  temp: { show_units: false },
  net: { show_units: false },
};
const { widgets: approvedWidgets, showPercent } = normalizeSettings(approvedColorSettings);
const PAGES: Page[] = [
  { layout: "three", slots: ["cpu", "gpu", "ram"] },
  { layout: "split", slots: ["cpu", "gpu"] },
  { layout: "split", slots: ["ram", "power"] },
  { layout: "split", slots: ["disk", "temp"] },
  { layout: "full", slots: ["disk"] },
  { layout: "full", slots: ["net"] },
  { layout: "four", slots: ["cpu", "gpu", "ram", "power"] },
  { layout: "grid", slots: ["cpu", "gpu", "ram", "power"] },
  { layout: "split", slots: ["cpu", "ram"] },
  { layout: "split", slots: ["gpu", "disk"] },
];
const snapshot = named(1, approved.rows.length, INTERNAL_COLS, approved.rows[approved.rows.length - 1],
  approved.rows.map((row, index) => [index + 1, ...row]));

function splitXpm(tile: XpmBitmapElement) {
  const [signature, geometry, ...lines] = tile.data.split("\n");
  const [width, height, colors, cpp] = geometry.split(" ").map(Number);
  expect(signature).toBe("! XPM2");
  expect(cpp).toBe(1);
  expect(colors).toBeLessThanOrEqual(32);
  const palette = new Map(lines.slice(0, colors).map((color) => [color[0], Buffer.from(color.slice(5), "hex")]));
  return { width, height, palette, rows: lines.slice(colors) };
}

function frameHash(tiles: readonly XpmBitmapElement[]): string {
  const rgb = Buffer.alloc(72 * 16 * 3);
  for (const tile of tiles) {
    const { width, height, palette, rows } = splitXpm(tile);
    const { x = 0, y = 0 } = tile;
    expect(tile.display).toBe("front");
    expect(tile.align).toBe("top_left");
    expect([x >= 0, y >= 0, x + width <= 72, y + height <= 16]).toEqual([true, true, true, true]);
    expect(rows).toHaveLength(height);
    rows.forEach((row, localY) => {
      expect(row).toHaveLength(width);
      for (let localX = 0; localX < width; localX++) {
        const color = palette.get(row[localX]);
        if (!color || color.length !== 3) throw new Error(`Invalid XPM pixel ${row[localX]}`);
        color.copy(rgb, ((y + localY) * 72 + x + localX) * 3);
      }
    });
  }
  return Bun.CryptoHasher.hash("sha256", rgb, "hex");
}

for (const [index, name] of order.entries()) {
  test(`matches approved page ${name} at 72×16`, () => {
    const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
    cache.accept(snapshot, 0);
    const frame = cache.frame(0);
    const page = PAGES[index];
    expect(frameHash(renderTiles(frame, page, approvedWidgets, { showPercent }))).toBe(approved.rgbSha256[name]);
    expect(frameHash(renderTiles(frame, page, approvedWidgets))).toBe(name === "A"
      ? "9dab28b42d052a1954c0082248724afbfa2840573293ac66c0950df99c8ecc23" : approved.rgbSha256[name]);
  });
}

test("three-column labels fall back to one letter for complete three-digit readings", () => {
  const page: Page = { layout: "three", slots: ["cpu", "power", "ram"] };
  const cols = ["cpu", "power.sys", "mem.used"];
  const cache = windowFor(cols, 1, 100);
  const headerTops = (second: number, reading: number[]) => {
    cache.accept(named(1, second, cols, reading, [[second, ...reading]]), 0);
    return renderTiles(cache.frame(0), page).map((tile) => splitXpm(tile).rows[0].replace(/[^.l]/g, "#"));
  };

  expect(headerTops(1, [0.99, 99, 99])).toEqual([
    ".ll.ll..l.l....###.###", "ll..l.l.ll.....###.###", "ll...l..l.l....###.###",
  ]);
  expect(headerTops(2, [1, 145, 100])).toEqual([
    ".ll.........#..###.###", "ll..........#..#.#.###", "ll..........#..###.###",
  ]);
});

test("renders disk and power fallback labels, unavailable readings, and independent graph gaps", () => {
  const cols = AGGREGATE_COLS.map((id) => id === "power.sys" ? "power.chip" : id);
  const cache = windowFor(cols);
  const reading = [null, null, 1000, 0, null, 68, null, 30, null, 0];
  cache.accept(named(1, 1, cols, reading, [[1, ...reading]]), 0);
  const frame = cache.frame(0);
  const [ram, power] = renderTiles(frame, PAGES[2]).map((tile) => splitXpm(tile).rows);
  expect(ram[2].slice(-5)).toBe("-----");
  expect(ram[15]).toBe(".".repeat(35));
  expect(power[0].slice(0, 15)).toBe(".ll.l.l.lll.ll.");
  const disk = splitXpm(renderTiles(frame, PAGES[4])[0]).rows;
  expect(disk[0].slice(0, 15)).toBe("ll...ll.l.l....");
  expect(disk[2].slice(-5)).toBe("-----");
  // Full width draws lines from the bottom row: a zero read rate sits on it, and the missing write rate draws nothing.
  expect(disk[15].at(-1)).toBe("B");
  expect(disk.slice(6, 15).map((row) => row.at(-1)).join("")).toBe(".".repeat(9));
  const temperatures = splitXpm(renderTiles(frame, PAGES[3])[1]).rows;
  expect(temperatures[8].at(-1)).toBe("C");
  expect(temperatures[11].at(-1)).toBe(".");
  const network = splitXpm(renderTiles(frame, PAGES[5])[0]).rows;
  expect(network[15].at(-1)).toBe("N");
  expect(network.slice(6, 15).map((row) => row.at(-1)).join("")).toBe(".".repeat(9));

  const conflictingRow = [1, ...reading];
  const invalid = [...reading];
  invalid[9] = -1;
  expect(() => cache.accept({
    ...named(1, 3, cols, reading, [[2, ...reading], [3, ...invalid]]),
  }, 0)).toThrow("Invalid metric value");
  expect(() => cache.accept(named(1, 2, cols, reading.slice(1), []), 0)).toThrow("Invalid sample columns");
  expect(cache.url()).toEndWith("&after=1");
  expect(cache.frame(0).history.slice(-2)).toEqual([undefined, conflictingRow]);

  const nullPower = [...reading];
  nullPower[7] = null;
  const changed = named(2, 2, cols, nullPower, [[2, ...nullPower]]);
  expect(cache.accept(changed, 1000)).toBe(false);
  expect(cache.url()).toEndWith("/v2/metrics");
  cache.acceptCatalogue(catalogue(2, cols));
  expect(cache.url()).not.toContain("after=");
  cache.accept(changed, 2000);
  const missingPower = splitXpm(renderTiles(cache.frame(2000), PAGES[2])[1]).rows;
  expect(missingPower[0].slice(0, 11)).toBe("ll..l.l.ll.");
  expect(missingPower[2].slice(-5)).toBe("-----");
  expect(missingPower[15]).toBe(".".repeat(35));
});

test("keeps all three temperature digits when the degree symbol does not fit", () => {
  const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
  const hot = [...snapshot.cur];
  hot[5] = 100;
  cache.accept({ ...snapshot, cur: hot }, 0);
  const temperatures = splitXpm(renderTiles(cache.frame(0), PAGES[3])[1]).rows;
  // 100 degrees C is past the default high threshold, so the digits are red.
  expect(temperatures[0].slice(12, 15)).toBe("RRR");
});

test("the encoder wraps through the five configured pages and refreshes settings during a stalled companion poll", async () => {
  const firmware = globalThis as typeof globalThis & {
    __BUSY_ADDR__?: string;
    listen: (type: string, handler: (event: { key: string; action: string }) => void) => () => void;
  };
  const original = { addr: firmware.__BUSY_ADDR__, listen: firmware.listen, interval: globalThis.setInterval, now: Date.now };
  firmware.__BUSY_ADDR__ = "localhost";
  const unbound = Promise.withResolvers<void>();
  const stalledPoll = Promise.withResolvers<Response>();
  const drawGate = Promise.withResolvers<void>();
  const initialSettings = Promise.withResolvers<Response>();
  const display = new Map<string, XpmBitmapElement>();
  const frameRequests: string[] = [];
  let nextDraw: Promise<void> | undefined;
  let now = 700;
  let requests = 0;
  let settingsReads = 0;
  let settingsValues: typeof approvedColorSettings & { page_4?: object } = approvedColorSettings;
  let poll = () => {};
  let input = (_event: { key: string; action: string }) => {};

  // This test predates automatic rotation; it pages only with the dial.
  globalThis.localStorage = stubStorage({ rotate: "off" });
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void) => { poll = callback; }) as typeof setInterval;
  firmware.listen = (_type, handler) => {
    input = handler;
    return () => unbound.resolve();
  };
  const restoreFetch = mockFirmwareFetch(async (request) => {
    const url = new URL(request.url);
    if (url.host === "10.0.4.21:47210") {
      if (url.pathname === "/v2/metrics") return Response.json(catalogue(1, INTERNAL_COLS, approved.ramTotal));
      if (url.pathname === "/v2/samples") {
        return ++requests === 1 ? Response.json(project({ ...snapshot, age: 700 }, url)) : stalledPoll.promise;
      }
    }
    if (url.pathname === "/api/version") return Response.json({ api_semver: "27.16.0" });
    if (url.pathname === "/api/apps/settings") {
      if (++settingsReads === 1) return initialSettings.promise;
      return Response.json({ version: 1, values: settingsValues });
    }
    if (url.pathname === "/api/display/draw" && request.method === "POST") {
      const { application_name, elements } = await request.json() as {
        application_name: string; elements: XpmBitmapElement[];
      };
      expect(application_name).toBe(manifest.id);
      frameRequests.push("draw");
      const gate = nextDraw;
      nextDraw = undefined;
      await gate;
      for (const tile of elements) display.set(tile.id, tile);
      return Response.json({ result: "OK" });
    }
    if (url.pathname === "/api/display/draw" && request.method === "DELETE") {
      const { application_name, element_ids } = await request.json() as {
        application_name: string; element_ids?: string[];
      };
      expect(application_name).toBe(manifest.id);
      frameRequests.push("clear");
      if (element_ids) {
        for (const id of element_ids) display.delete(id);
      } else {
        display.clear();
      }
      return Response.json({ result: "OK" });
    }
    throw new Error(`Unexpected request ${request.method} ${request.url}`);
  });

  const turn = (action: "clockwise" | "counterclockwise") => input({ key: "encoder", action });
  const expectPage = (page: typeof order[number]) => expect(frameHash([...display.values()])).toBe(approved.rgbSha256[page]);

  try {
    await import("../src/main?dial-pages");
    await Bun.sleep(0);
    expect(display.size).toBe(0);
    expect(requests).toBe(0);
    initialSettings.resolve(Response.json({ version: 1, values: settingsValues }));
    await Bun.sleep(0);
    expectPage("I");
    now = 1600;
    turn("clockwise");
    await Bun.sleep(0);
    expectPage("K");
    turn("counterclockwise");
    await Bun.sleep(0);
    expectPage("I");
    now = 1700;
    poll();
    expect(requests).toBe(2);
    turn("counterclockwise");
    await Bun.sleep(0);
    expectPage("E");
    for (const page of ["I", "K", "L", "G", "E"] as const) {
      turn("clockwise");
      await Bun.sleep(0);
      expectPage(page);
    }
    turn("clockwise");
    await Bun.sleep(0);
    expectPage("I");

    nextDraw = drawGate.promise;
    frameRequests.length = 0;
    turn("clockwise");
    await Bun.sleep(0);
    expect(frameRequests).toEqual(["draw"]);
    turn("clockwise");
    turn("clockwise");
    expect(frameRequests).toHaveLength(1);
    drawGate.resolve();
    await Bun.sleep(0);
    expect(frameRequests).toEqual(["draw", "clear", "draw", "clear"]);
    expect([...display.keys()]).toEqual([TILE_IDS[0]]);
    expectPage("G");
    expect(requests).toBe(2);

    settingsValues = { ...approvedColorSettings, page_4: { layout: "grid", slot_1: "none", slot_2: "net" } };
    now = 10699;
    poll();
    await Bun.sleep(0);
    expect(settingsReads).toBe(1);
    expect(display.size).toBe(1);
    now++;
    poll();
    await Bun.sleep(0);
    expect(settingsReads).toBe(2);
    expect(requests).toBe(2);
    expect([...display.values()].map(({ x, y }) => [x, y])).toEqual([[3, 0], [20, 0], [37, 0], [54, 0]]);
    expect(splitXpm(display.get(TILE_IDS[0])!).rows.every((row) => row === ".".repeat(15))).toBe(true);
    input({ key: "back", action: "short" });
    await unbound.promise;
    expect(display.size).toBe(0);
  } finally {
    input({ key: "back", action: "short" });
    initialSettings.resolve(Response.json({ version: 1, values: {} }));
    drawGate.resolve();
    stalledPoll.resolve(Response.json(snapshot));
    await Promise.race([unbound.promise, Bun.sleep(50)]);
    firmware.__BUSY_ADDR__ = original.addr;
    firmware.listen = original.listen;
    restoreFetch();
    globalThis.setInterval = original.interval;
    Date.now = original.now;
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});
