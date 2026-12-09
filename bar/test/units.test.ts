import { expect, test } from "bun:test";
import { INTERNAL_COLS, snapshot as named, windowFor } from "./feed";
import { compactText, pairedText, renderTiles, scaledRate } from "../src/tiles";
import { normalizeSettings } from "../src/settings";
import type { Page } from "../src/settings";
import approved from "./approved-pages.json";

const snapshot = named(1, approved.rows.length, INTERNAL_COLS, approved.rows[approved.rows.length - 1],
  approved.rows.map((row, index) => [index + 1, ...row]));

function rows(page: Page, values: Record<string, object> = {}): string[] {
  const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
  cache.accept(snapshot, 0);
  return renderTiles(cache.frame(0), page, normalizeSettings(values).widgets)
    .flatMap((tile) => tile.data.split("\n").slice(-tile.data.split("\n")[1].split(" ").map(Number)[1]));
}

const widgets = (values: Record<string, object> = {}) => normalizeSettings(values).widgets;

test("rates rescale to K, M or G with the unit letter", () => {
  expect(scaledRate(0, "B")).toBe("0KB");
  expect(scaledRate(0.00004, "B")).toBe("0KB");
  expect(scaledRate(0.34, "B")).toBe("340KB");
  expect(scaledRate(0.0021, "b")).toBe("2.1Kb");
  expect(scaledRate(2.1, "B")).toBe("2.1MB");
  expect(scaledRate(12.3, "B")).toBe("12MB");
  // A rate that would round to 1000 moves up a prefix instead.
  expect(scaledRate(0.9996, "B")).toBe("1.0MB");
  expect(scaledRate(999.49, "B")).toBe("999MB");
  expect(scaledRate(999.5, "B")).toBe("1.0GB");
  expect(scaledRate(1234, "b")).toBe("1.2Gb");
});

test("readings follow the Units setting and show unit letters where they fit", () => {
  const net = widgets().net;
  const bits = widgets({ net: { units: "bits" } }).net;
  // Full width leaves 27 pixels per network or SSD reading and 25 per temperature.
  expect(pairedText("net", "↓", 889_000, true, 27, net)).toBe("↓889KB");
  expect(pairedText("net", "↓", 262_500, true, 27, bits)).toBe("↓2.1Mb");
  expect(pairedText("disk", "R", 340_000, true, 27, widgets().disk)).toBe("R:340KB");
  // A split tile leaves 17 pixels: bare megabits, with G marking gigabits, as megabytes did before.
  expect(pairedText("net", "↓", 25_000_000, false, 17, bits)).toBe("↓200");
  expect(pairedText("net", "↑", 150_000_000, false, 17, bits)).toBe("↑1G");
  const celsius = widgets().temp;
  const fahrenheit = widgets({ temp: { units: "fahrenheit" } }).temp;
  expect(pairedText("temp", "C", 64, true, 25, celsius)).toBe("C:64°C");
  expect(pairedText("temp", "C", 64, true, 25, fahrenheit)).toBe("C:147°F");
  expect(pairedText("temp", "C", 64, false, 17, fahrenheit)).toBe("C147");
  expect(pairedText("temp", "C", 64, true, 25, widgets({ temp: { units: "fahrenheit", show_units: false } }).temp))
    .toBe("C:147°");
  // The worst case at full width: both temperature readings at 221°F still fit without a title.
  expect(pairedText("temp", "CPU", 105, true, 34, fahrenheit)).toBe("CPU:221°F");
  expect(pairedText("net", "↓", 889_000, true, 27, widgets({ net: { show_units: false } }).net)).toBe("↓0.9");
});

test("four-column readings drop the tag, then show thousands as G, before cutting digits", () => {
  // A four-column tile leaves 11 pixels for its reading.
  expect(compactText("temp", "C", 64, 11)).toBe("C64");
  expect(compactText("net", "↓", 0.4, 11)).toBe("0.4");
  expect(compactText("net", "↓", 150, 11)).toBe("150");
  expect(compactText("net", "↑", 1200, 11)).toBe("1G");
  expect(compactText("disk", "R", 3100, 11)).toBe("3G");
  expect(compactText("temp", "C", 147, 11)).toBe("147");
});

test("units change only the readings: graphs and threshold colors keep the feed's units", () => {
  for (const [widget, units] of [["net", "bits"], ["temp", "fahrenheit"]] as const) {
    const page: Page = { layout: "full", slots: [widget] };
    // The fixture's 50 kB/s to 1.7 MB/s and 63-70 degrees C cross these thresholds differently once converted.
    const colors = { mode: "thresholds", t1: 100, t2: widget === "net" ? 200 : 150 };
    const plain = rows(page, { [widget]: colors });
    const changed = rows(page, { [widget]: { ...colors, units } });
    expect(changed.slice(5)).toEqual(plain.slice(5));
    expect(changed.slice(0, 5)).not.toEqual(plain.slice(0, 5));
  }
});

