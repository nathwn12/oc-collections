
import { DEFAULT_PLACEHOLDER, canonicalField, isStatField, STAT_FIELDS } from "./stats.js";
import { defaultLifetimeTotalsPath } from "./lifetime-totals.js";
import type { CautionThresholds } from "./caution.js";
import type { DurationStyle, TimestampDateStyle, TimestampTimeStyle } from "./format.js";
import {
  DEFAULT_STYLE,
  STYLE_ATTRIBUTES,
  STYLE_COLORS,
  type LineStyle,
  type StyleAttribute,
  type StyleColor,
  type StyleConfig,
} from "./style.js";

interface SidebarConfig {
  readonly enabled: boolean;
  readonly lines: readonly string[];
  readonly footer: SidebarFooterConfig;
  readonly rows: readonly string[];
  readonly tps: TpsConfig;
  readonly persist: boolean;
  readonly placeholder: string;
  readonly maxLines: number;
}

export interface GoPanelLook {
  readonly header: boolean;
  readonly barWidth: number;
  readonly labelWidth: number;
  readonly percent: boolean;
  readonly reset: boolean;
  readonly align: "left" | "right" | "center";
  readonly sweep: boolean;
  readonly labels: {
    readonly rolling: string;
    readonly weekly: string;
    readonly monthly: string;
  };
  readonly blink: boolean;
  readonly blinkMs: number;
}

export const DEFAULT_GO_PANEL_LOOK: GoPanelLook = {
  header: false,
  barWidth: 10,
  labelWidth: 6,
  percent: true,
  reset: true,
  align: "right",
  sweep: false,
  labels: { rolling: "rolling", weekly: "weekly", monthly: "monthly" },
  blink: true,
  blinkMs: 700,
};

export type TpsScope = "family" | "session";

export type TpsDisplay = "avg" | "rt" | "both";

export const DEFAULT_TPS_SCOPE: TpsScope = "family";

export const DEFAULT_TPS_DISPLAY: TpsDisplay = "rt";

export const DEFAULT_TPS_TTFT = true;

export const DEFAULT_TPS_LABEL = "tok/s";

interface TpsConfig {
  readonly scope: TpsScope;
  readonly display: TpsDisplay;
  readonly label: string;
  readonly ttft: boolean;
}

interface SidebarFooterConfig {
  readonly lines: readonly string[];
  readonly go: boolean | GoPanelLook;
}

interface FooterConfig {
  readonly enabled: boolean;
  readonly text: string;
}

interface CautionConfig {
  readonly enabled: boolean;
  readonly toolWatchSeconds: number;
  readonly toolCautionSeconds: number;
  readonly turnWatchSeconds: number;
  readonly turnCautionSeconds: number;
  readonly repeatThreshold: number;
  readonly exemptTools: readonly string[];
  readonly toast: boolean;
}

export interface FlightDeckConfig {
  readonly sidebar: SidebarConfig;
  readonly footer: FooterConfig;
  readonly caution: CautionConfig;
  readonly notifications: NotificationsConfig;
  readonly layout: LayoutConfig;
  readonly format: FormatConfig;
  readonly glyphs: GlyphConfig;
  readonly style: StyleConfig;
  readonly refresh: number;
  readonly lifetimeTotalsPath: string;
}

export function cautionThresholds(config: CautionConfig): CautionThresholds {
  return {
    toolWatchMs: config.toolWatchSeconds * 1_000,
    toolCautionMs: config.toolCautionSeconds * 1_000,
    turnWatchMs: config.turnWatchSeconds * 1_000,
    turnCautionMs: config.turnCautionSeconds * 1_000,
    repeatThreshold: config.repeatThreshold,
    exemptTools: config.exemptTools,
  };
}

interface LayoutConfig {
  readonly labelWidth: number;
  readonly barWidth: number;
  readonly sparkWidth: number;
  readonly labels?: Readonly<Record<string, string>>;
}

interface GlyphConfig {
  readonly watch: string;
  readonly caution: string;
  readonly clear: string;
  readonly paused: string;
}

export interface TimestampConfig {
  readonly locale?: string;
  readonly dateStyle: TimestampDateStyle;
  readonly timeStyle: TimestampTimeStyle;
  readonly hour12?: boolean;
  readonly timeZone?: string;
}

interface FormatConfig {
  readonly duration: DurationStyle;
  readonly timestamp: TimestampConfig;
}

const DEFAULT_LAYOUT: LayoutConfig = {
  labelWidth: 10,
  barWidth: 10,
  sparkWidth: 12,
};

export const DEFAULT_TIMESTAMP: TimestampConfig = { dateStyle: "short", timeStyle: "medium" };

const DEFAULT_FORMAT: FormatConfig = {
  duration: "spaced",
  timestamp: DEFAULT_TIMESTAMP,
};

const DEFAULT_GLYPHS: GlyphConfig = {
  watch: "▲",
  caution: "●",
  clear: "○",
  paused: "‖",
};

