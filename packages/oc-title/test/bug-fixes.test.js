// Regressions for confirmed bugs B1, B2, B4, B5, B6 and B7.
// Each test reproduces the exact condition that produced the wrong title.

import { expect, test } from "bun:test";
import plugin from "../index.js";
import { createWriter } from "../write.js";
import { normalizeTitle } from "../title.js";
import { createFakeCtx, event } from "./fake-ctx.js";

function mount(ctx) {
  ctx.attachCleanup(plugin.setup(ctx));
  return ctx;
}

const lastFor = (ctx, sessionID) =>
  ctx.updates.filter((u) => u.sessionID === sessionID).at(-1)?.title;

// B1: a compaction event is not a state change.
test("B1: session.compaction.started leaves an unstamped parked title alone", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b1", { title: "parked: my scope", time: { busy: 10, idle: 5 } });
  mount(ctx);
  await ctx.flush();
  ctx.updates.length = 0;
  ctx.push(event("session.compaction.started", { id: "b1", seq: 1 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  await ctx.cleanup();
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("b1").title).toBe("parked: my scope");
});

// B2: a whole-title state word is a marker, not body text.
test("B2: a bare closed title never reopens as active: closed", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b2", { title: "closed", time: { busy: 10, idle: 5 } });
  const writer = createWriter(ctx, {});
  await writer.enqueue("b2", "active", 1);
  expect(ctx.record("b2").title).toBe("closed");
  expect(ctx.record("b2").metadata["oc-title"].state).toBe("closed");
  expect(ctx.updates.every((u) => u.title === undefined)).toBe(true);
});

test("B2: a bare parked title keeps its exact text when its state is confirmed", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b2p", { title: "parked", time: { busy: 10, idle: 5 } });
  const writer = createWriter(ctx, {});
  await writer.enqueue("b2p", "parked", 1);
  expect(ctx.record("b2p").title).toBe("parked");
  expect(ctx.record("b2p").metadata["oc-title"].state).toBe("parked");
});

// B4: a repeated created event is not a lifecycle state change.
test("B4: a duplicate session.created does not reactivate a stamped parked session", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b4", {
    title: "parked: my scope",
    metadata: { "oc-title": { state: "parked", at: 1 } },
  });
  mount(ctx);
  await ctx.flush();
  ctx.updates.length = 0;
  ctx.push(event("session.created", { id: "b4", seq: 1 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  await ctx.cleanup();
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("b4").title).toBe("parked: my scope");
});

test("B4: the writer guards created against a stamped parked session", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b4w", {
    title: "parked: my scope",
    metadata: { "oc-title": { state: "parked", at: 1 } },
  });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("b4w", "active", 1, "session.created")).not.toBe("wrote");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("b4w").title).toBe("parked: my scope");
});

// B5: the applied-seq watermark must survive a writer reload.
test("B5: a stale seq is dropped after a writer reload", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b5", { title: "fresh" });
  const first = createWriter(ctx, {});
  expect(await first.enqueue("b5", "active", 10)).toBe("wrote");
  expect(ctx.record("b5").metadata["oc-title"].seq).toBe(10);

  const reloaded = createWriter(ctx, {});
  expect(await reloaded.enqueue("b5", "parked", 1)).toBe("stale seq 1");
  expect(ctx.updates.filter((u) => u.sessionID === "b5").length).toBe(1);
  expect(ctx.record("b5").title).toBe("active: fresh");
});

// B6: a failed host update must not consume its seq.
test("B6: a failed host update leaves the event retryable at the same seq", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b6", { title: "fresh" });
  const writer = createWriter(ctx, {});
  const origUpdate = ctx.session.update.bind(ctx.session);
  let attempts = 0;
  ctx.session.update = async (args, opts) => {
    attempts++;
    if (attempts === 1) throw new Error("host update failed");
    return origUpdate(args, opts);
  };
  expect(await writer.enqueue("b6", "active", 1)).toBe("failed");
  expect(ctx.record("b6").title).toBe("fresh");
  expect(await writer.enqueue("b6", "parked", 0)).toBe("wrote");
  expect(attempts).toBe(2);
  expect(ctx.record("b6").title).toBe("parked: fresh");
});

// B7: invalid config must not disable the cap or emit an empty body.
test("B7: invalid maxLength and blank fallbackTitle fall back to safe values", () => {
  expect(normalizeTitle("abcdef", "active", { maxLength: -1 })).toBe("active: abcdef");
  expect(normalizeTitle("a".repeat(300), "active", { maxLength: -1 })).toBe(
    "active: " + "a".repeat(200),
  );
  expect(normalizeTitle("abcdef", "active", { maxLength: 2.5 })).toBe("active: abcdef");
  expect(normalizeTitle("", "closed", { fallbackTitle: "" })).toBe("closed: untitled session");
  expect(normalizeTitle("   ", "active", { fallbackTitle: "" })).toBe("active: untitled session");
});

test("B7 config: invalid plugin options still write a non-empty title", async () => {
  const ctx = createFakeCtx({ maxLength: -1, fallbackTitle: "" });
  mount(ctx);
  await ctx.waitFor(() => ctx.listCalls.length > 0);
  await ctx.flush();
  ctx.updates.length = 0;
  ctx.seed("b7", { title: "" });
  ctx.push(event("session.created", { id: "b7", seq: 1 }));
  await ctx.waitFor(() => ctx.consumed >= 1);
  await ctx.flush();
  await ctx.cleanup();
  expect(lastFor(ctx, "b7")).toBe("active: untitled session");
});
