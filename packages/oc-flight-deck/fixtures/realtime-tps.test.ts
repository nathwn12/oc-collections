import { describe, expect, test } from "bun:test";
import {
  createRealtimeTps,
  estimateDeltaTokens,
  RT_MAX_SESSIONS,
  RT_MAX_STEPS,
  RT_SAMPLE_WINDOW_MS,
  RT_STALE_MS,
} from "../src/tui/realtime-tps.js";
import { smoothTpsRate, tpsNeedsRepaint, TPS_EWMA_ALPHA } from "../src/tui/throughput.js";


type Handler = (event: unknown) => void;

interface Bus {
  readonly handlers: Map<string, Handler[]>;
  readonly released: number[];
}

function busContext(opts?: { now?: () => number; throwing?: boolean; failAt?: number }) {
  const bus: Bus = { handlers: new Map(), released: [] };
  let calls = 0;
  const context = {
    data: {
      on: (type: string, handler: Handler) => {
        if (opts?.throwing === true) throw new Error("no subscription surface");
        calls += 1;
        if (opts?.failAt === calls) throw new Error(`rejected subscription: ${type}`);
        const known = bus.handlers.get(type) ?? [];
        known.push(handler);
        bus.handlers.set(type, known);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          bus.released.push(1);
          const rest = (bus.handlers.get(type) ?? []).filter((entry) => entry !== handler);
          if (rest.length === 0) bus.handlers.delete(type);
          else bus.handlers.set(type, rest);
        };
      },
    },
  };
  return { context: context as unknown as Parameters<typeof createRealtimeTps>[0], bus };
}

function emit(bus: Bus, type: string, sessionID: string, delta: string, at: number) {
  for (const handler of bus.handlers.get(type) ?? []) {
    handler({ data: { sessionID, assistantMessageID: "msg_1", ordinal: 0, delta }, created: at });
  }
}

function clock(start = 1_000_000) {
  let at = start;
  return { now: () => at, advance: (ms: number) => { at += ms; } };
}

