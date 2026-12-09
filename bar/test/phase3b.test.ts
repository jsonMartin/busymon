import { expect, test } from "bun:test";
import { CATALOGUE, MAX_IDS, SampleWindow, pageMetricIds, widgetSource } from "../src/samples";
import { renderTiles } from "../src/tiles";
import { catalogue, snapshot, windowFor } from "./feed";

test("the page union requests both fallback sources once, independently of page and slot order", () => {
  const a = pageMetricIds([
    { layout: "split", slots: ["gpu", "disk"] },
    { layout: "split", slots: ["power", "disk"] },
  ]);
  expect(a).toEqual(["gpu", "power.sys", "power.chip", "disk.0.r", "disk.0.w", "disk.r", "disk.w"]);
  expect(pageMetricIds([{ layout: "three", slots: ["disk", "power", "gpu"] }])).toEqual(a);

  const cache = new SampleWindow();
  const many = Array.from({ length: MAX_IDS + 2 }, (_, i) => `cpu.${i}`);
  cache.configure(many);
  cache.acceptCatalogue(catalogue(1, many));
  expect(new URL(cache.url()).searchParams.get("m")?.split(",")).toEqual(many.slice(0, 48));
});

test("a one-second disk reset stays on SSD with dashes, then an extended outage uses aggregate history", () => {
  const ids = ["disk.0.r", "disk.0.w", "disk.r", "disk.w", "power.sys", "power.chip"];
  const cache = windowFor(ids);
  const normal = [81_000_000, 48_000_000, 10_000_000, 14_000_000, 202, 145];
  const reset = [null, null, 120_000_000, 80_000_000, null, 141];
  cache.accept(snapshot(1, 1, ids, normal, [[1, ...normal]]), 0);
  cache.accept(snapshot(1, 2, ids, reset, [[2, ...reset]]), 1000);
  const duringReset = cache.frame(1000);
  expect(widgetSource(duringReset, "disk")?.label).toBe("SSD");
  expect(widgetSource(duringReset, "power")?.label).toBe("PWR");
  const [tile] = renderTiles(duringReset, { layout: "full", slots: ["disk"] });
  expect(tile.data.split("\n").at(-14)?.match(/-----/g)).toHaveLength(2);
  expect(tile.data.split("\n").slice(-10).every((pixels) => pixels.at(-1) === ".")).toBe(true);

  cache.accept(snapshot(1, 3, ids, reset, [[3, ...reset]]), 2000);
  expect(widgetSource(cache.frame(2999), "disk")?.ids).toEqual(["disk.0.r", "disk.0.w"]);
  cache.accept(snapshot(1, 4, ids, reset, [[4, ...reset]]), 3000);
  const fallback = cache.frame(3000);
  expect(widgetSource(fallback, "disk")?.ids).toEqual(["disk.r", "disk.w"]);
  expect(widgetSource(fallback, "power")?.label).toBe("CHIP");
  expect(fallback.history.at(-4)?.slice(3, 5)).toEqual([10_000_000, 14_000_000]);
  const stalled = cache.frame(6000);
  expect(widgetSource(stalled, "disk")?.label).toBe("DISK I/O");
  expect(widgetSource(stalled, "power")?.label).toBe("CHIP");
  const [staleTile] = renderTiles(stalled, { layout: "full", slots: ["disk"] });
  const stalePixels = staleTile.data.split("\n").slice(-16);
  expect(stalePixels[2].match(/-----/g)).toHaveLength(2);
  expect(stalePixels.slice(6).some((row) => /[^.]/.test(row))).toBe(true);

  const unavailable = ids.map(() => null);
  cache.accept(snapshot(1, 7, ids, unavailable, [[7, ...unavailable]]), 6000);
  expect(widgetSource(cache.frame(6000), "disk")).toBeUndefined();
  expect(widgetSource(cache.frame(6000), "power")).toBeUndefined();
});

