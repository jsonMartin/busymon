import { isPaired } from "./settings";
import type { Widget, WidgetSettings } from "./settings";

const PAIRS = {
  disk: { keys: "BW", primary: "#4DA3FF", secondary: "#FF9F43" },
  temp: { keys: "CT", primary: "#C77DFF", secondary: "#5AC8FA" },
  net: { keys: "NA", primary: "#C77DFF", secondary: "#4DD9E8" },
  fans: { keys: "BA", primary: "#4DA3FF", secondary: "#4DD9E8" },
};
const THRESHOLD_SCALE = {
  cpu: 0.01, gpu: 0.01, ram: 0.01, power: 1, disk: 1_000_000, temp: 1, net: 1000,
  pressure: 0.01, fans: 1, cores: 0.01, power_split: 1,
};
// XNU reports normal, warning and critical memory pressure in this order.
export const PRESSURE_LEVELS = [1, 2, 4];
// The first three pairs keep the low, mid and high keys. The rest are reserved for blends.
const PRIMARY_RAMP_KEYS = "GgYyRrDdEeFfHhIiJjKkMmNnOoPp";

type PaletteKeys = { ink: string; fill?: string; track?: string };
export type ColorFor = (value: number) => PaletteKeys;

function rgb(color: string): number[] {
  return [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));
}

function hex(channels: number[]): string {
  return "#" + channels.map((value) => value.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function shade(channels: number[], factor: number): string {
  return hex(channels.map((value) => Math.floor(value * factor)));
}

const POWER_SPLIT_SERIES = [PAIRS.temp.primary, PAIRS.temp.secondary, "#3DDC84", "#FFB000"].map((color, index) => {
  const ink = "CTUV"[index];
  const fill = ink.toLowerCase();
  return { ink, fill, lines: [`${ink} c ${color}`, `${fill} c ${shade(rgb(color), 0.28)}`] };
});

export function powerSplitSeries(palette: string[]): readonly PaletteKeys[] {
  for (const part of POWER_SPLIT_SERIES) palette.push(...part.lines);
  return POWER_SPLIT_SERIES;
}

function toOklab(channels: number[]): number[] {
  const [r, g, b] = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  // Not Math.cbrt: the firmware's JS engine isn't confirmed to have it. These sums are never negative.
  const l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3);
  const m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3);
  const s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function fromOklab([lightness, a, b]: number[]): number[] {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ].map((channel) => {
    const value = Math.max(0, Math.min(1, channel));
    return Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
  });
}

function composite(color: string): number[] {
  const alpha = color.length === 9 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
  return rgb(color).map((value) => value * alpha);
}

function hue(channels: number[]): number {
  const [r, g, b] = channels;
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  if (r === max) return (g - b) / delta;
  if (g === max) return 2 + (b - r) / delta;
  return 4 + (r - g) / delta;
}

function secondColor(color: string, { primary, secondary }: { primary: string; secondary: string }): string {
  if (color.slice(0, 7) === primary) return secondary + color.slice(7);
  const channels = rgb(color);
  const max = Math.max(...channels);
  const delta = max - Math.min(...channels);
  const seed = rgb(secondary);
  if (max === 0) return secondary + color.slice(7);
  if (delta === 0) return hex(seed.map((channel) => Math.round(channel * max / Math.max(...seed)))) + color.slice(7);
  const shift = hue(seed) - hue(rgb(primary));
  const shifted = (hue(channels) + shift + 12) % 6;
  const rotated = [5, 3, 1].map((offset) => {
    const turn = (offset + shifted) % 6;
    return Math.round(max - delta * Math.max(0, Math.min(turn, 4 - turn, 1)));
  });
  return hex(rotated) + color.slice(7);
}

type TileColors = { first: ColorFor; second: ColorFor };
// Rebuilding the gradient ramps for every tile on every frame took about 300 ms on the Bar.
const cache = new Map<string, { lines: string[]; colors: TileColors }>();

