import { expect, test } from "bun:test";
import plugin from "../index.js";
import { createWriter } from "../write.js";
import { stampPrefix } from "../title.js";
import { LifecycleRpc, LIFECYCLE_METHOD, LIFECYCLE_RPC_ID, callerSessionID, makeLifecycleHandler } from "../rpc.js";
import { createFakeCtx } from "./fake-ctx.js";

const stamped = (title, state = "active", extra = {}) => ({
  ...extra,
  title,
  metadata: { "oc-title": { state, at: 1 }, ...(extra.metadata || {}) },
});

const ctxFor = (id, record) => {
  const ctx = createFakeCtx();
  ctx.seed(id, record);
  return ctx;
};
const call = async (ctx, id, input) => {
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  return handler[LIFECYCLE_METHOD](input, {
    signal: new AbortController().signal,
    error: (type, message, data) => ({ type, message, data }),
    sessionID: id,
  });
};

test("stampPrefix replaces every leading prefix and normalizes the body under the no-caps invariant", () => {
  expect(stampPrefix("active: Sample Title  ", "closed")).toBe("closed: sample title");
  expect(stampPrefix("closed: active: x", "closed")).toBe("closed: x");
  expect(stampPrefix("sample", "parked")).toBe("parked: sample");
  expect(stampPrefix("sample", "bogus")).toBeNull();
});

test("the RPC stamps the closed prefix, moves only the plugin-owned state and returns a soft hint", async () => {
  const ctx = ctxFor("a", stamped("active: sample title", "active", { metadata: { keep: "me" } }));
  const out = await call(ctx, "a", { session: "a", state: "closed" });
  expect(out).toEqual({ ok: true, sessionID: "a", state: "closed", prefixOwner: "oc-title" });
  expect(ctx.record("a").title).toBe("closed: sample title");
  expect(ctx.record("a").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("a").metadata.keep).toBe("me");
  expect(ctx.record("a").title.includes("prefixOwner")).toBe(false);
  await ctx.cleanup();
});

test("repeats and stacked prefixes never stack", async () => {
  const ctx = ctxFor("b", stamped("closed: active: sample title", "closed"));
  const first = await call(ctx, "b", { session: "b", state: "closed" });
  const second = await call(ctx, "b", { session: "b", state: "closed" });
  expect(first.ok).toBe(true);
  expect(second.ok).toBe(true);
  expect(ctx.record("b").title).toBe("closed: sample title");
  expect(ctx.updates.filter((u) => u.sessionID === "b").length).toBe(1);
  await ctx.cleanup();
});

test("an unstamped session is refused", async () => {
  const ctx = ctxFor("c", { title: "active: never stamped" });
  const out = await call(ctx, "c", { session: "c", state: "closed" });
  expect(out.type).toBe("not_stamped");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("c").title).toBe("active: never stamped");
  await ctx.cleanup();
});

test("a manual rename is normalized under the no-caps invariant by a prefix stamp", async () => {
  const ctx = ctxFor("d", stamped("active: My Custom Name", "active", { metadata: { keep: "me" } }));
  const out = await call(ctx, "d", { session: "d", state: "closed" });
  expect(out.ok).toBe(true);
  expect(ctx.record("d").title).toBe("closed: my custom name");
  expect(ctx.record("d").metadata["oc-title"].state).toBe("closed");
  expect(ctx.record("d").metadata.keep).toBe("me");
  await ctx.cleanup();
});

test("after a stamp, closed is final for lifecycle events and refresh", async () => {
  const ctx = ctxFor("i", stamped("active: sample title"));
  expect((await call(ctx, "i", { session: "i", state: "closed" })).ok).toBe(true);
  expect(ctx.record("i").metadata["oc-title"].state).toBe("closed");
  ctx.updates.length = 0;
  expect((await call(ctx, "i", { session: "i", state: "active" })).type).toBe("invalid_state");
  expect(await createWriter(ctx, {}).refresh("i", "Another Scope")).not.toBe("refreshed");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("i").title).toBe("closed: sample title");
  await ctx.cleanup();
});

test("callerSessionID reads the caller identity the fail-closed checks require", () => {
  expect(callerSessionID({ sessionID: "s1" })).toBe("s1");
  expect(callerSessionID({ caller: { sessionID: "s2" } })).toBe("s2");
  expect(callerSessionID({ location: { session: { id: "s3" } } })).toBe("s3");
  expect(callerSessionID({})).toBeNull();
  expect(callerSessionID({ sessionID: 7 })).toBeNull();
});