test("after is scoped to a single ID list and projection, and a new epoch requires the catalogue", () => {
  const ids = ["cpu", "gpu"];
  const cache = windowFor(ids);
  cache.accept(snapshot(1, 1, ids, [0.2, 0.3], [[1, 0.2, 0.3]]), 0);
  expect(cache.url()).toEndWith("&after=1");
  cache.configure(["gpu", "cpu"]);
  expect(cache.url()).toEndWith("m=gpu,cpu");
  expect(cache.frame(0).current).toBeUndefined();
  cache.accept(snapshot(1, 2, ["gpu", "cpu"], [0.5, 0.2], [[2, 0.5, 0.2]]), 1000);
  expect(cache.url()).toEndWith("&after=2");
  const change = { ...snapshot(1, 3, ["cpu"], [0.2], [[3, 0.2]]), missing: ["gpu"] };
  expect(cache.accept(change, 2000)).toBe(false);
  expect(cache.url()).toEndWith("m=gpu,cpu");
  expect(cache.accept(change, 2000)).toBe(true);
  expect(cache.accept({ ...change, epoch: 2 }, 3000)).toBe(false);
  expect(cache.url()).toBe(CATALOGUE);
  cache.acceptCatalogue(catalogue(2, ids));
  expect(cache.url()).toEndWith("m=gpu,cpu");
});

test("an empty selection keeps polling the catalogue and step 5 can have age before the first bucket", () => {
  const cache = new SampleWindow();
  cache.acceptCatalogue(catalogue(1, ["cpu"]));
  expect(cache.url()).toBe(CATALOGUE);
  cache.configure(["gpu"]);
  expect(cache.url()).toBe(CATALOGUE);
  cache.acceptCatalogue(catalogue(2, ["cpu", "gpu"]));
  expect(cache.url()).toEndWith("m=gpu");
  cache.configure([]);
  expect(cache.url()).toBe(CATALOGUE);
  const five = windowFor(["cpu"], 2, undefined, 5);
  expect(five.accept(snapshot(2, 0, ["cpu"], [0.3], [], 125, 5), 0)).toBe(true);
  expect(five.frame(0).current).toEqual([0.3]);
  expect(five.frame(0).history.every((row) => row === undefined)).toBe(true);
});

test("malformed incremental replies preserve the last good frame and cursor for a retry", () => {
  const ids = ["cpu", "gpu"];
  const cache = windowFor(ids);
  cache.accept(snapshot(1, 1, ids, [0.1, 0.9], [[1, 0.1, 0.9]]), 1000);
  const before = cache.frame(2000);
  const next = snapshot(1, 3, ids, [0.3, 0.7], [[2, 0.2, 0.8], [3, 0.3, 0.7]]);
  expect(() => cache.accept({ ...next, cols: ["gpu", "cpu"] }, 2000)).toThrow("Invalid sample projection");
  expect(() => cache.accept({ ...next, rows: [next.rows[0], next.rows[0]] }, 2000)).toThrow("Invalid sample row position");
  expect(cache.url()).toEndWith("&after=1");
  expect(cache.sampleTime).toBe(1000);
  expect(cache.frame(2000)).toEqual(before);

  expect(cache.accept(next, 3000)).toBe(true);
  expect(cache.url()).toEndWith("&after=3");
  expect(cache.frame(3000).history.slice(-3)).toEqual([[1, 0.1, 0.9], ...next.rows]);
});

test("stale five-second history adds one gap per bucket while the current reading expires immediately", () => {
  const cache = windowFor(["cpu"], 1, undefined, 5);
  cache.accept(snapshot(1, 1, ["cpu"], [0.9], [[1, 0.4]], 500, 5), 1000);
  const fresh = cache.frame(3499);
  expect(fresh.current).toEqual([0.9]);
  expect(fresh.history.at(-1)).toEqual([1, 0.4]);
  const stale = cache.frame(3500);
  expect(stale.current).toBeUndefined();
  expect(stale.history.slice(-2)).toEqual([[1, 0.4], undefined]);
  expect(cache.frame(8499).history.slice(-2)).toEqual([[1, 0.4], undefined]);
  expect(cache.frame(8500).history.slice(-3)).toEqual([[1, 0.4], undefined, undefined]);
});