export function tileColors(
  palette: string[], widget: Widget, settings: WidgetSettings, grid: boolean, pressureLevel?: number,
): TileColors {
  const { mode, fixed, low, mid, high, t1, t2 } = settings;
  const key = [widget, grid, pressureLevel, mode, fixed, low, mid, high, t1, t2].join();
  let entry = cache.get(key);
  if (!entry) {
    const lines: string[] = [];
    entry = { lines, colors: buildColors(lines, widget, settings, grid, pressureLevel) };
    // Each settings change adds keys; this keeps the cache bounded.
    if (cache.size >= 64) cache.clear();
    cache.set(key, entry);
  }
  palette.push(...entry.lines);
  return entry.colors;
}

function buildColors(
  palette: string[], widget: Widget, settings: WidgetSettings, grid: boolean, pressureLevel?: number,
): TileColors {
  const paired = isPaired(widget);
  const pair = paired || widget === "fans" ? PAIRS[widget] : undefined;
  const stops = [settings.low, settings.mid, settings.high];

  function addInk(ink: string, body: string, channels: number[], fill = 0.28): PaletteKeys {
    // XPM pixels are opaque. Fixed and system shades round only after applying their brightness.
    palette.push(`${ink} c ${shade(channels, 1)}`, `${body} c ${shade(channels, grid ? 0.15 : fill)}`);
    return grid ? { ink, track: body } : { ink, fill: body };
  }

  if (settings.mode === "fixed" || settings.mode === "system") {
    const band = settings.mode === "system" && pressureLevel !== undefined ? PRESSURE_LEVELS.indexOf(pressureLevel) : -1;
    const color = band < 0 ? settings.fixed : stops[band];
    const ink = band < 0 ? pair?.keys[0] ?? "G" : "GYR"[band];
    const first = addInk(ink, grid ? "123"[Math.max(0, band)] : ink.toLowerCase(), composite(color));
    const secondInk = band < 0 ? pair?.keys[1] ?? "A" : "ABC"[band];
    const second = pair ? addInk(secondInk, secondInk.toLowerCase(), composite(secondColor(color, pair))) : first;
    return { first: () => first, second: () => second };
  }

  // Keep ratios in feed units so fractional percentages don't round across a threshold.
  const scale = THRESHOLD_SCALE[widget];
  const t1 = scale < 1 ? settings.t1 / 100 : settings.t1 * scale;
  const t2 = scale < 1 ? settings.t2 / 100 : settings.t2 * scale;
  // Usage gradient stays pure green to 30% (or the mid point if lower), then shades through mid and high.
  const lead = settings.mode === "usage" ? Math.min(0.3, t1) : Math.max(t1 - (t2 - t1), t1 / 2);
  // Leave room in the 32-color palette for the series colors on multi-reading tiles.
  const steps = pair || widget === "power_split" ? 3 : 6;

  function addRamp(colors: string[], alphabet: string): ColorFor {
    const [low, mid, high] = colors.map((color) => composite(color).map(Math.floor));
    const levels: { cutoff: number; keys: PaletteKeys }[] = [];
    let nextBlend = 6;
    const addLevel = (cutoff: number, channels: number[], offset: number, fill: number) => {
      levels.push({ cutoff, keys: addInk(alphabet[offset], alphabet[offset + 1], channels, fill) });
    };
    const addBlends = (start: number, end: number, from: number[], to: number[], fillRise: number) => {
      const a = toOklab(from);
      const b = toOklab(to);
      for (let step = 1; step < steps; step++) {
        const fraction = step / steps;
        const channels = fromOklab(a.map((channel, index) => channel + (b[index] - channel) * fraction));
        addLevel(start + step * (end - start) / steps, channels, nextBlend, 0.28 + fillRise * fraction);
        nextBlend += 2;
      }
    };

    addLevel(-Infinity, low, 0, 0.28);
    if (t1 < t2) {
      if (t1 > 0 && lead < t1) addBlends(lead, t1, low, mid, 0);
      addLevel(t1, mid, 2, 0.28);
      addBlends(t1, t2, mid, high, 0.12);
    }
    addLevel(t2, high, 4, 0.40);
    return (value) => {
      for (let index = levels.length - 1; index > 0; index--) {
        if (value >= levels[index].cutoff) return levels[index].keys;
      }
      return levels[0].keys;
    };
  }

  // Both readings of a pair share one ramp: their tags and graphs keep the fixed series colors instead.
  const first = addRamp(stops, PRIMARY_RAMP_KEYS);
  return { first, second: first };
}
