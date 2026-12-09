import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import fixture from "./fixtures/synthetic-feed.json";
import schema from "../src/appmeta/settings.json";
import { DEMO_CATALOGUE, DEMO_COLS, demoBody } from "../src/demo";
import { CATALOGUE, MAX_IDS, SampleWindow, pageMetricIds } from "../src/samples";
import { LAYOUT_SLOTS, normalizeSettings } from "../src/settings";
import type { Layout, Page, Widget } from "../src/settings";
import { renderTiles } from "../src/tiles";
import { catalogue, project, snapshot } from "./feed";

const approved = {
  pressure: "b3b89000e89f8936d3f89b9a3feb232c062bfb01ed0786abac4c7f9d33f22682",
  power_split: "640eebc784fa1a2a14f587860f00a0527fd0d7bbd1536cdf887b591e323beef8",
} as const;
const approvedGraphs = {
  fans: "d866bf1421e1723e988040d249db342711d09daab02a969c5ed9602c3334b8be",
  cores: "9e3ca3158cdf243e375cb7d486796270248a93639ec6a61197f0f2899f333225",
} as const;
const approvedWidgets = normalizeSettings({ cores: { mode: "thresholds", t1: 50, t2: 80 } }).widgets;

function readXpm(tile: XpmBitmapElement) {
  const [, geometry, ...lines] = tile.data.split("\n");
  const [width, height, colors] = geometry.split(" ").map(Number);
  const palette = new Map(lines.slice(0, colors).map((line) => [line[0], line.slice(4)]));
  return { width, height, palette, rows: lines.slice(colors) };
}

function tilePixels(tile: XpmBitmapElement, top = 0) {
  const { width, height, palette, rows } = readXpm(tile);
  expect(rows).toHaveLength(height);
  const rgb = rows.slice(top).map((row) => {
    expect(row).toHaveLength(width);
    return [...row].map((pixel) => {
      const color = palette.get(pixel);
      if (!color) throw new Error(`Unmapped XPM pixel ${pixel}`);
      return color.slice(1);
    }).join("");
  }).join("");
  return { width, height, hash: Bun.CryptoHasher.hash("sha256", Buffer.from(rgb, "hex"), "hex") };
}

function frameFor(page: Page, catalogue = fixture.catalogue,
  feed: typeof fixture.full & { power_scale?: unknown } = fixture.full) {
  const samples = new SampleWindow();
  samples.acceptCatalogue(catalogue);
  samples.configure(pageMetricIds([page], samples.metrics));
  samples.accept(project(feed, new URL(samples.url())), 0);
  return samples.frame(0);
}

for (const widget of ["pressure", "fans", "cores", "power_split"] as const) {
  test(`${widget} matches the approved full-width ${widget === "fans" || widget === "cores" ? "graph" : "tile"} and can be selected in all page slots`, () => {
    const page: Page = { layout: "full", slots: [widget] };
    const [tile] = renderTiles(frameFor(page), page, approvedWidgets);
    const numbered = widget === "fans" || widget === "cores";
    expect(tilePixels(tile, numbered ? 5 : 0)).toEqual({
      width: 72, height: 16, hash: numbered ? approvedGraphs[widget] : approved[widget],
    });

    for (const group of Object.values(schema.fields)) {
      if (!("slot_1" in group.fields)) continue;
      for (const option of Object.values(group.fields)) {
        if (!option.label.startsWith("Slot") || !("options" in option)) continue;
        expect(option.options.some((choice) => choice.value === widget)).toBe(true);
      }
    }
  });
}

