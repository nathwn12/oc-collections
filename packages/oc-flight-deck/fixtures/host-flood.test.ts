import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createSignal } from "solid-js/dist/solid.js";
import { testRender } from "@opentui/solid";
import flightDeck from "../src/tui/index.js";

// Mock Rust-host regression for the effect flood: every storage.memory
// update the ticker makes is one outbound message to the host, and the
// host kills the plugin when the untaken queue passes 512 messages.
// At the default 100ms refresh a busy session wrote the frame store
// 10 times a second, each write waking the rail render. The busy
// ticker interval is now floored at 250ms, so a 650ms busy window
// costs at most 3 outbound writes instead of about 6.

const created: string[] = [];
let savedXdg: string | undefined;

beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME;
  const directory = mkdtempSync(join(tmpdir(), "fd-hostflood-"));
  created.push(directory);
  process.env.XDG_CONFIG_HOME = directory;
});

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  savedXdg = undefined;
  while (created.length > 0) {
    const directory = created.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a busy session at the default refresh writes the frame store at most 3 times per 650ms", async () => {
  const totals = mkdtempSync(join(tmpdir(), "fd-hostflood-totals-"));
  created.push(totals);
  const session = {
    id: "ses_test",
    projectID: "proj_a",
    agent: "orchestrator",
    model: { id: "m", providerID: "p" },
    cost: 0.1,
    tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0 },
  };
  const messages = [{ id: "u1", type: "user", time: { created: 1 } }];
  const [frameSignal, setFrameSignal] = createSignal({ frame: 0 });
  const writes = { count: 0 };
  type Claim = { path: string; render: (input: { sessionID: string }) => unknown };
  const claims: Claim[] = [];
  const directory = process.env.XDG_CONFIG_HOME!;
  const context = {
    options: { lifetimeTotalsPath: join(totals, "totals.json") },
    location: { directory },
    theme: { text: { default: "#ffffff", subdued: "#888888" } },
    storage: {
      memory: () => [
        {
          get frame() {
            return frameSignal().frame;
          },
        },
        (mutation: (draft: { frame: number }) => void) => {
          writes.count += 1;
          setFrameSignal((previous) => {
            const next = { ...previous };
            mutation(next);
            return next;
          });
        },
      ],
    },
    data: {
      on: () => () => {},
      location: {
        default: () => ({ directory }),
        vcs: { info: () => undefined },
        model: { list: () => [] },
      },
      session: {
        get: (id: string) => (id === "ses_test" ? session : undefined),
        cost: () => 0.1,
        list: () => [],
        status: () => "running",
        family: () => ["ses_test"],
        root: (id: string) => id,
        message: { list: () => messages },
        permission: { list: () => [] },
      },
      shell: { list: () => [] },
    },
    ui: {
      slot: (claim: { append?: string; prepend?: string; render: Claim["render"] }) => {
        const entry: Claim = { path: claim.append ?? claim.prepend ?? "unknown", render: claim.render };
        claims.push(entry);
        return () => {
          const index = claims.indexOf(entry);
          if (index >= 0) claims.splice(index, 1);
        };
      },
      toast: { show: () => {} },
    },
  } as unknown as Parameters<typeof flightDeck.setup>[0];

  const disposeRaw = flightDeck.setup(context);
  const dispose = typeof disposeRaw === "function" ? disposeRaw : () => {};
  const sidebar = claims.find((claim) => claim.path === "sidebar.content")?.render;
  expect(sidebar).toBeDefined();

  const mounted = await testRender(() => sidebar!({ sessionID: "ses_test" }) as never, { width: 60, height: 24 });
  try {
    await mounted.renderOnce();
    // The open user turn makes the session busy, so the ticker writes
    // at busy cadence from here. Count only this window.
    writes.count = 0;
    await sleep(650);
    const during = writes.count;
    console.log(`ticker host writes in 650ms busy window: ${during}`);
    expect(frameSignal().frame).toBeGreaterThan(0);
    expect(during).toBeGreaterThanOrEqual(1);
    expect(during).toBeLessThanOrEqual(3);
  } finally {
    mounted.renderer.destroy();
    dispose();
  }
});