import manifest from "../bar/src/appmeta/manifest.json";

const [command, file] = Bun.argv.slice(2);
if ((command !== "get" || file) && (command !== "set" || !file || Bun.argv.length !== 4)) {
  console.error("Usage: bun tools/settings.ts get | set <settings-document.json>");
  process.exit(2);
}

const settings = file ? await Bun.file(file).text() : undefined;
if (settings !== undefined) JSON.parse(settings);
const url = `http://10.0.4.20/api/apps/settings?app_id=${manifest.id}`;
const result = Bun.spawnSync([
  "curl", "--noproxy", "*", "--http1.1", "--ignore-content-length", "--fail-with-body",
  "--silent", "--show-error", "--max-time", "5", "-H", "Connection: close",
  ...(settings === undefined ? [] : ["--request", "PUT", "--header", "Content-Type: application/json", "--data-binary", "@-"]),
  url,
], { stdin: settings === undefined ? "ignore" : Buffer.from(settings), stdout: "inherit", stderr: "inherit" });
process.exitCode = result.exitCode;
