
import { DEFAULT_BAR_WIDTH, clip, formatCost, formatCount, formatDuration, formatTimestamp, fuelBar, sparkline } from "./format.js";
import { asCount, asRecord, asText } from "./coerce.js";
import { GO_NO_DATA_REASONS } from "./go.js";
import { goResetSuffix, goTone, type GoWindow } from "./go-usage.js";
import { guardToken } from "./guard-tokens.js";
import type { StyleColor } from "./style.js";
import {
  DEFAULT_LABEL_WIDTH,
  DEFAULT_PLACEHOLDER,
  DEFAULT_SPARK_WIDTH,
  canonicalField,
  fieldLabel,
  isStatField,
  skeletonValue,
  type LayoutHint,
  type StatSource,
} from "./stat-fields.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

const FLOOR_MARK = String.fromCharCode(0x2265);

function feeMark(kind: unknown): string {
  if (kind === "bounded") return FLOOR_MARK;
  return "";
}

const SES_PREVIEW_WIDTH = 18;

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

function plain(value: string): string {
  return value.replace(CONTROL_CHARS, " ");
}

function formatRow(label: string, value: string, labelWidth: number): string {
  return `${labelPrefix(label, labelWidth)}${plain(value)}`;
}

function labelPrefix(label: string, labelWidth: number): string {
  return `${label.padEnd(labelWidth)}${label.length >= labelWidth ? " " : ""}`;
}

export interface StatSegment {
  readonly text: string;
  readonly tone?: StyleColor;
}

const GO_ORDER: readonly GoWindow["id"][] = ["5h", "1w", "1m"];

const DIAL_STEPS: readonly (readonly [number, string])[] = [
  [13, "○"],
  [38, "◔"],
  [63, "◑"],
  [88, "◕"],
  [101, "●"],
];

function dialGlyph(percent: number): string {
  for (const [limit, glyph] of DIAL_STEPS) {
    if (percent < limit) return glyph;
  }
  return "●";
}

function asGoWindows(value: unknown): readonly GoWindow[] {
  const list = asRecord(value)?.windows;
  if (!Array.isArray(list)) return [];
  const windows: GoWindow[] = [];
  for (const entry of list) {
    const window = asRecord(entry);
    if (window === undefined) continue;
    const id = asText(window["id"]);
    if (id !== "5h" && id !== "1w" && id !== "1m") continue;
    const ratio = asCount(window["ratio"]);
    if (ratio === undefined) continue;
    const result: {
      -readonly [K in keyof GoWindow]: GoWindow[K];
    } = { id, ratio: Math.min(1, ratio) };
    const resetAtMs = asCount(window["resetAtMs"]);
    if (resetAtMs !== undefined) result.resetAtMs = resetAtMs;
    const status = asText(window["status"]);
    if (status !== undefined) result.status = status;
    windows.push(result);
  }
  windows.sort((a, b) => GO_ORDER.indexOf(a.id) - GO_ORDER.indexOf(b.id));
  return windows;
}

function goReasonValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value === "no-bridge" || value === "no-ratio") return value;
  return (GO_NO_DATA_REASONS as readonly string[]).includes(value) ? value : undefined;
}

