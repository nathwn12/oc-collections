
import { describe, expect, test } from "bun:test";
import { createRenderEffect, createRoot, createSignal } from "solid-js/dist/solid.js";
import { startTicker, TICKER_KEY, type TickerHost } from "../src/tui/ticker.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("timed out after " + timeoutMs + "ms waiting for " + label);
    await sleep(5);
  }
}

async function waitIntervals(count: number, intervalMs = 5): Promise<void> {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, intervalMs);
  try { await waitFor(() => ticks >= count, count + " witness intervals"); } finally { clearInterval(timer); }
}

function fakeHost(initialFrame = 0) {
  const state = { frame: initialFrame };
  const seen: { keys: string[]; writes: number } = { keys: [], writes: 0 };
  const host: TickerHost = {
    storage: {
      memory: (key: string, options: { readonly initial: { frame: number } }) => {
        seen.keys.push(key);
        state.frame = options.initial.frame;
        return [
          state,
          (mutation: (draft: { frame: number }) => void) => {
            seen.writes += 1;
            mutation(state);
          },
        ];
      },
    },
  };
  return { host, state, seen };
}

function reactiveHost(): TickerHost {
  const [state, setState] = createSignal({ frame: 0 });
  return {
    storage: {
      memory: () => {
        const store = {
          get frame() {
            return state().frame;
          },
        };
        const update = (mutation: (draft: { frame: number }) => void) =>
          setState((previous) => {
            const next = { ...previous };
            mutation(next);
            return next;
          });
        return [store, update];
      },
    },
  };
}

describe("flight deck ticker", () => {
  test("a tick re-runs a real reactive reader of the host store", async () => {
    const ticker = startTicker(reactiveHost(), 5);
    expect(ticker).toBeDefined();

    let reads = 0;
    let lastSeen = -1;
    await createRoot(async (dispose) => {
      createRenderEffect(() => {
        reads += 1;
        lastSeen = ticker!.frame;
      });
      await waitFor(() => reads >= 3 && lastSeen >= 2, "three reactive reads");
      dispose();
    });

    expect(reads).toBeGreaterThanOrEqual(3);
    expect(lastSeen).toBeGreaterThanOrEqual(2);
    ticker?.dispose();
  });

  test("dispose stops waking that reader", async () => {
    const ticker = startTicker(reactiveHost(), 5);
    let reads = 0;
    await createRoot(async (dispose) => {
      createRenderEffect(() => {
        reads += 1;
        void ticker?.frame;
      });
      await waitFor(() => reads >= 3, "reactive reads before dispose");
      ticker?.dispose();
      const settled = reads;
      await waitIntervals(4, 5);
      expect(reads).toBe(settled);
      dispose();
    });
  });

  test("advances the host store on a schedule and stops on dispose", async () => {
    const { host, state, seen } = fakeHost();

    const ticker = startTicker(host, 5);
    expect(ticker).toBeDefined();
    expect(ticker?.frame).toBe(0);
    expect(seen.keys).toEqual([TICKER_KEY]);

    await waitFor(() => (ticker?.frame ?? 0) > 0, "ticker frame to advance");
    const running = ticker!.frame;
    expect(running).toBeGreaterThan(0);
    expect(state.frame).toBe(running);

    ticker?.dispose();
    const frozen = ticker!.frame;
    await waitIntervals(4, 5);
    expect(ticker?.frame).toBe(frozen);
    expect(state.frame).toBe(frozen);
  });

  test("reports whatever the host store currently holds", () => {
    const { host, state } = fakeHost();
    const ticker = startTicker(host, 5);

    state.frame = 7;
    expect(ticker?.frame).toBe(7);
    state.frame = 0;
    expect(ticker?.frame).toBe(0);
    ticker?.dispose();
  });

  test("normalises a corrupt frame instead of rendering NaN or undefined", () => {
    const { host, state } = fakeHost();
    const ticker = startTicker(host, 5);

    for (const value of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      state.frame = value as number;
      expect(ticker?.frame).toBe(0);
    }
    state.frame = 2.7;
    expect(ticker?.frame).toBe(2);
    delete (state as { frame?: number }).frame;
    expect(ticker?.frame).toBe(0);
    ticker?.dispose();
  });

  test("is opt-out, and opts out cleanly", () => {
    const { host, seen } = fakeHost();
    for (const interval of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(startTicker(host, interval)).toBeUndefined();
    }
    expect(seen.keys).toEqual([]);
  });

  test("degrades to no ticker rather than breaking the TUI", () => {
    expect(startTicker(undefined, 100)).toBeUndefined();
    expect(startTicker({}, 100)).toBeUndefined();
    expect(startTicker({ storage: {} } as TickerHost, 100)).toBeUndefined();
    expect(
      startTicker(
        {
          storage: {
            memory: () => {
              throw new Error("no store for you");
            },
          },
        } as TickerHost,
        100,
      ),
    ).toBeUndefined();
  });

  test("treats a malformed host store as no store", () => {
    for (const returned of [undefined, {}, "nonsense", [undefined], [{ frame: 0 }], [{ frame: 0 }, null], [null, () => {}]]) {
      const host = { storage: { memory: () => returned } } as TickerHost;
      expect(startTicker(host, 100)).toBeUndefined();
    }
  });

  test("stops itself rather than raising on every tick when the store fails", async () => {
    let calls = 0;
    const host: TickerHost = {
      storage: {
        memory: () => {
          const store = { frame: 0 };
          return [
            store,
            () => {
              calls += 1;
              throw new Error("store closed");
            },
          ];
        },
      },
    };

    const ticker = startTicker(host, 5);
    expect(ticker).toBeDefined();
    await waitFor(() => calls >= 1, "failing store tick");
    await waitIntervals(4, 5);

    expect(calls).toBe(1);
    expect(ticker?.frame).toBe(0);
    ticker?.dispose();
  });

  test("keeps its store key namespaced to this plugin", () => {
    expect(TICKER_KEY).toBe("flight-deck.frame");
  });

  test("backs the store write off while nothing is running", async () => {
    const idle = fakeHost();
    const idleTicker = startTicker(idle.host, 5, () => false);
    expect(idleTicker).toBeDefined();
    await waitIntervals(6, 5);
    expect(idle.seen.writes).toBe(0);
    idleTicker?.dispose();

    const busy = fakeHost();
    const busyTicker = startTicker(busy.host, 5, () => true);
    expect(busyTicker).toBeDefined();
    await waitFor(() => busy.seen.writes >= 5, "five busy writes", 2_000);
    expect(busy.seen.writes).toBeGreaterThanOrEqual(5);

    busyTicker?.dispose();
    const frozen = busy.seen.writes;
    await waitIntervals(4, 5);
    expect(busy.seen.writes).toBe(frozen);
  });
});
