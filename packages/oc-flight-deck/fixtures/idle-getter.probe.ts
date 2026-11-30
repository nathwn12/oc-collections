// Idle-cost + liveness regression. The host's slot getter emitted by the
// production JSX transform is captured through a narrow @opentui/solid mock and
// invoked on each simulated tick; the headless renderer itself does not wake it.
// Native scheduled repaint is covered separately by the isolated standalone
// probe, not claimed from these manual invocations.

import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
mock.module("solid-js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/dist/server.js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/store", () => require("solid-js/store/dist/store.js"));
mock.module("solid-js/store/dist/server.js", () => require("solid-js/store/dist/store.js"));
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const solid = await import("solid-js");
const { createStore, produce, reconcile } = await import("solid-js/store");
const captured: Array<() => unknown> = [];
let spreadCalls = 0;
const realSolid = await import("@opentui/solid");
mock.module("@opentui/solid", () => ({
  ...realSolid,
  createComponent: (fn: (p: unknown) => unknown, props: unknown) => fn(props),
  createMemo: (fn: () => unknown) => solid.createMemo(fn),
  untrack: (fn: () => unknown) => solid.untrack(fn),
  createElement: (type: string) => ({ type, props: {} as Record<string, unknown> }),
  setProp: (node: { props: Record<string, unknown> }, key: string, value: unknown) => { if (typeof value === "function") captured.push(value as () => unknown); node.props[key] = value; return node; },
  insert: (node: { props: Record<string, unknown> }, accessor: unknown) => {
    if (typeof accessor === "function") captured.push(accessor as () => unknown);
    else node.props.children = accessor;
    return node;
  },
  spread: (node: { props: Record<string, unknown> }, props: Record<string, unknown>) => {
    spreadCalls += 1;
    const descriptor = Object.getOwnPropertyDescriptor(props ?? {}, "children");
    if (typeof descriptor?.get === "function") captured.push(descriptor.get as () => unknown);
    else if (typeof props?.children === "function") captured.push(props.children as () => unknown);
    else node.props.children = props?.children;
    return node;
  },
  effect: (fn: () => unknown) => fn(),
}));
const flightDeck = (await import("../src/tui/index.js")).default;

type Render = (input: { sessionID: string }) => unknown;
interface Ledger { calls: number; elements: number }
const MODEL = { id: "deepseek-v4.1-flash", providerID: "opencode-go" };
const BASE = 1_800_000_000_000;
const SESSION = { id: "ses_test", agent: "orchestrator", model: MODEL, cost: 1.91, tokens: { input: 500, output: 50, cache: { read: 4000, write: 0 } }, time: { created: 1 } };
afterAll(() => { mock.module("@opentui/solid", () => realSolid); });
const createdDirs: string[] = [];
let savedXdg: string | undefined;
beforeEach(() => { savedXdg = process.env.XDG_CONFIG_HOME; const dir = mkdtempSync(join(tmpdir(), "fd-idle-")); createdDirs.push(dir); process.env.XDG_CONFIG_HOME = dir; });
afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg;
  setSystemTime();
  while (createdDirs.length) { const dir = createdDirs.pop(); if (dir) rmSync(dir, { recursive: true, force: true }); }
});

function counted(list: readonly unknown[], ledger: Ledger): readonly unknown[] {
  return new Proxy(list, {
    get(target, property, receiver) {
      if (property === Symbol.iterator) return function* () {
        for (let index = 0; index < target.length; index += 1) { ledger.elements += 1; yield target[index]; }
      };
      return Reflect.get(target, property, receiver);
    },
  });
}
function messagesOfSize(size: number): unknown[] {
  return Array.from({ length: size }, (_, i) => ({
    id: "msg_" + i, type: "assistant", model: MODEL,
    time: { created: 2 + i * 1000, streamed: 3 + i * 1000, completed: 4 + i * 1000 },
    cost: 0.01, tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 1000, write: 0 } },
  }));
}

