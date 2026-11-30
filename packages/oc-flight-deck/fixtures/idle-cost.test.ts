// Idle-cost regression through the real setup + mounted sidebar slot.
// The host's data API is a Solid store; this fixture mirrors it and drives the
// ticker's host-memory frame explicitly. Clock liveness is additionally
// exercised by fixtures/idle-getter.probe.ts (run separately: it mocks the JSX
// boundary to invoke the emitted getter directly).

import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
mock.module("solid-js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/dist/server.js", () => require("solid-js/dist/solid.js"));
mock.module("solid-js/store", () => require("solid-js/store/dist/store.js"));
mock.module("solid-js/store/dist/server.js", () => require("solid-js/store/dist/store.js"));
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { createSignal } = await import("solid-js");
const { createStore, produce, reconcile } = await import("solid-js/store");
const { testRender } = await import("@opentui/solid");
const flightDeck = (await import("../src/tui/index.js")).default;
const MODEL = { id: "deepseek-v4.1-flash", providerID: "opencode-go", variant: "high" };
const SESSION = { id: "ses_test", projectID: "proj_a", agent: "orchestrator", model: MODEL, cost: 1.91, tokens: { input: 500, output: 50, cache: { read: 4000, write: 0 } }, time: { created: 1 } };
interface Ledger { calls: number; elements: number }
type Render = (input: { sessionID: string }) => unknown;
type EventHandler = (event: unknown) => void;
interface Claim { readonly path: string; readonly render: Render }
interface SlotClaim { readonly append?: string; readonly prepend?: string; readonly render: Render }
const created: string[] = [];
let savedXdg: string | undefined;
beforeEach(() => { savedXdg = process.env.XDG_CONFIG_HOME; const dir = mkdtempSync(join(tmpdir(), "fd-idle-")); created.push(dir); process.env.XDG_CONFIG_HOME = dir; });
afterEach(() => { if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg; setSystemTime(); while (created.length) { const d = created.pop(); if (d) rmSync(d, { recursive: true, force: true }); } });
function counted(list: readonly unknown[], ledger: Ledger): readonly unknown[] {
  return new Proxy(list, { get(target, property, receiver) {
    if (property === Symbol.iterator) return function* () { for (let i = 0; i < target.length; i += 1) { ledger.elements += 1; yield target[i]; } };
    return Reflect.get(target, property, receiver);
  }});
}
function messagesOfSize(size: number): unknown[] {
  return Array.from({ length: size }, (_, i) => ({ id: "msg_" + i, type: "assistant", model: MODEL,
    time: { created: 2 + i * 1000, streamed: 3 + i * 1000, completed: 4 + i * 1000 }, cost: 0.01,
    tokens: { input: 100, output: 10, reasoning: 5, cache: { read: 1000, write: 0 } } }));
}
interface Setup { sidebar: Render; ledger: Ledger; emit: (t: string, e: unknown) => void; bumpFrame: () => void; setMessageCost: (i: number, c: number) => void; reconcileMessages: (m: readonly unknown[]) => void; addChild: (m: readonly unknown[]) => void; dispose: () => void }
function setup(options: unknown, messages: readonly unknown[]): Setup {
  const ledger: Ledger = { calls: 0, elements: 0 };
  const [state, setState] = createStore({ info: { ses_test: { ...SESSION } } as Record<string, unknown>, message: { ses_test: [...messages] } as Record<string, unknown[]>, family: { ses_test: [] as string[] } as Record<string, string[]>, cost: { ses_test: SESSION.cost } as Record<string, number> });
  const [frameSignal, setFrameSignal] = createSignal({ frame: 0 });
  const handlers = new Map<string, Array<(event: unknown) => void>>();
  const totals = mkdtempSync(join(tmpdir(), "fd-totals-")); created.push(totals);
  const claims: Claim[] = [];
  const context = {
    options: { lifetimeTotalsPath: join(totals, "totals.json"), refresh: 60_000, ...((options ?? {}) as object) },
    theme: { text: { default: "#fff" } },
    storage: { memory: () => [{ get frame() { return frameSignal().frame; } }, (m: (d: { frame: number }) => void) => setFrameSignal((p) => { const n = { ...p }; m(n); return n; })] },
    data: { on: (type: string, handler: EventHandler) => { const k = handlers.get(type) ?? []; k.push(handler); handlers.set(type, k); return () => handlers.set(type, (handlers.get(type) ?? []).filter((e) => e !== handler)); },
      location: { default: () => ({ directory: process.env.XDG_CONFIG_HOME }), vcs: { info: () => undefined }, model: { list: () => [] } },
      session: { get: (id: string) => state.info[id], cost: (id: string) => state.cost[id] ?? 0, list: () => [], status: () => "idle", family: (id: string) => state.family[id] ?? [], root: (id: string) => id,
        message: { list: (id: string) => { ledger.calls += 1; const list = state.message[id]; return list === undefined ? [] : counted(list, ledger); } }, permission: { list: () => [] } }, shell: { list: () => [] } },
    ui: { slot: (claim: SlotClaim) => { const entry: Claim = { path: claim.append ?? claim.prepend ?? "?", render: claim.render }; claims.push(entry); return () => { const i = claims.indexOf(entry); if (i >= 0) claims.splice(i, 1); }; }, toast: { show: () => {} } },
  } as unknown as Parameters<typeof flightDeck.setup>[0];
  const dispose = flightDeck.setup(context);
  const sidebar = claims.find((c) => c.path === "sidebar.content")?.render;
  if (sidebar === undefined) throw new Error("no sidebar slot");
  return { sidebar, ledger,
    emit: (type, event) => { for (const h of handlers.get(type) ?? []) h(event); },
    bumpFrame: () => setFrameSignal((p) => ({ ...p, frame: p.frame + 1 })),
    setMessageCost: (i, c) => setState("message", "ses_test", produce((list) => { (list[i] as { cost: number }).cost = c; })),
    reconcileMessages: (m) => setState("message", "ses_test", reconcile([...m])),
    addChild: (m) => { setState("info", "ses_child", { ...SESSION, cost: 0.02 }); setState("message", "ses_child", [...m]); setState("family", "ses_test", ["ses_child"]); setState("cost", "ses_child", 0.02); },
    dispose: typeof dispose === "function" ? dispose : () => {} };
}
async function mount(sidebar: Render, at: number) { setSystemTime(new Date(at)); const m = await testRender(() => sidebar({ sessionID: "ses_test" }) as never, { width: 60, height: 24 }); await m.renderOnce(); return m; }
function mark(l: Ledger) { return { calls: l.calls, elements: l.elements }; }
function delta(l: Ledger, b: { calls: number; elements: number }) { return { calls: l.calls - b.calls, elements: l.elements - b.elements }; }
const BASE = 1_800_000_000_000;
const spendLine = (frame: string) => frame.split("\n").find((line) => line.startsWith("spend"))?.trim() ?? "";
test("one mounted slot: idle ticks leave history unvisited, store writes invalidate", async () => {
  const h = setup(undefined, messagesOfSize(2000));
  const mounted = await mount(h.sidebar, BASE);
  try {
    const idle = [];
    for (let i = 0; i < 3; i += 1) { const before = mark(h.ledger); h.bumpFrame(); await mounted.flush(); idle.push(delta(h.ledger, before)); }
    expect(idle).toEqual([{ calls: 0, elements: 0 }, { calls: 0, elements: 0 }, { calls: 0, elements: 0 }]);
    let before = mark(h.ledger); h.setMessageCost(5, 9); await mounted.flush();
    expect(delta(h.ledger, before).elements).toBeGreaterThan(0);
    const fresh = await mount(h.sidebar, BASE); try { expect(spendLine(fresh.captureCharFrame())).toContain("$28.99"); } finally { fresh.renderer.destroy(); }
    before = mark(h.ledger); h.reconcileMessages(messagesOfSize(2000)); await mounted.flush();
    expect(delta(h.ledger, before).elements).toBeGreaterThan(0);
    before = mark(h.ledger); h.addChild(messagesOfSize(20)); await mounted.flush();
    expect(delta(h.ledger, before).elements).toBeGreaterThan(0);
    console.log("idle calls/elements=0/0; invalidation visits=" + delta(h.ledger, before).elements);
  } finally { mounted.renderer.destroy(); h.dispose(); }
});
test("rt-only tps does no settled-history scan", async () => {
  const h = setup({ sidebar: { rows: ["tps"], tps: { display: "rt" } } }, messagesOfSize(2000));
  const mounted = await mount(h.sidebar, BASE);
  try { const before = mark(h.ledger); h.bumpFrame(); await mounted.flush(); expect(delta(h.ledger, before).elements).toBe(0); }
  finally { mounted.renderer.destroy(); h.dispose(); }
});
test("avg display still derives the settled figure", async () => {
  const h = setup({ sidebar: { rows: ["tps"], tps: { display: "avg" } } }, [{ id: "a", type: "assistant", time: { created: BASE - 60_000, streamed: BASE - 58_000 }, tokens: { output: 200, reasoning: 900 } }]);
  const mounted = await mount(h.sidebar, BASE);
  try { expect(h.ledger.elements).toBeGreaterThan(0); expect(mounted.captureCharFrame()).toContain("550 tok/s"); }
  finally { mounted.renderer.destroy(); h.dispose(); }
});
function emitStep(emit: (t: string, e: unknown) => void, base: number) { const d = { sessionID: "ses_test", assistantMessageID: "msg_step" }; emit("session.step.started", { created: base - 2_200, data: { ...d, started: base - 2_200 } }); emit("session.text.delta", { created: base - 1_000, data: { ...d, delta: "x".repeat(500) } }); emit("session.step.ended", { created: base, data: d }); }
test("rt display keeps rate and TTFT with no history scan", async () => {
  const h = setup({ sidebar: { rows: ["tps"], tps: { display: "rt" } } }, messagesOfSize(2000)); emitStep(h.emit, BASE);
  const mounted = await mount(h.sidebar, BASE);
  try { expect(h.ledger.elements).toBe(0); const f = mounted.captureCharFrame(); expect(f).toContain("100 tok/s"); expect(f).toContain("1.2s ttft"); }
  finally { mounted.renderer.destroy(); h.dispose(); }
});
test("both display draws rt, avg and TTFT", async () => {
  const h = setup({ sidebar: { rows: ["tps"], tps: { display: "both" } } }, [{ id: "a", type: "assistant", time: { created: BASE - 60_000, streamed: BASE - 58_000 }, tokens: { output: 200, reasoning: 900 } }]); emitStep(h.emit, BASE);
  const mounted = await mount(h.sidebar, BASE);
  try { expect(h.ledger.elements).toBeGreaterThan(0); const f = mounted.captureCharFrame(); expect(f).toContain("100 rt"); expect(f).toContain("550 avg"); expect(f).toContain("1.2s ttft"); }
  finally { mounted.renderer.destroy(); h.dispose(); }
});
test("same-length older correction is observed", async () => {
  const h = setup({ sidebar: { rows: ["spend"] } }, messagesOfSize(40));
  const mounted = await mount(h.sidebar, BASE);
  try { expect(spendLine(mounted.captureCharFrame())).toContain("$0.400"); h.setMessageCost(5, 9); const fresh = await mount(h.sidebar, BASE + 1000); try { expect(spendLine(fresh.captureCharFrame())).toContain("$9.39"); } finally { fresh.renderer.destroy(); } }
  finally { mounted.renderer.destroy(); h.dispose(); }
});
