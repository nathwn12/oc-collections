// Row rendering for the Flight Deck rail: one padded line per named field.
//
// `statLine` renders a single field or `undefined` when the host has not
// supplied it yet; `statRows` renders a list of fields and folds in the
// persistence behaviour. Every value passes through `plain`, so a control
// character in a host-supplied string cannot move the cursor. Pure, so the
// rendering is trivial to test.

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

/** Braille frames, advanced by the ticker, shown only while the session runs. */
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

// How a money figure introduces itself. A bare figure is the host's recorded
// charge or a catalog price — the rail does not mark an estimate, because the
// mark cost more width than the distinction earned. The floor mark stays: it
// says the figure counts only the history the host still holds. Built from a
// code point so this file stays ASCII, the same way the other non-ASCII glyphs
// here are.
const FLOOR_MARK = String.fromCharCode(0x2265);

/** The mark a money figure carries, from the strength of its claim. */
function feeMark(kind: unknown): string {
  if (kind === "bounded") return FLOOR_MARK;
  return "";
}

/**
 * Value-column design budget for the `ses` row's preview, in cells.
 *
 * Same width the `perms` row clips its resource to, because that is the column
 * this roughly thirty-odd-column rail was designed to fit: the label column
 * plus a value of this length stays inside the panel. A full 30-character
 * session id is always shortened at this budget and gets the ellipsis appended
 * - the row reads as a preview of a longer value, never as the value. The
 * `ses` case adapts this budget down by the label's column overflow, so the
 * effective budget at a narrow `labelWidth` is smaller than this number.
 */
const SES_PREVIEW_WIDTH = 18;

/**
 * Flatten control characters in anything about to be drawn.
 *
 * A rail is one line per row, so a newline or an escape sequence in a
 * host-supplied string does not get seen — it moves the cursor. Config text is
 * already flattened in ./config.ts, but a tool name, a permission resource or a
 * branch name arrives straight from the host, so every row value passes through
 * here on its way out. `replace` is unconditional rather than `test` + `replace`:
 * a global regex used with `test` carries `lastIndex` between calls.
 */
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

function plain(value: string): string {
  return value.replace(CONTROL_CHARS, " ");
}

/**
 * One padded rail row: the label in its column, at least one space, then the
 * flattened value. Shared by live rows and persistent placeholders so both
 * keep the same column.
 */
function formatRow(label: string, value: string, labelWidth: number): string {
  return `${labelPrefix(label, labelWidth)}${plain(value)}`;
}

/**
 * The label column plus its guaranteed separator, before a row's value.
 *
 * Extracted so the plain and segmented renderers pad a label identically: a
 * label wider than its column (`reasoning` at width 8) must still get a space
 * in both, or the two views of one row would differ by one character.
 */
function labelPrefix(label: string, labelWidth: number): string {
  return `${label.padEnd(labelWidth)}${label.length >= labelWidth ? " " : ""}`;
}

/**
 * One coloured run of a rail row.
 *
 * `tone` is a theme role from ./style.js, absent when the run keeps the row's
 * own colour — a healthy row must read exactly as it did before the row could
 * colour part of itself. A row's plain text is exactly the join of its
 * segments, so the string view and the coloured view can never disagree.
 */
export interface StatSegment {
  readonly text: string;
  readonly tone?: StyleColor;
}

/** Canonical `go` window order, so the dials always read 5h then 1w then 1m. */
const GO_ORDER: readonly GoWindow["id"][] = ["5h", "1w", "1m"];

/**
 * Quarter-fill dials, from the approved design.
 *
 * The glyph is the shape, the number beside it is the precision; the thresholds
 * are the design's own percent cutoffs kept exact. The empty circle doubles as
 * the sane-zero, so a fresh window reads `○ 0` rather than a dash — the dash is
 * reserved for "no data yet", which the persist layer draws.
 */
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

/**
 * The Go windows the row can draw, in canonical order.
 *
 * The source is `unknown` on principle, so the shape is re-validated here: an
 * entry is kept only when its `id` is one of the three windows and its `ratio`
 * is a finite, non-negative number. The ratio is clamped to 1 at this boundary
 * too, so a hand-built source cannot fill a dial past full or print `150`. A
 * window with no ratio cannot draw an honest dial — a count with no known limit
 * would fill the gauge by guesswork — so it is dropped rather than shown
 * half-read.
 */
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