describe("the realtime estimate", () => {
  test("estimates tokens from raw delta bytes, zero for an empty delta", () => {
    expect(estimateDeltaTokens("")).toBe(0);
    expect(estimateDeltaTokens(" ")).toBe(1);
    expect(estimateDeltaTokens("abc")).toBe(1);
    expect(estimateDeltaTokens("abcde")).toBe(1);
    expect(estimateDeltaTokens(" abcde ")).toBe(2);
    expect(estimateDeltaTokens("abcdef")).toBe(2);
    expect(estimateDeltaTokens("x".repeat(500))).toBe(100);
    expect(estimateDeltaTokens("é".repeat(3))).toBe(2);
  });

  test("a session never seen reads zero, never a guess", () => {
    const time = clock();
    const { context } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    expect(tracker.active).toBe(true);
    expect(tracker.rate("ghost", ["ghost"])).toBe(0);
    tracker.dispose();
  });

  test("one fresh sample paints immediately: samples ARE deltas, there are no baselines to set", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    tracker.dispose();
  });

  test("reasoning deltas count alongside text deltas", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.reasoning.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    tracker.dispose();
  });

  test("deltas are additive and monotonic: no reset branch exists", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(200);
    tracker.dispose();
  });

  test("staleness reads zero with the smoother untouched", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    time.advance(RT_STALE_MS + 100);
    expect(tracker.rate("s", ["s"])).toBe(0);
    time.advance(RT_SAMPLE_WINDOW_MS);
    emit(bus, "session.text.delta", "s", "x".repeat(5000), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBeCloseTo(370, 10);
    tracker.dispose();
  });

  test("samples past the window prune away", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    time.advance(RT_SAMPLE_WINDOW_MS + 100);
    expect(tracker.rate("s", ["s"])).toBe(0);
    tracker.dispose();
  });

  test("family scope sums tokens over shared wall clock; session scope isolates", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "root", "x".repeat(500), time.now());
    emit(bus, "session.text.delta", "child", "x".repeat(500), time.now());
    time.advance(1_000);
    const session = tracker.rate("root-session", ["root"]);
    const family = tracker.rate("root-family", ["root", "child"]);
    expect(session).toBe(100);
    expect(family).toBeGreaterThan(session * 1.5);
    tracker.dispose();
  });

  test("a stale member contributes nothing to its family", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "root", "x".repeat(500), time.now());
    time.advance(RT_STALE_MS + 100);
    emit(bus, "session.text.delta", "child", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("root", ["root", "child"])).toBe(100);
    tracker.dispose();
  });

  test("the session map evicts instead of growing forever", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    expect(RT_MAX_SESSIONS).toBe(50);
    emit(bus, "session.text.delta", "first", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("first", ["first"])).toBe(100);
    for (let index = 0; index < RT_MAX_SESSIONS; index += 1) {
      emit(bus, "session.text.delta", `s${index}`, "x", time.now());
    }
    expect(tracker.rate("first", ["first"])).toBe(0);
    tracker.dispose();
  });

  test("the EWMA bends and the hysteresis holds through noise", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    time.advance(RT_SAMPLE_WINDOW_MS + 100);
    emit(bus, "session.text.delta", "s", "x".repeat(515), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    expect(tpsNeedsRepaint(100, smoothTpsRate(100, 103, TPS_EWMA_ALPHA))).toBe(false);
    time.advance(RT_SAMPLE_WINDOW_MS + 100);
    emit(bus, "session.text.delta", "s", "x".repeat(5000), time.now());
    time.advance(1_000);
    const bent = tracker.rate("s", ["s"]);
    expect(bent).toBeGreaterThan(100);
    expect(bent).toBeLessThan(500);
    tracker.dispose();
  });

  test("malformed events are skipped, never thrown on", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    for (const handler of bus.handlers.get("session.text.delta") ?? []) {
      expect(() => handler(undefined)).not.toThrow();
      expect(() => handler({})).not.toThrow();
      expect(() => handler({ data: { sessionID: "s" }, created: time.now() })).not.toThrow();
      expect(() => handler({ data: { delta: "x".repeat(10) }, created: time.now() })).not.toThrow();
      expect(() => handler({ data: { sessionID: "s", delta: 42 }, created: time.now() })).not.toThrow();
    }
    expect(tracker.rate("s", ["s"])).toBe(0);
    tracker.dispose();
  });

  test("no subscription surface degrades to a zero reader", () => {
    const missing = createRealtimeTps({} as unknown as Parameters<typeof createRealtimeTps>[0]);
    expect(missing.active).toBe(false);
    expect(missing.rate("s", ["s"])).toBe(0);
    expect(() => missing.dispose()).not.toThrow();

    const throwing = createRealtimeTps(busContext({ throwing: true }).context);
    expect(throwing.active).toBe(false);
    expect(throwing.rate("s", ["s"])).toBe(0);
    throwing.dispose();
  });

  test("disposal drops the subscriptions and stops the samples", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    expect(bus.handlers.get("session.text.delta")).toHaveLength(1);
    expect(bus.handlers.get("session.reasoning.delta")).toHaveLength(1);
    expect(bus.handlers.get("session.step.started")).toHaveLength(1);
    expect(bus.handlers.get("session.step.ended")).toHaveLength(1);
    expect(bus.handlers.get("session.step.failed")).toHaveLength(1);
    emit(bus, "session.text.delta", "s", "x".repeat(500), time.now());
    time.advance(1_000);
    expect(tracker.rate("s", ["s"])).toBe(100);
    tracker.dispose();
    expect(() => tracker.dispose()).not.toThrow();
    expect(bus.handlers.get("session.text.delta")).toBeUndefined();
    expect(bus.handlers.get("session.reasoning.delta")).toBeUndefined();
    expect(bus.released).toHaveLength(5);
    emit(bus, "session.text.delta", "s", "x".repeat(5000), time.now());
    expect(tracker.rate("s", ["s"])).toBe(0);
  });
});