interface Harness {
  readonly ledger: Ledger;
  readonly getters: number;
  readonly render: Render;
  readonly paint: () => { calls: number; elements: number; text: string };
  readonly emit: (type: string, event: unknown) => void;
  readonly bumpFrame: () => void;
  readonly setMessageCost: (index: number, cost: number) => void;
  readonly reconcileMessages: (messages: readonly unknown[]) => void;
  readonly addChild: (messages: readonly unknown[]) => void;
  readonly dispose: () => void;
}
function textOf(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  const record = node as { props?: Record<string, unknown> } | undefined;
  const child = record?.props?.children;
  if (typeof child === "function") return textOf((child as () => unknown)());
  return textOf(child);
}
function harness(options: unknown, messages: readonly unknown[]): Harness {
  const ledger: Ledger = { calls: 0, elements: 0 };
  const [state, setState] = createStore({
    info: { ses_test: { ...SESSION } } as Record<string, unknown>,
    message: { ses_test: [...messages] } as Record<string, unknown[]>,
    family: { ses_test: [] as string[] } as Record<string, string[]>,
    cost: { ses_test: SESSION.cost } as Record<string, number>,
  });
  const [frameSignal, setFrameSignal] = solid.createSignal({ frame: 0 });
  const handlers = new Map<string, Array<(event: unknown) => void>>();
  const totalsDir = mkdtempSync(join(tmpdir(), "fd-totals-")); createdDirs.push(totalsDir);
  const claims: Array<{ path: string; render: Render }> = [];
  const context = {
    options: { lifetimeTotalsPath: join(totalsDir, "totals.json"), refresh: 60_000, ...((options ?? {}) as object) },
    theme: { text: { default: "#fff" } },
    storage: { memory: () => [{ get frame() { return frameSignal().frame; } }, (m: (d: { frame: number }) => void) => setFrameSignal((p) => { const n = { ...p }; m(n); return n; })] },
    data: {
      on: (type: string, handler: (event: unknown) => void) => {
        const list = handlers.get(type) ?? []; list.push(handler); handlers.set(type, list);
        return () => handlers.set(type, (handlers.get(type) ?? []).filter((entry) => entry !== handler));
      },
      location: { default: () => ({ directory: process.env.XDG_CONFIG_HOME }), vcs: { info: () => undefined }, model: { list: () => [] } },
      session: {
        get: (id: string) => state.info[id], cost: (id: string) => state.cost[id] ?? 0,
        list: () => [], status: () => "idle", family: (id: string) => state.family[id] ?? [], root: (id: string) => id,
        message: { list: (id: string) => { ledger.calls += 1; const list = state.message[id]; return list === undefined ? [] : counted(list, ledger); } },
        permission: { list: () => [] },
      },
      shell: { list: () => [] },
    },
    ui: { slot: (claim: { append?: string; prepend?: string; render: Render }) => { claims.push({ path: claim.append ?? claim.prepend ?? "?", render: claim.render }); return () => {}; }, toast: { show: () => {} } },
  } as unknown as Parameters<typeof flightDeck.setup>[0];
  let dispose: (() => void) | undefined;
  solid.createRoot(() => {
    dispose = flightDeck.setup(context) as (() => void) | undefined;
    captured.length = 0;
    const claim = claims.find((entry) => entry.path === "sidebar.content");
    if (claim === undefined) throw new Error("no sidebar slot");
    const rendered = claim.render({ sessionID: "ses_test" });
  });
  const getter = captured[captured.length - 1];
  if (typeof getter !== "function") throw new Error("no getter captured");
  return {
    ledger, getters: captured.length, render: claims.find((e) => e.path === "sidebar.content")!.render,
    paint: () => {
      const before = { calls: ledger.calls, elements: ledger.elements };
      const node = getter();
      return { calls: ledger.calls - before.calls, elements: ledger.elements - before.elements, text: textOf(node) };
    },
    emit: (type, event) => { for (const handler of handlers.get(type) ?? []) handler(event); },
    bumpFrame: () => setFrameSignal((p) => ({ ...p, frame: p.frame + 1 })),
    setMessageCost: (index, cost) => setState("message", "ses_test", produce((list) => { (list[index] as { cost: number }).cost = cost; })),
    reconcileMessages: (next) => setState("message", "ses_test", reconcile([...next])),
    addChild: (next) => { setState("info", "ses_child", { ...SESSION, cost: 0.02 }); setState("message", "ses_child", [...next]); setState("family", "ses_test", ["ses_child"]); setState("cost", "ses_child", 0.02); },
    dispose: dispose ?? (() => {}),
  };
}
function row(text: string, name: string): string {
  return text.split(String.fromCharCode(10)).find((line) => line.trim().startsWith(name + " "))?.trim() ?? "";
}

