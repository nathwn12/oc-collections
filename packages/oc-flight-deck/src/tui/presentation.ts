
import type { FlightDeckConfig } from "./config.js";
import { canonicalField } from "./stat-fields.js";
import { statLine, statRows, statSegments, type StatSource, type StatSegment } from "./stats.js";
import { rowStyle, type LineStyle, type StyleColor, type StyleConfig } from "./style.js";

export interface RailLine {
  readonly text: string;
  readonly field?: string;
  readonly segments?: readonly StatSegment[];
}

export function railLines(config: FlightDeckConfig, source: StatSource = {}): readonly RailLine[] {
  if (!config.sidebar.enabled) return [];

  const layout = {
    ...config.layout,
    persist: config.sidebar.persist,
    placeholder: config.sidebar.placeholder,
    durationStyle: config.format.duration,
    timestamp: config.format.timestamp,
    tpsDisplay: config.sidebar.tps.display,
    tpsLabel: config.sidebar.tps.label,
    tpsTtft: config.sidebar.tps.ttft,
    pausedGlyph: config.glyphs.paused,
    hasLifetimeRow: config.sidebar.rows.some((field) => canonicalField(field) === "lifetime"),
  };

  const lines: RailLine[] = config.sidebar.lines.map((text) => ({ text }));
  for (const field of config.sidebar.rows) {
    const segments = statSegments(field, source, layout);
    if (segments !== undefined) {
      lines.push({ field, text: segments.map((segment) => segment.text).join(""), segments });
      continue;
    }
    const text = statLine(field, source, layout) ?? statRows([field], source, layout)[0];
    if (text !== undefined) lines.push({ field, text });
  }

  return lines.slice(0, config.sidebar.maxLines);
}

export function sidebarTextLines(config: FlightDeckConfig, source: StatSource = {}): readonly string[] {
  return railLines(config, source).map((line) => line.text);
}

export const sidebarLines = sidebarTextLines;

export function railLineStyle(style: StyleConfig, line: RailLine): LineStyle {
  return line.field === undefined ? style.lines : rowStyle(style, line.field);
}

export interface RailSpan {
  readonly text: string;
  readonly color: StyleColor;
}

export function railLineSpans(line: RailLine, style: LineStyle): readonly RailSpan[] {
  if (line.segments === undefined) return [{ text: line.text, color: style.color }];
  return line.segments.map((segment) => ({
    text: segment.text,
    color: segment.tone ?? style.color,
  }));
}

export function footerLine(config: FlightDeckConfig): string | undefined {
  return config.footer.enabled ? config.footer.text : undefined;
}
