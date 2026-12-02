import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
mock.module("solid-js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/dist/server.js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/store", () => require("solid-js/store/dist/store.js"));
mock.module("solid-js/store/dist/server.js", () => require("solid-js/store/dist/store.js"));
const { testRender } = await import("@opentui/solid");
const { GO_CREDENTIAL_TIMEOUT_MS, GO_POLL_MS } = await import("../src/tui/go.js");
const flightDeck = (await import("../src/tui/index.js")).default;

type Render = (input: { sessionID: string }) => unknown;

interface Claim {
  readonly path: string;
  readonly render: Render;
}

interface HarnessOptions {
  readonly omitStorage?: boolean;
  readonly omitClient?: boolean;
  readonly persist?: boolean;
  readonly status?: number;
  readonly payload?: unknown;
  readonly list?: () => Promise<unknown>;
  readonly shortenCredentialTimeout?: boolean;
  readonly ignoreWrites?: boolean;
  readonly switchable?: boolean;
  readonly payloads?: { readonly A?: unknown; readonly B?: unknown };
  readonly gateA?: boolean;
  readonly failB?: boolean;
  readonly provider?: unknown;
}

const KEYS = { A: "synthetic-key-a", B: "synthetic-key-b" } as const;
const OAUTH_TOKEN = "synthetic-oauth-token";

const B_PAYLOAD = {
  usage: {
    rolling: { status: "ok", percent: 31 },
    weekly: { status: "ok", percent: 42 },
    monthly: { status: "ok", percent: 55 },
  },
};

const LIVE_PAYLOAD = {
  usage: {
    rolling: { status: "ok", percent: 2, resetsAt: "2030-01-01T00:00:00.000Z" },
    weekly: { status: "ok", percent: 14, resetsAt: "2030-01-01T00:00:00.000Z" },
    monthly: { status: "ok", percent: 7, resetsAt: "2030-01-01T00:00:00.000Z" },
  },
};

const COUNT_PAYLOAD = {
  usage: { rolling: 1_000, weekly: 5_000, monthly: 2_000 },
};

const ZERO_ROW = "go        ○ 0 ○ 0 ○ 0";
const LIVE_ROW = "go        ○ 2 ◔ 14 ○ 7";
const B_ROW = "go        ◔ 31 ◑ 42 ◑ 55";

const created: string[] = [];
let savedXdg: string | undefined;

