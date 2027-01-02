import { expect, test } from "bun:test";
import plugin from "../index.js";
import { createWriter } from "../write.js";
import { normalizeTitle, bodyOf, cleanBody, stampPrefix, stateOf, isClosedTitle, hasCaps, foldText } from "../title.js";
import { isChild } from "../state.js";
import { LIFECYCLE_METHOD } from "../rpc.js";
import { makeLifecycleHandler } from "../lifecycle.js";
import { createFakeCtx, event } from "./fake-ctx.js";

const stamped = (title, state = "active", metaExtra = {}) => ({
  title,
  metadata: { "oc-title": { state, at: 1, ...metaExtra }, keep: "me" },
});
const updatesFor = (ctx, id) => ctx.updates.filter((u) => u.sessionID === id);
function mount(ctx) {
  ctx.attachCleanup(plugin.setup(ctx));
  return ctx;
}
const rpcContext = (id) => ({
  signal: new AbortController().signal,
  error: (type, message, data) => ({ type, message, data }),
  ...(id ? { sessionID: id } : {}),
});

test("fix1 B1 stacking: normalizeTitle collapses stacked, mixed, whitespace/BOM and format-split prefixes to one", () => {
  expect(normalizeTitle("parked: active: hello world", "active")).toBe("active: hello world");
  expect(normalizeTitle("active: active: hello world", "parked")).toBe("parked: hello world");
  expect(normalizeTitle("active: parked: closed: active: hello world", "parked")).toBe("parked: hello world");
  expect(normalizeTitle("closed: parked: active: hello world", "closed")).toBe("closed: hello world");
  expect(normalizeTitle("active:\uFEFF parked: \u200Bclosed: hello world", "parked")).toBe("parked: hello world");
  expect(normalizeTitle("\uFEFFactive: \uFEFFparked: hello world", "active")).toBe("active: hello world");
  expect(normalizeTitle("active\u200B: hello world", "parked")).toBe("parked: hello world");
  expect(normalizeTitle("active\u2060: hello world", "parked")).toBe("parked: hello world");
  expect(normalizeTitle("act\u200Bive: park\u2060ed: hello world", "closed")).toBe("closed: hello world");
  expect(bodyOf("active\u200B: parked\u2060: hello world")).toBe("hello world");
  expect(cleanBody("active: parked: hello world")).toBe("hello world");
  expect(stampPrefix("active\u200B: parked: hello world", "closed")).toBe("closed: hello world");
  expect(stateOf("active\u200B: hello world")).toBe("active");
  expect(isClosedTitle("closed\u2060: hello world")).toBe(true);
});

test("fix1 boundary: unknown doubled words are content, only known state prefixes stack-strip", () => {
  expect(cleanBody("status: status: x")).toBe("status: status: x");
  expect(normalizeTitle("status: status: x", "parked")).toBe("parked: status: status: x");
  expect(normalizeTitle("note: note: x", "active")).toBe("active: note: note: x");
  expect(bodyOf("status: status: x")).toBe("status: status: x");
});

test("fix1 B1 stacking: apply path writes exactly one prefix for a stacked title", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1", stamped("parked: active: hello world", "parked"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("s1", "active", 1, "session.execution.started")).toBe("wrote");
  expect(ctx.record("s1").title).toBe("active: hello world");
  expect(updatesFor(ctx, "s1").length).toBe(1);
  await ctx.cleanup();
});

test("fix1 B1 stacking: apply path strips format-split prefixes", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1f", stamped("active\u200B: parked\u2060: hello world", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("s1f", "parked", 1, "session.execution.succeeded")).toBe("wrote");
  expect(ctx.record("s1f").title).toBe("parked: hello world");
  await ctx.cleanup();
});

test("fix1 B1 stacking: refresh path writes exactly one prefix from a format-split stacked scope", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1r", stamped("parked: old scope", "parked"));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("s1r", "active\u200B: parked\u2060: hello world")).toBe("refreshed");
  expect(ctx.record("s1r").title).toBe("parked: hello world");
  await ctx.cleanup();
});

