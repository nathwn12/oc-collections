import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { testRender } from "@opentui/solid";
import flightDeck from "../src/tui/index.js";
import { copyFeedback } from "../src/tui/clipboard.js";

type HostWrite = (text: string) => Promise<{ status: string }>;
let hostWrite: HostWrite = async () => ({ status: "written" });

const FLOOR = String.fromCharCode(0x2265);

mock.module("../src/tui/host-clipboard.js", () => ({
  createHostClipboard: () => ({ writeText: (text: string) => hostWrite(text) }),
}));

function hostReturns(status: string): string[] {
  const writes: string[] = [];
  hostWrite = async (text: string) => {
    writes.push(text);
    return { status };
  };
  return writes;
}


type Render = (input: { sessionID: string }) => unknown;

interface Claim {
  readonly path: string;
  readonly render: Render;
}

const LIVE_SESSION = {
  id: "ses_test",
  projectID: "proj_a",
  agent: "orchestrator",
  model: { id: "deepseek-v4.1-flash", providerID: "opencode-go", variant: "high" },
  cost: 0.1913,
  tokens: { input: 517512, output: 75683, reasoning: 152995, cache: { read: 29174144, write: 0 } },
};

const created: string[] = [];
let savedXdg: string | undefined;
let xdgDirectory: string | undefined;

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-render-"));
  created.push(directory);
  return directory;
}

function globalConfigFile(): string {
  const directory = join(xdgDirectory!, "opencode");
  mkdirSync(directory, { recursive: true });
  return join(directory, "flight-deck.jsonc");
}

beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME;
  xdgDirectory = workspace();
  process.env.XDG_CONFIG_HOME = xdgDirectory;
  hostWrite = async () => ({ status: "written" });
});

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  savedXdg = undefined;
  xdgDirectory = undefined;
  while (created.length > 0) {
    const directory = created.pop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
});

interface HarnessExtras {
  readonly branch?: string;
  readonly family?: readonly string[];
  readonly children?: Record<string, unknown>;
  readonly messages?: readonly unknown[];
  readonly messagesBySession?: Record<string, readonly unknown[]>;
  readonly models?: readonly unknown[];
  readonly sessions?: readonly unknown[];
  readonly root?: (id: string) => string;
  readonly status?: (id: string) => string | undefined;
  readonly shells?: readonly unknown[];
  readonly omitShell?: boolean;
  readonly messageList?: (id: string) => readonly unknown[];
  readonly renderer?: unknown;
}

type DeltaHandler = (event: unknown) => void;

function harness(options: unknown, directory: string, session: unknown = undefined, extras: HarnessExtras = {}) {
  const claims: Claim[] = [];
  const toasts: string[] = [];
  const counts = { sessionList: 0, modelList: 0 };
  const totalsDirectory = mkdtempSync(join(tmpdir(), "flight-deck-render-totals-"));
  created.push(totalsDirectory);
  const mergedOptions = {
    lifetimeTotalsPath: join(totalsDirectory, "totals.json"),
    ...((options ?? {}) as Record<string, unknown>),
  };
  const deltaHandlers = new Map<string, DeltaHandler[]>();
  const emit = (type: string, sessionID: string, delta: string, at: number) => {
    for (const handler of deltaHandlers.get(type) ?? []) {
      handler({ data: { sessionID, assistantMessageID: "msg_1", ordinal: 0, delta }, created: at });
    }
  };
  const context = {
    options: mergedOptions,
    location: { directory },
    renderer: extras.renderer,
    theme: { text: { default: "#ffffff", subdued: "#888888" } },
    data: {
      on: (type: string, handler: DeltaHandler) => {
        const known = deltaHandlers.get(type) ?? [];
        known.push(handler);
        deltaHandlers.set(type, known);
        return () => {
          deltaHandlers.set(
            type,
            (deltaHandlers.get(type) ?? []).filter((entry) => entry !== handler),
          );
        };
      },
      location: {
        default: () => ({ directory }),
        vcs: {
          info: () => (extras.branch === undefined ? undefined : { branch: { current: extras.branch } }),
        },
        model: {
          list: () => {
            counts.modelList += 1;
            return extras.models ?? [];
          },
        },
      },
      session: {
        get: (id: string) => (id === "ses_test" ? session : extras.children?.[id]),
        cost: () => {
          const own = (session as { cost?: number } | undefined)?.cost ?? 0;
          let total = own;
          for (const child of Object.values(extras.children ?? {})) {
            total += (child as { cost?: number } | undefined)?.cost ?? 0;
          }
          return total;
        },
        list: () => {
          counts.sessionList += 1;
          return extras.sessions ?? [];
        },
        status: (id: string) =>
          extras.status === undefined ? (session === undefined ? undefined : "idle") : extras.status(id),
        family: () => extras.family ?? [],
        ...(extras.root === undefined ? {} : { root: (id: string) => extras.root!(id) }),
        message: {
          list: (id: string) => {
            if (extras.messageList !== undefined) return extras.messageList(id);
            const explicit = extras.messagesBySession?.[id] ?? extras.messages;
            if (explicit !== undefined) return explicit;
            const record = (id === "ses_test" ? session : extras.children?.[id]) as
              | { model?: unknown; cost?: unknown; tokens?: unknown }
              | undefined;
            if (record === undefined) return [];
            return [
              {
                id: `msg_${id}`,
                type: "assistant",
                model: record.model,
                time: { created: 0, completed: 1 },
                cost: record.cost,
                tokens: record.tokens,
              },
            ];
          },
        },
        permission: { list: () => [] },
      },
      ...(extras.omitShell === true ? {} : { shell: { list: () => extras.shells ?? [] } }),
    },
    ui: {
      slot: (claim: { append?: string; prepend?: string; render: Render }) => {
        const entry: Claim = { path: claim.append ?? claim.prepend ?? "unknown", render: claim.render };
        claims.push(entry);
        return () => {
          const index = claims.indexOf(entry);
          if (index >= 0) claims.splice(index, 1);
        };
      },
      toast: {
        show: (value: { message: string }) => {
          toasts.push(value.message);
        },
      },
    },
  };
  return { context: context as unknown as Parameters<typeof flightDeck.setup>[0], claims, toasts, counts, emit };
}