/**
 * The `go` row's value as coloured segments, or `undefined` when there is
 * nothing to draw (so the caller falls back to the placeholder).
 *
 * Only the offending window takes the error tone: the dial and its number turn
 * red while its healthy neighbours keep the row's own colour, which is what
 * makes the row read as one panel with a problem rather than as a different
 * kind of line.
 */
function goValueSegments(source: StatSource, layout: LayoutHint, name: "go" | "dex" = "go"): StatSegment[] | undefined {
  let windows = asGoWindows(source[name]);
  const nowMs = layout.nowMs ?? Date.now();
  if (name === "dex") windows = windows.filter(w => w.id !== "1m" && w.resetAtMs !== undefined && w.resetAtMs > nowMs);
  if (windows.length === 0) return undefined;
  // Preserve the 5h/1w positions even when one window is unavailable.
  if (name === "dex") windows = (["5h", "1w"] as const).map(id => windows.find(w => w.id === id) ?? { id });

  // Only the worst flagged window carries a reset hint. With every window red,
  // three hints overflow the rail (the 38-column budget) for information that is
  // redundant three times over; the fullest window is the one actually in
  // trouble, so it is the one worth naming — not merely the first. `windows` is
  // already in the fixed 5h → 1w → 1m order and a strict `>` keeps the earlier
  // window on a tie, so equal ratios resolve to the nearest relief. A single
  // flagged window is unchanged: it is the worst, and it keeps its hint.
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
    // A reset hint beside a calm dial is noise and one in the past is a promise
    // already broken, so it is drawn only on the flagged window that needs it.
    const suffix = index === flagged ? goResetSuffix(window, nowMs) : undefined;
    if (suffix !== undefined) chunk.push({ text: suffix, tone });
    chunks.push(chunk);
  }

  const segments: StatSegment[] = [];
  chunks.forEach((chunk, index) => {
    // The separator inherits the row's colour: only the dial and number of a
    // flagged window go red, never the space between windows.
    if (index > 0) segments.push({ text: " " });
    segments.push(...chunk);
  });
  return segments;
}

/**
 * The annunciator mark the caller built, validated at the untrusted boundary.
 *
 * `source.caution` is `unknown`, so the shape is re-checked here: a mark is kept
 * only when its glyph and text are non-empty strings and its tone is one of the
 * two severity roles. Anything else falls through to the plain-string path.
 */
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

/**
 * The `caution` row's value as coloured segments, or `undefined` when there is
 * nothing to draw.
 *
 * The annunciator carries its severity in the mark itself: the glyph runs in the
 * severity's own tone (`error` for a caution, `warning` for a watch) while the
 * words after it keep the row's colour, so the row does not read as a different
 * kind of line. A legacy plain-string value is accepted unchanged, in the row's
 * own colour, which keeps every existing caller working.
 */
function cautionValueSegments(source: StatSource): StatSegment[] | undefined {
  const mark = asCautionMark(source.caution);
  if (mark !== undefined) {
    // `plain` first, then split: flattening replaces each control character with
    // one space, so the glyph's length still indexes the run boundary.
    const text = plain(mark.text);
    return [
      { text: text.slice(0, mark.glyph.length), tone: mark.tone },
      { text: text.slice(mark.glyph.length) },
    ];
  }
  const text = asText(source.caution);
  return text === undefined ? undefined : [{ text: plain(text) }];
}

/**
 * Render one named field, or `undefined` when the host has not supplied it yet.
 *
 * Returning `undefined` rather than a placeholder is deliberate: a rail that
 * shows `branch   unknown` before the repo loads looks broken, while a rail
 * that simply grows a row when the data arrives looks alive. Persistence lives
 * in `statRows`, which draws `skeletonValue` for a data-less known field.
 *
 * The field is canonicalized at entry (`session` renders as `ses`), and the
 * label is resolved through `fieldLabel` — which draws `layout.labels`' override
 * for the row when one is set, else the built-in name.
 */