test("fixed series and fan slots have priority over the per-core budget", () => {
  const samples = new SampleWindow();
  samples.acceptCatalogue({ ...fixture.catalogue, metrics: [
    ...fixture.catalogue.metrics.filter((metric) => !metric.attrs || !("cpu.logical_number" in metric.attrs)),
    ...Array.from({ length: 64 }, (_, index) => ({
      id: `logical.${index}`, unit: "1", name: "system.cpu.utilization", attrs: { "cpu.logical_number": index },
    })),
  ] });
  const pages: Page[] = [
    { layout: "full", slots: ["cores"] },
    { layout: "full", slots: ["fans"] },
    { layout: "four", slots: ["cpu", "gpu", "ram", "power"] },
    { layout: "four", slots: ["disk", "temp", "net", "pressure"] },
    { layout: "full", slots: ["power_split"] },
  ];
  const ids = pageMetricIds(pages, samples.metrics);
  expect(ids).toHaveLength(MAX_IDS);
  expect(ids.filter((id) => id === "power.sys")).toHaveLength(1);
  expect(ids.slice(14, 19)).toEqual(["power.cpu", "power.gpu", "power.ane", "fan.0", "fan.1"]);
  expect(ids.slice(19)).toEqual(Array.from({ length: 29 }, (_, index) => `logical.${index}`));
  expect(pageMetricIds([{ layout: "four", slots: ["cores"] }], samples.metrics)).toHaveLength(MAX_IDS);

  const withoutPressure = pages.map((page) => ({ ...page, slots: page.slots.filter((widget) => widget !== "pressure") }));
  expect(pageMetricIds(withoutPressure, samples.metrics, "alternate")).toEqual(ids);
  expect(pageMetricIds(withoutPressure, samples.metrics)).not.toContain("mem.pressure");
  expect(pageMetricIds([{ layout: "full", slots: ["cores"] }], samples.metrics, "alternate")).not.toContain("mem.pressure");
});

test("each compact core width preserves a pegged core at the end of a 30-core catalogue", () => {
  const metrics = Array.from({ length: 30 }, (_, index) => ({
    id: `cpu.${index}`, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": index },
  }));
  const catalogue = { ...fixture.catalogue, metrics };
  const feed = { ...fixture.full, cols: metrics.map(({ id }) => id),
    cur: metrics.map((_, index) => index === 29 ? 1 : 0.1), rows: [] };
  for (const [layout, bars] of [["split", 17], ["three", 11], ["four", 7]] as const) {
    const page: Page = { layout, slots: ["cores"] };
    const frame = frameFor(page, catalogue, feed);
    expect([...frame.columns.keys()]).toEqual(feed.cols);
    const [tile] = renderTiles(frame, page);
    const rows = tile.data.split("\n").slice(-16);
    expect(rows[1]).toStartWith("l.....l.l.l"); // Second row of C30.
    if (layout === "split") expect(rows[0]).toEndWith(".R..RRR.RRR.R.."); // 100%.
    else expect(rows[0]).toBe(".ll.lll.lll".padEnd(rows[0].length, "."));
    expect(rows[6]).toBe(".".repeat(rows[6].length - 1) + "R");
    expect(rows[15].match(/[^.]+/g)).toEqual([...Array(bars - 1).fill("G"), "r"]);
    expect(rows[15]).toStartWith("G");
    expect(rows[15]).toEndWith("r");
  }
  const tied = { ...feed, cur: metrics.map((_, index) => index >= 28 ? 0.99 : 0.1) };
  const three: Page = { layout: "three", slots: ["cores"] };
  const [tiedTile] = renderTiles(frameFor(three, catalogue, tied), three);
  expect(tiedTile.data.split("\n").slice(-16)[1]).toBe("l.....l.l.l....R.R.R.R"); // C29 99.
  const full: Page = { layout: "full", slots: ["cores"] };
  const [fullTile] = renderTiles(frameFor(full, catalogue, feed), full);
  const fullRows = fullTile.data.split("\n").slice(-16);
  expect(fullRows[0]).toStartWith(".ll.ll..l.l"); // CPU.
  expect(fullRows[1]).toEndWith("-.....-.-.-....RR..R.R.R.R...R"); // C30 100%.
  const [missing] = renderTiles(frameFor(three, catalogue, { ...feed, cur: metrics.map(() => null) }), three);
  expect(missing.data.split("\n").slice(-16)[2]).toEndWith("-----");
});

test("the busiest core percentage uses the same color as its bar tip", () => {
  const cols = ["core.0", "core.1"];
  const metrics = cols.map((id, index) => ({
    id, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": index },
  }));
  const page: Page = { layout: "full", slots: ["cores"] };
  for (const [value, coreSettings, color] of [
    [0.29, {}, "#3DDC84"], [0.40, {}, "#B9CA5B"], [0.50, {}, "#FFB000"], [0.85, {}, "#FF3B30"],
    [0.60, { mode: "thresholds", t1: 40, t2: 60, high: "#789ABC" }, "#789ABC"],
    [0.60, { mode: "fixed", fixed: "#123456" }, "#123456"],
  ] as const) {
    const frame = frameFor(page, { ...fixture.catalogue, metrics }, { ...fixture.full, cols, cur: [0.1, value], rows: [] });
    const { widgets } = normalizeSettings({ cores: coreSettings });
    const { palette, rows } = readXpm(renderTiles(frame, page, widgets)[0]);
    expect(palette.get(rows[0][51])).toBe("#EBEBEB"); // C2.
    expect(palette.get(rows[0][61])).toBe(color); // First digit of the percentage.
    const tip = rows.slice(5).map((row) => row[36]).find((pixel) => pixel !== ".")!;
    expect(palette.get(tip)).toBe(color);
  }
});