export interface NotificationsConfig {
  readonly enabled: boolean;
  readonly config: boolean;
  readonly copy: boolean;
  readonly caution: boolean;
}

export const DEFAULT_NOTIFICATIONS: NotificationsConfig = {
  enabled: true,
  config: true,
  copy: true,
  caution: true,
};

const DEFAULT_CAUTION: CautionConfig = {
  enabled: false,
  toolWatchSeconds: 180,
  toolCautionSeconds: 420,
  turnWatchSeconds: 600,
  turnCautionSeconds: 1200,
  repeatThreshold: 3,
  exemptTools: ["question", "task", "subagent", "agent", "delegate", "delegate_many", "delegate_task", "tools.delegate", "tools.delegate_many", "tools.subagent", "tools.task"],
  toast: false,
};

export const DEFAULT_SIDEBAR_LINES: readonly string[] = [];

export const DEFAULT_SIDEBAR_FOOTER_LINES: readonly string[] = [];

export const DEFAULT_SIDEBAR_ROWS: readonly string[] = [
  "status",
  "agent",
  "model",
  "spend",
  "project",
  "tokens",
  "cache",
  "context",
  "perms",
  "elapsed",
  "tps",
];

export const MAX_LINES = 24;

export const DEFAULT_REFRESH_MS = 100;

const MAX_REFRESH_MS = 60_000;

export const MIN_REFRESH_MS = 16;

export const DEFAULT_FOOTER_TEXT = "Flight Deck";

export const DEFAULT_CONFIG: FlightDeckConfig = {
  sidebar: {
    enabled: true,
    lines: DEFAULT_SIDEBAR_LINES,
    footer: { lines: DEFAULT_SIDEBAR_FOOTER_LINES, go: false },
    rows: DEFAULT_SIDEBAR_ROWS,
    tps: {
      scope: DEFAULT_TPS_SCOPE,
      display: DEFAULT_TPS_DISPLAY,
      label: DEFAULT_TPS_LABEL,
      ttft: DEFAULT_TPS_TTFT,
    },
    persist: true,
    placeholder: DEFAULT_PLACEHOLDER,
    maxLines: MAX_LINES,
  },
  footer: { enabled: false, text: DEFAULT_FOOTER_TEXT },
  caution: DEFAULT_CAUTION,
  notifications: DEFAULT_NOTIFICATIONS,
  layout: DEFAULT_LAYOUT,
  format: DEFAULT_FORMAT,
  glyphs: DEFAULT_GLYPHS,
  style: DEFAULT_STYLE,
  refresh: DEFAULT_REFRESH_MS,
  lifetimeTotalsPath: defaultLifetimeTotalsPath(),
};

const MAX_LINE_LENGTH = 120;

const CONTROL_CHAR = /[\u0000-\u001F\u007F-\u009F]/;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

function normalizeText(value: string, path: string, issues: string[]): string {
  if (!CONTROL_CHAR.test(value)) return value.trim();
  issues.push(`${path} contained control characters; they were replaced with spaces`);
  return value.replace(CONTROL_CHARS, " ").replace(/ {2,}/g, " ").trim();
}

interface ConfigResolution {
  readonly config: FlightDeckConfig;
  readonly issues: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoolean(value: unknown, fallback: boolean, path: string, issues: string[]): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  issues.push(`${path} must be true or false; using ${fallback}`);
  return fallback;
}

function readText(value: unknown, fallback: string, path: string, issues: string[]): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    issues.push(`${path} must be a string; using the default`);
    return fallback;
  }
  const text = normalizeText(value, path, issues);
  if (text.length === 0) {
    issues.push(`${path} must not be empty; using the default`);
    return fallback;
  }
  if (text.length > MAX_LINE_LENGTH) {
    issues.push(`${path} was longer than ${MAX_LINE_LENGTH} characters; it was shortened`);
    return text.slice(0, MAX_LINE_LENGTH);
  }
  return text;
}

function readLineList(
  value: unknown,
  issues: string[],
  maxLines: number,
  fallback: readonly string[],
  path: string,
): readonly string[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value)) {
    issues.push(`${path} must be an array of strings; using the default lines`);
    return fallback;
  }
  if (value.length === 0) return [];

  const lines: string[] = [];
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (typeof entry !== "string") {
      issues.push(`${entryPath} must be a string; skipping it`);
      return;
    }
    const text = normalizeText(entry, entryPath, issues);
    if (text.length === 0) {
      issues.push(`${entryPath} is empty; skipping it`);
      return;
    }
    if (text.length > MAX_LINE_LENGTH) {
      issues.push(`${entryPath} was longer than ${MAX_LINE_LENGTH} characters; it was shortened`);
      lines.push(text.slice(0, MAX_LINE_LENGTH));
      return;
    }
    lines.push(text);
  });

  if (lines.length === 0) {
    issues.push(`${path} had no usable entries; using the default lines`);
    return fallback;
  }
  if (lines.length > maxLines) {
    issues.push(`${path} has ${lines.length} entries; keeping the first ${maxLines}`);
    return lines.slice(0, maxLines);
  }
  return lines;
}