test("full-width readings start after the title and end at the edge, whatever their width", () => {
  for (const tx of [5_000, 12_000_000]) {
    const reading = [...approved.rows[approved.rows.length - 1]];
    reading[INTERNAL_COLS.indexOf("net.tx")] = tx;
    const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
    cache.accept(named(1, 1, INTERNAL_COLS, reading, [[1, ...reading]]), 0);
    const header = renderTiles(cache.frame(0), { layout: "full", slots: ["net"] }, widgets())[0].data
      .split("\n").slice(-16, -11);
    const lit = (x: number) => header.some((row) => row[x] !== ".");
    // NET and a space fill columns 0-14, so the upload arrow always starts at column 15.
    expect([12, 13, 14].some(lit)).toBe(false);
    expect(lit(15)).toBe(true);
    expect(lit(71)).toBe(true);
  }
});

test("unit letters appear at full width and Show units off restores the bare readings", () => {
  for (const widget of ["net", "disk", "temp"] as const) {
    const page: Page = { layout: "full", slots: [widget] };
    const shown = rows(page);
    const hidden = rows(page, { [widget]: { show_units: false } });
    expect(shown.slice(0, 5)).not.toEqual(hidden.slice(0, 5));
    expect(shown.slice(5)).toEqual(hidden.slice(5));
  }
});

test("narrower network and SSD tiles keep megabytes per second, so their two readings never mix scales", () => {
  for (const layout of ["split", "three", "four"] as const) {
    const page: Page = { layout, slots: ["net", "disk", null, null].slice(0, layout === "split" ? 2 : layout === "three" ? 3 : 4) };
    expect(rows(page)).toEqual(rows(page, { net: { show_units: false }, disk: { show_units: false } }));
  }
});

test("full-width pairs draw both series as lines over ten rows, holding each peak a second, alternating where they meet", () => {
  const sample = (rx: number, tx: number) => [0, 0, 0, 0, 0, null, null, 0, rx, tx];
  const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
  cache.accept(named(1, 3, INTERNAL_COLS, sample(1_000_000, 500_000),
    [[1, ...sample(1_000_000, 1_000_000)], [2, ...sample(1_000_000, 500_000)], [3, ...sample(1_000_000, 500_000)]]), 0);
  const pixels = renderTiles(cache.frame(0), { layout: "full", slots: ["net"] }, widgets())[0].data.split("\n").slice(-16);
  const column = (x: number) => pixels.slice(6).map((row) => row[x]).join("");
  // Upload's peak holds on row 6 for one more second, then falls to half height on row 11, joined by a vertical run.
  // Download stays on row 6, where the even column keeps upload's color and the odd column shows download's.
  expect(column(70)).toBe("N.........");
  expect(column(71)).toBe("ANNNNN....");
});

test("full-width temperatures fit the readings on screen, spanning at least 10 degrees", () => {
  const lit = (cpu: readonly number[]) => {
    const sample = (value: number) => [0, 0, 0, 0, 0, value, null, 0, 0, 0];
    const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
    cache.accept(named(1, cpu.length, INTERNAL_COLS, sample(cpu[cpu.length - 1]),
      cpu.map((value, index) => [index + 1, ...sample(value)])), 0);
    const pixels = renderTiles(cache.frame(0), { layout: "full", slots: ["temp"] }, widgets())[0].data.split("\n").slice(-16);
    return [70, 71].map((x) => pixels.slice(6).map((row) => row[x] === "." ? "." : "#").join(""));
  };
  // A one-degree change centers in a 10-degree span instead of lying flat near the floor of 40-90 degrees C.
  expect(lit([60, 61])).toEqual([".....#....", "....##...."]);
  expect(lit([40, 90])).toEqual([".........#", "##########"]);
});

test("a full-width line breaks across a missing sample instead of joining over it", () => {
  const sample = (tx: number | null) => [0, 0, 0, 0, 0, null, null, 0, null, tx];
  const cache = windowFor(INTERNAL_COLS, 1, approved.ramTotal);
  cache.accept(named(1, 3, INTERNAL_COLS, sample(500_000),
    [[1, ...sample(1_000_000)], [2, ...sample(null)], [3, ...sample(500_000)]]), 0);
  const pixels = renderTiles(cache.frame(0), { layout: "full", slots: ["net"] }, widgets())[0].data.split("\n").slice(-16);
  const column = (x: number) => pixels.slice(6).map((row) => row[x]).join("");
  expect(column(69)).toBe("N.........");
  expect(column(70)).toBe("..........");
  expect(column(71)).toBe(".....N....");
});
