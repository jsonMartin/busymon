import { expect, test } from "bun:test";
import schema from "../src/appmeta/settings.json";
import { SampleWindow } from "../src/samples";
import { normalizeSettings, SETTINGS_VERSION, WIDGETS } from "../src/settings";
import { renderTiles } from "../src/tiles";
import { tileColors } from "../src/colors";
import { INTERNAL_COLS, windowFor, snapshot } from "./feed";
import { LEGACY_PAGES } from "./firmware-fetch";

type Field = { fields?: Record<string, Field>; default?: unknown };

function defaults(fields: Record<string, Field>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, field]) =>
    [key, field.fields ? defaults(field.fields) : field.default]));
}

test("the Bar settings document and startup defaults ship the CPU, GPU and RAM cover, a 2 x 2 grid, then single widgets", () => {
  expect(schema.version).toBe(SETTINGS_VERSION);
  const settings = normalizeSettings(defaults(schema.fields));
  expect(settings).toEqual(normalizeSettings());
  expect(settings.showPercent).toBe(false);
  expect(settings.pages.slice(0, 5).map(({ layout, slots }) => [layout, slots])).toEqual([
    ["three", ["cpu", "gpu", "ram"]],
    ["grid", ["cpu", "gpu", "ram", "power"]],
    ["full", ["net"]],
    ["full", ["disk"]],
    ["full", ["temp"]],
  ]);
  expect(settings.rotation).toEqual({ mode: "pages", dwell: 5 });
});

test("pages 6 to 9 default to full-width widgets in rotation and appear last in Bar settings", () => {
  expect(Object.keys(schema.fields).slice(-4)).toEqual(["page_6", "page_7", "page_8", "page_9"]);
  expect(normalizeSettings().pages.slice(5)).toEqual([
    { number: 6, layout: "full", slots: ["cores"], inRotation: true },
    { number: 7, layout: "full", slots: ["pressure"], inRotation: true },
    { number: 8, layout: "full", slots: ["power_split"], inRotation: true },
    { number: 9, layout: "full", slots: ["fans"], inRotation: true },
  ]);
});

test("empty and hidden slots keep their positions, overflow stays out, and empty pages are skipped", () => {
  const values = {
    page_1: { layout: "split", slot_1: "none", slot_2: "ram", slot_3: "net", in_rotation: false },
    page_2: { layout: "three", slot_1: "power", slot_2: "gpu", slot_3: "cpu" },
    page_3: { layout: "full", slot_1: "gpu", slot_2: "cpu" },
    page_4: { layout: "grid", slot_1: "none", slot_2: "cpu", slot_3: "ram", slot_4: "cpu" },
    page_5: { layout: "grid", slot_1: "power", slot_2: "none", slot_3: "temp", slot_4: "cpu" },
    gpu: { show: false },
    rotation: { mode: "pairs", dwell: 12 },
  };
  const settings = normalizeSettings(values);
  expect(settings.pages.filter(({ number }) => number <= 5)).toEqual([
    { number: 1, layout: "split", slots: [null, "ram"], inRotation: false },
    { number: 2, layout: "three", slots: ["power", null, "cpu"], inRotation: true },
    { number: 4, layout: "grid", slots: [null, "cpu", "ram", "cpu"], inRotation: true },
    { number: 5, layout: "four", slots: ["power", null, "temp", "cpu"], inRotation: true },
  ]);
  expect(settings.rotation).toEqual({ mode: "pairs", dwell: 12 });
  expect(normalizeSettings({ ...values, temp: { show: false } }).pages.find(({ number }) => number === 5)?.layout).toBe("grid");
  expect(normalizeSettings({ ...values, page_1: { ...values.page_1, layout: "three" } }).pages[0].slots)
    .toEqual([null, "ram", "net"]);

  const frame = new SampleWindow().frame(0);
  const tiles = renderTiles(frame, settings.pages[2], settings.widgets);
  expect(tiles.map(({ x, y }) => [x, y])).toEqual([[0, 0], [37, 0], [0, 9], [37, 9]]);
  expect(tiles[0].data.split("\n").at(-1)).toBe(".".repeat(35));
  const hidden = normalizeSettings(Object.fromEntries(WIDGETS.map((widget) => [widget, { show: false }])));
  expect(hidden.pages).toEqual([]);
  expect(renderTiles(frame, hidden.pages[0], hidden.widgets)[0].data.split("\n").at(-16))
    .toBe("..................-..--..---.--......--.---.---.-.-.--..................");
});