async function frameOf(render: Render, width: number, height: number, sessionID = "ses_test"): Promise<string> {
  const setup = await testRender(() => render({ sessionID }) as never, { width, height });
  try {
    await setup.renderOnce();
    return setup.captureCharFrame();
  } finally {
    setup.renderer.destroy();
  }
}

function railClaims(claims: Claim[]) {
  const sidebar = claims.find((claim) => claim.path === "sidebar.content");
  const sidebarFooter = claims.find((claim) => claim.path === "sidebar.footer");
  const footer = claims.find((claim) => claim.path === "prompt.footer.status");
  return { sidebar, sidebarFooter, footer };
}

test("renders the live rail with no configuration at all", async () => {
  const { context, claims, toasts } = harness(undefined, workspace(), LIVE_SESSION);
  flightDeck.setup(context);
  expect(toasts).toEqual([]);

  const { sidebar, sidebarFooter, footer } = railClaims(claims);
  expect(sidebar).toBeDefined();
  expect(sidebarFooter).toBeUndefined();
  expect(footer).toBeUndefined();

  const frame = await frameOf(sidebar!.render, 40, 20);
  expect(frame).not.toContain("FLIGHT DECK");
  expect(frame).toContain("orchestrator");
  expect(frame).toContain("deepseek-v4.1-flash · high");
  expect(frame).toContain("○ idle");
  expect(frame).toContain("$0.191");
  expect(frame).toContain("518k in · 76k out");
  expect(frame).toContain("29.2M read");
  expect(frame).not.toContain("visual rail");
  expect(frame).not.toContain("cosmetic build");
});

