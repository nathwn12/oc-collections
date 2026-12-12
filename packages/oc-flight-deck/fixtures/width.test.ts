import { describe, expect, test } from "bun:test";
import stringWidth from "string-width";
import { CAUTION_GLYPH, WATCH_GLYPH, cautionMark } from "../src/tui/caution.js";
import { DEFAULT_CONFIG } from "../src/tui/config.js";
import { normalizeGoUsage } from "../src/tui/go-usage.js";
import { railLines, sidebarLines } from "../src/tui/presentation.js";
import { statLine, STAT_FIELDS, type StatSource } from "../src/tui/stats.js";


const FULL: StatSource = {
  agent: "orchestrator",
  model: { id: "deepseek-v4.1-flash", providerID: "opencode-go", variant: "high" },
  cost: 0.2246,
  tokens: { input: 517512, output: 75683, reasoning: 152995, cache: { read: 29174144, write: 0 } },
  branch: "main",
  tree: { cost: 0.2447, count: 2 },
  context: { used: 218000, limit: 1000000 },
  project: { cost: 12.5, count: 40 },
  status: "running",
  busy: true,
  perms: { count: 1, action: "shell", resource: "npm publish" },
  tps: { rt: 87, avg: 41 },
  elapsedMs: 840000,
  turns: 48,
  spark: [1, 2, 3, 4, 5, 6, 7, 8],
  caution: "● shell running 8m41s",
  frame: 0,
};

const BUDGET = 38;

function overBudget(source: StatSource, rows?: readonly string[]): string[] {
  const config = rows === undefined ? DEFAULT_CONFIG : { ...DEFAULT_CONFIG, sidebar: { ...DEFAULT_CONFIG.sidebar, rows } };
  return sidebarLines(config, source)
    .slice(config.sidebar.lines.length)
    .filter((line) => line.length > BUDGET);
}

