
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
