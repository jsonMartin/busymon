import type { AlertSample } from "./samples";
import type { AlertSettings } from "./settings";

const ALERT_STALE_MS = 3_000;
const MS_PER_SECOND = 1_000;

export type AlertEvent = Readonly<{
  metric: AlertSettings["metric"];
  value: number;
  epoch: number;
  last: number;
}>;

export type AlertClockReading = Readonly<{ ms: number; continuity: number }>;

export interface VerifiedAlertClock {
  readonly maxReadErrorMs: number;
  // Use a common elapsed-time origin across interruptions. Change continuity after
  // a detected clock step and return no reading while elapsed time is unverifiable.
  read(): AlertClockReading | undefined;
}

type Bounds = { earliest: number; latest: number; evaluated: AlertClockReading };
type SeenSample = { epoch: number; last: number; bounds: Bounds | undefined };

function isHigh(rule: AlertSettings, value: number | null | undefined): boolean | undefined {
  if (rule.metric === "cpu") {
    if (value == null || !Number.isFinite(value) || value < 0 || value > 1) return undefined;
    return value > rule.threshold / 100;
  }
  if (value === 4) return true;
  if (value === 1 || value === 2) return false;
  return undefined;
}

export class AlertEvaluator {
  private rule: AlertSettings;
  private readonly clock: VerifiedAlertClock;
  private seen: SeenSample | undefined;
  private armed = false;
  private firstHigh: { latest: number; last: number } | undefined;
  private pending: { event: AlertEvent; emittedAt: AlertClockReading } | undefined;
  private cooldown: { until: number; continuity: number; expired: boolean } | "awaiting-clock" | undefined;

  constructor(rule: AlertSettings, clock: VerifiedAlertClock) {
    this.rule = rule;
    this.clock = clock;
  }

  setRule(rule: AlertSettings): void {
    const previous = this.rule;
    if (rule.enabled === previous.enabled && rule.metric === previous.metric && rule.threshold === previous.threshold &&
        rule.sustain === previous.sustain && rule.cooldown === previous.cooldown) return;
    this.rule = rule;
    this.interrupt();
    this.pending = undefined;
    this.cooldown = undefined;
  }

  // Call when the live feed is lost, rejected or replaced by a simulated feed.
  interrupt(): void {
    this.armed = false;
    this.firstHigh = undefined;
  }

  // The event is available before output. Measure cooldown at the actual cue start.
  cueStarted(event: AlertEvent): void {
    if (this.pending?.event !== event) return;
    const { emittedAt } = this.pending;
    this.pending = undefined;
    this.cooldown = "awaiting-clock";
    const now = this.clock.read();
    if (now && Number.isFinite(now.ms) &&
        (now.continuity !== emittedAt.continuity || now.ms >= emittedAt.ms)) this.startCooldown(now);
  }

  private startCooldown(now: AlertClockReading): void {
    this.cooldown = {
      until: now.ms + this.clock.maxReadErrorMs + this.rule.cooldown * MS_PER_SECOND,
      continuity: now.continuity,
      expired: false,
    };
  }

  evaluate(
    sample: AlertSample, sent: AlertClockReading | undefined, received: AlertClockReading | undefined,
  ): AlertEvent | undefined {
    if (!this.rule.enabled) return;
    const { epoch, last } = sample;
    const now = this.clock.read();
    const q = this.clock.maxReadErrorMs;
    const previous = this.seen;
    const previousBounds = previous?.bounds;
    const validClock = sent && received && now && Number.isFinite(q) && q >= 0 &&
      Number.isFinite(sent.ms) && Number.isFinite(received.ms) && Number.isFinite(now.ms) &&
      sent.continuity === received.continuity && sent.continuity === now.continuity &&
      sent.ms <= received.ms && received.ms <= now.ms;
    // Record expiry before a later clock step, but keep the deadline: a late high on this clock can predate it.
    if (now && Number.isFinite(now.ms) && q >= 0 && this.cooldown && this.cooldown !== "awaiting-clock" &&
        this.cooldown.continuity === now.continuity && now.ms - q >= this.cooldown.until) {
      this.cooldown.expired = true;
    }
    if (validClock && this.cooldown &&
        (this.cooldown === "awaiting-clock" || this.cooldown.continuity !== now.continuity)) {
      if (this.cooldown !== "awaiting-clock" && this.cooldown.expired) {
        this.cooldown = undefined;
      } else {
        // A reading in the recovered interval is a safe upper bound for starting a full cooldown.
        this.startCooldown(now);
      }
    }
    const uninterrupted = validClock && previousBounds && sent.continuity === previousBounds.evaluated.continuity &&
      sent.ms >= previousBounds.evaluated.ms && now.ms + q - previousBounds.earliest < ALERT_STALE_MS;
    if (!uninterrupted || previous?.epoch !== epoch) this.interrupt();
    if (previous?.epoch === epoch && last <= previous.last) {
      if (last < previous.last) this.interrupt();
      return;
    }

    // Wire age is rounded down, and the companion prepares the reply between send and receive.
    const earliest = validClock ? sent.ms - q - sample.age - 1 : -Infinity;
    const bounds = validClock && now.ms + q - earliest < ALERT_STALE_MS
      ? { earliest, latest: received.ms + q - sample.age, evaluated: now }
      : undefined;
    this.seen = { epoch, last, bounds };
    const column = sample.columns.get(this.rule.metric);
    const value = column === undefined ? undefined : sample.cur[column];
    const high = isHigh(this.rule, value);
    if (!bounds || column === undefined || value == null || high === undefined) {
      this.interrupt();
      return;
    }

    if (uninterrupted && previous?.epoch === epoch && last !== previous.last + 1) {
      const bridged = last === previous.last + 2 && this.firstHigh && high &&
        sample.rows.some((row) => row[0] === last - 1 && isHigh(this.rule, row[column + 1]) === true);
      if (!bridged) this.interrupt();
    }
    if (!high) {
      this.armed = true;
      this.firstHigh = undefined;
      return;
    }
    if (!this.armed) return;
    if (!this.firstHigh) {
      if (this.pending || this.cooldown === "awaiting-clock" ||
          (this.cooldown && bounds.earliest < this.cooldown.until)) {
        this.interrupt();
        return;
      }
      this.cooldown = undefined;
      this.firstHigh = { latest: bounds.latest, last };
      return;
    }
    if (last - this.firstHigh.last < this.rule.sustain ||
        bounds.earliest - this.firstHigh.latest < this.rule.sustain * MS_PER_SECOND) return;
    const event = { metric: this.rule.metric, value, epoch, last };
    this.pending = { event, emittedAt: bounds.evaluated };
    this.interrupt();
    return event;
  }
}
