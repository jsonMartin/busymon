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
type Cue = { event: AlertEvent; deadline?: ReturnType<typeof setTimeout> };
const OUTPUT_DEADLINE_MS = 3_000;

function closeOutputWindow(cue: Cue | undefined): boolean {
  if (cue?.deadline === undefined) return false;
  clearTimeout(cue.deadline);
  cue.deadline = undefined;
  return true;
}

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
  private pending: Cue | undefined;
  private inFlight: Cue | undefined;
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
    this.cancel();
    this.cooldown = undefined;
    return true;
  }

  interrupt(): void {
    this.disarm();
    this.discardPending();
  }

  cancel(): void {
    this.interrupt();
    closeOutputWindow(this.inFlight);
    this.inFlight = undefined;
  }

  discardPending(): void {
    if (this.pending !== this.inFlight) closeOutputWindow(this.pending);
    this.pending = undefined;
  }

  private disarm(): void {
    this.armed = false;
    this.firstHigh = undefined;
  }

  get pendingCue(): AlertEvent | undefined {
    return this.pending?.event;
  }

  get needsCueGap(): boolean {
    // Otherwise a new cue still needs a clear and two highs on separate one-second polls.
    return this.armed || this.pending !== undefined;
  }

  setCueInFlight(event: AlertEvent | undefined): void {
    this.inFlight = event && this.pending?.event === event ? this.pending : undefined;
  }

  // A visible blink starts cooldown even if its chime is no longer eligible.
  cueStarted(event: AlertEvent): boolean {
    const cue = this.inFlight?.event === event ? this.inFlight : this.pending;
    if (cue?.event !== event) return false;
    if (this.pending === cue) this.pending = undefined;
    const until = event.last + this.rule.cooldown;
    if (this.seen?.epoch === event.epoch && this.seen.last < until) {
      this.cooldown = { epoch: event.epoch, until };
    }
    return closeOutputWindow(cue);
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
    if (!fresh || (sameEpoch && last < previous.last)) this.interrupt();
    if (sameEpoch && last <= previous.last) return;
    this.seen = { epoch, last };
    if (!fresh || value == null || column === undefined) return;

    if (sameEpoch && last !== previous.last + 1) {
      const bridged = last === previous.last + 2 && high &&
        rows.some((row) => row[0] === last - 1 && isHigh(this.rule, row[column + 1]) === true);
      if (!bridged) this.interrupt();
      else if (this.firstHigh === undefined) this.disarm();
    }
    if (!high) {
      this.discardPending();
      closeOutputWindow(this.inFlight);
      this.armed = true;
      this.firstHigh = undefined;
      return;
    }
    if (!this.armed) return;
    if (this.firstHigh === undefined) {
      // A slow draw reserves cooldown only through its cursor deadline, even across a poll interruption.
      const latest = this.inFlight?.event;
      if (this.cooldown || (latest?.epoch === epoch && last < latest.last + this.rule.cooldown)) {
        this.disarm();
        return;
      }
      this.firstHigh = last;
      return;
    }
    if (last - this.firstHigh < this.rule.sustain) return;
    const event = { metric: this.rule.metric, value, epoch, last };
    this.discardPending();
    const cue: Cue = { event };
    // Firmware timers keep running through wall-clock changes.
    cue.deadline = setTimeout(() => {
      cue.deadline = undefined;
      if (this.pending === cue) this.pending = undefined;
    }, OUTPUT_DEADLINE_MS);
    this.pending = cue;
    this.disarm();
    return event;
  }
}
