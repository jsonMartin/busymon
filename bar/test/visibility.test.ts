import { expect, test } from "bun:test";
import { MEMORY_PRESSURE_LEVEL } from "../src/samples";
import { normalizeSettings, RAM_PRESSURE_HISTORY } from "../src/settings";
import { catalogue, project, snapshot, windowFor } from "./feed";

const balanced = { visibility: "balanced" };

function fixture(cols: string[], values: object, total?: number) {
  const cache = windowFor(cols, 1, total);
  const { pages: [page], widgets } = normalizeSettings(values);
  cache.configurePages([page], widgets.ram.source);
  let last = 0;
  const visible = () => cache.visiblePage(page, last * 1000);
  const push = (data: (number | null)[], count = 1) => {
    for (let n = 0; n < count; n++) {
      last++;
      const body = snapshot(1, last, cols, data, [[last, ...data]]);
      cache.accept(project(body, new URL(cache.url())), last * 1000);
    }
    return visible().slots;
  };
  return { cache, page, visible, push };
}

test("all presets use inclusive boundaries in ratios and decimal bytes per second, even with bit labels", () => {
  for (const [visibility, cpu, net, disk] of [
    ["sensitive", [0.1, 0.03], [10_000, 3_000], [100_000, 30_000]],
    ["balanced", [0.15, 0.05], [100_000, 30_000], [1_000_000, 300_000]],
    ["heavy", [0.3, 0.1], [1_000_000, 300_000], [10_000_000, 3_000_000]],
  ] as const) {
    const { push, visible, page } = fixture(["cpu", "gpu", "net.tx", "net.rx", "disk.r", "disk.w"], {
      page_1: { layout: "four", slot_1: "disk", slot_2: "gpu", slot_3: "net", slot_4: "cpu" },
      cpu: { visibility }, gpu: { visibility }, net: { visibility, units: "bits" }, disk: { visibility },
    });
    const high = [cpu[0], cpu[0], net[0], 0, 0, disk[0]];
    const low = [cpu[1], cpu[1], net[1], net[1], disk[1], disk[1]];
    push(high, 2);
    expect(visible()).toEqual({ layout: "full", slots: ["disk"] });
    expect(push(high)).toEqual(["disk", "gpu", "net", "cpu"]);
    expect(push(low, 14)).toEqual(page.slots);
    expect(push(low)).toEqual(["disk"]);
    expect(push([cpu[0], 0, 0, net[0], 0, 0], 3)).toEqual(["net", "cpu"]);
    expect(page.slots).toEqual(["disk", "gpu", "net", "cpu"]);
  }
});

test("a chosen direction alone controls visibility, with both graph lanes still projected", () => {
  const cols = ["net.tx", "net.rx", "disk.0.r", "disk.0.w"];
  for (const [net, disk, first, second] of [
    ["upload", "read", 1_000_000, 0], ["download", "write", 0, 1_000_000],
  ] as const) {
    const { cache, push } = fixture(cols, {
      page_1: { layout: "three", slot_1: "cpu", slot_2: "net", slot_3: "disk" },
      net: { ...balanced, direction: net }, disk: { ...balanced, direction: disk },
    });
    const other = [second, first, second, first];
    expect(push(other, 3)).toEqual(["cpu"]);
    expect(push([first, second, first, second], 3)).toEqual(["cpu", "net", "disk"]);
    expect([...cache.frame(6000).columns.keys()].sort()).toEqual([...cols].sort());
    expect(push(other, 15)).toEqual(["cpu"]);
  }
});

test("either direction uses the peak, and a missing direction cannot establish quiet", () => {
  const { push } = fixture(["net.tx", "net.rx"], {
    page_1: { layout: "split", slot_2: "net" }, net: balanced,
  });
  expect(push([60_000, 60_000], 3)).toEqual(["cpu"]);
  expect(push([null, 100_000], 3)).toEqual(["cpu", "net"]);
  expect(push([0, 0], 14)).toEqual(["cpu", "net"]);
  expect(push([0, null], 15)).toEqual(["cpu", "net"]);
  expect(push([0, 0], 14)).toEqual(["cpu", "net"]);
  expect(push([0, 0])).toEqual(["cpu"]);
});

test("disk activity follows SSD selection and switches to aggregate after the same three-row outage as the graph", () => {
  const { push } = fixture(["disk.0.r", "disk.0.w", "disk.r", "disk.w"], {
    page_1: { layout: "split", slot_2: "disk" }, disk: balanced,
  });
  expect(push([0, 0, 2_000_000, 0], 3)).toEqual(["cpu"]);
  const outage = [null, null, 2_000_000, 0];
  expect(push(outage, 4)).toEqual(["cpu"]);
  expect(push(outage)).toEqual(["cpu", "disk"]);
});

