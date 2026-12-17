export const SETTINGS_REFRESH_MS = 10_000;
export const SETTINGS_VERSION = 1;
export const WIDGETS = ["cpu", "gpu", "ram", "power", "disk", "temp", "net", "pressure", "fans", "cores", "power_split"] as const;
export const RAM_PRESSURE_HISTORY = "ram_pressure_history";
const WIDGET_OPTIONS = ["none", ...WIDGETS, RAM_PRESSURE_HISTORY] as const;
export const LAYOUT_SLOTS = { full: 1, split: 2, three: 3, four: 4, grid: 4 } as const;
export const TILE_WIDTH = { full: 72, split: 35, three: 22, four: 15, grid: 35 } as const;

export type Widget = typeof WIDGETS[number];
export type PairedWidget = "disk" | "temp" | "net";
export type Layout = keyof typeof LAYOUT_SLOTS;
type Slot = Widget | typeof RAM_PRESSURE_HISTORY;
export type IdleRule = {
  widget: "cpu" | "gpu" | "ram" | "net" | "disk";
  thresholds: readonly [show: number, hide: number];
  direction?: 0 | 1;
  pressure?: boolean;
};
export type Page = {
  layout: Layout;
  slots: readonly (Slot | null)[];
  idle?: readonly (IdleRule | undefined)[];
  invalidCustom?: readonly Widget[];
};

export type ConfiguredPage = Page & { number: number; inRotation: boolean };
type ColorMode = "fixed" | "thresholds" | "usage" | "system" | "per_part";
export type RamSource = "used" | "pressure" | "alternate";
export type NetUnits = "bytes" | "bits";
export type TempUnits = "celsius" | "fahrenheit";
export type WidgetSettings = {
  show: boolean;
  mode: ColorMode;
  fixed: string;
  low: string;
  mid: string;
  high: string;
  t1: number;
  t2: number;
  /** RAM only. */
  source?: RamSource;
  showNarrowPressure?: boolean;
  /** Network and temperatures only: the units their readings are shown in. */
  units?: NetUnits | TempUnits;
  /** Network, SSD and temperatures only: show unit letters where they fit. */
  showUnits?: boolean;
};
export type AlertSettings = Readonly<{
  enabled: boolean;
  metric: "cpu" | "mem.pressure.level";
  threshold: number;
  sustain: number;
  cooldown: number;
  output: "led" | "chime";
}>;
export type Settings = {
  alerts: AlertSettings;
  pages: ConfiguredPage[];
  widgets: Record<Widget, WidgetSettings>;
  showPercent: boolean;
  rotation: { mode: "pages" | "pairs" | "single"; dwell: number };
};

const BASE = { show: true, mode: "thresholds", fixed: "#3DDC84", low: "#3DDC84", mid: "#FFB000", high: "#FF3B30" } as const;
const USAGE = { ...BASE, mode: "usage", t1: 50, t2: 85 } as const;
const WIDGET_DEFAULTS: Record<Widget, WidgetSettings> = {
  cpu: USAGE,
  gpu: USAGE,
  ram: USAGE,
  power: { ...BASE, mode: "fixed", t1: 150, t2: 250 },
  disk: { ...BASE, mode: "fixed", fixed: "#4DA3FF", t1: 100, t2: 200 },
  temp: { ...BASE, mode: "thresholds", fixed: "#C77DFF", t1: 70, t2: 85 },
  net: { ...BASE, mode: "fixed", fixed: "#C77DFF", t1: 500, t2: 1500 },
  pressure: { ...BASE, mode: "system", t1: 60, t2: 85 },
  fans: { ...BASE, mode: "fixed", fixed: "#4DA3FF", t1: 2000, t2: 3000 },
  cores: USAGE,
  power_split: { ...BASE, mode: "per_part", fixed: "#FFB000", t1: 30, t2: 50 },
};

const DEFAULT_PAGES: readonly Page[] = [
  { layout: "three", slots: ["cpu", "gpu", "ram"] },
  { layout: "grid", slots: ["cpu", "gpu", "ram", "power"] },
  { layout: "full", slots: ["net"] },
  { layout: "full", slots: ["disk"] },
  { layout: "full", slots: ["temp"] },
  { layout: "full", slots: ["cores"] },
  { layout: "full", slots: ["pressure"] },
  { layout: "full", slots: ["power_split"] },
  { layout: "full", slots: ["fans"] },
];
const LAYOUTS = ["full", "split", "three", "four", "grid"] as const;
const ROTATION_MODES = ["pages", "pairs", "single"] as const;
const RAM_SOURCES = ["used", "pressure", "alternate"] as const;
const NET_UNITS = ["bytes", "bits"] as const;
const TEMP_UNITS = ["celsius", "fahrenheit"] as const;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function option<T>(value: unknown, choices: readonly T[], fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback;
}

