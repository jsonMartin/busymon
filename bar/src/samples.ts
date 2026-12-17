import { RAM_PRESSURE_HISTORY, WIDGETS } from "./settings";
import { PRESSURE_LEVELS } from "./colors";
import type { IdleRule, Page, RamSource, Widget } from "./settings";

export const POLL_MS = 1000;
export const LATE_MS = 1500;
// A sample can be a second old when it is fetched and the Bar fetches once a second, so a healthy reading
// reaches about 2 s of age before the next one replaces it.
export const STALE_MS = 3000;
export const MAX_IDS = 48;
export const HISTORY_SIZE = 72;
export const MEMORY_PRESSURE_LEVEL = "mem.pressure.level";
export const CATALOGUE = "http://10.0.4.21:47210/v2/metrics";
const SAMPLES = "http://10.0.4.21:47210/v2/samples";
const ID = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+){0,2}$/;
const DEFAULT_POWER_SCALE_WATTS = 150;
const MIN_POWER_SCALE_WATTS = 20;
const MAX_POWER_SCALE_WATTS = 500;

type Candidate = { ids: readonly string[]; label?: string };
type MetricFamily = "fans" | "cores";
const WIDGET_METRICS: Record<Exclude<Widget, MetricFamily>, readonly Candidate[]> = {
  cpu: [{ ids: ["cpu"] }],
  gpu: [{ ids: ["gpu"] }],
  ram: [{ ids: ["mem.used"] }],
  power: [{ ids: ["power.sys"], label: "PWR" }, { ids: ["power.chip"], label: "CHIP" }],
  disk: [{ ids: ["disk.0.r", "disk.0.w"], label: "SSD" }, { ids: ["disk.r", "disk.w"], label: "DISK I/O" }],
  temp: [{ ids: ["temp.cpu", "temp.gpu"] }],
  net: [{ ids: ["net.tx", "net.rx"] }],
  pressure: [{ ids: ["mem.pressure"] }],
  power_split: [{ ids: ["power.cpu", "power.gpu", "power.ane", "power.sys"] }],
};

export function familyMetricIds(metrics: ReadonlyMap<string, Metric>, widget: MetricFamily): string[] {
  const ids: string[] = [];
  for (const [id, metric] of metrics) {
    const matches = widget === "fans" ? metric.name === "hw.fan.speed"
      : metric.name === "system.cpu.utilization" && metric.logicalNumber !== undefined;
    if (matches) ids.push(id);
  }
  return ids;
}

export function pageMetricIds(
  pages: readonly Page[], metrics: ReadonlyMap<string, Metric> = EMPTY_METRICS, ramSource?: RamSource,
  alertMetric?: string,
): string[] {
  const slots = new Set(pages.flatMap((page) => page.slots));
  // A RAM slot rendered as pressure can still use percent used for visibility.
  if (slots.has(RAM_PRESSURE_HISTORY) || pages.some(page => page.idle?.some(rule => rule?.widget === "ram" && !rule.pressure))) {
    slots.add("ram");
  }
  const pressureHistory = pages.some((page) => page.layout !== "grid" && page.slots.includes(RAM_PRESSURE_HISTORY));
  if (pressureHistory || ramSource === "alternate" && slots.has("ram")) slots.add("pressure");
  const ids = alertMetric === undefined ? [] : [alertMetric];
  for (const widget of WIDGETS) {
    if (!slots.has(widget) || widget === "fans" || widget === "cores") continue;
    for (const candidate of WIDGET_METRICS[widget]) ids.push(...candidate.ids);
  }
  if ((slots.has("ram") || slots.has("pressure")) && metrics.has(MEMORY_PRESSURE_LEVEL)) {
    ids.push(MEMORY_PRESSURE_LEVEL);
  }
  // Keep all fixed-series widgets in the projection before filling the family slots.
  if (slots.has("fans")) {
    const fans = familyMetricIds(metrics, "fans");
    const compact = pages.some((page) => page.layout !== "full" && page.slots.includes("fans"));
    ids.push(...(compact ? fans : fans.slice(0, 2)));
  }
  if (slots.has("cores")) ids.push(...familyMetricIds(metrics, "cores"));
  return [...new Set(ids)].slice(0, MAX_IDS);
}

