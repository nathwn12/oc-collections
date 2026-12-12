import { describe, expect, setSystemTime, test } from "bun:test";
import stringWidth from "string-width";
import { clip } from "../src/tui/format.js";
import { createSessionReads } from "../src/tui/session-reads.js";
import { createTpsReader } from "../src/tui/session-tps.js";


const CJK = String.fromCharCode(0x6f22);
const EMOJI = String.fromCharCode(0xd83d, 0xde00);
const ELLIPSIS = String.fromCharCode(0x2026);

function stubContext(
  statuses: Record<string, string | undefined> = {},
  families: Record<string, readonly string[]> = {},
  gets: Record<string, unknown> = {},
  messages: Record<string, readonly unknown[]> = {},
  root = "root",
) {
  const directory = "C:\\workspace";
  const context = {
    location: { directory },
    data: {
      location: { default: () => ({ directory }), model: { list: () => [] } },
      session: {
        get: (id: string) => {
          if (id in gets) return gets[id];
          throw new Error(`gone: ${id}`);
        },
        root: () => root,
        status: (id: string) => statuses[id],
        family: (id: string) => families[id] ?? [id],
        message: { list: (id: string) => messages[id] ?? [] },
        permission: { list: () => [] },
      },
      shell: { list: () => [] },
    },
  };
  return context as unknown as Parameters<typeof createSessionReads>[0];
}

function deltaContext(
  messages: Record<string, readonly unknown[]> = {},
  family: (id: string) => readonly string[] = (id) => [id],
) {
  const handlers = new Map<string, Array<(event: unknown) => void>>();
  const emit = (type: string, sessionID: string, delta: string, at: number) => {
    emitRaw(type, { data: { sessionID, assistantMessageID: "msg_1", ordinal: 0, delta }, created: at });
  };
  const emitRaw = (type: string, event: unknown) => {
    for (const handler of handlers.get(type) ?? []) {
      handler(event);
    }
  };
  const context = {
    data: {
      session: {
        family,
        message: { list: (id: string) => messages[id] ?? [] },
      },
      shell: { list: () => [] },
    },
  } as unknown as Parameters<typeof createTpsReader>[0];
  (context as unknown as { data: { on: unknown } }).data.on = (
    type: string,
    handler: (event: unknown) => void,
  ) => {
    const known = handlers.get(type) ?? [];
    known.push(handler);
    handlers.set(type, known);
    return () => {
      handlers.set(type, (handlers.get(type) ?? []).filter((entry) => entry !== handler));
    };
  };
  return { context, emit, emitRaw };
}

describe("treeTotals skips an unreadable member and rolls up tokens", () => {
  test("a throwing family member does not blank the rest of the tree", () => {
    const reads = createSessionReads(
      stubContext({ root: "idle" }, { root: ["root", "good", "bad"] }, {
        root: { cost: 7, tokens: { input: 100, output: 50, cache: { read: 20, write: 5 } } },
        good: { cost: 5, tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 30 } } },
      }),
    );
    expect(reads.treeTotals("root")).toEqual({
      cost: 12,
      count: 1,
      kind: "bounded",
      tokens: { input: 110, output: 70, reasoning: 5, cache: { read: 50, write: 5 } },
    });
  });

  test("a root with no descendants still reports its own figure, count zero", () => {
    const reads = createSessionReads(
      stubContext({ root: "idle" }, { root: ["root", "bad"] }, { root: { cost: 7 } }),
    );
    expect(reads.treeTotals("root")).toEqual({
      cost: 7,
      count: 0,
      kind: "bounded",
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
  });

  test("no descendants means count zero, not a missing tree", () => {
    const reads = createSessionReads(
      stubContext({ root: "idle" }, { root: ["root"] }, {
        root: { cost: 7, tokens: { input: 100, output: 50 } },
      }),
    );
    expect(reads.treeTotals("root")).toEqual({
      cost: 7,
      count: 0,
      kind: "exact",
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
    });
  });

  test("a non-root session has no family figure of its own", () => {
    const reads = createSessionReads(
      stubContext({ root: "idle" }, {}, {}, {}, "parent"),
    );
    expect(reads.treeTotals("child")).toBeUndefined();
  });
});