export function statLine(
  field: string,
  source: StatSource,
  layout: LayoutHint = {},
): string | undefined {
  // Bound here rather than at module scope so a config file can change the
  // column width without every call site having to know about it.
  const labelWidth = layout.labelWidth ?? DEFAULT_LABEL_WIDTH;
  const barWidth = layout.barWidth ?? DEFAULT_BAR_WIDTH;
  const sparkWidth = layout.sparkWidth ?? DEFAULT_SPARK_WIDTH;
  // At least one space, always.
  //
  // `padEnd` returns the label unchanged when it is already wider than the
  // column, so a label longer than `labelWidth` was glued straight onto its
  // value: at labelWidth 8 the `reasoning` row rendered as "reasoning153k".
  // The label is nine characters, which made this reachable from a config file.
  //
  // The label is resolved here rather than at each call site, so the `ses`
  // case keeps saying `row("ses", …)` while drawing `session`.
  const row = (label: string, value: string): string =>
    formatRow(fieldLabel(label, layout.labels), value, labelWidth);

  switch (canonicalField(field)) {
    case "caution": {
      // Rendered only when the caller found something to say, which is what
      // keeps a healthy session visually identical to one without the
      // annunciator at all. The plain string is the exact join of the coloured
      // segments, so the string view and the coloured view agree; a legacy plain
      // string value is accepted too, with no tone.
      const value = cautionValueSegments(source);
      return value === undefined
        ? undefined
        : row("caution", value.map((segment) => segment.text).join(""));
    }
    case "status": {
      const status = asText(source.status);
      const paused = source.paused === true;
      if (status === undefined && source.busy === undefined && !paused) return undefined;
      // A person being asked something outranks the spinner: the session may
      // still be busy underneath, but nothing moves until they answer.
      if (paused) return row("status", `${layout.pausedGlyph ?? "‖"} paused`);
      // The spinner lives here rather than in a row of its own: an animated
      // glyph beside "running" says the same thing without spending a line.
      //
      // `busy` folds in work the session's own status misses — a subagent
      // running in its own session, a shell command still going, a live tool,
      // or an open turn — so the glyph only stops when there is real evidence
      // of work. A stale host `running` with none of that reads idle.
      if (source.busy === false || (source.busy !== true && status !== "running")) {
        return row("status", "○ idle");
      }
      // Floored at the boundary: a fractional frame would index the frame list
      // with a non-integer and render `undefined`.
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

      // Merge only when subagents actually ran, and only when the rail is not
      // already showing a `lifetime` row (or its `total` alias). Two rows
      // holding a number and its own superset was the thing worth fixing; a
      // setting to choose between them would just be that duplication.
      const merge =
        layout.hasLifetimeRow !== true &&
        cost !== undefined &&
        treeCost !== undefined &&
        family > 0 &&
        treeCost > cost;

      if (!merge) {
        // `spend` is the current model's spend and nothing else. With no spend
        // on that model the row draws a sane zero, never a dash or a hole, and
        // it still never borrows the family figure under a one-model label.
        // `field` keeps the caller's spelling, so the `cost` alias still draws
        // its old label.
        return row(field, `${feeMark(source.costKind)}${formatCost(cost ?? 0)}`);
      }

      // The delta (`+$0.020`) used to be here and pushed the row to 40 columns,
      // wide enough to wrap in a normal sidebar. It was real information that
      // did not earn its width: the count already explains why the figure is
      // higher, and this form is the same width as the lifetime row.
      const plural = family === 1 ? "subagent" : "subagents";
      return row(field, `${feeMark(tree?.kind)}${formatCost(treeCost as number)} · ${family} ${plural}`);
    }
    case "lifetime": {
      // The family figure: this session plus its subagent sessions. Since 0.20.0
      // it is drawn even when no subagent has run — the true family total is then
      // the session's own cost, and the row reads `$0.000 · 0 subagents` rather
      // than blanking, because the row the owner renames to `lifetime` must never
      // have a hole in it. With no family record at all it still draws the
      // honest zero: this is a numeric row, so it never blanks or falls back
      // to the placeholder.
      const live = asRecord(source.tree);
      const durable = asRecord(source.lifetime);
      // The durable high-water wins over the host's current roll-up so the
      // lifetime never shrinks. The cost row keeps reading `tree` alone, so
      // raising this figure cannot change the current model's spend.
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
      // No token record is a measured zero, not missing data: the row always
      // draws its honest `0 in · 0 out`.
      return row("tokens", `${formatCount(input ?? 0)} in · ${formatCount(output ?? 0)} out`);
    }
    case "cache": {
      const tokens = asRecord(source.tokens);
      const cache = asRecord(tokens?.cache);
      // An absent token record draws `0 read` rather than blanking: a numeric
      // row always has an honest zero to show.
      const read = asCount(cache?.read) ?? 0;
      const input = asCount(tokens?.input);
      // Hit ratio is the whole point: it explains a cheap bill on a huge token
      // count, and it is the first thing to break when caching stops working.
      // The denominator is `read + input` only: a cache write creates a new
      // entry rather than answering a lookup, so it is not a hit-or-miss event
      // and would dilute the rate. Context occupancy (./session-reads.ts) DOES
      // count `write`, because a written entry still occupies the window - the
      // two denominators differ on purpose, and this comment is the record.
      // A zero read is drawn, not hidden: "no cache" is a state worth seeing,
      // distinct from "no data yet" (which still hides and lets persist draw
      // the placeholder).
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
      // No occupancy yet is a measured zero, drawn as `~0 used` with the same
      // estimate mark as the populated row. A numeric row never blanks.
      if (used === undefined || used === 0) return row("context", "~0 used");
      // `used` is an occupancy PROXY (last request's input + cache read +
      // cache write), not a host-reported figure, so both shapes below carry
      // a `~`: the row reads as the estimate it is, never as an exact count.
      if (limit === undefined || limit === 0) return row("context", `~${formatCount(used)} used`);
      const ratio = used / limit;
      // Show the percentage whenever the host reports it, but never a bar that
      // reads as more than full.
      return row("context", `${fuelBar(ratio, barWidth)} ~${Math.round(Math.min(1, ratio) * 100)}%`);
    }
    case "perms": {
      const perms = asRecord(source.perms);
      const count = asCount(perms?.["count"]);
      if (count === undefined || count === 0) return undefined;
      const action = asText(perms?.["action"]);
      const resource = asText(perms?.["resource"]);

      // One request: name it, because that is the decision you are being asked
      // to make. Several: the count leads, because the first request in the
      // queue is not necessarily the one you are about to be shown.
      if (count > 1) {
        return row("perms", action === undefined ? `${count} waiting` : `${count} waiting · ${action}`);
      }
      if (action === undefined) return row("perms", "1 waiting");
      // Clipped hard: a row that wraps costs the reader more than a row that
      // shortens a path, and there is no way to ask the host how wide it is.
      return row("perms", resource === undefined ? action : `${action} · ${clip(resource, 18)}`);
    }
    case "elapsed": {
      // A session with no recorded turn time has spent zero active seconds.
      // Draw that zero instead of hiding the numeric row.
      const ms = asCount(source.elapsedMs) ?? 0;
      return row("elapsed", formatDuration(ms, layout.durationStyle));
    }
    case "updated": {
      // An absolute instant, not a relative age: the row answers "when did the
      // host last record something here", and a wall-clock stamp stays
      // meaningful after the panel has been idle for a while. A zero or
      // negative stamp is not a real action time (1970 is a missing value that
      // coerced to a number), so it hides like every other no-data row; the
      // formatter owns the presentation and returns `undefined` when the
      // configured styles or zone cannot draw anything.
      const ms = asCount(source.lastActionMs);
      if (ms === undefined || ms <= 0) return undefined;
      const value = formatTimestamp(ms, layout.timestamp);
      return value === undefined ? undefined : row("updated", value);
    }
    case "tps": {
      // The triple the reader hands over: `rt` the realtime estimate from
      // the host's streaming delta events, `avg` the settled-turn average,
      // `ttft` the mean time to first token in seconds — all unknown at this
      // boundary, so all re-coerced like every other field. Which one draws
      // is `layout.tpsDisplay` (the row's view of `sidebar.tps.display`,
      // default `"rt"`); presentation.ts feeds it from the resolved config.
      // `layout.tpsTtft` is `sidebar.tps.ttft`: off, `ttft` never draws in any
      // mode. `layout.tpsLabel` is `sidebar.tps.label`: the suffix on the two
      // single-figure modes ("tok/s" shipped); "both" names its own halves.
      const pair = asRecord(source.tps);
      const rt = asCount(pair?.["rt"]);
      const avg = asCount(pair?.["avg"]);
      const ttft = asCount(pair?.["ttft"]);
      const shownTtft = (layout.tpsTtft ?? true) ? ttft : undefined;
      const display = layout.tpsDisplay ?? "rt";
      const label = layout.tpsLabel ?? "tok/s";
      // A numeric row never blanks. An absent or sub-half rate is a measured
      // zero, so it draws `0 <label>` — never a placeholder and never a
      // ttft-only fallback. Figures are whole tokens/second: the value is an
      // EWMA over estimated delta samples, so a decimal would fake precision.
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
        // Both halves keep their structural names, whatever `label` says.
        // TTFT rides only when a rate stands; a zero rate never borrows it.
        const head = `${current} rt · ${settled} avg`;
        return row("tps", settled > 0 ? head + suffix : head);
      }
      return row("tps", `${settled} ${label}`);
    }
    case "spark": {
      const values = Array.isArray(source.spark) ? source.spark.map((value) => asCount(value) ?? 0) : [];
      // The newest samples are the interesting ones, so a narrowed window keeps
      // the recent shape rather than the oldest.
      const windowed = values.slice(-Math.max(2, Math.floor(sparkWidth)));
      if (windowed.length < 2) return undefined;
      return row("spark", sparkline(windowed));
    }
    case "reasoning": {
      // A model that emits no reasoning tokens still reads `0` on the row;
      // the count keeps the same unit as a populated figure.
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
      // A short preview, never the full id: the rail is roughly thirty-odd
      // columns wide and the label already costs its column, so the 30-character
      // id runs past the panel. `clip` shortens width-aware and appends the
      // ellipsis that tells the reader this is a preview, not the value. The
      // full id still lives on `source.sessionId`, which is what the row's click
      // gesture copies - the display and the copy are separate values.
      //
      // The label grew from `ses` to `session`, overflowing narrow columns, so
      // the preview budget shrinks by exactly that overflow measured through
      // `labelPrefix` itself: at labelWidth 6 the prefix grows 6 -> 8 so the
      // budget is 16, at 7 it grows 7 -> 8 so the budget is 17, at 8+ there is
      // no overflow and the row keeps the full `SES_PREVIEW_WIDTH` (18). The
      // renamed row's total cell width then equals the pre-rename row's at
      // every label width (24 at 6, 25 at 7, 26 at 8, 28 at 10). Floored at 8
      // so the preview cannot collapse to nothing; `clip` still marks it as
      // a preview with the ellipsis.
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
      // The plain string is the exact join of the coloured segments, so the
      // string view (tests, `sidebarTextLines`) and the JSX view agree
      // character-for-character.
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

/**
 * One field's rail row as coloured segments, or `undefined` when the field is
 * not segment-aware or has nothing to draw.
 *
 * The `go` dials and the `caution` mark are the segment-aware rows — the two
 * whose severity lives on part of the line rather than the whole. Every other
 * field returns `undefined` and the caller falls through to {@link statLine},
 * so there is still exactly one place that knows a row's text.
 */
export function statSegments(
  field: string,
  source: StatSource,
  layout: LayoutHint = {},
): readonly StatSegment[] | undefined {
  // Canonicalized like `statLine`, and the label resolved the same way, so the
  // two views of one row agree character-for-character.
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

/** Render every named field, in the given order.
 *
 * By default only fields with data render; with `layout.persist` every known
 * field renders exactly one row, using `skeletonValue` (a live-shaped zero)
 * for the value when the host has nothing to show yet and falling back to
 * `layout.placeholder` (default `"—"`) for the fields with no skeleton.
 * `statLine` keeps returning `string | undefined` — persistence lives here,
 * not there.
 */
export function statRows(
  fields: readonly string[],
  source: StatSource,
  layout: LayoutHint = {},
): readonly string[] {
  // The rows list decides whether `spend` merges the subagent total into
  // itself. Both `lifetime` and its `total` alias count, so an old config keeps
  // its one-money-row-per-figure shape.
  const hint: LayoutHint = {
    ...layout,
    hasLifetimeRow: fields.some((field) => canonicalField(field) === "lifetime"),
  };
  const persist = hint.persist === true;
  const placeholder = hint.placeholder ?? DEFAULT_PLACEHOLDER;
  const labelWidth = hint.labelWidth ?? DEFAULT_LABEL_WIDTH;
  const rows: string[] = [];
  for (const field of fields) {
    // The renderer canonicalizes internally; the original spelling is kept so
    // an alias still draws its old label byte-for-byte.
    const name = canonicalField(field);
    const line = statLine(field, source, hint);
    if (line !== undefined) {
      rows.push(line);
      continue;
    }
    // Unknown names stay skipped even when persistent: a typo must stay a
    // reported-and-skipped row, not a placeholder that looks intentional.
    // `caution` stays skipped too: the annunciator has no skeleton and takes
    // no placeholder — with nothing to say there is no row, and its silence
    // is the design.
    if (!persist || !isStatField(name) || name === "caution") continue;
    rows.push(formatRow(fieldLabel(name, hint.labels), skeletonValue(name, hint) ?? placeholder, labelWidth));
  }
  return rows;
}
