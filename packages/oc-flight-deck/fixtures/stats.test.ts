import { describe, expect, test } from "bun:test";
import { normalizeGoUsage } from "../src/tui/go-usage.js";
import { clip, formatCost, formatCount, formatDuration, fuelBar, isStatField, sparkline, statLine, statRows, statSegments, turnKey, turnSpan, unionSpanMs, unionSpanTotals } from "../src/tui/stats.js";
import { canonicalField } from "../src/tui/stat-fields.js";
import { settledAverageRate, smoothTpsRate, tpsNeedsRepaint } from "../src/tui/throughput.js";

const LIVE_SESSION = {
  agent: "orchestrator",
  model: { id: "deepseek-v4.1-flash", providerID: "opencode-go", variant: "high" },
  cost: 0.2246,
  tokens: { input: 533201, output: 91342, reasoning: 174857, cache: { read: 31974784, write: 0 } },
  branch: "main",
};

describe("flight deck live rows", () => {
  test("formats counts short enough for a narrow rail", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(940)).toBe("940");
    expect(formatCount(75683)).toBe("76k");
    expect(formatCount(517512)).toBe("518k");
    expect(formatCount(29174144)).toBe("29.2M");
    expect(formatCount(31974784)).toBe("32M");
  });

  test("keeps a third decimal below a dollar so a cheap run never reads $0.00", () => {
    expect(formatCost(0)).toBe("$0.000");
    expect(formatCost(0.1913)).toBe("$0.191");
    expect(formatCost(0.5)).toBe("$0.500");
    expect(formatCost(1.5)).toBe("$1.50");
    expect(formatCost(12.345)).toBe("$12.35");
  });

  test("formats durations at the scale a session actually runs", () => {
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(14 * 60_000)).toBe("14m00s");
    expect(formatDuration(8 * 60_000 + 41_000)).toBe("8m41s");
    expect(formatDuration(61_000)).toBe("1m01s");
    expect(formatDuration(2 * 3_600_000 + 14 * 60_000)).toBe("2h14m00s");
    expect(formatDuration(2 * 3_600_000 + 14 * 60_000 + 37_000)).toBe("2h14m37s");
    expect(formatDuration(3 * 3_600_000)).toBe("3h00m00s");
  });

  test("renders the default panel from a real session snapshot", () => {
    expect(
      statRows(["agent", "model", "branch", "cost", "total", "tokens", "cache"], {
        ...LIVE_SESSION,
        tree: { cost: 0.2447, count: 2 },
      }),
    ).toEqual([
      "agent     orchestrator",
      "model     deepseek-v4.1-flash · high",
      "branch    main",
      "cost      $0.225",
      "total     $0.245 · 2 subagents",
      "tokens    533k in · 91k out",
      "cache     98% hit · 32M read",
    ]);
  });

  test("spend merges the subagent total only when nothing else shows it", () => {
    const source = { cost: 0.2246, tree: { cost: 0.2447, count: 2 } };

    expect(statLine("spend", source)).toBe("spend     $0.245 · 2 subagents");
    expect(statLine("spend", source, { hasLifetimeRow: true })).toBe("spend     $0.225");

    expect(statLine("spend", { cost: 0.1913 })).toBe("spend     $0.191");
    expect(statLine("spend", { cost: 0.1913, tree: { cost: 0.1913, count: 0 } })).toBe("spend     $0.191");
    expect(statLine("spend", { cost: 0.2, tree: { cost: 0.2, count: 1 } })).toBe("spend     $0.200");
    expect(statLine("spend", { cost: 0.2, tree: { cost: 0.25, count: 1 } })).toBe("spend     $0.250 · 1 subagent");
  });

  test("renames a row's label from the layout hint, in both renderers", () => {
    const labels = { spend: "session", lifetime: "lifetime" } as const;
    const source = {
      cost: 0.1913,
      agent: "build",
      sessionId: "ses_x",
      caution: "▲ x",
      go: { windows: [{ id: "5h", ratio: 0.1 }] },
    };
    expect(statLine("spend", source, { labels })).toBe("session   $0.191");
    expect(statRows(["spend"], source, { labels })).toEqual(["session   $0.191"]);
    expect(statLine("lifetime", { tree: { cost: 0.9, count: 3 } }, { labels })).toBe(
      "lifetime  $0.900 · 3 subagents",
    );
    expect(statLine("agent", source, { labels })).toBe("agent     build");
    expect(statLine("ses", source, { labels })).toBe("session   ses_x");

    const renaming = { ...labels, caution: "announce", go: "quota" };
    expect(statSegments("caution", source, { labels: renaming })?.[0]?.text).toBe("announce  ");
    expect(statSegments("go", source, { labels: renaming })?.[0]?.text).toBe("quota     ");
  });

  test("draws the family total with its subagent count, childless included", () => {
    expect(statLine("total", { cost: 0.2 })).toBe("total     $0.000 · 0 subagents");
    expect(statLine("total", { cost: 0.2, tree: { cost: 0.2, count: 0 } })).toBe("total     $0.200 · 0 subagents");
    expect(statLine("total", { tree: { cost: 0.2447, count: 1 } })).toBe("total     $0.245 · 1 subagent");
    expect(statLine("total", { tree: { cost: 0.9, count: 3 } })).toContain("3 subagents");
  });

  test("reads context occupancy from the last request, not the running total", () => {
    expect(statLine("context", { context: { used: 218_000 } })).toBe("context   ~218k used");
    expect(statLine("context", { context: { used: 218_000, limit: 1_000_000 } })).toBe(
      "context   ██░░░░░░░░ ~22%",
    );
    expect(statLine("context", { context: { used: 0 } })).toBe("context   ~0 used");
    expect(statLine("context", {})).toBe("context   ~0 used");
  });

  test("shows elapsed as a zero rate until a turn is recorded", () => {
    expect(statLine("elapsed", { elapsedMs: 2 * 3_600_000 + 14 * 60_000 })).toBe("elapsed   2h14m00s");
    expect(statLine("elapsed", { elapsedMs: 0 })).toBe("elapsed   0s");
    expect(statLine("elapsed", {})).toBe("elapsed   0s");
    expect(statLine("turns", { turns: 42 })).toBe("turns     42");
    expect(statLine("turns", { turns: 0 })).toBeUndefined();
  });

  test("shows reasoning tokens, including the zero when the model emitted none", () => {
    expect(statLine("reasoning", { tokens: { reasoning: 174857 } })).toBe("reasoning 175k");
    expect(statLine("reasoning", { tokens: { reasoning: 0 } })).toBe("reasoning 0");
    expect(statLine("reasoning", {})).toBe("reasoning 0");
  });

  test("falls back to a raw cache read when the hit ratio is underivable", () => {
    expect(statLine("cache", { tokens: { cache: { read: 1000 } } })).toBe("cache     1k read");
  });

  test("draws a billion-scale cache read with its unit, not as thousands of millions", () => {
    expect(statLine("cache", { tokens: { input: 22_900_000, cache: { read: 1_769_100_000 } } })).toBe("cache     99% hit · 1.8B read");
  });

  test("draws a zero cache read instead of hiding it", () => {
    expect(statLine("cache", { tokens: { input: 500, cache: { read: 0 } } })).toBe(
      "cache     0% hit · 0 read",
    );
    expect(statLine("cache", { tokens: { cache: { read: 0 } } })).toBe("cache     0 read");
    expect(statLine("cache", { tokens: {} })).toBe("cache     0 read");
    expect(statLine("cache", {})).toBe("cache     0 read");
  });

  test("omits a row instead of inventing a placeholder", () => {
    expect(statLine("branch", {})).toBeUndefined();
    expect(statLine("agent", {})).toBeUndefined();
    expect(statRows(["agent", "cost"], {}, { persist: false })).toEqual(["cost      $0.000"]);
    expect(statRows(["agent", "cost"], {})).toEqual(["cost      $0.000"]);
  });

  test("shows the model without a variant when the host omits one", () => {
    expect(statLine("model", { model: { id: "gpt-5" } })).toBe("model     gpt-5");
  });

  test("animates the status glyph while anything is working, not just the session", () => {
    expect(statLine("status", { status: "idle" })).toBe("status    ○ idle");
    expect(statLine("status", { status: "running", frame: 0 })).toBe("status    ⠋ running");
    expect(statLine("status", { status: "running", frame: 1 })).toBe("status    ⠙ running");
    expect(statLine("status", { status: "running", frame: 10 })).toBe("status    ⠋ running");
    expect(statLine("status", { status: "idle", busy: true, frame: 2 })).toBe("status    ⠹ running");
    expect(statLine("status", { busy: true, frame: 0 })).toBe("status    ⠋ running");
    expect(statLine("status", { status: "idle", busy: false })).toBe("status    ○ idle");
    expect(statLine("status", { status: "running", busy: false, frame: 0 })).toBe("status    ○ idle");
    expect(statLine("status", { busy: true, frame: 2.7 })).toBe("status    ⠹ running");
    expect(statLine("status", { busy: true, frame: "x" })).toBe("status    ⠋ running");
    expect(statLine("status", { status: "idle", busy: true, paused: true, frame: 0 })).toBe("status    ‖ paused");
    expect(statLine("status", { paused: true, frame: 0 }, { pausedGlyph: "||" })).toBe("status    || paused");
    expect(statLine("status", {})).toBeUndefined();
  });

  test("names what is waiting for approval, not just how many", () => {
    expect(statLine("perms", {})).toBeUndefined();
    expect(statLine("perms", { perms: { count: 0 } })).toBeUndefined();
    expect(statLine("perms", { perms: { count: 1, action: "shell", resource: "npm publish" } })).toBe(
      "perms     shell · npm publish",
    );
    expect(statLine("perms", { perms: { count: 3, action: "shell" } })).toBe("perms     3 waiting · shell");
    expect(statLine("perms", { perms: { count: 3 } })).toBe("perms     3 waiting");
    expect(statLine("perms", { perms: { count: 1, action: "edit" } })).toBe("perms     edit");
    expect(statLine("perms", { perms: { count: 1 } })).toBe("perms     1 waiting");
  });

  test("shortens a long resource with a visible ellipsis, never silently", () => {
    const line = statLine("perms", {
      perms: { count: 1, action: "read", resource: "/very/long/path/to/a/config/file/that/needs/clipping/opencode.jsonc" },
    });
    expect(line).toContain("…");
    expect(line?.length).toBeLessThan(45);
    expect(clip("short", 22)).toBe("short");
  });

  test("reports project spend, naming the session count only when it adds meaning", () => {
    expect(statLine("project", { project: { cost: 0.5 } })).toBe("project   $0.500");
    expect(statLine("project", { project: { cost: 1.482, count: 12 } })).toBe("project   $1.48 · 12 sessions");
    expect(statLine("project", { project: { cost: 1.482, count: 1 } })).toBe("project   $1.48");
    expect(statLine("project", {})).toBe("project   $0.000");
  });

  test("reports the realtime estimate in rt mode", () => {
    expect(statLine("tps", { tps: { rt: 106.3, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       106 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       106 tok/s");
    expect(statLine("tps", { tps: { rt: 106.5, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       107 tok/s");
    expect(statLine("tps", { tps: { rt: 0, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 999 } }, { tpsDisplay: "rt" })).toBe("tps       106 tok/s");
  });

  test("draws the settled-turn average when selected", () => {
    expect(statLine("tps", { tps: { rt: 106, avg: 41.4 } }, { tpsDisplay: "avg" })).toBe("tps       41 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 41.5 } }, { tpsDisplay: "avg" })).toBe("tps       42 tok/s");
    expect(statLine("tps", { tps: { rt: 999, avg: 41 } }, { tpsDisplay: "avg" })).toBe("tps       41 tok/s");
  });

  test("draws both figures on one line in both mode", () => {
    expect(statLine("tps", { tps: { rt: 106.4, avg: 41.4 } }, { tpsDisplay: "both" })).toBe(
      "tps       106 rt · 41 avg",
    );
    expect(statLine("tps", { tps: { rt: 0.4, avg: 41 } }, { tpsDisplay: "both" })).toBe("tps       0 rt · 41 avg");
    expect(statLine("tps", { tps: { rt: 106, avg: undefined } }, { tpsDisplay: "both" })).toBe(
      "tps       106 rt · 0 avg",
    );
    expect(statLine("tps", { tps: { rt: 106, avg: 0.4 } }, { tpsDisplay: "both" })).toBe("tps       106 rt · 0 avg");
    expect(statLine("tps", { tps: { rt: 106, avg: 0 } }, { tpsDisplay: "both" })).toBe("tps       106 rt · 0 avg");
    expect(statLine("tps", { tps: { rt: undefined, avg: undefined } }, { tpsDisplay: "both" })).toBe(
      "tps       0 rt · 0 avg",
    );
    expect(statLine("tps", { tps: { rt: 0, avg: 0 } }, { tpsDisplay: "both" })).toBe("tps       0 rt · 0 avg");
  });

  test("appends the observed time to first token to the both line, and only then", () => {
    expect(statLine("tps", { tps: { rt: 83.4, avg: 38.2, ttft: 1.23 } }, { tpsDisplay: "both" })).toBe(
      "tps       83 rt · 38 avg · 1.2s ttft",
    );
    expect(statLine("tps", { tps: { rt: 83.4, avg: 38.2 } }, { tpsDisplay: "both" })).toBe(
      "tps       83 rt · 38 avg",
    );
    expect(statLine("tps", { tps: { rt: 83, avg: 38, ttft: Number.NaN } }, { tpsDisplay: "both" })).toBe(
      "tps       83 rt · 38 avg",
    );
    expect(statLine("tps", { tps: { rt: 106, avg: undefined, ttft: 1.2 } }, { tpsDisplay: "both" })).toBe(
      "tps       106 rt · 0 avg",
    );
    expect(statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "rt" })).toBe("tps       83 tok/s · 1.2s ttft");
    expect(statLine("tps", { tps: { rt: 0, ttft: 1.2 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { ttft: 0 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "avg" })).toBe("tps       38 tok/s");
  });

  test("draws an honest zero rate instead of hiding the tps row", () => {
    expect(statLine("tps", { tps: { rt: 0, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: Number.NaN, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 0.4, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 0.5, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       1 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: undefined } }, { tpsDisplay: "avg" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 0 } }, { tpsDisplay: "avg" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 0.4 } }, { tpsDisplay: "avg" })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 0.5 } }, { tpsDisplay: "avg" })).toBe("tps       1 tok/s");
    expect(statLine("tps", { tps: 106 })).toBe("tps       0 tok/s");
    expect(statLine("tps", {})).toBe("tps       0 tok/s");
  });

  test("hides the ttft segment in every mode when the toggle is off", () => {
    expect(
      statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "both", tpsTtft: false }),
    ).toBe("tps       83 rt · 38 avg");
    expect(
      statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "rt", tpsTtft: false }),
    ).toBe("tps       83 tok/s");
    expect(
      statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "avg", tpsTtft: false }),
    ).toBe("tps       38 tok/s");
    expect(statLine("tps", { tps: { rt: 0, ttft: 1.2 } }, { tpsDisplay: "rt", tpsTtft: false })).toBe(
      "tps       0 tok/s",
    );
    expect(statLine("tps", { tps: { ttft: 1.2 } }, { tpsDisplay: "rt", tpsTtft: false })).toBe("tps       0 tok/s");
    expect(statLine("tps", { tps: { rt: 0, avg: 38, ttft: 1.2 } }, { tpsDisplay: "both", tpsTtft: false })).toBe(
      "tps       0 rt · 38 avg",
    );
  });

  test("keeps the observed ttft beside a positive rate when the toggle is on", () => {
    expect(
      statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "both", tpsTtft: true }),
    ).toBe("tps       83 rt · 38 avg · 1.2s ttft");
    expect(
      statLine("tps", { tps: { rt: 83, avg: 38, ttft: 1.2 } }, { tpsDisplay: "rt", tpsTtft: true }),
    ).toBe("tps       83 tok/s · 1.2s ttft");
    expect(statLine("tps", { tps: { rt: 0, ttft: 1.2 } }, { tpsDisplay: "rt", tpsTtft: true })).toBe(
      "tps       0 tok/s",
    );
    expect(statLine("tps", { tps: { ttft: 0 } }, { tpsDisplay: "rt", tpsTtft: true })).toBe("tps       0 tok/s");
  });

  test("labels both single-figure modes from the configured label", () => {
    expect(statLine("tps", { tps: { rt: 106.3, avg: 41 } }, { tpsDisplay: "rt" })).toBe("tps       106 tok/s");
    expect(statLine("tps", { tps: { rt: 106, avg: 41.4 } }, { tpsDisplay: "avg" })).toBe("tps       41 tok/s");
    expect(statLine("tps", { tps: { rt: 106.3, avg: 41 } }, { tpsDisplay: "rt", tpsLabel: "rt" })).toBe("tps       106 rt");
    expect(statLine("tps", { tps: { rt: 106, avg: 41.4 } }, { tpsDisplay: "avg", tpsLabel: "rt" })).toBe("tps       41 rt");
    expect(statLine("tps", { tps: { rt: 106, avg: 41 } }, { tpsDisplay: "both", tpsLabel: "rt" })).toBe(
      "tps       106 rt · 41 avg",
    );
  });

  test("draws recent turn sizes as a sparkline", () => {
    expect(sparkline([])).toBe("");
    expect(sparkline([0, 0])).toBe("▁▁");
    expect(sparkline([100])).toBe("█");
    expect(sparkline([1, 2, 3, 4, 5, 6, 7, 8])).toBe("▁▂▃▄▅▆▇█");
    expect(statLine("spark", { spark: [1, 8, 4] })).toBe("spark     ▁█▄");
    expect(statLine("spark", { spark: [5] })).toBeUndefined();
  });

  test("draws the context gauge at both extremes", () => {
    expect(fuelBar(0)).toBe("░░░░░░░░░░");
    expect(fuelBar(0.5)).toBe("█████░░░░░");
    expect(fuelBar(1)).toBe("██████████");
    expect(fuelBar(2)).toBe("██████████");
  });

  test("ignores host data of the wrong shape rather than throwing", () => {
    expect(statLine("agent", { agent: 42 })).toBeUndefined();
    expect(statLine("model", { model: "deepseek" })).toBeUndefined();
    expect(statLine("cost", { cost: Number.NaN })).toBe("cost      $0.000");
    expect(statLine("cost", { cost: -1 })).toBe("cost      $0.000");
    expect(statLine("tokens", { tokens: { input: -5 } })).toBe("tokens    0 in · 0 out");
    expect(statLine("tokens", { tokens: "518k" })).toBe("tokens    0 in · 0 out");
    expect(statLine("unknown-field", {})).toBeUndefined();
  });
});