test("renders the opt-in branding pair when sidebar.footer.lines is set", async () => {
  const { context, claims } = harness(
    { sidebar: { footer: { lines: ["▸ FLIGHT DECK", "─────────────────"] } } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);

  const { sidebarFooter } = railClaims(claims);
  expect(sidebarFooter).toBeDefined();
  const footerFrame = await frameOf(sidebarFooter!.render, 40, 3);
  expect(footerFrame).toContain("▸ FLIGHT DECK");
  expect(footerFrame).toContain("─────────────────");
});

test("keeps compact Codex unavailable visible when persistence is disabled", async () => {
  const { context, claims } = harness({ sidebar: { rows: ["go", "dex"], persist: false } }, workspace(), LIVE_SESSION);
  const dispose = flightDeck.setup(context);
  try {
    const { sidebar, sidebarFooter } = railClaims(claims);
    expect(sidebarFooter).toBeUndefined();
    const frame = await frameOf(sidebar!.render, 40, 2);
    expect(frame).toContain("dex");
    expect(frame).toContain("unavailable");
    expect(frame.split("\n").filter(line => line.trim()).length).toBe(1);
  } finally { if (typeof dispose === "function") dispose(); }
});

test("renders the Go usage panel in the footer slot when sidebar.footer.go is set", async () => {
  const { context, claims } = harness({ sidebar: { footer: { go: true } } }, workspace(), LIVE_SESSION);
  flightDeck.setup(context);

  const { sidebarFooter } = railClaims(claims);
  expect(sidebarFooter).toBeDefined();
  const frame = await frameOf(sidebarFooter!.render, 40, 3);
  expect(frame).not.toContain("OPENCODE GO");
  expect(frame).toContain("rolling");
  expect(frame).toContain("weekly");
  expect(frame).toContain("monthly");
  expect(frame).toContain("\u2014");
});

test("renders the Go panel header only when the look opts in", async () => {
  const { context, claims } = harness(
    { sidebar: { footer: { go: { header: true } } } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);

  const { sidebarFooter } = railClaims(claims);
  expect(sidebarFooter).toBeDefined();
  const frame = await frameOf(sidebarFooter!.render, 40, 4);
  expect(frame).toContain("OPENCODE GO");
  expect(frame).toContain("rolling");
});

test("draws the fixed footer lines above the Go panel", async () => {
  const { context, claims } = harness(
    { sidebar: { footer: { lines: ["\u25B8 FLIGHT DECK", "\u2500".repeat(17)], go: true } } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);

  const { sidebarFooter } = railClaims(claims);
  const frame = await frameOf(sidebarFooter!.render, 40, 7);
  expect(frame).toContain("FLIGHT DECK");
  expect(frame).toContain("rolling");
  expect(frame.indexOf("FLIGHT DECK")).toBeLessThan(frame.indexOf("rolling"));
});

test("draws the family total for a childless session, and under a renamed label", async () => {
  const childless = async (options?: unknown) => {
    const { context, claims } = harness(
      options,
      workspace(),
      { ...LIVE_SESSION, cost: 0.1913 },
      { family: ["ses_test"] },
    );
    flightDeck.setup(context);
    const { sidebar } = railClaims(claims);
    return frameOf(sidebar!.render, 40, 14);
  };

  const plain = await childless({ sidebar: { rows: ["cost", "total"] } });
  expect(plain).toContain(`cost      ${FLOOR}$0.191`);
  expect(plain).toContain("total     $0.191 · 0 subagents");

  const renamed = await childless({
    sidebar: { rows: ["cost", "total"] },
    layout: { labels: { cost: "session", total: "lifetime" } },
  });
  expect(renamed).toContain(`session   ${FLOOR}$0.191`);
  expect(renamed).toContain("lifetime  $0.191 · 0 subagents");

  const family = await (async () => {
    const { context, claims } = harness(
      { sidebar: { rows: ["cost", "total"] }, layout: { labels: { cost: "session", total: "lifetime" } } },
      workspace(),
      { ...LIVE_SESSION, cost: 0.191 },
      { family: ["ses_test", "ses_child"], children: { ses_child: { cost: 0.0201 } } },
    );
    flightDeck.setup(context);
    const { sidebar } = railClaims(claims);
    return frameOf(sidebar!.render, 40, 8);
  })();
  expect(family).toContain("lifetime  $0.211 · 1 subagent");

  const empty = await (async () => {
    const { context, claims } = harness({ sidebar: { rows: ["cost", "total"] } }, workspace());
    flightDeck.setup(context);
    const { sidebar } = railClaims(claims);
    return frameOf(sidebar!.render, 40, 8);
  })();
  expect(empty).toContain("total     $0.000 · 0 subagents");
});

test("totals subagent sessions and reads context from the last request", async () => {
  const messages = [
    { type: "assistant", model: LIVE_SESSION.model, cost: 0.09565, tokens: { input: 100, output: 10, cache: { read: 1000, write: 0 } } },
    { type: "assistant", model: LIVE_SESSION.model, cost: 0.09565, tokens: { input: 212, output: 415, reasoning: 686, cache: { read: 175744, write: 0 } } },
  ];
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    family: ["ses_test", "ses_child"],
    children: { ses_child: { cost: 0.02010514 } },
    messagesBySession: { ses_test: messages },
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 14);
  expect(frame).toContain("$0.211");
  expect(frame).toContain("1 subagent");
  expect(frame).toContain("176k used");
});

test("draws the context gauge, matching provider as well as model id", async () => {
  const messages = [{ tokens: { input: 212, output: 415, cache: { read: 175744, write: 0 } } }];
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    messages,
    models: [
      { id: "deepseek-v4.1-flash", providerID: "openrouter", limit: { context: 1048576, output: 384000 } },
      { id: "deepseek-v4.1-flash", providerID: "opencode-go", limit: { context: 1000000, output: 384000 } },
    ],
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 16);
  expect(frame).toContain("context");
  expect(frame).toContain("██░░░░░░░░ ~18%");
  expect(frame).not.toContain("17%");
});

test("keeps the sidebar empty until the host supplies session data", async () => {
  const { context, claims } = harness({ sidebar: { persist: false } }, workspace());
  flightDeck.setup(context);

  const { sidebar, sidebarFooter } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 4);
  expect(frame).not.toContain("FLIGHT DECK");
  expect(frame).not.toContain("agent");
  expect(frame).toContain("spend     $0.000");
  expect(sidebarFooter).toBeUndefined();
});

test("renders the text a user configured, alongside the live rows", async () => {
  const { context, claims } = harness(
    { sidebar: { lines: ["CUSTOM RAIL"], rows: ["agent"] }, footer: { text: "hello deck" } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);

  const { sidebar, sidebarFooter, footer } = railClaims(claims);
  const sidebarFrame = await frameOf(sidebar!.render, 40, 4);
  expect(sidebarFrame).toContain("CUSTOM RAIL");
  expect(sidebarFrame).toContain("orchestrator");
  expect(sidebarFrame).not.toContain("FLIGHT DECK");
  expect(sidebarFooter).toBeUndefined();

  const footerFrame = await frameOf(footer!.render, 60, 3);
  expect(footerFrame).toContain("hello deck");
  expect(footerFrame).not.toContain("Flight Deck");
});

test("merges the on-disk config file with host options", async () => {
  writeFileSync(
    globalConfigFile(),
    `{
      // file config
      "sidebar": { "lines": ["FILE RAIL"] },
      "footer": { "text": "FILE FOOTER" },
    }`,
  );

  const { context, claims } = harness({ footer: { text: "HOST FOOTER" } }, workspace());
  flightDeck.setup(context);

  const { sidebar, footer } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 16)).toContain("FILE RAIL");
  expect(await frameOf(footer!.render, 60, 3)).toContain("HOST FOOTER");
});

test("uses the config file alone when the host sends nothing", async () => {
  writeFileSync(globalConfigFile(), `{ "footer": { "text": "FILE ONLY" } }`);

  const { context, claims } = harness(undefined, workspace());
  flightDeck.setup(context);

  const { footer } = railClaims(claims);
  expect(await frameOf(footer!.render, 60, 3)).toContain("FILE ONLY");
});