test("fix1 B1 stacking: refresh path de-stacks a stacked current title with the same body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1r2", stamped("parked: active: hello world", "parked"));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("s1r2", "hello world")).toBe("refreshed");
  expect(ctx.record("s1r2").title).toBe("parked: hello world");
  await ctx.cleanup();
});

test("fix1 B1 stacking: RPC stamp path writes exactly one prefix", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1rpc", stamped("active\u200B: parked: hello world", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "s1rpc", state: "closed" }, rpcContext("s1rpc"));
  expect(out.ok).toBe(true);
  expect(ctx.record("s1rpc").title).toBe("closed: hello world");
  await ctx.cleanup();
});

test("fix1 B1 stacking: marker path canonicalizes a format-wrapped bare marker", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1m", { title: "\uFEFFParked\u200B" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("s1m", "parked", 1, "session.execution.succeeded")).toBe("wrote");
  expect(ctx.record("s1m").title).toBe("parked");
  expect(ctx.record("s1m").metadata["oc-title"].state).toBe("parked");
  await ctx.cleanup();
});

test("fix2 A1 sticky outcome: failed then interrupted on an already-parked session persist outcome metadata", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a1", stamped("parked: my scope", "parked"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("a1", "parked", 1, "session.execution.failed")).toBe("metadata");
  expect(updatesFor(ctx, "a1").length).toBe(1);
  expect(updatesFor(ctx, "a1")[0].title).toBeUndefined();
  expect(ctx.record("a1").title).toBe("parked: my scope");
  expect(ctx.record("a1").metadata["oc-title"].outcome).toBe("failed");
  expect(await writer.enqueue("a1", "parked", 2, "session.execution.interrupted")).toBe("metadata");
  expect(ctx.record("a1").metadata["oc-title"].outcome).toBe("interrupted");
  expect(ctx.record("a1").title).toBe("parked: my scope");
  await ctx.cleanup();
});

test("fix3 A2 closedVia first-wins: rpc-closed renamed then archived stays rpc-closed through unarchive", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a2", stamped("closed: my scope", "closed", { closedVia: "rpc" }));
  const writer = createWriter(ctx, {});
  const rec = ctx.record("a2");
  rec.title = "Renamed Scope";
  rec.archived = true;
  await writer.enqueue("a2", "closed", 1, "session.archived");
  expect(ctx.record("a2").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("a2").metadata["oc-title"].closedVia).toBe("rpc");
  rec.archived = false;
  await writer.enqueue("a2", "parked", 2, "session.unarchived");
  expect(ctx.record("a2").title).toBe("closed: renamed scope");
  expect(ctx.record("a2").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("a2").metadata["oc-title"].closedVia).toBe("rpc");
  await ctx.cleanup();
});

test("fix3 A2 closedVia first-wins: archive-first then unarchive reopens to parked", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a2b", { title: "closed: my scope", archived: true, metadata: { "oc-title": { state: "closed", at: 1, closedVia: "archived" } } });
  const writer = createWriter(ctx, {});
  ctx.record("a2b").archived = false;
  expect(await writer.enqueue("a2b", "parked", 1, "session.unarchived")).toBe("wrote");
  expect(ctx.record("a2b").title).toBe("parked: my scope");
  expect(ctx.record("a2b").metadata["oc-title"].closedVia).toBeUndefined();
  await ctx.cleanup();
});

test("fix4 A3 compaction seq: reload replay of the same seq does not rewrite or flip the hint", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a3", stamped("parked: old scope title", "parked"));
  ctx.seedContext("a3", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const first = createWriter(ctx, {});
  expect(await first.observe("a3", 7, "session.compaction.ended")).toBe("metadata");
  expect(ctx.record("a3").metadata["oc-title"].seq).toBe(7);
  expect(ctx.record("a3").metadata["oc-title"].hint).toBe("stale-scope");
  const writesAfterFirst = updatesFor(ctx, "a3").length;
  const reloaded = createWriter(ctx, {});
  const replay = await reloaded.observe("a3", 7, "session.compaction.ended");
  expect(replay).not.toBe("metadata");
  expect(updatesFor(ctx, "a3").length).toBe(writesAfterFirst);
  expect(ctx.record("a3").metadata["oc-title"].hint).toBe("stale-scope");
  await ctx.cleanup();
});

