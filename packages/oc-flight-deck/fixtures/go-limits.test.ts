import { describe, expect, test } from "bun:test";

import { startGoBridge, type GoDeps } from "../src/tui/go.js";
import { goTone, normalizeGoUsage } from "../src/tui/go-usage.js";

const tick = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 25));
};

function bridgeWith(client: unknown, deps?: GoDeps) {
  const store: { value: unknown; reason: unknown } = { value: null, reason: null };
  const storage = {
    memory: () => {
      const update = (mutate: (draft: typeof store) => void): void => mutate(store);
      return [store, update];
    },
  };
  const bridge = startGoBridge({ storage, client } as never, deps, 60_000);
  if (bridge === undefined) throw new Error("bridge undefined");
  return { bridge, store };
}

function experimentalClient(payload: unknown) {
  return {
    experimental: {
      usage: {
        limits: async () => payload,
      },
    },
  };
}

describe("normalizeGoUsage", () => {
  test("limited meter maps to status limited, ratio from percent unchanged", () => {
    const usage = normalizeGoUsage({
      usage: { rolling: { percent: 20, limited: true, status: "ok" } },
    });
    expect(usage?.windows).toHaveLength(1);
    expect(usage?.windows[0]?.id).toBe("5h");
    expect(usage?.windows[0]?.status).toBe("limited");
    expect(usage?.windows[0]?.ratio).toBeCloseTo(0.2);
    expect(goTone(usage!.windows[0]!)).toBe("error");
  });

  test("resetsAt in seconds is scaled to ms, ms values unchanged", () => {
    const seconds = 1893456000;
    const fromSeconds = normalizeGoUsage({
      usage: { rolling: { percent: 1, resetsAt: seconds } },
    });
    expect(fromSeconds?.windows[0]?.resetAtMs).toBe(seconds * 1000);
    const ms = 1893456000000;
    const fromMs = normalizeGoUsage({
      usage: { rolling: { percent: 1, resetsAt: ms } },
    });
    expect(fromMs?.windows[0]?.resetAtMs).toBe(ms);
  });
});

describe("experimental limits bridge", () => {
  test("unwraps payload.data.go envelope, never the envelope itself", async () => {
    let fetchCalls = 0;
    const client = experimentalClient({
      data: {
        go: {
          usage: { rolling: { percent: 42, status: "ok" } },
          workspace: { id: "must-not-render" },
          budgets: [{ id: "dropped" }],
        },
        other: { usage: { rolling: { percent: 99 } } },
      },
    });
    const { bridge } = bridgeWith(client, {
      key: () => "unused-key",
      fetchJson: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run");
      },
    });
    await tick();
    expect(bridge.usage?.windows[0]?.ratio).toBeCloseTo(0.42);
    expect(fetchCalls).toBe(0);
    bridge.dispose();
  });

  test("live bare go shape normalizes without usage wrapper", async () => {
    let fetchCalls = 0;
    const client = experimentalClient({
      data: {
        go: {
          rolling: { percent: 0, limited: false, resetsAt: 1797020557000 },
          weekly: { percent: 91, limited: false, resetsAt: 1797206400000 },
          monthly: { percent: 95, limited: false, resetsAt: 1798880557000 },
        },
        workspace: { id: "must-not-render" },
        budgets: [{ id: "dropped" }],
      },
    });
    const { bridge } = bridgeWith(client, {
      key: () => "unused-key",
      fetchJson: async () => {
        fetchCalls += 1;
        throw new Error("fetch must not run");
      },
    });
    await tick();
    expect(bridge.reason).toBeUndefined();
    expect(bridge.usage?.windows.map((window) => window.id)).toEqual(["5h", "1w", "1m"]);
    expect(bridge.usage?.windows[0]?.ratio).toBeCloseTo(0);
    expect(bridge.usage?.windows[1]?.ratio).toBeCloseTo(0.91);
    expect(bridge.usage?.windows[2]?.ratio).toBeCloseTo(0.95);
    expect(fetchCalls).toBe(0);
    bridge.dispose();
  });

  test("experimental precedence over key path", async () => {
    let fetchCalls = 0;
    const client = experimentalClient({
      data: { go: { usage: { weekly: { percent: 7, status: "ok" } } } },
    });
    const { bridge } = bridgeWith(client, {
      key: () => "key-that-must-not-be-used",
      fetchJson: async () => {
        fetchCalls += 1;
        return { usage: { weekly: { percent: 88 } } };
      },
    });
    await tick();
    expect(bridge.usage?.windows[0]?.id).toBe("1w");
    expect(bridge.usage?.windows[0]?.ratio).toBeCloseTo(0.07);
    expect(fetchCalls).toBe(0);
    bridge.dispose();
  });

  test("data null yields no-go and does not fall back to key", async () => {
    let fetchCalls = 0;
    const client = experimentalClient({ data: null });
    const { bridge } = bridgeWith(client, {
      key: () => "some-key",
      fetchJson: async () => {
        fetchCalls += 1;
        return { usage: { rolling: { percent: 5 } } };
      },
    });
    await tick();
    expect(bridge.usage).toBeUndefined();
    expect(bridge.reason).toBe("no-go");
    expect(fetchCalls).toBe(0);
    bridge.dispose();
  });

  test("go absent yields no-go", async () => {
    const client = experimentalClient({ data: { zen: { usage: { rolling: { percent: 1 } } } } });
    const { bridge } = bridgeWith(client, {
      key: () => "some-key",
      fetchJson: async () => ({ usage: { rolling: { percent: 1 } } }),
    });
    await tick();
    expect(bridge.usage).toBeUndefined();
    expect(bridge.reason).toBe("no-go");
    bridge.dispose();
  });

  test("go object yielding zero windows yields parse", async () => {
    const client = experimentalClient({ data: { go: { usage: { rolling: { status: "ok" } } } } });
    const { bridge } = bridgeWith(client);
    await tick();
    expect(bridge.usage).toBeUndefined();
    expect(bridge.reason).toBe("parse");
    bridge.dispose();
  });

  test("fallback key path when experimental missing", async () => {
    let seenUrl = "";
    const { bridge } = bridgeWith(
      {},
      {
        key: () => "fallback-key",
        fetchJson: async (url) => {
          seenUrl = url;
          return { usage: { rolling: { percent: 10, status: "ok" } } };
        },
      },
    );
    await tick();
    expect(seenUrl).toBe("https://opencode.ai/zen/go/v1/usage");
    expect(bridge.usage?.windows[0]?.ratio).toBeCloseTo(0.1);
    bridge.dispose();
  });

  test("fallback key path when experimental throws", async () => {
    const client = {
      experimental: {
        usage: {
          limits: async (): Promise<unknown> => {
            throw new Error("boom");
          },
        },
      },
    };
    const { bridge } = bridgeWith(client, {
      key: () => "fallback-key",
      fetchJson: async () => ({ usage: { rolling: { percent: 33, status: "ok" } } }),
    });
    await tick();
    expect(bridge.usage?.windows[0]?.ratio).toBeCloseTo(0.33);
    bridge.dispose();
  });
});