test("omits disabled rails and warns once about bad config", async () => {
  const { context, claims, toasts } = harness({ sidebar: { enabled: false }, footer: { text: 7 } }, workspace());
  flightDeck.setup(context);

  expect(claims.map((claim) => claim.path)).toEqual(["prompt.footer.status"]);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(/^Ignoring invalid config: /);
  expect(toasts[0]).toContain("footer.text");
});

test("warns about an unknown row name", async () => {
  const { context, toasts } = harness({ sidebar: { rows: ["agent", "nope"] } }, workspace());
  flightDeck.setup(context);

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toContain("sidebar.rows[1]");
  expect(toasts[0]).toContain("not a known field");
});

test("registers the sidebar slots when just the prompt footer is disabled", async () => {
  const { context, claims, toasts } = harness({ footer: { enabled: false } }, workspace());
  flightDeck.setup(context);

  expect(toasts).toEqual([]);
  expect(claims.map((claim) => claim.path)).toEqual(["sidebar.content"]);
});

test("summarises additional config problems", async () => {
  const { context, toasts } = harness({ footer: { enabled: "yes", text: 7 } }, workspace());
  flightDeck.setup(context);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(/\(\+1 more\)$/);
});

test("warns and keeps rendering when the config file is broken", async () => {
  writeFileSync(globalConfigFile(), `{ "footer": { "text": }`);

  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };

  let claims: Claim[] = [];
  let toasts: string[] = [];
  try {
    const built = harness(undefined, workspace(), LIVE_SESSION);
    claims = built.claims;
    toasts = built.toasts;
    await flightDeck.setup(built.context);
  } finally {
    console.warn = original;
  }

  expect(warnings.some((line) => line.includes("flight-deck") && line.includes("could not be parsed"))).toBe(true);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toContain("could not be parsed");

  const { sidebar, sidebarFooter, footer } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 20)).toContain("orchestrator");
  expect(sidebarFooter).toBeUndefined();
  expect(footer).toBeUndefined();
});


test("keeps the glyph turning while a subagent runs, though the parent reads idle", async () => {
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    family: ["ses_test", "ses_child"],
    children: { ses_child: { cost: 0.02 } },
    status: (id) => (id === "ses_child" ? "running" : "idle"),
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 16);
  expect(frame).toContain("running");
  expect(frame).not.toContain("idle");
});

test("keeps the glyph turning while a shell command runs", async () => {
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    status: () => "idle",
    shells: [{ status: "running", command: "bun test", metadata: { sessionID: "ses_test" } }],
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 16);
  expect(frame).toContain("running");
  expect(frame).not.toContain("idle");
});

test("finds a running subagent even when a sibling status cannot be read", async () => {
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    family: ["ses_test", "ses_broken", "ses_child"],
    children: { ses_broken: {}, ses_child: {} },
    status: (id) => {
      if (id === "ses_broken") throw new Error("unreadable");
      return id === "ses_child" ? "running" : "idle";
    },
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 16)).toContain("running");
});

test("reads idle only when nothing anywhere is running", async () => {
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION, {
    status: () => "idle",
    shells: [{ status: "exited", command: "bun test", metadata: { sessionID: "ses_test" } }],
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 16)).toContain("○ idle");
});

