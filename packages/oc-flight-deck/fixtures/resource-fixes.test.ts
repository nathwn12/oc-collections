import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatCost, formatCount, formatTimestamp } from "../src/tui/format.js";
import { createLifetimeTotals } from "../src/tui/lifetime-totals.js";
import { createRealtimeTps, RT_SAMPLE_WINDOW_MS, type RealtimeTps } from "../src/tui/realtime-tps.js";
import { createActiveTime } from "../src/tui/session-elapsed.js";
import { createTpsReader } from "../src/tui/session-tps.js";

// Resource-bound regressions. Each test drives the production factory and
// observes internal state through a test-side spy: these are memory and I/O
// fixes, so the observable is a count or a retained size, never a drawn
// character. Every spy is restored in the finally block.

/** Capture Maps that receive values of a given shape, without a production hook. */
function captureMap(shape: readonly string[]): { found: Map<unknown, Map<unknown, unknown>>; restore: () => void } {
  const original = Map.prototype.set;
  const found = new Map<unknown, Map<unknown, unknown>>();
  (Map.prototype as unknown as { set: unknown }).set = function (
    this: Map<unknown, unknown>,
    key: unknown,
    value: unknown,
  ) {
    if (
      typeof value === "object" && value !== null && !Array.isArray(value) &&
      shape.every((field) => field in (value as object))
    ) {
      // Store the owning Map, not the value: the value's shape identifies the
      // map whose size we need to inspect.
      original.call(found, this, this);
    }
    return original.call(this, key, value);
  };
  return { found, restore: () => { (Map.prototype as unknown as { set: unknown }).set = original; } };
}