function readLines(value: unknown, issues: string[], maxLines: number): readonly string[] {
  return readLineList(value, issues, maxLines, DEFAULT_SIDEBAR_LINES, "sidebar.lines");
}

function readSidebarFooterLines(value: unknown, issues: string[]): readonly string[] {
  return readLineList(value, issues, MAX_LINES, DEFAULT_SIDEBAR_FOOTER_LINES, "sidebar.footer.lines");
}

const GO_LABEL_MAX_LENGTH = 24;

function readGoLabel(value: unknown, fallback: string, path: string, issues: string[]): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    issues.push(`${path} must be a string; using the default`);
    return fallback;
  }
  const text = normalizeText(value, path, issues);
  if (text.length === 0) {
    issues.push(`${path} must not be empty; using the default`);
    return fallback;
  }
  if (text.length > GO_LABEL_MAX_LENGTH) {
    issues.push(`${path} was longer than ${GO_LABEL_MAX_LENGTH} characters; using the default`);
    return fallback;
  }
  return text;
}

function readGoLabels(value: unknown, issues: string[]): GoPanelLook["labels"] {
  if (value === undefined) return DEFAULT_GO_PANEL_LOOK.labels;
  if (!isRecord(value)) {
    issues.push("sidebar.footer.go.labels must be an object; using the defaults");
    return DEFAULT_GO_PANEL_LOOK.labels;
  }
  return {
    rolling: readGoLabel(value["rolling"], DEFAULT_GO_PANEL_LOOK.labels.rolling, "sidebar.footer.go.labels.rolling", issues),
    weekly: readGoLabel(value["weekly"], DEFAULT_GO_PANEL_LOOK.labels.weekly, "sidebar.footer.go.labels.weekly", issues),
    monthly: readGoLabel(value["monthly"], DEFAULT_GO_PANEL_LOOK.labels.monthly, "sidebar.footer.go.labels.monthly", issues),
  };
}

function readGoAlign(value: unknown, issues: string[]): GoPanelLook["align"] {
  if (value === undefined) return DEFAULT_GO_PANEL_LOOK.align;
  if (value === "left" || value === "right" || value === "center") return value;
  issues.push('sidebar.footer.go.align must be "left", "right" or "center"; using "right"');
  return DEFAULT_GO_PANEL_LOOK.align;
}

function readFooterGo(value: unknown, issues: string[]): boolean | GoPanelLook {
  if (value === undefined) return DEFAULT_CONFIG.sidebar.footer.go;
  if (typeof value === "boolean") return value;
  if (!isRecord(value)) {
    issues.push("sidebar.footer.go must be true, false or an object; using false");
    return false;
  }
  return {
    header: readBoolean(value["header"], DEFAULT_GO_PANEL_LOOK.header, "sidebar.footer.go.header", issues),
    barWidth: readNumber(
      value["barWidth"],
      DEFAULT_GO_PANEL_LOOK.barWidth,
      "sidebar.footer.go.barWidth",
      issues,
      1,
      40,
    ),
    labelWidth: readNumber(
      value["labelWidth"],
      DEFAULT_GO_PANEL_LOOK.labelWidth,
      "sidebar.footer.go.labelWidth",
      issues,
      5,
      24,
    ),
    percent: readBoolean(value["percent"], DEFAULT_GO_PANEL_LOOK.percent, "sidebar.footer.go.percent", issues),
    reset: readBoolean(value["reset"], DEFAULT_GO_PANEL_LOOK.reset, "sidebar.footer.go.reset", issues),
    align: readGoAlign(value["align"], issues),
    sweep: readBoolean(value["sweep"], DEFAULT_GO_PANEL_LOOK.sweep, "sidebar.footer.go.sweep", issues),
    labels: readGoLabels(value["labels"], issues),
    blink: readBoolean(value["blink"], DEFAULT_GO_PANEL_LOOK.blink, "sidebar.footer.go.blink", issues),
    blinkMs: readNumber(
      value["blinkMs"],
      DEFAULT_GO_PANEL_LOOK.blinkMs,
      "sidebar.footer.go.blinkMs",
      issues,
      200,
      5000,
    ),
  };
}