describe("the rail fits", () => {
  test("every row separates its label from its value, at any label width", () => {
    for (const labelWidth of [6, 8, 9, 10, 12, 16, 24]) {
      const config = {
        ...DEFAULT_CONFIG,
        sidebar: { ...DEFAULT_CONFIG.sidebar, rows: DEFAULT_CONFIG.sidebar.rows },
        layout: { ...DEFAULT_CONFIG.layout, labelWidth },
      };
      const rows = sidebarLines(config, FULL).slice(config.sidebar.lines.length);
      expect(rows.length).toBeGreaterThan(0);
      for (const line of rows) {
        expect(line).toMatch(/^\S+\s+\S/);
      }
    }
  });

  test("the shipped default rail fits", () => {
    expect(overBudget(FULL)).toEqual([]);
  });

  test("every field fits, including the rows that are off by default", () => {
    for (const field of STAT_FIELDS) {
      expect(overBudget(FULL, [field])).toEqual([]);
    }
  });

  test("a label wider than its column still gets a separator", () => {
    for (const labelWidth of [8, 9, 10]) {
      expect(statLine("reasoning", { tokens: { reasoning: 152_995 } }, { labelWidth })).toBe("reasoning 153k");
    }
  });

  test("the renamed ses row never grows past its pre-rename envelope", () => {
    const id = "ses_abcdefghijklmnopqrstuvwxyz";
    const cases: ReadonlyArray<readonly [number, string, number]> = [
      [6, "session ses_abcdefghijk…", 24],
      [7, "session ses_abcdefghijkl…", 25],
      [8, "session ses_abcdefghijklm…", 26],
      [10, "session   ses_abcdefghijklm…", 28],
    ];
    for (const [labelWidth, expected, width] of cases) {
      const line = statLine("ses", { sessionId: id }, { labelWidth });
      expect(line).toBe(expected);
      expect(line!.length).toBe(width);
    }
    const wide = statLine("ses", { sessionId: id }, { labelWidth: 8 });
    expect(wide!.length).toBe("ses     ses_abcdefghijklm…".length);
  });

  test("the spark row is as wide as sparkWidth asks for, and still fits", () => {
    const source = { ...FULL, spark: Array.from({ length: 32 }, (_, index) => index + 1) };
    const cases: ReadonlyArray<readonly [number, string]> = [
      [2, "▇█"],
      [12, "▅▅▆▆▆▆▆▇▇▇▇█"],
      [16, "▄▄▅▅▅▅▆▆▆▆▆▇▇▇▇█"],
      [24, "▂▃▃▃▃▄▄▄▄▄▅▅▅▅▆▆▆▆▆▇▇▇▇█"],
    ];
    for (const [sparkWidth, shape] of cases) {
      const config = {
        ...DEFAULT_CONFIG,
        sidebar: { ...DEFAULT_CONFIG.sidebar, rows: ["spark"] },
        layout: { ...DEFAULT_CONFIG.layout, sparkWidth },
      };
      const [row] = sidebarLines(config, source).slice(config.sidebar.lines.length);
      expect(shape.length).toBe(sparkWidth);
      expect(row).toBe(`spark     ${shape}`);
      expect(row!.length).toBeLessThanOrEqual(BUDGET);
    }
  });

  test("the spark row clamps below its minimum width and saturates past the sample count", () => {
    const source = { ...FULL, spark: Array.from({ length: 32 }, (_, index) => index + 1) };
    const fullShape = "▁▁▁▁▂▂▂▂▂▃▃▃▃▄▄▄▄▄▅▅▅▅▆▆▆▆▆▇▇▇▇█";
    expect(fullShape.length).toBe(32);
    const cases: ReadonlyArray<readonly [number, string]> = [
      [1, "▇█"],
      [32, fullShape],
      [64, fullShape],
    ];
    for (const [sparkWidth, shape] of cases) {
      const config = {
        ...DEFAULT_CONFIG,
        sidebar: { ...DEFAULT_CONFIG.sidebar, rows: ["spark"] },
        layout: { ...DEFAULT_CONFIG.layout, sparkWidth },
      };
      const [row] = sidebarLines(config, source).slice(config.sidebar.lines.length);
      expect(row).toBe(`spark     ${shape}`);
    }
  });

  test("a populated go row fits, reset hint and all", () => {
    const live = normalizeGoUsage({
      usage: {
        rolling: { status: "ok", percent: 0 },
        weekly: { status: "ok", percent: 79 },
        monthly: { status: "ok", percent: 39 },
      },
    });
    expect(overBudget({ ...FULL, go: live }, ["go"])).toEqual([]);
    const flagged = { windows: [{ id: "1w", ratio: 0.95, resetAtMs: Date.now() + 2 * 3_600_000 }] };
    expect(overBudget({ ...FULL, go: flagged }, ["go"])).toEqual([]);
  });

  test("the all-flagged worst case fits on a single reset hint", () => {
    const allFlagged = {
      windows: [
        { id: "5h", ratio: 1, resetAtMs: Date.now() + 30 * 86_400_000 },
        { id: "1w", ratio: 1, resetAtMs: Date.now() + 30 * 86_400_000 },
        { id: "1m", ratio: 1, resetAtMs: Date.now() + 30 * 86_400_000 },
      ],
    };
    expect(overBudget({ ...FULL, go: allFlagged }, ["go"])).toEqual([]);
    const config = { ...DEFAULT_CONFIG, sidebar: { ...DEFAULT_CONFIG.sidebar, rows: ["go"] } };
    const [row] = sidebarLines(config, { ...FULL, go: allFlagged }).slice(config.sidebar.lines.length);
    expect(row!.length).toBeLessThanOrEqual(BUDGET);
    expect(row!.match(/ · /g)).toHaveLength(1);
  });

  test("no row wraps when the caution row is at its longest", () => {
    for (const text of [
      "● shell running 8m41s",
      "● read ×3 identical",
      "● shell failing ×3",
      "▲ no progress 11m",
      "● delegate_task failing ×12",
    ]) {
      expect(overBudget({ ...FULL, caution: text })).toEqual([]);
    }
  });

  test("the merged cost row fits too, which is the one that broke", () => {
    expect(overBudget({ ...FULL, tree: { cost: 0.2447, count: 2 } })).toEqual([]);
    for (const tree of [
      { cost: 0.2447, count: 2 },
      { cost: 1.2345, count: 12 },
      { cost: 128.42, count: 137 },
    ]) {
      expect(overBudget({ ...FULL, tree })).toEqual([]);
    }
  });

  test("every single field fits on its own", () => {
    const silent = { ...DEFAULT_CONFIG, sidebar: { ...DEFAULT_CONFIG.sidebar, persist: false } };
    const rows = sidebarLines(silent).slice(silent.sidebar.lines.length);
    expect(rows).toEqual([
      "spend     $0.000",
      "project   $0.000",
      "tokens    0 in · 0 out",
      "cache     0 read",
      "context   ~0 used",
      "elapsed   0s",
      "tps       0 tok/s",
    ]);
    for (const field of DEFAULT_CONFIG.sidebar.rows) {
      expect(overBudget(FULL, [field])).toEqual([]);
    }
  });

  test("a row that legitimately cannot be shortened is the only one allowed to be long", () => {
    const long = overBudget({
      ...FULL,
      perms: {
        count: 1,
        action: "read",
        resource: "/very/long/path/to/a/config/file/that/needs/clipping/opencode.jsonc",
      },
    });
    expect(long).toEqual([]);
  });
});