beforeEach(() => {
  savedXdg = process.env.XDG_CONFIG_HOME;
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-go-row-xdg-"));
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

async function waitFor<T>(read: () => T | undefined, label: string): Promise<T> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function activeKeyEntry(): unknown {
  return {
    id: "opencode-go-active",
    integrationID: "opencode-go",
    label: "Go",
    active: true,
    value: { type: "key", key: "fixture-key" },
  };
}

function harness(entries: readonly unknown[], options: HarnessOptions = {}) {
  const claims: Claim[] = [];
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-go-row-host-"));
  created.push(directory);
  const state: { value: unknown; reason: unknown } = { value: null, reason: null };
  const inertState = { value: null, reason: null };
  let fetches = 0;
  let intervals = 0;
  let unsubscribes = 0;
  let switchUnsubscribes = 0;
  let active: "A" | "B" | null = "A";
  let releaseFetchA: (() => void) | undefined;
  const fetchGateA = new Promise<void>((resolve) => {
    releaseFetchA = resolve;
  });
  const handlers = new Map<string, ((event: unknown) => void)[]>();
  const bearers: string[] = [];
  const urls: string[] = [];
  const entryFor = (which: "A" | "B" | null) =>
    which === null
      ? {}
      : {
          id: `opencode-go-${which}`,
          integrationID: "opencode-go",
          label: which,
          active: true,
          value: { type: "key", key: KEYS[which] },
        };
  const context = {
    options: {
      lifetimeTotalsPath: join(directory, "totals.json"),
      sidebar: { rows: ["go"], persist: options.persist ?? true, footer: { go: false } },
    },
    location: { directory },
    theme: { text: { default: "#ffffff", subdued: "#888888" } },
    data: {
      on: (type: string, handler: (event: unknown) => void) => {
        const list = handlers.get(type) ?? [];
        list.push(handler);
        handlers.set(type, list);
        return () => {
          unsubscribes += 1;
          if (type === "credential.switched") switchUnsubscribes += 1;
          handlers.set(type, list.filter((entry) => entry !== handler));
        };
      },
      location: {
        default: () => ({ directory }),
        vcs: { info: () => undefined },
        ...(options.provider === undefined ? {} : { provider: options.provider }),
      },
      model: { list: () => [] },
      session: {
        get: () => undefined,
        list: () => [],
        status: () => undefined,
        family: () => [],
        cost: () => 0,
        permission: { list: () => [] },
        message: { list: () => [] },
      },
      shell: { list: () => [] },
    },
    ...(options.omitClient === true
      ? {}
      : {
          client: {
            credential: {
              list:
                options.switchable === true
                  ? async () => [entryFor(active)]
                  : (options.list ?? (async () => entries)),
            },
          },
        }),
    ...(options.omitStorage === true
      ? {}
      : {
          storage: {
            memory: (_key: string, initial: { readonly initial: unknown }) => {
              const seed = initial.initial as { value: unknown; reason: unknown };
              state.value = seed.value;
              state.reason = seed.reason ?? null;
              return [
                options.ignoreWrites === true ? inertState : state,
                (mutation: (draft: typeof state) => void) => {
                  if (options.ignoreWrites !== true) mutation(state);
                },
              ];
            },
          },
        }),
    ui: {
      slot: (claim: { append?: string; prepend?: string; render: Render }) => {
        const entry: Claim = { path: claim.append ?? claim.prepend ?? "unknown", render: claim.render };
        claims.push(entry);
        return () => {
          const index = claims.indexOf(entry);
          if (index >= 0) claims.splice(index, 1);
        };
      },
      toast: { show: () => {} },
    },
  };

  const savedFetch = globalThis.fetch;
  const savedSetTimeout = globalThis.setTimeout;
  const savedSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    intervals += 1;
    return savedSetInterval(handler, delay, ...args);
  }) as unknown as typeof setInterval;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    fetches += 1;
    urls.push(String(input));
    const auth = (init?.headers as Record<string, string> | undefined)?.["Authorization"] ?? "";
    bearers.push(
      auth === `Bearer ${KEYS.A}`
        ? "A"
        : auth === `Bearer ${KEYS.B}`
          ? "B"
          : auth === `Bearer ${OAUTH_TOKEN}`
            ? "oauth"
            : "other",
    );
    const which = auth === `Bearer ${KEYS.A}` ? "A" : auth === `Bearer ${KEYS.B}` ? "B" : undefined;
    if (options.gateA === true && which === "A") await fetchGateA;
    const status = options.status ?? (which === "B" && options.failB === true ? 503 : 200);
    if (status >= 400) return { ok: false, status, json: async () => ({}) } as unknown as Response;
    const payload = (which !== undefined ? options.payloads?.[which] : undefined) ?? options.payload ?? LIVE_PAYLOAD;
    return {
      ok: true,
      status,
      json: async () => payload,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  if (options.shortenCredentialTimeout === true) {
    globalThis.setTimeout = ((handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
      savedSetTimeout(
        handler,
        delay === GO_CREDENTIAL_TIMEOUT_MS ? 10 : delay,
        ...args,
      )) as unknown as typeof setTimeout;
  }

  const dispose = flightDeck.setup(context as unknown as Parameters<typeof flightDeck.setup>[0]);
  return {
    claims,
    state,
    get fetches(): number {
      return fetches;
    },
    get bearers(): readonly string[] {
      return bearers;
    },
    get urls(): readonly string[] {
      return urls;
    },
    get intervals(): number {
      return intervals;
    },
    get unsubscribes(): number {
      return unsubscribes;
    },
    get switchUnsubscribes(): number {
      return switchUnsubscribes;
    },
    setActive(which: "A" | "B" | null): void {
      active = which;
    },
    emit(type: string, data: unknown): void {
      for (const handler of handlers.get(type) ?? []) {
        handler({ id: "evt", type, created: Date.now(), data });
      }
    },
    releaseA(): void {
      releaseFetchA?.();
    },
    cleanup(): void {
      if (typeof dispose === "function") dispose();
      globalThis.fetch = savedFetch;
      globalThis.setTimeout = savedSetTimeout;
      globalThis.setInterval = savedSetInterval;
    },
  };
}

function sidebarClaim(claims: readonly Claim[]): Render {
  const claim = claims.find((entry) => entry.path === "sidebar.content");
  if (claim === undefined) throw new Error("the plugin entry never claimed sidebar.content");
  return claim.render;
}

async function railFrame(render: Render, renders = 1): Promise<string> {
  const setup = await testRender(() => render({ sessionID: "ses_test" }) as never, {
    width: 70,
    height: 12,
  });
  try {
    for (let index = 0; index < renders; index += 1) await setup.renderOnce();
    return setup.captureCharFrame();
  } finally {
    setup.renderer.destroy();
  }
}

function goLine(frame: string): string | undefined {
  return frame.split("\n").find((line) => line.trimStart().startsWith("go "));
}

async function reasonCase(entries: readonly unknown[], reason: string, options: HarnessOptions = {}) {
  const bridge = harness(entries, options);
  try {
    await waitFor(() => (bridge.state.reason === reason ? reason : undefined), reason);
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).not.toContain(ZERO_ROW);
    expect(frame).toContain(`go        ${reason}`);
    return bridge.fetches;
  } finally {
    bridge.cleanup();
  }
}

test("a nonzero live quota propagates from the plugin entry to the go row", async () => {
  const bridge = harness([activeKeyEntry()]);
  try {
    await waitFor(() => {
      const value = bridge.state.value as { windows?: unknown[] } | null;
      return value !== null && Array.isArray(value.windows) && value.windows.length === 3 ? value : undefined;
    }, "live go usage");
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).toContain(LIVE_ROW);
    expect(frame).not.toContain(ZERO_ROW);
  } finally {
    bridge.cleanup();
  }
});