export type Reading = readonly (number | null)[];
type HistoryRow = readonly [position: number, ...columns: (number | null)[]];
export type AlertSample = Readonly<{
  epoch: number;
  last: number;
  age: number | null;
  cur: Reading;
  columns: ReadonlyMap<string, number>;
  rows: readonly HistoryRow[];
}>;
type Metric = { name: string; unit: string; max?: number; logicalNumber?: number; fanNumber?: string };
type Catalogue = { epoch: number; metrics: Map<string, Metric>; needsRefresh?: boolean };
const EMPTY_METRICS: ReadonlyMap<string, Metric> = new Map();

export type Frame = {
  current: Reading | undefined;
  latest: Reading | undefined;
  history: readonly (HistoryRow | undefined)[];
  recent: readonly HistoryRow[];
  columns: ReadonlyMap<string, number>;
  metrics: ReadonlyMap<string, Metric>;
  ramTotal: number | undefined;
  powerScaleWatts: number;
};

export function widgetSource(
  frame: Pick<Frame, "latest" | "columns" | "recent">, widget: keyof typeof WIDGET_METRICS,
): Candidate | undefined {
  const candidates = WIDGET_METRICS[widget];
  if (candidates.length === 1) return candidates[0];
  return candidates.find(({ ids }) => ids.some((id) => {
    const index = frame.columns.get(id);
    return index !== undefined && (frame.latest?.[index] != null ||
      frame.recent.some((row) => row[index + 1] != null));
  }));
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid feed response");
  }
  return value as Record<string, unknown>;
}

function cursor(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error("Invalid sample cursor, epoch or age");
}

function powerScaleWatts(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { source, watts } = value as Record<string, unknown>;
  if ((source === "table" || source === "estimate") &&
      typeof watts === "number" && watts >= MIN_POWER_SCALE_WATTS && watts <= MAX_POWER_SCALE_WATTS) return watts;
  return undefined;
}

function metricId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 && ID.test(value);
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function reading(columns: unknown, offset: 0 | 1, descriptors: (Metric | undefined)[], systemPower: number): Reading {
  if (!Array.isArray(columns) || columns.length !== descriptors.length + offset) {
    throw new Error("Invalid sample columns");
  }
  for (const [column, metric] of descriptors.entries()) {
    const value: unknown = columns[column + offset];
    if (value === null) continue;
    const ratio = metric?.name === "system.cpu.utilization" || metric?.name === "hw.gpu.utilization" ||
      metric?.name === "busymon.memory.pressure";
    const nonnegative = ratio || metric?.unit === "By" || metric?.unit === "By/s" ||
      metric?.unit === "W" || metric?.unit === "rpm";
    if (typeof value !== "number" || !Number.isFinite(value) ||
        (nonnegative && value < 0) || (ratio && value > 1)) {
      throw new Error("Invalid metric value");
    }
  }
  // Older companions can send zero for an unavailable system power sensor.
  if (systemPower >= 0 && columns[systemPower + offset] === 0) {
    const normalized = columns.slice();
    normalized[systemPower + offset] = null;
    return normalized;
  }
  return columns;
}

type Activity = { rule: IdleRule; visible: boolean; streak: number; at?: number };

function expired(state: Activity, now: number): boolean {
  return state.at !== undefined && now - state.at >= 5_000;
}

export class SampleWindow {
  private requested: string[] = [];
  private catalogue: Catalogue | undefined;
  private last = 0;
  private activity = new Map<Widget, Activity>();
  private invalidCustom = new Set<Widget>();
  private sampledAt: number | undefined;
  // Outlives projection resets so a delayed copy of an already-seen sample cannot look newer.
  private seen: { epoch: number; last: number; at: number } | undefined;
  private current: Reading | undefined;
  private powerScale: { epoch: number; watts: number } | undefined;
  private cols: string[] | undefined;
  private columns = new Map<string, number>();
  private rows = new Array<HistoryRow | undefined>(HISTORY_SIZE);

  readonly step: 1 | 5;

  constructor(step: 1 | 5 = 1) {
    this.step = step;
  }