describe("resource bounds", () => {
  test("the delta ring is trimmed on write, never only when the tps row is drawn", () => {
    const original = Map.prototype.set;
    const rings = new Map<unknown, unknown[]>();
    (Map.prototype as unknown as { set: unknown }).set = function (
      this: Map<unknown, unknown>,
      key: unknown,
      value: unknown,
    ) {
      if (
        Array.isArray(value) && value.length > 0 &&
        value.every((item) => typeof item === "object" && item !== null && "at" in item && "tokens" in item)
      ) {
        original.call(rings, key, value);
      }
      return original.call(this, key, value);
    };
    try {
      const handlers = new Map<string, Array<(event: unknown) => void>>();
      const context = {
        data: {
          on: (type: string, handler: (event: unknown) => void) => {
            const list = handlers.get(type) ?? [];
            list.push(handler);
            handlers.set(type, list);
            return () => {};
          },
        },
      } as unknown as Parameters<typeof createRealtimeTps>[0];
      let at = 1_000_000;
      createRealtimeTps(context, { now: () => at });
      const step = 120;
      // 5,000 deltas over ten simulated minutes, with no rate() call at all.
      for (let index = 0; index < 5_000; index += 1) {
        at = 1_000_000 + index * step;
        for (const handler of handlers.get("session.text.delta") ?? []) {
          handler({ data: { sessionID: "s", delta: "x", assistantMessageID: "m" }, created: at });
        }
      }
      const ring = rings.get("s");
      expect(ring).toBeDefined();
      // One sample per step inside the window, plus the boundary one.
      expect(ring!.length).toBeLessThanOrEqual(Math.ceil(RT_SAMPLE_WINDOW_MS / step) + 1);
    } finally {
      (Map.prototype as unknown as { set: unknown }).set = original;
    }
  });

  test("trimming on write keeps rate's inclusive window edge unchanged", () => {
    const handlers = new Map<string, Array<(event: unknown) => void>>();
    const context = {
      data: {
        on: (type: string, handler: (event: unknown) => void) => {
          const list = handlers.get(type) ?? [];
          list.push(handler);
          handlers.set(type, list);
          return () => {};
        },
      },
    } as unknown as Parameters<typeof createRealtimeTps>[0];
    let at = 1_000_000;
    const tracker = createRealtimeTps(context, { now: () => at });
    const emit = () => {
      for (const handler of handlers.get("session.text.delta") ?? []) {
        handler({ data: { sessionID: "s", delta: "x".repeat(500), assistantMessageID: "m" }, created: at });
      }
    };
    emit();
    at += RT_SAMPLE_WINDOW_MS;
    emit();
    // The first sample sits exactly at the window edge: still included by
    // rate()'s own filter, so 200 tokens over 5 s paints 40. Trimming on
    // write must not move that boundary.
    expect(tracker.rate("s", ["s"])).toBe(40);
  });

  test("the ledger loads once, serves reads from memory, and merges external raises on flush", () => {
    const directory = mkdtempSync(join(tmpdir(), "fd-ledger-cache-"));
    const path = join(directory, "totals.json");
    writeFileSync(path, JSON.stringify({ root: 1 }));
    let reads = 0;
    let stats = 0;
    const io = {
      stat: (file: string) => {
        stats += 1;
        const info = statSync(file, { throwIfNoEntry: false });
        return info === undefined ? undefined : { mtimeMs: info.mtimeMs, size: info.size };
      },
      read: (file: string) => {
        reads += 1;
        return readFileSync(file, "utf8");
      },
    };
    // The seam counts read-side calls without patching builtin modules.
    const options = { path, io };
    try {
      const ledger = createLifetimeTotals(options);
      for (let index = 0; index < 10; index += 1) expect(ledger.read("root")).toBe(1);
      expect(reads).toBe(1);
      expect(stats).toBe(1);
      ledger.record("root", 2);
      // No stat or file read on the record/render path: the raise is in memory.
      expect(ledger.read("root")).toBe(2);
      expect(reads).toBe(1);
      expect(stats).toBe(1);
      // Another process raises the file. Reads still serve memory; seeing an
      // external raise on every render would cost a stat per render.
      writeFileSync(path, JSON.stringify({ root: 3 }));
      const later = new Date(Date.now() + 10_000);
      utimesSync(path, later, later);
      expect(ledger.read("root")).toBe(2);
      expect(stats).toBe(1);
      // The flush merges the disk map by maximum before writing, so the
      // external raise is preserved, never lowered or dropped.
      ledger.dispose();
      expect(reads).toBe(2);
      expect(stats).toBe(2);
      expect(ledger.read("root")).toBe(3);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ root: 3 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("the session map is hard-capped by LRU even while the host knows every session", () => {
    const probe = captureMap(["union", "at", "high"]);
    try {
      const cap = 256;
      const clock = createActiveTime({ spansOf: () => [], knows: () => true }, { maxSessions: cap });
      for (let index = 0; index < 1_000; index += 1) clock("s" + index, index);
      const entries = [...probe.found.values()][0];
      expect(entries).toBeDefined();
      expect(entries!.size).toBeLessThanOrEqual(cap);
    } finally {
      probe.restore();
    }
  });

  test("a 500-member family is deduped in one linear pass in first-seen order", () => {
    const members = Array.from({ length: 500 }, (_, index) => "m" + index);
    const familyList = ["root", ...members, ...members];
    let familyReads = 0;
    const passed: string[][] = [];
    const tracker = {
      active: true,
      rate: (_id: string, ids: readonly string[]) => {
        passed.push([...ids]);
        return 0;
      },
      ttft: () => undefined,
      dispose: () => {},
    } satisfies RealtimeTps;
    const context = {
      data: {
        session: {
          get: () => ({ time: { created: 0 }, tokens: { output: 1 } }),
          message: { list: () => [{ type: "assistant" }] },
          get family() {
            familyReads += 1;
            return () => familyList;
          },
        },
        shell: { list: () => [] },
      },
    } as unknown as Parameters<typeof createTpsReader>[0];
    const originalIncludes = Array.prototype.includes;
    let includesCalls = 0;
    (Array.prototype as unknown as { includes: unknown }).includes = function (
      this: unknown[],
      ...args: [unknown, number?]
    ) {
      includesCalls += 1;
      return originalIncludes.apply(this, args);
    };
    try {
      const reader = createTpsReader(context, { elapsedMsOf: () => 1_000 }, "family", tracker);
      expect(reader.sessionTps("root", { time: { created: 0 } }).avg).toBe(500);
      // One traversal, no quadratic includes scan, no recomputation in the
      // two other places that used to call familyIds again.
      expect(familyReads).toBe(1);
      expect(includesCalls).toBe(0);
      expect(passed[0]).toEqual(["root", ...members]);
    } finally {
      (Array.prototype as unknown as { includes: unknown }).includes = originalIncludes;
    }
  });

  test("formatTimestamp builds one formatter per exact option set", () => {
    const Original = Intl.DateTimeFormat;
    let built = 0;
    const Counting = function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      built += 1;
      return new (Original as any)(...args);
    } as unknown as typeof Intl.DateTimeFormat;
    (Counting as any).prototype = Original.prototype;
    Counting.supportedLocalesOf = Original.supportedLocalesOf;
    (Intl as unknown as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = Counting;
    try {
      const at = Date.UTC(2026, 9, 27, 14, 32, 7);
      // A presentation no other fixture uses, so the module-level cache is
      // cold for this spy even when every test file shares one process.
      const options = {
        locale: "en-GB", dateStyle: "medium" as const, timeStyle: "short" as const,
        hour12: false, timeZone: "UTC",
      };
      const expected = new Original("en-GB", {
        dateStyle: "medium", timeStyle: "short", hour12: false, timeZone: "UTC",
      }).format(at);
      expect(formatTimestamp(at, options)).toBe(expected);
      expect(formatTimestamp(at, options)).toBe(expected);
      expect(formatTimestamp(at, options)).toBe(expected);
      expect(built).toBe(1);
      const tokyo = formatTimestamp(at, { ...options, timeZone: "Asia/Tokyo" });
      expect(tokyo).toBe(new Original("en-GB", {
        dateStyle: "medium", timeStyle: "short", hour12: false, timeZone: "Asia/Tokyo",
      }).format(at));
      expect(built).toBe(2);
    } finally {
      (Intl as unknown as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = Original;
    }
  });

  test("numeric memos are byte-identical to the pre-change formatter across the edge table", () => {
    // Verbatim pre-change implementations, called directly and uncached.
    const units = [["M", 1_000_000], ["B", 1_000_000_000], ["T", 1_000_000_000_000]] as const;
    const uncachedCount = (value: number): string => {
      if (value < 1_000) return String(Math.round(value));
      const thousands = Math.round(value / 1_000);
      if (thousands < 1_000) return thousands + "k";
      for (const [index, [suffix, size]] of units.entries()) {
        const text = (value / size).toFixed(1);
        if (index === units.length - 1 || Number(text) < 1_000) {
          return (text.endsWith(".0") ? text.slice(0, -2) : text) + suffix;
        }
      }
      throw new Error("unreachable");
    };
    const uncachedCost = (value: number): string => "$" + value.toFixed(value < 1 ? 3 : 2);
    const values = [0, 0.0004, 0.9999, 1234.5, 1e12, -7, NaN, Infinity, -Infinity];
    for (const value of values) {
      expect(formatCount(value)).toBe(uncachedCount(value));
      expect(formatCost(value)).toBe(uncachedCost(value));
    }
    // A second pass with the memos warm must still agree byte for byte.
    for (const value of values) {
      expect(formatCost(value)).toBe(uncachedCost(value));
      expect(formatCount(value)).toBe(uncachedCount(value));
    }
    // The single-entry memo skips recomputation on an immediate repeat.
    const originalRound = Math.round;
    const originalToFixed = Number.prototype.toFixed;
    let rounds = 0;
    let fixed = 0;
    Math.round = ((value: number) => {
      rounds += 1;
      return originalRound(value);
    }) as typeof Math.round;
    (Number.prototype as unknown as { toFixed: unknown }).toFixed = function (this: number, ...args: [number?]) {
      fixed += 1;
      return originalToFixed.apply(this, args);
    };
    try {
      formatCount(999);
      formatCost(999);
      rounds = 0;
      fixed = 0;
      formatCount(1234.5);
      formatCount(1234.5);
      formatCount(1234.5);
      formatCost(0.5);
      formatCost(0.5);
      formatCost(0.5);
      expect(rounds).toBe(1);
      expect(fixed).toBe(1);
    } finally {
      Math.round = originalRound;
      (Number.prototype as unknown as { toFixed: unknown }).toFixed = originalToFixed;
    }
  });
});
