import { expect, test } from "bun:test";
import { createWriter } from "../write.js";
import { createFakeCtx } from "./fake-ctx.js";

const stamped = (title, state = "active", extra = {}) => ({
  ...extra,
  title,
  metadata: { "oc-title": { state, at: 1 }, ...(extra.metadata || {}) },
});

test("one stamp on a leading-whitespace, stacked-prefix title is canonical and does not stack", async () => {
  const ctx = createFakeCtx();
  ctx.seed("a", stamped("  closed: active: x", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.stamp("a", "closed")).toBe("stamped");
  expect(ctx.updates.filter((u) => u.sessionID === "a").length).toBe(1);
  expect(ctx.record("a").title).toBe("closed: x");
  expect(/^closed:\s*/i.test(ctx.record("a").title)).toBe(true);
  expect(await writer.stamp("a", "closed")).toBe("unchanged");
  expect(ctx.updates.filter((u) => u.sessionID === "a").length).toBe(1);
  await ctx.cleanup();
});

test("one stamp normalizes the body after the last prefix under the no-caps invariant", async () => {
  const ctx = createFakeCtx();
  ctx.seed("b", stamped("  closed: active:  my  custom  name  ", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.stamp("b", "closed")).toBe("stamped");
  expect(ctx.record("b").title).toBe("closed: my custom name");
  expect(ctx.record("b").title.endsWith(" ")).toBe(false);
  await ctx.cleanup();
});

test("a lifecycle event after a byte-preserved stamp writes no title and no body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("c", stamped("closed:  my  custom  name  ", "closed", { metadata: { keep: "me" } }));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("c", "active", 1)).toBe("unchanged");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("c").title).toBe("closed:  my  custom  name  ");
  expect(ctx.record("c").metadata.keep).toBe("me");
  await ctx.cleanup();
});

test("a lifecycle state change after a stamp rewrites the prefix and normalizes the body", async () => {
  const ctx = createFakeCtx();
  ctx.seed("d", stamped("active:  my  custom  name  ", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("d", "parked", 1)).toBe("wrote");
  expect(ctx.record("d").title).toBe("parked: my custom name");
  await ctx.cleanup();
});

test("a manual rename keeps its body byte-for-byte under lifecycle events", async () => {
  const ctx = createFakeCtx();
  ctx.seed("e", stamped("active: My Custom Name", "active", { metadata: { keep: "me" } }));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("e", "parked", 1)).toBe("manual rename");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("e").title).toBe("active: My Custom Name");
  expect(ctx.record("e").metadata.keep).toBe("me");
  await ctx.cleanup();
});

test("closed stays final after a stamp through ordinary lifecycle events", async () => {
  const ctx = createFakeCtx();
  ctx.seed("f", stamped("closed: sample title", "closed"));
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("f", "active", 1)).not.toBe("wrote");
  expect(ctx.updates.length).toBe(0);
  expect(ctx.record("f").title).toBe("closed: sample title");
  expect(ctx.record("f").metadata["oc-title"].state).toBe("closed");
  await ctx.cleanup();
});

test("a first-time lifecycle stamp still normalizes", async () => {
  const ctx = createFakeCtx();
  ctx.seed("g", { title: "  Fix The Board  " });
  const writer = createWriter(ctx, {});
  expect(await writer.enqueue("g", "active", 1)).toBe("wrote");
  expect(ctx.record("g").title).toBe("active: fix the board");
  await ctx.cleanup();
});

test("refresh remains the deliberate body writer after a byte-preserved stamp", async () => {
  const ctx = createFakeCtx();
  ctx.seed("h", stamped("active:  my  custom  name  ", "active"));
  const writer = createWriter(ctx, {});
  expect(await writer.refresh("h", "New Scope")).toBe("refreshed");
  expect(ctx.record("h").title).toBe("active: new scope");
  await ctx.cleanup();
});