describe("the go usage row", () => {
  const NOW = Date.parse("2026-09-27T00:00:00.000Z");

  const live = () =>
    normalizeGoUsage({
      usage: {
        rolling: { status: "ok", percent: 0, resetsAt: "2026-09-26T13:07:26.662Z" },
        weekly: { status: "ok", percent: 79, resetsAt: "2026-09-28T00:00:00.000Z" },
        monthly: { status: "ok", percent: 39, resetsAt: "2026-10-24T02:24:22.000Z" },
      },
    });

  test("draws the three live windows in fixed 5h → 1w → 1m order", () => {
    expect(statLine("go", { go: live() })).toBe("go        ○ 0 ◕ 79 ◑ 39");
  });

  test("renders the windows in order however the payload lists them", () => {
    const scrambled = {
      windows: [
        { id: "1m", ratio: 0.39 },
        { id: "5h", ratio: 0 },
        { id: "1w", ratio: 0.79 },
      ],
    };
    expect(statLine("go", { go: scrambled })).toBe("go        ○ 0 ◕ 79 ◑ 39");
  });

  test("the plain string is the exact join of the coloured segments", () => {
    const source = { go: live() };
    const line = statLine("go", source);
    const segments = statSegments("go", source);
    expect(segments).toBeDefined();
    expect(line).toBe("go        ○ 0 ◕ 79 ◑ 39");
    expect(segments!.map((segment) => segment.text).join("")).toBe(line!);
  });

  test("flags only the window at or above the error ratio", () => {
    const source = {
      go: {
        windows: [
          { id: "5h", ratio: 0 },
          { id: "1w", ratio: 0.95, resetAtMs: NOW + 2 * 3_600_000 },
          { id: "1m", ratio: 0.39 },
        ],
      },
    };
    const segments = statSegments("go", source, { nowMs: NOW })!;
    expect(segments.filter((segment) => segment.tone !== undefined)).toEqual([
      { text: "● 95", tone: "error" },
      { text: " · 2h", tone: "error" },
    ]);
    expect(segments.map((segment) => segment.text).join("")).toBe("go        ○ 0 ● 95 · 2h ◑ 39");
  });

  test("shows the reset suffix on the flagged window and nowhere else", () => {
    const source = {
      go: {
        windows: [
          { id: "5h", ratio: 0.79, resetAtMs: NOW + 2 * 3_600_000 },
          { id: "1w", ratio: 0.95, resetAtMs: NOW + 2 * 3_600_000 },
        ],
      },
    };
    const line = statLine("go", source, { nowMs: NOW })!;
    expect(line).toBe("go        ◕ 79 ● 95 · 2h");
    expect(line.match(/ · /g)).toHaveLength(1);
  });

  test("draws a reset hint on the worst flagged window only", () => {
    const source = {
      go: {
        windows: [
          { id: "5h", ratio: 1, resetAtMs: NOW + 3_600_000 },
          { id: "1w", ratio: 0.95, resetAtMs: NOW + 2 * 86_400_000 },
          { id: "1m", ratio: 0.95, resetAtMs: NOW + 30 * 86_400_000 },
        ],
      },
    };
    const line = statLine("go", source, { nowMs: NOW })!;
    expect(line.match(/ · /g)).toHaveLength(1);
    expect(line).toBe("go        ● 100 · 1h ● 95 ● 95");
  });

  test("puts the reset hint on the worst flagged window, not the earliest", () => {
    const source = {
      go: {
        windows: [
          { id: "5h", ratio: 0.9, resetAtMs: NOW + 3_600_000 },
          { id: "1m", ratio: 1, resetAtMs: NOW + 3 * 3_600_000 },
        ],
      },
    };
    const line = statLine("go", source, { nowMs: NOW })!;
    expect(line.match(/ · /g)).toHaveLength(1);
    expect(line).toBe("go        ● 90 ● 100 · 3h");
  });

  test("breaks a ratio tie toward the earlier fixed window", () => {
    const source = {
      go: {
        windows: [
          { id: "5h", ratio: 0.95, resetAtMs: NOW + 3_600_000 },
          { id: "1w", ratio: 0.95, resetAtMs: NOW + 2 * 86_400_000 },
        ],
      },
    };
    const line = statLine("go", source, { nowMs: NOW })!;
    expect(line.match(/ · /g)).toHaveLength(1);
    expect(line).toBe("go        ● 95 · 1h ● 95");
  });

  test("draws a real zero and falls back to the skeleton with no data", () => {
    expect(statLine("go", { go: { windows: [{ id: "5h", ratio: 0 }] } })).toBe("go        ○ 0");
    expect(statLine("go", {})).toBeUndefined();
    expect(statRows(["go"], {}, { persist: true })).toEqual(["go        ○ 0 ○ 0 ○ 0"]);
  });
});
describe("number boundaries", () => {
  test("promotes a rounded 1000 to the next unit at every boundary up to the T ceiling", () => {
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1_000)).toBe("1k");
    expect(formatCount(999_499)).toBe("999k");
    expect(formatCount(999_500)).toBe("1M");
    expect(formatCount(999_999)).toBe("1M");
    expect(formatCount(1_000_000)).toBe("1M");
    expect(formatCount(1_050_000)).toBe("1.1M");
    expect(formatCount(22_900_000)).toBe("22.9M");
    expect(formatCount(31_974_784)).toBe("32M");
    expect(formatCount(999_949_999)).toBe("999.9M");
    expect(formatCount(999_950_000)).toBe("1B");
    expect(formatCount(999_999_999)).toBe("1B");
    expect(formatCount(1_000_000_000)).toBe("1B");
    expect(formatCount(1_769_100_000)).toBe("1.8B");
    expect(formatCount(999_949_999_999)).toBe("999.9B");
    expect(formatCount(999_950_000_000)).toBe("1T");
    expect(formatCount(1_000_000_000_000)).toBe("1T");
    expect(formatCount(1_000_000_000_000_000)).toBe("1000T");
  });

  test("every magnitude renders as short digits plus one unit, never two", () => {
    for (let power = 3; power <= 14; power += 1) {
      const text = formatCount(10 ** power);
      expect(text).toMatch(/^\d+(\.\d)?[kMBT]$/);
      expect(text).not.toMatch(/\d{4,}/);
    }
    for (const n of [1_000_000, 1_000_000_000, 1_000_000_000_000]) {
      const text = formatCount(n * 0.9995);
      expect(text).toMatch(/^\d+(\.\d)?[kMBT]$/);
      expect(text).not.toMatch(/\d{4,}/);
    }
  });

  test("never cuts a surrogate pair in half", () => {
    expect(clip("😀".repeat(9), 4)).toBe("😀…");
    expect(clip("😀".repeat(9), 5)).toBe("😀😀…");
    expect(clip("short", 18)).toBe("short");
    expect(clip("😀", 18)).toBe("😀");
  });
});

