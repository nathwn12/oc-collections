// Narrow-rail rendering: turn values into short strings and glyph strips.
//
// The sidebar is roughly thirty-odd columns wide, so every figure is shortened
// to something an agent can read in one glance: counts (`518k`), costs
// (`$0.023`), durations (`2h14m37s`), paths (clipped with an ellipsis), a
// ten-cell fuel gauge, and a sparkline shaped from recent turn sizes. All pure
// and dependency-free, so the formatting is trivial to test.

// Unit ladder, smallest first.
const COUNT_UNITS = [
  ["M", 1_000_000],
  ["B", 1_000_000_000],
  ["T", 1_000_000_000_000],
] as const;

/** `518k`, `29.2M`, `1.8B`, `940` — short enough for a narrow rail, precise enough to read. Units `k`, `M`, `B` and `T` with one decimal and trailing `.0` dropped; `T` is the last unit, so values at and above ~999.95T render as `1000T`. */
let countMemo: { readonly value: number; readonly text: string } | undefined;
let costMemo: { readonly value: number; readonly text: string } | undefined;

export function formatCount(value: number): string {
  // One-entry memo: the rail paints a few figures per tick, often unchanged,
  // and a bounded memo avoids rebuilding the same string without growing with
  // every session ever seen. Object.is keeps NaN a stable memo key.
  if (countMemo !== undefined && Object.is(countMemo.value, value)) return countMemo.text;
  const text = formatCountUncached(value);
  countMemo = { value, text };
  return text;
}

function formatCountUncached(value: number): string {
  if (value < 1_000) return String(Math.round(value));
  // Round *before* choosing the unit, at every step. Rounding only inside the
  // `k` branch made anything from 999,500 to 999,999 print as `1000k` — a
  // number with two magnitudes in it, and one an agent reads as a different
  // size entirely. Stopping at `M` did the same at the next boundary
  // (999,950,000 rendering as `1000M` instead of `1B`), so each larger unit is
  // tried in turn.
  const thousands = Math.round(value / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  for (const [index, [suffix, size]] of COUNT_UNITS.entries()) {
    const text = (value / size).toFixed(1);
    if (index === COUNT_UNITS.length - 1 || Number(text) < 1_000) {
      return `${text.endsWith(".0") ? text.slice(0, -2) : text}${suffix}`;
    }
  }
  // Unreachable: the `T` escape above always returns. A throw, not a fallback
  // return, so no second path can ever render a count string.
  throw new Error("unreachable: T is the terminal unit");
}

/** Sub-dollar sessions keep a third decimal so a cheap run never reads `$0.00`. */
export function formatCost(value: number): string {
  if (costMemo !== undefined && Object.is(costMemo.value, value)) return costMemo.text;
  const text = formatCostUncached(value);
  costMemo = { value, text };
  return text;
}

function formatCostUncached(value: number): string {
  return `$${value.toFixed(value < 1 ? 3 : 2)}`;
}

/**
 * How `formatDuration` joins its segments: `"compact"` hugs the units
 * (`2h14m37s`), `"spaced"` puts one space between them (`2h 14m 37s`).
 */
export type DurationStyle = "compact" | "spaced";

/**
 * `45s`, `14m07s`, `2h14m37s`; with `spaced`, one space between the segments
 * (`14m 07s`, `2h 14m 37s`). Seconds always show, so the row ticks every
 * second. Zero-padding is identical in both styles: minutes pad when hours are
 * present, seconds pad when minutes are present.
 *
 * The parameter default stays `"compact"`: this formatter's own contract is
 * unchanged for direct callers, while the rail's shipped default comes from
 * `format.duration` (spaced).
 */
export function formatDuration(ms: number, style: DurationStyle = "compact"): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3_600);
  const ss = String(seconds).padStart(2, "0");
  // Only the join between segments differs; with `compact` the join is empty,
  // so that style stays byte-identical to what it has always rendered.
  const join = style === "spaced" ? " " : "";
  if (hours > 0) return `${hours}h${join}${String(minutes).padStart(2, "0")}m${join}${ss}s`;
  return minutes > 0 ? `${minutes}m${join}${ss}s` : `${seconds}s`;
}

/**
 * How the absolute timestamp's date half is presented: `"none"` omits it,
 * `"short"` and `"medium"` map straight onto Intl's `dateStyle`.
 *
 * A deliberately short ladder: this is one sidebar row, and `long`/`full`
 * dates spend the panel on a date the reader can open elsewhere. `"none"` is
 * never passed to Intl — it is the absence of `dateStyle`, because Intl
 * rejects the name with a `RangeError`.
 */
export type TimestampDateStyle = "none" | "short" | "medium";

/**
 * How the timestamp's time half is presented: `"none"` omits it, `"short"`
 * drops the seconds, `"medium"` keeps them so the row shows how recent the
 * action is.
 */
export type TimestampTimeStyle = "none" | "short" | "medium";

