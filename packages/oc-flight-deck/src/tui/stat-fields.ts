
import { DEFAULT_BAR_WIDTH, formatCost, formatCount, formatDuration, fuelBar } from "./format.js";
import type { DurationStyle, TimestampFormat } from "./format.js";

export interface StatSource {
  readonly caution?: unknown;
  readonly agent?: unknown;
  readonly model?: unknown;
  readonly cost?: unknown;
  readonly costKind?: unknown;
  readonly tokens?: unknown;
  readonly branch?: unknown;
  readonly sessionId?: unknown;
  readonly tree?: unknown;
  readonly lifetime?: unknown;
  readonly context?: unknown;
  readonly project?: unknown;
  readonly status?: unknown;
  readonly busy?: unknown;
  readonly paused?: unknown;
  readonly perms?: unknown;
  readonly tps?: unknown;
  readonly elapsedMs?: unknown;
  readonly lastActionMs?: unknown;
  readonly turns?: unknown;
  readonly spark?: unknown;
  readonly frame?: unknown;
  readonly guard?: unknown;
  readonly go?: unknown;
  readonly goReason?: unknown;
  readonly dex?: unknown;
}

export const STAT_FIELDS = [
  "caution",
  "status",
  "agent",
  "model",
  "branch",
  "spend",
  "lifetime",
  "project",
  "tokens",
  "cache",
  "context",
  "perms",
  "elapsed",
  "updated",
  "tps",
  "spark",
  "reasoning",
  "turns",
  "guard",
  "go",
  "dex",
  "ses",
] as const;

type StatField = (typeof STAT_FIELDS)[number];

export const ANIMATED_FIELDS = ["caution", "status", "elapsed", "tps"] as const;

export function isStatField(value: string): value is StatField {
  return (
    value === "session" ||
    value === "cost" ||
    value === "total" ||
    STAT_FIELDS.some((field) => field === value)
  );
}

export function canonicalField(name: string): string {
  if (name === "session") return "ses";
  if (name === "cost") return "spend";
  if (name === "total") return "lifetime";
  return name;
}

export function fieldLabel(field: string, labels?: Readonly<Record<string, string>>): string {
  const override = labels?.[canonicalField(field)];
  if (override !== undefined) return override;
  return field === "ses" ? "session" : field;
}

export interface LayoutHint {
  readonly labelWidth?: number;
  readonly barWidth?: number;
  readonly sparkWidth?: number;
  readonly durationStyle?: DurationStyle;
  readonly timestamp?: TimestampFormat;
  readonly hasLifetimeRow?: boolean;
  readonly labels?: Readonly<Record<string, string>>;
  readonly tpsDisplay?: "avg" | "rt" | "both";
  readonly tpsLabel?: string;
  readonly pausedGlyph?: string;
  readonly tpsTtft?: boolean;
  readonly persist?: boolean;
  readonly placeholder?: string;
  readonly nowMs?: number;
}

export const DEFAULT_PLACEHOLDER = "0";

export const DEFAULT_LABEL_WIDTH = 10;
export const DEFAULT_SPARK_WIDTH = 12;

export function skeletonValue(field: string, layout: LayoutHint): string | undefined {
  switch (canonicalField(field)) {
    case "spend":
    case "lifetime":
    case "project":
      return formatCost(0);
    case "tokens":
      return "0 in · 0 out";
    case "cache":
      return "0 read";
    case "context":
      return `${fuelBar(0, layout.barWidth ?? DEFAULT_BAR_WIDTH)} ~0%`;
    case "perms":
      return "0 waiting";
    case "elapsed":
      return formatDuration(0, layout.durationStyle);
    case "tps": {
      const label = layout.tpsLabel ?? "tok/s";
      return layout.tpsDisplay === "both" ? `0 rt · 0 avg` : `0 ${label}`;
    }
    case "spark":
      return "▁".repeat(Math.max(0, Math.floor(layout.sparkWidth ?? DEFAULT_SPARK_WIDTH)));
    case "reasoning":
      return formatCount(0);
    case "turns":
      return "0";
    case "go":
      return "○ 0 ○ 0 ○ 0";
    case "dex":
      return "unavailable";
    case "status":
      return "○ idle";
    case "agent":
    case "model":
    case "ses":
      return "none";
    case "branch":
      return "no branch";
    case "guard":
      return "unknown";
    default:
      return undefined;
  }
}
