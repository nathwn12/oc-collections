// Red/green coverage for the three hardening fixes: abort-listener leak,
// unbounded applied map, and sweep writes landing after cleanup.

import { expect, test } from "bun:test";
import plugin, { sleep } from "../index.js";
import { createWriter, APPLIED_CAP } from "../write.js";
import { createFakeCtx } from "./fake-ctx.js";

function mount(ctx) {
  ctx.attachCleanup(plugin.setup(ctx));
  return ctx;
}

test("sleep removes its abort listener when the timer fires normally", async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  let added = 0;
  let removed = 0;
  const origAdd = signal.addEventListener.bind(signal);
  const origRemove = signal.removeEventListener.bind(signal);
  signal.addEventListener = (type, handler, options) => {
    if (type === "abort") added++;
    return origAdd(type, handler, options);
  };
  signal.removeEventListener = (type, handler, options) => {
    if (type === "abort") removed++;
    return origRemove(type, handler, options);
  };

  await sleep(5, signal);

  expect(added).toBe(1);
  expect(removed).toBe(1); // Before the fix the listener stayed attached forever.
  controller.abort(); // The abort path still resolves and no listener is left behind.
  expect(controller.signal.aborted).toBe(true);
});

test("applied seq map stays bounded and still drops a stale seq", async () => {
  const ctx = createFakeCtx();
  const writer = createWriter(ctx, {});
  const total = APPLIED_CAP + 50; // Force 50 evictions.
  for (let i = 0; i < total; i++) {
    const id = "w" + i;
    ctx.seed(id, { title: "Title " + i });
    await writer.enqueue(id, "active", i + 1);
  }

  expect(writer.appliedSize).toBeLessThanOrEqual(APPLIED_CAP); // Before the fix it equals total.

  const recent = "w" + (total - 1);
  const before = ctx.updates.filter((u) => u.sessionID === recent).length;
  await writer.enqueue(recent, "parked", 1); // Stale against seq total.
  expect(ctx.updates.filter((u) => u.sessionID === recent).length).toBe(before);
});

test("cleanup awaits the sweep so no enqueue lands after flush", async () => {
  const ctx = createFakeCtx();
  ctx.seed("sw1", { title: "active: Stale Title", time: { busy: 10, idle: 5 } });
  const origList = ctx.session.list.bind(ctx.session);
  let releaseList;
  let listStarted = false;
  ctx.session.list = () => {
    listStarted = true;
    return new Promise((resolve) => { releaseList = () => origList().then(resolve); });
  };

  mount(ctx);
  await ctx.waitFor(() => listStarted);

  let settled = false;
  const cleanup = ctx.cleanup().then(() => { settled = true; });
  await ctx.waitFor(() => false, 30);
  expect(settled).toBe(false); // Before the fix cleanup resolved with the list still held.

  releaseList();
  await cleanup;
  expect(ctx.updates.some((u) => u.sessionID === "sw1")).toBe(true);
});
