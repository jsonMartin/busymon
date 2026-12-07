import { expect, test } from "bun:test";
import { tileColors } from "../src/colors";
import { MEMORY_PRESSURE_LEVEL, SampleWindow } from "../src/samples";
import { isPaired, LAYOUT_SLOTS, normalizeSettings, WIDGETS } from "../src/settings";
import type { Layout, Widget, WidgetSettings } from "../src/settings";
import { renderTiles } from "../src/tiles";
import { snapshot, windowFor } from "./feed";
import fixture from "./fixtures/synthetic-feed.json";

const defaults = normalizeSettings().widgets;

function paletteColors(lines: string[]) {
  return new Map(lines.map((line) => [line[0], line.slice(4)]));
}

function rampColors(widget: Widget, custom: Partial<WidgetSettings> = {}) {
  const lines: string[] = [];
  const keys = tileColors(lines, widget, { ...defaults[widget], mode: "thresholds", ...custom }, false);
  const palette = paletteColors(lines);
  const shades = ({ ink, fill }: ReturnType<typeof keys.first>) => [palette.get(ink), palette.get(fill!)];
  return { first: (value: number) => shades(keys.first(value)), second: (value: number) => shades(keys.second(value)) };
}

test("the 30/50/85 usage gradient snaps down in feed units and brightens the body above amber", () => {
  const { first } = rampColors("cpu", { mode: defaults.cpu.mode });
  expect([0.2999, 0.30, 0.40, 0.499, 0.50, 0.675, 0.849, 0.85].map(first)).toEqual([
    ["#3DDC84", "#113D24"], ["#3DDC84", "#113D24"], ["#B9CA5B", "#333819"], ["#EABA33", "#41340E"],
    ["#FFB000", "#473100"], ["#FF7E25", "#562A0C"], ["#FF562D", "#602011"], ["#FF3B30", "#661713"],
  ]);
  const saved = normalizeSettings({ cpu: { mode: "thresholds", t1: 50, t2: 85 } }).widgets.cpu;
  expect(rampColors("cpu", saved).first(0.2999)[0]).toBe("#77D678");
});

test("the lead-in is capped at half the first threshold", () => {
  const { first } = rampColors("power", { t1: 40, t2: 100 });
  expect([19, 20, 30, 40].map((value) => first(value)[0])).toEqual(["#3DDC84", "#3DDC84", "#B9CA5B", "#FFB000"]);
});

test("equal, zero and negative thresholds make hard steps", () => {
  const equal = rampColors("cpu", { t1: 70, t2: 70 });
  expect([0.699, 0.70].map(equal.first)).toEqual([["#3DDC84", "#113D24"], ["#FF3B30", "#661713"]]);
  const zero = rampColors("cpu", { t1: 0, t2: 30 });
  expect([-0.001, 0, 0.10, 0.30].map((value) => zero.first(value)[0]))
    .toEqual(["#3DDC84", "#FFB000", "#FF8F1E", "#FF3B30"]);
  const negative = rampColors("temp", { t1: -10, t2: 20 });
  expect([-11, -10, 0, 19.9, 20].map((value) => negative.first(value)[0]))
    .toEqual(["#3DDC84", "#FFB000", "#FF8F1E", "#FF6B2A", "#FF3B30"]);
});

test("paired ramps blend black-composited stops, and both readings share the ramp", () => {
  const { first, second } = rampColors("disk", { low: "#4DA3FF80", mid: "#FFB00055", high: "#FF3B3080" });
  const probes = [50_000_000, 75_000_000, 100_000_000];
  expect(probes.map(first)).toEqual([["#265180", "#0A1623"], ["#3B4C5D", "#10151A"], ["#553A00", "#171000"]]);
  expect(probes.map(second)).toEqual(probes.map(first));
});