function goValueSegments(source: StatSource, layout: LayoutHint, name: "go" | "dex" = "go"): StatSegment[] | undefined {
  let windows = asGoWindows(source[name]);
  const nowMs = layout.nowMs ?? Date.now();
  if (name === "dex") windows = windows.filter(w => w.id !== "1m" && w.resetAtMs !== undefined && w.resetAtMs > nowMs);
  if (windows.length === 0) return undefined;
  if (name === "dex") windows = (["5h", "1w"] as const).map(id => windows.find(w => w.id === id) ?? { id });

  let flagged = -1;
  let flaggedRatio = Number.NEGATIVE_INFINITY;
  for (const [index, window] of windows.entries()) {
    if (goTone(window) !== "error") continue;
    const ratio = window.ratio ?? 0;
    if (flagged < 0 || ratio > flaggedRatio) {
      flagged = index;
      flaggedRatio = ratio;
    }
  }
  const chunks: StatSegment[][] = [];
  for (const [index, window] of windows.entries()) {
    if (window.ratio === undefined) { chunks.push([{ text: "\u2014" }]); continue; }
    const percent = Math.round((window.ratio ?? 0) * 100);
    const tone: StyleColor | undefined = goTone(window) === "error" ? "error" : undefined;
    const chunk: StatSegment[] = [{ text: `${dialGlyph(percent)} ${percent}`, tone }];
    const suffix = index === flagged ? goResetSuffix(window, nowMs) : undefined;
    if (suffix !== undefined) chunk.push({ text: suffix, tone });
    chunks.push(chunk);
  }

  const segments: StatSegment[] = [];
  chunks.forEach((chunk, index) => {
    if (index > 0) segments.push({ text: " " });
    segments.push(...chunk);
  });
  return segments;
}

function asCautionMark(value: unknown): { glyph: string; tone: StyleColor; text: string } | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const glyph = asText(record["glyph"]);
  const text = asText(record["text"]);
  const tone = record["tone"];
  if (glyph === undefined || text === undefined) return undefined;
  if (tone !== "warning" && tone !== "error") return undefined;
  return { glyph, tone, text };
}

function cautionValueSegments(source: StatSource): StatSegment[] | undefined {
  const mark = asCautionMark(source.caution);
  if (mark !== undefined) {
    const text = plain(mark.text);
    return [
      { text: text.slice(0, mark.glyph.length), tone: mark.tone },
      { text: text.slice(mark.glyph.length) },
    ];
  }
  const text = asText(source.caution);
  return text === undefined ? undefined : [{ text: plain(text) }];
}