describe("clip measures cells, not characters", () => {
  test("a CJK value that fits in characters but not in cells is shortened", () => {
    const clipped = clip(CJK.repeat(18), 18);
    expect(stringWidth(clipped)).toBeLessThanOrEqual(18);
    expect(clipped.endsWith(ELLIPSIS)).toBe(true);
    expect(clipped).toBe(CJK.repeat(8) + ELLIPSIS);
  });

  test("an emoji value is clipped by cells and never split", () => {
    const clipped = clip(EMOJI.repeat(9), 5);
    expect(clipped).toBe(EMOJI + EMOJI + ELLIPSIS);
    expect(stringWidth(clipped)).toBeLessThanOrEqual(5);
    expect(clip(EMOJI, 1)).toBe(EMOJI + ELLIPSIS);
  });

  test("ASCII clipping is unchanged", () => {
    expect(clip("short", 22)).toBe("short");
    const id = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";
    expect(clip(id, 18)).toBe(`${id.slice(0, 17)}${ELLIPSIS}`);
    expect(stringWidth(clip(id, 18))).toBe(18);
  });

  test("mixed widths fill the budget by cells", () => {
    expect(clip(`ab${CJK.repeat(8)}`, 18)).toBe(`ab${CJK.repeat(8)}`);
    const clipped = clip(`ab${CJK.repeat(9)}`, 18);
    expect(stringWidth(clipped)).toBeLessThanOrEqual(18);
    expect(clipped.endsWith(ELLIPSIS)).toBe(true);
  });
});

describe("per-session maps stay bounded", () => {
  const FILLERS = 60;

  test("the realtime tracker evicts stale sample rings instead of growing forever", () => {
    const { context, emit } = deltaContext();
    const reader = createTpsReader(context);
    emit("session.text.delta", "a", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("a", { time: { created: 0 } }).rt).toBe(100);
    for (let index = 0; index < FILLERS; index += 1) {
      emit("session.text.delta", `s${index}`, "x", Date.now() - 1_000);
    }
    expect(reader.sessionTps("a", { time: { created: 0 } }).rt).toBe(0);
  });

  test("a live elapsed figure survives crowding past the sweep bound", () => {
    const messages: Record<string, readonly unknown[]> = {
      a: [
        {
          id: "m1",
          type: "assistant",
          time: { created: 0, completed: 4_000 },
          tokens: { output: 10 },
        },
      ],
    };
    const reads = createSessionReads(stubContext({ a: "idle" }, { a: ["a"] }, { a: { cost: 1 } }, messages));
    expect(reads.sessionElapsed("a", 0)).toBe(4_000);
    for (let index = 0; index < 300; index += 1) {
      reads.sessionElapsed(`s${index}`, 0);
    }
    messages.a = [
      {
        id: "m1",
        type: "assistant",
        time: { created: 0, completed: 900 },
        tokens: { output: 10 },
      },
    ];
    expect(reads.sessionElapsed("a", 60_000)).toBe(4_000);
  });
});

describe("rt is directly per-session", () => {
  const openTurn = (id: string) => ({ id, type: "assistant", time: { created: 0 }, tokens: { output: 1 } });

  test("a root with its own and a child's deltas reports only its own rate", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [openTurn("r1")],
      child: [openTurn("c1")],
    };
    const { context, emit } = deltaContext(messages);
    const reader = createTpsReader(context, undefined, "session");
    const at = Date.now() - 1_000;
    emit("session.text.delta", "root", "x".repeat(500), at);
    emit("session.text.delta", "child", "x".repeat(500), at);
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 100, avg: undefined });
  });

  test("a parent that stopped streaming reads zero while its child still runs", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [openTurn("r1")],
      child: [openTurn("c1")],
    };
    const { context, emit } = deltaContext(messages);
    const reader = createTpsReader(context, undefined, "session");
    emit("session.text.delta", "root", "x".repeat(500), Date.now() - 10_000);
    emit("session.text.delta", "child", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("root", { time: { created: 0 } }).rt).toBe(0);
    expect(reader.sessionTps("child", { time: { created: 0 } }).rt).toBe(100);
  });

  test("first sight never guesses a cumulative figure", () => {
    const { context } = deltaContext({
      root: [openTurn("r1")],
      child: [openTurn("c1")],
    });
    const reader = createTpsReader(context, undefined, "session");
    expect(reader.sessionTps("root", { time: { created: 0 } }).rt).toBe(0);
    expect(reader.sessionTps("child", { time: { created: 0 } }).rt).toBe(0);
  });

  test("rt returns zero when there is no figure yet, never undefined", () => {
    const { context } = deltaContext({});
    const reader = createTpsReader(context, undefined, "session");
    expect(reader.sessionTps("quiet", { time: { created: 0 } }).rt).toBe(0);
  });
});