test("fan thresholds use the same ramp and unrated fans still draw", () => {
  const page: Page = { layout: "full", slots: ["fans"] };
  const { widgets } = normalizeSettings({ fans: { mode: "thresholds" } });
  const [tile] = renderTiles(frameFor(page), page, widgets);
  const header = tile.data.split("\n").slice(-16)[2];
  expect(header.slice(0, 35)).toContain("F");
  expect(header.slice(37)).toContain("F");
  const firstRow = tile.data.split("\n").slice(-16)[0];
  expect(firstRow.slice(0, 35)).toBe("lll..l..ll...l.".padEnd(20, ".") + "FFF.FFF.F.F.FFF"); // FAN1 2342.
  expect(firstRow.slice(37)).toBe("lll..l..ll..lll".padEnd(20, ".") + "FFF.FFF.FFF.FFF"); // FAN2 2352.

  const catalogue = { ...fixture.catalogue, metrics: fixture.catalogue.metrics.map((metric) =>
    metric.id === "fan.0" ? { ...metric, max: undefined } : metric) };
  const feed = { ...fixture.full, cur: fixture.full.cur.map((value, index) =>
    fixture.full.cols[index] === "fan.1" ? null : value) };
  const [partial] = renderTiles(frameFor(page, catalogue, feed), page, widgets);
  const rows = partial.data.split("\n").slice(-16);
  expect(rows[2]).toEndWith("-----");
  expect(rows[15].slice(0, 35)).toContain("f");
});

test("full-width fans shorten only the label whose RPM needs the space", () => {
  const page: Page = { layout: "full", slots: ["fans"] };
  const metrics = fixture.catalogue.metrics.map((metric) => metric.id === "fan.0"
    ? { ...metric, attrs: { ...metric.attrs, "hw.id": "fan100" } } : metric);
  const catalogue = { ...fixture.catalogue, metrics };
  const [longRpm] = renderTiles(frameFor(page, catalogue), page);
  const [firstRow] = readXpm(longRpm).rows;
  expect(firstRow.slice(0, 35)).toBe("lll..l..lll..l.".padEnd(20, ".") + "BBB.BBB.B.B.BBB"); // F101 2342.
  expect(firstRow.slice(37)).toStartWith("lll..l..ll..lll"); // FAN2.
  const feed = { ...fixture.full, cur: fixture.full.cur.map((value, index) =>
    fixture.full.cols[index] === "fan.0" ? 842 : value) };
  const [shortRpm] = renderTiles(frameFor(page, catalogue, feed), page);
  expect(readXpm(shortRpm).rows[0].slice(0, 35))
    .toBe("lll..l..ll...l..lll..l.." + "BBB.B.B.BBB"); // FAN101 842.
});

test("compact fan readings and graph samples follow the fastest fan", () => {
  const metrics = Array.from({ length: 3 }, (_, index) => ({
    id: `fan.${index}`, name: "hw.fan.speed", unit: "rpm", max: 5000, attrs: { "hw.id": `fan${index}` },
  }));
  const catalogue = { ...fixture.catalogue, metrics };
  const cols = metrics.map(({ id }) => id);
  const last = fixture.full.last;
  const feed = { ...fixture.full, cols, cur: [1200, 2342, 1800], rows: [
    [last - 2, 1000, 2000, 5000], [last - 1, 4000, 2000, 3000], [last, 1000, 2500, 2000],
  ] };
  for (const layout of ["split", "three", "four"] as const) {
    const page: Page = { layout, slots: ["fans"] };
    const frame = frameFor(page, catalogue, feed);
    expect([...frame.columns.keys()]).toEqual(cols);
    const [tile] = renderTiles(frame, page);
    const rows = tile.data.split("\n").slice(-16);
    expect(rows[0]).toStartWith("lll.lll."); // F2.
    const reading = { split: "BBB.BBB.B.B.BBB", three: "BBB...BBB.B.B", four: "BBB.B.B" };
    expect(rows[0]).toEndWith(reading[layout]); // 2342, 2.3K or 2K.
    expect(rows[6]).toEndWith("B..");
    expect(rows[8]).toEndWith("bB.");
    expect(rows[11]).toEndWith("bbB");
  }
});

