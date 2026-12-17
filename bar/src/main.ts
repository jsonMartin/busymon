import { device } from "@shared/device";
import { AlertEvaluator } from "./alerts";
import manifest from "./appmeta/manifest.json";
import { DEMO_CATALOGUE, DEMO_COLS, demoBody } from "./demo";
import { type AlertSample, CATALOGUE, HISTORY_SIZE, LATE_MS, POLL_MS, SampleWindow } from "./samples";
import { normalizeSettings, RAM_PRESSURE_HISTORY, rotationPages, SETTINGS_REFRESH_MS, SETTINGS_VERSION } from "./settings";
import type { ConfiguredPage, Layout, Settings } from "./settings";
import { DEMO_OVERLAY, renderMessage, renderTiles, TILE_IDS } from "./tiles";

const application_name = manifest.id;
const NO_MAC_FRAMES = [["NO MAC", "RUN COMPANION"], ["NO MAC", "OK > DEMO"]] as const;
const NO_MAC_FRAME_MS = 3_000;
const RAM_READING_MS = 3_000;
const WELCOME = ["WELCOME TO", "BUSYMON"] as const;
const WELCOME_KEY = "welcomed";
const WELCOME_MS = 3_000;
const TOAST_MS = 1_500;
const ALERT_CUE_SECONDS = 2;
const ALERT_CUE_MS = ALERT_CUE_SECONDS * 1_000;
const ALERT_GAP_MS = 250;
const DEVICE_TIMEOUT_MS = 3_000;
// Allow 2 s of cue time after acknowledgement plus the 3 s request deadline for earlier pixels.
const ALERT_BACKSTOP_SECONDS = DEVICE_TIMEOUT_MS / 1_000 + ALERT_CUE_SECONDS;
const ALERT_CHIME = "sounds/threshold-chime.snd";
// The 420 ms asset can start after the speaker's 100 ms amplifier warmup.
const CHIME_WINDOW_MS = 520;
const ROTATE_KEY = "rotate";
const DWELL_KEY = "dwell";
const DWELL_STEPS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 45, 60];
const PAGE_KEY = "page";
// Each storage write rewrites the app's saved data in flash, so a page is saved once the dial rests.
const PAGE_SAVE_MS = 3_000;
const pageKey = (page: ConfiguredPage) => `${page.number} ${page.slots.join()}`;

type AlertCue = {
  timer: ReturnType<typeof setTimeout>;
  fallback: ReturnType<typeof setInterval>;
};

async function withDeadline<T>(
  operation: string, request: Promise<T>, check?: (response: T) => Promise<void>,
): Promise<T> {
  // Firmware 1.5.1's AbortController has neither signal nor abort(), so stop waiting instead of cancelling.
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => reject(new Error(`${operation} timed out`)), DEVICE_TIMEOUT_MS);
  });
  try {
    const response = await Promise.race([request, timeout]);
    // Only an on-time reply can change cue or chime state. Its body shares the original deadline.
    if (check) await Promise.race([check(response), timeout]);
    return response;
  } finally {
    clearTimeout(deadline);
  }
}

