import { describe, expect, test } from "bun:test";
import {
  PANEL_DEFAULT_BAR_WIDTH,
  PANEL_DEFAULT_BLINK,
  PANEL_DEFAULT_BLINK_MS,
  PANEL_DEFAULT_LABELS,
  formatCompactRemaining,
  goPanelLines,
} from "../src/tui/go-panel.js";
import type { GoUsage } from "../src/tui/go-usage.js";

const DASH = "\u2014";
const DIAMOND = "\u25C8";
const CELL = "\u2500";
const SWEEP = "info";
const REST = String.fromCharCode(0x25cb);
const MID = String.fromCharCode(0x25ce);
const LIVE = String.fromCharCode(0x25cf);

const PANEL_BAR = 10;
const PANEL_LABEL = 7;
const WIDTH_BUDGET = 40;
const BLINK_MS = 700;

function labelCell(label: string, width: number = PANEL_LABEL): string {
  return `${label.padEnd(width)} `;
}

function bar(_filled: number, width: number = PANEL_BAR): string {
  return CELL.repeat(width);
}

function meterTones(
  line: { text: string; segments?: readonly { text: string; tone?: string }[] },
  width: number = PANEL_BAR,
): readonly (string | undefined)[] {
  const segments = line.segments ?? [];
  const joined = segments.map((segment) => segment.text).join("");
  const start = joined.indexOf(CELL);
  if (start < 0) return [];
  const tones: (string | undefined)[] = [];
  for (const segment of segments) {
    for (let i = 0; i < segment.text.length; i += 1) tones.push(segment.tone);
  }
  const cells: (string | undefined)[] = [];
  for (let i = start; cells.length < width && start + cells.length < joined.length; i += 1) {
    if (joined[i] !== CELL) break;
    cells.push(tones[i]);
  }
  return cells;
}

function fillCount(
  line: { text: string; segments?: readonly { text: string; tone?: string }[] },
  width: number = PANEL_BAR,
): number {
  return meterTones(line, width).filter((tone) => tone !== "subdued").length;
}

function track(width: number = PANEL_BAR): string {
  return CELL.repeat(width);
}

function percentCell(value: string): string {
  return ` ${value.padStart(4)}`;
}

function countdownCell(time: string): string {
  return ` ${time.padStart(6)}`;
}

const HEADER = ` ${DIAMOND} OPENCODE GO`;

function breathAt(nowMs: number, blinkMs: number = BLINK_MS): string {
  const frames = [REST, MID, LIVE, MID];
  return frames[Math.floor(nowMs / blinkMs) % frames.length] ?? REST;
}

function firstMark(nowMs: number = NOW, blinkMs: number = BLINK_MS): string {
  return `${breathAt(nowMs, blinkMs)} `;
}

const OTHER_MARK = "  ";

function brightCell(usage: GoUsage, frame?: number, layout?: unknown): number {
  const look = { sweep: true, ...(typeof layout === "object" && layout !== null ? layout : {}) };
  const lines = goPanelLines(usage, NOW, look, frame);
  const first = lines[0]?.text === HEADER ? lines[1] : lines[0];
  const segments = first?.segments ?? [];
  let index = 0;
  for (const segment of segments) {
    if (segment.tone === SWEEP) return index;
    for (const char of segment.text) if (char === CELL) index += 1;
  }
  return -1;
}

function staticBrightCell(usage: GoUsage, frame?: number): number {
  const segments = goPanelLines(usage, NOW, undefined, frame)[0]?.segments ?? [];
  let index = 0;
  for (const segment of segments) {
    if (segment.tone === SWEEP) return index;
    for (const char of segment.text) if (char === CELL) index += 1;
  }
  return -1;
}

const NOW = 1_700_000_000_000;

