import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";

async function expectPng(path: URL, width: number, height: number): Promise<void> {
  const header = Buffer.from(await Bun.file(path).slice(0, 29).arrayBuffer());
  expect(header.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
  expect(header.toString("ascii", 12, 16)).toBe("IHDR");
  expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([width, height]);
  expect(header[24]).toBeLessThanOrEqual(8);
}

test("catalog display screenshots and their enlarged copies have the expected dimensions", async () => {
  const captures = new URL("../screenshots/", import.meta.url);
  const enlarged = new URL("../../docs/media/screens/", import.meta.url);
  const front = (await readdir(captures)).filter((name) => /^\d+\.png$/.test(name));
  expect(front).toContain("11.png");
  for (const name of front) {
    await expectPng(new URL(name, captures), 72, 16);
    await expectPng(new URL(name, enlarged), 720, 160);
  }
  await expectPng(new URL("back-1.png", captures), 160, 80);
});