  configure(ids: string[]): void {
    const requested = ids.slice(0, MAX_IDS);
    if (sameIds(this.requested, requested)) return;
    this.requested = requested;
    this.reset();
  }

  configurePages(pages: readonly Page[], ramSource?: RamSource, alertMetric?: string): void {
    const metrics = this.metrics;
    const ids = pageMetricIds(pages, metrics, ramSource, this.step === 1 ? alertMetric : undefined);
    // One registered metric keeps feed freshness measurable even with no widget readings.
    const fallback = metrics.keys().next().value;
    this.configure(fallback === undefined || ids.some((id) => metrics.has(id)) ? ids : [fallback]);
    const next = new Map<Widget, Activity>();
    for (const page of pages) {
      if (!page.idle) continue;
      for (const rule of page.idle) {
        if (!rule || next.has(rule.widget)) continue;
        const prior = this.activity.get(rule.widget);
        // Custom thresholds are re-created on each settings read. Compare values to preserve streaks.
        next.set(rule.widget, prior && prior.rule.direction === rule.direction && prior.rule.pressure === rule.pressure &&
          prior.rule.thresholds[0] === rule.thresholds[0] && prior.rule.thresholds[1] === rule.thresholds[1]
          ? prior : { rule, visible: prior?.visible ?? this.invalidCustom.has(rule.widget), at: prior?.at, streak: 0 });
      }
    }
    // An invalid pair forces the tile on. Keep it on when the second field is corrected.
    this.invalidCustom = new Set(pages.flatMap(page => page.invalidCustom ?? []));
    this.activity = next;
  }

  get metrics(): ReadonlyMap<string, Metric> {
    return this.catalogue?.metrics ?? EMPTY_METRICS;
  }

  private reset(newSession = false): void {
    this.last = 0;
    if (newSession) this.invalidCustom.clear();
    // Changing the requested columns breaks continuity but does not establish idle activity.
    for (const state of this.activity.values()) {
      state.streak = 0;
      if (newSession) {
        state.visible = false;
        state.at = undefined;
      }
    }
    this.sampledAt = undefined;
    this.current = undefined;
    this.cols = undefined;
    this.columns = new Map();
    this.rows.fill(undefined);
  }

  url(): string {
    const catalogue = this.catalogue;
    if (!catalogue || catalogue.needsRefresh || !this.requested.some((id) => catalogue.metrics.has(id))) return CATALOGUE;
    const query = `${SAMPLES}?step=${this.step}&m=${this.requested.join(",")}`;
    return this.cols && this.last > 0 ? `${query}&after=${this.last}` : query;
  }

  acceptCatalogue(body: unknown): void {
    const data = object(body);
    if (data.v !== 2 || !Array.isArray(data.metrics)) throw new Error("Invalid metric catalogue");
    const epoch = cursor(data.epoch);
    const metrics = new Map<string, Metric>();
    for (const value of data.metrics) {
      const { id, name, unit, max, attrs } = object(value);
      if (!metricId(id) || typeof name !== "string" || typeof unit !== "string" || metrics.has(id)) {
        throw new Error("Invalid metric descriptor");
      }
      const ceiling = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : undefined;
      const attributes = (attrs && typeof attrs === "object" ? attrs : {}) as Record<string, unknown>;
      const core = attributes["cpu.logical_number"];
      const hardware = attributes["hw.id"];
      metrics.set(id, {
        name, unit, max: ceiling,
        logicalNumber: typeof core === "number" && Number.isSafeInteger(core) && core >= 0 ? core : undefined,
        fanNumber: typeof hardware === "string" ? /^fan(\d+)$/.exec(hardware)?.[1] : undefined,
      });
    }
    if (this.catalogue?.epoch !== epoch) this.reset(true);
    if (this.powerScale?.epoch !== epoch) this.powerScale = undefined;
    this.catalogue = { epoch, metrics };
  }

