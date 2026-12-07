type Route = (request: Request) => Response | Promise<Response>;

let active: Route | undefined;
// The device client captures fetch once, so keep a stable dispatcher across tests.
const dispatch = (async (input: Request | URL | string) => {
  if (!active) throw new Error("No firmware fetch stub is active");
  return active(input instanceof Request ? input : new Request(input));
}) as typeof fetch;

export function mockFirmwareFetch(route: Route): () => void {
  const original = globalThis.fetch;
  active = route;
  globalThis.fetch = dispatch;
  return () => {
    active = undefined;
    globalThis.fetch = original;
  };
}

/** The firmware's per-app localStorage, which Bun lacks. */
// Tests launch as a returning user unless they set welcomed themselves; the welcome test starts from empty storage.
export function stubStorage(stored: Record<string, string>): Storage {
  const items = new Map(Object.entries({ welcomed: "1", ...stored }));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  } as Storage;
}

/** The default pages before the CPU/GPU/RAM cover; tests written against them pin these. */
export const LEGACY_PAGES = {
  page_1: { layout: "four", slot_1: "cpu", slot_2: "gpu", slot_3: "ram", slot_4: "power" },
  page_2: { layout: "split", slot_1: "cpu", slot_2: "ram" },
  page_3: { layout: "split", slot_1: "gpu", slot_2: "disk" },
  page_4: { layout: "full", slot_1: "net" },
  page_5: { layout: "split", slot_1: "disk", slot_2: "temp" },
};

const emptyPage = { layout: "full", slot_1: "none" };
export const EMPTY_ADDED_PAGES = { page_6: emptyPage, page_7: emptyPage, page_8: emptyPage, page_9: emptyPage };
