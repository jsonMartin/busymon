import { expect, test } from "bun:test";
import { mockFirmwareFetch } from "./firmware-fetch";

test("a device request leaves timer 0 running while real timer IDs still clear", async () => {
  const globals = globalThis as typeof globalThis & { __BUSY_ADDR__?: string };
  const original = {
    addr: Object.getOwnPropertyDescriptor(globals, "__BUSY_ADDR__"), clear: globalThis.clearTimeout,
  };
  const timers = new Set([0, 7]);
  // Firmware 1.5.1 reads a missing ID as 0, which is BusyMon's polling interval.
  globalThis.clearTimeout = ((id?: number) => { timers.delete(id ?? 0); }) as typeof clearTimeout;
  globals.__BUSY_ADDR__ = "localhost";
  const restoreFetch = mockFirmwareFetch((request) => Response.json(
    new URL(request.url).pathname === "/api/version" ? { api_semver: "27.16.0" } : { version: 1, values: {} }));
  try {
    // A cached module would not reinstall the guard when this test runs again in the same process.
    const { device } = await import(`../shared/device?clear-timeout-guard-${crypto.randomUUID()}`);
    await device.AppsSettingsGet({ app_id: "io.github.jsonmartin.busymon" });
    expect([...timers]).toEqual([0, 7]);
    clearTimeout(7);
    expect([...timers]).toEqual([0]);
    clearTimeout(0);
    expect([...timers]).toEqual([]);
  } finally {
    restoreFetch();
    globalThis.clearTimeout = original.clear;
    if (original.addr) Object.defineProperty(globals, "__BUSY_ADDR__", original.addr);
    else delete globals.__BUSY_ADDR__;
  }
});