test("session-close seal shape: caller-less closed stamps closed with undefined context", async () => {
  const ctx = ctxFor("s", stamped("active: sample title", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "s", state: "closed" }, undefined);
  expect(out).toEqual({ ok: true, sessionID: "s", state: "closed", prefixOwner: "oc-title" });
  expect(ctx.record("s").title).toBe("closed: sample title");
  expect(ctx.record("s").metadata["oc-title"].state).toBe("closed");
  await ctx.cleanup();
});

test("session-close seal shape: caller-less closed stamps closed with empty context", async () => {
  const ctx = ctxFor("s", stamped("active: sample title", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "s", state: "closed" }, {});
  expect(out).toEqual({ ok: true, sessionID: "s", state: "closed", prefixOwner: "oc-title" });
  expect(ctx.record("s").title).toBe("closed: sample title");
  expect(ctx.record("s").metadata["oc-title"].state).toBe("closed");
  await ctx.cleanup();
});

test("session-close seal shape: mismatched caller is forbidden for closed with no writes", async () => {
  const ctx = ctxFor("s", stamped("active: sample title", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "s", state: "closed" }, { sessionID: "other" });
  expect(out.type).toBe("forbidden");
  expect((await handler[LIFECYCLE_METHOD]({ session: "s", state: "active" }, { sessionID: "other" })).type).toBe("forbidden");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("s").title).toBe("active: sample title");
  expect(ctx.record("s").metadata["oc-title"].state).toBe("active");
  await ctx.cleanup();
});

test("session-close seal shape: caller-less active is refused with no writes", async () => {
  const ctx = ctxFor("s", stamped("active: sample title", "active"));
  const handler = makeLifecycleHandler(createWriter(ctx, {}));
  const out = await handler[LIFECYCLE_METHOD]({ session: "s", state: "active" }, undefined);
  expect(out.type).toBe("forbidden");
  expect((await handler[LIFECYCLE_METHOD]({ session: "s", state: "parked" }, {})).type).toBe("forbidden");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("s").title).toBe("active: sample title");
  expect(ctx.record("s").metadata["oc-title"].state).toBe("active");
  await ctx.cleanup();
});

test("closed is final and a child keeps its bare title", async () => {
  const closed = ctxFor("f", stamped("closed: sample title", "closed"));
  expect((await call(closed, "f", { session: "f", state: "active" })).type).toBe("invalid_state");
  expect(closed.updates.length).toBe(0);
  const child = ctxFor("g", stamped("sample title", "active", { parentID: "p" }));
  expect((await call(child, "g", { session: "g", state: "closed" })).type).toBe("child_prefix");
  expect(child.updates.length).toBe(0);
  await Promise.all([closed.cleanup(), child.cleanup()]);
});

test("setup registers the lifecycle RPC with the definition and a live handler", async () => {
  const ctx = createFakeCtx();
  ctx.seed("h", stamped("active: sample title"));
  let registered = null;
  let disposed = 0;
  ctx.rpc = {
    register(definition, handlers) {
      registered = { definition, handlers };
      return { dispose() { disposed++; } };
    },
  };
  const cleanup = plugin.setup(ctx);
  await ctx.waitFor(() => registered !== null);
  expect(LifecycleRpc.id).toBe(LIFECYCLE_RPC_ID);
  expect(registered.definition).toBe(LifecycleRpc);
  expect(typeof registered.handlers[LIFECYCLE_METHOD]).toBe("function");
  const out = await registered.handlers[LIFECYCLE_METHOD]({ session: "h", state: "closed" }, {
    signal: new AbortController().signal,
    error: (type, message, data) => ({ type, message, data }),
    sessionID: "h",
  });
  expect(out.ok).toBe(true);
  expect(ctx.record("h").title).toBe("closed: sample title");
  await cleanup();
  expect(disposed).toBe(1);
});

test("cleanup disposes an RPC registration that resolves after cleanup starts", async () => {
  const ctx = createFakeCtx();
  let resolveRegister;
  let disposed = 0;
  ctx.rpc = {
    register() {
      return new Promise((resolve) => { resolveRegister = resolve; });
    },
  };
  const cleanup = plugin.setup(ctx);
  await ctx.waitFor(() => typeof resolveRegister === "function");
  const cleaning = cleanup();
  resolveRegister({ dispose() { disposed++; } });
  await cleaning;
  expect(disposed).toBe(1);
});