test("compact power split labels the leading part and spans the tile with four equal graphs", () => {
  const high = { ...fixture.full, cur: fixture.full.cur.map((value, index) =>
    fixture.full.cols[index] === "power.gpu" ? 100 : value) };
  const missing = { ...fixture.full, cur: fixture.full.cur.map((value, index) =>
    ["power.cpu", "power.gpu", "power.ane"].includes(fixture.full.cols[index]) ? null : value) };
  for (const [layout, width] of [["split", 8], ["three", 4], ["four", 3]] as const) {
    const page: Page = { layout, slots: ["power_split"] };
    const [tile] = renderTiles(frameFor(page), page);
    const rows = tile.data.split("\n").slice(-16);
    expect(rows[0]).toStartWith(layout === "split" ? ".TT.TT..T.T" : ".TT."); // GPU or G.
    expect(rows[0]).toEndWith("T.T.TTT.T.T"); // 46W.
    expect(rows[15].match(/[^.]+/g)?.map((run) => run.length)).toEqual(Array(4).fill(width));
    expect(rows[15][0]).not.toBe(".");
    expect(rows[15].at(-1)).not.toBe(".");
    const [highTile] = renderTiles(frameFor(page, fixture.catalogue, high), page);
    expect(highTile.data.split("\n").slice(-16)[0]).toEndWith(layout === "four" ? ".T..TTT.TTT" : ".T..TTT.TTT.T.T");
    const [missingTile] = renderTiles(frameFor(page, fixture.catalogue, missing), page);
    const missingRows = missingTile.data.split("\n").slice(-16);
    expect(missingRows[0]).toBe("l.l".padEnd(missingRows[0].length, "."));
    expect(missingRows[2]).toEndWith("-----");
  }
});

test("power split keeps each series color when saved modes change the readings", () => {
  const cols = ["power.cpu", "power.gpu", "power.ane", "power.sys"];
  const cur = [60, 30, 12, 1];
  const feed = { ...fixture.full, cols, cur, rows: [[fixture.full.last, ...cur]] };
  const series = ["#C77DFF", "#5AC8FA", "#3DDC84", "#FFB000"];
  expect(schema.fields.power_split.fields.mode.options.map(({ value }) => value)).toEqual(["per_part", "fixed", "thresholds"]);
  for (const [mode, expected] of [
    [undefined, series], ["per_part", series], ["fixed", Array(4).fill("#234567")],
    ["thresholds", ["#789ABC", "#456789", "#123456", "#123456"]],
  ] as const) {
    const { widgets } = normalizeSettings({ power_split: {
      mode, fixed: "#234567", low: "#123456", mid: "#456789", high: "#789ABC",
    } });
    expect(widgets.power_split.mode).toBe(mode ?? "per_part");
    const full: Page = { layout: "full", slots: ["power_split"] };
    const { palette, rows } = readXpm(renderTiles(frameFor(full, fixture.catalogue, feed), full, widgets)[0]);
    for (const [slot, color] of series.entries()) {
      const left = slot * 19;
      const right = left + 14;
      expect(palette.get(rows[1][left])).toBe(color); // C/G/A/P.
      expect(palette.get(rows[4][right])).toBe(expected[slot]);
      const tip = rows.slice(5).map((row) => row[right]).find((pixel) => pixel !== ".")!;
      expect(palette.get(tip)).toBe(color);
    }
    const split: Page = { layout: "split", slots: ["power_split"] };
    const compact = readXpm(renderTiles(frameFor(split, fixture.catalogue, feed), split, widgets)[0]);
    expect(compact.palette.get(compact.rows[1][0])).toBe(series[0]); // CPU.
    expect(compact.palette.get(compact.rows[4][34])).toBe(expected[0]);
  }
});