function readRows(value: unknown, issues: string[], maxLines: number): readonly string[] {
  if (value === undefined) return DEFAULT_SIDEBAR_ROWS;
  if (!Array.isArray(value) || value.length === 0) {
    issues.push("sidebar.rows must be a non-empty array of field names; using the default rows");
    return DEFAULT_SIDEBAR_ROWS;
  }

  const rows: string[] = [];
  value.forEach((entry, index) => {
    const path = `sidebar.rows[${index}]`;
    if (typeof entry !== "string") {
      issues.push(`${path} must be a string; skipping it`);
      return;
    }
    const name = normalizeText(entry, path, issues).toLowerCase();
    if (name.length === 0) {
      issues.push(`${path} is empty; skipping it`);
      return;
    }
    if (!isStatField(name)) {
      issues.push(`${path} is not a known field (${STAT_FIELDS.join(", ")}); skipping it`);
      return;
    }
    const canonical = canonicalField(name);
    const duplicateOf = rows.find((entry) => canonicalField(entry) === canonical);
    if (duplicateOf !== undefined) {
      issues.push(`${path} duplicates ${duplicateOf}; rendering the row once`);
      return;
    }
    rows.push((name as string) === "session" ? "ses" : name);
  });

  if (rows.length === 0) {
    issues.push("sidebar.rows had no usable entries; using the default rows");
    return DEFAULT_SIDEBAR_ROWS;
  }
  return rows.slice(0, maxLines);
}

function readTpsScope(value: unknown, issues: string[]): TpsScope {
  if (value === undefined) return DEFAULT_TPS_SCOPE;
  if (value === "family" || value === "session") return value;
  issues.push(`sidebar.tps.scope must be "family" or "session"; using "${DEFAULT_TPS_SCOPE}"`);
  return DEFAULT_TPS_SCOPE;
}

function readTpsDisplay(value: unknown, issues: string[]): TpsDisplay {
  if (value === undefined) return DEFAULT_TPS_DISPLAY;
  if (value === "avg" || value === "rt" || value === "both") return value;
  issues.push(`sidebar.tps.display must be "avg", "rt" or "both"; using "${DEFAULT_TPS_DISPLAY}"`);
  return DEFAULT_TPS_DISPLAY;
}

function readTpsTtft(value: unknown, issues: string[]): boolean {
  return readBoolean(value, DEFAULT_TPS_TTFT, "sidebar.tps.ttft", issues);
}

const TPS_LABEL_MAX_LENGTH = 16;

function readTpsLabel(value: unknown, issues: string[]): string {
  if (value === undefined) return DEFAULT_TPS_LABEL;
  if (typeof value !== "string") {
    issues.push("sidebar.tps.label must be a string; using the default");
    return DEFAULT_TPS_LABEL;
  }
  const text = normalizeText(value, "sidebar.tps.label", issues);
  if (text.length === 0) {
    issues.push("sidebar.tps.label must not be empty; using the default");
    return DEFAULT_TPS_LABEL;
  }
  if (text.length > TPS_LABEL_MAX_LENGTH) {
    issues.push(`sidebar.tps.label was longer than ${TPS_LABEL_MAX_LENGTH} characters; using the default`);
    return DEFAULT_TPS_LABEL;
  }
  return text;
}

function readTps(section: Record<string, unknown>, issues: string[]): TpsConfig {
  const raw = section["tps"];
  if (raw !== undefined && !isRecord(raw)) {
    issues.push("sidebar.tps must be an object; using defaults");
    return {
      scope: DEFAULT_TPS_SCOPE,
      display: DEFAULT_TPS_DISPLAY,
      label: DEFAULT_TPS_LABEL,
      ttft: DEFAULT_TPS_TTFT,
    };
  }
  const tps = isRecord(raw) ? raw : {};
  return {
    scope: readTpsScope(tps["scope"], issues),
    display: readTpsDisplay(tps["display"], issues),
    label: readTpsLabel(tps["label"], issues),
    ttft: readTpsTtft(tps["ttft"], issues),
  };
}

function readMaxLines(value: unknown, issues: string[]): number {
  return readNumber(value, MAX_LINES, "sidebar.maxLines", issues, 1, MAX_LINES);
}

type SectionKey = "sidebar" | "footer" | "caution" | "notifications" | "layout" | "format" | "glyphs" | "style";

function sectionOf(options: Record<string, unknown>, key: SectionKey): Record<string, unknown> {
  const value = options[key];
  return isRecord(value) ? value : {};
}

function readLifetimeTotalsPath(value: unknown, issues: string[]): string {
  if (value === undefined) return DEFAULT_CONFIG.lifetimeTotalsPath;
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push("lifetimeTotalsPath must be a non-empty string; using the default path");
    return DEFAULT_CONFIG.lifetimeTotalsPath;
  }
  return value.trim();
}

function readRefresh(value: unknown, issues: string[]): number {
  if (value === undefined) return DEFAULT_REFRESH_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    issues.push("refresh must be a number of milliseconds; using the default");
    return DEFAULT_REFRESH_MS;
  }
  if (value > MAX_REFRESH_MS) {
    issues.push(`refresh was longer than ${MAX_REFRESH_MS}ms; using ${MAX_REFRESH_MS}`);
    return MAX_REFRESH_MS;
  }
  if (value > 0 && value < MIN_REFRESH_MS) {
    issues.push(`refresh was faster than ${MIN_REFRESH_MS}ms; using ${MIN_REFRESH_MS}`);
    return MIN_REFRESH_MS;
  }
  return value;
}

