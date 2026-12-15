import { BusyBar } from "@busy-app/busy-lib";

// With its timer disabled, the SDK calls clearTimeout(undefined). Firmware 1.5.1 treats that as
// ID 0, BusyMon's polling interval. Elsewhere it is already a no-op, so no feature check gates this.
const clear = globalThis.clearTimeout;
globalThis.clearTimeout = id => {
  if (id !== undefined) clear(id);
};

// Firmware 1.5.1 lacks abort(). BusyMon enforces the deadline instead of the SDK.
export const device = new BusyBar({ addr: __BUSY_ADDR__, timeout: 0 });
