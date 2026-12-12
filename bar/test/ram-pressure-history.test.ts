import { expect, test } from "bun:test";
import type { XpmBitmapElement } from "@busy-app/busy-lib";
import schema from "../src/appmeta/settings.json";
import { DEMO_CATALOGUE, DEMO_COLS, DEMO_RAM_TOTAL, demoBody } from "../src/demo";
import { MAX_IDS, MEMORY_PRESSURE_LEVEL, pageMetricIds, SampleWindow } from "../src/samples";
import { normalizeSettings, RAM_PRESSURE_HISTORY, rotationPages } from "../src/settings";
import type { Layout, Page } from "../src/settings";
import { renderTiles } from "../src/tiles";
import { snapshot } from "./feed";

const SWAP = "mem.swap.used";
const cols = ["cpu", "gpu", "mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL, SWAP];
const layoutSlots = {
  full: [RAM_PRESSURE_HISTORY],
  split: ["cpu", RAM_PRESSURE_HISTORY],
  three: ["cpu", "gpu", RAM_PRESSURE_HISTORY],
  four: ["cpu", "gpu", "ram", RAM_PRESSURE_HISTORY],
} as const satisfies Record<Exclude<Layout, "grid">, Page["slots"]>;

function frame(
  levels: readonly (number | null)[],
  { used = levels.map(() => 0.8), pressure = levels.map(() => 0.35), swap = 0 }:
    { used?: readonly (number | null)[]; pressure?: readonly (number | null)[]; swap?: number } = {},
) {
  const window = new SampleWindow();
  window.acceptCatalogue(DEMO_CATALOGUE);
  window.configure(cols);
  const rows = levels.map((level, i) => [
    i + 1, 0.27, 0.16, used[i] === null ? null : used[i] * DEMO_RAM_TOTAL, pressure[i], level, swap,
  ]);
  expect(window.accept(snapshot(1, rows.length, cols, rows.at(-1)!.slice(1), rows), 0)).toBe(true);
  return window.frame(0);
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
  for (const mode of ["pairs", "single"]) {
    const settings = normalizeSettings({
      page_1: { slot_2: "ram", slot_3: RAM_PRESSURE_HISTORY }, rotation: { mode },
    });
    expect(settings.pages[0].slots).toEqual(["cpu", "ram", RAM_PRESSURE_HISTORY]);
    const slots = rotationPages(settings).flatMap((page) => page.slots);
    expect(slots).toContain("ram");
    expect(slots).toContain(RAM_PRESSURE_HISTORY);
  }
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

test("only graph layouts request the history slot's pressure percentage", () => {
  const window = new SampleWindow();
  window.acceptCatalogue({ ...DEMO_CATALOGUE, metrics: [
    ...DEMO_CATALOGUE.metrics,
    { id: SWAP, name: "system.memory.swap.usage", unit: "By" },
    ...Array.from({ length: MAX_IDS }, (_, i) => ({
      id: "extra." + i, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": 20 + i },
    })),
  ] });
  const slots = [RAM_PRESSURE_HISTORY] as const;
  const ids = ["mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL];
  expect(pageMetricIds([{ layout: "three", slots }], window.metrics)).toEqual(ids);
  expect(pageMetricIds([{ layout: "grid", slots }], window.metrics)).toEqual(["mem.used", MEMORY_PRESSURE_LEVEL]);
  expect(pageMetricIds([{ layout: "full", slots: ["ram"] }], window.metrics)).toEqual(["mem.used", MEMORY_PRESSURE_LEVEL]);
  const busyPage: Page = { layout: "split", slots: [RAM_PRESSURE_HISTORY, "cores"] };
  expect(pageMetricIds([busyPage], window.metrics).slice(0, ids.length)).toEqual(ids);
});

function rgbRows(tile: XpmBitmapElement): string[][] {
  const { palette, rows } = readXpm(tile);
  return rows.map((row) => [...row].map((key) => palette.get(key)!));
}

test("RAM use and pressure have independent heights, with each core following its own sample's level", () => {
  const samples = frame([1, 2, 4, null, 2, null], {
    used: [0.8, 0.8, 0.8, 0.8, 0.2, null], pressure: [0.3, 0.3, 0.3, 0.3, 0.7, null],
  });
  for (const layout of ["full", "split", "three", "four"] as const) {
    const [tile] = renderTiles(samples, { layout, slots: [RAM_PRESSURE_HISTORY] });
    const rows = rgbRows(tile);
    expect(rows[8].slice(-6)).toEqual(["#96969E", "#96969E", "#96969E", "#96969E", "#000000", "#000000"]);
    expect(rows[9].slice(-6)).toEqual(["#4A4A4E", "#4A4A4E", "#4A4A4E", "#4A4A4E", "#FFB000", "#000000"]);
    expect(rows[13].slice(-6)).toEqual(["#3DDC84", "#FFB000", "#FF3B30", "#96969E", "#7F5800", "#000000"]);
    expect(rows[14].slice(-6)).toEqual(["#1E6E42", "#7F5800", "#7F1D18", "#4A4A4E", "#7F5800", "#000000"]);
  }
});

test("a missing RAM or pressure sample leaves only its own layer blank", () => {
  const samples = frame([2, 2], { used: [0.8, null], pressure: [null, 0.3] });
  const [tile] = renderTiles(samples, { layout: "full", slots: [RAM_PRESSURE_HISTORY] });
  const rows = rgbRows(tile);
  expect(rows[8].slice(-2)).toEqual(["#96969E", "#000000"]);
  expect(rows[13].slice(-2)).toEqual(["#4A4A4E", "#FFB000"]);
  expect(rows[15].slice(-2)).toEqual(["#4A4A4E", "#7F5800"]);
});

test("the RAM number always uses the plain RAM tile's color, with or without the corner reading", () => {
  const samples = frame([2]);
  for (const ram of [
    { mode: "thresholds", low: "#00FF00", mid: "#13579B", high: "#FF0000", t1: 40, t2: 90 },
    { mode: "fixed", fixed: "#FF41BC" },
    { mode: "system", mid: "#BBCCDD" },
  ]) {
    for (const corner of [false, true]) {
      const { widgets } = normalizeSettings({ ram: { ...ram, show_narrow_pressure: corner } });
      for (const layout of ["full", "split", "three", "four"] as const) {
        const [history] = renderTiles(samples, { layout, slots: [RAM_PRESSURE_HISTORY] }, widgets);
        const [plain] = renderTiles(samples, { layout, slots: ["ram"] }, widgets);
        const header = rgbRows(history).slice(0, 5);
        const plainHeader = rgbRows(plain).slice(0, 5);
        if (layout === "full") {
          expect(header.map((row) => row.slice(0, 11))).toEqual(plainHeader.map((row) => row.slice(0, 11)));
          expect(header.map((row) => row.slice(15, 26))).toEqual(plainHeader.map((row) => row.slice(-11)));
          expect(header.flat()).toContain("#FFB000");
        } else {
          expect(header).toEqual(plainHeader);
        }
      }
    }
  }
});

test("older RAM settings leave the optional corner reading off", () => {
  expect(schema.fields.ram.fields.show_narrow_pressure).toMatchObject({ type: "boolean", default: false });
  expect(normalizeSettings({ ram: { mode: "fixed" } }).widgets.ram.showNarrowPressure).toBe(false);
  expect(normalizeSettings({ ram: { show_narrow_pressure: true } }).widgets.ram.showNarrowPressure).toBe(true);
  expect(normalizeSettings({ ram: { show_narrow_pressure: "true" } }).widgets.ram.showNarrowPressure).toBe(false);
});

test("the optional corner reading starts at row 11 and matches the RAM header's percent sign", () => {
  const samples = frame([2], { pressure: [0.72] });
  const { widgets } = normalizeSettings({ ram: { show_narrow_pressure: true } });
  const percent = ["#..", "..#", ".#.", "#..", "..#"];
  // Use 72% so the core reaches the dark box's top row before the box is cleared.
  for (const [layout, showPercent, hasUnit] of [
    ["split", false, true], ["three", false, false], ["four", false, false], ["three", true, true],
  ] as const) {
    const page: Page = { layout, slots: [RAM_PRESSURE_HISTORY] };
    const enabled = rgbRows(renderTiles(samples, page, widgets, { showPercent })[0]);
    const disabled = rgbRows(renderTiles(samples, page, undefined, { showPercent })[0]);
    const headerRight = enabled.slice(0, 5).map((row) => row.slice(-3).map((color) => color === "#000000" ? "." : "#").join(""));
    expect(headerRight).toEqual(hasUnit ? percent : ["###", "#.#", "#.#", "#.#", "###"]);
    const digits = ["###.###", "..#...#", ".#..###", ".#..#..", ".#..###"];
    const corner = digits.map((row, i) => hasUnit ? row + "." + percent[i] : row);
    const boxWidth = corner[0].length + 1;
    expect(enabled.slice(0, 10)).toEqual(disabled.slice(0, 10));
    expect(enabled[10].slice(-boxWidth)).toEqual(Array(boxWidth).fill("#000000"));
    expect(enabled.slice(11).map((row) => row.slice(-boxWidth))).toEqual(corner.map((row) =>
      [..."." + row].map((pixel) => pixel === "#" ? "#FFB000" : "#000000")));
    expect(disabled.slice(10).map((row) => row.at(-1))).toEqual(Array(6).fill("#7F5800"));
  }
  const page: Page = { layout: "full", slots: [RAM_PRESSURE_HISTORY] };
  expect(renderTiles(samples, page, widgets)).toEqual(renderTiles(samples, page));
});

test("swap and pressure levels do not introduce an S glyph or dots", () => {
  const page: Page = { layout: "full", slots: [RAM_PRESSURE_HISTORY] };
  const levels = Array<number>(72).fill(4);
  const [tile] = renderTiles(frame(levels, { swap: 1024 }), page);
  expect(tile.data).toBe(renderTiles(frame(levels), page)[0].data);
  expect(readXpm(tile).rows[5]).toBe(".".repeat(72));
  expect(rgbRows(tile)[8]).toEqual(Array(72).fill("#96969E"));
});

test("RAM pressure history uses the usual grid meter and Alternate pressure tile", () => {
  const samples = frame([2]);
  const grid: Page = { layout: "grid", slots: [RAM_PRESSURE_HISTORY] };
  expect(renderTiles(samples, grid)).toEqual(renderTiles(samples, { ...grid, slots: ["ram"] }));
  const { widgets } = normalizeSettings({ ram: { source: "alternate" } });
  const page: Page = { layout: "three", slots: [RAM_PRESSURE_HISTORY] };
  expect(renderTiles(samples, page, widgets, { alternateRamPressure: true }))
    .toEqual(renderTiles(samples, { ...page, slots: ["pressure"] }, widgets));
});

test("RAM pressure history fits the XPM palette at every width, color mode, and DEMO and live mode", async () => {
  const output = process.env.BUSYMON_RAM_CAPTURE_DIR;
  for (const [state, position] of [["normal", 90], ["warning", 105], ["critical", 112]] as const) {
    const window = new SampleWindow();
    window.acceptCatalogue(DEMO_CATALOGUE);
    window.configure(DEMO_COLS);
    expect(window.accept(demoBody(position, 72), 0)).toBe(true);
    for (const [layout, slots] of Object.entries(layoutSlots)) {
      const page: Page = { layout: layout as Page["layout"], slots };
      for (const [showNarrowPressure, mode] of [false, true].flatMap((on) =>
        ["usage", "thresholds", "fixed", "system"].map((m) => [on, m] as const))) {
        const { widgets } = normalizeSettings({ ram: { show_narrow_pressure: showNarrowPressure, mode } });
        for (const demo of [false, true]) {
          const tiles = renderTiles(window.frame(0), page, widgets, { demo });
          for (const tile of tiles) {
            const { count, palette, rows } = readXpm(tile);
            expect(count).toBeLessThanOrEqual(32);
            expect(palette.size).toBe(count);
            expect(rows.every((row) => [...row].every((key) => palette.has(key)))).toBe(true);
          }
          if (output && demo && mode === "usage") {
            await Bun.write(output + "/" + layout + "-" + state + "-" + (showNarrowPressure ? "on" : "off") + ".ppm",
              capture(tiles));
          }
        }
      }
    }
  }
});

test("DEMO keeps the pressure graph and its corner reading visible below the badge", () => {
  const { widgets } = normalizeSettings({ ram: { show_narrow_pressure: true } });
  for (const layout of ["three", "four"] as const) {
    const slots = [RAM_PRESSURE_HISTORY, "cpu", "gpu", "power"] as const;
    const page: Page = { layout, slots: layout === "three" ? slots.slice(0, 3) : slots };
    const render = (level: number, demo = true) => renderTiles(
      frame([...Array<number>(14).fill(level), 2]), page, widgets, { demo },
    );
    const normal = render(1);
    const critical = render(4);
    const live = render(1, false);
    const demoTile = readXpm(normal[0]);
    expect(demoTile.palette.get("*")).toBe("#FFB000");
    expect(demoTile.rows[0]).toStartWith(layout === "four" ? "..**...*.*.**.*" : "***..**...*.*.**.*");
    expect(demoTile.rows.slice(5)).toEqual(readXpm(live[0]).rows.slice(5));
    expect(demoTile.rows.slice(5)).not.toEqual(readXpm(critical[0]).rows.slice(5));
  }
});