export function statLine(
  field: string,
  source: StatSource,
  layout: LayoutHint = {},
): string | undefined {
  const labelWidth = layout.labelWidth ?? DEFAULT_LABEL_WIDTH;
  const barWidth = layout.barWidth ?? DEFAULT_BAR_WIDTH;
  const sparkWidth = layout.sparkWidth ?? DEFAULT_SPARK_WIDTH;
  const row = (label: string, value: string): string =>
    formatRow(fieldLabel(label, layout.labels), value, labelWidth);

  switch (canonicalField(field)) {
    case "caution": {
      const value = cautionValueSegments(source);
      return value === undefined
        ? undefined
        : row("caution", value.map((segment) => segment.text).join(""));
    }
    case "status": {
      const status = asText(source.status);
      const paused = source.paused === true;
      if (status === undefined && source.busy === undefined && !paused) return undefined;
      if (paused) return row("status", `${layout.pausedGlyph ?? "‖"} paused`);
      if (source.busy === false || (source.busy !== true && status !== "running")) {
        return row("status", "○ idle");
      }
      const frame = Math.floor(asCount(source.frame) ?? 0);
      return row("status", `${SPINNER[frame % SPINNER.length]} running`);
    }
    case "agent": {
      const agent = asText(source.agent);
      return agent === undefined ? undefined : row("agent", agent);
    }
    case "model": {
      const model = asRecord(source.model);
      const id = asText(model?.id);
      if (id === undefined) return undefined;
      const variant = asText(model?.variant);
      return row("model", variant === undefined ? id : `${id} · ${variant}`);
    }
    case "branch": {
      const branch = asText(source.branch);
      return branch === undefined ? undefined : row("branch", branch);
    }
    case "spend": {
      const cost = asCount(source.cost);
      const tree = asRecord(source.tree);
      const treeCost = asCount(tree?.cost);
      const count = asCount(tree?.count);
      const family = count !== undefined && count > 0 ? count : 0;

      const merge =
        layout.hasLifetimeRow !== true &&
        cost !== undefined &&
        treeCost !== undefined &&
        family > 0 &&
        treeCost > cost;

      if (!merge) {
        return row(field, `${feeMark(source.costKind)}${formatCost(cost ?? 0)}`);
      }

      const plural = family === 1 ? "subagent" : "subagents";
      return row(field, `${feeMark(tree?.kind)}${formatCost(treeCost as number)} · ${family} ${plural}`);
    }
    case "lifetime": {
      const live = asRecord(source.tree);
      const durable = asRecord(source.lifetime);
      const cost = asCount(durable?.cost) ?? asCount(live?.cost) ?? 0;
      const count = asCount(live?.count) ?? 0;
      const plural = count === 1 ? "subagent" : "subagents";
      return row(field, `${feeMark(durable?.kind ?? live?.kind)}${formatCost(cost)} · ${count} ${plural}`);
    }
    case "project": {
      const project = asRecord(source.project);
      const cost = asCount(project?.cost) ?? 0;
      const count = asCount(project?.count);
      return row("project", `${formatCost(cost)}${count !== undefined && count > 1 ? ` · ${count} sessions` : ""}`);
    }
    case "tokens": {
      const tokens = asRecord(source.tokens);
      const input = asCount(tokens?.input);
      const output = asCount(tokens?.output);
      return row("tokens", `${formatCount(input ?? 0)} in · ${formatCount(output ?? 0)} out`);
    }
    case "cache": {
      const tokens = asRecord(source.tokens);
      const cache = asRecord(tokens?.cache);
      const read = asCount(cache?.read) ?? 0;
      const input = asCount(tokens?.input);
      const total = input === undefined ? undefined : read + input;
      if (read === 0) {
        return total === undefined || total === 0
          ? row("cache", `0 read`)
          : row("cache", `0% hit · 0 read`);
      }
      const value =
        total === undefined || total === 0
          ? `${formatCount(read)} read`
          : `${Math.round((read / total) * 100)}% hit · ${formatCount(read)} read`;
      return row("cache", value);
    }
    case "context": {
      const context = asRecord(source.context);
      const used = asCount(context?.used);
      const limit = asCount(context?.limit);
      if (used === undefined || used === 0) return row("context", "~0 used");
      if (limit === undefined || limit === 0) return row("context", `~${formatCount(used)} used`);
      const ratio = used / limit;
      return row("context", `${fuelBar(ratio, barWidth)} ~${Math.round(Math.min(1, ratio) * 100)}%`);
    }
    case "perms": {
      const perms = asRecord(source.perms);
      const count = asCount(perms?.["count"]);
      if (count === undefined || count === 0) return undefined;
      const action = asText(perms?.["action"]);
      const resource = asText(perms?.["resource"]);

      if (count > 1) {
        return row("perms", action === undefined ? `${count} waiting` : `${count} waiting · ${action}`);
      }
      if (action === undefined) return row("perms", "1 waiting");
      return row("perms", resource === undefined ? action : `${action} · ${clip(resource, 18)}`);
    }
    case "elapsed": {
      const ms = asCount(source.elapsedMs) ?? 0;
      return row("elapsed", formatDuration(ms, layout.durationStyle));
    }
    case "updated": {
      const ms = asCount(source.lastActionMs);
      if (ms === undefined || ms <= 0) return undefined;
      const value = formatTimestamp(ms, layout.timestamp);
      return value === undefined ? undefined : row("updated", value);
    }
    case "tps": {
      const pair = asRecord(source.tps);
      const rt = asCount(pair?.["rt"]);
      const avg = asCount(pair?.["avg"]);
      const ttft = asCount(pair?.["ttft"]);
      const shownTtft = (layout.tpsTtft ?? true) ? ttft : undefined;
      const display = layout.tpsDisplay ?? "rt";
      const label = layout.tpsLabel ?? "tok/s";
      const rounded = (value: number | undefined): number => {
        const value_ = value === undefined ? 0 : Math.round(value);
        return value_ > 0 ? value_ : 0;
      };
      const current = rounded(rt);
      const settled = rounded(avg);
      const suffix = shownTtft === undefined ? "" : ` · ${shownTtft.toFixed(1)}s ttft`;
      if (display === "rt") {
        return row("tps", current > 0 ? `${current} ${label}${suffix}` : `0 ${label}`);
      }
      if (display === "both") {
        const head = `${current} rt · ${settled} avg`;
        return row("tps", settled > 0 ? head + suffix : head);
      }
      return row("tps", `${settled} ${label}`);
    }
    case "spark": {
      const values = Array.isArray(source.spark) ? source.spark.map((value) => asCount(value) ?? 0) : [];
      const windowed = values.slice(-Math.max(2, Math.floor(sparkWidth)));
      if (windowed.length < 2) return undefined;
      return row("spark", sparkline(windowed));
    }
    case "reasoning": {
      const reasoning = asCount(asRecord(source.tokens)?.reasoning) ?? 0;
      return row("reasoning", formatCount(reasoning));
    }
    case "turns": {
      const turns = asCount(source.turns);
      if (turns === undefined || turns === 0) return undefined;
      return row("turns", String(turns));
    }
    case "guard": {
      const token = guardToken(source.guard);
      return token === undefined ? undefined : row("guard", token);
    }
    case "ses": {
      const id = asText(source.sessionId);
      const budget = Math.max(
        8,
        SES_PREVIEW_WIDTH -
          Math.max(
            0,
            labelPrefix(fieldLabel("ses", layout.labels), labelWidth).length -
              labelPrefix("ses", labelWidth).length,
          ),
      );
      return id === undefined ? undefined : row("ses", clip(id, budget));
    }
    case "go":
    case "dex": {
      const name = canonicalField(field) as "go" | "dex";
      const value = goValueSegments(source, layout, name);
      if (name === "dex" && value === undefined) return row("dex", "unavailable");
      if (name === "go" && value === undefined && layout.persist === true) {
        const windows = asRecord(source.go)?.["windows"];
        const reason =
          goReasonValue(source.goReason) ??
          (Array.isArray(windows) && windows.length > 0 ? "no-ratio" : undefined);
        return reason === undefined ? undefined : row("go", reason);
      }
      return value === undefined ? undefined : row(name, value.map((segment) => segment.text).join(""));
    }
    default:
      return undefined;
  }
}