test("every unavailable quota reason reaches the go row instead of three zero dials", async () => {
  await reasonCase([], "no-key");
  await reasonCase([activeKeyEntry()], "http", { status: 503 });
  await reasonCase([], "no-client", {
    list: async () => {
      throw new Error("client unavailable");
    },
  });
  await reasonCase([activeKeyEntry()], "parse", { payload: {} });
  await reasonCase([], "timeout", {
    list: () => new Promise<unknown>(() => {}),
    shortenCredentialTimeout: true,
  });
});

test("a ratio-less stored value is not drawn as three confident zero dials", async () => {
  const bridge = harness([activeKeyEntry()], { payload: COUNT_PAYLOAD });
  try {
    await waitFor(() => {
      const value = bridge.state.value as { windows?: unknown[] } | null;
      return value !== null && Array.isArray(value.windows) && value.windows.length === 3 ? value : undefined;
    }, "count-only go usage");
    expect(bridge.state.reason).toBeNull();
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).not.toContain(ZERO_ROW);
    expect(frame).toContain("go        no-ratio");
  } finally {
    bridge.cleanup();
  }
});

test("pending, absent and reasonless bridges name their cause without fetching", async () => {
  const pendingList = () => new Promise<unknown>(() => {});
  const pending = harness([], { list: pendingList });
  try {
    const frame = await railFrame(sidebarClaim(pending.claims));
    expect(frame).toContain("go        pending");
    expect(frame).not.toContain(ZERO_ROW);
    expect(pending.fetches).toBe(0);
  } finally {
    pending.cleanup();
  }

  const noBridge = harness([], { omitStorage: true });
  try {
    const frame = await railFrame(sidebarClaim(noBridge.claims));
    expect(frame).toContain("go        no-bridge");
    expect(frame).not.toContain(ZERO_ROW);
    expect(noBridge.fetches).toBe(0);
  } finally {
    noBridge.cleanup();
  }

  const reasonless = harness([], { ignoreWrites: true });
  try {
    await waitFor(() => (reasonless.state.reason === null ? "settled" : undefined), "no reason written");
    const frame = await railFrame(sidebarClaim(reasonless.claims));
    expect(frame).toContain("go        pending");
    expect(frame).not.toContain(ZERO_ROW);
    expect(reasonless.fetches).toBe(0);
  } finally {
    reasonless.cleanup();
  }
});