test("omits the status row rather than guess when the host will not say", async () => {
  const { context, claims } = harness({ sidebar: { persist: false } }, workspace(), LIVE_SESSION, {
    status: () => undefined,
    omitShell: true,
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 16);
  expect(frame).toContain("orchestrator");
  expect(frame).not.toContain("idle");
  expect(frame).not.toContain("running");
});


test("sums only the open session's project, not every session the host knows", async () => {
  const { context, claims } = harness({ sidebar: { rows: ["project"] } }, workspace(), LIVE_SESSION, {
    sessions: [
      { id: "ses_test", projectID: "proj_a", cost: 0.1913 },
      { id: "ses_sibling", projectID: "proj_a", cost: 0.5 },
      { id: "ses_third", projectID: "proj_a", cost: 0.25 },
      { id: "ses_other", projectID: "proj_b", cost: 900 },
      { id: "ses_legacy", cost: 5 },
    ],
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("project   $0.941 · 3 sessions");
  expect(frame).not.toContain("$900");
  expect(frame).not.toContain("5 sessions");
});

test("falls back to every session when the host reports no project id", async () => {
  const { context, claims } = harness(
    { sidebar: { rows: ["project"] } },
    workspace(),
    { ...LIVE_SESSION, projectID: undefined },
    { sessions: [{ id: "ses_test", cost: 0.1913 }, { id: "ses_other", cost: 900 }] },
  );
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("project   $900.19 · 2 sessions");
});

test("the spark row renders as many samples as sparkWidth asks for", async () => {
  const messages = Array.from({ length: 20 }, (_, index) => ({
    type: "assistant",
    tokens: { output: index + 1 },
  }));
  const { context, claims } = harness(
    { sidebar: { rows: ["spark"] }, layout: { sparkWidth: 16 } },
    workspace(),
    LIVE_SESSION,
    { messages },
  );
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  const expected = "▂▃▃▃▄▄▄▅▅▅▆▆▆▇▇█";
  expect(frame).toContain(`spark     ${expected}`);
});

test("the turns row counts prompts, not every message record", async () => {
  const messages = [
    { type: "user" },
    { type: "assistant", tokens: { output: 10 } },
    { type: "system" },
    { type: "shell" },
    { type: "user" },
  ];
  const { context, claims } = harness({ sidebar: { rows: ["turns"] } }, workspace(), LIVE_SESSION, {
    messages,
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("turns     2");
  expect(frame).not.toContain("turns     5");
});

test("derives only the rows actually on the rail", async () => {
  const { context, claims, counts } = harness(
    { sidebar: { rows: ["agent"], persist: false } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("orchestrator");
  expect(counts.sessionList).toBe(0);
  expect(counts.modelList).toBe(0);
});

test("a subagent session totals the family root but costs only its own model", async () => {
  const { context, claims } = harness(
    { sidebar: { rows: ["cost", "total"], persist: false } },
    workspace(),
    LIVE_SESSION,
    {
    family: ["ses_root", "ses_test", "ses_sibling"],
    children: { ses_root: { cost: 5 }, ses_sibling: { cost: 3 } },
    root: () => "ses_root",
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 8);
  expect(frame).toContain(`cost      ${FLOOR}$0.191`);
  expect(frame).toContain("$8.19 · 2 subagents");
});

test("a subagent total is still summed for the family root", async () => {
  const { context, claims } = harness({ sidebar: { rows: ["cost"] } }, workspace(), LIVE_SESSION, {
    family: ["ses_test", "ses_child"],
    children: { ses_child: { cost: 0.02 } },
    root: (id) => id,
  });
  flightDeck.setup(context);

  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 8);
  expect(frame).toContain("cost      $0.211 · 1 subagent");
});

test("reads rt as the session's own realtime estimate", async () => {
  const at = Date.now() - 1_000;
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      { type: "assistant", time: { created: at - 59_000, completed: at - 58_000 }, tokens: { output: 200, reasoning: 900 } },
    ],
    ses_child: [
      { type: "assistant", time: { created: at - 59_000, completed: at - 55_000 }, tokens: { output: 300 } },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { scope: "session", display: "rt" } } },
    workspace(),
    { time: { created: at - 600_000 }, tokens: { output: 30_000, reasoning: 30_000 } },
    {
      family: ["ses_test", "ses_child"],
      messagesBySession,
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       0 tok/s");
  emit("session.text.delta", "ses_test", "x".repeat(500), at);
  emit("session.text.delta", "ses_child", "x".repeat(5000), at);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       100 tok/s");
  expect(frame).not.toContain("1100 tok/s");
});

test("reads the settled-turn average when explicitly selected", async () => {
  const now = Date.now();
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      {
        type: "assistant",
        time: { created: now - 60_000, streamed: now - 58_000 },
        tokens: { output: 200, reasoning: 900 },
      },
    ],
    ses_child: [
      { type: "assistant", time: { created: now - 60_000, streamed: now - 55_000 }, tokens: { output: 300 } },
    ],
  };
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "avg" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 30_000, reasoning: 30_000 } },
    {
      family: ["ses_test", "ses_child"],
      messagesBySession,
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       280 tok/s");
  await Bun.sleep(1_100);
  messagesBySession.ses_child = [
    { type: "assistant", time: { created: now - 60_000, streamed: now - 54_000 }, tokens: { output: 1300 } },
  ];
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       400 tok/s");
  expect(frame).not.toContain("1000 tok/s");
});

test("draws both figures on one line when the display asks for both", async () => {
  const now = Date.now();
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "both" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    {
      messages: [
        {
          type: "assistant",
          time: { created: now - 60_000, streamed: now - 58_000 },
          tokens: { output: 200, reasoning: 900 },
        },
      ],
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  emit("session.text.delta", "ses_test", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       100 rt · 550 avg");
});

test("both mode degrades to hiding when nothing settled and nothing generates", async () => {
  const now = Date.now();
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "both" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    {
      messages: [{ type: "assistant", time: { created: now - 500 }, tokens: { output: 50 } }],
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       0 rt · 0 avg");
  expect(frame).not.toContain("ttft");
});

test("the average excludes the in-flight turn's tokens and time together", async () => {
  const now = Date.now();
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "avg" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    {
      messages: [
        {
          type: "assistant",
          time: { created: now - 60_000, streamed: now - 58_000 },
          tokens: { output: 200, reasoning: 900 },
        },
        { type: "assistant", time: { created: now - 500 }, tokens: { output: 5_000 } },
      ],
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       550 tok/s");
  expect(frame).not.toContain("2440");
});

test('scope "session" hides the row while only a child streams', async () => {
  const now = Date.now();
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      { type: "assistant", time: { created: now - 60_000, completed: now - 58_000 }, tokens: { output: 200 } },
    ],
    ses_child: [
      { type: "assistant", time: { created: now - 60_000, completed: now - 55_000 }, tokens: { output: 300 } },
    ],
  };
  const sessionHarness = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { scope: "session", display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 30_000, reasoning: 30_000 } },
    {
      family: ["ses_test", "ses_child"],
      messagesBySession,
    },
  );
  flightDeck.setup(sessionHarness.context);
  const sessionSidebar = railClaims(sessionHarness.claims).sidebar;
  sessionHarness.emit("session.text.delta", "ses_child", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(sessionSidebar!.render, 40, 6)).toContain("tps       0 tok/s");
  const familyHarness = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 30_000, reasoning: 30_000 } },
    {
      family: ["ses_test", "ses_child"],
      messagesBySession,
    },
  );
  flightDeck.setup(familyHarness.context);
  const familySidebar = railClaims(familyHarness.claims).sidebar;
  familyHarness.emit("session.text.delta", "ses_child", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(familySidebar!.render, 40, 6)).toContain("tps       100 tok/s");
});