describe("rt counts reasoning deltas as generation", () => {
  const openTurn = (id: string) => ({ id, type: "assistant", time: { created: 0 }, tokens: { output: 1 } });

  test("a reasoning delta paces the decoder like a text delta", () => {
    const { context, emit } = deltaContext({ s: [openTurn("m1")] });
    const reader = createTpsReader(context, undefined, "session");
    emit("session.reasoning.delta", "s", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("s", { time: { created: 0 } })).toEqual({ rt: 100, avg: undefined });
  });
});

describe("family rt sums concurrent decoders and degrades with the average", () => {
  const familyOf = (id: string) => (id === "root" ? ["root", "child"] : [id]);
  const openTurn = (id: string) => ({ id, type: "assistant", time: { created: 0 }, tokens: { output: 1 } });

  test("concurrent decoders share wall clock instead of adding it", () => {
    setSystemTime(new Date(Date.now()));
    try {
      const { context, emit } = deltaContext({ root: [openTurn("r1")], child: [openTurn("c1")] }, familyOf);
      const family = createTpsReader(context, undefined, "family");
      const session = createTpsReader(context, undefined, "session");
      const at = Date.now() - 1_000;
      emit("session.text.delta", "root", "x".repeat(500), at);
      emit("session.text.delta", "child", "x".repeat(500), at);
      expect(family.sessionTps("root", { time: { created: 0 } }).rt).toBe(200);
      expect(session.sessionTps("root", { time: { created: 0 } }).rt).toBe(100);
    } finally {
      setSystemTime();
    }
  });

  test("ttft pools family steps into one mean while session scope isolates", () => {
    const { context, emitRaw } = deltaContext({}, familyOf);
    const family = createTpsReader(context, undefined, "family");
    const session = createTpsReader(context, undefined, "session");
    const step = (type: string, sessionID: string, messageID: string, extra: Record<string, unknown>, at: number) => {
      emitRaw(type, { data: { sessionID, assistantMessageID: messageID, ...extra }, created: at });
    };
    const delta = (sessionID: string, messageID: string, at: number) => {
      step("session.text.delta", sessionID, messageID, { ordinal: 0, delta: "x" }, at);
    };
    const settle = (sessionID: string, messageID: string, at: number) => {
      step("session.step.ended", sessionID, messageID, { finish: "stop" }, at);
    };
    step("session.step.started", "root", "m1", { started: 0 }, 0);
    delta("root", "m1", 1_000);
    settle("root", "m1", 1_500);
    step("session.step.started", "child", "m2", { started: 0 }, 0);
    delta("child", "m2", 3_000);
    settle("child", "m2", 3_500);
    expect(family.sessionTps("root", { time: { created: 0 } }).ttft).toBe(2);
    expect(session.sessionTps("root", { time: { created: 0 } }).ttft).toBe(1);
    expect(family.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: undefined, ttft: 2 });
  });

  test("a failed member message read leaves the average unknown while rt stands", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [{ id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } }],
      child: [{ id: "c1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 900, reasoning: 100 } }],
    };
    const { context, emit } = deltaContext(messages, familyOf);
    type List = (id: string) => readonly unknown[];
    const session = (context as unknown as { data: { session: { message: { list: List } } } }).data.session;
    const list = session.message.list;
    session.message.list = (id: string) => {
      if (id === "child") throw new Error("transient child read failure");
      return list(id);
    };
    const reader = createTpsReader(context, undefined, "family");
    emit("session.text.delta", "root", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 100, avg: undefined });
  });

  test("family scope paces a child off the active clock when the root carries no creation stamp", () => {
    const { context, emit } = deltaContext({}, familyOf);
    const session = (context as unknown as { data: { session: { get: (id: string) => unknown; message: { list: () => readonly unknown[] } } } }).data.session;
    session.get = (id: string) => {
      if (id === "root") return { tokens: { output: 0 } };
      if (id === "child") return { tokens: { output: 100 } };
      throw new Error(`gone: ${id}`);
    };
    session.message.list = () => [{ type: "assistant" }];
    const clock = new Map<string, number>([["root", 1_000]]);
    const reader = createTpsReader(
      context,
      { elapsedMsOf: (id: string) => clock.get(id) ?? 0 },
      "family",
    );
    const rootSession = { tokens: { output: 0 } };
    emit("session.text.delta", "child", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("root", rootSession)).toEqual({ rt: 100, avg: 100 });
  });

  test("session scope keeps the creation-time gate for the average only", () => {
    const { context, emit } = deltaContext({}, familyOf);
    const session = (context as unknown as { data: { session: { get: (id: string) => unknown; message: { list: () => readonly unknown[] } } } }).data.session;
    session.get = (id: string) => {
      if (id === "root") return { tokens: { output: 0 } };
      if (id === "child") return { tokens: { output: 100 } };
      throw new Error(`gone: ${id}`);
    };
    session.message.list = () => [{ type: "assistant" }];
    const clock = new Map<string, number>([["root", 1_000]]);
    const reader = createTpsReader(
      context,
      { elapsedMsOf: (id: string) => clock.get(id) ?? 0 },
      "session",
    );
    const rootSession = { tokens: { output: 0 } };
    emit("session.text.delta", "root", "x".repeat(500), Date.now() - 1_000);
    expect(reader.sessionTps("root", rootSession)).toEqual({ rt: 100, avg: undefined });
  });
});