test("RAM percent uses the catalogue total independently of rendered pressure and a standalone pressure slot", () => {
  for (const used of [70, 80, 90]) {
    const { push } = fixture(["mem.used", "mem.pressure", MEMORY_PRESSURE_LEVEL], {
      page_1: { layout: "three", slot_1: "pressure", slot_2: "cpu", slot_3: RAM_PRESSURE_HISTORY },
      ram: { visibility: "used_" + used, source: "pressure" },
    }, 1000);
    expect(push([used * 10 - 1, 0.99, 4], 3)).toEqual(["pressure", "cpu"]);
    expect(push([used * 10, 0, 1], 3)).toEqual(["pressure", "cpu", "pressure"]);
    expect(push([used * 10 - 50, 0, 1], 14)).toHaveLength(3);
    expect(push([used * 10 - 50, 0, 1])).toEqual(["pressure", "cpu"]);
  }
});

test("RAM pressure uses Mac levels for RAM and history together, and Warning holds Critical only mode", () => {
  for (const visibility of ["warning", "critical"]) {
    const { push } = fixture(["mem.used", MEMORY_PRESSURE_LEVEL], {
      page_1: { slot_2: "ram", slot_3: RAM_PRESSURE_HISTORY }, ram: { visibility, source: "alternate" },
    }, 1000);
    const all = ["cpu", "ram", RAM_PRESSURE_HISTORY];
    expect(push([950, 2], 3)).toEqual(visibility === "warning" ? all : ["cpu"]);
    expect(push([10, 4], 3)).toEqual(all);
    expect(push([10, 1], 14)).toEqual(all);
    expect(push([10, 2])).toEqual(all);
    expect(push([10, 1], 14)).toEqual(all);
    expect(push([10, 1])).toEqual(["cpu"]);
  }
});

test("unusable RAM triggers show RAM after five seconds and need fifteen quiet readings to hide it again", () => {
  for (const visibility of ["warning", "used_80"]) {
    const { push } = fixture(["mem.used", MEMORY_PRESSURE_LEVEL], {
      page_1: { layout: "split", slot_2: "ram" }, ram: { visibility },
    }, 1000);
    const missing = visibility === "warning" ? [0, 3] : [null, 1];
    expect(push([0, 1])).toEqual(["cpu"]);
    expect(push(missing, 4)).toEqual(["cpu"]);
    expect(push(missing)).toEqual(["cpu", "ram"]);
    expect(push([0, 1], 14)).toEqual(["cpu", "ram"]);
    expect(push([0, 1])).toEqual(["cpu"]);
    const unavailable = fixture(["mem.used"], { ram: { visibility } });
    expect(unavailable.push([900], 5)).toEqual(["cpu", "gpu"]);
    expect(unavailable.push([900])).toEqual(["cpu", "gpu", "ram"]);
  }
});

test("settings refresh preserves streaks across pages and only resets a changed rule", () => {
  const values = { cpu: balanced, gpu: balanced, page_2: { layout: "split", slot_1: "gpu", slot_2: "cpu" } };
  const { cache, push } = fixture(["cpu", "gpu"], values);
  expect(push([0.4, 0.4], 2)).toEqual(["ram"]);
  const pages = normalizeSettings({ ...values, gpu: { visibility: "heavy" } }).pages.slice(0, 2);
  cache.configurePages(pages);
  expect(push([0.4, 0.4])).toEqual(["cpu", "ram"]);
  expect(cache.visiblePage(pages[1], 3000)).toEqual({ layout: "full", slots: ["cpu"] });
  expect(push([0.4, 0.4], 2)).toEqual(["cpu", "gpu", "ram"]);
  expect(cache.visiblePage(pages[1], 5000).slots).toEqual(["gpu", "cpu"]);
});

test("custom percentages and rates survive settings refresh and use independent inclusive bounds", () => {
  const rule = (show_at: number, hide_at: number) => ({ visibility: "custom", show_at, hide_at });
  const values = {
    page_1: { layout: "four", slot_1: "gpu", slot_2: "cpu", slot_3: "net", slot_4: "disk" },
    cpu: rule(21, 7), gpu: rule(47, 0), net: { ...rule(12, 3), direction: "download", units: "bits" },
    disk: { ...rule(72, 11), direction: "write" },
  };
  const { cache, push } = fixture(["gpu", "cpu", "net.tx", "net.rx", "disk.r", "disk.w"], values);
  expect(push([0.46, 0.20, 90000, 11999, 90000, 71999], 3)).toEqual(["gpu"]);
  const high = [0.47, 0.21, 0, 12000, 0, 72000];
  push(high, 2);
  cache.configurePages([normalizeSettings(values).pages[0]]);
  expect(push(high)).toEqual(["gpu", "cpu", "net", "disk"]);
  expect(push([0, 0.07, 90000, 3000, 90000, 11000], 15)).toEqual(["gpu"]);
  expect(push([0, 0.21, 0, 0, 0, 0], 3)).toEqual(["cpu"]);
});