describe("the time to first token", () => {
  const step = (bus: Bus, type: string, sessionID: string, messageID: string, extra: Record<string, unknown>, at: number) => {
    for (const handler of bus.handlers.get(type) ?? []) {
      handler({ data: { sessionID, assistantMessageID: messageID, ...extra }, created: at });
    }
  };
  const started = (bus: Bus, sessionID: string, messageID: string, startedAt: number, at = startedAt) => {
    step(bus, "session.step.started", sessionID, messageID, { started: startedAt }, at);
  };
  const delta = (bus: Bus, sessionID: string, messageID: string, at: number, text = "x".repeat(500)) => {
    for (const handler of bus.handlers.get("session.text.delta") ?? []) {
      handler({ data: { sessionID, assistantMessageID: messageID, ordinal: 0, delta: text }, created: at });
    }
  };
  const ended = (bus: Bus, sessionID: string, messageID: string, at: number) => {
    step(bus, "session.step.ended", sessionID, messageID, { finish: "stop" }, at);
  };

  test("a step's ttft appears once the step settles, never while it streams", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    expect(tracker.ttft(["s"])).toBeUndefined();
    started(bus, "s", "m1", 1_000);
    delta(bus, "s", "other", 2_200);
    expect(tracker.ttft(["s"])).toBeUndefined();
    delta(bus, "s", "m1", 2_200);
    expect(tracker.ttft(["s"])).toBeUndefined();
    ended(bus, "s", "m1", 3_000);
    expect(tracker.ttft(["s"])).toBeCloseTo(1.2, 10);
    tracker.dispose();
  });

  test("the earliest delta wins, however it arrives", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 1_000);
    delta(bus, "s", "m1", 9_000);
    delta(bus, "s", "m1", 2_000);
    delta(bus, "s", "m1", 2_000);
    ended(bus, "s", "m1", 10_000);
    expect(tracker.ttft(["s"])).toBe(1);
    tracker.dispose();
  });

  test("means over settled steps, pooled per family and isolated per session", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "root", "m1", 0);
    delta(bus, "root", "m1", 1_000);
    ended(bus, "root", "m1", 2_000);
    started(bus, "child", "m2", 0);
    delta(bus, "child", "m2", 3_000);
    ended(bus, "child", "m2", 4_000);
    expect(tracker.ttft(["root"])).toBe(1);
    expect(tracker.ttft(["root", "child"])).toBe(2);
    tracker.dispose();
  });

  test("a reasoning delta measures like a text delta", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 500);
    for (const handler of bus.handlers.get("session.reasoning.delta") ?? []) {
      handler({ data: { sessionID: "s", assistantMessageID: "m1", ordinal: 0, delta: "x".repeat(10) }, created: 1_500 });
    }
    ended(bus, "s", "m1", 2_000);
    expect(tracker.ttft(["s"])).toBe(1);
    tracker.dispose();
  });

  test("a step that settles without a delta contributes nothing", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 1_000);
    step(bus, "session.step.ended", "s", "m1", { finish: "stop" }, 9_000);
    expect(tracker.ttft(["s"])).toBeUndefined();
    started(bus, "s", "m2", 1_000);
    step(bus, "session.step.failed", "s", "m2", {}, 2_000);
    delta(bus, "s", "m2", 5_000);
    expect(tracker.ttft(["s"])).toBeUndefined();
    tracker.dispose();
  });

  test("a skewed clock clamps at zero instead of subtracting time", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 5_000);
    delta(bus, "s", "m1", 1_000);
    ended(bus, "s", "m1", 2_000);
    expect(tracker.ttft(["s"])).toBe(0);
    tracker.dispose();
  });

  test("malformed step events are skipped, never thrown on", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    for (const handler of bus.handlers.get("session.step.started") ?? []) {
      expect(() => handler(undefined)).not.toThrow();
      expect(() => handler({})).not.toThrow();
      expect(() => handler({ data: { sessionID: "s" }, created: 1_000 })).not.toThrow();
      expect(() => handler({ data: { sessionID: "s", assistantMessageID: "m1" }, created: 1_000 })).not.toThrow();
      expect(() => handler({ data: { sessionID: "s", assistantMessageID: "m1", started: -1 }, created: 1_000 })).not.toThrow();
    }
    for (const handler of bus.handlers.get("session.step.ended") ?? []) {
      expect(() => handler({ data: {}, created: 1_000 })).not.toThrow();
    }
    expect(tracker.ttft(["s"])).toBeUndefined();
    tracker.dispose();
  });

  test("an evicted pending entry simply omits that step", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 1_000);
    delta(bus, "s", "m1", 3_000);
    for (let index = 0; index < RT_MAX_SESSIONS; index += 1) {
      started(bus, `fill${index}`, `n${index}`, 0);
    }
    for (let index = 0; index < RT_MAX_SESSIONS; index += 1) {
      step(bus, "session.step.ended", `fill${index}`, `n${index}`, { finish: "stop" }, 1_000);
    }
    delta(bus, "s", "m1", 2_000);
    step(bus, "session.step.ended", "s", "m1", { finish: "stop" }, 4_000);
    expect(tracker.ttft(["s"])).toBeUndefined();
    tracker.dispose();
  });

  test("the ring drops whole values oldest-first", () => {
    const time = clock();
    const { context, bus } = busContext();
    expect(RT_MAX_STEPS).toBe(100);
    const tracker = createRealtimeTps(context, { now: time.now });
    for (let index = 1; index <= RT_MAX_STEPS + 1; index += 1) {
      started(bus, "s", `m${index}`, 0);
      delta(bus, "s", `m${index}`, index * 1_000);
      ended(bus, "s", `m${index}`, index * 1_000 + 500);
    }
    expect(tracker.ttft(["s"])).toBe(51.5);
    tracker.dispose();
  });

  test("eviction interleavings stay exact with no negativity", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 1_000);
    delta(bus, "s", "m1", 3_000);
    for (let index = 0; index < RT_MAX_SESSIONS; index += 1) {
      started(bus, `fill${index}`, `n${index}`, 0);
      delta(bus, `fill${index}`, `n${index}`, 500);
      step(bus, "session.step.ended", `fill${index}`, `n${index}`, { finish: "stop" }, 600);
    }
    delta(bus, "s", "m1", 2_000);
    ended(bus, "s", "m1", 4_000);
    expect(tracker.ttft(["s"])).toBe(1);
    started(bus, "s", "m2", 0);
    delta(bus, "s", "m2", 500);
    ended(bus, "s", "m2", 1_000);
    expect(tracker.ttft(["s"])).toBe(0.75);
    expect(tracker.ttft(["s"])).toBeGreaterThanOrEqual(0);
    tracker.dispose();
  });

  test("disposal forgets pending steps and finalized rings", () => {
    const time = clock();
    const { context, bus } = busContext();
    const tracker = createRealtimeTps(context, { now: time.now });
    started(bus, "s", "m1", 0);
    delta(bus, "s", "m1", 1_000);
    ended(bus, "s", "m1", 2_000);
    expect(tracker.ttft(["s"])).toBe(1);
    tracker.dispose();
    expect(tracker.ttft(["s"])).toBeUndefined();
    started(bus, "s", "m2", 0);
    delta(bus, "s", "m2", 1_000);
    step(bus, "session.step.ended", "s", "m2", { finish: "stop" }, 2_000);
    expect(tracker.ttft(["s"])).toBeUndefined();
  });
});