test("power split leaves P blank when the feed lacks system power", () => {
  const full: Page = { layout: "full", slots: ["power_split"] };
  const { last } = fixture.full;
  const cols = ["power.cpu", "power.gpu", "power.ane", "power.chip", "power.dram"];
  const cur = [60, 30, 12, 120, 15];
  const feed = { ...fixture.full, cols, cur, rows: [[last, ...cur]], power_scale: { source: "table", watts: 200 } };
  const catalogue = { ...fixture.catalogue, metrics: fixture.catalogue.metrics.filter(({ id }) => id !== "power.sys") };
  const frame = frameFor(full, catalogue, feed);
  expect(frame.powerScaleWatts).toBe(150);
  const { rows } = readXpm(renderTiles(frame, full)[0]);
  expect(rows[2]).toEndWith("-----");
  expect(rows.slice(6).every((row) => row.slice(57) === ".".repeat(15))).toBe(true);
});

test("legacy zero system power leaves P blank and keeps its positive neighbors", () => {
  const page: Page = { layout: "full", slots: ["power_split"] };
  const { last } = fixture.full;
  const cols = ["power.cpu", "power.gpu", "power.ane", "power.sys", "power.chip"];
  const cur = [0, 30, 12, 0, 135];
  const feed = {
    ...fixture.full, cols, cur, rows: [
      [last - 3, 0, 30, 12, 45, 135],
      [last - 2, ...cur],
      [last - 1, 0, 30, 12, 90, 135],
      [last, ...cur],
    ],
  };
  const samples = new SampleWindow();
  samples.configure(cols);
  samples.acceptCatalogue(fixture.catalogue);
  expect(samples.accept(feed, 0)).toBe(true);
  const frame = samples.frame(0);
  expect(frame.current).toEqual([0, 30, 12, null, 135]);
  const { rows } = readXpm(renderTiles(frame, page)[0]);
  expect(rows[2]).toEndWith("-----");
  const heightAt = (x: number) => rows.slice(6).filter((row) => row[x] !== ".").length;
  expect([68, 69, 70, 71].map(heightAt)).toEqual([3, 0, 6, 0]);
  expect(heightAt(14)).toBe(1);
});

test("P scales to ten rows and saturates, with fixed component and standalone scales", () => {
  const { last } = fixture.full;
  const cols = ["power.cpu", "power.gpu", "power.ane", "power.sys"];
  const cur = [60, 30, 12, 240];
  const feed = { ...fixture.full, cols, cur, rows: [
    [last - 2, 60, 30, 12, 100], [last - 1, 60, 30, 12, 200], [last, ...cur],
  ] };
  for (const [power_scale, heights] of [
    [undefined, [7, 10, 10]],
    [{ source: "table", watts: 200 }, [5, 10, 10]],
    [{ source: "estimate", watts: 300 }, [3, 7, 8]],
  ] as const) {
    const powerFeed = { ...feed, power_scale };
    for (const [layout, edges] of [
      ["full", [14, 33, 52, 71]], ["split", [7, 16, 25, 34]],
      ["three", [3, 9, 15, 21]], ["four", [2, 6, 10, 14]],
    ] as const) {
      const page: Page = { layout, slots: ["power_split"] };
      const { rows } = readXpm(renderTiles(frameFor(page, fixture.catalogue, powerFeed), page)[0]);
      const heightAt = (x: number) => rows.slice(6).filter((row) => row[x] !== ".").length;
      const [cpu, gpu, ane, system] = edges;
      expect([cpu, gpu, ane].map(heightAt)).toEqual([10, 5, 2]);
      expect([system - 2, system - 1, system].map(heightAt)).toEqual(heights);
    }

    const power: Page = { layout: "full", slots: ["power"] };
    const standalone = readXpm(renderTiles(frameFor(power, fixture.catalogue, powerFeed), power)[0]);
    expect(standalone.rows.slice(6).filter((row) => row[69] !== ".")).toHaveLength(4);
  }
});