describe("host text is flattened before it is drawn", () => {
  test("strips an escape sequence out of a permission resource", () => {
    expect(statLine("perms", { perms: { count: 1, action: "shell", resource: "a\u001b[31mb" } })).toBe(
      "perms     shell · a [31mb",
    );
  });

  test("keeps a newline in a branch name from breaking the row", () => {
    expect(statLine("branch", { branch: "ma\nin" })).toBe("branch    ma in");
  });

  test("flattens a control character inside a tool name", () => {
    expect(statLine("caution", { caution: "● sh\u0007ell running" })).toBe("caution   ● sh ell running");
  });
});

function shuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0;
  for (let index = out.length - 1; index > 0; index -= 1) {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    const swap = state % (index + 1);
    const current = out[index];
    const target = out[swap];
    if (current === undefined || target === undefined) continue;
    out[index] = target;
    out[swap] = current;
  }
  return out;
}

describe("active-work throughput", () => {
  const NOW = 1_800_000_000_000;

  test("resolves a turn span from the timestamp rungs, ending at streamed", () => {
    expect(turnSpan(1_000, 5_000, 4_000, NOW)).toEqual({ start: 1_000, end: 4_000 });
    expect(turnSpan(1_000, 5_000, undefined, NOW)).toEqual({ start: 1_000, end: 5_000 });
    expect(turnSpan(1_000, undefined, undefined, NOW)).toEqual({ start: 1_000, end: NOW });
    expect(turnSpan(undefined, 5_000, 4_000, NOW)).toBeUndefined();
    expect(turnSpan("nope", 5_000, 4_000, NOW)).toBeUndefined();
    expect(turnSpan(1_000, undefined, undefined, Number.NaN)).toBeUndefined();
  });

  test("clamps a backwards clock to a zero-length span, never negative", () => {
    expect(turnSpan(5_000, 1_000, undefined, NOW)).toEqual({ start: 5_000, end: 5_000 });
    expect(unionSpanTotals([{ key: "a", tokens: 10, start: 5_000, end: 1_000 }])).toEqual({
      tokens: 10,
      unionMs: 0,
    });
  });

  test("returns zero tokens and zero time when there is nothing to sum", () => {
    expect(unionSpanTotals([])).toEqual({ tokens: 0, unionMs: 0 });
    expect(unionSpanTotals([{ key: "a", tokens: 0, start: 0, end: 5_000 }])).toEqual({
      tokens: 0,
      unionMs: 5_000,
    });
  });

  test("merges overlap and touch into one union, leaving gaps out", () => {
    expect(
      unionSpanTotals([
        { key: "a", tokens: 60, start: 0, end: 1_000 },
        { key: "b", tokens: 40, start: 500, end: 2_000 },
      ]),
    ).toEqual({ tokens: 100, unionMs: 2_000 });
    expect(
      unionSpanTotals([
        { key: "a", tokens: 100, start: 0, end: 1_000 },
        { key: "b", tokens: 100, start: 1_000, end: 2_000 },
      ]),
    ).toEqual({ tokens: 200, unionMs: 2_000 });
    expect(
      unionSpanTotals([
        { key: "a", tokens: 100, start: 0, end: 1_000 },
        { key: "b", tokens: 100, start: 60_000, end: 61_000 },
      ]),
    ).toEqual({ tokens: 200, unionMs: 2_000 });
  });

  test("adds reasoning to the numerator alongside output", () => {
    expect(unionSpanTotals([{ key: "a", tokens: 60, reasoning: 40, start: 0, end: 1_000 }])).toEqual({
      tokens: 100,
      unionMs: 1_000,
    });
    expect(unionSpanTotals([{ key: "a", reasoning: 120, start: 0, end: 2_000 }])).toEqual({
      tokens: 120,
      unionMs: 2_000,
    });
    expect(unionSpanTotals([{ key: "a", reasoning: 0, start: 0, end: 2_000 }])).toEqual({
      tokens: 0,
      unionMs: 2_000,
    });
  });

  test("counts a stamped turn that produced no tokens in the denominator", () => {
    const spans = [
      { key: "producing", tokens: 100, start: 0, end: 2_000 },
      { key: "empty", tokens: 0, start: 2_000, end: 4_000 },
    ];
    expect(unionSpanTotals(spans)).toEqual({ tokens: 100, unionMs: 4_000 });
  });

  test("counts an identical duplicate once on both sides", () => {
    const turn = { key: "id:msg_1", tokens: 120, start: 0, end: 1_000 };
    expect(unionSpanTotals([turn, turn, turn])).toEqual({ tokens: 120, unionMs: 1_000 });
  });

  test("dedups by identity, so a conflicting repeat cannot widen the span", () => {
    expect(
      unionSpanTotals([
        { key: "id:msg_1", tokens: 60, start: 0, end: 1_000 },
        { key: "id:msg_1", tokens: 60, start: 0, end: 9_000 },
      ]),
    ).toEqual({ tokens: 60, unionMs: 1_000 });
  });

  test("builds the dedup key from the id, else the record tuple", () => {
    expect(turnKey("msg_1", 1, 2, 3)).toBe("id:msg_1");
    expect(turnKey(undefined, 1, 2, 3)).toBe(turnKey(undefined, 1, 2, 3));
    expect(turnKey(undefined, 1, 2, 3)).not.toBe(turnKey(undefined, 1, 2, 4));
    expect(turnKey(undefined, 1, 2, 3)).not.toBe(turnKey(undefined, 9, 2, 3));
  });

  test("gives the same answer whatever order the turns arrive in", () => {
    const spans = [
      { key: "a", tokens: 60, start: 5_000, end: 9_000 },
      { key: "b", tokens: 40, start: 0, end: 3_000 },
      { key: "c", tokens: 90, start: 7_000, end: 12_000 },
    ];
    const expected = { tokens: 190, unionMs: 10_000 };
    expect(unionSpanTotals(spans)).toEqual(expected);
    expect(unionSpanTotals([...spans].reverse())).toEqual(expected);
    expect(unionSpanTotals(shuffle(spans, 7))).toEqual(expected);
  });

  test("property: the union stays inside the time actually available", () => {
    for (let seed = 1; seed <= 250; seed += 1) {
      const count = 1 + ((seed * 7) % 10);
      const spans: Array<{ key: string; tokens: number; start: number; end: number }> = [];
      for (let index = 0; index < count; index += 1) {
        const start = NOW - 1 - ((seed * 131 + index * 977) % 60_000);
        const width = 1 + ((seed * 17 + index * 53) % 5_000);
        spans.push({
          key: `s${seed}-${index}`,
          tokens: 1 + ((seed * 13 + index * 29) % 500),
          start,
          end: Math.min(NOW, start + width),
        });
      }
      const earliest = Math.min(...spans.map((span) => span.start));
      const forward = unionSpanTotals(spans);
      expect(forward.unionMs).toBeGreaterThanOrEqual(0);
      expect(forward.unionMs).toBeLessThanOrEqual(NOW - earliest);
      const shuffled = shuffle(spans, seed);
      expect(unionSpanTotals(shuffled)).toEqual(forward);
    }
  });
});

