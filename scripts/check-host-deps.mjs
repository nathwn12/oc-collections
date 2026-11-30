#!/usr/bin/env node
// Fails when a workspace installs a package the host already provides.
// The host registers "effect" and "@opencode/plugin" as runtime modules
// (packages/plugin/src/runtime-modules.ts) and throws when a plugin resolves
// its own copy. The TUI loader serves @opentui/core, @opentui/solid and
// solid-js through opentui:runtime-module ids, so a bare copy is unused.
// A runtime dependency, or a peer npm installs, therefore ships tens of
// megabytes the host never loads. All five must be optional peers.
// Run with --selftest to prove every direction offline.
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const HOST_PROVIDED = ["@opencode/plugin", "effect", "@opentui/core", "@opentui/solid", "solid-js"];
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function violations(dir) {
  const out = [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const file = join(dir, e.name, "package.json");
    if (!existsSync(file)) continue;
    let pkg;
    try { pkg = JSON.parse(readFileSync(file, "utf8")); } catch (err) { out.push(e.name + ": unreadable package.json (" + err.message + ")"); continue; }
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      if (HOST_PROVIDED.includes(name)) out.push(e.name + ": " + name + " is a runtime dependency; move it to peerDependencies with optional: true");
    }
    for (const name of Object.keys(pkg.peerDependencies ?? {})) {
      if (!HOST_PROVIDED.includes(name)) continue;
      if (pkg.peerDependenciesMeta?.[name]?.optional !== true) out.push(e.name + ": " + name + " is a non-optional peer; npm installs it, so mark peerDependenciesMeta optional");
    }
  }
  return out;
}

function fixture(base, name, pkg) {
  mkdirSync(join(base, name));
  writeFileSync(join(base, name, "package.json"), JSON.stringify(pkg));
}

if (process.argv.includes("--selftest")) {
  const base = mkdtempSync(join(tmpdir(), "host-deps-"));
  let failed = 0;
  const expect = (label, got, want) => {
    const ok = got === want;
    console.log((ok ? "PASS " : "FAIL ") + label + " -> " + got + " (want " + want + ")");
    if (!ok) failed += 1;
  };
  try {
    fixture(base, "good", { peerDependencies: { "@opencode/plugin": ">=2.3.2", "solid-js": ">=1.9.0" }, peerDependenciesMeta: { "@opencode/plugin": { optional: true }, "solid-js": { optional: true } } });
    fixture(base, "as-dep", { dependencies: { effect: "^4.0.1" } });
    fixture(base, "peer-loud", { peerDependencies: { "@opentui/core": ">=0.8.0" } });
    expect("optional peers pass, two violations reported", violations(base).length, 2);
    expect("dependency is named", violations(base).some((l) => l.startsWith("as-dep: effect is a runtime dependency")), true);
    expect("non-optional peer is named", violations(base).some((l) => l.startsWith("peer-loud: @opentui/core is a non-optional peer")), true);
    rmSync(join(base, "as-dep"), { recursive: true, force: true });
    rmSync(join(base, "peer-loud"), { recursive: true, force: true });
    expect("a compliant tree is clean", violations(base).length, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  process.exit(failed === 0 ? 0 : 1);
} else {
  const found = violations(join(ROOT, "packages"));
  if (found.length) {
    for (const line of found) console.log("host-deps: " + line);
    process.exit(1);
  }
  console.log("host-deps: OK (host-provided packages are optional peers only)");
}
