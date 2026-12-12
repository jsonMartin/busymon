import type { AlertSample } from "./samples";
import { STALE_MS } from "./samples";
import type { AlertSettings } from "./settings";

export type AlertEvent = Readonly<{
  metric: AlertSettings["metric"];
  value: number;
  epoch: number;
  last: number;
}>;

type Cursor = Pick<AlertSample, "epoch" | "last">;

function isHigh(rule: AlertSettings, value: number | null | undefined): boolean | undefined {
  if (rule.metric === "cpu") {
    if (value == null || value < 0 || value > 1) return undefined;
    return value > rule.threshold / 100;
  }
  if (value === 4) return true;
  if (value === 1 || value === 2) return false;
  return undefined;
}

export class AlertEvaluator {
  private seen: Cursor | undefined;
  private armed = false;
  private firstHigh: number | undefined;
  private readonly pending: AlertEvent[] = [];
  private inFlight: AlertEvent | undefined;
  private cooldown: { epoch: number; until: number } | undefined;

  private rule: AlertSettings;

  constructor(rule: AlertSettings) {
    this.rule = rule;
  }

  setRule(rule: AlertSettings): boolean {
    const previous = this.rule;
    if (rule.enabled === previous.enabled && rule.metric === previous.metric && rule.threshold === previous.threshold &&
        rule.sustain === previous.sustain && rule.cooldown === previous.cooldown && rule.output === previous.output) {
      return false;
    }
    this.rule = rule;
    this.interrupt();
    this.inFlight = undefined;
    this.cooldown = undefined;
    return true;
  }

  interrupt(): void {
    this.disarm();
    this.pending.length = 0;
  }

  private disarm(): void {
    this.armed = false;
    this.firstHigh = undefined;
  }

  get pendingCue(): AlertEvent | undefined {
    return this.pending[0];
  }

  get needsCueGap(): boolean {
    // Otherwise a new cue still needs a clear and two highs on separate one-second polls.
    return this.armed || this.pending.length > 0;
  }

  setCueInFlight(event: AlertEvent | undefined): void {
    this.inFlight = event;
  }

  cueStarted(event: AlertEvent): boolean {
    if (this.pendingCue !== event && this.inFlight !== event) return false;
    if (this.pendingCue === event) this.pending.shift();
    const until = event.last + this.rule.cooldown;
    if (this.seen?.epoch === event.epoch && this.seen.last < until) {
      this.cooldown = { epoch: event.epoch, until };
    }
    return true;
  }

  evaluate({ epoch, last, age, cur, columns, rows }: AlertSample): AlertEvent | undefined {
    if (!this.rule.enabled) return;
    const previous = this.seen;
    const sameEpoch = previous?.epoch === epoch;
    if (!sameEpoch) this.interrupt();

    // Empty replies have no sample position from which a new epoch can count cooldown.
    if (age !== null && this.cooldown && this.cooldown.epoch !== epoch) {
      this.cooldown = { epoch, until: last + this.rule.cooldown };
    }
    if (this.cooldown?.epoch === epoch && last >= this.cooldown.until) this.cooldown = undefined;

    const column = columns.get(this.rule.metric);
    const value = column === undefined ? undefined : cur[column];
    const high = isHigh(this.rule, value);
    const fresh = age !== null && age < STALE_MS && high !== undefined;
    if (!fresh || (sameEpoch && last < previous.last)) this.disarm();
    if (sameEpoch && last <= previous.last) return;
    this.seen = { epoch, last };
    if (!fresh || value == null || column === undefined) return;

    if (sameEpoch && last !== previous.last + 1) {
      const bridged = last === previous.last + 2 && this.firstHigh !== undefined && high &&
        rows.some((row) => row[0] === last - 1 && isHigh(this.rule, row[column + 1]) === true);
      if (!bridged) this.disarm();
    }
    if (!high) {
      this.armed = true;
      this.firstHigh = undefined;
      return;
    }
    if (!this.armed) return;
    if (this.firstHigh === undefined) {
      // A slow draw reserves cooldown only through its cursor deadline, even across a poll interruption.
      const latest = this.pending[this.pending.length - 1] ?? this.inFlight;
      if (this.cooldown || (latest?.epoch === epoch && last < latest.last + this.rule.cooldown)) {
        this.disarm();
        return;
      }
      this.firstHigh = last;
      return;
    }
    if (last - this.firstHigh < this.rule.sustain) return;
    const event = { metric: this.rule.metric, value, epoch, last };
    this.pending.push(event);
    this.disarm();
    return event;
  }
}