  accept(body: unknown, arrivedAt: number | undefined, onAlertSample?: (sample: AlertSample) => void): boolean {
    const data = object(body);
    if (!this.catalogue || data.v !== 2 || data.step !== this.step) {
      throw new Error("Unsupported sample version or step");
    }
    if (cursor(data.epoch) !== this.catalogue.epoch) {
      if (arrivedAt !== undefined) {
        this.catalogue = undefined;
        this.reset(true);
      } else if (onAlertSample) {
        // Refresh the alert projection on the next poll without erasing the last timely widget frame.
        this.catalogue.needsRefresh = true;
      }
      return false;
    }

    const { cols, missing, rows } = data;
    if (!Array.isArray(cols) || !Array.isArray(missing) || !Array.isArray(rows) || rows.length > HISTORY_SIZE) {
      throw new Error("Invalid sample history");
    }
    const known = new Set(cols);
    const unknown = new Set(missing);
    if (!sameIds(this.requested.filter((id) => known.has(id)), cols) ||
        unknown.size !== missing.length || missing.some((id) => !this.requested.includes(id)) ||
        cols.length + missing.length !== this.requested.length ||
        cols.some((id) => unknown.has(id))) {
      throw new Error("Invalid sample projection");
    }
    if (this.cols && !sameIds(this.cols, cols)) {
      // Rows from a different projection cannot supply an incremental window.
      if (arrivedAt !== undefined) this.reset();
      return false;
    }

    const last = cursor(data.last);
    const age = data.age === null ? null : cursor(data.age);
    if (last < this.last) throw new Error("Sample cursor moved backwards");
    const descriptors = cols.map((id) => this.catalogue?.metrics.get(id));
    const systemPower = cols.indexOf("power.sys");
    const current = reading(data.cur, 0, descriptors, systemPower);
    let previous = Math.max(this.last, last - HISTORY_SIZE);
    const acceptedRows = Array.from(rows, (entry) => {
      const row = reading(entry, 1, descriptors, systemPower);
      const position = cursor(row[0]);
      if (position <= previous || position > last) throw new Error("Invalid sample row position");
      previous = position;
      return row as HistoryRow;
    });

    const columns = this.cols ? this.columns : new Map(cols.map((id, index) => [id, index]));
    // A late poll can supply alert input without replacing the widget window.
    if (onAlertSample && this.step === 1) {
      onAlertSample({ epoch: this.catalogue.epoch, last, age, cur: current, columns, rows: acceptedRows });
    }
    if (arrivedAt === undefined) return false;

    for (let i = Math.max(this.last + 1, last - HISTORY_SIZE + 1); i <= last; i++) {
      this.rows[i % HISTORY_SIZE] = undefined;
    }
    // Retain the validated rows so the Bar stores one copy of the history.
    for (const row of acceptedRows) this.rows[row[0] % HISTORY_SIZE] = row;
    this.columns = columns;
    this.cols = cols;
    const prior = this.last;
    this.last = last;
    this.current = current;
    if (!this.powerScale && age !== null && systemPower >= 0) {
      this.powerScale = {
        epoch: this.catalogue.epoch,
        watts: powerScaleWatts(data.power_scale) ?? DEFAULT_POWER_SCALE_WATTS,
      };
    }
    // The companion measures age as it answers, so arrival minus age ignores request latency. A delayed
    // repeat of the same sample estimates the same moment later, so it cannot make that sample look newer.
    const estimate = age === null ? undefined : arrivedAt - age;
    const seen = this.seen?.epoch === this.catalogue.epoch && this.seen.last === last ? this.seen.at : undefined;
    this.sampledAt = estimate === undefined || seen === undefined ? estimate : Math.min(seen, estimate);
    if (this.sampledAt !== undefined) this.seen = { epoch: this.catalogue.epoch, last, at: this.sampledAt };
    // A restarted companion can report cursor zero until its first measurement.
    if (this.step === 1 && this.activity.size) {
      for (const state of this.activity.values()) state.at ??= arrivedAt;
      if (last === prior) return this.sampledAt !== undefined;
      const at = this.sampledAt;
      const fresh = at !== undefined && arrivedAt - at < LATE_MS;
      const skipped = fresh && prior > 0 && last === prior + 2 ? acceptedRows.find(row => row[0] === last - 1) : undefined;
      for (const state of this.activity.values()) {
        if (expired(state, arrivedAt)) {
          state.visible = state.rule.widget === "ram";
          state.streak = 0;
        } else if (!fresh || (last !== prior + 1 && !skipped)) state.streak = 0;
      }
      if (fresh) {
        if (skipped) this.trackActivity(skipped.slice(1), last - 1, at - POLL_MS);
        this.trackActivity(current, last, at);
      }
    }
    return this.sampledAt !== undefined;
  }