test("fix4 A3 hint cooldown: a failed compaction update releases the hint claim for retry", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a3h", stamped("parked: old scope title", "parked"));
  ctx.seedContext("a3h", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  const origUpdate = ctx.session.update.bind(ctx.session);
  let attempts = 0;
  ctx.session.update = async (args, opts) => {
    attempts++;
    if (attempts === 1) throw new Error("host update failed");
    return origUpdate(args, opts);
  };
  expect(await writer.observe("a3h", 1, "session.compaction.ended")).toBe("failed");
  expect(writer.hintSize).toBe(0);
  expect(await writer.observe("a3h", 1, "session.compaction.ended")).toBe("metadata");
  expect(ctx.record("a3h").metadata["oc-title"].hint).toBe("stale-scope");
  await ctx.cleanup();
});

test("fix4 A3 hint cooldown: a failed parked update releases the hint claim for retry", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a3p", stamped("active: old scope title", "active"));
  ctx.seedContext("a3p", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, {});
  const origUpdate = ctx.session.update.bind(ctx.session);
  let attempts = 0;
  ctx.session.update = async (args, opts) => {
    attempts++;
    if (attempts === 1) throw new Error("host update failed");
    return origUpdate(args, opts);
  };
  expect(await writer.enqueue("a3p", "parked", 1, "session.execution.succeeded")).toBe("failed");
  expect(writer.hintSize).toBe(0);
  expect(await writer.enqueue("a3p", "parked", 1, "session.execution.succeeded")).toBe("wrote");
  expect(ctx.record("a3p").metadata["oc-title"].hint).toBe("stale-scope");
  expect(ctx.record("a3p").metadata["oc-title"].scopeCreated).toBe(2000);
  await ctx.cleanup();
});

test("fix5 B2 tool fail-closed: explicit session with absent caller is refused and victim untouched", async () => {
  const ctx = createFakeCtx();
  ctx.seed("victim", stamped("active: victim scope", "active"));
  mount(ctx);
  const tool = ctx.tools.find((t) => t.name === "oc_title_refresh");
  const out = JSON.parse((await tool.execute({ session: "victim", scope: "New Scope" }, {})).content);
  await ctx.flush();
  expect(out.ok).toBe(false);
  expect(out.reason).toContain("forbidden");
  expect(updatesFor(ctx, "victim").length).toBe(0);
  expect(ctx.record("victim").title).toBe("active: victim scope");
  await ctx.cleanup();
});

