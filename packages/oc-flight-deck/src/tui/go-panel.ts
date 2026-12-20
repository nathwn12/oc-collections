
import { asCount, asRecord } from "./coerce.js";
import { formatRemaining as formatCompactRemaining, goTone, type GoUsage, type GoWindow } from "./go-usage.js";
export { formatRemaining as formatCompactRemaining } from "./go-usage.js";
import type { RailLine } from "./presentation.js";
import type { StatSegment } from "./rows.js";
const NO_READING = "\u2014";
import type { StyleColor } from "./style.js";

const PANEL_WINDOWS: readonly GoWindow["id"][] = ["5h", "1w", "1m"];

export const PANEL_DEFAULT_LABELS = {
  rolling: "rolling",
  weekly: "weekly",
  monthly: "monthly",
} as const;

export interface GoPanelLabels {
  readonly rolling: string;
  readonly weekly: string;
  readonly monthly: string;
}

function labelKeyFor(id: GoWindow["id"]): keyof GoPanelLabels {
  if (id === "5h") return "rolling";
  if (id === "1w") return "weekly";
  return "monthly";
}

const HEADER_GLYPH = "\u25C8";
const MARK_REST = String.fromCharCode(0x25cb);
const MARK_MID = String.fromCharCode(0x25ce);
const MARK_LIVE = String.fromCharCode(0x25cf);
const MARK_FRAMES: readonly string[] = [MARK_REST, MARK_MID, MARK_LIVE, MARK_MID];
const MARK_WIDTH = 2;
const CELL = "\u2500";
const SWEEP_TONE: StyleColor = "info";

export const GO_WARNING_RATIO = 0.6;

export const PANEL_DEFAULT_BAR_WIDTH = 10;
export const PANEL_DEFAULT_LABEL_WIDTH = 6;
export const PANEL_DEFAULT_BLINK = true;
export const PANEL_DEFAULT_BLINK_MS = 700;
const PANEL_MIN_BLINK_MS = 200;
const PANEL_MAX_BLINK_MS = 5000;
const PANEL_MAX_LABEL_LENGTH = 24;
export const PANEL_DEFAULT_HEADER = false;
export const PANEL_DEFAULT_PERCENT = true;
export const PANEL_DEFAULT_RESET = true;
export const PANEL_DEFAULT_ALIGN = "right" as const;
export const PANEL_DEFAULT_SWEEP = false;
export const PANEL_PERCENT_WIDTH = 4;
export const PANEL_RESET_WIDTH = 6;
export const PANEL_SIDEBAR_BUDGET = 40;
const PANEL_MIN_LABEL_WIDTH = 5;
const PANEL_MAX_LABEL_WIDTH = 24;
const PANEL_MAX_NAMED_BAR_WIDTH = 40;

interface PanelLook {
  readonly header: boolean;
  readonly barWidth: number;
  readonly labelWidth: number;
  readonly showPercent: boolean;
  readonly showReset: boolean;
  readonly align: "left" | "right" | "center";
  readonly sweep: boolean;
  readonly labels: GoPanelLabels;
  readonly blink: boolean;
  readonly blinkMs: number;
}

function readLookFlag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function alignCell(value: string, width: number, align: PanelLook["align"]): string {
  if (value.length >= width) return value;
  const padding = width - value.length;
  if (align === "left") return value + " ".repeat(padding);
  if (align === "center") {
    const left = Math.floor(padding / 2);
    return " ".repeat(left) + value + " ".repeat(padding - left);
  }
  return " ".repeat(padding) + value;
}

function labelField(label: string, labelWidth: number): string {
  return label.padEnd(labelWidth);
}

function readLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  if (text.length === 0 || text.length > PANEL_MAX_LABEL_LENGTH) return fallback;
  return text;
}

function readLabels(layout: unknown): GoPanelLabels {
  const hint = asRecord(asRecord(layout)?.["labels"]) ?? {};
  return {
    rolling: readLabel(hint["rolling"], PANEL_DEFAULT_LABELS.rolling),
    weekly: readLabel(hint["weekly"], PANEL_DEFAULT_LABELS.weekly),
    monthly: readLabel(hint["monthly"], PANEL_DEFAULT_LABELS.monthly),
  };
}

function markIndex(nowMs: number, blinkMs: number): number {
  if (!Number.isFinite(nowMs) || !Number.isFinite(blinkMs) || blinkMs <= 0) return 0;
  const step = Math.floor(nowMs / blinkMs) % MARK_FRAMES.length;
  return ((step % MARK_FRAMES.length) + MARK_FRAMES.length) % MARK_FRAMES.length;
}

function markToneAt(index: number): StyleColor | undefined {
  return index === 2 ? undefined : "subdued";
}

