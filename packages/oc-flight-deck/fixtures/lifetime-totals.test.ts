import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createLifetimeTotals, defaultLifetimeTotalsPath } from "../src/tui/lifetime-totals.js";

// The durable high-water ledger. Each test gets its own directory, so no
// machine config or earlier test can leak into the file under test.

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "flight-deck-totals-"));
  path = join(directory, "nested", "totals.json");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("the lifetime totals ledger", () => {
  test("ships a data-directory path and honours an override", () => {
    expect(defaultLifetimeTotalsPath()).toContain("flight-deck");
    expect(defaultLifetimeTotalsPath()).toMatch(/totals\.json$/);
    const ledger = createLifetimeTotals({ path });
    expect(ledger.read("root")).toBeUndefined();
  });

  test("a first write creates the file and is readable", () => {
    const ledger = createLifetimeTotals({ path });
    ledger.record("root", 1.75);
    ledger.dispose();
    expect(existsSync(path)).toBe(true);
    expect(ledger.read("root")).toBe(1.75);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ root: 1.75 });
  });

  test("a higher write wins and a lower write is ignored", () => {
    const ledger = createLifetimeTotals({ path });
    ledger.record("root", 1.75);
    ledger.record("root", 2.5);
    expect(ledger.read("root")).toBe(2.5);
    ledger.record("root", 0.25);
    ledger.record("root", Number.NaN);
    ledger.record("root", -5);
    expect(ledger.read("root")).toBe(2.5);
    ledger.dispose();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ root: 2.5 });
  });

  test("a fresh instance reads the same file and keeps the high-water", () => {
    const first = createLifetimeTotals({ path });
    first.record("root", 3.25);
    first.dispose();
    const fresh = createLifetimeTotals({ path });
    expect(fresh.read("root")).toBe(3.25);
    // A live figure that shrank after host pruning cannot lower the row.
    fresh.record("root", 0.5);
    expect(fresh.read("root")).toBe(3.25);
  });

  test("entries are never deleted or pruned, even across instances", () => {
    const first = createLifetimeTotals({ path });
    first.record("a", 1);
    first.record("b", 2);
    first.dispose();
    const second = createLifetimeTotals({ path });
    second.record("c", 3);
    expect(second.read("a")).toBe(1);
    expect(second.read("b")).toBe(2);
    expect(second.read("c")).toBe(3);
    second.dispose();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ a: 1, b: 2, c: 3 });
  });

  test("a corrupt file does not throw and behaves as an empty ledger", () => {
    const nested = join(directory, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(path, "{ this is not json");
    const ledger = createLifetimeTotals({ path });
    expect(() => ledger.read("root")).not.toThrow();
    expect(ledger.read("root")).toBeUndefined();
    expect(() => ledger.record("root", 4.5)).not.toThrow();
    expect(ledger.read("root")).toBe(4.5);
    ledger.dispose();
  });

  test("an unwritable target never throws", () => {
    // A directory where the file should be makes both read and rename fail.
    writeFileSync(join(directory, "blocker"), "");
    const blocked = join(directory, "blocker", "totals.json");
    const ledger = createLifetimeTotals({ path: blocked });
    expect(() => ledger.record("root", 9)).not.toThrow();
    // The in-process high-water still holds even without persistence.
    expect(ledger.read("root")).toBe(9);
    expect(() => ledger.dispose()).not.toThrow();
    expect(ledger.read("root")).toBe(9);
  });

  test("an overfilled ledger caps memory, keeps the drawn root, and falls back to disk", () => {
    const evicted: string[] = [];
    const ledger = createLifetimeTotals({
      path,
      maxRoots: 4,
      onEvict: (id) => evicted.push(id),
    });
    const ids = ["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"];
    for (const id of ids) ledger.record(id, 10);

    // Eight roots under a four-root cap: the in-memory high-water map must be
    // bounded, so exactly four roots were dropped. This is red on the
    // unbounded implementation, where no eviction ever happens.
    expect(evicted.length).toBe(4);
    // The last recorded root is the drawn one and survives in memory.
    expect(ledger.read("r7")).toBe(10);
    // Lossless: every evicted root still reads from the on-disk ledger.
    for (const id of evicted) expect(ledger.read(id)).toBe(10);
    ledger.dispose();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
      Object.fromEntries(ids.map((id) => [id, 10])),
    );
  });

  test("the most recently drawn root is protected from the cap", () => {
    const evicted: string[] = [];
    const ledger = createLifetimeTotals({
      path,
      maxRoots: 3,
      onEvict: (id) => evicted.push(id),
    });
    ledger.record("old", 5);
    ledger.record("b", 5);
    ledger.record("c", 5);
    // "old" is the least-recently-used root. Drawing it refreshes its
    // recency, so the cap must drop other roots instead of the drawn one.
    ledger.read("old");
    ledger.record("d", 5);
    ledger.record("e", 5);
    expect(evicted.length).toBe(2);
    expect(evicted).not.toContain("old");
    expect(ledger.read("old")).toBe(5);
    ledger.dispose();
  });

  test("100 rising records coalesce into one write, flushed by dispose", () => {
    let contents: string | undefined;
    let writes = 0;
    const io = {
      stat: () => {
        const held = contents;
        return held === undefined ? undefined : { mtimeMs: writes, size: held.length };
      },
      read: () => {
        if (contents === undefined) throw new Error("absent");
        return contents;
      },
      write: (_file: string, next: string) => {
        writes += 1;
        contents = next;
      },
    };
    const ledger = createLifetimeTotals({ path: join(directory, "totals.json"), io, flushIntervalMs: 60_000 });
    for (let value = 1; value <= 100; value += 1) ledger.record("root", value);
    // Trailing-edge coalesce: nothing reaches disk during the burst.
    expect(writes).toBe(0);
    expect(ledger.read("root")).toBe(100);
    ledger.dispose();
    expect(writes).toBe(1);
    expect(JSON.parse(contents ?? "")).toEqual({ root: 100 });
    // A second dispose has nothing pending and writes nothing.
    ledger.dispose();
    expect(writes).toBe(1);
  });

  test("reads after the first load serve memory with no further stat or file read", () => {
    let contents: string | undefined = JSON.stringify({ root: 5 });
    let stats = 0;
    let reads = 0;
    let writes = 0;
    const io = {
      stat: () => {
        stats += 1;
        const held = contents;
        return held === undefined ? undefined : { mtimeMs: writes, size: held.length };
      },
      read: () => {
        reads += 1;
        if (contents === undefined) throw new Error("absent");
        return contents;
      },
      write: (_file: string, next: string) => {
        writes += 1;
        contents = next;
      },
    };
    const ledger = createLifetimeTotals({ path: join(directory, "totals.json"), io, flushIntervalMs: 60_000 });
    expect(ledger.read("root")).toBe(5);
    expect(stats).toBe(1);
    expect(reads).toBe(1);
    ledger.record("root", 6);
    for (let index = 0; index < 20; index += 1) expect(ledger.read("root")).toBe(6);
    ledger.record("root", 7);
    expect(ledger.read("root")).toBe(7);
    expect(stats).toBe(1);
    expect(reads).toBe(1);
    expect(writes).toBe(0);
    ledger.dispose();
    expect(writes).toBe(1);
    expect(JSON.parse(contents ?? "")).toEqual({ root: 7 });
  });

  test("the coalesce interval flushes a burst once, without dispose", async () => {
    let contents: string | undefined;
    let writes = 0;
    const io = {
      stat: () => {
        const held = contents;
        return held === undefined ? undefined : { mtimeMs: writes, size: held.length };
      },
      read: () => {
        if (contents === undefined) throw new Error("absent");
        return contents;
      },
      write: (_file: string, next: string) => {
        writes += 1;
        contents = next;
      },
    };
    const ledger = createLifetimeTotals({ path: join(directory, "totals.json"), io, flushIntervalMs: 10 });
    for (let value = 1; value <= 100; value += 1) ledger.record("root", value);
    expect(writes).toBe(0);
    await new Promise((done) => setTimeout(done, 60));
    expect(writes).toBe(1);
    expect(JSON.parse(contents ?? "")).toEqual({ root: 100 });
    ledger.record("root", 101);
    await new Promise((done) => setTimeout(done, 60));
    expect(writes).toBe(2);
    ledger.dispose();
    expect(writes).toBe(2);
  });
});