test("the threshold edges apply before rounding and to both lanes in the configured units", () => {
  const settings = normalizeSettings({
    ...LEGACY_PAGES,
    gpu: { t1: 57, t2: 80 },
    net: { mode: "thresholds", t1: 500, t2: 1500, low: "#112233", mid: "#445566", high: "#778899" },
    disk: { mode: "thresholds", t1: 2, t2: 1 },
  });
  const gpu = tileColors([], "gpu", settings.widgets.gpu, false);
  expect([0.56, 0.569999, 0.57, 0.79, 0.8].map((value) => gpu.first(value).ink)).toEqual(["I", "I", "Y", "O", "R"]);
  const palette: string[] = [];
  const net = tileColors(palette, "net", settings.widgets.net, false);
  const rates = [499_000, 500_000, 1_499_000, 1_500_000];
  expect(rates.map((value) => net.first(value).ink)).toEqual(["E", "Y", "H", "R"]);
  // Both readings share one ramp; the series colors live on the tags and graphs instead.
  expect(rates.map((value) => net.second(value).ink)).toEqual(["E", "Y", "H", "R"]);
  expect(palette).toContain("G c #112233");
  expect(palette).not.toContain("A c #112233");

  const frame = windowFor(INTERNAL_COLS, 1, 1);
  const metric = [0, 0, 0, 0, 0, null, null, 0, 1_500_000, 499_000];
  frame.accept(snapshot(1, 1, INTERNAL_COLS, metric, [[1, ...metric]]), 0);
  // A split tile keeps mirrored lanes, where each lane scales to its own busiest second, so a lone reading fills
  // all five rows to its tip. With thresholds, the lanes keep the series colors and only the reading changes color.
  const split: Page = { layout: "split", slots: ["net", "cpu"] };
  const network = renderTiles(frame.frame(0), split, settings.widgets)[0].data.split("\n").slice(-16);
  expect(network[6].at(-1)).toBe("N");
  expect(network[15].at(-1)).toBe("A");

  const disk = tileColors([], "disk", settings.widgets.disk, false);
  expect(disk.first(50_000_000).ink).toBe("B");
  expect(disk.second(50_000_000).ink).toBe("W");

  const equal = normalizeSettings({ gpu: { t1: 70, t2: 70 } });
  const twoBands = tileColors([], "gpu", equal.widgets.gpu, false);
  expect([0.69, 0.7].map((value) => twoBands.first(value).ink)).toEqual(["G", "R"]);
  const black = normalizeSettings({ disk: { fixed: "#000000" } });
  const blackPalette: string[] = [];
  tileColors(blackPalette, "disk", black.widgets.disk, false);
  expect(blackPalette).toContain("B c #000000");
  expect(blackPalette).toContain("W c #FF9F43");
});

test("narrow paired tiles keep both graph lanes and fit the current tag where possible", () => {
  const frame = windowFor(INTERNAL_COLS, 1, 1);
  const values = [0, 0, 0, 81_000_000, 48_000_000, 66, 65, 0, 200_000, 340_000];
  frame.accept(snapshot(1, 1, INTERNAL_COLS, values, [[1, ...values]]), 0);
  const compact = renderTiles(frame.frame(0), { layout: "four", slots: ["disk", null, null, null] })[0]
    .data.split("\n").slice(-16);
  expect(compact[0].slice(4, 7)).toBe("BB.");
  expect(compact.slice(6, 11).some((row) => row.endsWith("B"))).toBe(true);
  expect(compact.slice(11, 16).some((row) => row.endsWith("W"))).toBe(true);
  const network = renderTiles(frame.frame(0), { layout: "three", slots: ["net", null, null] })[0]
    .data.split("\n").slice(-16);
  expect(network[4].slice(-9)).toBe("NNN.N.NNN");
});