test("the CPU renderer uses each sample's tip and body, and the grid uses current ink and track", () => {
  const cols = ["cpu"];
  const samples = windowFor(cols);
  const readings = [0.30, 0.40, 0.50, 0.675, 0.85];
  samples.accept(snapshot(1, 5, cols, [0.85], readings.map((value, index) => [index + 1, value])), 0);
  const [graph] = renderTiles(samples.frame(0), { layout: "full", slots: ["cpu"] });
  const [, geometry, ...lines] = graph.data.split("\n");
  expect(geometry).toBe("72 16 29 1");
  const colors = paletteColors(lines.slice(0, 29));
  const rows = lines.slice(29);
  expect([13, 12, 11, 9, 8].map((y, index) => colors.get(rows[y][67 + index])))
    .toEqual(["#3DDC84", "#B9CA5B", "#FFB000", "#FF7E25", "#FF3B30"]);
  expect([...rows[15].slice(-5)].map((key) => colors.get(key)))
    .toEqual(["#113D24", "#333819", "#473100", "#562A0C", "#661713"]);
  expect(colors.get(rows[0][61])).toBe("#FF3B30");

  const [grid] = renderTiles(samples.frame(0), { layout: "grid", slots: ["cpu", null, null, null] });
  const [, gridGeometry, ...gridLines] = grid.data.split("\n");
  expect(gridGeometry).toBe("35 7 29 1");
  const gridColors = paletteColors(gridLines.slice(0, 29));
  const meter = gridLines.at(-1)!;
  expect(gridColors.get(meter[29])).toBe("#FF3B30");
  expect(gridColors.get(meter[30])).toBe("#260807");
  expect([...gridColors.values()]).not.toContain("#661713");
});

function fixtureFrame(withPressure: boolean) {
  const samples = new SampleWindow();
  const { catalogue, full } = fixture;
  const level = { id: MEMORY_PRESSURE_LEVEL, name: "busymon.memory.pressure.level", unit: "1" };
  const feed = withPressure ? {
    ...full, cols: [...full.cols, level.id], cur: [...full.cur, 2], rows: full.rows.map((row) => [...row, 2]),
  } : full;
  samples.acceptCatalogue(withPressure ? { ...catalogue, metrics: [...catalogue.metrics, level] } : catalogue);
  samples.configure(feed.cols);
  samples.accept(feed, 0);
  return samples.frame(0);
}

const noPressure = fixtureFrame(false);
const withPressure = fixtureFrame(true);

for (const widget of WIDGETS) {
  test(`${widget} XPM stays within the firmware palette in every configured layout and color mode`, () => {
    for (const layout of Object.keys(LAYOUT_SLOTS) as Layout[]) {
      // The DEMO badge sits in the bottom-left tile, so the widget goes there to share its palette.
      const slot = layout === "grid" ? 3 : 1;
      const [page] = normalizeSettings({
        page_1: { layout, slot_1: "none", slot_2: "none", slot_3: "none", slot_4: "none", [`slot_${slot}`]: widget },
      }).pages;
      for (const [mode, frame] of [
        ["fixed", noPressure], ["thresholds", noPressure], ["system", noPressure], ["system", withPressure],
      ] as const) {
        for (const demo of [false, true]) {
          const rendered = renderTiles(frame, page, { ...defaults, [widget]: { ...defaults[widget], mode } }, { demo });
          const index = page.slots.indexOf(widget);
          const badged = demo && index === (page.layout === "grid" ? 2 : 0);
          const [, header, ...lines] = rendered[index].data.split("\n");
          const [width, height, count, cpp] = header.split(" ").map(Number);
          expect(count).toBeLessThanOrEqual(32);
          expect(cpp).toBe(1);
          const entries = lines.slice(0, count);
          expect(entries.every((entry) => /^\S c #[0-9A-F]{6}$/.test(entry))).toBe(true);
          const keys = new Set(entries.map((entry) => entry[0]));
          expect(keys.size).toBe(count);
          expect(keys.has("*")).toBe(badged);
          // Multi-reading tiles carry a shared ramp alongside their fixed series colors.
          if (mode === "thresholds") {
            const expected = widget === "power_split" ? 25 : isPaired(widget) ? 21 : widget === "fans" ? 17 : 29;
            expect(count).toBe(expected + Number(badged));
          }
          const rows = lines.slice(count);
          expect(rows).toHaveLength(height);
          expect(rows.every((row) => row.length === width && [...row].every((key) => keys.has(key)))).toBe(true);
        }
      }
    }
  });
}

test("cached tile colors still give every tile its palette lines and follow settings changes", () => {
  const first: string[] = [];
  const second: string[] = [];
  tileColors(first, "cpu", defaults.cpu, false);
  const colors = tileColors(second, "cpu", defaults.cpu, false);
  expect(second).toEqual(first);
  expect(colors.first(0.95).ink).toBe("R");
  const changed: string[] = [];
  tileColors(changed, "cpu", { ...defaults.cpu, high: "#0000FF" }, false);
  expect(changed).toContain("R c #0000FF");
  expect(first).not.toContain("R c #0000FF");
});
