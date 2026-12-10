import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const forbidden = Object.keys(manifest.dependencies ?? {}).filter(
  (name) => name === "@opencode/plugin" || name.startsWith("@opentui/"),
);
if (forbidden.length > 0) {
  console.error(`FAIL runtime dependencies ship host peers: ${forbidden.join(", ")}`);
  process.exit(1);
}
const raw = execFileSync(npm, ["pack", "--dry-run", "--json"], { encoding: "utf8", shell: process.platform === "win32" });
const begin = raw.search(/[\[{]/);
const end = Math.max(raw.lastIndexOf("]"), raw.lastIndexOf("}")) + 1;
const parsed = JSON.parse(raw.slice(begin, end));
const pack = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
const size = pack?.unpackedSize;
if (typeof size !== "number" || !(size < 1000000)) {
  console.error(`FAIL unpackedSize ${size} is not under 1000000 bytes`);
  process.exit(1);
}
console.log(`PASS ${pack.name}@${pack.version} unpackedSize=${size} (< 1000000)`);
console.log("PASS no @opencode/plugin or @opentui/* in runtime dependencies");
