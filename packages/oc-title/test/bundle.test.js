import { expect, test } from "bun:test";
import plugin, { sleep as indexSleep } from "../index.js";
import { createWriter, sleep as writeSleep } from "../write.js";
import { bodyOf, cleanBody, normalizeTitle, stampPrefix, hasCaps } from "../title.js";
import { deriveState, BUSY_STALE_MS } from "../state.js";
import { LifecycleRpc, LIFECYCLE_METHOD } from "../rpc.js";
import { makeLifecycleHandler } from "../lifecycle.js";
import { createFakeCtx, event } from "./fake-ctx.js";
const stamped = (title, state, extra = {}) => ({ title, metadata: { "oc-title": { state, at: 1000, ...(extra.meta || {}) }, ...(extra.top || {}) }, ...(extra.rec || {}) });
const updatesFor = (ctx, id) => ctx.updates.filter((u) => u.sessionID === id);
function mount(ctx) {
  ctx.attachCleanup(plugin.setup(ctx));
  return ctx;
}
test("parent-only: writer apply refuses a parentID session with no write", async () => {
  const ctx = createFakeCtx();
  ctx.seed("child", { title: "Fix The Thing", parentID: "p1" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("child", "active", 1, "session.created")).toBe("child has no lifecycle prefix");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("child").title).toBe("Fix The Thing");
});
test("parent-only: writer apply refuses a parent_id session", async () => {
  const ctx = createFakeCtx();
  ctx.seed("child2", { title: "Fix The Thing", parent_id: "p1" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("child2", "parked", 1)).toBe("child has no lifecycle prefix");
  expect(ctx.updates.length).toBe(0);
});
test("parent-only: sweep skips a parentID session at setup", async () => {
  const ctx = createFakeCtx();
  ctx.seed("kid", { title: "Sweep Me Not", parentID: "p1" });
  mount(ctx);
  await ctx.flush();
  expect(updatesFor(ctx, "kid").length).toBe(0);
  expect(ctx.record("kid").title).toBe("Sweep Me Not");
  await ctx.cleanup();
});
test("parent-only: tool refuses a child target with no write", async () => {
  const ctx = createFakeCtx();
  ctx.seed("kid", { ...stamped("old scope", "active"), parentID: "p1" });
  mount(ctx);
  const tool = ctx.tools.find((t) => t.name === "oc_title_refresh");
  const out = JSON.parse((await tool.execute({ scope: "New Scope" }, { sessionID: "kid" })).content);
  expect(out.ok).toBe(false);
  expect(out.outcome).toBe("child has no lifecycle prefix");
  expect(updatesFor(ctx, "kid").length).toBe(0);
  await ctx.cleanup();
});
test("O1: bodyOf trims leading whitespace before stripping stacked prefixes", () => {
  expect(bodyOf("  active: x")).toBe("x");
  expect(bodyOf("  active:   parked: x")).toBe("x");
  expect(bodyOf("\tclosed:  y")).toBe("y");
});
test("O1: lowercase happens before the cap so dotted I cannot overflow it", () => {
  const out = normalizeTitle("İİİİ", "active", { maxLength: 3 });
  const body = out.slice("active: ".length);
  expect(Array.from(body).length).toBeLessThanOrEqual(3);
  expect(/^\p{M}$/u.test(Array.from(body).at(-1))).toBe(false);
  expect(out).toBe("active: i̇i");
});
test("O1: cap never ends on a combining mark or ZWJ", () => {
  const combined = cleanBody("abcédef", 5);
  expect(Array.from(combined).length).toBeLessThanOrEqual(5);
  expect(/^\p{M}$/u.test(Array.from(combined).at(-1))).toBe(false);
  const zwj = cleanBody("a‍bcdef", 2);
  expect(zwj).toBe("ab");
  expect(zwj.endsWith("‍")).toBe(false);
  const cut = normalizeTitle("abcdéfgh", "active", { maxLength: 5 });
  expect(/^\p{M}$/u.test(Array.from(cut.slice(8)).at(-1))).toBe(false);
});
test("O1/O3: bare closed title with active meta is closed for refresh", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a", stamped("closed", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("a", "brand new scope")).toBe("closed is final");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("a").title).toBe("closed");
});
test("O1: RPC stamp on a bare closed title does not yield closed: closed and preserves seq and via", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b", stamped("closed", "active", { meta: { seq: 7, via: "session.created" } }));
  const writer = createWriter(ctx, {});
  expect(await writer.stamp("b", "closed")).toBe("stamped");
  expect(ctx.record("b").title).toBe("closed");
  expect(ctx.record("b").metadata["oc-title"].seq).toBe(7);
  expect(ctx.record("b").metadata["oc-title"].via).toBe("session.created");
  expect(ctx.record("b").metadata["oc-title"].closedVia).toBe("rpc");
});
test("O1: refresh preserves seq and via provenance", async () => {
  const ctx = createFakeCtx();
  ctx.seed("c", stamped("active: old scope", "active", { meta: { seq: 7, via: "session.created" } }));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("c", "New Scope")).toBe("refreshed");
  expect(ctx.record("c").metadata["oc-title"].seq).toBe(7);
  expect(ctx.record("c").metadata["oc-title"].via).toBe("session.created");
});
test("O1: archived manual-caps session closes with a normalized body before the manual guard", async () => {
  const ctx = createFakeCtx();
  ctx.seed("d", { ...stamped("active: My Custom Name", "active"), archived: true });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("d", "parked", 1, "session.idle")).toBe("wrote");
  expect(ctx.record("d").title).toBe("closed: my custom name");
  expect(ctx.record("d").metadata["oc-title"].closedVia).toBe("archived");
});
test("O1: applyStamp rejects an unknown state without writing a null title", async () => {
  const ctx = createFakeCtx();
  ctx.seed("e", stamped("active: my scope", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.stamp("e", "bogus")).toBe("unknown state");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("e").title).toBe("active: my scope");
});
test("O1: equal-seq replay is treated as seen", async () => {
  const ctx = createFakeCtx();
  ctx.seed("f", { title: "fresh thing" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("f", "active", 5, "session.created")).toBe("wrote");
  expect(await writer.enqueue("f", "parked", 5, "session.idle")).toBe("duplicate seq 5");
  expect(ctx.record("f").title).toBe("active: fresh thing");
  expect(updatesFor(ctx, "f").length).toBe(1);
});
test("O1: a skip path records its seq so an equal replay cannot write", async () => {
  const ctx = createFakeCtx();
  ctx.seed("g", stamped("active: foo", "active", { meta: { seq: 5 } }));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("g", "active", 6)).toBe("unchanged");
  expect(await writer.enqueue("g", "parked", 6)).toBe("duplicate seq 6");
  expect(ctx.record("g").title).toBe("active: foo");
  expect(await writer.enqueue("g", "parked", 7)).toBe("wrote");
  expect(ctx.record("g").title).toBe("parked: foo");
});
test("O2: stamped lifecycle path emits a capped control-free lowercase body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("h", stamped("active: " + "ab".repeat(50), "active"));
  const writer = createWriter(ctx, { options: { maxLength: 10 } });
  expect(await writer.enqueue("h", "parked", 1)).toBe("wrote");
  expect(ctx.record("h").title).toBe("parked: " + "ab".repeat(5));
  expect(hasCaps(bodyOf(ctx.record("h").title))).toBe(false);
});
test("O2: marker titles are canonicalized lowercase on the lifecycle path", async () => {
  const ctx = createFakeCtx();
  ctx.seed("i", { title: "PARKED" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("i", "parked", 1)).toBe("wrote");
  expect(ctx.record("i").title).toBe("parked");
  const ctx2 = createFakeCtx();
  ctx2.seed("i2", { title: "Closed" });
  const writer2 = createWriter(ctx2, {});
  await writer2.enqueue("i2", "active", 1);
  expect(ctx2.record("i2").title).toBe("closed");
});
test("O2: refresh emits a capped lowercase control-free body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("j", stamped("active: old", "active"));
  const writer = createWriter(ctx, {});
  await writer.refresh("j", "HELLO WORLD " + "X".repeat(300));
  const body = bodyOf(ctx.record("j").title);
  expect(Array.from(body).length).toBeLessThanOrEqual(200);
  expect(hasCaps(body)).toBe(false);
  expect(body.includes("")).toBe(false);
  expect(ctx.record("j").title.startsWith("active: hello world")).toBe(true);
});
test("O2: RPC stamp folds unicode caps, drops controls, and caps the body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("k", stamped("active: ＡＢＣ" + "Z".repeat(300), "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "k", state: "closed" }, { sessionID: "k", error: (type, message, data) => ({ type, message, data }) });
  expect(out.ok).toBe(true);
  const body = bodyOf(ctx.record("k").title);
  expect(body.startsWith("abc")).toBe(true);
  expect(Array.from(body).length).toBeLessThanOrEqual(200);
  expect(hasCaps(body)).toBe(false);
  expect(ctx.record("k").metadata["oc-title"].closedVia).toBe("rpc");
});
test("O4: a lowercase manual rename is preserved through autoTitle metadata", async () => {
  const ctx = createFakeCtx();
  ctx.seed("m-lower", { title: "active: old title" });
  const writer = createWriter(ctx, {});
  expect(["wrote", "metadata"]).toContain(await writer.enqueue("m-lower", "active", 1));
  const record = ctx.record("m-lower");
  expect(record.metadata["oc-title"].autoTitle).toBe("active: old title");
  record.title = "my lowercase manual title";
  const before = ctx.updates.length;
  expect(await writer.enqueue("m-lower", "parked", 2)).toBe("manual rename");
  expect(ctx.updates.length).toBe(before);
  expect(record.title).toBe("my lowercase manual title");
});