test("idle ticks invoke the mounted getter and never visit unchanged history", async () => {
  for (const size of [20, 2000]) {
    const h = harness(undefined, messagesOfSize(size));
    try {
      setSystemTime(new Date(BASE));
      h.paint(); // warm the one-second caches before sampling
      const samples: string[] = [];
      for (let tick = 1; tick <= 3; tick += 1) {
        setSystemTime(new Date(BASE + tick * 100)); // clock-only, under 1s TTL
        h.bumpFrame();
        const painted = h.paint();
        samples.push(painted.calls + "/" + painted.elements);
        expect(painted.text).toContain("elapsed");
      }
      console.log("idle N=" + size + " getterCalls=" + h.getters + " ticks=" + samples.join(" "));
      expect(samples).toEqual(["0/0", "0/0", "0/0"]);
    } finally { h.dispose(); }
  }
});

test("GREEN: elapsed advances on clock-only ticks with no data change", async () => {
  const h = harness({ sidebar: { rows: ["elapsed"] } }, [{ id: "m1", type: "assistant", model: MODEL, time: { created: BASE - 60_000 }, tokens: { output: 100 } }]);
  try {
    setSystemTime(new Date(BASE));
    const before = row(h.paint().text, "elapsed");
    setSystemTime(new Date(BASE + 5_000)); h.bumpFrame();
    const after = row(h.paint().text, "elapsed");
    console.log("elapsed before=" + before + " after=" + after);
    expect(after).not.toBe(before);
  } finally { h.dispose(); }
});

test("GREEN: realtime delta arrives then decays on a clock-only tick", async () => {
  const h = harness({ sidebar: { rows: ["tps"], tps: { display: "rt" } } }, []);
  try {
    h.emit("session.text.delta", { created: BASE - 1_000, data: { sessionID: "ses_test", assistantMessageID: "m1", delta: "x".repeat(500) } });
    setSystemTime(new Date(BASE));
    expect(row(h.paint().text, "tps")).toContain("100 tok/s");
    setSystemTime(new Date(BASE + 3_000)); h.bumpFrame();
    const after = row(h.paint().text, "tps");
    console.log("tps after=" + after);
    expect(after.replace(/\s+/g, " ")).toBe("tps 0 tok/s");
  } finally { h.dispose(); }
});

test("GREEN: cost correctness on same-length in-place correction and reconcile", async () => {
  const h = harness({ sidebar: { rows: ["spend"] } }, messagesOfSize(40));
  try {
    setSystemTime(new Date(BASE));
    expect(row(h.paint().text, "spend")).toContain("$0.400");
    h.setMessageCost(5, 9);
    expect(row(h.paint().text, "spend")).toContain("$9.39");
    h.reconcileMessages(messagesOfSize(40));
    expect(row(h.paint().text, "spend")).toContain("$0.400");
  } finally { h.dispose(); }
});

for (const display of ["avg", "both"] as const) {
  test("GREEN: " + display + " derives settled average from history", async () => {
    const h = harness(
      { sidebar: { rows: ["tps"], tps: { display } } },
      [{ id: "a", type: "assistant", time: { created: BASE - 60_000, streamed: BASE - 58_000 }, tokens: { output: 200, reasoning: 900 } }],
    );
    try {
      setSystemTime(new Date(BASE));
      const text = h.paint().text;
      expect(text).toContain("550");
      expect(h.ledger.elements).toBeGreaterThan(0);
    } finally { h.dispose(); }
  });
}
for (const [label, options] of [
  ["default", undefined],
  ["avg", { sidebar: { rows: ["tps"], tps: { display: "avg" as const } } }],
  ["both", { sidebar: { rows: ["tps"], tps: { display: "both" as const } } }],
] as const) {
  test("TTL RED/GREEN: " + label + " identical-data ticks at +1.2s and +2.4s", async () => {
    const h = harness(options, messagesOfSize(2000));
    setSystemTime(new Date(BASE));
    h.paint();
    const samples: string[] = [];
    for (const offset of [1_200, 2_400]) {
      setSystemTime(new Date(BASE + offset));
      h.bumpFrame();
      const painted = h.paint();
      samples.push(painted.calls + "/" + painted.elements);
    }
    console.log("TTL " + label + " ticks=" + samples.join(" "));
    expect(samples).toEqual(["0/0", "0/0"]);
    h.dispose();
  });
}