describe("shared tps arithmetic", () => {
  test("smooths with an EWMA that bends instead of replacing", () => {
    expect(smoothTpsRate(undefined, 100)).toBe(100);
    expect(smoothTpsRate(100, 200)).toBeCloseTo(130, 10);
    expect(smoothTpsRate(130, 0)).toBeCloseTo(91, 10);
  });

  test("repaints only past the hysteresis band", () => {
    expect(tpsNeedsRepaint(undefined, 50)).toBe(true);
    expect(tpsNeedsRepaint(100, 100.5)).toBe(false);
    expect(tpsNeedsRepaint(100, 101)).toBe(true);
    expect(tpsNeedsRepaint(100, 99)).toBe(true);
    expect(tpsNeedsRepaint(10, 11)).toBe(true);
    expect(tpsNeedsRepaint(10, 10.5)).toBe(false);
  });

  test("a settled id-less turn still keys on its final output count", () => {
    expect(turnKey(undefined, 1, 2, 3)).toBe(turnKey(undefined, 1, 2, 3));
    expect(turnKey(undefined, 1, 2, 3)).not.toBe(turnKey(undefined, 1, 2, 4));
    expect(turnKey(undefined, 1, undefined, 200, 2)).not.toBe(turnKey(undefined, 1, undefined, 300, 2));
  });
});