function readLook(layout: unknown): PanelLook {
  const hint = asRecord(layout) ?? {};
  const header = readLookFlag(hint["header"], PANEL_DEFAULT_HEADER);
  const showPercent = readLookFlag(hint["percent"], PANEL_DEFAULT_PERCENT);
  const showReset = readLookFlag(hint["reset"], PANEL_DEFAULT_RESET);
  const rawAlign = hint["align"];
  const align: PanelLook["align"] =
    rawAlign === "left" || rawAlign === "right" || rawAlign === "center" ? rawAlign : PANEL_DEFAULT_ALIGN;
  const sweep = readLookFlag(hint["sweep"], PANEL_DEFAULT_SWEEP);
  const rawLabel = hint["labelWidth"];
  const flooredLabel = rawLabel === undefined ? undefined : Math.floor(asCount(rawLabel) ?? Number.NaN);
  const configuredLabelWidth =
    flooredLabel !== undefined &&
    Number.isFinite(flooredLabel) &&
    flooredLabel >= PANEL_MIN_LABEL_WIDTH &&
    flooredLabel <= PANEL_MAX_LABEL_WIDTH
      ? flooredLabel
      : PANEL_DEFAULT_LABEL_WIDTH;
  const labels = readLabels(layout);
  const longestLabel = Math.max(labels.rolling.length, labels.weekly.length, labels.monthly.length);
  const labelWidth = Math.max(configuredLabelWidth, longestLabel);
  const blink = readLookFlag(hint["blink"], PANEL_DEFAULT_BLINK);
  const rawBlinkMs = hint["blinkMs"];
  const flooredBlinkMs = rawBlinkMs === undefined ? undefined : Math.floor(asCount(rawBlinkMs) ?? Number.NaN);
  const blinkMs =
    flooredBlinkMs !== undefined &&
    Number.isFinite(flooredBlinkMs) &&
    flooredBlinkMs >= PANEL_MIN_BLINK_MS &&
    flooredBlinkMs <= PANEL_MAX_BLINK_MS
      ? flooredBlinkMs
      : PANEL_DEFAULT_BLINK_MS;
  const rawBar = hint["barWidth"];
  const flooredBar = rawBar === undefined ? undefined : Math.floor(asCount(rawBar) ?? Number.NaN);
  const namedBar =
    flooredBar !== undefined && Number.isFinite(flooredBar) && flooredBar >= 1
      ? Math.min(flooredBar, PANEL_MAX_NAMED_BAR_WIDTH)
      : PANEL_DEFAULT_BAR_WIDTH;
  const markWidth = blink ? MARK_WIDTH : 0;
  const fixed =
    markWidth + labelWidth + 1 + (showPercent ? 1 + PANEL_PERCENT_WIDTH : 0) + (showReset ? 1 + PANEL_RESET_WIDTH : 0);
  const maxBar = Math.max(1, PANEL_SIDEBAR_BUDGET - fixed);
  return { header, barWidth: Math.min(namedBar, maxBar), labelWidth, showPercent, showReset, align, sweep, labels, blink, blinkMs };
}

function windowById(usage: GoUsage | undefined): Map<GoWindow["id"], GoWindow> {
  const byId = new Map<GoWindow["id"], GoWindow>();
  const list = asRecord(usage)?.["windows"];
  if (!Array.isArray(list)) return byId;

  for (const entry of list) {
    const record = asRecord(entry);
    if (record === undefined) continue;
    const id = record["id"];
    if (id !== "5h" && id !== "1w" && id !== "1m") continue;
    if (byId.has(id)) continue;

    const window: {
      -readonly [K in keyof GoWindow]: GoWindow[K];
    } = { id };
    const ratio = asCount(record["ratio"]);
    if (ratio !== undefined) window.ratio = Math.min(1, ratio);
    const resetAtMs = asCount(record["resetAtMs"]);
    if (resetAtMs !== undefined) window.resetAtMs = resetAtMs;
    const status = record["status"];
    if (typeof status === "string" && status !== "") window.status = status;
    byId.set(id, window);
  }
  return byId;
}

function resetCountdown(window: GoWindow, nowMs: number): string | undefined {
  const resetAtMs = window.resetAtMs;
  if (resetAtMs === undefined || !Number.isFinite(resetAtMs) || !Number.isFinite(nowMs)) return undefined;
  const remaining = resetAtMs - nowMs;
  if (remaining <= 0) return undefined;
  return formatCompactRemaining(remaining);
}

function panelTone(window: GoWindow): StyleColor | undefined {
  if (goTone(window) === "error") return "error";
  const ratio = window.ratio;
  if (ratio !== undefined && ratio >= GO_WARNING_RATIO) return "warning";
  return undefined;
}

function readFrame(frame: unknown): number | undefined {
  return typeof frame === "number" && Number.isFinite(frame) && frame >= 0 ? Math.floor(frame) : undefined;
}

function sweepIndex(frame: number | undefined, filled: number, sweep: boolean): number {
  if (!sweep || frame === undefined || filled <= 0) return -1;
  return frame % filled;
}