test("reads the session's own delta stream, not the family's or the lifetime record", async () => {
  const at = Date.now() - 1_000;
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      { type: "assistant", time: { created: at - 3_600_000, completed: at - 3_599_000 }, tokens: { output: 30 } },
      { type: "assistant", time: { created: at - 10_000, completed: at - 9_000 }, tokens: { output: 90 } },
    ],
    ses_child: [
      { type: "assistant", time: { created: at - 9_500, completed: at - 8_000 }, tokens: { output: 180 } },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { scope: "session", display: "rt" } } },
    workspace(),
    { time: { created: at - 600_000 }, tokens: { output: 30_000 } },
    {
      family: ["ses_test", "ses_child"],
      messagesBySession,
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  emit("session.text.delta", "ses_test", "x".repeat(500), at);
  emit("session.text.delta", "ses_child", "x".repeat(5000), at);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       100 tok/s");
  expect(frame).not.toContain("50 tok/s");
  expect(frame).not.toContain("1100 tok/s");
});

test("reads zero when the stream goes stale instead of holding the figure", async () => {
  const now = Date.now();
  const messages = [
    { type: "assistant", time: { created: now - 120_000, completed: now - 118_000 }, tokens: { output: 500 } },
  ];
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 500 } },
    { messages },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  emit("session.text.delta", "ses_test", "x".repeat(500), now - 10_000);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       0 tok/s");
  emit("session.text.delta", "ses_test", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       100 tok/s");
});

test("simultaneous bursts accumulate over their shared coverage", async () => {
  setSystemTime(new Date(Date.now()));
  try {
    const now = Date.now();
    const messages = [
      { type: "assistant", time: { created: now - 120_000, completed: now - 118_000 }, tokens: { output: 500 } },
    ];
    const { context, claims, emit } = harness(
      { sidebar: { rows: ["tps"], persist: false, tps: { display: "rt" } } },
      workspace(),
      { time: { created: now - 600_000 }, tokens: { output: 200 } },
      { messages },
    );
    flightDeck.setup(context);
    const { sidebar } = railClaims(claims);
    const at = Date.now() - 1_000;
    emit("session.text.delta", "ses_test", "x".repeat(500), at);
    emit("session.text.delta", "ses_test", "x".repeat(500), at);
    expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       200 tok/s");
  } finally {
    setSystemTime();
  }
});

test("the average ends a turn at streamed while the realtime figure needs no stamps", async () => {
  const now = Date.now();
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      {
        type: "assistant",
        time: { created: now - 60_000, streamed: now - 58_000, completed: now - 55_000 },
        tokens: { output: 60 },
      },
      { type: "assistant", time: { created: now - 20_000, completed: now - 18_000 }, tokens: { output: 60 } },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "avg" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    { messagesBySession },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       30 tok/s");
  await Bun.sleep(1_100);
  messagesBySession.ses_test = [
    {
      type: "assistant",
      time: { created: now - 60_000, streamed: now - 58_000, completed: now - 50_000 },
      tokens: { output: 60 },
    },
    { type: "assistant", time: { created: now - 20_000, completed: now - 17_000 }, tokens: { output: 160 } },
  ];
  emit("session.text.delta", "ses_test", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       30 tok/s");
});

test("counts a reasoning delta in the realtime figure", async () => {
  const now = Date.now();
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      { type: "assistant", time: { created: now - 60_000, completed: now - 58_000 }, tokens: { output: 60, reasoning: 40 } },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    { messagesBySession },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  emit("session.reasoning.delta", "ses_test", "x".repeat(500), Date.now() - 1_000);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       100 tok/s");
});

test("keeps reasoning on its own row while rt paces the stream", async () => {
  const now = Date.now();
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_test: [
      {
        type: "assistant",
        time: { created: now - 60_000, streamed: now - 58_000 },
        tokens: { output: 60, reasoning: 174857 },
      },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps", "reasoning"], persist: false, tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 60, reasoning: 174857 } },
    { messagesBySession },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       0 tok/s");
  emit("session.text.delta", "ses_test", "x".repeat(5000), Date.now() - 1_000);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       1000 tok/s");
  expect(frame).toContain("reasoning 175k");
});

test("counts a stamped turn that produced no tokens in the denominator", async () => {
  const now = Date.now();
  const messages = [
    { type: "assistant", time: { created: now - 4_000, streamed: now - 2_000 }, tokens: { output: 100 } },
    { type: "assistant", time: { created: now - 2_000, streamed: now }, tokens: { output: 0 } },
  ];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "avg" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    { messages },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       25 tok/s");
  expect(frame).not.toContain("50 tok/s");
});

test("hides an in-flight turn on first sight, before any delta exists", async () => {
  const now = Date.now();
  const messages = [{ type: "assistant", time: { created: now - 500 }, tokens: { output: 50 } }];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    { messages },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       0 tok/s");
});

test("hides tps on an unstamped host instead of billing idle as work", async () => {
  const now = Date.now();
  const messages = [
    { type: "assistant", tokens: { output: 10_000 } },
    { type: "assistant", tokens: { output: 20_000 } },
  ];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false } },
    workspace(),
    { time: { created: now - 60_000, updated: now }, tokens: { output: 30_000 } },
    { messages, status: () => "running" },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       0 tok/s");
});

