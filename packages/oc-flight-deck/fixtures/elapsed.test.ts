
import { describe, expect, test } from "bun:test";
import { createActiveTime } from "../src/tui/session-elapsed.js";
import { createSessionReads } from "../src/tui/session-reads.js";

describe("active time derivation", () => {
  test("reads nothing to show yet as undefined", () => {
    const clock = createActiveTime({ spansOf: () => [] });
    expect(clock("s", 0)).toBeUndefined();
    expect(clock("s", 30_000)).toBeUndefined();
    expect(clock("s", 600_000)).toBeUndefined();
  });

  test("floors a throwing read at undefined rather than reaching the rail", () => {
    const clock = createActiveTime({
      spansOf: () => {
        throw new Error("no host");
      },
    });
    expect(clock("s", 0)).toBeUndefined();
  });

  test("a transient failure never shrinks the high-water", () => {
    let fail = false;
    const clock = createActiveTime({
      spansOf: () => {
        if (fail) throw new Error("no host");
        return [{ key: "a", start: 0, end: 4_000 }];
      },
    });
    expect(clock("s", 0)).toBe(4_000);
    fail = true;
    expect(clock("s", 60_000)).toBe(4_000);
  });

  test("serves a stepped-back clock from the record rather than rescanning", () => {
    let calls = 0;
    const clock = createActiveTime({
      spansOf: () => {
        calls += 1;
        return [{ key: "a", start: 0, end: 4_000 }];
      },
    });
    expect(clock("s", 10_000)).toBe(4_000);
    expect(clock("s", 5_000)).toBe(4_000);
    expect(calls).toBe(1);
  });

  test("caches the union for a second and recomputes after", () => {
    let calls = 0;
    const clock = createActiveTime({
      spansOf: () => {
        calls += 1;
        return [{ key: "a", start: 0, end: 4_000 }];
      },
    });
    expect(clock("s", 0)).toBe(4_000);
    expect(clock("s", 500)).toBe(4_000);
    expect(calls).toBe(1);
    expect(clock("s", 1_500)).toBe(4_000);
    expect(calls).toBe(2);
  });

  test("a live session's mark survives crowding past the bound", () => {
    const seen = new Map<string, number>([["a", 4_000]]);
    const clock = createActiveTime(
      {
        spansOf: (id) => {
          const end = seen.get(id) ?? 0;
          return end === 0 ? [] : [{ key: `${id}:m1`, start: 0, end }];
        },
      },
      { maxSessions: 2 },
    );
    expect(clock("a", 0)).toBe(4_000);
    clock("b", 0);
    clock("a", 1_000);
    clock("c", 0);
    seen.set("a", 900);
    expect(clock("a", 10_000)).toBe(4_000);
  });

  test("the sweep drops only sessions the host no longer knows", () => {
    const seen = new Map<string, number>([
      ["gone", 4_000],
      ["a", 4_000],
    ]);
    const clock = createActiveTime(
      {
        spansOf: (id) => {
          const end = seen.get(id) ?? 0;
          return end === 0 ? [] : [{ key: `${id}:m1`, start: 0, end }];
        },
        knows: (id) => id !== "gone",
      },
      { maxSessions: 2 },
    );
    expect(clock("gone", 0)).toBe(4_000);
    expect(clock("a", 0)).toBe(4_000);
    clock("b", 0);
    seen.set("gone", 900);
    expect(clock("gone", 10_000)).toBe(900);
    expect(clock("a", 10_000)).toBe(4_000);
  });

  test("a live session's mark survives a 256-entry sweep", () => {
    let end = 10_000;
    const clock = createActiveTime({
      spansOf: () => [{ key: "x", start: 0, end }],
    });
    expect(clock("a", 10_000)).toBe(10_000);
    end = 1_000;
    for (let index = 0; index < 300; index += 1) {
      clock("a", 11_000);
      clock(`b${index}`, 11_000);
    }
    expect(clock("a", 12_000)).toBe(10_000);
  });
});

