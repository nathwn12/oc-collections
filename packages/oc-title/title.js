// Pure title helpers: build the canonical `<state>: <text>` title without a ctx.

export const STATES = ["active", "parked", "closed"]; // The only legal state words.

const DEFAULT_MAX_LENGTH = 200;
const DEFAULT_FALLBACK = "untitled session";

// validMaxLength: invalid caps must not silently disable the cap.
function validMaxLength(value) {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_LENGTH;
}

// stateMarkerOf: a whole-title state word is a state marker, not body text.
export function stateMarkerOf(title) {
  if (typeof title !== "string") return null;
  const text = title.trim().toLowerCase();
  return STATES.includes(text) ? text : null;
}

const PREFIX = /^(active|parked|closed)\s*:\s*/i; // One leading state prefix.
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g; // Invisible code points to drop.

// stateOf: report the leading state so callers can compare without rebuilding a title.
export function stateOf(title) {
  if (typeof title !== "string") return null;
  const m = PREFIX.exec(title.trimStart());
  return m ? m[1].toLowerCase() : null;
}

// bodyOf: drop every leading state prefix and trim the remaining body.
export function bodyOf(title) {
  let s = typeof title === "string" ? title : "";
  let prev;
  do {
    prev = s;
    s = s.replace(PREFIX, "");
  } while (s !== prev);
  return s.trim();
}

// LONE: a surrogate half with no partner, which no encoder can represent.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// cleanBody: remove control points and stray halves, collapse whitespace and
// cap the body. The cap counts code points: slicing UTF-16 units can cut an
// emoji in half and leave a lone surrogate in the title.
export function cleanBody(title, maxLength = DEFAULT_MAX_LENGTH) {
  const s = bodyOf(title).replace(CONTROL, "").replace(LONE, "").replace(/\s+/g, " ").trim();
  const cap = validMaxLength(maxLength);
  const points = Array.from(s);
  return points.length > cap ? points.slice(0, cap).join("") : s;
}

// normalizeTitle: lowercase the cleaned body and prefix it only when a state is given.
export function normalizeTitle(title, state, { fallbackTitle = DEFAULT_FALLBACK, maxLength = DEFAULT_MAX_LENGTH } = {}) {
  const cap = validMaxLength(maxLength);
  const cleaned = cleanBody(title, cap);
  const fallback = typeof fallbackTitle === "string" ? cleanBody(fallbackTitle, cap) : "";
  const body = (cleaned || fallback || DEFAULT_FALLBACK).toLowerCase(); // Never emit an empty body.
  return state == null ? body : `${state}: ${body}`;
}

// stampPrefix: replace every leading state prefix and leave the rest of the
// title byte-for-byte alone. Used by the RPC so a body is never rewritten.
export function stampPrefix(title, state) {
  if (!STATES.includes(state)) return null;
  let rest = typeof title === "string" ? title.trimStart() : "";
  let match;
  while ((match = PREFIX.exec(rest))) rest = rest.slice(match[0].length);
  return `${state}: ${rest}`;
}