test("persistence off still omits the go row until it can be drawn", async () => {
  const absent = harness([], { persist: false });
  try {
    await waitFor(() => (absent.state.reason === "no-key" ? "no-key" : undefined), "no-key");
    const frame = await railFrame(sidebarClaim(absent.claims));
    expect(goLine(frame)).toBeUndefined();
    expect(frame).not.toContain(ZERO_ROW);
    expect(frame).not.toContain("no-bridge");
  } finally {
    absent.cleanup();
  }

  const counts = harness([activeKeyEntry()], { persist: false, payload: COUNT_PAYLOAD });
  try {
    await waitFor(() => {
      const value = counts.state.value as { windows?: unknown[] } | null;
      return value !== null && Array.isArray(value.windows) && value.windows.length === 3 ? value : undefined;
    }, "count-only go usage");
    const frame = await railFrame(sidebarClaim(counts.claims));
    expect(goLine(frame)).toBeUndefined();
    expect(frame).not.toContain(ZERO_ROW);
  } finally {
    counts.cleanup();
  }

  const live = harness([activeKeyEntry()], { persist: false });
  try {
    await waitFor(() => {
      const value = live.state.value as { windows?: unknown[] } | null;
      return value !== null && Array.isArray(value.windows) && value.windows.length === 3 ? value : undefined;
    }, "live go usage");
    expect(await railFrame(sidebarClaim(live.claims))).toContain(LIVE_ROW);
  } finally {
    live.cleanup();
  }
});

test("repeated rail renders issue no additional usage requests", async () => {
  const bridge = harness([activeKeyEntry()]);
  try {
    await waitFor(() => {
      const value = bridge.state.value as { windows?: unknown[] } | null;
      return value !== null && Array.isArray(value.windows) && value.windows.length === 3 ? value : undefined;
    }, "live go usage");
    const before = bridge.fetches;
    expect(before).toBe(1);
    const frame = await railFrame(sidebarClaim(bridge.claims), 20);
    expect(frame).toContain(LIVE_ROW);
    expect(bridge.fetches).toBe(before);
  } finally {
    bridge.cleanup();
  }
});

async function waitForFirstPercent(bridge: ReturnType<typeof harness>, percent: number, label: string) {
  return await waitFor(() => {
    const value = bridge.state.value as { windows?: readonly { id?: unknown; ratio?: unknown }[] } | null;
    const window = value?.windows?.find((entry) => entry.id === "5h");
    return typeof window?.ratio === "number" && Math.round(window.ratio * 100) === percent ? value : undefined;
  }, label);
}

function switchEvent(credentialID: string) {
  return { integrationID: "opencode-go", credentialID };
}

test("an open rail reattaches to a newly active credential without setup or restart", async () => {
  const bridge = harness([], { switchable: true, payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD } });
  try {
    await waitForFirstPercent(bridge, 2, "A usage");
    expect(await railFrame(sidebarClaim(bridge.claims))).toContain(LIVE_ROW);
    const before = bridge.fetches;
    bridge.setActive("B");
    bridge.emit("credential.switched", switchEvent("cred_b"));
    await Bun.sleep(40);
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).toContain(B_ROW);
    expect(frame).not.toContain(LIVE_ROW);
    expect(bridge.fetches).toBe(before + 1);
  } finally {
    bridge.cleanup();
  }
});