function mergeSection(
  file: Record<string, unknown>,
  host: Record<string, unknown>,
  key: SectionKey,
): unknown {
  const fileValue = file[key];
  const hostValue = host[key];
  if (hostValue !== undefined && !isRecord(hostValue)) return hostValue;
  if (fileValue !== undefined && !isRecord(fileValue) && hostValue === undefined) return fileValue;
  const merged: Record<string, unknown> = { ...sectionOf(file, key), ...sectionOf(host, key) };
  if (key === "sidebar") {
    const fileSidebar = sectionOf(file, key);
    const hostSidebar = sectionOf(host, key);
    const fileFooter = fileSidebar["footer"];
    const hostFooter = hostSidebar["footer"];
    if (isRecord(fileFooter) && isRecord(hostFooter)) {
      merged["footer"] = { ...fileFooter, ...hostFooter };
    }
    const fileTps = fileSidebar["tps"];
    const hostTps = hostSidebar["tps"];
    if (isRecord(fileTps) && isRecord(hostTps)) {
      merged["tps"] = { ...fileTps, ...hostTps };
    }
  }
  if (key === "format") {
    const fileTimestamp = sectionOf(file, key)["timestamp"];
    const hostTimestamp = sectionOf(host, key)["timestamp"];
    if (isRecord(fileTimestamp) && isRecord(hostTimestamp)) {
      merged["timestamp"] = { ...fileTimestamp, ...hostTimestamp };
    }
  }
  return merged;
}

export function mergeOptions(fileOptions: unknown, hostOptions: unknown): Record<string, unknown> {
  const file = isRecord(fileOptions) ? fileOptions : {};
  const host = isRecord(hostOptions) ? hostOptions : {};
  return {
    ...file,
    ...host,
    sidebar: mergeSection(file, host, "sidebar"),
    footer: mergeSection(file, host, "footer"),
    caution: mergeSection(file, host, "caution"),
    notifications: mergeSection(file, host, "notifications"),
    layout: mergeSection(file, host, "layout"),
    format: mergeSection(file, host, "format"),
    glyphs: mergeSection(file, host, "glyphs"),
    style: mergeSection(file, host, "style"),
  };
}

function readNumber(
  value: unknown,
  fallback: number,
  path: string,
  issues: string[],
  min: number,
  max: number = Number.POSITIVE_INFINITY,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    issues.push(`${path} must be a number; using the default`);
    return fallback;
  }
  if (value < min || value > max) {
    const limit = max === Number.POSITIVE_INFINITY ? `at least ${min}` : `between ${min} and ${max}`;
    issues.push(`${path} must be ${limit}; using the default`);
    return fallback;
  }
  return Math.floor(value);
}

function readLabels(value: unknown, issues: string[]): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    issues.push("layout.labels must be an object of row names to labels; using the default labels");
    return undefined;
  }
  const labels: Record<string, string> = {};
  for (const [rawName, rawLabel] of Object.entries(value)) {
    const path = `layout.labels.${rawName}`;
    const key = normalizeText(rawName, path, issues).trim().toLowerCase();
    if (key.length === 0) {
      issues.push(`${path} is empty; using the default label`);
      continue;
    }
    if (!isStatField(key)) {
      issues.push(`${path} is not a known row (${STAT_FIELDS.join(", ")}); using the default label`);
      continue;
    }
    if (typeof rawLabel !== "string") {
      issues.push(`${path} must be a string; using the default label`);
      continue;
    }
    const label = normalizeText(rawLabel, path, issues).trim();
    if (label.length === 0) {
      issues.push(`${path} must not be empty; using the default label`);
      continue;
    }
    labels[canonicalField(key)] = label;
  }
  return Object.keys(labels).length === 0 ? undefined : labels;
}

function readLayout(section: Record<string, unknown>, issues: string[]): LayoutConfig {
  return {
    labelWidth: readNumber(section["labelWidth"], DEFAULT_LAYOUT.labelWidth, "layout.labelWidth", issues, 6, 24),
    barWidth: readNumber(section["barWidth"], DEFAULT_LAYOUT.barWidth, "layout.barWidth", issues, 1, 40),
    sparkWidth: readNumber(section["sparkWidth"], DEFAULT_LAYOUT.sparkWidth, "layout.sparkWidth", issues, 2, 64),
    labels: readLabels(section["labels"], issues),
  };
}

function readDurationStyle(value: unknown, issues: string[]): DurationStyle {
  if (value === undefined) return DEFAULT_FORMAT.duration;
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "compact" || text === "spaced") return text;
  issues.push('format.duration must be "compact" or "spaced"; using the default');
  return DEFAULT_FORMAT.duration;
}