describe("settled-turn average", () => {
  test("divides generation over the union, weighting by provider-active time", () => {
    expect(settledAverageRate([{ key: "a", tokens: 60, reasoning: 40, start: 0, end: 2_000 }])).toBe(50);
    expect(
      settledAverageRate([
        { key: "a", tokens: 100, start: 0, end: 2_000 },
        { key: "b", tokens: 100, start: 1_000, end: 3_000 },
      ]),
    ).toBeCloseTo(200 / 3, 10);
  });

  test("is unknown when there is no settled time to divide by", () => {
    expect(settledAverageRate([])).toBeUndefined();
    expect(settledAverageRate([{ key: "a", tokens: 100, start: 2_000, end: 2_000 }])).toBeUndefined();
  });

  test("a zero-token settled history divides cleanly to zero", () => {
    expect(settledAverageRate([{ key: "a", tokens: 0, start: 0, end: 2_000 }])).toBe(0);
  });
});
describe("elapsed span union (tokens ignored)", () => {
  test("counts a zero-output turn's wall time", () => {
    expect(unionSpanMs([{ key: "a", tokens: 0, start: 0, end: 5_000 }])).toBe(5_000);
    expect(unionSpanMs([{ key: "a", start: 0, end: 5_000 }])).toBe(5_000);
    expect(unionSpanTotals([{ key: "a", tokens: 0, start: 0, end: 5_000 }])).toEqual({
      tokens: 0,
      unionMs: 5_000,
    });
  });

  test("merges overlapping and touching spans once", () => {
    expect(
      unionSpanMs([
        { key: "a", start: 0, end: 3_000 },
        { key: "b", start: 1_000, end: 5_000 },
      ]),
    ).toBe(5_000);
    expect(
      unionSpanMs([
        { key: "a", start: 0, end: 3_000 },
        { key: "b", start: 3_000, end: 7_000 },
      ]),
    ).toBe(7_000);
    expect(
      unionSpanMs([
        { key: "a", start: 0, end: 1_000 },
        { key: "b", start: 5_000, end: 6_000 },
      ]),
    ).toBe(2_000);
  });

  test("counts a duplicate key once, first record winning", () => {
    expect(
      unionSpanMs([
        { key: "id:msg_1", start: 0, end: 1_000 },
        { key: "id:msg_1", start: 0, end: 9_000 },
      ]),
    ).toBe(1_000);
    expect(unionSpanMs([{ start: 0, end: 9_000 }])).toBe(0);
    expect(unionSpanMs([{ key: "a", start: 0 }])).toBe(0);
    expect(unionSpanMs([{ key: "a", end: 9_000 }])).toBe(0);
  });

  test("clamps a backwards clock and cannot be reordered", () => {
    expect(unionSpanMs([{ key: "a", start: 5_000, end: 1_000 }])).toBe(0);
    const spans = [
      { key: "a", start: 5_000, end: 9_000 },
      { key: "b", start: 0, end: 3_000 },
      { key: "c", start: 7_000, end: 12_000 },
    ];
    expect(unionSpanMs(spans)).toBe(10_000);
    expect(unionSpanMs([...spans].reverse())).toBe(10_000);
    expect(unionSpanMs(shuffle(spans, 7))).toBe(10_000);
  });

  test("is zero when nothing is usable", () => {
    expect(unionSpanMs([])).toBe(0);
    expect(unionSpanMs([{ key: "a", start: "x", end: 5_000 }])).toBe(0);
  });
});