test("custom RAM visibility can use percent or recover from Critical at Warning", () => {
  const scenario = (ram: object) => fixture(["mem.used", MEMORY_PRESSURE_LEVEL], {
    page_1: { layout: "split", slot_2: RAM_PRESSURE_HISTORY }, ram,
  }, 1000);
  const percent = scenario({ visibility: "custom", show_at: 83, hide_at: 74 });
  expect(percent.push([829, 4], 3)).toEqual(["cpu"]);
  expect(percent.push([830, 1], 3)).toHaveLength(2);
  expect(percent.push([740, 4], 15)).toEqual(["cpu"]);
  const pressure = scenario({ visibility: "critical_warning" });
  expect(pressure.push([940, 2], 3)).toEqual(["cpu"]);
  expect(pressure.push([340, 4], 3)).toHaveLength(2);
  expect(pressure.push([940, 2], 15)).toEqual(["cpu"]);
});

test("invalid custom pairs keep widgets visible", () => {
  for (const [show_at, hide_at] of [[10, 10], [7, 8], [101, 10], [70, -1], [4.5, 3], [80], []]) {
    expect(normalizeSettings({ cpu: { visibility: "custom", show_at, hide_at } }).pages[0].idle).toBeUndefined();
  }
});

test("a threshold edit or alert projection change preserves visible widgets between thresholds", () => {
  const rule = { visibility: "custom", show_at: 80, hide_at: 75 };
  const { cache, push } = fixture(["cpu", "gpu", "mem.used"], { gpu: balanced, ram: rule }, 1000);
  const all = ["cpu", "gpu", "ram"];
  expect(push([0, 0.2, 850], 3)).toEqual(all);
  const page = normalizeSettings({ gpu: balanced, ram: { ...rule, hide_at: 74 } }).pages[0];
  cache.configurePages([page]);
  expect(push([0, 0.1, 780])).toEqual(all);
  cache.configurePages([page], "used", MEMORY_PRESSURE_LEVEL);
  expect(push([0, 0.1, 780], 20)).toEqual(all);
  expect(push([0, 0.05, 740], 15)).toEqual(["cpu"]);
});

test("RAM returns after five seconds of empty replies from a restarted companion", () => {
  const cols = ["cpu", "mem.used"];
  const { cache, page, push } = fixture(cols, { page_1: { layout: "split", slot_2: "ram" },
    ram: { visibility: "used_80" } }, 1000);
  expect(push([0, 850], 3)).toEqual(["cpu", "ram"]);
  cache.acceptCatalogue(catalogue(2, cols, 1000));
  for (const at of [4000, 8999, 9000]) {
    cache.accept(snapshot(2, 0, cols, [null, null], [], null), at);
    expect(cache.visiblePage(page, at).slots).toEqual(at < 9000 ? ["cpu"] : ["cpu", "ram"]);
  }
});

test("correcting an invalid pair retains the visible tile until a new quiet streak", () => {
  const values = (show_at: number, hide_at: number) => ({
    page_1: { layout: "split", slot_2: "ram" },
    ram: { visibility: "custom", show_at, hide_at },
  });
  const { cache, push } = fixture(["cpu", "mem.used"], values(80, 75), 1000);
  const update = (show: number, hide: number) => {
    const page = normalizeSettings(values(show, hide)).pages[0];
    cache.configurePages([page]);
    return (time: number) => cache.visiblePage(page, time * 1000).slots;
  };
  expect(push([0, 850], 3)).toEqual(["cpu", "ram"]);
  push([0, 680], 14);
  const editing = update(70, 75);
  push([0, 680], 10);
  expect(editing(27)).toEqual(["cpu", "ram"]);
  const corrected = update(70, 65);
  expect(corrected(27)).toEqual(["cpu", "ram"]);
  push([0, 680], 20);
  expect(corrected(47)).toEqual(["cpu", "ram"]);
  push([0, 650], 14);
  expect(corrected(61)).toEqual(["cpu", "ram"]);
  push([0, 650]);
  expect(corrected(62)).toEqual(["cpu"]);
});