// Firmware responses lack clone(), and the SDK can retry a rejected cue after cancellation or expiry.
async function deviceRequest(
  path: string, method: "POST" | "DELETE", body: object, onError: (response: Response) => Promise<void>,
): Promise<void> {
  const request = fetch(new Request(`${device.addr}/api/${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-API-Sem-Ver": device.apiSemver || manifest.api_version },
    body: JSON.stringify(body),
  }));
  await withDeadline(`${method} ${path}`, request, async response => {
    if (!response.ok) await onError(response);
  });
}

function clearOwnedDisplay(): Promise<void> {
  return deviceRequest("display/draw", "DELETE", { application_name }, async (response) => {
    const body = await response.json().catch(() => undefined) as { error?: string } | undefined;
    if (response.status === 400 && body?.error === "this application_name is currently not displaying anything") return;
    throw new Error(body?.error || `Display clear HTTP ${response.status}`);
  });
}

function main(): void {
  const samples = new SampleWindow();
  let demo: SampleWindow | undefined;
  let demoPosition = 0;
  let demoStartedAt = 0;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  // JerryScript has no monotonic clock. A backward wall-clock step pauses this clock instead of reviving
  // stale readings or postponing NO MAC; a forward step counts as elapsed time until the next sample.
  let wallAt = Date.now();
  let elapsed = wallAt;
  function clock(): number {
    const wall = Date.now();
    if (wall > wallAt) elapsed += wall - wallAt;
    wallAt = wall;
    return elapsed;
  }
  const startedAt = clock();
  let ramAlternateAt = startedAt;
  let alternateRamPressure = false;
  // When the newest sample was taken; only samples, not catalogues or empty replies, keep NO MAC away.
  let freshAt: number | undefined;
  let settings: Settings | undefined;
  let pages: ConfiguredPage[] = [];
  let pageIndex = 0;
  // Start turns rotation off and on; the choice survives relaunches.
  let rotating = stored(ROTATE_KEY) !== "off";
  let dwell: number;
  let savedDwell = stored(DWELL_KEY);
  // BusyMon reopens on the page last chosen with the dial or left with Back; automatic rotation never saves.
  let savedPage = stored(PAGE_KEY);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  // The first launch after install greets the user before readings or DEMO appear. Without working storage the
  // welcome could never be recorded as shown, so it is skipped rather than repeated on every launch.
  let firstLaunch = false;
  try {
    firstLaunch = globalThis.localStorage?.getItem(WELCOME_KEY) === null;
  } catch (error) {
    report(error);
  }
  let welcomeUntil = firstLaunch && store(WELCOME_KEY, "1") ? startedAt + WELCOME_MS : undefined;
  // Without a companion, BusyMon starts in DEMO until a sample arrives. OK out of DEMO shows NO MAC until a current
  // sample arrives, even if a stale one keeps the usual NO MAC deadline in the future.
  let demoDeclined = false;
  // Only a current sample proves the companion is live; a stale first reply must not keep DEMO from starting.
  let liveSeen = false;
  let shownAt = startedAt;
  // While set, the Start notice covers the page until the timer clears it.
  let toastAt: number | undefined;
  let nextSettingsReadAt = 0;
  let settingsPending = false;
  let displayed: { layout: Layout | "message" | "rotate-on" | "rotate-off" | "alert"; tiles: string[]; overlay: boolean } | undefined;
  let displayUncertain = false;
  let stopped = false;
  let pollStarted: number | undefined;
  let draw: Promise<void> | undefined;
  let widgetTimedOut = false;
  let drawPending = false;
  let alerts: AlertEvaluator | undefined;
  let alertRevision = 0;
  let cue: AlertCue | undefined;
  let chime: { timer?: ReturnType<typeof setTimeout> } | undefined;
  const sampleErrors = new Set<string>();
  let frameAt = startedAt;

  function report(error: unknown): void {
    console.error(`${application_name}: ${error instanceof Error ? error.message : String(error)}`);
  }

  // A timed-out poll can still produce a different error when the request finishes.
  function sampleError(message: string): void {
    if (sampleErrors.has(message)) return;
    report(message);
    // fetch's messages are not a fixed set, and DEMO may never see a good sample.
    if (sampleErrors.size >= 16) sampleErrors.delete(sampleErrors.values().next().value!);
    sampleErrors.add(message);
  }

  function noMacAt(): number {
    return freshAt === undefined ? startedAt + 3_000 : freshAt + 15_000;
  }

  function cancelFade(): void {
    if (fadeTimer === undefined) return;
    clearTimeout(fadeTimer);
    fadeTimer = undefined;
  }

  function overlayFrame() {
    const phase = (clock() - demoStartedAt) % 10_000;
    const fade = Math.max(0, Math.min(1, (phase - 5_000) / 1_000, (10_000 - phase) / 1_000));
    const delay = phase < 5_000 ? 5_000 - phase : phase >= 6_000 && phase < 9_000 ? 9_000 - phase : 100;
    fadeTimer = setTimeout(() => {
      fadeTimer = undefined;
      redraw(frameAt, true);
    }, delay);
    return { ...DEMO_OVERLAY, opacity: Math.round(80 - 60 * fade) };
  }

  async function writeWidgets(operation: string, request: Promise<unknown>): Promise<void> {
    // Unlike a cue, a widget has no firmware expiry. Keep writes ordered even after reporting a timeout.
    const deadline = setTimeout(() => {
      widgetTimedOut = true;
      report(new Error(`${operation} timed out`));
    }, DEVICE_TIMEOUT_MS);
    try {
      await request;
      widgetTimedOut = false;
    } finally {
      clearTimeout(deadline);
    }
  }

  async function paint(now: number, fadeOnly: boolean): Promise<void> {
    if (stopped || !settings || cue) return;
    cancelFade();
    // Fade only the small overlay between polls, through the same draw queue as page changes.
    if (fadeOnly && demo && displayed?.overlay && !displayUncertain && toastAt === undefined) {
      await writeWidgets("POST display/draw", device.DisplayDraw({ application_name, priority: 50, elements: [overlayFrame()] }));
      return;
    }
    if (displayUncertain) {
      // A selective clear fails if any of its IDs are absent after a failed draw.
      await clearOwnedDisplay();
      // After a failed restoration, the next pulse still needs a visible page between alerts.
      if (displayed?.layout !== "alert") displayed = undefined;
      displayUncertain = false;
      if (stopped) return;
    }
    const revision = alertRevision;
    const rule = settings.alerts;
    // Restore the page between identical pulses so a queued crossing gets its own blink.
    const event = demo || displayed?.layout === "alert" ? undefined : alerts?.pendingCue;
    const pulse = event
      ? { ...renderMessage(event.metric === "cpu" ? ["CPU HIGH", `LIMIT ${rule.threshold}%`]
        : ["MEM PRESSURE", "CRITICAL"]), timeout: ALERT_BACKSTOP_SECONDS }
      : undefined;
    // Keep navigation, history collection and saved slots tied to the configured page.
    const configured = pages[pageIndex];
    const page = !demo && configured ? samples.visiblePage(configured, now) : configured;
    const offlineFor = now - noMacAt();
    const layout = pulse ? "alert" : welcomeUntil !== undefined || (!demo && (offlineFor >= 0 || demoDeclined)) ? "message"
      : toastAt !== undefined ? (rotating ? "rotate-on" : "rotate-off") : page?.layout ?? "full";
    // Only time a page is on screen counts toward its rotation interval.
    const previous = displayed?.layout;
    if (layout !== "message" && layout !== "alert" && toastAt === undefined &&
        (previous === "message" || previous === "rotate-on" || previous === "rotate-off" || previous === "alert")) {
      shownAt = clock();
    }
    const tiles = pulse ? [pulse] : welcomeUntil !== undefined ? [renderMessage(WELCOME)]
      : layout === "message" ? [renderMessage(NO_MAC_FRAMES[Math.floor(Math.max(0, offlineFor) / NO_MAC_FRAME_MS) % NO_MAC_FRAMES.length])]
      : layout === "rotate-on" ? [renderMessage(["ROTATE ON", `${dwell}S PER PAGE`])]
      : layout === "rotate-off" ? [renderMessage(["ROTATE OFF", "TURN TO PAGE"])]
      : renderTiles((demo ?? samples).frame(now), page, settings.widgets, {
        demo: demo !== undefined, alternateRamPressure, showPercent: settings.showPercent,
      });
    const overlay = demo !== undefined && toastAt === undefined && layout !== "message";
    const replaceLayout = pulse !== undefined || previous !== layout || displayed?.overlay !== overlay;
    const elements = tiles.filter(({ data }, index) => replaceLayout || displayed?.tiles[index] !== data);
    if (overlay) elements.push(overlayFrame());
    if (!elements.length) return;
    const oldCount = displayed?.tiles.length ?? 0;
    const clearOverlay = displayed?.overlay && !overlay;
    const nextFrame = { layout, tiles: tiles.map(({ data }) => data), overlay } as const;
    let rejected = false;
    if (event) alerts?.setCueInFlight(event);
    try {
      const frame = { application_name, priority: 50, elements };
      if (event) {
        await deviceRequest("display/draw", "POST", frame, async (response) => {
          rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
          const body = await response.json().catch(() => undefined) as { error?: string } | undefined;
          throw new Error(body?.error || `Alert draw HTTP ${response.status}`);
        });
      } else {
        await writeWidgets("POST display/draw", device.DisplayDraw(frame));
      }
      if (event && !stopped && revision === alertRevision) {
        const mayChime = alerts?.cueStarted(event);
        holdAlertFrame(ALERT_CUE_MS);
        if (mayChime && rule.output === "chime") void playChime().catch(report);
      } else if (!stopped && previous === "alert" && revision === alertRevision && alerts?.needsCueGap) {
        holdAlertFrame(ALERT_GAP_MS);
      }
    } catch (error) {
      if (rejected) {
        // The previous frame is still on screen after an explicit alert rejection.
        report(error);
        return;
      }
      if (event) {
        // The blink may be visible. Keep cooldown and restore the page before another pulse.
        alerts?.cueStarted(event);
        displayed = nextFrame;
      }
      throw error;
    } finally {
      if (event) alerts?.setCueInFlight(undefined);
    }
    displayed = nextFrame;
    if (!stopped && (oldCount > tiles.length || clearOverlay)) {
      const ids: string[] = TILE_IDS.slice(tiles.length, oldCount);
      if (clearOverlay) ids.push(DEMO_OVERLAY.id);
      await writeWidgets("DELETE display/draw", device.DisplayClear({ application_name, element_ids: ids }));
    }
  }

  function holdAlertFrame(duration: number): void {
    const expire = () => {
      if (cue !== active) return;
      cue = undefined;
      clearInterval(active.fallback);
      redraw();
    };
    const active: AlertCue = {
      timer: setTimeout(expire, duration),
      // An independent timer releases the display if the redraw timer is dropped.
      fallback: setInterval(expire, duration + 250),
    };
    cue = active;
  }

  function clearCue(): void {
    if (!cue) return;
    clearTimeout(cue.timer);
    clearInterval(cue.fallback);
    cue = undefined;
  }

  function retireChime(): boolean {
    const previous = chime;
    if (!previous) return false;
    chime = undefined;
    if (previous.timer !== undefined) clearTimeout(previous.timer);
    return true;
  }

  async function playChime(): Promise<void> {
    retireChime();
    const playing: NonNullable<typeof chime> = {};
    chime = playing;
    try {
      await deviceRequest("audio/play", "POST", { application_name, path: ALERT_CHIME }, async (response) => {
        // AudioStop is global. Retire a rejected play before reading the error body.
        if (response.status >= 400 && response.status < 500 && chime === playing) chime = undefined;
        const body = await response.json().catch(() => undefined) as { error?: string } | undefined;
        throw new Error(body?.error || `Audio play HTTP ${response.status}`);
      });
    } catch (error) {
      report(error);
    }
    if (chime === playing) {
      playing.timer = setTimeout(() => {
        if (chime === playing) chime = undefined;
      }, CHIME_WINDOW_MS);
    }
  }

  function cancelAlert(): Promise<void> | undefined {
    alertRevision++;
    clearCue();
    // An unacknowledged request may already be playing on the device.
    if (retireChime()) return withDeadline("DELETE audio/play", device.AudioStop()).then(() => {}, report);
  }

  function redraw(now = frameAt, fadeOnly = false): void {
    if (stopped) return;
    frameAt = now;
    if (!settings) return;
    if (draw) {
      drawPending = true;
      return;
    }
    draw = paint(now, fadeOnly)
      .catch((error: unknown) => {
        displayUncertain = true;
        if (!widgetTimedOut) report(error);
      })
      .finally(() => {
        widgetTimedOut = false;
        draw = undefined;
        if (drawPending) {
          drawPending = false;
          redraw();
        }
      });
  }

  async function readSettings(): Promise<void> {
    if (settingsPending || clock() < nextSettingsReadAt) return;
    settingsPending = true;
    nextSettingsReadAt = clock() + SETTINGS_REFRESH_MS;
    try {
      const document = await withDeadline("GET apps/settings", device.AppsSettingsGet({ app_id: application_name }));
      if (stopped || document.version !== SETTINGS_VERSION) return;
      const first = !settings;
      const next = normalizeSettings(document.values);
      const dwellChanged = next.rotation.dwell !== settings?.rotation.dwell;
      const current = pages[pageIndex];
      const views = rotationPages(next);
      // Configured pages keep their number; regrouped views are renumbered, so follow the most widgets instead.
      const shared = (page: ConfiguredPage) => page.slots.filter((widget) => widget !== null && current?.slots.includes(widget)).length;
      pageIndex = first
        ? restoredIndex(views)
        : settings?.rotation.mode === "pages" && next.rotation.mode === "pages"
        ? Math.max(0, views.findIndex((page) => page.number === current?.number))
        : views.reduce((best, page, index) => shared(page) > shared(views[best]) ? index : best, 0);
      if (views[pageIndex]?.slots.join() !== current?.slots.join()) shownAt = clock();
      if (next.widgets.ram.source === "alternate" && settings?.widgets.ram.source !== "alternate") {
        ramAlternateAt = clock();
        alternateRamPressure = false;
      }
      if (!alerts) alerts = new AlertEvaluator(next.alerts);
      else if (alerts.setRule(next.alerts)) cancelAlert();
      settings = next;
      if (dwellChanged) {
        dwell = next.rotation.dwell;
        if (first && savedDwell) {
          const [chosen, base] = savedDwell.split(" ").map(Number);
          if (base === dwell && Number.isInteger(chosen) && chosen >= 2 && chosen <= 60) dwell = chosen;
        }
        if (toastAt === undefined) saveDwell();
      }
      pages = views;
      configureFeed();
      // Let an in-flight poll paint its result or timeout. Repainting the previous
      // sample here can flash dashes just before the new layout arrives.
      const now = clock();
      if (first || pollStarted === undefined || now - pollStarted >= LATE_MS) redraw(now);
      if (first) void tick().catch(report);
    } catch (error) {
      if (!stopped) report(error);
    } finally {
      settingsPending = false;
    }
  }

  function configureFeed(): void {
    if (!settings) return;
    const { alerts: rule, widgets } = settings;
    samples.configurePages(pages, widgets.ram.source, rule.enabled ? rule.metric : undefined);
  }

  async function readFeed(url: string): Promise<boolean> {
    const started = clock();
    const revision = alertRevision;
    const alertEnabled = settings?.alerts.enabled;
    pollStarted = started;
    let received = false;
    let offered = false;
    try {
      const response = await fetch(url);
      if (stopped || url !== samples.url()) return false;
      if (!response.ok) throw new Error(`Companion HTTP ${response.status}`);
      received = true;
      const body: unknown = await response.json();
      if (stopped || url !== samples.url()) return false;
      const now = clock();
      const late = now - started >= LATE_MS;
      const evaluator = url !== CATALOGUE && revision === alertRevision && alertEnabled && !(late && (demo || demoDeclined))
        ? alerts : undefined;
      let alertSample: AlertSample | undefined;
      try {
        if (!late || evaluator) {
          if (url === CATALOGUE) {
            samples.acceptCatalogue(body);
            configureFeed();
          } else if (samples.accept(body, late ? undefined : now, evaluator && ((sample) => {
            alertSample = sample;
          }))) {
            freshAt = samples.sampleTime!;
            if (now - freshAt < LATE_MS) {
              sampleErrors.clear();
              liveSeen = true;
              demo = undefined;
              demoDeclined = false;
            }
          }
          // Only a live session can use the longer alert freshness window, including late replies.
          if (alertSample && evaluator && liveSeen && !demo && !demoDeclined) {
            offered = true;
            evaluator.evaluate(alertSample);
          }
        }
      } catch (error) {
        if (!late) throw error;
      }
      if (late) throw new Error("Companion request timed out");
      return true;
    } finally {
      if (!stopped && revision === alertRevision && alertEnabled && url !== CATALOGUE && !offered) {
        // Only a missed poll can be bridged by the next reply's validated history.
        if (received) alerts?.interrupt();
        else alerts?.discardPending();
      }
    }
  }

  async function tick(): Promise<void> {
    const started = clock();
    if (stopped) return;
    if (pollStarted !== undefined) {
      // The firmware can keep the socket open after our deadline; wait for it before polling again.
      if (started - pollStarted >= LATE_MS) {
        sampleError("Companion request timed out");
        redraw(started);
      }
      return;
    }

    try {
      const url = samples.url();
      if (await readFeed(url)) {
        let refreshed = url === CATALOGUE;
        if (!refreshed && samples.url() === CATALOGUE) refreshed = await readFeed(CATALOGUE);
        const next = samples.url();
        if (refreshed && next !== CATALOGUE) await readFeed(next);
      }
      redraw(clock());
    } catch (error) {
      if (!stopped) {
        sampleError(error instanceof Error ? error.message : String(error));
        redraw(clock());
      }
    } finally {
      pollStarted = undefined;
    }
  }

  async function close(stopAudio?: Promise<void>): Promise<void> {
    try {
      // Clear after the last draw settles so its pixels cannot reappear after Back.
      await draw;
      // The firmware rejects a list containing expired or absent element IDs.
      await clearOwnedDisplay();
    } finally {
      await stopAudio;
      setTimeout(unbind, 0);
    }
  }

  const unbind = listen("input", (event) => {
    if (stopped) return;
    if (event.key === "back" && event.action === "short") {
      saveDwell();
      storePage(pages[pageIndex]);
      stopped = true;
      alerts?.cancel();
      const stopAudio = cancelAlert();
      clearInterval(timer);
      cancelFade();
      void close(stopAudio).catch(report);
    } else if (event.key === "ok" && event.action === "short") {
      const now = clock();
      if (demo) {
        demo = undefined;
        demoDeclined = true;
      } else if (welcomeUntil === undefined && (demoDeclined || now >= noMacAt())) {
        // The current state decides: the last frame drawn can still show WELCOME after it has ended.
        startDemo(now);
      } else {
        return;
      }
      redraw(now);
    } else if (event.key === "encoder" && (event.action === "clockwise" || event.action === "counterclockwise")) {
      const clockwise = event.action === "clockwise";
      if (rotating && toastAt !== undefined && displayed?.layout === "rotate-on") {
        const index = DWELL_STEPS.findIndex((seconds) => clockwise ? seconds > dwell : seconds >= dwell);
        dwell = DWELL_STEPS[clockwise ? index : index - 1] ?? dwell;
        toastAt = clock();
        redraw();
        return;
      }
      if (pages.length < 2) return;
      const step = clockwise ? 1 : -1;
      pageIndex = (pageIndex + step + pages.length) % pages.length;
      const page = pages[pageIndex];
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = setTimeout(function savePage() { storePage(page); }, PAGE_SAVE_MS);
      shownAt = clock();
      // The poll handles expiry so a dial turn cannot blank a healthy reading between polls.
      redraw();
    } else if (event.key === "start" && event.action === "short") {
      if (!settings || displayed?.layout === "message") return;
      const now = clock();
      if (toastAt !== undefined) saveDwell();
      rotating = !rotating;
      store(ROTATE_KEY, rotating ? "on" : "off");
      toastAt = now;
      redraw();
    }
  });

  function saveDwell(): void {
    if (!settings) return;
    const base = settings.rotation.dwell;
    const value = dwell === base ? "" : `${dwell} ${base}`;
    if (value === (savedDwell ?? "")) return;
    savedDwell = value;
    store(DWELL_KEY, value);
  }

  function storePage(page: ConfiguredPage | undefined): void {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!page || pageKey(page) === savedPage) return;
    savedPage = pageKey(page);
    store(PAGE_KEY, savedPage);
  }

  // The same page number with the same widgets, or after a settings change, a page with those widgets.
  function restoredIndex(views: ConfiguredPage[]): number {
    if (!savedPage) return 0;
    const exact = views.findIndex((page) => pageKey(page) === savedPage);
    if (exact >= 0) return exact;
    const slots = savedPage.slice(savedPage.indexOf(" ") + 1);
    return Math.max(0, views.findIndex((page) => page.slots.join() === slots));
  }

  // Storage is best-effort: a failed read keeps the default and a failed write never stops a control.
  function stored(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch (error) {
      report(error);
      return null;
    }
  }

  function store(key: string, value: string): boolean {
    try {
      globalThis.localStorage?.setItem(key, value);
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }

  function startDemo(now: number): void {
    alerts?.interrupt();
    demo = new SampleWindow();
    demo.acceptCatalogue(DEMO_CATALOGUE);
    demo.configure(DEMO_COLS);
    demoPosition = HISTORY_SIZE;
    demoStartedAt = now;
    // One row, not a full window: building 72 rows took about 5 s on the Bar. The graphs fill in as DEMO runs.
    demo.accept(demoBody(demoPosition, 1), now);
  }

  function rotate(now: number): boolean {
    // A page hidden under NO MAC or the Start notice, or about to be, stays put; paint() restarts its interval.
    const hidden = displayed?.layout === "message" || displayed?.layout === "alert" ||
      toastAt !== undefined || (!demo && now >= noMacAt());
    if (!rotating || !settings || hidden || now - shownAt < dwell * 1_000) return false;
    for (let step = 1; step < pages.length; step++) {
      const next = (pageIndex + step) % pages.length;
      if (pages[next].inRotation) {
        pageIndex = next;
        shownAt = now;
        return true;
      }
    }
    return false;
  }

  const timer = setInterval(() => {
    const now = clock();
    const rotated = rotate(now);
    const pressure = settings?.widgets.ram.source === "alternate" && Math.floor((now - ramAlternateAt) / RAM_READING_MS) % 2 === 1;
    const ramChanged = pressure !== alternateRamPressure &&
      pages[pageIndex]?.slots.some((slot) => slot === "ram" || slot === RAM_PRESSURE_HISTORY);
    alternateRamPressure = pressure;
    const toastEnded = toastAt !== undefined && now - toastAt >= TOAST_MS;
    if (toastEnded) {
      toastAt = undefined;
      saveDwell();
    }
    const welcomeEnded = welcomeUntil !== undefined && now >= welcomeUntil;
    if (welcomeEnded) welcomeUntil = undefined;
    if (!demo && !demoDeclined && !liveSeen && welcomeUntil === undefined && now >= startedAt + 3_000) {
      startDemo(now);
      redraw(now);
    } else if (demo) {
      demo.accept(demoBody(++demoPosition), now);
      redraw(now);
    } else if (now >= noMacAt()) {
      redraw(now);
    } else if (rotated || toastEnded || welcomeEnded || ramChanged) {
      // Repaint at the last poll's time so a display change cannot blank a healthy reading.
      redraw();
    }
    void tick().catch(report);
    void readSettings();
  }, POLL_MS);
  void tick().catch(report);
  void readSettings();
}

main();