describe("the tps reader hands over the settled-turn average beside the rt estimate", () => {
  const stampedContext = (
    messages: Record<string, readonly unknown[]>,
    family: (id: string) => readonly string[] = (id) => [id],
  ) =>
    ({
      data: {
        session: {
          family,
          message: { list: (id: string) => messages[id] ?? [] },
        },
      },
    }) as unknown as Parameters<typeof createTpsReader>[0];

  test("the first poll already divides: no baseline, no seeded cumulative figure", () => {
    const reader = createTpsReader(
      stampedContext({
        root: [{ id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } }],
      }),
      undefined,
      "session",
    );
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: 50 });
  });

  test("an in-flight turn stays out of the numerator and the denominator together", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [
        { id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } },
        { id: "r2", type: "assistant", time: { created: 2_000 }, tokens: { output: 5_000 } },
      ],
    };
    const reader = createTpsReader(stampedContext(messages), undefined, "session");
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: 50 });
  });

  test("a turn that settled only its tools is not settled work", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [
        { id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } },
        { id: "r2", type: "assistant", time: { created: 2_000, completed: 7_000 }, tokens: { output: 500 } },
      ],
    };
    const reader = createTpsReader(stampedContext(messages), undefined, "session");
    expect(reader.sessionTps("root", { time: { created: 0 } }).avg).toBe(50);
  });

  test("the family scope unions settled spans instead of adding them", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [{ id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } }],
      child: [{ id: "c1", type: "assistant", time: { created: 0, streamed: 5_000 }, tokens: { output: 900, reasoning: 100 } }],
    };
    const reader = createTpsReader(
      stampedContext(messages, (id) => (id === "root" ? ["root", "child"] : [id])),
      undefined,
      "family",
    );
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: 220 });
  });

  test("with no settled turn the average is unknown, never zero", () => {
    const reader = createTpsReader(
      stampedContext({
        root: [{ id: "r1", type: "assistant", time: { created: 0 }, tokens: { output: 50 } }],
      }),
      undefined,
      "session",
    );
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: undefined });
  });

  test("a failed member read leaves the average unknown with the live zero", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [{ id: "r1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 60, reasoning: 40 } }],
      child: [{ id: "c1", type: "assistant", time: { created: 0, streamed: 2_000 }, tokens: { output: 900, reasoning: 100 } }],
    };
    const context = {
      data: {
        session: {
          family: (id: string) => (id === "root" ? ["root", "child"] : [id]),
          message: {
            list: (id: string) => {
              if (id === "child") throw new Error("transient child read failure");
              return messages[id] ?? [];
            },
          },
        },
      },
    } as unknown as Parameters<typeof createTpsReader>[0];
    const reader = createTpsReader(context, undefined, "family");
    expect(reader.sessionTps("root", { time: { created: 0 } })).toEqual({ rt: 0, avg: undefined });
  });

  test("the unstamped path divides generation over the borrowed active clock", () => {
    const context = {
      data: {
        session: {
          family: (id: string) => [id],
          message: { list: () => [{ type: "assistant" }] },
        },
      },
    } as unknown as Parameters<typeof createTpsReader>[0];
    const clock = new Map<string, number>([["s", 10_000]]);
    const reader = createTpsReader(context, { elapsedMsOf: (id: string) => clock.get(id) ?? 0 });
    expect(
      reader.sessionTps("s", { time: { created: 0 }, tokens: { output: 100, reasoning: 50 } }),
    ).toEqual({ rt: 0, avg: 15 });
  });

  test("the unstamped average is unknown when the clock has nothing to lend", () => {
    const context = {
      data: {
        session: {
          family: (id: string) => [id],
          message: { list: () => [{ type: "assistant" }] },
        },
      },
    } as unknown as Parameters<typeof createTpsReader>[0];
    const reader = createTpsReader(context, { elapsedMsOf: () => 0 });
    expect(
      reader.sessionTps("s", { time: { created: 0 }, tokens: { output: 100, reasoning: 50 } }),
    ).toEqual({ rt: 0, avg: undefined });
  });
});
