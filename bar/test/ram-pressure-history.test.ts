import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import schema from "../src/appmeta/settings.json";
import { DEMO_CATALOGUE, DEMO_RAM_TOTAL } from "../src/demo";
import { MAX_IDS, MEMORY_PRESSURE_LEVEL, MEMORY_SWAP_USED, pageMetricIds, SampleWindow } from "../src/samples";
import { normalizeSettings, RAM_PRESSURE_HISTORY, rotationPages } from "../src/settings";
import type { Layout, Page } from "../src/settings";
import { renderTiles } from "../src/tiles";
import { snapshot } from "./feed";

const cols = ["cpu", "gpu", "mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL, MEMORY_SWAP_USED];
const layoutSlots = {
  full: [RAM_PRESSURE_HISTORY],
  split: ["cpu", RAM_PRESSURE_HISTORY],
  three: ["cpu", "gpu", RAM_PRESSURE_HISTORY],
  four: ["cpu", "gpu", "ram", RAM_PRESSURE_HISTORY],
} as const satisfies Record<Exclude<Layout, "grid">, Page["slots"]>;

function frame(
  levels: readonly (number | null)[], swap: number | null = 0,
  used: readonly (number | null)[] = levels.map(() => 0.5), now = 0,
) {
  const window = new SampleWindow();
  window.acceptCatalogue(DEMO_CATALOGUE);
  window.configure(cols);
  const rows = levels.map((level, i) => [
    i + 1, 0.27, 0.16, used[i] === null ? null : used[i] * DEMO_RAM_TOTAL, 0.63, level, swap,
  ]);
  expect(window.accept(snapshot(1, rows.length, cols, rows.at(-1)!.slice(1), rows), 0)).toBe(true);
  return window.frame(now);
}

function readXpm(tile: XpmBitmapElement) {
  const [, geometry, ...lines] = tile.data.split("\n");
  const [width, height, count] = geometry.split(" ").map(Number);
  const palette = new Map(lines.slice(0, count).map((line) => [line[0], line.slice(4)]));
  return { width, height, count, palette, rows: lines.slice(count) };
}

function capture(tiles: XpmBitmapElement[]): Buffer {
  const width = 72;
  const height = 16;
  const pixels = Buffer.alloc(width * height * 3);
  for (const tile of tiles) {
    const xpm = readXpm(tile);
    for (const [y, row] of xpm.rows.entries()) {
      for (const [x, key] of [...row].entries()) {
        const rgb = Number.parseInt(xpm.palette.get(key)!.slice(1), 16);
        pixels.writeUIntBE(rgb, ((tile.y + y) * width + tile.x + x) * 3, 3);
      }
    }
  }
  return Buffer.concat([Buffer.from("P6\n72 16\n255\n"), pixels]);
}

test("RAM pressure history is selected per slot and survives regrouping", () => {
  const settings = normalizeSettings({
    page_1: { slot_2: "ram", slot_3: RAM_PRESSURE_HISTORY }, rotation: { mode: "pairs" },
  });
  expect(settings.pages[0].slots).toEqual(["cpu", "ram", RAM_PRESSURE_HISTORY]);
  expect(rotationPages(settings).flatMap((page) => page.slots)).toContain(RAM_PRESSURE_HISTORY);
  expect(normalizeSettings().pages[0].slots).toEqual(["cpu", "gpu", "ram"]);
  expect(normalizeSettings({ page_1: { slot_3: RAM_PRESSURE_HISTORY }, ram: { source: "pressure" } })
    .pages[0].slots[2]).toBe("pressure");
  expect(normalizeSettings({ page_1: { slot_3: RAM_PRESSURE_HISTORY }, ram: { show: false } })
    .pages[0].slots[2]).toBeNull();
  for (const group of Object.values(schema.fields)) {
    for (const option of Object.values(group.fields)) {
      if ("options" in option && option.label.startsWith("Slot")) {
        expect(option.options.some(({ value }) => value === RAM_PRESSURE_HISTORY)).toBe(true);
      }
    }
  }
});

test("RAM pressure history projects optional swap only when a graph uses it", () => {
  const window = new SampleWindow();
  window.acceptCatalogue(DEMO_CATALOGUE);
  const page: Page = { layout: "three", slots: [RAM_PRESSURE_HISTORY] };
  expect(pageMetricIds([page], window.metrics)).toEqual(["mem.used", MEMORY_PRESSURE_LEVEL, MEMORY_SWAP_USED]);
  window.acceptCatalogue({ ...DEMO_CATALOGUE, metrics: DEMO_CATALOGUE.metrics.filter(({ id }) => id !== MEMORY_SWAP_USED) });
  expect(pageMetricIds([page], window.metrics)).toEqual(["mem.used", MEMORY_PRESSURE_LEVEL]);
  window.acceptCatalogue(DEMO_CATALOGUE);
  expect(pageMetricIds([{ layout: "grid", slots: page.slots }], window.metrics))
    .toEqual(["mem.used", MEMORY_PRESSURE_LEVEL]);
  expect(pageMetricIds([{ layout: "full", slots: ["ram"] }], window.metrics))
    .toEqual(["mem.used", MEMORY_PRESSURE_LEVEL]);
  window.acceptCatalogue({ ...DEMO_CATALOGUE, metrics: [
    ...DEMO_CATALOGUE.metrics,
    ...Array.from({ length: MAX_IDS }, (_, i) => ({
      id: "extra." + i, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": 20 + i },
    })),
  ] });
  const busyPage: Page = { layout: "split", slots: [RAM_PRESSURE_HISTORY, "cores"] };
  expect(pageMetricIds([busyPage], window.metrics))
    .toEqual(pageMetricIds([{ ...busyPage, slots: ["ram", "cores"] }], window.metrics));
});

test("RAM pressure history colors each sample and leaves missing memory as a gap", () => {
  const samples = frame([1, 2, 4, null, 2], 0, [0.5, 0.5, 0.5, 0.5, null]);
  const [tile] = renderTiles(samples, { layout: "three", slots: [RAM_PRESSURE_HISTORY] });
  const { palette, rows, count } = readXpm(tile);
  expect([...rows[11].slice(-5)].map((key) => palette.get(key)))
    .toEqual(["#3DDC84", "#FFB000", "#FF3B30", "#96969E", "#000000"]);
  expect(rows[5].slice(-5)).toBe("..-.-");
  expect(count).toBeLessThanOrEqual(32);
  expect(palette.size).toBe(count);
});

test("RAM pressure history cue is legible at zero use with identical custom colors", () => {
  const page: Page = { layout: "four", slots: [RAM_PRESSURE_HISTORY] };
  const { widgets } = normalizeSettings({ ram: { low: "#3DDC84", mid: "#3DDC84", high: "#3DDC84" } });
  for (const [state, expected] of [[1, "....-"], [2, "..-.-"], [4, "-.-.-"], [3, "....."], [null, "....."]] as const) {
    const [tile] = renderTiles(frame([state], 0, [0]), page, widgets);
    expect(readXpm(tile).rows[5].slice(-5)).toBe(expected);
  }
  const fresh = frame([4], 1024, [0]);
  const stale = frame([4], 1024, [0], 3_000);
  expect(readXpm(renderTiles(fresh, page)[0]).rows[5]).toStartWith(".--");
  expect(readXpm(renderTiles(stale, page)[0]).rows[5]).toBe("...............");
});

test("RAM pressure history replaces only the oldest columns with the swap glyph and clears it", () => {
  const page: Page = { layout: "full", slots: [RAM_PRESSURE_HISTORY] };
  const levels = Array.from({ length: 72 }, () => 2);
  const used = levels.map(() => 1);
  const [clear] = renderTiles(frame(levels, 0, used), page, undefined, { demo: true });
  const [positive] = renderTiles(frame(levels, 1024, used), page, undefined, { demo: true });
  const [missing] = renderTiles(frame(levels, null, used), page, undefined, { demo: true });
  expect(missing.data).toBe(clear.data);
  const rows = readXpm(positive).rows;
  expect(rows.slice(5, 10).map((row) => row.slice(0, 3))).toEqual([".--", "-..", ".-.", "..-", "--."]);
  expect(rows.map((row) => row.slice(3))).toEqual(readXpm(clear).rows.map((row) => row.slice(3)));
  expect(rows.slice(10)).toEqual(readXpm(clear).rows.slice(10));
});

test("RAM pressure history uses the usual grid meter and Alternate pressure tile", () => {
  const samples = frame([2], 1024);
  const grid: Page = { layout: "grid", slots: [RAM_PRESSURE_HISTORY] };
  expect(renderTiles(samples, grid)).toEqual(renderTiles(samples, { ...grid, slots: ["ram"] }));
  const { widgets } = normalizeSettings({ ram: { source: "alternate" } });
  const page: Page = { layout: "three", slots: [RAM_PRESSURE_HISTORY] };
  expect(renderTiles(samples, page, widgets, { alternateRamPressure: true }))
    .toEqual(renderTiles(samples, { ...page, slots: ["pressure"] }, widgets));
});

test("RAM pressure history renders every graph width and capture state", async () => {
  const scenario = [
    ["normal", [1, 1, 1], 0, 1],
    ["warning", [1, 1, 2], 0, 2],
    ["critical", [1, 2, 4], 0, 3],
    ["swap", [1, 2, 4], 1024, 3],
  ] as const;
  const output = process.env.BUSYMON_RAM_CAPTURE_DIR;
  for (const [layout, slots] of Object.entries(layoutSlots)) {
    const page: Page = { layout: layout as Page["layout"], slots };
    for (const [label, bands, swap, marks] of scenario) {
      const levels = Array.from({ length: 72 }, (_, i) => bands[i < 62 ? 0 : i < 67 ? 1 : 2]);
      const values = levels.map((_, i) => 0.55 + 0.16 * Math.sin(i * 0.13) + 0.06 * Math.sin(i * 0.47));
      const tiles = renderTiles(frame(levels, swap, values), page, undefined, { demo: true });
      const xpm = readXpm(tiles.at(-1)!);
      expect(xpm.rows[5].slice(-5).replaceAll(".", "")).toBe("-".repeat(marks));
      expect(xpm.rows[5].slice(0, 3)).toBe(swap > 0 ? ".--" : "...");
      if (output) await Bun.write(output + "/" + layout + "-" + label + ".ppm", capture(tiles));
    }
  }
});

test("DEMO keeps different histories visible in the first four-column pressure tile", async () => {
  const page: Page = { layout: "four", slots: [RAM_PRESSURE_HISTORY, "cpu", "gpu", "power"] };
  const render = (previousLevel: number, demo = true) => renderTiles(
    frame([...Array<number>(14).fill(previousLevel), 2], 0, Array<number>(15).fill(0.63)),
    page, undefined, { demo },
  );
  const normal = render(1);
  const critical = render(4);
  const live = render(1, false);
  const demoTile = readXpm(normal[0]);
  expect(capture(normal).equals(capture(live))).toBe(false);
  expect(demoTile.palette.get("*")).toBe("#FFB000");
  expect(demoTile.rows[0]).toBe("..**...*.*.**.*");
  expect(demoTile.rows.slice(5)).toEqual(readXpm(live[0]).rows.slice(5));
  expect(normal.slice(1)).toEqual(live.slice(1));
  expect(capture(normal).equals(capture(critical))).toBe(false);
  expect(demoTile.rows.slice(0, 6)).toEqual(readXpm(critical[0]).rows.slice(0, 6));
  const output = process.env.BUSYMON_RAM_CAPTURE_DIR;
  if (output) {
    await Bun.write(output + "/four-first-demo-normal.ppm", capture(normal));
    await Bun.write(output + "/four-first-demo-critical.ppm", capture(critical));
    await Bun.write(output + "/four-first-live-normal.ppm", capture(live));
  }
});
