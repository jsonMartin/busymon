import type { XpmBitmapElement } from "@busy-app/busy-lib";
import { familyMetricIds, MEMORY_PRESSURE_LEVEL, widgetSource } from "./samples";
import type { Frame, Reading } from "./samples";

import { isPaired, LAYOUT_SLOTS, normalizeSettings, RAM_PRESSURE_HISTORY, TILE_WIDTH } from "./settings";
import type { Layout, Page, PairedWidget, Settings, Widget, WidgetSettings } from "./settings";
import { powerSplitSeries, PRESSURE_LEVELS, tileColors } from "./colors";
import type { ColorFor } from "./colors";

const DEFAULT_WIDGETS = normalizeSettings().widgets;
export const TILE_IDS = ["tile-0", "tile-1", "tile-2", "tile-3"] as const;

const FRONT_WIDTH = 72;
const FRONT_HEIGHT = 16;
const BLACK = ".".charCodeAt(0);
const LABEL = "l";
const MISSING = "-";
const BASE_COLORS = [". c #000000", "l c #96969E", "- c #EBEBEB"];

const FONT: Record<string, readonly string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", ".##", "..#", "###"],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", ".#.", ".#.", ".#."],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
  A: [".#.", "#.#", "###", "#.#", "#.#"],
  B: ["##.", "#.#", "##.", "#.#", "##."],
  b: ["#..", "#..", "##.", "#.#", "##."],
  C: [".##", "#..", "#..", "#..", ".##"],
  D: ["##.", "#.#", "#.#", "#.#", "##."],
  E: ["###", "#..", "##.", "#..", "###"],
  F: ["###", "#..", "##.", "#..", "#.."],
  G: [".##", "#..", "#.#", "#.#", ".##"],
  H: ["#.#", "#.#", "###", "#.#", "#.#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  K: ["#.#", "#.#", "##.", "#.#", "#.#"],
  L: ["#..", "#..", "#..", "#..", "###"],
  M: ["#.#", "###", "###", "#.#", "#.#"],
  N: ["##.", "#.#", "#.#", "#.#", "#.#"],
  O: [".#.", "#.#", "#.#", "#.#", ".#."],
  P: ["##.", "#.#", "##.", "#..", "#.."],
  R: ["##.", "#.#", "##.", "#.#", "#.#"],
  S: [".##", "#..", ".#.", "..#", "##."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#.#", "#.#", "#.#", "#.#", "###"],
  W: ["#.#", "#.#", "###", "###", "#.#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  "%": ["#..", "..#", ".#.", "#..", "..#"],
  "/": ["..#", "..#", ".#.", "#..", "#.."],
  ":": [".", "#", ".", "#", "."],
  ".": [".", ".", ".", ".", "#"],
  "-": ["...", "...", "###", "...", "..."],
  "°": ["##", "##", "..", "..", ".."],
  "—": [".....", ".....", "#####", ".....", "....."],
  "↑": ["..#..", ".###.", "#.#.#", "..#..", "..#.."],
  "↓": ["..#..", "..#..", "#.#.#", ".###.", "..#.."],
  " ": ["..", "..", "..", "..", ".."],
  ">": ["#..", ".#.", "..#", ".#.", "#.."],
};

const SINGLE = {
  cpu: { label: "CPU", max: 100 },
  gpu: { label: "GPU", max: 100 },
  ram: { label: "RAM", max: 100 },
  power: { label: "PWR", max: 250 },
  pressure: { label: "MEM PRESS", max: 100 },
};
// Narrow temperature graphs show a fixed 40-90 degrees C. Rates scale to their busiest second on screen, never below
// this floor in MB/s, so quiet traffic keeps a shape and an idle Mac stays flat.
const PAIRED = {
  disk: [{ tag: "R", max: 0.1 }, { tag: "W", max: 0.1 }],
  temp: [{ tag: "C", long: "CPU", max: 50 }, { tag: "G", long: "GPU", max: 50 }],
  net: [{ tag: "↑", max: 0.01 }, { tag: "↓", max: 0.01 }],
} as const;

type Bitmap = { width: number; height: number; pixels: Uint8Array; colors: string[] };

function textWidth(text: string): number {
  let columns = 0;
  for (const glyph of text) columns += FONT[glyph][0].length + 1;
  return Math.max(0, columns - 1);
}

function paintText(bitmap: Bitmap, x: number, text: string, color: string, top = 0): void {
  const ink = color.charCodeAt(0);
  for (const glyph of text) {
    const rows = FONT[glyph];
    for (let y = 0; y < rows.length; y++) {
      for (let col = 0; col < rows[y].length; col++) {
        if (rows[y][col] === "#") bitmap.pixels[(top + y) * bitmap.width + x + col] = ink;
      }
    }
    x += rows[0].length + 1;
  }
}

function round(value: number): number {
  // The approved mock rounds exact ties to the even pixel or digit.
  const whole = Math.floor(value);
  return value - whole === 0.5 ? whole + (whole % 2) : Math.round(value);
}

function sampleAt(frame: Frame, row: Reading | undefined, column: number | undefined, offset: 0 | 1, widget: Widget): number | null {
  if (column === undefined) return null;
  const value = row?.[column + offset] ?? null;
  if (value === null) return null;
  if (widget === "ram") return frame.ramTotal === undefined ? null : Math.min(1, value / frame.ramTotal);
  return value;
}

function peakSample(row: Reading | undefined, columns: readonly number[], offset: 0 | 1): number | null {
  if (!row) return null;
  let peak: number | null = null;
  for (const column of columns) {
    const value = row[column + offset];
    if (value != null && (peak === null || value > peak)) peak = value;
  }
  return peak;
}

function displayValue(sample: number, widget: Widget): number {
  if (widget === "cpu" || widget === "gpu" || widget === "ram" || widget === "pressure") return sample * 100;
  if (widget === "disk" || widget === "net") return sample / 1_000_000;
  return sample;
}

// Only the text follows the Units setting: graphs and thresholds keep the feed's bytes and degrees C.
function textValue(sample: number, widget: Widget, settings: WidgetSettings): number {
  if (widget === "net" && settings.units === "bits") return sample * 8 / 1_000_000;
  if (widget === "temp" && settings.units === "fahrenheit") return sample * 9 / 5 + 32;
  return displayValue(sample, widget);
}

// A rate in megabytes or megabits per second, rescaled to K, M or G with the unit letter, such as 340KB or 2.1Mb.
export function scaledRate(mega: number, unit: string): string {
  const value = mega * 1_000_000;
  const [scale, prefix] = value >= 999.5e6 ? [1e9, "G"] : value >= 999.5e3 ? [1e6, "M"] : [1e3, "K"];
  const amount = value / scale;
  const number = amount < 0.05 ? "0" : amount < 9.95 ? fixed(amount, 1) : String(round(amount));
  return number + prefix + unit;
}

function peakRate(frame: Frame, column: number | undefined, widget: Widget, floor: number, width: number): number {
  let peak = floor;
  if (column === undefined) return peak;
  for (let index = Math.max(0, frame.history.length - width); index < frame.history.length; index++) {
    const sample = sampleAt(frame, frame.history[index], column, 1, widget);
    if (sample !== null) peak = Math.max(peak, displayValue(sample, widget));
  }
  return peak;
}

// The lowest temperature on screen and a span of at least 10 degrees C, centered on the readings, so a steady
// temperature draws a line through the middle instead of hugging the floor of a fixed range.
function temperatureRange(
  frame: Frame, columns: readonly (number | undefined)[], width: number,
): [min: number, span: number] | undefined {
  let low = Infinity;
  let high = -Infinity;
  for (let index = Math.max(0, frame.history.length - width); index < frame.history.length; index++) {
    for (const column of columns) {
      const sample = sampleAt(frame, frame.history[index], column, 1, "temp");
      if (sample === null) continue;
      low = Math.min(low, sample);
      high = Math.max(high, sample);
    }
  }
  if (low === Infinity) return undefined;
  const span = Math.max(10, high - low);
  return [low - (span - (high - low)) / 2, span];
}

function paintGraph(
  bitmap: Bitmap, frame: Frame, column: number | undefined | ((row: Reading | undefined) => number | null),
  widget: Widget, max: number,
  base: number, direction: -1 | 1, height: number,
  colorFor: (value: number, sample: Reading | undefined) => ReturnType<ColorFor>,
  left = 0, width = bitmap.width,
): void {
  if (column === undefined) return;
  const start = frame.history.length - width;
  const read = typeof column === "function" ? column : (row: Reading | undefined) => sampleAt(frame, row, column, 1, widget);
  for (let x = 0; x < width; x++) {
    const row = frame.history[start + x];
    const sample = read(row);
    if (sample === null) continue;
    const length = graphLength(sample, widget, max, height);
    const { ink, fill } = colorFor(sample, row);
    const line = ink.charCodeAt(0);
    const body = fill!.charCodeAt(0);
    for (let row = 0; row < length; row++) {
      bitmap.pixels[(base + row * direction) * bitmap.width + left + x] = row === length - 1 ? line : body;
    }
  }
}

// Rows a sample fills, from 1 to height. Temperatures graph 40 degrees C and up.
function graphLength(sample: number, widget: Widget, max: number, height: number): number {
  const value = displayValue(sample, widget);
  const scaled = widget === "temp" ? value - 40 : value;
  return Math.max(1, Math.min(height, round(scaled / max * height)));
}

// Draws the series across the full tile as a line rising from row 15 over ten rows, joining each sample to the one
// before. With share set, pixels already lit keep their color in even columns, so two lines on the same rows alternate.
// With hold set, each column shows the higher of its sample and the one before, so a burst every other second reads
// as a plateau instead of a wall of vertical runs. With min set, the line spans min to min + max.
function paintLine(
  bitmap: Bitmap, frame: Frame, column: number | undefined, widget: Widget, max: number, colorFor: ColorFor,
  share = false, hold = false, min?: number,
): void {
  if (column === undefined) return;
  const start = frame.history.length - bitmap.width;
  let previous: number | undefined;
  for (let x = 0; x < bitmap.width; x++) {
    const current = sampleAt(frame, frame.history[start + x], column, 1, widget);
    if (current === null) {
      previous = undefined;
      continue;
    }
    const before = hold ? sampleAt(frame, frame.history[start + x - 1], column, 1, widget) : null;
    const sample = before === null ? current : Math.max(current, before);
    const rows = min === undefined ? graphLength(sample, widget, max, 10) : 1 + round((sample - min) / max * 9);
    const y = 16 - rows;
    const ink = colorFor(sample).ink.charCodeAt(0);
    const from = previous ?? y;
    for (let row = Math.min(from, y); row <= Math.max(from, y); row++) {
      const index = row * bitmap.width + x;
      if (!share || x % 2 || bitmap.pixels[index] === BLACK) bitmap.pixels[index] = ink;
    }
    previous = y;
  }
}

type PairGraph = (
  bitmap: Bitmap, frame: Frame, widget: Widget, columns: readonly (number | undefined)[], maxes: readonly number[],
  colors: readonly ColorFor[], min?: number,
) => void;

// The ways a pair of series can be drawn. A new graph style is a new entry here.
const PAIR_GRAPHS: Record<"lines" | "mirrored", PairGraph> = {
  // Both series rise from one baseline as lines, ten rows each. Where they meet, their colors alternate. Rates hold
  // each second's peak for one more column.
  lines: (bitmap, frame, widget, columns, maxes, colors, min) => {
    const hold = widget !== "temp";
    paintLine(bitmap, frame, columns[0], widget, maxes[0], colors[0], false, hold, min);
    paintLine(bitmap, frame, columns[1], widget, maxes[1], colors[1], true, hold, min);
  },
  // The first series rises from the middle and the second hangs below it, five rows each.
  mirrored: (bitmap, frame, widget, columns, maxes, colors) => {
    paintGraph(bitmap, frame, columns[0], widget, maxes[0], 10, -1, 5, colors[0]);
    paintGraph(bitmap, frame, columns[1], widget, maxes[1], 11, 1, 5, colors[1]);
  },
};

function fitValue(text: string, budget: number): string {
  if (textWidth(text) <= budget) return text;
  let prefix = "";
  for (const glyph of text) {
    if (textWidth(prefix + glyph + ">") > budget) break;
    prefix += glyph;
  }
  return prefix + ">";
}

// The firmware's toFixed truncates (0.0659 prints 0.0), so round in integers and place the point ourselves.
export function fixed(value: number, precision: number): string {
  const scaled = Math.round(value * 10 ** precision);
  if (precision === 0) return String(scaled);
  const digits = String(Math.abs(scaled)).padStart(precision + 1, "0");
  return (scaled < 0 ? "-" : "") + digits.slice(0, -precision) + "." + digits.slice(-precision);
}

function decimal(value: number, precision: number): string {
  if (value > 999_999) return ">999999";
  return precision ? fixed(value, precision) : String(round(value));
}

function paintSingle(
  bitmap: Bitmap, frame: Frame, widget: keyof typeof SINGLE, settings: WidgetSettings, layout: Layout,
  badged: boolean, showPercent: boolean, pressureHistory: boolean,
): void {
  const { label, max } = SINGLE[widget];
  const grid = layout === "grid";
  const source = widgetSource(frame, widget);
  const column = source ? frame.columns.get(source.ids[0]) : undefined;
  const levelColumn = frame.columns.get(MEMORY_PRESSURE_LEVEL);
  const pressureLevel = levelColumn === undefined ? undefined : frame.current?.[levelColumn] ?? undefined;
  const palette = pressureHistory ? [] : bitmap.colors;
  const colors = tileColors(palette, widget, settings, grid, pressureLevel);
  const current = sampleAt(frame, frame.current, column, 0, widget);
  // A grid row is only as tall as the DEMO badge, so the label moves right of it and shortens to one letter.
  const left = badged ? DEMO_BADGE_WIDTH + 1 : 0;
  const right = bitmap.width;
  const preferFullLabel = layout === "three" && !showPercent && widget !== "pressure";
  const unit = preferFullLabel || layout === "four" ? "" : widget === "power" ? "W" : "%";
  const reading = current === null ? "—" : decimal(displayValue(current, widget), 0) + unit;
  const fullLabelFits = preferFullLabel && textWidth(label) + 1 + textWidth(reading) <= right - left;
  const name = fullLabelFits ? label : layout === "three" || layout === "four" || badged ? label[0]
    : widget === "pressure" && bitmap.width < FRONT_WIDTH ? "PRESS" : source?.label ?? label;
  const valueText = fitValue(reading, right - left - textWidth(name) - 1);
  paintText(bitmap, left, name, LABEL);
  const color = current === null ? undefined : colors.first(current);
  // With no pressure reading on the tile, the RAM number carries the pressure level's color instead of its own.
  const levelIndex = PRESSURE_LEVELS.indexOf(pressureLevel ?? 0);
  const pressureInk = pressureHistory && layout !== "full" && settings.showNarrowPressure !== true && levelIndex >= 0;
  const ink = current === null ? MISSING : pressureInk ? PRESSURE_CORE[levelIndex].ink : color!.ink;
  const valueX = pressureHistory && layout === "full" ? textWidth(name) + 4 : right - textWidth(valueText);
  paintText(bitmap, valueX, valueText, ink);
  if (pressureHistory) {
    // The RAM gradient and the graph colors together would exceed the 32-color XPM limit.
    if (color && !pressureInk) bitmap.colors.push(palette.find((line) => line[0] === color.ink)!);
    paintRamPressureHistory(bitmap, frame, column, levelColumn, settings.showNarrowPressure === true, valueText.endsWith("%"));
  } else if (!grid) {
    paintGraph(bitmap, frame, column, widget, max, 15, -1, 10, colors.first);
  } else if (current !== null) {
    const length = Math.min(bitmap.width, round(displayValue(current, widget) / max * bitmap.width));
    const start = 6 * bitmap.width;
    bitmap.pixels.fill(color!.ink.charCodeAt(0), start, start + length);
    bitmap.pixels.fill(color!.track!.charCodeAt(0), start + length, start + bitmap.width);
  }
}

const RAM_SHELL = { ink: LABEL, fill: "q" };
const PRESSURE_CORE = [{ ink: "1", fill: "7" }, { ink: "2", fill: "8" }, { ink: "3", fill: "9" }];
const RAM_HISTORY_COLORS = [
  "q c #4A4A4E", "1 c #3DDC84", "2 c #FFB000", "3 c #FF3B30",
  "7 c #1E6E42", "8 c #7F5800", "9 c #7F1D18",
];

function paintRamPressureHistory(
  bitmap: Bitmap, frame: Frame, usedColumn: number | undefined, levelColumn: number | undefined,
  showNarrowPressure: boolean, ramHasPercent: boolean,
): void {
  const { width, height } = bitmap;
  const pressureColumn = frame.columns.get("mem.pressure");
  const core = (row: Reading | undefined, offset: 0 | 1) => {
    const level = levelColumn === undefined ? null : row?.[levelColumn + offset];
    return PRESSURE_CORE[PRESSURE_LEVELS.indexOf(level ?? 0)] ?? RAM_SHELL;
  };
  bitmap.colors.push(...RAM_HISTORY_COLORS);
  paintGraph(bitmap, frame, usedColumn, "ram", 100, 15, -1, 10, () => RAM_SHELL);
  paintGraph(bitmap, frame, pressureColumn, "pressure", 100, 15, -1, 10, (_, row) => core(row, 1));

  const full = width === FRONT_WIDTH;
  if (!full && !showNarrowPressure) return;
  const pressure = sampleAt(frame, frame.current, pressureColumn, 0, "pressure");
  const value = pressure === null ? "—" : decimal(displayValue(pressure, "pressure"), 0) + (full || ramHasPercent ? "%" : "");
  const x = width - textWidth(value);
  const ink = pressure === null ? MISSING : core(frame.current, 0).ink;
  if (full) {
    paintText(bitmap, x - textWidth("PRESS") - 3, "PRESS", LABEL);
    paintText(bitmap, x, value, ink);
  } else {
    for (let y = 10; y < height; y++) bitmap.pixels.fill(BLACK, y * width + x - 1, (y + 1) * width);
    paintText(bitmap, x, value, ink, 11);
  }
}

export function pairedText(
  widget: PairedWidget, tag: string, sample: number | null, wide: boolean, budget: number, settings: WidgetSettings,
): string {
  // At full width a colon keeps a letter tag from running into its reading, as in R:340KB or CPU:64°C.
  const lead = wide && widget !== "net" ? tag + ":" : tag;
  if (sample === null) return lead + "—";
  const value = textValue(sample, widget, settings);
  const showUnits = settings.showUnits !== false;
  if (widget === "temp") {
    const digits = (value < 0 ? "-" : "") + decimal(Math.abs(value), 0);
    const letter = settings.units === "fahrenheit" ? "F" : "C";
    const choices = !tag ? [] : [...showUnits ? [lead + digits + "°" + letter] : [], lead + digits + "°", tag + digits + "°"];
    return choices.find((text) => textWidth(text) <= budget) ?? fitValue(tag + digits, budget);
  }
  // Rescaled rates only at full width. Narrower tiles keep bare megas, marking only gigas with G, as before.
  if (wide && showUnits) {
    const rate = lead + scaledRate(value, widget === "net" && settings.units === "bits" ? "b" : "B");
    if (textWidth(rate) <= budget) return rate;
  }
  const precision = wide || (widget === "net" && value > 0 && value < 1) ? 1 : 0;
  const number = lead + decimal(value, precision);
  if (textWidth(number) <= budget) return number;
  const whole = lead + decimal(value, 0);
  if (textWidth(whole) <= budget) return whole;
  return fitValue(lead + decimal(value / 1000, wide ? 1 : 0) + "G", budget);
}

// A four-column reading drops its tag first, then shows thousands of megas as G, such as 1G for 1,200 Mb/s.
export function compactText(widget: PairedWidget, tag: string, value: number, budget: number): string {
  const precision = widget === "net" && value > 0 && value < 1 ? 1 : 0;
  const number = (value < 0 ? "-" : "") + decimal(Math.abs(value), precision);
  const choices = [tag + number, number, decimal(value / 1000, 0) + "G"];
  return choices.find((text) => textWidth(text) <= budget) ?? fitValue(number, budget);
}

// The tag, such as CPU: or ↓, takes its series color and the number takes its reading's color.
function paintReading(bitmap: Bitmap, x: number, text: string, tag: string, tagInk: string, valueInk: string): void {
  const cut = text.startsWith(tag) ? tag.length + (text[tag.length] === ":" ? 1 : 0) : 0;
  paintText(bitmap, x, text.slice(0, cut), tagInk);
  paintText(bitmap, cut ? x + textWidth(text.slice(0, cut)) + 1 : x, text.slice(cut), valueInk);
}

function paintPaired(bitmap: Bitmap, frame: Frame, widget: PairedWidget, settings: WidgetSettings): void {
  const [upper, lower] = PAIRED[widget];
  const wide = bitmap.width === FRONT_WIDTH;
  const source = widgetSource(frame, widget);
  // Titles stay within three letters, so every full-width page leaves its readings the same room.
  const name = widget === "net" ? "NET" : widget === "temp" ? "TMP" : source?.label === "SSD" ? "SSD" : "DSK";
  const upperColumn = source ? frame.columns.get(source.ids[0]) : undefined;
  const lowerColumn = source ? frame.columns.get(source.ids[1]) : undefined;
  const top = sampleAt(frame, frame.current, upperColumn, 0, widget);
  const bottom = sampleAt(frame, frame.current, lowerColumn, 0, widget);
  const level = tileColors(bitmap.colors, widget, settings, false);
  // With thresholds, only the numbers follow the reading. Each series keeps its fixed color for its tag and its graph,
  // so the two lines stay easy to tell apart.
  const ink = settings.mode === "thresholds" ? tileColors(bitmap.colors, widget, { ...settings, mode: "fixed" }, false) : level;
  const topInk = top === null ? MISSING : level.first(top).ink;
  const bottomInk = bottom === null ? MISSING : level.second(bottom).ink;
  const topTag = top === null ? MISSING : ink.first(top).ink;
  const bottomTag = bottom === null ? MISSING : ink.second(bottom).ink;
  if (bitmap.width < 35) {
    paintText(bitmap, 0, name[0], LABEL);
    const useTop = top !== null && (bottom === null || top >= bottom);
    const sample = useTop ? top : bottom;
    const series = useTop ? upper : lower;
    const budget = bitmap.width - 4;
    const value = sample === null ? null : textValue(sample, widget, settings);
    let reading = "—";
    if (value !== null && bitmap.width === 15) {
      reading = compactText(widget, series.tag, value, budget);
    } else if (value !== null) {
      reading = pairedText(widget, series.tag, sample, false, budget, settings);
    }
    paintReading(bitmap, bitmap.width - textWidth(reading), reading, series.tag, useTop ? topTag : bottomTag,
      useTop ? topInk : bottomInk);
  } else {
    // The first reading starts after the title and the second ends at the edge, so neither tag moves with the digits.
    // Temperatures drop their title, which the degree sign makes redundant, so CPU:221°F and GPU:221°F still fit.
    const title = wide && widget !== "temp" ? name : "";
    const left = title ? textWidth(title + " ") + 1 : 0;
    const gap = wide ? 3 : 1;
    const budget = Math.floor((bitmap.width - left - gap) / 2);
    const tagOf = (series: { tag: string; long?: string }) => wide && series.long ? series.long : series.tag;
    const topText = pairedText(widget, tagOf(upper), top, wide, budget, settings);
    const bottomText = pairedText(widget, tagOf(lower), bottom, wide, budget, settings);
    const bottomX = bitmap.width - textWidth(bottomText);
    if (title) paintText(bitmap, 0, title, LABEL);
    paintReading(bitmap, left, topText, tagOf(upper), topTag, topInk);
    paintReading(bitmap, bottomX, bottomText, tagOf(lower), bottomTag, bottomInk);
  }
  const columns = [upperColumn, lowerColumn];
  let maxes: number[];
  let min: number | undefined;
  if (widget === "temp") {
    const range = wide ? temperatureRange(frame, columns, bitmap.width) : undefined;
    min = range?.[0];
    maxes = range ? [range[1], range[1]] : [upper.max, lower.max];
  } else {
    maxes = [
      peakRate(frame, upperColumn, widget, upper.max, bitmap.width),
      peakRate(frame, lowerColumn, widget, lower.max, bitmap.width),
    ];
    // Full-width lines share one scale, so the busier direction stands taller.
    if (wide) maxes = [Math.max(maxes[0], maxes[1]), Math.max(maxes[0], maxes[1])];
  }
  PAIR_GRAPHS[wide ? "lines" : "mirrored"](bitmap, frame, widget, columns, maxes, [ink.first, ink.second], min);
}

function paintHeader(
  bitmap: Bitmap, label: string, reading: string, ink: string, left = 0, width = bitmap.width, labelInk = LABEL,
): void {
  const value = fitValue(reading, width - textWidth(label) - 1);
  paintText(bitmap, left, label, labelInk);
  paintText(bitmap, left + width - textWidth(value), value, ink);
}

function peakMetric(frame: Frame, ids: readonly string[]): { id: string; value: number } | undefined {
  let peak: { id: string; value: number } | undefined;
  for (const id of ids) {
    const column = frame.columns.get(id);
    const value = column === undefined ? null : frame.current?.[column];
    // Catalogue order breaks a tie in favour of the lowest instance number.
    if (value != null && (!peak || value > peak.value)) peak = { id, value };
  }
  return peak;
}

function fanLabel(frame: Frame, id: string, prefix = "F"): string {
  const number = frame.metrics.get(id)?.fanNumber;
  return number === undefined ? "F" : `${prefix}${Number(number) + 1}`;
}

function paintFans(bitmap: Bitmap, frame: Frame, settings: WidgetSettings): void {
  const ids = familyMetricIds(frame.metrics, "fans");
  if (!ids.length) {
    paintHeader(bitmap, "F", "—", MISSING);
    return;
  }
  const colors = tileColors(bitmap.colors, "fans", settings, false);
  if (bitmap.width < FRONT_WIDTH) {
    const columns = ids.map((id) => frame.columns.get(id)).filter((column) => column !== undefined);
    const peak = peakMetric(frame, ids);
    const label = peak ? fanLabel(frame, peak.id) : "F";
    let reading = peak ? decimal(peak.value, 0) : "—";
    if (peak && bitmap.width <= 22) {
      if (bitmap.width === 22) reading = fixed(Math.floor(peak.value / 100) / 10, 1) + "K";
      if (bitmap.width === 15 || textWidth(label) + 1 + textWidth(reading) > bitmap.width) {
        reading = Math.floor(peak.value / 1000) + "K";
      }
    }
    paintHeader(bitmap, label, reading, peak ? colors.first(peak.value).ink : MISSING);
    const read = (row: Reading | undefined) => peakSample(row, columns, 1);
    let max = Math.max(1, peak?.value ?? 0);
    for (const id of ids) max = Math.max(max, frame.metrics.get(id)?.max ?? 0);
    for (const row of frame.history) max = Math.max(max, read(row) ?? 0);
    paintGraph(bitmap, frame, read, "fans", max, 15, -1, 10, colors.first);
    return;
  }
  const width = ids.length >= 2 ? 35 : bitmap.width;
  for (const [slot, id] of ids.slice(0, 2).entries()) {
    const column = frame.columns.get(id);
    const metric = frame.metrics.get(id);
    const current = sampleAt(frame, frame.current, column, 0, "fans");
    const reading = current === null ? "—" : decimal(current, 0);
    const colorFor = slot === 0 ? colors.first : colors.second;
    const left = slot * 37;
    const longLabel = fanLabel(frame, id, "FAN");
    const label = textWidth(longLabel) + 1 + textWidth(reading) <= width ? longLabel : fanLabel(frame, id);
    paintHeader(bitmap, label, reading, current === null ? MISSING : colorFor(current).ink, left, width);
    let max = metric?.max;
    if (max === undefined) {
      max = Math.max(1, current ?? 0);
      for (const row of frame.history) max = Math.max(max, sampleAt(frame, row, column, 1, "fans") ?? 0);
    }
    paintGraph(bitmap, frame, column, "fans", max, 15, -1, 10, colorFor, left, width);
  }
}

function paintCores(bitmap: Bitmap, frame: Frame, settings: WidgetSettings): void {
  const available = familyMetricIds(frame.metrics, "cores");
  const columns = available.map((id) => frame.columns.get(id)).filter((column) => column !== undefined);
  const count = Math.min(columns.length, Math.floor(bitmap.width / 2));
  const readings = Array.from({ length: count }, (_, slot) => {
    const start = Math.floor(slot * columns.length / count);
    const end = Math.floor((slot + 1) * columns.length / count);
    return peakSample(frame.current, columns.slice(start, end), 0);
  });
  const wide = bitmap.width === FRONT_WIDTH;
  const peak = peakMetric(frame, available);
  if (!peak) paintHeader(bitmap, wide ? "CPU CORES" : "", "—", MISSING);
  if (!count) return;
  const colors = tileColors(bitmap.colors, "cores", settings, false);
  if (peak) {
    const core = `C${frame.metrics.get(peak.id)!.logicalNumber! + 1}`;
    const percent = decimal(peak.value * 100, 0);
    const ink = colors.first(peak.value).ink;
    if (wide) {
      const reading = `${core} ${percent}%`;
      paintText(bitmap, 0, "CPU CORES", LABEL);
      paintReading(bitmap, bitmap.width - textWidth(reading), reading, core, MISSING, ink);
    } else {
      const reading = bitmap.width >= 35 ? percent + "%" : percent;
      const fits = textWidth(core) + 1 + textWidth(reading) <= bitmap.width;
      paintHeader(bitmap, core, bitmap.width > 15 && fits ? reading : "", ink);
    }
  }
  const barWidth = Math.floor((bitmap.width - count + 1) / count);
  for (const [slot, value] of readings.entries()) {
    if (value === null) continue;
    const left = wide ? Math.floor(slot * bitmap.width / count)
      : Math.floor(slot * (bitmap.width - barWidth) / Math.max(count - 1, 1));
    const width = wide ? Math.floor((slot + 1) * bitmap.width / count) - left - 1 : barWidth;
    const height = Math.max(1, Math.min(10, round(value * 10)));
    const { ink, fill } = colors.first(value);
    for (let row = 0; row < height; row++) {
      const start = (15 - row) * bitmap.width + left;
      bitmap.pixels.fill((row === height - 1 ? ink : fill!).charCodeAt(0), start, start + width);
    }
  }
}

function paintPowerSplit(bitmap: Bitmap, frame: Frame, settings: WidgetSettings): void {
  const ids = widgetSource(frame, "power_split")!.ids;
  const columns = ids.map((id) => frame.columns.get(id));
  const readings = columns.map((column) => sampleAt(frame, frame.current, column, 0, "power_split"));
  const series = powerSplitSeries(bitmap.colors);
  const level = settings.mode === "per_part" ? undefined : tileColors(bitmap.colors, "power_split", settings, false).first;
  const tags = "CGAP";
  const names = ["CPU", "GPU", "ANE"];
  const wide = bitmap.width === FRONT_WIDTH;
  if (!wide) {
    const peak = readings.slice(0, names.length).reduce<number>((best, value, index) =>
      value !== null && (best < 0 || value > readings[best]!) ? index : best, -1);
    const value = readings[peak] ?? null;
    const label = value === null ? "W" : bitmap.width === 35 ? names[peak] : tags[peak];
    const number = value === null ? "—" : decimal(value, 0);
    const reading = value !== null && (bitmap.width > 15 || textWidth(number + "W") <= 11) ? number + "W" : number;
    const labelInk = series[peak]?.ink;
    const ink = value === null ? MISSING : level?.(value).ink ?? series[peak].ink;
    paintHeader(bitmap, label, reading, ink, 0, bitmap.width, labelInk);
  }
  const width = wide ? 15 : Math.floor((bitmap.width - columns.length + 1) / columns.length);
  for (const [slot, column] of columns.entries()) {
    const left = wide ? slot * 19 : Math.floor(slot * (bitmap.width - width) / (columns.length - 1));
    const value = readings[slot];
    const part = series[slot];
    if (wide) paintHeader(bitmap, tags[slot], value === null ? "—" : decimal(value, 0),
      value === null ? MISSING : level?.(value).ink ?? part.ink, left, width, part.ink);
    const max = slot < names.length ? 60 : frame.powerScaleWatts;
    paintGraph(bitmap, frame, column, "power_split", max, 15, -1, 10, () => part, left, width);
  }
}

function xpm(bitmap: Bitmap): string {
  const { width, height, pixels, colors } = bitmap;
  // One apply call per tile: on the Bar's engine, spreading the pixels made encoding take about 300 ms a frame.
  const text = String.fromCharCode.apply(null, pixels as unknown as number[]);
  const lines = ["! XPM2", `${width} ${height} ${colors.length} 1`, ...colors];
  for (let y = 0; y < height; y++) lines.push(text.slice(y * width, (y + 1) * width));
  return lines.join("\n");
}

function paintCenteredText(bitmap: Bitmap, text: string, color: string, top = 0): void {
  paintText(bitmap, Math.floor((bitmap.width - textWidth(text)) / 2), text, color, top);
}

const DEMO_BADGE_WIDTH = 17;

function paintDemoBadge(bitmap: Bitmap, inHeader: boolean): void {
  const width = inHeader ? bitmap.width : Math.min(DEMO_BADGE_WIDTH, bitmap.width);
  const height = inHeader ? 5 : 7;
  const y = inHeader ? 0 : bitmap.height - height;
  const ink = "*";
  bitmap.colors.push(`${ink} c #FFB000`);
  for (let row = y; row < y + height; row++) {
    const start = row * bitmap.width;
    bitmap.pixels.fill(ink.charCodeAt(0), start, start + width);
  }
  paintText(bitmap, Math.floor((width - textWidth("DEMO")) / 2), "DEMO", ".", y + (inHeader ? 0 : 1));
}

export function renderMessage(
  [title, hint]: readonly [string, string?], [titleInk, hintInk] = [MISSING, LABEL],
): XpmBitmapElement {
  const bitmap = {
    width: FRONT_WIDTH, height: FRONT_HEIGHT,
    pixels: new Uint8Array(FRONT_WIDTH * FRONT_HEIGHT).fill(BLACK), colors: [...BASE_COLORS],
  };
  paintCenteredText(bitmap, title, titleInk, 2);
  if (hint) paintCenteredText(bitmap, hint, hintInk, 9);
  return {
    type: "xpmbitmap", id: TILE_IDS[0], display: "front", align: "top_left", x: 0, y: 0,
    data: xpm(bitmap),
  };
}

export function renderTiles(
  frame: Frame, page: Page | undefined, widgets: Settings["widgets"] = DEFAULT_WIDGETS,
  { demo = false, alternateRamPressure = false, showPercent = false }:
    { demo?: boolean; alternateRamPressure?: boolean; showPercent?: boolean } = {},
): XpmBitmapElement[] {
  const layout = page?.layout ?? "full";
  const count = LAYOUT_SLOTS[layout];
  const grid = layout === "grid";
  const columns = grid ? 2 : count;
  const gutter = [0, 2, 3, 4][columns - 1];
  const width = TILE_WIDTH[layout];
  const height = grid ? 7 : FRONT_HEIGHT;
  const alternate = widgets.ram.source === "alternate" && alternateRamPressure && frame.columns.has("mem.pressure");
  const badgeSlot = grid ? 2 : 0;
  return (page?.slots ?? [null]).map((configuredWidget, slot) => {
    const ramHistory = configuredWidget === RAM_PRESSURE_HISTORY;
    const ram = configuredWidget === "ram" || ramHistory;
    const widget = ram && alternate ? "pressure" : ramHistory ? "ram" : configuredWidget;
    const pressureHistory = ramHistory && widget === "ram" && !grid;
    const bitmap = { width, height, pixels: new Uint8Array(width * height).fill(BLACK), colors: [...BASE_COLORS] };
    if (!page) {
      paintCenteredText(bitmap, "OPEN SETUP", MISSING);
    } else if (isPaired(widget)) {
      paintPaired(bitmap, frame, widget, widgets[widget]);
    } else if (widget === "fans") {
      paintFans(bitmap, frame, widgets.fans);
    } else if (widget === "cores") {
      paintCores(bitmap, frame, widgets.cores);
    } else if (widget === "power_split") {
      paintPowerSplit(bitmap, frame, widgets.power_split);
    } else if (widget !== null) {
      paintSingle(bitmap, frame, widget, widgets[widget], layout, grid && demo && slot === badgeSlot, showPercent, pressureHistory);
    }
    if (demo && slot === badgeSlot) {
      // The bottom badge would obscure the pressure reading in these widths.
      const inHeader = pressureHistory && (layout === "four" || layout === "three" && widgets.ram.showNarrowPressure === true);
      paintDemoBadge(bitmap, inHeader);
    }
    return {
      type: "xpmbitmap", id: TILE_IDS[slot], display: "front", align: "top_left",
      x: (slot % columns) * (width + gutter), y: grid && slot >= 2 ? 9 : 0,
      data: xpm(bitmap),
    };
  });
}