export function statSegments(
  field: string,
  source: StatSource,
  layout: LayoutHint = {},
): readonly StatSegment[] | undefined {
  const name = canonicalField(field);
  if (name === "caution") {
    const value = cautionValueSegments(source);
    if (value === undefined) return undefined;
    return [
      { text: labelPrefix(fieldLabel("caution", layout.labels), layout.labelWidth ?? DEFAULT_LABEL_WIDTH) },
      ...value,
    ];
  }
  if (name !== "go" && name !== "dex") return undefined;
  const value = goValueSegments(source, layout, name);
  if (value === undefined) return undefined;
  return [{ text: labelPrefix(fieldLabel(name, layout.labels), layout.labelWidth ?? DEFAULT_LABEL_WIDTH) }, ...value];
}

export function statRows(
  fields: readonly string[],
  source: StatSource,
  layout: LayoutHint = {},
): readonly string[] {
  const hint: LayoutHint = {
    ...layout,
    hasLifetimeRow: fields.some((field) => canonicalField(field) === "lifetime"),
  };
  const persist = hint.persist === true;
  const placeholder = hint.placeholder ?? DEFAULT_PLACEHOLDER;
  const labelWidth = hint.labelWidth ?? DEFAULT_LABEL_WIDTH;
  const rows: string[] = [];
  for (const field of fields) {
    const name = canonicalField(field);
    const line = statLine(field, source, hint);
    if (line !== undefined) {
      rows.push(line);
      continue;
    }
    if (!persist || !isStatField(name) || name === "caution") continue;
    rows.push(formatRow(fieldLabel(name, hint.labels), skeletonValue(name, hint) ?? placeholder, labelWidth));
  }
  return rows;
}