// Compare the feed's native ratios, bytes per second and Mac pressure levels before rounding.
const USAGE_PRESETS = { sensitive: [0.1, 0.03], balanced: [0.15, 0.05], heavy: [0.3, 0.1] } as const;
const RATE_PRESETS = {
  net: { sensitive: [10_000, 3_000], balanced: [100_000, 30_000], heavy: [1_000_000, 300_000] },
  disk: { sensitive: [100_000, 30_000], balanced: [1_000_000, 300_000], heavy: [10_000_000, 3_000_000] },
} as const;
const RAM_PRESETS = {
  warning: [2, 1], critical: [4, 1], critical_warning: [4, 2], used_70: [0.7, 0.65], used_80: [0.8, 0.75], used_90: [0.9, 0.85],
} as const;

function idleRule(widget: Widget, custom: Record<string, unknown>): IdleRule | undefined {
  const preset = custom.visibility;
  let thresholds: IdleRule["thresholds"];
  if (preset === "custom") {
    const show = custom.show_at;
    const hide = custom.hide_at;
    const rate = widget === "net" || widget === "disk";
    if (typeof show !== "number" || typeof hide !== "number" || !Number.isInteger(show) || !Number.isInteger(hide) ||
      hide < 0 || hide >= show || show > (rate ? 2147483647 : 100)) return;
    thresholds = rate ? [show * 1000, hide * 1000] : [show / 100, hide / 100];
  } else if (widget === "ram") {
    const pressure = preset === "warning" || preset === "critical" || preset === "critical_warning";
    if (!pressure && preset !== "used_70" && preset !== "used_80" && preset !== "used_90") return;
    return { widget, thresholds: RAM_PRESETS[preset], pressure };
  } else {
    if (preset !== "sensitive" && preset !== "balanced" && preset !== "heavy") return;
    thresholds = widget === "net" || widget === "disk" ? RATE_PRESETS[widget][preset] : USAGE_PRESETS[preset];
  }
  if (widget === "cpu" || widget === "gpu" || widget === "ram") return { widget, thresholds };
  if (widget === "net" || widget === "disk") {
    const first = widget === "net" ? "upload" : "read";
    const second = widget === "net" ? "download" : "write";
    const direction = custom.direction === first ? 0 : custom.direction === second ? 1 : undefined;
    return { widget, thresholds, direction };
  }
}

function color(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) return fallback;
  return value.toUpperCase();
}

export function isPaired(widget: Slot | null): widget is PairedWidget {
  return widget === "disk" || widget === "temp" || widget === "net";
}

function usesMultipleSeries(widget: Slot | null): boolean {
  return isPaired(widget) || widget === "fans" || widget === "cores" || widget === "power_split";
}

function alertInteger(value: unknown, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
}

function alertSettings(values: unknown): AlertSettings {
  const config = record(values);
  const metric = option(config.metric, ["cpu", "mem.pressure.level"] as const, "cpu");
  const output = option(config.output, ["led", "chime"] as const, "led");
  const threshold = alertInteger(config.threshold, 90, 99);
  const sustain = alertInteger(config.sustain, 30, 600);
  const cooldown = alertInteger(config.cooldown, 60, 600);
  return {
    enabled: config.enabled === true && (config.metric === undefined || config.metric === metric) &&
      threshold !== undefined && sustain !== undefined && cooldown !== undefined &&
      (config.output === undefined || config.output === output),
    metric, threshold: threshold ?? 90, sustain: sustain ?? 30, cooldown: cooldown ?? 60, output,
  };
}

