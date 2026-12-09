import { MEMORY_PRESSURE_LEVEL, MEMORY_SWAP_USED } from "./samples";

export const DEMO_RAM_TOTAL = 34_359_738_368;
const DEMO_CORES = 10;
const DEMO_FAN_MAX = 3_625;
export const DEMO_CATALOGUE = {
  v: 2, epoch: 1, features: [],
  metrics: [
    { id: "cpu", name: "system.cpu.utilization", unit: "1" },
    { id: "gpu", name: "hw.gpu.utilization", unit: "1" },
    { id: "mem.used", name: "system.memory.usage", unit: "By", max: DEMO_RAM_TOTAL },
    { id: "disk.0.r", name: "system.disk.io", unit: "By/s" },
    { id: "disk.0.w", name: "system.disk.io", unit: "By/s" },
    { id: "temp.cpu", name: "hw.temperature", unit: "Cel" },
    { id: "temp.gpu", name: "hw.temperature", unit: "Cel" },
    { id: "power.sys", name: "hw.host.power", unit: "W" },
    { id: "net.rx", name: "system.network.io", unit: "By/s" },
    { id: "net.tx", name: "system.network.io", unit: "By/s" },
    { id: "mem.pressure", name: "busymon.memory.pressure", unit: "1" },
    { id: MEMORY_PRESSURE_LEVEL, name: "busymon.memory.pressure.level", unit: "1" },
    ...Array.from({ length: DEMO_CORES }, (_, core) => ({
      id: `cpu.${core}`, name: "system.cpu.utilization", unit: "1", attrs: { "cpu.logical_number": core },
    })),
    ...[0, 1].map((fan) => ({
      id: `fan.${fan}`, name: "hw.fan.speed", unit: "rpm", max: DEMO_FAN_MAX, attrs: { "hw.id": `fan${fan}` },
    })),
    { id: "power.cpu", name: "hw.power", unit: "W", attrs: { "hw.id": "cpu0", "hw.type": "cpu" } },
    { id: "power.gpu", name: "hw.power", unit: "W", attrs: { "hw.id": "gpu0", "hw.type": "gpu" } },
    { id: "power.ane", name: "hw.power", unit: "W", attrs: { "hw.id": "ane0", "hw.type": "busymon.ane" } },
    { id: "power.dram", name: "hw.power", unit: "W", attrs: { "hw.id": "mem0", "hw.type": "memory" } },
    { id: MEMORY_SWAP_USED, name: "system.memory.swap.usage", unit: "By" },
  ],
};
export const DEMO_COLS = DEMO_CATALOGUE.metrics.map(({ id }) => id);

function reading(n: number): number[] {
  const wave = (rate: number, phase = 0) => (1 + Math.sin(n * rate + phase)) / 2;
  const burst = (rate: number, phase = 0) => Math.max(0, Math.sin(n * rate + phase)) ** 4;
  const pressure = 0.45 + 0.35 * wave(0.12, 1);
  const cpu = 0.2 + 0.75 * wave(0.21);
  const gpu = 0.05 + 0.6 * wave(0.35, 1);
  const parts = [1 + 18 * cpu, 0.3 + 22 * gpu, 1.5 * burst(0.15, 1), 0.6 + 1.2 * wave(0.08)];
  return [
    cpu,
    gpu,
    Math.round(DEMO_RAM_TOTAL * (0.55 + 0.15 * wave(0.08))),
    250_000_000 * burst(0.24),
    190_000_000 * burst(0.29, 2),
    45 + 25 * wave(0.11, 1),
    45 + 20 * wave(0.17, 2),
    // System power includes the rest of the Mac as well as these four parts.
    parts.reduce((sum, part) => sum + part, 0) + 4 + 3 * wave(0.19),
    50_000 + 1_450_000 * wave(0.26),
    50_000 + 450_000 * wave(0.31, 1),
    pressure,
    pressure >= 0.78 ? 4 : pressure >= 0.7 ? 2 : 1,
    ...Array.from({ length: DEMO_CORES }, (_, core) => Math.min(1, Math.max(0, cpu + 0.35 * Math.sin(n * 0.4 + core * 1.7)))),
    1_300 + 1_700 * wave(0.07),
    1_250 + 1_650 * wave(0.07, 0.4),
    ...parts,
    n % 52 >= 26 ? 1_073_741_824 : 0,
  ];
}

export function demoBody(n: number, rowCount = 1) {
  const cur = reading(n);
  const rows = Array.from({ length: rowCount - 1 }, (_, index) => {
    const position = n - rowCount + 1 + index;
    return [position, ...reading(position)];
  });
  rows.push([n, ...cur]);
  return {
    v: 2, epoch: DEMO_CATALOGUE.epoch, step: 1, last: n, age: 0,
    cols: DEMO_COLS, missing: [], cur, rows,
  };
}
