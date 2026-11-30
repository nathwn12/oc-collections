// Runs the getter-capture probe in its own Bun process so its narrow JSX mock
// cannot leak into the rest of the suite. This is the ordinary gate path for
// the clock/liveness assertions in fixtures/idle-getter.probe.ts.
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const probe = join(here, "idle-getter.probe.ts");

test("production slot getter: clock liveness and zero unchanged-history visits", async () => {
  const result = await Bun.spawn(["bun", "test", "./fixtures/idle-getter.probe.ts"], {
    cwd: join(here, ".."),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
  ]);
  const code = await result.exited;
  if (code !== 0) console.error(out, err);
  expect(code).toBe(0);
  expect(out).toContain("TTL default ticks=0/0 0/0");
  expect(out).toContain("TTL avg ticks=0/0 0/0");
  expect(out).toContain("TTL both ticks=0/0 0/0");
}, 60_000);
