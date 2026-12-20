const TOOL_PART = /^tool|tool_/i;
function isUser(m) {
  return Boolean(m) && (m.type === "user" || m.role === "user");
}
export function createdOf(m) {
  const t = m?.time;
  if (t && typeof t.created === "number") return t.created;
  if (typeof t === "number") return t;
  return undefined;
}
function textFromParts(parts) {
  if (!Array.isArray(parts)) return "";
  let out = "";
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const type = typeof part.type === "string" ? part.type : "";
    if (TOOL_PART.test(type)) continue;
    const text = typeof part.text === "string" ? part.text : (type === "text" && typeof part.content === "string" ? part.content : "");
    if (text) out += (out ? " " : "") + text;
  }
  return out;
}
export function scopeFromMessage(message) {
  if (!isUser(message)) return undefined;
  const raw = typeof message.text === "string" && message.text.trim()
    ? message.text
    : textFromParts(message.parts);
  const scope = raw.replace(/\s+/g, " ").trim();
  return scope.length > 0 ? scope : undefined;
}
function rowsOf(response) {
  return Array.isArray(response) ? response : Array.isArray(response?.data) ? response.data : [];
}
export function newestUserMessage(response) {
  const users = rowsOf(response).filter((m) => isUser(m) && createdOf(m) !== undefined);
  if (!users.length) return undefined;
  return users.reduce((a, b) => (createdOf(a) >= createdOf(b) ? a : b));
}
export function newestStampedSubstantiveUserMessage(response) {
  const candidates = [];
  for (const message of rowsOf(response)) {
    if (!isUser(message)) continue;
    const created = createdOf(message);
    if (created === undefined) continue;
    const scope = scopeFromMessage(message);
    if (!scope || scope.trim().split(/\s+/).length < 4) continue;
    candidates.push({ message, scope, created });
  }
  if (!candidates.length) return undefined;
  return candidates.reduce((a, b) => (a.created >= b.created ? a : b));
}
export const newestScopeMessage = newestStampedSubstantiveUserMessage;