describe("the session-id row", () => {
  const FULL_ID = "ses_f07dc9b3bffeVWC5RUrFGCbyo0";

  test("labels the row session, padded to the label width", () => {
    expect(statLine("ses", { sessionId: "ses_abcdefghijklmnopqrstuvwxyz" }, {})).toBe(
      "session   ses_abcdefghijklm…",
    );
  });

  test("accepts session as an alias for the ses key, byte for byte", () => {
    expect(isStatField("session")).toBe(true);
    expect(isStatField("ses")).toBe(true);
    expect(canonicalField("session")).toBe("ses");
    expect(canonicalField("ses")).toBe("ses");
    expect(canonicalField("cost")).toBe("spend");
    expect(canonicalField("total")).toBe("lifetime");
    expect(isStatField("cost")).toBe(true);
    expect(isStatField("total")).toBe(true);
    const money = { cost: 0.1913, tree: { cost: 0.1913, count: 0 } };
    expect(statLine("cost", money)).toBe("cost      $0.191");
    expect(statLine("spend", money)).toBe("spend     $0.191");
    expect(statLine("total", { tree: { cost: 0.9, count: 3 } })).toBe("total     $0.900 · 3 subagents");
    expect(statLine("lifetime", { tree: { cost: 0.9, count: 3 } })).toBe("lifetime  $0.900 · 3 subagents");
    const source = { sessionId: "ses_abcdefghijklmnopqrstuvwxyz" };
    expect(statLine("session", source, {})).toBe(statLine("ses", source, {}));
    expect(statLine("session", source, {})).toBe("session   ses_abcdefghijklm…");
    expect(statRows(["session"], source, {})).toEqual(statRows(["ses"], source, {}));
    expect(statRows(["session"], {}, { persist: true })).toEqual(statRows(["ses"], {}, { persist: true }));
    expect(statSegments("session", source, {})).toBe(statSegments("ses", source, {}));
  });

  test("prunes a long id to a preview that fits the value column", () => {
    expect(statLine("ses", { sessionId: FULL_ID })).toBe(`session   ${FULL_ID.slice(0, 17)}…`);
  });

  test("the rendered row stays inside the label column plus an 18-cell value", () => {
    const line = statLine("ses", { sessionId: FULL_ID })!;
    expect(line.length).toBeLessThanOrEqual(10 + 1 + 18);
    expect(line).not.toContain(FULL_ID);
    expect(line.endsWith("…")).toBe(true);
  });

  test("a short id is drawn whole, since it already fits", () => {
    expect(statLine("ses", { sessionId: "ses_abcd" })).toBe("session   ses_abcd");
  });

  test("omits the row when the id is absent or not a string", () => {
    expect(statLine("ses", {})).toBeUndefined();
    expect(statLine("ses", { sessionId: 42 })).toBeUndefined();
    expect(statRows(["ses"], {}, { persist: true })).toEqual(["session   none"]);
    expect(statRows(["ses", "nope"], { sessionId: "ses_abcd" }, { persist: true })).toEqual([
      "session   ses_abcd",
    ]);
  });

  test("flattens a control character in the id before it is drawn", () => {
    expect(statLine("ses", { sessionId: "ses_ab\ncd1234" })).toBe("session   ses_ab cd1234");
  });
});