test("hides tps until the host has proven it stamps or not", async () => {
  const now = Date.now();
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false } },
    workspace(),
    { time: { created: now - 60_000, updated: now }, tokens: { output: 30_000 } },
    { messages: [{ type: "user" }, { type: "system" }] },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       0 tok/s");
});

test("a zero-output stamped turn proves the host stamps and is counted, but yields no rate", async () => {
  const now = Date.now();
  const messages = [
    { type: "assistant", time: { created: now - 2_000, completed: now - 1_000 }, tokens: { output: 0 } },
  ];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false } },
    workspace(),
    { time: { created: now - 60_000, updated: now }, tokens: { output: 30_000 } },
    { messages },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       0 tok/s");
});

test("never falls back once the host is known to stamp, even if a read fails", async () => {
  const now = Date.now();
  const stamped = [
    { type: "assistant", time: { created: now - 3_000, completed: now - 1_000 }, tokens: { output: 60 } },
  ];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 0 } },
    {
      children: {
        ses_other: { time: { created: now - 60_000, updated: now }, tokens: { output: 30_000 } },
      },
      messageList: (id) => {
        if (id === "ses_other") throw new Error("transient message read failure");
        return stamped;
      },
      status: (id) => (id === "ses_test" ? "running" : "idle"),
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);

  const first = await frameOf(sidebar!.render, 40, 6);
  expect(first).toContain("tps       0 tok/s");

  const second = await frameOf(sidebar!.render, 40, 6, "ses_other");
  expect(second).toContain("tps       0 tok/s");
  expect(second).not.toContain("500 tok/s");
});

test("a subagent session paces its own stream, not its family's", async () => {
  const at = Date.now() - 1_000;
  const messagesBySession: Record<string, readonly unknown[]> = {
    ses_root: [
      { type: "assistant", time: { created: at - 10_000, completed: at - 8_000 }, tokens: { output: 6_000 } },
    ],
    ses_test: [
      { type: "assistant", time: { created: at - 10_000, completed: at - 8_000 }, tokens: { output: 120 } },
    ],
    ses_sibling: [
      { type: "assistant", time: { created: at - 10_000, completed: at - 8_000 }, tokens: { output: 6_000 } },
    ],
  };
  const { context, claims, emit } = harness(
    { sidebar: { rows: ["tps"], persist: false, tps: { scope: "session", display: "rt" } } },
    workspace(),
    { time: { created: at - 600_000 }, tokens: { output: 120 } },
    {
      family: ["ses_root", "ses_test", "ses_sibling"],
      messagesBySession,
      root: () => "ses_root",
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  emit("session.text.delta", "ses_test", "x".repeat(500), at);
  emit("session.text.delta", "ses_sibling", "x".repeat(5000), at);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tps       100 tok/s");
  expect(frame).not.toContain("1100 tok/s");
});

test("draws the updated row from the newest host message stamp", async () => {
  const stamp = Date.UTC(2026, 9, 27, 14, 32, 7);
  const { context, claims } = harness(
    {
      sidebar: { rows: ["updated"], persist: false },
      format: {
        timestamp: { locale: "en-US", dateStyle: "short", timeStyle: "medium", hour12: false, timeZone: "UTC" },
      },
    },
    workspace(),
    LIVE_SESSION,
    {
      messages: [
        { type: "user", time: { created: stamp - 120_000 } },
        { type: "assistant", time: { created: stamp - 60_000, completed: stamp }, tokens: { output: 1 } },
      ],
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 60, 6)).toContain("updated   10/27/26, 14:32:07");
});


test("draws no ses row unless it is opted in", async () => {
  const { context, claims } = harness(undefined, workspace(), LIVE_SESSION);
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 20);
  expect(frame).not.toContain("ses_");
});

test("renders the opt-in ses row as a pruned preview, never the full id", async () => {
  const id = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";
  const { context, claims } = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION);
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 60, 4, id);
  expect(frame).toContain("session   ses_f07dc9b3bffeV…");
  expect(frame).not.toContain(id);
});

test("never lets the ses row exceed the value column, even at a narrow width", async () => {
  const id = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";
  const { context, claims } = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION);
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 20, 6, id);
  expect(frame.replace(/\s/g, "")).not.toContain(id);
});

test("copies the full session id on a click while the row shows the pruned preview, with no success toast", async () => {
  const writes = hostReturns("written");
  const osc52: string[] = [];
  const renderer = {
    capabilities: { osc52_support: "supported", remote: false },
    copyToClipboardOSC52: (text: string) => {
      osc52.push(text);
      return true;
    },
  };
  const fullId = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";
  const { context, claims, toasts } = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION, { renderer });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);

  const setup = await testRender(
    () => sidebar!.render({ sessionID: fullId }) as never,
    { width: 40, height: 4 },
  );
  try {
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain(fullId);
    expect(frame).toContain("ses_f07dc9b3bffeV…");
    expect(writes).toEqual([]);
    expect(toasts).toEqual([]);
    await setup.mockMouse.click(2, 0);
    await Bun.sleep(1);
    expect(writes).toEqual([fullId]);
    expect(writes[0]).not.toBe("ses_f07dc9b3bffeV…");
    expect(osc52).toEqual([]);
    expect(toasts).toEqual([]);
  } finally {
    setup.renderer.destroy();
  }
});