test("a response from the old key cannot overwrite the newly switched quota", async () => {
  const bridge = harness([], {
    switchable: true,
    payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD },
    gateA: true,
  });
  try {
    await waitFor(() => (bridge.fetches === 1 ? "A request" : undefined), "A request");
    bridge.setActive("B");
    bridge.emit("credential.switched", switchEvent("cred_b"));
    await waitForFirstPercent(bridge, 31, "B usage");
    bridge.releaseA();
    await Promise.resolve();
    await Bun.sleep(10);
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).toContain(B_ROW);
    expect(frame).not.toContain(LIVE_ROW);
    expect(bridge.fetches).toBe(2);
  } finally {
    bridge.cleanup();
  }
});

test("a switched-to credential that cannot supply quota names the reason, never A's values", async () => {
  for (const scenario of [
    { options: { failB: true }, active: "B" as const, reason: "http" },
    { options: { payloads: { A: LIVE_PAYLOAD, B: {} } }, active: "B" as const, reason: "parse" },
    { options: {}, active: null, reason: "no-key" },
  ]) {
    const bridge = harness([], {
      switchable: true,
      payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD },
      ...scenario.options,
    });
    try {
      await waitForFirstPercent(bridge, 2, "A usage");
      bridge.setActive(scenario.active);
      bridge.emit("credential.switched", switchEvent("cred_b"));
      await Bun.sleep(40);
      const frame = await railFrame(sidebarClaim(bridge.claims));
      expect(frame).toContain(`go        ${scenario.reason}`);
      expect(frame).not.toContain(LIVE_ROW);
      expect(frame).not.toContain(B_ROW);
    } finally {
      bridge.cleanup();
    }
  }
});

test("duplicate switch events coalesce to one repoll, add no timer, and unsubscribe on dispose", async () => {
  const bridge = harness([], { switchable: true, payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD } });
  try {
    expect(GO_POLL_MS).toBe(60_000);
    expect(bridge.intervals).toBe(1);
    await waitForFirstPercent(bridge, 2, "A usage");
    const before = bridge.fetches;
    bridge.setActive("B");
    for (let index = 0; index < 5; index += 1) bridge.emit("credential.switched", switchEvent("cred_b"));
    bridge.emit("credential.switched", { integrationID: "other", credentialID: "cred_x" });
    await Bun.sleep(40);
    expect(bridge.fetches - before).toBe(1);
    expect(bridge.intervals).toBe(1);
    const frame = await railFrame(sidebarClaim(bridge.claims), 20);
    expect(frame).toContain(B_ROW);
    expect(bridge.fetches).toBe(before + 1);
  } finally {
    bridge.cleanup();
  }
  expect(bridge.switchUnsubscribes).toBe(1);
  const afterDispose = bridge.fetches;
  bridge.emit("credential.switched", switchEvent("cred_b"));
  await Bun.sleep(20);
  expect(bridge.fetches).toBe(afterDispose);
});

function credentialEntry(integrationID: string, active: boolean, value: unknown, id?: string) {
  return {
    id: id ?? `${integrationID}:${active}`,
    integrationID,
    label: "synthetic",
    active,
    value,
  };
}

test("a service-account key under either proved integration id yields the live quota", async () => {
  for (const integrationID of ["opencode", "opencode-go"]) {
    const bridge = harness([], {
      list: async () => [credentialEntry(integrationID, true, { type: "key", key: KEYS.A })],
    });
    try {
      await Bun.sleep(40);
      const frame = await railFrame(sidebarClaim(bridge.claims));
      expect(frame).toContain(LIVE_ROW);
      expect(bridge.bearers).toEqual(["A"]);
      expect(bridge.urls).toEqual(["https://opencode.ai/zen/go/v1/usage"]);
    } finally {
      bridge.cleanup();
    }
  }
});

