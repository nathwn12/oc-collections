import { expect, test } from "bun:test";
import plugin from "../index.js";
import { createFakeCtx } from "./fake-ctx.js";

const stamped = (title, state) => ({ title, metadata: { "oc-title": { state, at: 1 } } });

function mount(ctx) {
  ctx.attachCleanup(plugin.setup(ctx));
  return ctx.tools.find((t) => t.name === "oc_title_refresh");
}
const call = (tool, input, id, signal) => tool.execute(input, { sessionID: id, signal });
const payload = (res) => JSON.parse(res.content);
const updates = (ctx, id) => ctx.updates.filter((u) => u.sessionID === id);

test("the plugin registers one oc_title_refresh tool", async () => {
  const ctx = createFakeCtx();
  const tool = mount(ctx);
  expect(typeof tool?.execute).toBe("function");
  expect(ctx.tools.filter((t) => t.name === "oc_title_refresh").length).toBe(1);
  await ctx.cleanup();
});

test("the tool refreshes the scope from the latest user request", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s1", stamped("active: old scope", "active"));
  ctx.seedContext("s1", [
    { type: "user", text: "New Scope Now", time: { created: 2 } },
    { type: "assistant", text: "working", time: { created: 1 } },
  ]);
  const tool = mount(ctx);
  const out = payload(await call(tool, {}, "s1"));
  await ctx.flush();
  expect(out.ok).toBe(true);
  expect(updates(ctx, "s1").at(-1).title).toBe("active: new scope now");
  await ctx.cleanup();
});

test("an explicit scope wins over the message reader", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s2", stamped("parked: old scope", "parked"));
  const tool = mount(ctx);
  const out = payload(await call(tool, { scope: "Explicit Scope" }, "s2"));
  await ctx.flush();
  expect(out.ok).toBe(true);
  expect(updates(ctx, "s2").at(-1).title).toBe("parked: explicit scope");
  await ctx.cleanup();
});

test("a tool-only latest user message refreshes nothing", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s3", stamped("active: old scope", "active"));
  ctx.seedContext("s3", [{ type: "user", text: "", tools: [{ name: "shell" }], time: { created: 1 } }]);
  const tool = mount(ctx);
  const out = payload(await call(tool, {}, "s3"));
  await ctx.flush();
  expect(out.ok).toBe(false);
  expect(updates(ctx, "s3").length).toBe(0);
  await ctx.cleanup();
});

test("a tool-only session can still be refreshed with an explicit scope", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s5", stamped("active: old scope", "active"));
  ctx.seedContext("s5", [{ type: "user", text: "", tools: [{ name: "shell" }], time: { created: 1 } }]);
  const tool = mount(ctx);
  const out = payload(await call(tool, { scope: "Synthetic Scope" }, "s5"));
  await ctx.flush();
  expect(out.ok).toBe(true);
  expect(updates(ctx, "s5").at(-1).title).toBe("active: synthetic scope");
  await ctx.cleanup();
});

test("a closed session is never refreshed through the tool", async () => {
  const ctx = createFakeCtx();
  ctx.seed("s4", stamped("closed: old scope", "closed"));
  const tool = mount(ctx);
  const out = payload(await call(tool, { scope: "New Scope" }, "s4"));
  await ctx.flush();
  expect(out.ok).toBe(false);
  expect(updates(ctx, "s4").length).toBe(0);
  await ctx.cleanup();
});

test("the tool refuses a call with no session id", async () => {
  const ctx = createFakeCtx();
  const tool = mount(ctx);
  const out = payload(await call(tool, { scope: "New Scope" }, undefined));
  expect(out.ok).toBe(false);
  await ctx.cleanup();
});

test("the tool passes its cancellation signal to the session context reader", async () => {
  const ctx = createFakeCtx();
  ctx.seed("sig", stamped("active: old scope", "active"));
  ctx.seedContext("sig", [{ type: "user", text: "New Scope", time: { created: 1 } }]);
  const calls = [];
  const orig = ctx.session.context.bind(ctx.session);
  ctx.session.context = (input, options) => { calls.push({ input, options }); return orig(input, options); };
  const tool = mount(ctx);
  const controller = new AbortController();
  const out = payload(await call(tool, {}, "sig", controller.signal));
  await ctx.flush();
  expect(out.ok).toBe(true);
  expect(calls.length).toBe(1);
  expect(calls[0].input).toEqual({ sessionID: "sig" });
  expect(calls[0].options?.signal).toBe(controller.signal);
  await ctx.cleanup();
});

test("an aborted tool call cancels before reading a scope or writing a title", async () => {
  const ctx = createFakeCtx();
  ctx.seed("cancel", stamped("active: old scope", "active"));
  ctx.seedContext("cancel", [{ type: "user", text: "New Scope", time: { created: 1 } }]);
  let reads = 0;
  const orig = ctx.session.context.bind(ctx.session);
  ctx.session.context = (...args) => { reads++; return orig(...args); };
  const tool = mount(ctx);
  const controller = new AbortController();
  controller.abort();
  expect(payload(await call(tool, {}, "cancel", controller.signal))).toEqual({ ok: false, reason: "cancelled" });
  expect(payload(await call(tool, { scope: "Explicit" }, "cancel", controller.signal)).ok).toBe(false);
  await ctx.flush();
  expect(reads).toBe(0);
  expect(updates(ctx, "cancel").length).toBe(0);
  await ctx.cleanup();
});