/**
 * Presentation for an absolute timestamp.
 *
 * Every field is optional and every default is the host's own: `locale`,
 * `hour12` and `timeZone` are omitted from the formatter unless set, so the
 * host locale's date order and 12/24-hour cycle and the host's zone apply with
 * no table of ours to drift from the runtime's own ICU data.
 */
export interface TimestampFormat {
  /** A BCP-47 locale; absent means the host's locale. */
  readonly locale?: string;
  /** Date presentation. Default `"short"`. */
  readonly dateStyle?: TimestampDateStyle;
  /** Time presentation. Default `"medium"`. */
  readonly timeStyle?: TimestampTimeStyle;
  /** `true` forces a 12-hour clock, `false` a 24-hour one; absent follows the locale. */
  readonly hour12?: boolean;
  /** An IANA zone name or UTC offset; absent means the host's zone. */
  readonly timeZone?: string;
}

/**
 * An absolute timestamp, or `undefined` when the presentation draws nothing or
 * the runtime rejects it.
 *
 * The styles are Intl's own `dateStyle`/`timeStyle`, never combined with
 * component options (ECMA-402 forbids that combination). `hour12` is not a
 * component option and is allowed beside the styles; when it is absent the
 * locale decides. Omitting `timeZone` is the documented way to ask for the host
 * environment's zone, and an explicit zone is only ever an IANA identifier or
 * offset identifier — a Windows zone id is rejected by Intl, which is why the
 * config boundary validates it and this function still catches the
 * `RangeError`, so one bad clock setting can never take the rail down. The
 * catch also covers a structurally invalid locale passed straight to this
 * function.
 */
// Intl.DateTimeFormat construction is far dearer than the format call, and
// this row is painted on the fast tick. Keyed on the exact normalized options
// that reach Intl, so a locale, zone or clock change still gets its own
// formatter. A failed construction is cached as a miss: one bad clock setting
// must not retry (and rethrow) on every paint.
const formatterCache = new Map<string, Intl.DateTimeFormat | null>();

export function formatTimestamp(ms: number, format: TimestampFormat = {}): string | undefined {
  const dateStyle = format.dateStyle ?? "short";
  const timeStyle = format.timeStyle ?? "medium";
  // Both halves off draws nothing: no timestamp exists to show.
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
    // Presentation is a display concern: the row hides rather than failing
    // the rail.
    return undefined;
  }
}

/** Fuel-gauge width in cells when the caller does not override it. */
export const DEFAULT_BAR_WIDTH = 10;

/** A ten-cell gauge, so a percentage is readable at a glance rather than parsed. */
export function fuelBar(ratio: number, width: number = DEFAULT_BAR_WIDTH): string {
  const cells = Math.max(1, Math.floor(width));
  const filled = Math.max(0, Math.min(cells, Math.round(ratio * cells)));
  return `${"█".repeat(filled)}${"░".repeat(cells - filled)}`;
}

const SPARK_LEVELS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

/**
 * Terminal cell width of one code point: East Asian wide/fullwidth ranges and
 * emoji take two cells, everything else one. Deliberately conservative - an
 * ambiguous or unknown character counts one, so the rail may clip slightly
 * early but can never overrun its column. Combines nothing: a combining mark
 * counts one for the same reason, since over-counting only ever clips earlier.
 */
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

/** The columns a string draws: its cell width, not its length. */
function cellWidth(text: string): number {
  let width = 0;
  for (const char of text) width += cellWidthOf(char.codePointAt(0) ?? 0);
  return width;
}

/**
 * Shorten a value for a narrow rail.
 *
 * The sidebar is roughly thirty-odd columns wide and the label already costs
 * ten, so a resource path has to be cut. The ellipsis is deliberate: a silently
 * truncated path reads as a complete one. The budget is CELLS, not characters:
 * a CJK or emoji value that fits in characters can still draw twice as wide,
 * so the cut keeps the longest prefix of at most `max - 1` cells and reserves
 * the last cell for the ellipsis. Iterating by code point never splits a
 * surrogate pair, so the orphaned-half guard the length-based cut needed is
 * structurally gone.
 */
export function clip(text: string, max: number): string {
  const ellipsis = String.fromCharCode(0x2026);
  if (cellWidth(text) <= max) return text;
  const budget = max - 1;
  let kept = "";
  let width = 0;
  for (const char of text) {
    const next = width + cellWidthOf(char.codePointAt(0) ?? 0);
    // The first character is always kept, mirroring the old floor: a budget
    // below one cell still shortens rather than returning a bare ellipsis.
    if (kept !== "" && next > budget) break;
    kept += char;
    width = next;
  }
  return `${kept}${ellipsis}`;
}

/**
 * Recent turn sizes as a shape.
 *
 * Scaled against the largest value in the window rather than an absolute scale,
 * so the sparkline stays readable whether turns are tiny or enormous.
 */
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