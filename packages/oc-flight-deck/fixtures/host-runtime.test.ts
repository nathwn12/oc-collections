import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";

const root = join(import.meta.dir, "..");
const tui = join(root, "dist", "tui", "index.js");

const HOST_IDS = [
  "opentui:runtime-module:%40opentui%2Fsolid",
  "opentui:runtime-module:%40opencode%2Fplugin%2Ftui",
  "opentui:runtime-module:solid-js",
  "opentui:runtime-module:%40opentui%2Fcore",
] as const;

test("shipped TUI entry imports host runtime ids, not bare copies", async () => {
  const source = await readFile(tui, "utf8");
  const specifiers = [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => match[1] ?? "");
  const hostIds = specifiers.filter((specifier) => specifier.startsWith("opentui:runtime-module:"));
  expect(hostIds.length).toBeGreaterThan(0);
  for (const id of HOST_IDS) expect(hostIds).toContain(id);
  const nodeBuiltins = new Set(["fs", "os", "path", "child_process", "readline", "crypto", "node:crypto"]);
  const foreign = specifiers.filter(
    (specifier) => !specifier.startsWith("opentui:runtime-module:") && !nodeBuiltins.has(specifier),
  );
  expect(foreign).toEqual([]);
});

test("docs state the host-only TUI entry", async () => {
  const readme = await readFile(join(root, "README.md"), "utf8");
  const guide = await readFile(join(root, "docs", "GUIDE.md"), "utf8");
  for (const text of [readme, guide]) {
    expect(text).toContain("ERR_UNSUPPORTED_ESM_URL_SCHEME");
    expect(text).toMatch(/inside the OpenCode TUI host/);
  }
});