test("the first system power response selects a fixed scale for its epoch", () => {
  const samples = new SampleWindow();
  const system = ["power.sys"];
  samples.configure(["cpu"]);
  const metrics = catalogue(1, ["cpu", ...system]);
  samples.acceptCatalogue(metrics);
  const scale = (watts: number) => ({ source: "table", watts });
  expect(samples.accept({ ...snapshot(1, 1, ["cpu"], [0.1], []), power_scale: scale(330) }, 0)).toBe(true);
  samples.configure(system);
  expect(samples.accept({ ...snapshot(1, 1, system, [40], []), power_scale: scale(100) }, 0)).toBe(true);
  expect(samples.frame(0).powerScaleWatts).toBe(100);

  expect(samples.accept({ ...snapshot(1, 2, system, [500], []), power_scale: scale(385) }, 1000)).toBe(true);
  expect(samples.frame(1000).powerScaleWatts).toBe(100);
  samples.acceptCatalogue({ ...metrics, metrics: [...metrics.metrics].reverse() });
  samples.configure(["cpu"]);
  samples.accept(snapshot(1, 2, ["cpu"], [0.2], []), 1000);
  samples.configure([...system, "cpu"]);
  const newProjection = snapshot(1, 2, [...system, "cpu"], [50, 0.2], []);
  expect(samples.accept({ ...newProjection, power_scale: scale(385) }, 1000)).toBe(true);
  expect(samples.frame(1000).powerScaleWatts).toBe(100);

  const nextEpoch = { ...newProjection, epoch: 2, power_scale: scale(385) };
  expect(samples.accept(nextEpoch, 2000)).toBe(false);
  samples.acceptCatalogue({ ...metrics, epoch: 2 });
  expect(samples.accept(nextEpoch, 2000)).toBe(true);
  expect(samples.frame(2000).powerScaleWatts).toBe(385);
});

test("legacy and invalid ceilings select 150 W for the rest of the epoch", () => {
  const cols = ["power.sys"];
  for (const [power_scale, expected] of [
    [undefined, 150], [null, 150], [[], 150], [385, 150],
    [{ source: "peak_hold", watts: 200 }, 150], [{ source: "other", watts: 200 }, 150],
    [{ watts: 200 }, 150], [{ source: "table" }, 150],
    ...[0, -1, 19, 501, NaN, Infinity, "200"].map((watts) => [{ source: "table", watts }, 150] as const),
    [{ source: "estimate", watts: 20 }, 20], [{ source: "table", watts: 500 }, 500],
  ] as const) {
    const samples = new SampleWindow();
    samples.configure(cols);
    samples.acceptCatalogue(catalogue(1, cols));
    expect(samples.accept({ ...snapshot(1, 1, cols, [40], []), power_scale }, 0)).toBe(true);
    expect(samples.frame(0).powerScaleWatts).toBe(expected);
    const updated = { ...snapshot(1, 2, cols, [300], []), power_scale: { source: "table", watts: 385 } };
    expect(samples.accept(updated, 1000)).toBe(true);
    expect(samples.frame(1000).powerScaleWatts).toBe(expected);
  }
});

test("DEMO uses the fixed compatibility ceiling as simulated power changes", () => {
  const samples = new SampleWindow();
  samples.configure(DEMO_COLS);
  samples.acceptCatalogue(DEMO_CATALOGUE);
  const page: Page = { layout: "full", slots: ["power_split"] };
  for (const n of [25, 40]) {
    expect(samples.accept(demoBody(n), n * 1000)).toBe(true);
    const frame = samples.frame(n * 1000);
    expect(frame.powerScaleWatts).toBe(150);
    const watts = frame.current![frame.columns.get("power.sys")!]!;
    const { rows } = readXpm(renderTiles(frame, page, undefined, { demo: true })[0]);
    expect(rows.slice(6).filter((row) => row[71] !== ".")).toHaveLength(Math.max(1, Math.round(watts / 15)));
  }
});

test("multi-series widgets fall back to four columns and fanless machines keep the dash tile", () => {
  const widgets: Widget[] = ["pressure", "fans", "cores", "power_split"];
  const { pages } = normalizeSettings({ page_1: {
    layout: "grid", slot_1: "pressure", slot_2: "fans", slot_3: "cores", slot_4: "power_split",
  } });
  expect(pages[0].layout).toBe("four");
  for (const layout of ["split", "three", "four"] as const satisfies readonly Layout[]) {
    const slots = widgets.slice(0, LAYOUT_SLOTS[layout]);
    const page = { layout, slots };
    const tiles = renderTiles(frameFor(page), page);
    expect(tiles.map(tilePixels).every(({ height }) => height === 16)).toBe(true);
  }
  const fanless = new SampleWindow();
  fanless.acceptCatalogue({ v: 2, epoch: 1, metrics: [] });
  for (const layout of ["full", "split", "three", "four"] as const) {
    const page: Page = { layout, slots: ["fans"] };
    fanless.configure(pageMetricIds([page], fanless.metrics));
    expect(fanless.url()).toBe(CATALOGUE);
    const [tile] = renderTiles(fanless.frame(0), page);
    const rows = tile.data.split("\n").slice(-16);
    expect(rows[0]).toBe("lll".padEnd(rows[0].length, "."));
    expect(rows[2]).toEndWith("-----");
  }
});