test("an OSC52-only dispatch on a click reports a non-success, never a verified copy", async () => {
  hostReturns("unsupported");
  const { context, claims, toasts } = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION, {
    renderer: {
      capabilities: { osc52_support: "supported", remote: false },
      copyToClipboardOSC52: () => true,
    },
  });
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);

  const setup = await testRender(
    () => sidebar!.render({ sessionID: "ses_abcdef1234567890" }) as never,
    { width: 40, height: 4 },
  );
  try {
    await setup.renderOnce();
    await setup.mockMouse.click(2, 0);
    await Bun.sleep(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toBe(copyFeedback({ verified: false, outcome: "osc52-dispatched" }, "ses_abcdef1234567890").message);
    expect(toasts[0]).not.toContain("ses_abcdef1234567890");
  } finally {
    setup.renderer.destroy();
  }
});

test("a click on the ses row reports failure and never the success when no backend can copy", async () => {
  hostReturns("unsupported");
  const { context, claims, toasts } = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION);
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);

  const setup = await testRender(
    () => sidebar!.render({ sessionID: "ses_abcdef1234567890" }) as never,
    { width: 40, height: 4 },
  );
  try {
    await setup.renderOnce();
    await setup.mockMouse.click(2, 0);
    await Bun.sleep(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toBe(copyFeedback({ verified: false, outcome: "unsupported" }, "ses_abcdef1234567890").message);
    expect(toasts[0]).not.toBe(copyFeedback({ verified: true, outcome: "written" }, "ses_abcdef1234567890").message);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("session   ses_abcdef1234567…");
    expect(frame).not.toContain("ses_abcdef1234567890");
  } finally {
    setup.renderer.destroy();
  }
});


test('sidebar.rows ["session"] renders the same rail line as ["ses"]', async () => {
  const id = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";
  const alias = harness({ sidebar: { rows: ["session"] } }, workspace(), LIVE_SESSION);
  flightDeck.setup(alias.context);
  const canonical = harness({ sidebar: { rows: ["ses"] } }, workspace(), LIVE_SESSION);
  flightDeck.setup(canonical.context);

  expect(alias.toasts).toEqual([]);
  expect(canonical.toasts).toEqual([]);

  const aliasFrame = await frameOf(railClaims(alias.claims).sidebar!.render, 60, 4, id);
  const canonicalFrame = await frameOf(railClaims(canonical.claims).sidebar!.render, 60, 4, id);
  expect(aliasFrame).toBe(canonicalFrame);
  expect(aliasFrame).toContain("session   ses_f07dc9b3bffeV…");
  expect(aliasFrame).not.toContain(id);

  const narrowAlias = await frameOf(railClaims(alias.claims).sidebar!.render, 20, 6, id);
  const narrowCanonical = await frameOf(railClaims(canonical.claims).sidebar!.render, 20, 6, id);
  expect(narrowAlias).toBe(narrowCanonical);
  expect(narrowAlias.replace(/\s/g, "")).not.toContain(id);
});

test("renders zero skeletons through the real panel when the host has no data", async () => {
  const { context, claims } = harness(
    { sidebar: { rows: ["tps", "elapsed", "cost", "tokens", "cache"] } },
    workspace(),
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 8);
  expect(frame).toContain("tps       0 tok/s");
  expect(frame).toContain("elapsed   0s");
  expect(frame).toContain("cost      $0.000");
  expect(frame).toContain("tokens    0 in · 0 out");
  expect(frame).toContain("cache     0 read");
});

test("keeps caution absent under persist when there is nothing to say", async () => {
  const { context, claims } = harness(
    { caution: { enabled: true }, sidebar: { rows: ["caution"] } },
    workspace(),
    LIVE_SESSION,
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 4);
  expect(frame).not.toContain("caution");
});

test("reads 0 tok/s on an idle session through the real panel", async () => {
  const now = Date.now();
  const messages = [
    { type: "assistant", time: { created: now - 120_000, completed: now - 118_000 }, tokens: { output: 500 } },
  ];
  const { context, claims } = harness(
    { sidebar: { rows: ["tps"], tps: { display: "rt" } } },
    workspace(),
    { time: { created: now - 600_000 }, tokens: { output: 500 } },
    { messages, status: () => "idle" },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  expect(await frameOf(sidebar!.render, 40, 6)).toContain("tps       0 tok/s");
});

test("rolls the family tokens and cache reads up to the token rows", async () => {
  const { context, claims } = harness(
    { sidebar: { rows: ["tokens", "cache"] } },
    workspace(),
    { cost: 1, tokens: { input: 1_000, output: 2_000, cache: { read: 4_000, write: 0 } } },
    {
      family: ["ses_test", "ses_child"],
      children: {
        ses_child: { cost: 0.5, tokens: { input: 3_000, output: 4_000, cache: { read: 6_000, write: 0 } } },
      },
    },
  );
  flightDeck.setup(context);
  const { sidebar } = railClaims(claims);
  const frame = await frameOf(sidebar!.render, 40, 6);
  expect(frame).toContain("tokens    4k in · 6k out");
  expect(frame).toContain("cache     71% hit · 10k read");
  expect(frame).not.toContain("1k in · 2k out");
});