describe("the caution row aligns in cells", () => {
  const LABEL_WIDTH = 10;
  const ENVELOPE = 38;
  const RAIL = {
    ...DEFAULT_CONFIG,
    sidebar: { ...DEFAULT_CONFIG.sidebar, rows: ["caution"] },
    layout: { ...DEFAULT_CONFIG.layout, labelWidth: LABEL_WIDTH },
    caution: { ...DEFAULT_CONFIG.caution, enabled: true },
  };

  const STATES = [
    {
      name: "watch",
      glyph: WATCH_GLYPH,
      source: {
        caution: cautionMark({ kind: "silent-turn", severity: "watch", elapsedMs: 660_000, key: "w" }),
      } as StatSource,
    },
    {
      name: "caution",
      glyph: CAUTION_GLYPH,
      source: {
        caution: cautionMark({
          kind: "hung-shell",
          severity: "caution",
          tool: "shell",
          elapsedMs: 521_000,
          key: "c",
        }),
      } as StatSource,
    },
  ];

  test("the words after the mark begin at one cell offset in every state", () => {
    const offsets = STATES.map(({ name, glyph, source }) => {
      const [line] = sidebarLines(RAIL, source).filter((row) => row.startsWith("caution"));
      expect(line, `${name} row missing`).toBeDefined();
      expect(line!.slice(0, LABEL_WIDTH)).toBe("caution   ");
      expect(stringWidth(line!)).toBeLessThanOrEqual(ENVELOPE);
      return stringWidth(line!.slice(0, LABEL_WIDTH + glyph.length));
    });
    console.log("caution row cell offsets (watch, caution):", offsets);
    expect(offsets).toEqual([11, 11]);
  });

  test("every severity mark is exactly one cell wide", () => {
    expect(stringWidth(CAUTION_GLYPH)).toBe(1);
    expect(stringWidth(WATCH_GLYPH)).toBe(1);
    expect(stringWidth("\u26A0")).toBe(2);
  });

  test("the mark rides a coloured run and the words keep the row's colour", () => {
    const [watch, caution] = STATES;
    const line = railLines(RAIL, caution!.source).find((row) => row.field === "caution");
    expect(line).toBeDefined();
    expect(line!.text).toBe(line!.segments!.map((segment) => segment.text).join(""));
    expect(line!.segments![1]).toEqual({ text: CAUTION_GLYPH, tone: "error" });

    const watchLine = railLines(RAIL, watch!.source).find((row) => row.field === "caution");
    expect(watchLine!.segments![1]).toEqual({ text: WATCH_GLYPH, tone: "warning" });
  });
});
