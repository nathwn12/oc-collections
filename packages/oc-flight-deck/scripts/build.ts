// Build the shipped plugin entries to plain compiled JS in `dist/`.
//
// The host's Solid transform skips node_modules, so plugin TSX must be compiled
// here with the same transform and runtime-module ids the host uses (v2.4.3
// packages/tui/src/plugin/runtime-plugin-support.bun.ts). That makes the
// plugin's signals, memos and JSX getters share the host's reactive graph:
// host store writes repaint the slot, while clock frames do not rescan history.
// See the local oc-tps reference at 2b7352a scripts/build.ts.

import { rm } from "node:fs/promises";
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin";
import { runtimeModuleIdForSpecifier } from "@opentui/core/runtime-plugin";

const root = import.meta.dir.endsWith("scripts")
  ? `${import.meta.dir}/..`
  : import.meta.dir;
await rm(`${root}/dist`, { recursive: true, force: true });

const shared = new Set([
  "@opencode/plugin/tui",
  "@opentui/core",
  "@opentui/solid",
  "solid-js",
  "solid-js/store",
]);

const result = await Bun.build({
  entrypoints: [`${root}/src/index.ts`, `${root}/src/tui/index.tsx`],
  outdir: `${root}/dist`,
  root: `${root}/src`,
  format: "esm",
  target: "bun",
  minify: false,
  sourcemap: "none",
  external: ["opentui:*", "@opentui/*", "solid-js", "solid-js/store", "@opencode/*"],
  plugins: [
    createSolidTransformPlugin({
      moduleName: runtimeModuleIdForSpecifier("@opentui/solid"),
      resolvePath(specifier) {
        if (shared.has(specifier)) return runtimeModuleIdForSpecifier(specifier);
        return null;
      },
    }),
  ],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(result.outputs.map((output) => output.path).join("\n"));