test("O2: unicode-folded caps count as a manual rename on lifecycle events", async () => {
  const ctx = createFakeCtx();
  ctx.seed("l", stamped("active: ＡＢＣ title", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("l", "parked", 1)).toBe("manual rename");
  expect(ctx.updates.length).toBe(0);
});
test("O2: stampPrefix alone never emits a raw body", () => {
  expect(stampPrefix("active: ＡＢC  ", "closed")).toBe("closed: abc");
  expect(stampPrefix("active: " + "Q".repeat(300), "parked")).toBe("parked: " + "q".repeat(200));
});
test("O3: parked transition stamps stale-scope provenance and traces the hint only", async () => {
  const ctx = createFakeCtx();
  const trace = [];
  ctx.seed("m", stamped("active: old scope title", "active"));
  ctx.seedContext("m", [
    { type: "user", text: "unstamped newest row text here", time: {} },
    { type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } },
    { type: "user", text: "older substantive scope text here", time: { created: 500 } },
  ]);
  const writer = createWriter(ctx, { trace: (line) => trace.push(line) });
  expect(await writer.enqueue("m", "parked", 1, "session.execution.succeeded")).toBe("wrote");
  expect(ctx.record("m").title).toBe("parked: old scope title");
  const meta = ctx.record("m").metadata["oc-title"];
  expect(meta.hint).toBe("stale-scope");
  expect(meta.scopeCreated).toBe(2000);
  expect(typeof meta.scopeHash).toBe("string");
  expect(meta.scopeHash.length).toBeGreaterThan(0);
  expect(trace.some((line) => line.includes("hint m: stale-scope"))).toBe(true);
  expect(ctx.record("m").title.includes("hint")).toBe(false);
});
test("O3: contained scope on a parked transition is fresh", async () => {
  const ctx = createFakeCtx();
  ctx.seed("n", stamped("active: fix the outdated board rendering completely now", "active"));
  ctx.seedContext("n", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  await writer.enqueue("n", "parked", 1, "session.execution.succeeded");
  expect(ctx.record("n").metadata["oc-title"].hint).toBe("fresh");
});
test("O3: scope older than meta.at is not stale", async () => {
  const ctx = createFakeCtx();
  ctx.seed("o", stamped("active: old scope title", "active", { meta: { at: 3000 } }));
  ctx.seedContext("o", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  await writer.enqueue("o", "parked", 1, "session.execution.succeeded");
  expect(ctx.record("o").metadata["oc-title"].hint).toBe("fresh");
});
test("O3: a scope under four words is not a substantive hint scope", async () => {
  const ctx = createFakeCtx();
  ctx.seed("p", stamped("active: old scope title", "active"));
  ctx.seedContext("p", [{ type: "user", text: "New Scope", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  await writer.enqueue("p", "parked", 1, "session.execution.succeeded");
  const meta = ctx.record("p").metadata["oc-title"];
  expect(meta.hint).toBe("fresh");
  expect(meta.scopeHash).toBeUndefined();
  expect(meta.scopeCreated).toBeUndefined();
});
test("O3: active transitions do not evaluate the hint", async () => {
  const ctx = createFakeCtx();
  ctx.seed("q", stamped("parked: old scope title", "parked"));
  ctx.seedContext("q", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  await writer.enqueue("q", "active", 1, "session.execution.started");
  const meta = ctx.record("q").metadata["oc-title"];
  expect(meta.state).toBe("active");
  expect(meta.hint).toBeUndefined();
  expect(meta.scopeHash).toBeUndefined();
});
test("O3: compaction-ended evaluates once per scope hash and never changes the title", async () => {
  const ctx = createFakeCtx();
  const trace = [];
  ctx.seed("r", stamped("parked: old scope title", "parked"));
  ctx.seedContext("r", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, { trace: (line) => trace.push(line) });
  expect(await writer.observe("r", 1, "session.compaction.ended")).toBe("metadata");
  expect(ctx.record("r").title).toBe("parked: old scope title");
  expect(ctx.updates.length).toBe(1);
  expect(ctx.updates[0].title).toBeUndefined();
  expect(await writer.observe("r", 2, "session.compaction.ended")).toBe("hint cooldown");
  expect(ctx.updates.length).toBe(1);
  expect(trace.filter((line) => line.includes("hint r:")).length).toBe(1);
  expect(writer.hintSize).toBeLessThanOrEqual(1024);
});
test("O3: stacked, overlong, manual-body and caps-body hints are classified", async () => {
  const stackedCtx = createFakeCtx();
  stackedCtx.seed("s", { title: "active: parked: my scope" });
  const stackedWriter = createWriter(stackedCtx, {});
  await stackedWriter.enqueue("s", "parked", 1, "session.idle");
  expect(stackedCtx.record("s").title).toBe("parked: my scope");
  expect(stackedCtx.record("s").metadata["oc-title"].hint).toBe("stacked");
  const overCtx = createFakeCtx();
  overCtx.seed("t", stamped("active: " + "a".repeat(250), "active"));
  const overWriter = createWriter(overCtx, {});
  await overWriter.enqueue("t", "parked", 1, "session.idle");
  expect(overCtx.record("t").metadata["oc-title"].hint).toBe("overlong");
  const manualCtx = createFakeCtx();
  const manualTrace = [];
  manualCtx.seed("u", stamped("active: My Scope", "active"));
  const manualWriter = createWriter(manualCtx, { trace: (line) => manualTrace.push(line) });
  expect(await manualWriter.enqueue("u", "parked", 1, "session.execution.succeeded")).toBe("manual rename");
  expect(manualTrace.some((line) => line.includes("hint u: manual-body"))).toBe(true);
  expect(manualCtx.updates.length).toBe(0);
  const capsCtx = createFakeCtx();
  capsCtx.seed("v", { title: "My Scope" });
  const capsWriter = createWriter(capsCtx, {});
  await capsWriter.enqueue("v", "parked", 1, "session.idle");
  expect(capsCtx.record("v").title).toBe("parked: my scope");
  expect(capsCtx.record("v").metadata["oc-title"].hint).toBe("caps-body");
});
test("O3: stamped sessions skip record reads on later unmapped writer events", async () => {
  const ctx = createFakeCtx();
  ctx.seed("w", stamped("active: my scope", "active"));
  const writer = createWriter(ctx, {});
  await writer.enqueue("w", "active", 1, "session.execution.started");
  ctx.getCalls.length = 0;
  const outcomes = await Promise.all([
    writer.enqueue("w", null, 2, "session.text.delta"),
    writer.enqueue("w", null, 3, "session.step.streamed"),
    writer.enqueue("w", null, 4, "session.tool.input.delta"),
  ]);
  expect(outcomes).toEqual(["already stamped", "already stamped", "already stamped"]);
  expect(ctx.getCalls.length).toBe(0);
});
test("O3: concurrent unmapped catch-ups coalesce into one write", async () => {
  const ctx = createFakeCtx();
  ctx.seed("x", { title: "Fresh Title" });
  const writer = createWriter(ctx, {});
  await Promise.all([
    writer.enqueue("x", null, 1, "session.text.delta"),
    writer.enqueue("x", null, 2, "session.step.streamed"),
    writer.enqueue("x", null, 3, "session.tool.called"),
  ]);
  expect(updatesFor(ctx, "x").length).toBe(1);
  expect(ctx.record("x").title).toBe("parked: fresh title");
});
test("O3: plugin flood of per-token events performs no record reads for a stamped session", async () => {
  const ctx = createFakeCtx();
  ctx.seed("y", stamped("active: my scope", "active"));
  mount(ctx);
  await ctx.flush();
  ctx.getCalls.length = 0;
  ctx.updates.length = 0;
  for (let seq = 1; seq <= 5; seq++) ctx.push(event("session.text.delta", { id: "y", seq }));
  await ctx.waitFor(() => ctx.consumed >= 5);
  await ctx.flush();
  expect(ctx.getCalls.length).toBe(0);
  expect(ctx.updates.length).toBe(0);
  await ctx.cleanup();
});
test("O3: compaction-ended through the plugin writes metadata only and compaction deltas write nothing", async () => {
  const ctx = createFakeCtx();
  ctx.seed("z", stamped("parked: old scope title", "parked"));
  ctx.seedContext("z", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  mount(ctx);
  await ctx.flush();
  ctx.updates.length = 0;
  ctx.push(event("session.compaction.delta", { id: "z", seq: 1 }));
  ctx.push(event("session.compaction.ended", { id: "z", seq: 2 }));
  await ctx.waitFor(() => ctx.updates.length === 1);
  await ctx.flush();
  expect(ctx.updates.length).toBe(1);
  expect(ctx.updates[0].title).toBeUndefined();
  expect(ctx.record("z").title).toBe("parked: old scope title");
  expect(ctx.record("z").metadata["oc-title"].hint).toBe("stale-scope");
  expect(ctx.record("z").metadata["oc-title"].scopeCreated).toBe(2000);
  await ctx.cleanup();
});
test("O4: deriveState precedence puts closed ahead of a fresh busy record", () => {
  expect(deriveState({ title: "closed: done", time: { busy: 100, idle: 1 } }, 100)).toBe("closed");
  expect(deriveState({ title: "active: work", time: { busy: 100, idle: 1 } }, 100)).toBe("active");
});
test("O4: failed keeps the parked prefix with a sticky outcome cleared by the next progression", async () => {
  const ctx = createFakeCtx();
  ctx.seed("aa", stamped("active: my scope", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("aa", "parked", 1, "session.execution.failed")).toBe("wrote");
  expect(ctx.record("aa").title).toBe("parked: my scope");
  expect(ctx.record("aa").metadata["oc-title"].outcome).toBe("failed");
  ctx.updates.length = 0;
  expect(await writer.enqueue("aa", "parked", 2, "session.execution.succeeded")).toBe("metadata");
  expect(ctx.updates.length).toBe(1);
  expect(ctx.updates[0].title).toBeUndefined();
  expect(ctx.record("aa").metadata["oc-title"].outcome).toBeUndefined();
  expect(ctx.record("aa").title).toBe("parked: my scope");
});
test("O4: interrupted sticks until a mapped start clears it", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ab", { title: "active: my scope" });
  const writer = createWriter(ctx, {});
  await writer.enqueue("ab", "parked", 1, "session.execution.interrupted");
  expect(ctx.record("ab").metadata["oc-title"].outcome).toBe("interrupted");
  await writer.enqueue("ab", "active", 2, "session.execution.started");
  expect(ctx.record("ab").title).toBe("active: my scope");
  expect(ctx.record("ab").metadata["oc-title"].outcome).toBeUndefined();
});
test("O4: unarchived reopens only an archived-closed session to parked", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ac", stamped("closed: my scope", "closed", { meta: { closedVia: "archived" } }));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("ac", "parked", 2, "session.unarchived")).toBe("wrote");
  expect(ctx.record("ac").title).toBe("parked: my scope");
  expect(ctx.record("ac").metadata["oc-title"].closedVia).toBeUndefined();
});
test("O4: unarchived leaves an rpc-closed session closed", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ad", stamped("closed: my scope", "closed", { meta: { closedVia: "rpc" } }));
  const writer = createWriter(ctx, {});
  await writer.enqueue("ad", "parked", 2, "session.unarchived");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("ad").title).toBe("closed: my scope");
  expect(ctx.record("ad").metadata["oc-title"].closedVia).toBe("rpc");
});
test("O4: restart sweep re-derives a stamped stale-busy session to parked", async () => {
  const ctx = createFakeCtx();
  const busy = Date.now() - BUSY_STALE_MS - 60000;
  ctx.seed("ae", { title: "active: my scope", time: { busy, idle: busy - 1000 }, metadata: { "oc-title": { state: "active", at: 1 } } });
  mount(ctx);
  await ctx.flush();
  expect(ctx.record("ae").title).toBe("parked: my scope");
  expect(ctx.record("ae").metadata["oc-title"].state).toBe("parked");
  await ctx.cleanup();
});
test("O4: restart sweep leaves a stamped fresh-busy session active", async () => {
  const ctx = createFakeCtx();
  const busy = Date.now();
  ctx.seed("af", { title: "active: my scope", time: { busy, idle: busy - 1000 }, metadata: { "oc-title": { state: "active", at: 1 } } });
  mount(ctx);
  await ctx.flush();
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("af").title).toBe("active: my scope");
  await ctx.cleanup();
});
test("F7: tool refuses a different-session target when caller identity is known", async () => {
  const ctx = createFakeCtx();
  ctx.seed("caller1", stamped("active: caller scope", "active"));
  ctx.seed("target1", stamped("active: target scope", "active"));
  mount(ctx);
  const tool = ctx.tools.find((t) => t.name === "oc_title_refresh");
  const refused = JSON.parse((await tool.execute({ session: "target1", scope: "New Scope" }, { sessionID: "caller1" })).content);
  expect(refused.ok).toBe(false);
  expect(refused.reason).toContain("forbidden");
  expect(updatesFor(ctx, "target1").length).toBe(0);
  const allowed = JSON.parse((await tool.execute({ session: "caller1", scope: "New Scope" }, { sessionID: "caller1" })).content);
  expect(allowed.ok).toBe(true);
  expect(ctx.record("caller1").title).toBe("active: new scope");
  await ctx.cleanup();
});
test("F7: tool results stay hint-free even when scope provenance is stamped", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ag", stamped("active: old scope", "active"));
  mount(ctx);
  const tool = ctx.tools.find((t) => t.name === "oc_title_refresh");
  const result = await tool.execute({ scope: "Explicit Scope" }, { sessionID: "ag" });
  expect(result.content).not.toContain("hint");
  expect(JSON.parse(result.content)).toEqual({ ok: true, sessionID: "ag", outcome: "refreshed" });
  await ctx.cleanup();
});
test("F8: writer counters are per-instance", async () => {
  const ctxA = createFakeCtx();
  ctxA.seed("a1", { title: "One" });
  const writerA = createWriter(ctxA, {});
  const ctxB = createFakeCtx();
  ctxB.seed("b1", { title: "Two" });
  const writerB = createWriter(ctxB, {});
  await writerA.enqueue("a1", "active", 1);
  expect(writerA.counters.writes).toBe(1);
  expect(writerB.counters.writes).toBe(0);
  await writerA.enqueue("a1", "active", 2);
  expect(writerA.counters.skips).toBe(1);
  expect(writerB.counters.skips).toBe(0);
});
test("F8: index sleep is the single writer sleep home", () => {
  expect(indexSleep).toBe(writeSleep);
});
test("F8: the dead manual_rename RPC error mapping is removed", () => {
  expect(Object.keys(LifecycleRpc.methods[LIFECYCLE_METHOD].errors)).not.toContain("manual_rename");
});
test("F8: an unchanged stamp is counted through the skip counter", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ah", stamped("active: my scope", "active"));
  const writer = createWriter(ctx, {});
  const before = writer.counters.skips;
  expect(await writer.stamp("ah", "active")).toBe("unchanged");
  expect(writer.counters.skips).toBe(before + 1);
  expect(ctx.updates.length).toBe(0);
});
test("F7: a throwing session.get is retried like a miss", async () => {
  const ctx = createFakeCtx();
  ctx.seed("ai", { title: "Fresh Title" });
  const original = ctx.session.get.bind(ctx.session);
  let attempts = 0;
  ctx.session.get = async (...args) => {
    attempts++;
    if (attempts <= 2) throw new Error("get exploded");
    return original(...args);
  };
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("ai", "active", 1)).toBe("wrote");
  expect(attempts).toBe(3);
  expect(ctx.record("ai").title).toBe("active: fresh title");
  expect(writer.counters.failures).toBe(0);
});