describe("go panel lines", () => {
  test("ships the signature look: lowercase labels, a 10-cell bar, a breathing mark", () => {
    expect(PANEL_DEFAULT_LABELS).toEqual({ rolling: "rolling", weekly: "weekly", monthly: "monthly" });
    expect(PANEL_DEFAULT_BAR_WIDTH).toBe(10);
    expect(PANEL_DEFAULT_BLINK).toBe(true);
    expect(PANEL_DEFAULT_BLINK_MS).toBe(700);
    const lines = goPanelLines(undefined, NOW);
    expect(lines[0]?.text.startsWith(`${REST} `)).toBe(true);
    expect(lines[0]?.segments?.[0]).toEqual({ text: `${REST} `, tone: "subdued" });
    expect(lines[1]?.text.startsWith(OTHER_MARK)).toBe(true);
    expect(lines[2]?.text.startsWith(OTHER_MARK)).toBe(true);
  });

  test("renders exactly three lines by default with no header, in the canonical order, labelled", () => {
    const usage: GoUsage = {
      windows: [
        { id: "1m", ratio: 0.04 },
        { id: "5h", ratio: 0.2 },
        { id: "1w", ratio: 0.8 },
      ],
    };
    const lines = goPanelLines(usage, NOW);
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => line.text)).toEqual([
      `${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`,
      `${OTHER_MARK}${labelCell("weekly")}${bar(8)}${percentCell("80%")}`,
      `${OTHER_MARK}${labelCell("monthly")}${bar(0)}${percentCell("4%")}`,
    ]);
    for (const line of lines) expect(line.text).not.toBe(HEADER);
    expect(lines.map((line) => line.field)).toEqual(["go", "go", "go"]);
    for (const line of lines) {
      expect(line.text).toBe((line.segments ?? []).map((segment) => segment.text).join(""));
    }
  });

  test("draws the header only when header:true opts it in", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.2 }] };
    const plain = goPanelLines(usage, NOW);
    expect(plain).toHaveLength(3);
    expect(plain.map((line) => line.text)).not.toContain(HEADER);

    const headed = goPanelLines(usage, NOW, { header: true });
    expect(headed).toHaveLength(4);
    expect(headed[0]?.text).toBe(HEADER);
    expect(headed[0]?.segments).toEqual([{ text: HEADER, tone: "subdued" }]);
    expect(headed[0]?.field).toBe("go");
    expect(headed.slice(1).map((line) => line.text)).toEqual(plain.map((line) => line.text));

    expect(goPanelLines(usage, NOW, { header: "yes" })).toHaveLength(3);
  });

  test("lays every row on one fixed-width grid with a shared axis", () => {
    const usage: GoUsage = {
      windows: [
        { id: "5h", ratio: 0.29, resetAtMs: NOW + (2 * 3_600_000 + 44 * 60_000) },
        { id: "1w", ratio: 0.11, resetAtMs: NOW + (28 * 3_600_000) },
        { id: "1m", ratio: 0.05, resetAtMs: NOW + (30 * 86_400_000 + 21 * 3_600_000) },
      ],
    };
    const lines = goPanelLines(usage, NOW);
    expect(lines.map((line) => line.text)).toEqual([
      `${firstMark()}${labelCell("rolling")}${bar(3)}${percentCell("29%")}${countdownCell("2h44m")}`,
      `${OTHER_MARK}${labelCell("weekly")}${bar(1)}${percentCell("11%")}${countdownCell("1d4h")}`,
      `${OTHER_MARK}${labelCell("monthly")}${bar(1)}${percentCell("5%")}${countdownCell("30d21h")}`,
    ]);
    expect(lines[2]?.text).toContain(percentCell("5%"));
    expect(lines[1]?.text).toContain(percentCell("11%"));
    expect(lines[0]?.text).toContain(percentCell("29%"));
    expect(lines[0]?.text).toContain(countdownCell("2h44m"));
    expect(lines[1]?.text).toContain(countdownCell("1d4h"));
    expect(lines[2]?.text).toContain(countdownCell("30d21h"));
    const markWidth = 2;
    const meterStart = markWidth + PANEL_LABEL + 1;
    const percentStart = meterStart + PANEL_BAR + 1;
    for (const line of lines) {
      expect(line.text.slice(markWidth, markWidth + PANEL_LABEL)).toBe(
        line.text.slice(markWidth, markWidth + PANEL_LABEL).padEnd(PANEL_LABEL),
      );
      expect(line.text[markWidth + PANEL_LABEL]).toBe(" ");
      expect(line.text.slice(meterStart, meterStart + PANEL_BAR)).toHaveLength(PANEL_BAR);
      expect(line.text[meterStart + PANEL_BAR]).toBe(" ");
      expect(line.text.slice(percentStart, percentStart + 4)).toHaveLength(4);
    }
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
  });

  test("draws a whole-number percent beside the meter, right-aligned", () => {
    const lines = goPanelLines({ windows: [{ id: "5h", ratio: 1 / 3 }] }, NOW);
    expect(lines[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(3)}${percentCell("33%")}`);
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.04 }] }, NOW)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(0)}${percentCell("4%")}`,
    );
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 1 }] }, NOW)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(10)}${percentCell("100%")}`,
    );
  });

  test("adds a dim reset countdown whenever the reset is a known future instant", () => {
    const hours = goPanelLines({ windows: [{ id: "5h", ratio: 0.2, resetAtMs: NOW + 2 * 3_600_000 }] }, NOW);
    expect(hours[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}${countdownCell("2h")}`);

    const minutes = goPanelLines({ windows: [{ id: "1w", ratio: 0.1, resetAtMs: NOW + 90_000 }] }, NOW);
    expect(minutes[1]?.text).toBe(`${OTHER_MARK}${labelCell("weekly")}${bar(1)}${percentCell("10%")}${countdownCell("2m")}`);

    const seconds = goPanelLines({ windows: [{ id: "1m", ratio: 0.1, resetAtMs: NOW + 5_000 }] }, NOW);
    expect(seconds[2]?.text).toBe(`${OTHER_MARK}${labelCell("monthly")}${bar(1)}${percentCell("10%")}${countdownCell("5s")}`);

    const calm = goPanelLines({ windows: [{ id: "1w", ratio: 0.5, resetAtMs: NOW + 3_600_000 }] }, NOW);
    expect(calm[1]?.text).toBe(`${OTHER_MARK}${labelCell("weekly")}${bar(5)}${percentCell("50%")}${countdownCell("1h")}`);

    const flagged = goPanelLines(
      { windows: [{ id: "5h", ratio: 0.95, resetAtMs: NOW + 3_600_000 }] },
      NOW,
    )[0]?.segments;
    expect(flagged?.[flagged.length - 1]).toEqual({ text: countdownCell("1h"), tone: "subdued" });
  });

  test("omits the countdown when the reset is unknown or already past", () => {
    const past = goPanelLines({ windows: [{ id: "5h", ratio: 0.2, resetAtMs: NOW - 1 }] }, NOW);
    expect(past[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`);

    const unknown = goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW);
    expect(unknown[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`);

    const garbage = goPanelLines({ windows: [{ id: "5h", ratio: 0.2, resetAtMs: Number.NaN }] }, NOW);
    expect(garbage[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`);

    const exactly = goPanelLines({ windows: [{ id: "5h", ratio: 0.2, resetAtMs: NOW }] }, NOW);
    expect(exactly[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`);
  });

  test("tones only a flagged window's meter and percent, keeping the countdown dim", () => {
    const usage: GoUsage = {
      windows: [
        { id: "5h", ratio: 0.95, resetAtMs: NOW + 3_600_000 },
        { id: "1w", ratio: 0.5 },
      ],
    };
    const lines = goPanelLines(usage, NOW);
    const flagged = lines[0]?.segments ?? [];
    expect(flagged.map((segment) => segment.tone)).toEqual(["subdued", undefined, "error", "subdued"]);
    expect(flagged[0]).toEqual({ text: firstMark(), tone: "subdued" });
    expect(flagged[1]).toEqual({ text: labelCell("rolling") });
    expect(flagged[2]).toEqual({ text: `${bar(10)}${percentCell("95%")}`, tone: "error" });
    expect(flagged[3]).toEqual({ text: countdownCell("1h"), tone: "subdued" });

    const weekly = lines[1];
    expect(weekly?.segments).toEqual([
      { text: OTHER_MARK },
      { text: labelCell("weekly") },
      { text: CELL.repeat(5), tone: "default" },
      { text: CELL.repeat(5), tone: "subdued" },
      { text: percentCell("50%") },
    ]);
    expect(weekly?.text).toBe(`${OTHER_MARK}${labelCell("weekly")}${bar(5)}${percentCell("50%")}`);
  });

  test("flags a window reporting a non-ok status, even at a calm ratio", () => {
    const throttled = goPanelLines({ windows: [{ id: "1m", ratio: 0.1, status: "throttled" }] }, NOW);
    expect(throttled[2]?.segments?.some((segment) => segment.tone === "error")).toBe(true);

    const ok = goPanelLines({ windows: [{ id: "1m", ratio: 0.1, status: "ok" }] }, NOW);
    expect(ok[2]?.segments).toEqual([
      { text: OTHER_MARK },
      { text: labelCell("monthly") },
      { text: CELL, tone: "default" },
      { text: CELL.repeat(9), tone: "subdued" },
      { text: percentCell("10%") },
    ]);
  });

  test("renders three dim resting lines with no usage and no header", () => {
    const lines = goPanelLines(undefined, NOW);
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => line.text)).toEqual([
      `${firstMark()}${labelCell("rolling")}${track()}${percentCell(DASH)}`,
      `${OTHER_MARK}${labelCell("weekly")}${track()}${percentCell(DASH)}`,
      `${OTHER_MARK}${labelCell("monthly")}${track()}${percentCell(DASH)}`,
    ]);
    expect(lines[0]?.segments?.[0]).toEqual({ text: firstMark(), tone: "subdued" });
    expect(lines[0]?.segments?.[1]).toEqual({ text: labelCell("rolling") });
    expect(lines[0]?.segments?.[2]).toEqual({ text: `${track()}${percentCell(DASH)}`, tone: "subdued" });

    expect(goPanelLines({ windows: [] }, NOW).map((line) => line.text)).toEqual(
      lines.map((line) => line.text),
    );

    expect(goPanelLines({ windows: [{ id: "5h" }] }, NOW)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(0)}${percentCell(DASH)}`,
    );
  });

  test("clamps a ratio above one and drops a ratio that is not a reading", () => {
    const hot = goPanelLines({ windows: [{ id: "5h", ratio: 1.5 }] }, NOW);
    expect(hot[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(10)}${percentCell("100%")}`);

    const ratios: readonly unknown[] = [-0.2, Number.NaN, Number.POSITIVE_INFINITY, "0.5"];
    for (const ratio of ratios) {
      const lines = goPanelLines({ windows: [{ id: "5h", ratio }] } as GoUsage, NOW);
      expect(lines[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(0)}${percentCell(DASH)}`);
    }

    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0 }] }, NOW)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(0)}${percentCell("0%")}`,
    );
  });

  test("honours the bar and label widths and falls back on a malformed hint, capped to the sidebar", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.5 }] };
    expect(goPanelLines(usage, NOW, { labelWidth: 8, barWidth: 4 })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling", 8)}${bar(2, 4)}${percentCell("50%")}`,
    );
    expect(goPanelLines(undefined, NOW, { labelWidth: 8 })[2]?.text).toBe(
      `${OTHER_MARK}${labelCell("monthly", 8)}${track()}${percentCell(DASH)}`,
    );

    const defaults = `${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`;
    const wide = goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW);
    expect(wide[0]?.text).toBe(defaults);
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW, "nope")[0]?.text).toBe(defaults);
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW, { barWidth: "big" })[0]?.text).toBe(
      defaults,
    );
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW, { barWidth: -3 })[0]?.text).toBe(
      defaults,
    );
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW, { labelWidth: 2 })[0]?.text).toBe(
      defaults,
    );

    expect(goPanelLines(usage, NOW, { barWidth: 14 })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(7, 14)}${percentCell("50%")}`,
    );
    const capped = goPanelLines(
      { windows: [{ id: "5h", ratio: 1, resetAtMs: NOW + 30 * 86_400_000 + 23 * 3_600_000 }] },
      NOW,
      { barWidth: 40 },
    );
    expect(capped[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(18, 18)}${percentCell("100%")}${countdownCell("30d23h")}`,
    );
    expect(capped[0]?.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
  });

  test("renames labels from config and auto-widens the column so nothing overflows", () => {
    const layout = { blink: false, labels: { rolling: "r", weekly: "midweek!", monthly: "a-much-longer-name" } };
    const lines = goPanelLines(undefined, NOW, layout);
    expect(lines.map((line) => line.text)).toEqual([
      `${labelCell("r", 18)}${track(9)}${percentCell(DASH)}`,
      `${labelCell("midweek!", 18)}${track(9)}${percentCell(DASH)}`,
      `${labelCell("a-much-longer-name", 18)}${track(9)}${percentCell(DASH)}`,
    ]);
    for (const line of lines) {
      expect(line.text.indexOf(CELL)).toBe(18 + 1);
      expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
    }

    expect(goPanelLines(undefined, NOW, { ...layout, labelWidth: 5 })[2]?.text).toBe(
      `${labelCell("a-much-longer-name", 18)}${track(9)}${percentCell(DASH)}`,
    );
    expect(goPanelLines(undefined, NOW, { ...layout, labelWidth: 20 })[2]?.text).toBe(
      `${labelCell("a-much-longer-name", 20)}${track(7)}${percentCell(DASH)}`,
    );

    const bad = goPanelLines(undefined, NOW, {
      blink: false,
      labels: { rolling: 42, weekly: "", monthly: "x".repeat(30) },
    });
    expect(bad.map((line) => line.text)).toEqual([
      `${labelCell("rolling")}${track()}${percentCell(DASH)}`,
      `${labelCell("weekly")}${track()}${percentCell(DASH)}`,
      `${labelCell("monthly")}${track()}${percentCell(DASH)}`,
    ]);
  });

  test("breathes rest, swell, live, swell from the wall clock, never touching the meter", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.5 }] };
    const markOf = (nowMs: number, layout?: unknown) =>
      goPanelLines(usage, nowMs, layout)[0]?.text.slice(0, 2);
    expect(markOf(0)).toBe(`${REST} `);
    expect(markOf(700)).toBe(`${MID} `);
    expect(markOf(1400)).toBe(`${LIVE} `);
    expect(markOf(2100)).toBe(`${MID} `);
    expect(markOf(2800)).toBe(`${REST} `);
    for (const nowMs of [0, 700, 1400, 2100]) {
      const lines = goPanelLines(usage, nowMs);
      expect(lines[1]?.text.slice(0, 2)).toBe(OTHER_MARK);
      expect(lines[2]?.text.slice(0, 2)).toBe(OTHER_MARK);
    }
    expect(goPanelLines(usage, 0)[0]?.segments?.[0]).toEqual({ text: `${REST} `, tone: "subdued" });
    expect(goPanelLines(usage, 1400)[0]?.segments?.[0]).toEqual({ text: `${LIVE} ` });
    expect(goPanelLines(usage, 0)[0]?.text.slice(2)).toBe(goPanelLines(usage, 1400)[0]?.text.slice(2));
    expect(goPanelLines(usage, 1400, undefined, 0)[0]?.text.slice(0, 2)).toBe(
      goPanelLines(usage, 1400, undefined, 99)[0]?.text.slice(0, 2),
    );
    expect(markOf(0, { blinkMs: 200 })).toBe(`${REST} `);
    expect(markOf(200, { blinkMs: 200 })).toBe(`${MID} `);
    expect(markOf(400, { blinkMs: 200 })).toBe(`${LIVE} `);
    expect(markOf(700, { blinkMs: 50 })).toBe(`${MID} `);
  });

  test("drops the mark column entirely when blink is off", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.5 }] };
    const lines = goPanelLines(usage, NOW, { blink: false });
    expect(lines[0]?.text).toBe(`${labelCell("rolling")}${bar(5)}${percentCell("50%")}`);
    expect(lines[0]?.text.length).toBe((goPanelLines(usage, NOW)[0]?.text.length ?? 0) - 2);
    expect(lines[1]?.text).toBe(`${labelCell("weekly")}${track()}${percentCell(DASH)}`);
    expect(goPanelLines(undefined, NOW, { blink: false })[0]?.text).toBe(
      `${labelCell("rolling")}${track()}${percentCell(DASH)}`,
    );
  });

  test("omits a column the look disables, never leaving a gap", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.5, resetAtMs: NOW + 3_600_000 }] };
    expect(goPanelLines(usage, NOW, { percent: false })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}${countdownCell("1h")}`,
    );
    expect(goPanelLines(usage, NOW, { reset: false })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}${percentCell("50%")}`,
    );
    expect(goPanelLines(usage, NOW, { percent: false, reset: false })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}`,
    );
    expect(goPanelLines(undefined, NOW, { percent: false })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${track()}`,
    );
    expect(goPanelLines(usage, NOW, { percent: "yes", reset: 0 })[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}${percentCell("50%")}${countdownCell("1h")}`,
    );
  });

  test("never throws on a hostile payload, and still returns three lines with no header", () => {
    const hostile: readonly unknown[] = [
      null,
      0,
      "x",
      [],
      { windows: null },
      { windows: [null, 3, "x"] },
      { windows: [{ id: "9h", ratio: 0.5 }] },
      { windows: [{ id: "5h", ratio: { get value() { throw new Error("x"); } } }] },
    ];
    for (const value of hostile) {
      const lines = goPanelLines(value as GoUsage, NOW);
      expect(lines).toHaveLength(3);
      expect(lines.map((line) => line.text.slice(2, 6))).toEqual(["roll", "week", "mont"]);
    }

    const throwing = {
      get windows() {
        throw new Error("hostile");
      },
    };
    expect(() => goPanelLines(throwing as unknown as GoUsage, NOW)).not.toThrow();
    expect(goPanelLines(throwing as unknown as GoUsage, NOW).map((line) => line.text)).toEqual([
      `${firstMark()}${labelCell("rolling")}${track()}${percentCell(DASH)}`,
      `${OTHER_MARK}${labelCell("weekly")}${track()}${percentCell(DASH)}`,
      `${OTHER_MARK}${labelCell("monthly")}${track()}${percentCell(DASH)}`,
    ]);
  });

  test("fills the meter in proportion to the ratio, rounded to whole cells", () => {
    const line = (ratio: number) => goPanelLines({ windows: [{ id: "5h", ratio }] }, NOW)[0];
    const text = (ratio: number) => line(ratio)?.text;
    expect(text(0)).toBe(`${firstMark()}${labelCell("rolling")}${bar(0)}${percentCell("0%")}`);
    expect(text(0.05)).toBe(`${firstMark()}${labelCell("rolling")}${bar(1)}${percentCell("5%")}`);
    expect(text(0.5)).toBe(`${firstMark()}${labelCell("rolling")}${bar(5)}${percentCell("50%")}`);
    expect(text(0.99)).toBe(`${firstMark()}${labelCell("rolling")}${bar(10)}${percentCell("99%")}`);
    expect(text(1)).toBe(`${firstMark()}${labelCell("rolling")}${bar(10)}${percentCell("100%")}`);
    expect(fillCount(line(0) ?? { text: "" })).toBe(0);
    expect(fillCount(line(0.05) ?? { text: "" })).toBe(1);
    expect(fillCount(line(0.5) ?? { text: "" })).toBe(5);
    expect(fillCount(line(0.99) ?? { text: "" })).toBe(10);
    expect(fillCount(line(1) ?? { text: "" })).toBe(10);
  });

  test("draws the whole meter in one glyph, fill from track by tone alone", () => {
    const usage: GoUsage = {
      windows: [
        { id: "5h", ratio: 0.55 },
        { id: "1w", ratio: 0.22 },
        { id: "1m", ratio: 0.11 },
      ],
    };
    const lines = goPanelLines(usage, NOW);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const joined = (line?.segments ?? []).map((segment) => segment.text).join("");
      const start = joined.indexOf(CELL);
      expect(start).toBeGreaterThanOrEqual(0);
      const meter = joined.slice(start, start + PANEL_BAR);
      expect(new Set([...meter])).toEqual(new Set([CELL]));
      expect([...meter]).toHaveLength(PANEL_BAR);
      expect(meterTones(line ?? { text: "" }, PANEL_BAR)).toHaveLength(PANEL_BAR);
    }
    expect(fillCount(lines[0] ?? { text: "" })).toBe(6);
    expect(fillCount(lines[1] ?? { text: "" })).toBe(2);
    expect(fillCount(lines[2] ?? { text: "" })).toBe(1);
    expect(meterTones(lines[0] ?? { text: "" }, PANEL_BAR)).toEqual([
      ...Array<string>(6).fill("default"),
      ...Array<string>(4).fill("subdued"),
    ]);

    const wide = goPanelLines({ windows: [{ id: "5h", ratio: 0.5 }] }, NOW, { barWidth: 14 })[0];
    expect(meterTones(wide ?? { text: "" }, 14)).toHaveLength(14);
    expect(fillCount(wide ?? { text: "" }, 14)).toBe(7);
  });

  test("takes the warning role at 60% and the error role at 90%", () => {
    const tones = (ratio: number) =>
      (goPanelLines({ windows: [{ id: "5h", ratio }] }, NOW, { blink: false })[0]?.segments ?? []).map(
        (segment) => segment.tone,
      );

    expect(tones(0.6).some((tone) => tone === "warning")).toBe(true);
    expect(tones(0.6).some((tone) => tone === "error")).toBe(false);
    expect(tones(0.59).some((tone) => tone === "warning" || tone === "error")).toBe(false);

    expect(tones(0.9).some((tone) => tone === "error")).toBe(true);
    expect(tones(0.9).some((tone) => tone === "warning")).toBe(false);
  });

  test("formats the countdown as one or two compact units", () => {
    expect(formatCompactRemaining(45_000)).toBe("45s");
    expect(formatCompactRemaining(90_000)).toBe("2m");
    expect(formatCompactRemaining(2 * 3_600_000)).toBe("2h");
    expect(formatCompactRemaining(4 * 3_600_000 + 44 * 60_000)).toBe("4h44m");
    expect(formatCompactRemaining(26 * 3_600_000)).toBe("1d2h");
    expect(formatCompactRemaining(86_400_000)).toBe("1d");
    expect(formatCompactRemaining(30 * 86_400_000 + 23 * 3_600_000)).toBe("30d23h");

    const line = goPanelLines(
      { windows: [{ id: "5h", ratio: 0.1, resetAtMs: NOW + 4 * 3_600_000 + 44 * 60_000 }] },
      NOW,
    )[0];
    expect(line?.text).toBe(`${firstMark()}${labelCell("rolling")}${bar(1)}${percentCell("10%")}${countdownCell("4h44m")}`);
  });

  test("keeps the meter static by default and sweeps only when opted in", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.5 }] };

    expect(staticBrightCell(usage, 0)).toBe(-1);
    expect(staticBrightCell(usage, 3)).toBe(-1);
    expect(goPanelLines(usage, NOW, undefined, 3)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}${percentCell("50%")}`,
    );
    expect(goPanelLines(usage, NOW, { sweep: false }, 3)[0]?.segments?.some((s) => s.tone === SWEEP)).toBe(
      false,
    );

    expect(brightCell(usage, 0)).toBe(0);
    expect(brightCell(usage, 1)).toBe(1);
    expect(brightCell(usage, 4)).toBe(4);
    expect(brightCell(usage, 5)).toBe(0);

    expect(brightCell(usage)).toBe(-1);
    expect(brightCell({ windows: [{ id: "5h", ratio: 0 }] }, 3)).toBe(-1);

    expect(brightCell(usage, Number.NaN)).toBe(-1);
    expect(brightCell(usage, -1)).toBe(-1);

    expect(goPanelLines(usage, NOW, { sweep: true }, 3)[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${bar(5)}${percentCell("50%")}`,
    );
  });

  test("keeps the empty track at the panel width in the placeholder", () => {
    const data = goPanelLines({ windows: [{ id: "5h", ratio: 0.5 }] }, NOW, { barWidth: 14 })[0];
    const rest = goPanelLines(undefined, NOW, { barWidth: 14 })[0];
    expect(rest?.text.slice(0, 2 + 7 + 1 + 14)).toBe(`${firstMark()}${labelCell("rolling")}${track(14)}`);
    expect(data?.text.slice(0, 2 + 7 + 1 + 14)).toBe(`${firstMark()}${labelCell("rolling")}${bar(7, 14)}`);
    expect(rest?.text).toBe(`${firstMark()}${labelCell("rolling")}${track(14)}${percentCell(DASH)}`);
  });

  test("renders a short, dim reason tag right after the label, on the first meter line only", () => {
    const lines = goPanelLines(undefined, NOW, undefined, undefined, "no-client");
    expect(lines[0]?.text).toBe(`${firstMark()}${labelCell("rolling")}no-client ${track(0)}${percentCell(DASH)}`);
    expect(lines[0]?.segments?.[0]).toEqual({ text: firstMark(), tone: "subdued" });
    expect(lines[0]?.segments?.[1]).toEqual({ text: labelCell("rolling") });
    expect(lines[0]?.segments?.[2]).toEqual({ text: "no-client ", tone: "subdued" });
    expect(lines[0]?.segments?.[3]).toEqual({ text: `${track(0)}${percentCell(DASH)}`, tone: "subdued" });
    expect(lines).toHaveLength(3);
    expect(lines[1]?.text).toBe(`${OTHER_MARK}${labelCell("weekly")}${track()}${percentCell(DASH)}`);
    expect(lines[2]?.text).toBe(`${OTHER_MARK}${labelCell("monthly")}${track()}${percentCell(DASH)}`);

    expect(
      goPanelLines({ windows: [{ id: "5h", ratio: 0.2 }] }, NOW, undefined, undefined, "http")[0]?.text,
    ).toBe(`${firstMark()}${labelCell("rolling")}${bar(2)}${percentCell("20%")}`);
    expect(goPanelLines(undefined, NOW, undefined, undefined, "not a reason!")[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}${track()}${percentCell(DASH)}`,
    );
  });

  test("shortens the resting track by the tag so the line never grows past the meter column", () => {
    const plain = goPanelLines(undefined, NOW)[0]?.text ?? "";
    expect(goPanelLines(undefined, NOW, undefined, undefined, "http")[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}http ${track(5)}${percentCell(DASH)}`,
    );
    expect(goPanelLines(undefined, NOW, undefined, undefined, "pending")[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}pending ${track(2)}${percentCell(DASH)}`,
    );
    expect(goPanelLines(undefined, NOW, undefined, undefined, "no-client")[0]?.text).toBe(
      `${firstMark()}${labelCell("rolling")}no-client ${track(0)}${percentCell(DASH)}`,
    );

    for (const reason of ["http", "pending", "no-client", "timeout", "no-bridge"]) {
      const line = goPanelLines(undefined, NOW, undefined, undefined, reason)[0]?.text ?? "";
      expect(line.length).toBeLessThanOrEqual(plain.length);
      expect(line).toContain(reason);
    }
  });

  test("keeps every line within the sidebar width budget", () => {
    const usages: readonly (GoUsage | undefined)[] = [
      undefined,
      { windows: [] },
      { windows: [{ id: "5h", ratio: 0.03, resetAtMs: NOW + 4 * 3_600_000 + 44 * 60_000 }] },
      { windows: [{ id: "1w", ratio: 0.01, resetAtMs: NOW + 30 * 60_000 }] },
      {
        windows: [
          { id: "5h", ratio: 1, resetAtMs: NOW + 4 * 3_600_000 + 44 * 60_000 },
          { id: "1w", ratio: 0.65, resetAtMs: NOW + 26 * 3_600_000 },
          { id: "1m", ratio: 0.95, resetAtMs: NOW + 30 * 86_400_000 + 23 * 3_600_000 },
        ],
      },
    ];
    for (const usage of usages) {
      for (const line of goPanelLines(usage, NOW, undefined, 3, "no-client")) {
        expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
      }
      for (const line of goPanelLines(usage, NOW, { header: true, sweep: true }, 3, "no-client")) {
        expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
      }
      for (const line of goPanelLines(usage, NOW, { labels: { monthly: "a-much-longer-name" } })) {
        expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
      }
    }
    for (const line of goPanelLines({ windows: [{ id: "5h", ratio: 1 }] }, NOW, { barWidth: 40 })) {
      expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
    }
    for (const line of goPanelLines({ windows: [{ id: "5h", ratio: 1 }] }, NOW, { barWidth: 40, labelWidth: 24 })) {
      expect(line.text.length).toBeLessThanOrEqual(WIDTH_BUDGET);
    }
  });

  test("aligns each trailing value inside its own fixed-width cell", () => {
    const usage: GoUsage = { windows: [{ id: "5h", ratio: 0.11, resetAtMs: NOW + 28 * 3_600_000 }] };
    const stem = `${firstMark()}${labelCell("rolling")}${bar(1)}`;
    const right = `${stem}  11%   1d4h`;
    const left = `${stem} 11%  1d4h  `;
    const center = `${stem} 11%   1d4h `;
    expect(goPanelLines(usage, NOW, { align: "right" })[0]?.text).toBe(right);
    expect(goPanelLines(usage, NOW, { align: "left" })[0]?.text).toBe(left);
    expect(goPanelLines(usage, NOW, { align: "center" })[0]?.text).toBe(center);
    expect(goPanelLines(usage, NOW)[0]?.text).toBe(right);
    expect(left.length).toBe(right.length);
    expect(center.length).toBe(right.length);

    const single = `${firstMark()}${labelCell("rolling")}${bar(1)}`;
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.05 }] }, NOW, { align: "right" })[0]?.text).toBe(
      `${single}   5%`,
    );
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.05 }] }, NOW, { align: "left" })[0]?.text).toBe(
      `${single} 5%  `,
    );
    expect(goPanelLines({ windows: [{ id: "5h", ratio: 0.05 }] }, NOW, { align: "center" })[0]?.text).toBe(
      `${single}  5% `,
    );

    const rest = `${firstMark()}${labelCell("rolling")}${track()}`;
    expect(goPanelLines(undefined, NOW, { align: "right" })[0]?.text).toBe(`${rest}    ${DASH}`);
    expect(goPanelLines(undefined, NOW, { align: "left" })[0]?.text).toBe(`${rest} ${DASH}   `);
    expect(goPanelLines(undefined, NOW, { align: "center" })[0]?.text).toBe(`${rest}  ${DASH}  `);

    for (const align of ["RIGHT", "middle", "", 0, null]) {
      expect(goPanelLines(usage, NOW, { align })[0]?.text).toBe(right);
    }
  });
});