describe("session elapsed integration", () => {
  function stubContext(
    families: Record<string, readonly string[]> = {},
    messages: Record<string, readonly unknown[]> = {},
    status: string = "idle",
  ) {
    const directory = "C:\\workspace";
    const context = {
      location: { directory },
      data: {
        location: { default: () => ({ directory }), model: { list: () => [] } },
        session: {
          get: (id: string) => ({ id, time: { created: 0 } }),
          status: () => status,
          family: (id: string) => families[id] ?? [id],
          message: { list: (id: string) => messages[id] ?? [] },
          permission: { list: () => [] },
        },
        shell: { list: () => [] },
      },
    };
    return context as unknown as Parameters<typeof createSessionReads>[0];
  }

  const turn = (id: string, created: number, completed: number, output = 10) => ({
    id,
    type: "assistant",
    time: { created, completed },
    tokens: { output },
  });

  test("a fresh reader over the same host data reproduces the figure", () => {
    const families = { root: ["root"] };
    const messages = { root: [turn("m1", 0, 4_000), turn("m2", 6_000, 9_000)] };

    const before = createSessionReads(stubContext(families, messages));
    const first = before.sessionElapsed("root", 0);
    expect(first).toBe(7_000);

    const after = createSessionReads(stubContext(families, messages));
    expect(after.sessionElapsed("root", 100_000)).toBe(first);
    expect(after.sessionElapsed("root", 100_000)).toBeGreaterThan(0);
  });

  test("a second read after the list shrinks never reports less", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [turn("m1", 0, 4_000), turn("m2", 6_000, 9_000)],
    };
    const reads = createSessionReads(stubContext({ root: ["root"] }, messages));
    expect(reads.sessionElapsed("root", 0)).toBe(7_000);

    messages.root = [turn("m2", 6_000, 9_000)];
    expect(reads.sessionElapsed("root", 60_000)).toBe(7_000);
  });

  test("an in-flight turn climbs with now and freezes once completed", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [{ id: "live", type: "assistant", time: { created: 10_000 }, tokens: { output: 5 } }],
    };
    const reads = createSessionReads(stubContext({ root: ["root"] }, messages, "running"));

    expect(reads.sessionElapsed("root", 12_000)).toBe(2_000);
    expect(reads.sessionElapsed("root", 15_000)).toBe(5_000);

    messages.root = [
      {
        id: "live",
        type: "assistant",
        time: { created: 10_000, completed: 16_000 },
        tokens: { output: 5 },
      },
    ];
    expect(reads.sessionElapsed("root", 50_000)).toBe(6_000);
    expect(reads.sessionElapsed("root", 500_000)).toBe(6_000);
  });

  test("a settled scope freezes and an empty one hides", () => {
    const reads = createSessionReads(
      stubContext({ root: ["root"] }, { root: [turn("m1", 0, 4_000), turn("m2", 6_000, 9_000)] }),
    );
    expect(reads.sessionElapsed("root", 0)).toBe(7_000);
    expect(reads.sessionElapsed("root", 500_000)).toBe(7_000);

    const empty = createSessionReads(stubContext({ root: ["root"] }, {}));
    expect(empty.sessionElapsed("root", 0)).toBeUndefined();
    expect(empty.sessionElapsed("root", 500_000)).toBeUndefined();
  });

  test("a live session's mark survives a 256-entry sweep through the reader", () => {
    const messages: Record<string, readonly unknown[]> = {
      a: [turn("m1", 0, 4_000)],
    };
    const reads = createSessionReads(stubContext({ a: ["a"] }, messages));
    expect(reads.sessionElapsed("a", 0)).toBe(4_000);
    for (let index = 0; index < 300; index += 1) {
      reads.sessionElapsed("a", 0);
      reads.sessionElapsed(`s${index}`, 0);
    }
    messages.a = [turn("m1", 0, 900)];
    expect(reads.sessionElapsed("a", 60_000)).toBe(4_000);
  });

  test("ends a settled turn at completed, not streamed, when both are stamped", () => {
    const reads = createSessionReads(
      stubContext({ root: ["root"] }, {
        root: [
          {
            id: "m1",
            type: "assistant",
            time: { created: 0, streamed: 2_000, completed: 5_000 },
            tokens: { output: 10 },
          },
        ],
      }),
    );
    expect(reads.sessionElapsed("root", 0)).toBe(5_000);
  });

  test("an uncompleted turn with streamed set grows while busy and freezes when idle", () => {
    const messages: Record<string, readonly unknown[]> = {
      root: [
        {
          id: "m1",
          type: "assistant",
          time: { created: 1_000, streamed: 6_000 },
          tokens: { output: 5 },
        },
      ],
    };
    const families = { root: ["root"] };
    const working = createSessionReads(stubContext(families, messages, "running"));
    expect(working.sessionElapsed("root", 10_000)).toBe(9_000);
    expect(working.sessionElapsed("root", 12_000)).toBe(11_000);
    const closed = {
      root: [
        {
          id: "m1",
          type: "assistant",
          time: { created: 1_000, streamed: 6_000, completed: 6_000 },
          tokens: { output: 5 },
        },
      ],
    };
    const settled = createSessionReads(stubContext(families, closed));
    expect(settled.sessionElapsed("root", 10_000)).toBe(5_000);
    expect(settled.sessionElapsed("root", 12_000)).toBe(5_000);
  });

  test("counts zero-output turns: wall time is wall time", () => {
    const reads = createSessionReads(
      stubContext({ root: ["root"] }, {
        root: [{ id: "m1", type: "assistant", time: { created: 0, completed: 2_000 } }],
      }),
    );
    expect(reads.sessionElapsed("root", 0)).toBe(2_000);
  });

  test("covers the same family scope busy() consults", () => {
    const families = { root: ["root", "child"], child: ["root", "child"] };
    const messages = {
      root: [turn("r1", 0, 1_000)],
      child: [turn("c1", 2_000, 5_000)],
    };
    const reads = createSessionReads(stubContext(families, messages));
    expect(reads.sessionElapsed("root", 0)).toBe(4_000);
  });

  test("an unstamped host hides the row", () => {
    const reads = createSessionReads(
      stubContext({ root: ["root"] }, {
        root: [{ id: "m1", type: "assistant", tokens: { output: 10 } }],
      }),
    );
    expect(reads.sessionElapsed("root", 0)).toBeUndefined();
    expect(reads.sessionElapsed("root", 500_000)).toBeUndefined();
  });

  test("a throwing family read degrades to the session's own turns", () => {
    const directory = "C:\\workspace";
    const context = {
      location: { directory },
      data: {
        location: { default: () => ({ directory }), model: { list: () => [] } },
        session: {
          get: (id: string) => ({ id, time: { created: 0 } }),
          status: () => "idle",
          family: () => {
            throw new Error("no family");
          },
          message: { list: () => [turn("m1", 0, 3_000)] },
          permission: { list: () => [] },
        },
        shell: { list: () => [] },
      },
    } as unknown as Parameters<typeof createSessionReads>[0];
    const reads = createSessionReads(context);
    expect(reads.sessionElapsed("root", 0)).toBe(3_000);
  });
});