test("when both integration ids exist the active key wins", async () => {
  for (const scenario of [
    {
      activeId: "opencode-go",
      activeKey: "A" as const,
      otherId: "opencode",
      otherKey: "B" as const,
      percent: 2,
      row: LIVE_ROW,
      bearer: "A",
    },
    {
      activeId: "opencode",
      activeKey: "B" as const,
      otherId: "opencode-go",
      otherKey: "A" as const,
      percent: 31,
      row: B_ROW,
      bearer: "B",
    },
  ]) {
    const bridge = harness([], {
      list: async () => [
        credentialEntry(scenario.activeId, true, { type: "key", key: KEYS[scenario.activeKey] }),
        credentialEntry(scenario.otherId, false, { type: "key", key: KEYS[scenario.otherKey] }),
      ],
      payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD },
    });
    try {
      await Bun.sleep(40);
      const frame = await railFrame(sidebarClaim(bridge.claims));
      expect(frame).toContain(scenario.row);
      expect(bridge.bearers).toEqual([scenario.bearer]);
    } finally {
      bridge.cleanup();
    }
  }
});

test("absent, unrelated and connected-but-keyless credentials keep distinct reasons", async () => {
  for (const scenario of [
    { name: "absent", entries: [] as readonly unknown[], reason: "no-key" },
    {
      name: "unrelated",
      entries: [credentialEntry("other", true, { type: "key", key: KEYS.A })],
      reason: "no-key",
    },
    {
      name: "oauth under opencode",
      entries: [credentialEntry("opencode", true, { type: "oauth", access: OAUTH_TOKEN })],
      reason: "no-go-key",
    },
    {
      name: "empty key under opencode",
      entries: [credentialEntry("opencode", true, { type: "key", key: "" })],
      reason: "no-go-key",
    },
    {
      name: "external under opencode-go",
      entries: [credentialEntry("opencode-go", true, { type: "external" })],
      reason: "no-go-key",
    },
  ]) {
    const bridge = harness([], { list: async () => scenario.entries });
    try {
      await waitFor(
        () => (typeof bridge.state.reason === "string" ? bridge.state.reason : undefined),
        scenario.name,
      );
      expect(bridge.state.reason).toBe(scenario.reason);
      const frame = await railFrame(sidebarClaim(bridge.claims));
      expect(frame).toContain(`go        ${scenario.reason}`);
      expect(frame).not.toContain(ZERO_ROW);
      expect(bridge.fetches).toBe(0);
      expect(bridge.bearers).not.toContain("oauth");
    } finally {
      bridge.cleanup();
    }
  }
});

test("a switch reported under opencode triggers the same identity-safe repoll", async () => {
  let integrationID = "opencode";
  const bridge = harness([], {
    list: async () => [
      credentialEntry(integrationID, true, {
        type: "key",
        key: integrationID === "opencode" ? KEYS.A : KEYS.B,
      }),
    ],
    payloads: { A: LIVE_PAYLOAD, B: B_PAYLOAD },
  });
  try {
    await Bun.sleep(40);
    expect(await railFrame(sidebarClaim(bridge.claims))).toContain(LIVE_ROW);
    const before = bridge.fetches;
    integrationID = "opencode-go";
    bridge.emit("credential.switched", { integrationID: "opencode", credentialID: "cred_b" });
    await Bun.sleep(40);
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).toContain(B_ROW);
    expect(frame).not.toContain(LIVE_ROW);
    expect(bridge.bearers).toEqual(["A", "B"]);
    expect(bridge.fetches).toBe(before + 1);
  } finally {
    bridge.cleanup();
  }
});

test("the upstream public provider sentinel is never used as a Bearer key", async () => {
  const bridge = harness([], {
    provider: {
      get: (id: string) =>
        id === "opencode" ? { id: "opencode", settings: { apiKey: "public" } } : undefined,
    },
  });
  try {
    await Bun.sleep(40);
    const frame = await railFrame(sidebarClaim(bridge.claims));
    expect(frame).toContain("go        no-key");
    expect(frame).not.toContain(ZERO_ROW);
    expect(bridge.fetches).toBe(0);
    expect(bridge.urls).toEqual([]);
    expect(bridge.bearers).toEqual([]);
  } finally {
    bridge.cleanup();
  }
});
