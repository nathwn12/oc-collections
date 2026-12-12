
const COUNT_UNITS = [
  ["M", 1_000_000],
  ["B", 1_000_000_000],
  ["T", 1_000_000_000_000],
] as const;

let countMemo: { readonly value: number; readonly text: string } | undefined;
let costMemo: { readonly value: number; readonly text: string } | undefined;

export function formatCount(value: number): string {
  if (countMemo !== undefined && Object.is(countMemo.value, value)) return countMemo.text;
  const text = formatCountUncached(value);
  countMemo = { value, text };
  return text;
}

function formatCountUncached(value: number): string {
  if (value < 1_000) return String(Math.round(value));
  const thousands = Math.round(value / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  for (const [index, [suffix, size]] of COUNT_UNITS.entries()) {
    const text = (value / size).toFixed(1);
    if (index === COUNT_UNITS.length - 1 || Number(text) < 1_000) {
      return `${text.endsWith(".0") ? text.slice(0, -2) : text}${suffix}`;
    }
  }
  throw new Error("unreachable: T is the terminal unit");
}

export function formatCost(value: number): string {
  if (costMemo !== undefined && Object.is(costMemo.value, value)) return costMemo.text;
  const text = formatCostUncached(value);
  costMemo = { value, text };
  return text;
}

function formatCostUncached(value: number): string {
  return `$${value.toFixed(value < 1 ? 3 : 2)}`;
}

export type DurationStyle = "compact" | "spaced";

export function formatDuration(ms: number, style: DurationStyle = "compact"): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3_600);
  const ss = String(seconds).padStart(2, "0");
  const join = style === "spaced" ? " " : "";
  if (hours > 0) return `${hours}h${join}${String(minutes).padStart(2, "0")}m${join}${ss}s`;
  return minutes > 0 ? `${minutes}m${join}${ss}s` : `${seconds}s`;
}

export type TimestampDateStyle = "none" | "short" | "medium";

export type TimestampTimeStyle = "none" | "short" | "medium";

export interface TimestampFormat {
  readonly locale?: string;
  readonly dateStyle?: TimestampDateStyle;
  readonly timeStyle?: TimestampTimeStyle;
  readonly hour12?: boolean;
  readonly timeZone?: string;
}

const formatterCache = new Map<string, Intl.DateTimeFormat | null>();

export function formatTimestamp(ms: number, format: TimestampFormat = {}): string | undefined {
  const dateStyle = format.dateStyle ?? "short";
  const timeStyle = format.timeStyle ?? "medium";
  if (dateStyle === "none" && timeStyle === "none") return undefined;

  const options: Intl.DateTimeFormatOptions = {};
  if (dateStyle !== "none") options.dateStyle = dateStyle;
  if (timeStyle !== "none") options.timeStyle = timeStyle;
  if (format.hour12 !== undefined) options.hour12 = format.hour12;
  const timeZone = format.timeZone?.trim();
  if (timeZone !== undefined && timeZone.length > 0) options.timeZone = timeZone;

  const locale = format.locale?.trim();
  const namedLocale = locale === undefined || locale.length === 0 ? undefined : locale;
  const key = JSON.stringify([
    namedLocale ?? null,
    options.dateStyle ?? null,
    options.timeStyle ?? null,
    options.hour12 ?? null,
    options.timeZone ?? null,
  ]);
  let formatter = formatterCache.get(key);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat(namedLocale, options);
    } catch {
      formatter = null;
    }
    formatterCache.set(key, formatter);
  }
  if (formatter === null) return undefined;
  try {
    return formatter.format(ms);
  } catch {
    return undefined;
  }
}

export const DEFAULT_BAR_WIDTH = 10;

export function fuelBar(ratio: number, width: number = DEFAULT_BAR_WIDTH): string {
  const cells = Math.max(1, Math.floor(width));
  const filled = Math.max(0, Math.min(cells, Math.round(ratio * cells)));
  return `${"█".repeat(filled)}${"░".repeat(cells - filled)}`;
}

const SPARK_LEVELS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

function cellWidthOf(code: number): number {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd) ||
    (code >= 0x2600 && code <= 0x27bf) ||
    (code >= 0x2b00 && code <= 0x2bff) ||
    (code >= 0x1f000 && code <= 0x1faff)
  ) {
    return 2;
  }
  return 1;
}

function cellWidth(text: string): number {
  let width = 0;
  for (const char of text) width += cellWidthOf(char.codePointAt(0) ?? 0);
  return width;
}

export function clip(text: string, max: number): string {
  const ellipsis = String.fromCharCode(0x2026);
  if (cellWidth(text) <= max) return text;
  const budget = max - 1;
  let kept = "";
  let width = 0;
  for (const char of text) {
    const next = width + cellWidthOf(char.codePointAt(0) ?? 0);
    if (kept !== "" && next > budget) break;
    kept += char;
    width = next;
  }
  return `${kept}${ellipsis}`;
}

export function sparkline(values: readonly number[]): string {
  if (values.length === 0) return "";
  const max = Math.max(...values);
  if (!Number.isFinite(max) || max <= 0) return SPARK_LEVELS[0].repeat(values.length);
  return values
    .map((value) => {
      const level = Math.floor((Math.max(0, value) / max) * (SPARK_LEVELS.length - 1));
      return SPARK_LEVELS[Math.min(SPARK_LEVELS.length - 1, level)];
    })
    .join("");
}