function readTimestampStyle<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  path: string,
  issues: string[],
): T {
  if (value === undefined) return fallback;
  const text = typeof value === "string" ? value.trim() : "";
  if ((allowed as readonly string[]).includes(text)) return text as T;
  issues.push(`${path} must be one of ${allowed.join(", ")}; using "${fallback}"`);
  return fallback;
}

function readHour12(value: unknown, issues: string[]): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  issues.push("format.timestamp.hour12 must be true or false; using the host locale");
  return undefined;
}

function readTimestampLocale(value: unknown, issues: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    issues.push("format.timestamp.locale must be a BCP-47 locale string; using the host locale");
    return undefined;
  }
  const path = "format.timestamp.locale";
  const text = normalizeText(value, path, issues).trim();
  if (text.length === 0) return undefined;
  if (text.length > 64) {
    issues.push(`${path} was longer than 64 characters; using the host locale`);
    return undefined;
  }
  try {
    Intl.getCanonicalLocales(text);
  } catch {
    issues.push(`${path} is not a valid BCP-47 locale; using the host locale`);
    return undefined;
  }
  return text;
}

function readTimestampZone(value: unknown, issues: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    issues.push("format.timestamp.timeZone must be an IANA zone or UTC offset; using the host zone");
    return undefined;
  }
  const path = "format.timestamp.timeZone";
  const text = normalizeText(value, path, issues).trim();
  if (text.length === 0) return undefined;
  if (text.length > 64) {
    issues.push(`${path} was longer than 64 characters; using the host zone`);
    return undefined;
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: text });
  } catch {
    issues.push(`${path} is not a valid IANA zone or UTC offset; using the host zone`);
    return undefined;
  }
  return text;
}

function readTimestamp(value: unknown, issues: string[]): TimestampConfig {
  if (value !== undefined && !isRecord(value)) {
    issues.push("format.timestamp must be an object; using the defaults");
    return DEFAULT_TIMESTAMP;
  }
  const section = isRecord(value) ? value : {};
  let dateStyle = readTimestampStyle(
    section["dateStyle"],
    ["none", "short", "medium"] as const,
    DEFAULT_TIMESTAMP.dateStyle,
    "format.timestamp.dateStyle",
    issues,
  );
  let timeStyle = readTimestampStyle(
    section["timeStyle"],
    ["none", "short", "medium"] as const,
    DEFAULT_TIMESTAMP.timeStyle,
    "format.timestamp.timeStyle",
    issues,
  );
  if (dateStyle === "none" && timeStyle === "none") {
    issues.push('format.timestamp.dateStyle and timeStyle are both "none"; using the default presentation');
    dateStyle = DEFAULT_TIMESTAMP.dateStyle;
    timeStyle = DEFAULT_TIMESTAMP.timeStyle;
  }

  const timestamp: { -readonly [K in keyof TimestampConfig]: TimestampConfig[K] } = { dateStyle, timeStyle };
  const locale = readTimestampLocale(section["locale"], issues);
  if (locale !== undefined) timestamp.locale = locale;
  const hour12 = readHour12(section["hour12"], issues);
  if (hour12 !== undefined) timestamp.hour12 = hour12;
  const timeZone = readTimestampZone(section["timeZone"], issues);
  if (timeZone !== undefined) timestamp.timeZone = timeZone;
  return timestamp;
}

function readFormat(section: Record<string, unknown>, issues: string[]): FormatConfig {
  return {
    duration: readDurationStyle(section["duration"], issues),
    timestamp: readTimestamp(section["timestamp"], issues),
  };
}

function readGlyph(value: unknown, fallback: string, path: string, issues: string[]): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    issues.push(`${path} must be a string; using the default`);
    return fallback;
  }
  const text = value.trim();
  if (text.length === 0 || [...text].length > 2) {
    issues.push(`${path} must be one or two characters; using the default`);
    return fallback;
  }
  if (CONTROL_CHAR.test(text)) {
    issues.push(`${path} contained control characters; using the default`);
    return fallback;
  }
  return text;
}

function readGlyphs(section: Record<string, unknown>, issues: string[]): GlyphConfig {
  return {
    watch: readGlyph(section["watch"], DEFAULT_GLYPHS.watch, "glyphs.watch", issues),
    caution: readGlyph(section["caution"], DEFAULT_GLYPHS.caution, "glyphs.caution", issues),
    clear: readGlyph(section["clear"], DEFAULT_GLYPHS.clear, "glyphs.clear", issues),
    paused: readGlyph(section["paused"], DEFAULT_GLYPHS.paused, "glyphs.paused", issues),
  };
}

function readStyleColor(value: unknown, fallback: StyleColor, path: string, issues: string[]): StyleColor {
  if (value === undefined) return fallback;
  const text = typeof value === "string" ? value.trim() : "";
  if ((STYLE_COLORS as readonly string[]).includes(text)) return text as StyleColor;
  issues.push(`${path} must be one of ${STYLE_COLORS.join(", ")}; using ${fallback}`);
  return fallback;
}