  visiblePage(page: Page, now: number): Page {
    const { idle } = page;
    if (!idle) return page;
    const slots = page.slots.filter((_, i) => {
      const rule = idle[i];
      const state = rule && this.activity.get(rule.widget);
      return !state || (expired(state, now) ? state.rule.widget === "ram" : state.visible);
    });
    if (slots.length === page.slots.length) return page;
    if (!slots.length) slots.push(page.slots[0]);
    return { layout: slots.length === 1 ? "full" : slots.length === 2 ? "split" : "three", slots };
  }

  private trackActivity(latest: Reading, last: number, at: number): void {
    const read = (id: string) => {
      const column = this.columns.get(id);
      return column === undefined ? null : latest[column];
    };
    for (const state of this.activity.values()) {
      const { widget, thresholds: [show, hide], pressure, direction } = state.rule;
      let value: number | null;
      let complete = true;
      if (widget === "ram") {
        if (pressure) {
          value = read(MEMORY_PRESSURE_LEVEL);
          if (value !== null && !PRESSURE_LEVELS.includes(value)) value = null;
        } else {
          const used = read("mem.used");
          const total = this.metrics.get("mem.used")?.max;
          value = used !== null && total !== undefined ? used / total : null;
        }
      } else if (widget === "net" || widget === "disk") {
        const ids = widget === "net" ? WIDGET_METRICS.net[0].ids
          : widgetSource({ latest, columns: this.columns, recent: this.recentRows(last) }, widget)?.ids;
        if (!ids) value = null;
        else if (direction !== undefined) value = read(ids[direction]);
        else {
          const first = read(ids[0]);
          const second = read(ids[1]);
          // A single busy lane proves activity, but quiet requires both readings.
          complete = first !== null && second !== null;
          value = first === null ? second : second === null ? first : Math.max(first, second);
        }
      } else {
        value = read(widget);
      }
      if (value === null) {
        state.streak = 0;
        continue;
      }
      if (state.at === undefined || at - state.at >= STALE_MS) state.streak = 0;
      state.at = at;
      const qualifies = state.visible ? complete && value <= hide : value >= show;
      state.streak = qualifies ? state.streak + 1 : 0;
      if (state.streak === (state.visible ? 15 : 3)) {
        state.visible = !state.visible;
        state.streak = 0;
      }
    }
  }

  get sampleTime(): number | undefined {
    return this.sampledAt;
  }

  // Use companion ticks for source selection and local age for dashes and graph gaps.
  private recentRows(last: number): HistoryRow[] {
    const recent: HistoryRow[] = [];
    for (let position = last; position > Math.max(0, last - 3); position--) {
      const row = this.rows[position % HISTORY_SIZE];
      if (row) recent.push(row);
    }
    return recent;
  }

  frame(now: number): Frame {
    const age = this.sampledAt === undefined ? 0 : now - this.sampledAt;
    const gaps = Math.min(HISTORY_SIZE, Math.max(0, Math.floor((age - STALE_MS) / (POLL_MS * this.step)) + 1));
    const history = Array.from({ length: HISTORY_SIZE }, (_, index) => {
      const distance = HISTORY_SIZE - 1 - index - gaps;
      const position = this.last - distance;
      if (distance < 0 || position <= 0) return undefined;
      return this.rows[position % HISTORY_SIZE];
    });
    const latest = this.sampledAt === undefined ? undefined : this.current;
    return {
      current: age >= STALE_MS ? undefined : latest,
      latest,
      history,
      recent: latest && this.step === 1 ? this.recentRows(this.last) : [],
      columns: this.columns,
      metrics: this.metrics,
      ramTotal: this.catalogue?.metrics.get("mem.used")?.max,
      powerScaleWatts: this.powerScale?.watts ?? DEFAULT_POWER_SCALE_WATTS,
    };
  }
}