test("fix5 B3 RPC caller-less seal: absent caller seals closed only (session-close shape) and is refused for other states", async () => {
  const ctx = createFakeCtx();
  ctx.seed("victim2", stamped("active: victim scope", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const refused = await handler[LIFECYCLE_METHOD]({ session: "victim2", state: "active" }, rpcContext(null));
  expect(refused.type).toBe("invalid_state");
  expect(updatesFor(ctx, "victim2").length).toBe(0);
  expect(ctx.record("victim2").title).toBe("active: victim scope");
  expect(ctx.record("victim2").metadata["oc-title"].state).toBe("active");
  const sealed = await handler[LIFECYCLE_METHOD]({ session: "victim2", state: "closed" }, rpcContext(null));
  expect(sealed.ok).toBe(true);
  expect(ctx.record("victim2").title).toBe("closed: victim scope");
  expect(ctx.record("victim2").metadata["oc-title"].state).toBe("closed");
  await ctx.cleanup();
});

test("fix5 B3 RPC context carries no caller identity: closed seals, other states are invalid_state", async () => {
  const ctx = createFakeCtx();
  ctx.seed("victim3", stamped("active: victim scope", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const active = await handler[LIFECYCLE_METHOD]({ session: "victim3", state: "active" }, rpcContext("attacker"));
  expect(active.type).toBe("invalid_state");
  expect(updatesFor(ctx, "victim3").length).toBe(0);
  const sealed = await handler[LIFECYCLE_METHOD]({ session: "victim3", state: "closed" }, rpcContext("attacker"));
  expect(sealed.ok).toBe(true);
  expect(ctx.record("victim3").title).toBe("closed: victim scope");
  await ctx.cleanup();
});

test("fix6 B4 grapheme cap: a flag split at the cap drops the lone regional indicator", () => {
  const flag = "\u{1F1FA}\u{1F1F8}";
  const body = "a".repeat(198) + flag + "xyz";
  expect(cleanBody(body, 199)).toBe("a".repeat(198));
  expect(cleanBody(body, 200)).toBe("a".repeat(198) + flag);
  expect(normalizeTitle(body, "active", { maxLength: 199 })).toBe("active: " + "a".repeat(198));
});

test("fix6 B4 grapheme cap: an England tag flag split at the cap drops the partial tag sequence", () => {
  const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
  const body = "a".repeat(198) + england + "xyz";
  const cut = cleanBody(body, 200);
  expect(cut).toBe("a".repeat(198));
  expect(/[\u{E0000}-\u{E007F}]/u.test(cut)).toBe(false);
  expect(cleanBody(body, 205)).toBe("a".repeat(198) + england);
});

test("fix6 B4 grapheme cap: combining and ZWJ cases stay green", () => {
  const combined = cleanBody("abc\u0065\u0301def", 5);
  expect(Array.from(combined).length).toBeLessThanOrEqual(5);
  expect(/^\p{M}$/u.test(Array.from(combined).at(-1))).toBe(false);
  expect(cleanBody("a\u200Dbcdef", 2)).toBe("ab");
});

test("fix7 C2 sweep precedence: stale-busy active title derives to parked over its title prefix", async () => {
  const ctx = createFakeCtx();
  ctx.seed("sw7", { title: "active: Stale Title", time: { busy: 10, idle: 5 } });
  mount(ctx);
  await ctx.flush();
  expect(updatesFor(ctx, "sw7").length).toBe(1);
  expect(ctx.record("sw7").title).toBe("parked: stale title");
  await ctx.cleanup();
});

test("fix7 C2 sweep precedence: closed wins over derivation and closedVia is preserved", async () => {
  const ctx = createFakeCtx();
  ctx.seed("sw7c", {
    title: "Renamed Scope",
    archived: true,
    time: { busy: Date.now(), idle: Date.now() - 5 },
    metadata: { "oc-title": { state: "closed", at: 1, closedVia: "rpc" } },
  });
  mount(ctx);
  await ctx.flush();
  expect(ctx.record("sw7c").title).toBe("closed: renamed scope");
  expect(ctx.record("sw7c").metadata["oc-title"].closedVia).toBe("rpc");
  await ctx.cleanup();
});

test("fix7 C2 sweep precedence: manual-title guard still protects an owner title from the sweep", async () => {
  const ctx = createFakeCtx();
  ctx.seed("sw7m", { title: "active: My Custom Name", time: { busy: 10, idle: 5 }, metadata: { "oc-title": { state: "active", at: 1 } } });
  mount(ctx);
  await ctx.flush();
  expect(updatesFor(ctx, "sw7m").length).toBe(0);
  expect(ctx.record("sw7m").title).toBe("active: My Custom Name");
  await ctx.cleanup();
});

test("fix8 enclosed caps: hasCaps sees enclosed capitals after NFKC folding", () => {
  expect(foldText("\u24B6\u24B7\u24B8 Title")).toBe("abc title");
  expect(hasCaps("\u24B6\u24B7\u24B8 title")).toBe(true);
  expect(hasCaps("abc title")).toBe(false);
});

test("fix8 docs truth: an unchanged refresh writes nothing and stamps no scopeHash", async () => {
  const ctx = createFakeCtx();
  ctx.seed("d8", stamped("active: same scope", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("d8", "Same Scope")).toBe("unchanged");
  expect(updatesFor(ctx, "d8").length).toBe(0);
  expect(ctx.record("d8").metadata["oc-title"].scopeHash).toBeUndefined();
  expect(ctx.record("d8").metadata["oc-title"].scopeCreated).toBeUndefined();
  await ctx.cleanup();
});

test("fix8 docs truth: manual-rename parked hint is trace-only with zero writes and no hint metadata", async () => {
  const ctx = createFakeCtx();
  const trace = [];
  ctx.seed("d8m", stamped("active: My Scope", "active"));
  ctx.seedContext("d8m", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  const writer = createWriter(ctx, { trace: (line) => trace.push(line) });
  expect(await writer.enqueue("d8m", "parked", 1, "session.execution.succeeded")).toBe("manual rename");
  expect(updatesFor(ctx, "d8m").length).toBe(0);
  expect(trace.some((line) => line.includes("hint d8m: manual-body"))).toBe(true);
  expect(ctx.record("d8m").metadata["oc-title"].hint).toBeUndefined();
  expect(ctx.record("d8m").metadata["oc-title"].scopeHash).toBeUndefined();
  await ctx.cleanup();
});

test("fix9 isChild recognizes a non-empty string parentId alongside parentID/parent_id", async () => {
  expect(isChild({ parentID: "p1" })).toBe(true);
  expect(isChild({ parent_id: "p2" })).toBe(true);
  expect(isChild({ parentId: "p3" })).toBe(true);
  expect(isChild({ parentId: "" })).toBe(false);
  expect(isChild({ parentId: 7 })).toBe(false);
  expect(isChild({})).toBe(false);
  const ctx = createFakeCtx();
  ctx.seed("kid9", { title: "Fix The Thing", parentId: "p9" });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("kid9", "active", 1, "session.created")).toBe("child has no lifecycle prefix");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("kid9").title).toBe("Fix The Thing");
  await ctx.cleanup();
});

test("bare install: setup sweep stamps a seeded parent and leaves a child untouched", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-parent", { title: "Bare Scope Title", time: { busy: Date.now() - 1000 } });
  ctx.seed("bare-child", { title: "Bare Child Title", parentID: "bare-parent", time: { busy: Date.now() - 1000 } });
  mount(ctx);
  await ctx.flush();
  expect(ctx.record("bare-parent").title).toBe("active: bare scope title");
  expect(updatesFor(ctx, "bare-parent").length).toBeGreaterThanOrEqual(1);
  expect(updatesFor(ctx, "bare-child").length).toBe(0);
  expect(ctx.record("bare-child").title).toBe("Bare Child Title");
  await ctx.cleanup();
});

test("bare install: lifecycle events drive active, parked and archived-closed, then archived-unarchived reopens", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-flow", stamped("parked: bare flow", "parked"));
  mount(ctx);
  await ctx.waitFor(() => ctx.subscriptions.length > 0);
  await ctx.flush();
  ctx.push(event("session.execution.started", { id: "bare-flow", seq: 1 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  expect(ctx.record("bare-flow").title).toBe("active: bare flow");
  ctx.push(event("session.idle", { id: "bare-flow", seq: 2 }));
  await ctx.waitFor(() => ctx.consumed >= 2);
  await ctx.flush();
  expect(ctx.record("bare-flow").title).toBe("parked: bare flow");
  ctx.record("bare-flow").archived = true;
  ctx.push(event("session.archived", { id: "bare-flow", seq: 3 }));
  await ctx.waitFor(() => ctx.consumed >= 3);
  await ctx.flush();
  expect(ctx.record("bare-flow").title).toBe("closed: bare flow");
  expect(ctx.record("bare-flow").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("bare-flow").metadata["oc-title"].closedVia).toBe("archived");
  ctx.record("bare-flow").archived = false;
  ctx.push(event("session.unarchived", { id: "bare-flow", seq: 4 }));
  await ctx.waitFor(() => ctx.consumed >= 4);
  await ctx.flush();
  expect(ctx.record("bare-flow").title).toBe("parked: bare flow");
  await ctx.cleanup();
});

test("bare install: an rpc-closed session stays closed on unarchived", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-rpc-closed", stamped("closed: bare flow", "closed", { closedVia: "rpc" }));
  mount(ctx);
  await ctx.waitFor(() => ctx.subscriptions.length > 0);
  await ctx.flush();
  ctx.record("bare-rpc-closed").archived = false;
  ctx.push(event("session.unarchived", { id: "bare-rpc-closed", seq: 1 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  expect(ctx.record("bare-rpc-closed").title).toBe("closed: bare flow");
  expect(ctx.record("bare-rpc-closed").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("bare-rpc-closed").metadata["oc-title"].closedVia).toBe("rpc");
  expect(updatesFor(ctx, "bare-rpc-closed").length).toBe(0);
  await ctx.cleanup();
});

test("bare install: compaction-ended observes a stale-scope hint without rewriting the title", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-compact", stamped("parked: old scope title", "parked"));
  ctx.seedContext("bare-compact", [{ type: "user", text: "Fix The Outdated Board Rendering Completely", time: { created: 2000 } }]);
  mount(ctx);
  await ctx.waitFor(() => ctx.subscriptions.length > 0);
  await ctx.flush();
  ctx.push(event("session.compaction.ended", { id: "bare-compact", seq: 7 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  expect(ctx.record("bare-compact").title).toBe("parked: old scope title");
  expect(ctx.record("bare-compact").metadata["oc-title"].hint).toBe("stale-scope");
  expect(ctx.record("bare-compact").metadata["oc-title"].seq).toBe(7);
  await ctx.cleanup();
});

test("bare install: oc_title_refresh works as the session itself and refuses caller-less or mismatched explicit targets", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-tool", stamped("active: old scope", "active"));
  mount(ctx);
  await ctx.flush();
  const tool = ctx.tools.find((t) => t.name === "oc_title_refresh");
  expect(tool).toBeTruthy();
  const implicit = JSON.parse((await tool.execute({ scope: "First New Scope" }, { sessionID: "bare-tool" })).content);
  await ctx.flush();
  expect(implicit.ok).toBe(true);
  expect(ctx.record("bare-tool").title).toBe("active: first new scope");
  const explicit = JSON.parse((await tool.execute({ session: "bare-tool", scope: "Second New Scope" }, { sessionID: "bare-tool" })).content);
  await ctx.flush();
  expect(explicit.ok).toBe(true);
  expect(ctx.record("bare-tool").title).toBe("active: second new scope");
  const writesBeforeRefusals = updatesFor(ctx, "bare-tool").length;
  const callerLess = JSON.parse((await tool.execute({ session: "bare-tool", scope: "Victim Scope" }, {})).content);
  expect(callerLess.ok).toBe(false);
  expect(callerLess.reason).toContain("forbidden");
  const mismatched = JSON.parse((await tool.execute({ session: "bare-tool", scope: "Victim Scope" }, { sessionID: "other" })).content);
  expect(mismatched.ok).toBe(false);
  expect(mismatched.reason).toContain("forbidden");
  await ctx.flush();
  expect(updatesFor(ctx, "bare-tool").length).toBe(writesBeforeRefusals);
  expect(ctx.record("bare-tool").title).toBe("active: second new scope");
  await ctx.cleanup();
});

test("bare install: stampLifecycle ignores the V2 RPC context and seals only state closed", async () => {
  const ctx = createFakeCtx();
  ctx.seed("bare-rpc-self", stamped("active: self scope", "active"));
  ctx.seed("bare-rpc-seal", stamped("active: seal scope", "active"));
  ctx.seed("bare-rpc-victim", stamped("active: victim scope", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const self = await handler[LIFECYCLE_METHOD]({ session: "bare-rpc-self", state: "closed" }, rpcContext("bare-rpc-self"));
  expect(self.ok).toBe(true);
  expect(ctx.record("bare-rpc-self").title).toBe("closed: self scope");
  const seal = await handler[LIFECYCLE_METHOD]({ session: "bare-rpc-seal", state: "closed" }, undefined);
  expect(seal.ok).toBe(true);
  expect(ctx.record("bare-rpc-seal").title).toBe("closed: seal scope");
  const active = await handler[LIFECYCLE_METHOD]({ session: "bare-rpc-victim", state: "active" }, { sessionID: "other" });
  expect(active.type).toBe("invalid_state");
  expect(updatesFor(ctx, "bare-rpc-victim").length).toBe(0);
  expect(ctx.record("bare-rpc-victim").title).toBe("active: victim scope");
  const mismatched = await handler[LIFECYCLE_METHOD]({ session: "bare-rpc-victim", state: "closed" }, { sessionID: "other" });
  expect(mismatched.ok).toBe(true);
  expect(ctx.record("bare-rpc-victim").title).toBe("closed: victim scope");
  await ctx.cleanup();
});