function readStyleAttributes(
  value: unknown,
  fallback: readonly StyleAttribute[],
  path: string,
  issues: string[],
): readonly StyleAttribute[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value)) {
    issues.push(`${path} must be an array of attribute names; using the default`);
    return fallback;
  }
  const attributes: StyleAttribute[] = [];
  value.forEach((entry, index) => {
    const at = `${path}[${index}]`;
    if (typeof entry !== "string") {
      issues.push(`${at} must be a string; skipping it`);
      return;
    }
    const name = entry.trim();
    if (!(STYLE_ATTRIBUTES as readonly string[]).includes(name)) {
      issues.push(`${at} is not a known attribute (${STYLE_ATTRIBUTES.join(", ")}); skipping it`);
      return;
    }
    attributes.push(name as StyleAttribute);
  });
  return attributes;
}

function readLineStyle(value: unknown, fallback: LineStyle, path: string, issues: string[]): LineStyle {
  if (value === undefined) return fallback;
  if (!isRecord(value)) {
    issues.push(`${path} must be an object with color and attributes; using the default`);
    return fallback;
  }
  return {
    color: readStyleColor(value["color"], fallback.color, `${path}.color`, issues),
    attributes: readStyleAttributes(value["attributes"], fallback.attributes, `${path}.attributes`, issues),
  };
}

function readStyle(section: Record<string, unknown>, issues: string[]): StyleConfig {
  const rawRows = section["rows"];
  if (rawRows !== undefined && !isRecord(rawRows)) {
    issues.push("style.rows must be an object of row names; using the default");
  }
  const rows = isRecord(rawRows) ? rawRows : {};

  const lines = readLineStyle(section["lines"], DEFAULT_STYLE.lines, "style.lines", issues);
  const wildcard = readLineStyle(rows["*"], DEFAULT_STYLE.rows.wildcard, "style.rows.*", issues);

  const overrides: Record<string, LineStyle> = {};
  for (const [key, entry] of Object.entries(rows)) {
    if (key === "*") continue;
    const path = `style.rows.${key}`;
    const name = normalizeText(key, path, issues).toLowerCase();
    if (name.length === 0) {
      issues.push(`${path} is empty; skipping it`);
      continue;
    }
    if (!isStatField(name)) {
      issues.push(`${path} is not a known field (${STAT_FIELDS.join(", ")}); skipping it`);
      continue;
    }
    overrides[canonicalField(name)] = readLineStyle(entry, wildcard, path, issues);
  }

  return { lines, rows: { wildcard, overrides } };
}

function readToolNames(value: unknown, issues: string[]): readonly string[] {
  if (value === undefined) return DEFAULT_CAUTION.exemptTools;
  if (!Array.isArray(value)) {
    issues.push("caution.exemptTools must be an array of tool names; using the default");
    return DEFAULT_CAUTION.exemptTools;
  }
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      issues.push("caution.exemptTools must contain only non-empty tool names; using the default");
      return DEFAULT_CAUTION.exemptTools;
    }
    names.push(entry.trim());
  }
  return names;
}

function readNotifications(section: Record<string, unknown>, issues: string[]): NotificationsConfig {
  return {
    enabled: readBoolean(section["enabled"], DEFAULT_NOTIFICATIONS.enabled, "notifications.enabled", issues),
    config: readBoolean(section["config"], DEFAULT_NOTIFICATIONS.config, "notifications.config", issues),
    copy: readBoolean(section["copy"], DEFAULT_NOTIFICATIONS.copy, "notifications.copy", issues),
    caution: readBoolean(section["caution"], DEFAULT_NOTIFICATIONS.caution, "notifications.caution", issues),
  };
}

function readCaution(section: Record<string, unknown>, issues: string[]): CautionConfig {
  const toolWatchSeconds = readNumber(
    section["toolWatchSeconds"],
    DEFAULT_CAUTION.toolWatchSeconds,
    "caution.toolWatchSeconds",
    issues,
    0,
  );
  const turnWatchSeconds = readNumber(
    section["turnWatchSeconds"],
    DEFAULT_CAUTION.turnWatchSeconds,
    "caution.turnWatchSeconds",
    issues,
    0,
  );

  let toolCautionSeconds = readNumber(
    section["toolCautionSeconds"],
    DEFAULT_CAUTION.toolCautionSeconds,
    "caution.toolCautionSeconds",
    issues,
    0,
  );
  let turnCautionSeconds = readNumber(
    section["turnCautionSeconds"],
    DEFAULT_CAUTION.turnCautionSeconds,
    "caution.turnCautionSeconds",
    issues,
    0,
  );
  if (toolCautionSeconds < toolWatchSeconds) {
    issues.push("caution.toolCautionSeconds is below caution.toolWatchSeconds; raised to match");
    toolCautionSeconds = toolWatchSeconds;
  }
  if (turnCautionSeconds < turnWatchSeconds) {
    issues.push("caution.turnCautionSeconds is below caution.turnWatchSeconds; raised to match");
    turnCautionSeconds = turnWatchSeconds;
  }

  return {
    enabled: readBoolean(section["enabled"], DEFAULT_CAUTION.enabled, "caution.enabled", issues),
    toolWatchSeconds,
    toolCautionSeconds,
    turnWatchSeconds,
    turnCautionSeconds,
    repeatThreshold: readNumber(
      section["repeatThreshold"],
      DEFAULT_CAUTION.repeatThreshold,
      "caution.repeatThreshold",
      issues,
      2,
    ),
    exemptTools: readToolNames(section["exemptTools"], issues),
    toast: readBoolean(section["toast"], DEFAULT_CAUTION.toast, "caution.toast", issues),
  };
}