function appendRun(runs: StatSegment[], text: string, tone: StyleColor | undefined): void {
  if (text === "") return;
  const last = runs[runs.length - 1];
  if (last !== undefined && (last.tone ?? undefined) === tone) {
    runs[runs.length - 1] = tone === undefined ? { text: last.text + text } : { text: last.text + text, tone };
    return;
  }
  runs.push(tone === undefined ? { text } : { text, tone });
}

function readReason(reason: unknown): string | undefined {
  return typeof reason === "string" && /^[a-z][a-z0-9-]{0,15}$/.test(reason) ? reason : undefined;
}

function headerLine(): RailLine {
  const text = ` ${HEADER_GLYPH} OPENCODE GO`;
  return { field: "go", text, segments: [{ text, tone: "subdued" }] };
}

function markField(look: PanelLook, nowMs: number, isFirst: boolean): StatSegment | undefined {
  if (!look.blink) return undefined;
  if (!isFirst) return { text: "  " };
  const index = markIndex(nowMs, look.blinkMs);
  const text = `${MARK_FRAMES[index] ?? MARK_REST} `;
  const tone = markToneAt(index);
  return tone === undefined ? { text } : { text, tone };
}

function restingLine(
  label: string,
  look: PanelLook,
  reason: string | undefined,
  nowMs: number,
  isFirst: boolean,
): RailLine {
  const cells = Math.max(1, Math.floor(look.barWidth));
  const segments: StatSegment[] = [];
  const mark = markField(look, nowMs, isFirst);
  if (mark !== undefined) segments.push(mark);
  segments.push({ text: `${labelField(label, look.labelWidth)} ` });
  let trackCells = cells;
  if (reason !== undefined) {
    segments.push({ text: `${reason} `, tone: "subdued" });
    trackCells = Math.max(0, cells - reason.length - 1);
  }
  const tail =
    CELL.repeat(trackCells) +
    (look.showPercent ? ` ${alignCell(NO_READING, PANEL_PERCENT_WIDTH, look.align)}` : "");
  segments.push({ text: tail, tone: "subdued" });
  return { field: "go", text: segments.map((segment) => segment.text).join(""), segments };
}

function valueLine(
  label: string,
  look: PanelLook,
  window: GoWindow,
  nowMs: number,
  frame: number | undefined,
  isFirst: boolean,
): RailLine {
  const tone = panelTone(window);
  const ratio = window.ratio;
  const cells = Math.max(1, Math.floor(look.barWidth));
  const filled = Math.max(0, Math.min(cells, Math.round((ratio ?? 0) * cells)));
  const sweep = sweepIndex(frame, filled, look.sweep);
  const fillTone: StyleColor | undefined = tone ?? "default";

  const runs: StatSegment[] = [];
  for (let index = 0; index < filled; index += 1) {
    appendRun(runs, CELL, index === sweep ? SWEEP_TONE : fillTone);
  }
  for (let index = filled; index < cells; index += 1) {
    appendRun(runs, CELL, "subdued");
  }
  if (look.showPercent) {
    const percent = ratio === undefined ? NO_READING : `${Math.round(ratio * 100)}%`;
    appendRun(runs, ` ${alignCell(percent, PANEL_PERCENT_WIDTH, look.align)}`, tone);
  }

  const segments: StatSegment[] = [];
  const mark = markField(look, nowMs, isFirst);
  if (mark !== undefined) segments.push(mark);
  segments.push({ text: `${labelField(label, look.labelWidth)} ` }, ...runs);
  if (look.showReset) {
    const countdown = resetCountdown(window, nowMs);
    if (countdown !== undefined) {
      segments.push({ text: ` ${alignCell(countdown, PANEL_RESET_WIDTH, look.align)}`, tone: "subdued" });
    }
  }
  return { field: "go", text: segments.map((segment) => segment.text).join(""), segments };
}

export function goPanelLines(
  usage: GoUsage | undefined,
  nowMs: number,
  layout?: unknown,
  frame?: number,
  reason?: unknown,
): readonly RailLine[] {
  try {
    const look = readLook(layout);
    const windows = windowById(usage);
    const tag = windows.size === 0 ? readReason(reason) : undefined;
    const sweepFrame = readFrame(frame);
    const rows = PANEL_WINDOWS.map((id, index) => {
      const label = look.labels[labelKeyFor(id)];
      const window = windows.get(id);
      return window === undefined
        ? restingLine(label, look, index === 0 ? tag : undefined, nowMs, index === 0)
        : valueLine(label, look, window, nowMs, sweepFrame, index === 0);
    });
    return look.header ? [headerLine(), ...rows] : rows;
  } catch {
    const fallback = readLook(undefined);
    return PANEL_WINDOWS.map((id, index) =>
      restingLine(fallback.labels[labelKeyFor(id)], fallback, undefined, nowMs, index === 0),
    );
  }
}