export function normalizeSettings(values: unknown = {}): Settings {
  const root = record(values);
  const widgets = { ...WIDGET_DEFAULTS };
  const rules = new Map<Widget, IdleRule>();
  for (const widget of WIDGETS) {
    const custom = record(root[widget]);
    const rule = idleRule(widget, custom);
    if (rule) rules.set(widget, rule);
    const defaults = WIDGET_DEFAULTS[widget];
    const t1 = Number.isInteger(custom.t1) ? custom.t1 as number : defaults.t1;
    const t2 = Number.isInteger(custom.t2) ? custom.t2 as number : defaults.t2;
    const modes: ColorMode[] = ["fixed", "thresholds"];
    if (defaults.mode === "usage" || defaults.mode === "per_part") modes.push(defaults.mode);
    if (widget === "ram" || widget === "pressure") modes.push("system");
    const mode = option(custom.mode, modes, defaults.mode);
    widgets[widget] = {
      show: typeof custom.show === "boolean" ? custom.show : defaults.show,
      mode: (mode === "thresholds" || mode === "usage") && t1 > t2 ? "fixed" : mode,
      fixed: color(custom.fixed, defaults.fixed),
      low: color(custom.low, defaults.low),
      mid: color(custom.mid, defaults.mid),
      high: color(custom.high, defaults.high),
      t1,
      t2,
      ...(widget === "ram" ? {
        source: option(custom.source, RAM_SOURCES, "used"), showNarrowPressure: custom.show_narrow_pressure === true,
      } : {}),
      ...(widget === "net" ? { units: option(custom.units, NET_UNITS, "bytes") } : {}),
      ...(widget === "temp" ? { units: option(custom.units, TEMP_UNITS, "celsius") } : {}),
      ...(isPaired(widget) ? { showUnits: typeof custom.show_units === "boolean" ? custom.show_units : true } : {}),
    };
  }

  const pages: ConfiguredPage[] = [];
  for (const [index, defaults] of DEFAULT_PAGES.entries()) {
    const number = index + 1;
    const custom = record(root["page_" + number]);
    const chosen = option(custom.layout, LAYOUTS, defaults.layout);
    const idle: (IdleRule | undefined)[] = [];
    const invalidCustom: Widget[] = [];
    const slots = Array.from({ length: LAYOUT_SLOTS[chosen] }, (_, slot) => {
      const selected = option(custom["slot_" + (slot + 1)], WIDGET_OPTIONS, defaults.slots[slot] ?? "none");
      if (selected === "none") return null;
      const widget = selected === RAM_PRESSURE_HISTORY ? "ram" : selected;
      if (!widgets[widget].show) return null;
      idle[slot] = rules.get(widget);
      if (!idle[slot] && record(root[widget]).visibility === "custom") invalidCustom.push(widget);
      // A RAM slot set to memory pressure is the memory pressure widget, with its label and colors.
      return widget === "ram" && widgets.ram.source === "pressure" ? "pressure" : selected;
    });
    if (slots.every((widget) => widget === null)) continue;
    const layout = chosen === "grid" && slots.some(usesMultipleSeries) ? "four" : chosen;
    const page: ConfiguredPage = { number, layout, slots, inRotation: custom.in_rotation !== false };
    if (chosen !== "grid" && chosen !== "full" && !slots.includes(null)) {
      if (idle.some(Boolean)) page.idle = idle;
      if (invalidCustom.length) page.invalidCustom = invalidCustom;
    }
    pages.push(page);
  }

  const rotation = record(root.rotation);
  const dwell = typeof rotation.dwell === "number" && Number.isInteger(rotation.dwell) &&
    rotation.dwell >= 2 && rotation.dwell <= 60 ? rotation.dwell : 5;
  return {
    alerts: alertSettings(root.alerts),
    widgets,
    pages,
    showPercent: record(root.display).show_percent === true,
    rotation: { mode: option(rotation.mode, ROTATION_MODES, "pages"), dwell },
  };
}

/** The pages the dial and rotation walk: the configured pages, or their widgets regrouped in pairs or one per page. */
export function rotationPages({ pages, rotation }: Settings): ConfiguredPage[] {
  if (rotation.mode === "pages") return pages;
  const widgets = [...new Set(pages.flatMap((page) => page.slots))].filter((widget) => widget !== null);
  const eligible = new Set(pages.filter((page) => page.inRotation).flatMap((page) => page.slots));
  const rotating = widgets.filter((widget) => eligible.has(widget));
  // Widgets found only on pages left out of rotation come last, reachable with the dial.
  const held = widgets.filter((widget) => !eligible.has(widget));
  const size = rotation.mode === "pairs" ? 2 : 1;
  const views: ConfiguredPage[] = [];
  for (const [list, inRotation] of [[rotating, true], [held, false]] as const) {
    for (let start = 0; start < list.length; start += size) {
      const slots = list.slice(start, start + size);
      views.push({ number: views.length + 1, layout: slots.length === 2 ? "split" : "full", slots, inRotation });
    }
  }
  return views;
}
