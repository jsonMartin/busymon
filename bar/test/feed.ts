import { SampleWindow } from "../src/samples";

export const INTERNAL_COLS = [
  "cpu", "gpu", "mem.used", "disk.0.r", "disk.0.w", "temp.cpu", "temp.gpu", "power.sys", "net.rx", "net.tx",
];
export const AGGREGATE_COLS = INTERNAL_COLS.map((id) => id.replace("disk.0.", "disk."));

type Value = number | null;
type Snapshot = {
  v: number; epoch: number; step: number; last: number; age: number | null;
  cols: readonly string[]; missing: readonly string[];
  cur: readonly Value[]; rows: readonly (readonly Value[])[];
};

export function snapshot(epoch: number, last: number, cols: readonly string[], cur: readonly Value[],
  rows: readonly (readonly Value[])[], age: number | null = 0, step = 1): Snapshot {
  return { v: 2, epoch, step, last, age, cols, missing: [], cur, rows };
}

export function catalogue(epoch: number, cols: readonly string[], ramTotal?: number) {
  return { v: 2, epoch, features: [], metrics: cols.map((id) => {
    const names: Record<string, [string, string]> = {
      cpu: ["system.cpu.utilization", "1"], gpu: ["hw.gpu.utilization", "1"],
      "mem.used": ["system.memory.usage", "By"],
    };
    const [name, unit] = names[id] ?? [id, id.startsWith("temp.") ? "Cel" : id.startsWith("power.") ? "W" : "By/s"];
    return { id, name, unit, ...(id === "mem.used" && ramTotal !== undefined ? { max: ramTotal } : {}) };
  }) };
}

export function windowFor(cols: readonly string[], epoch = 1, ramTotal?: number, step: 1 | 5 = 1): SampleWindow {
  const window = new SampleWindow(step);
  window.configure([...cols]);
  window.acceptCatalogue(catalogue(epoch, cols, ramTotal));
  return window;
}

export function project(body: Snapshot, url: URL): Snapshot {
  const ids = url.searchParams.get("m")!.split(",");
  const cols = ids.filter((id) => body.cols.includes(id));
  const positions = cols.map((id) => body.cols.indexOf(id));
  return { ...body, cols, missing: ids.filter((id) => !body.cols.includes(id)),
    cur: positions.map((i) => body.cur[i]),
    rows: body.rows.map((row) => [row[0], ...positions.map((i) => row[i + 1])]) };
}