export function resolveConfig(options: unknown): ConfigResolution {
  const issues: string[] = [];

  if (options === undefined || options === null) {
    return { config: DEFAULT_CONFIG, issues };
  }
  if (!isRecord(options)) {
    issues.push("plugin options must be an object; using defaults");
    return { config: DEFAULT_CONFIG, issues };
  }

  const rawSidebar = options.sidebar;
  const rawFooter = options.footer;
  const rawCaution = options.caution;
  const rawNotifications = options.notifications;
  const rawFormat = options.format;
  const rawStyle = options.style;
  if (rawSidebar !== undefined && !isRecord(rawSidebar)) {
    issues.push("sidebar must be an object; using defaults");
  }
  if (rawFooter !== undefined && !isRecord(rawFooter)) {
    issues.push("footer must be an object; using defaults");
  }
  if (rawCaution !== undefined && !isRecord(rawCaution)) {
    issues.push("caution must be an object; using defaults");
  }
  if (rawNotifications !== undefined && !isRecord(rawNotifications)) {
    issues.push("notifications must be an object; using defaults");
  }
  if (rawFormat !== undefined && !isRecord(rawFormat)) {
    issues.push("format must be an object; using defaults");
  }
  if (rawStyle !== undefined && !isRecord(rawStyle)) {
    issues.push("style must be an object; using defaults");
  }

  const sidebar = isRecord(rawSidebar) ? rawSidebar : {};
  const footer = isRecord(rawFooter) ? rawFooter : {};
  const caution = isRecord(rawCaution) ? rawCaution : {};
  const notifications = isRecord(rawNotifications) ? rawNotifications : {};
  const layout = isRecord(options.layout) ? options.layout : {};
  const format = isRecord(rawFormat) ? rawFormat : {};
  const glyphs = isRecord(options.glyphs) ? options.glyphs : {};
  const style = isRecord(rawStyle) ? rawStyle : {};

  const footerConfigured = Object.keys(footer).length > 0;

  const maxLines = readMaxLines(sidebar.maxLines, issues);
  const rawSidebarFooter = sidebar.footer;
  if (rawSidebarFooter !== undefined && !isRecord(rawSidebarFooter)) {
    issues.push("sidebar.footer must be an object; using defaults");
  }
  const sidebarFooter = isRecord(rawSidebarFooter) ? rawSidebarFooter : {};
  const lines = readLines(sidebar.lines, issues, maxLines);
  const footerLines = readSidebarFooterLines(sidebarFooter.lines, issues);
  const rows = readRows(sidebar.rows, issues, maxLines);
  if (lines.length + rows.length > maxLines) {
    issues.push(
      `sidebar.lines and sidebar.rows total ${lines.length + rows.length} lines; the rail draws the first ${maxLines}`,
    );
  }

  return {
    config: {
      sidebar: {
        enabled: readBoolean(sidebar.enabled, DEFAULT_CONFIG.sidebar.enabled, "sidebar.enabled", issues),
        lines,
        footer: {
          lines: footerLines,
          go: readFooterGo(sidebarFooter.go, issues),
        },
        rows,
        tps: readTps(sidebar, issues),
        persist: readBoolean(sidebar.persist, DEFAULT_CONFIG.sidebar.persist, "sidebar.persist", issues),
        placeholder: readText(
          sidebar.placeholder,
          DEFAULT_CONFIG.sidebar.placeholder,
          "sidebar.placeholder",
          issues,
        ),
        maxLines,
      },
      footer: {
        enabled: readBoolean(footer.enabled, footerConfigured, "footer.enabled", issues),
        text: readText(footer.text, DEFAULT_CONFIG.footer.text, "footer.text", issues),
      },
      caution: readCaution(caution, issues),
      notifications: readNotifications(notifications, issues),
      layout: readLayout(layout, issues),
      format: readFormat(format, issues),
      glyphs: readGlyphs(glyphs, issues),
      style: readStyle(style, issues),
      refresh: readRefresh(options.refresh, issues),
      lifetimeTotalsPath: readLifetimeTotalsPath(options.lifetimeTotalsPath, issues),
    },
    issues,
  };
}
