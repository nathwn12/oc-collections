export const STATES = ["active", "parked", "closed"];
const DEFAULT_MAX_LENGTH = 200;
const DEFAULT_FALLBACK = "untitled session";
const NO_CAP = 1000000000;
const PREFIX = /^(active|parked|closed)\s*:\s*/i;
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D182}]/gu;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const TRAILING_ORPHAN = /^[\p{M}\u200D\uFE0F\uD83C\uDFFB-\uD83C\uDFFF]$/u;
const SPECIAL_GRAPHEME = /\p{Regional_Indicator}|[\u{E0000}-\u{E007F}]|\u200D/u;
const TAG_CHAR = /^[\u{E0000}-\u{E007F}]$/u;
const REGIONAL_INDICATOR = /^\p{Regional_Indicator}$/u;
function validMaxLength(value) {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_LENGTH;
}
function stripFormat(value) {
  return value.replace(CONTROL, "");
}
function cleanedText(value) {
  return typeof value === "string" ? stripFormat(value.normalize("NFKC")) : "";
}
export function foldText(value) {
  return typeof value === "string" ? value.normalize("NFKC").toLowerCase() : "";
}
export function hasCaps(value) {
  return typeof value === "string" && foldText(value) !== value;
}
export function stateMarkerOf(title) {
  if (typeof title !== "string") return null;
  const text = foldText(cleanedText(title).trim());
  return STATES.includes(text) ? text : null;
}
export function stateOf(title) {
  if (typeof title !== "string") return null;
  const m = PREFIX.exec(foldText(cleanedText(title).trimStart()));
  return m ? m[1] : null;
}
export function isClosedTitle(title) {
  return stateMarkerOf(title) === "closed" || stateOf(title) === "closed";
}
export function hasStackedPrefix(title) {
  if (typeof title !== "string") return false;
  let rest = cleanedText(title).trimStart();
  let count = 0;
  let match;
  while ((match = PREFIX.exec(rest))) {
    count++;
    rest = cleanedText(rest.slice(match[0].length)).trimStart();
  }
  return count >= 2;
}
export function bodyOf(title) {
  let s = cleanedText(title).trimStart();
  let prev;
  do {
    prev = s;
    s = cleanedText(s.replace(PREFIX, "")).trimStart();
  } while (s !== prev);
  return s.trim();
}
function dropPartialSpecialFallback(points, kept, cap) {
  const next = points[cap];
  if (next === undefined) return kept;
  if (REGIONAL_INDICATOR.test(next)) {
    let trailing = 0;
    for (let i = kept.length - 1; i >= 0 && REGIONAL_INDICATOR.test(kept[i]); i--) trailing++;
    if (trailing % 2 === 1) kept.pop();
    return kept;
  }
  if (TAG_CHAR.test(next)) {
    while (kept.length && TAG_CHAR.test(kept[kept.length - 1])) kept.pop();
    if (kept.length && kept[kept.length - 1] === "\u{1F3F4}") kept.pop();
    return kept;
  }
  return kept;
}
function capCodePoints(s, cap) {
  const points = Array.from(s);
  if (points.length <= cap) return s;
  let kept = points.slice(0, cap);
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      let offset = 0;
      for (const part of segmenter.segment(s)) {
        const width = Array.from(part.segment).length;
        const start = offset;
        const end = offset + width;
        if (start < cap && cap < end && SPECIAL_GRAPHEME.test(part.segment)) {
          kept = points.slice(0, start);
          break;
        }
        offset = end;
        if (start >= cap) break;
      }
    } catch {
      kept = dropPartialSpecialFallback(points, kept, cap);
    }
  } else {
    kept = dropPartialSpecialFallback(points, kept, cap);
  }
  while (kept.length && TRAILING_ORPHAN.test(kept[kept.length - 1])) kept.pop();
  return kept.join("");
}
export function cleanBody(title, maxLength = DEFAULT_MAX_LENGTH) {
  const s = bodyOf(title).replace(CONTROL, "").replace(LONE, "").replace(/\s+/g, " ").trim();
  return capCodePoints(s, validMaxLength(maxLength));
}
export function foldedBody(title) {
  if (stateMarkerOf(title)) return "";
  return foldText(cleanBody(title, NO_CAP));
}
export function normalizeTitle(title, state, { fallbackTitle = DEFAULT_FALLBACK, maxLength = DEFAULT_MAX_LENGTH } = {}) {
  const cap = validMaxLength(maxLength);
  const marker = stateMarkerOf(title);
  const cleaned = marker ? "" : cleanBody(title, NO_CAP);
  const fallback = typeof fallbackTitle === "string" && !stateMarkerOf(fallbackTitle) ? cleanBody(fallbackTitle, NO_CAP) : "";
  let body = capCodePoints(foldText(cleaned || fallback || DEFAULT_FALLBACK), cap).trimEnd();
  if (!body) body = capCodePoints(foldText(fallback || DEFAULT_FALLBACK), cap).trimEnd() || DEFAULT_FALLBACK.slice(0, cap);
  return state == null ? body : `${state}: ${body}`;
}
export function stampPrefix(title, state, options = {}) {
  if (!STATES.includes(state)) return null;
  const marker = stateMarkerOf(title);
  if (marker === state) return marker;
  return normalizeTitle(title, state, options);
}
