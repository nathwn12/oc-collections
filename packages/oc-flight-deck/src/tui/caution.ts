
type CautionSeverity = "watch" | "caution";

type CautionKind = "hung-tool" | "hung-shell" | "repeat-loop" | "failure-loop" | "silent-turn";

export interface CautionThresholds {
  readonly toolWatchMs: number;
  readonly toolCautionMs: number;
  readonly turnWatchMs: number;
  readonly turnCautionMs: number;
  readonly repeatThreshold: number;
  readonly exemptTools: readonly string[];
}

export interface Caution {
  readonly kind: CautionKind;
  readonly severity: CautionSeverity;
  readonly tool?: string;
  readonly status?: string;
  readonly elapsedMs?: number;
  readonly repeats?: number;
  readonly key: string;
}

interface CautionInput {
  readonly parts: readonly unknown[];
  readonly shells?: readonly unknown[];
  readonly now: number;
  readonly sessionRunning: boolean;
  readonly openTurn?: boolean;
  readonly lastMessageAt?: number;
  readonly thresholds: CautionThresholds;
}


function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function asText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length === 0 ? undefined : text;
}

export const SETTLED_TOOL = new Set(["completed", "error", "aborted", "cancelled"]);

interface ToolCall {
  readonly name: string;
  readonly status: string;
  readonly inputKey: string;
  readonly startedAt?: number;
  readonly settledAt?: number;
}

export function readToolCall(value: unknown): ToolCall | undefined {
  const part = asRecord(value);
  if (part === undefined || part["type"] !== "tool") return undefined;

  const name = asText(part["name"]);
  if (name === undefined) return undefined;

  const state = asRecord(part["state"]);
  const time = asRecord(part["time"]);

  return {
    name,
    status: asText(state?.["status"]) ?? "unknown",
    inputKey: stableKey(state?.["input"]),
    startedAt: asCount(time?.["ran"]) ?? asCount(time?.["created"]),
    settledAt: asCount(time?.["completed"]),
  };
}

export function toolCalls(parts: readonly unknown[]): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const part of parts) {
    const call = readToolCall(part);
    if (call !== undefined) calls.push(call);
  }
  return calls;
}

export function stableKey(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(sortValue(value)).slice(0, 512);
  } catch {
    return "";
  }
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  const record = asRecord(value);
  if (record === undefined) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) sorted[key] = sortValue(record[key]);
  return sorted;
}


const SEVERITY_ORDER: Record<CautionSeverity, number> = { caution: 0, watch: 1 };

function severityFor(elapsed: number, cautionMs: number): CautionSeverity {
  return elapsed >= cautionMs ? "caution" : "watch";
}

function newestActivity(calls: readonly ToolCall[]): number | undefined {
  let newest: number | undefined;
  for (const call of calls) {
    const stamp = call.settledAt ?? call.startedAt;
    if (stamp === undefined) continue;
    if (newest === undefined || stamp > newest) newest = stamp;
  }
  return newest;
}

export function detectCautions(input: CautionInput): Caution[] {
  const { parts, now, sessionRunning, thresholds } = input;
  const calls = toolCalls(parts);
  const shells = input.shells ?? [];
  const found: Caution[] = [];
  const exempt = (name: string) => thresholds.exemptTools.includes(name);

  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index];
    if (call === undefined || SETTLED_TOOL.has(call.status) || exempt(call.name)) continue;
    if (call.startedAt === undefined) continue;

    const elapsedMs = now - call.startedAt;
    if (elapsedMs < thresholds.toolWatchMs) continue;

    found.push({
      kind: "hung-tool",
      severity: severityFor(elapsedMs, thresholds.toolCautionMs),
      tool: call.name,
      status: call.status,
      elapsedMs,
      key: `hung:${call.name}`,
    });
    break;
  }

  for (const raw of shells) {
    const shell = asRecord(raw);
    if (shell === undefined || shell["status"] !== "running") continue;
    const time = asRecord(shell["time"]);
    const startedAt = asCount(time?.["started"]);
    if (startedAt === undefined) continue;

    const elapsedMs = now - startedAt;
    if (elapsedMs < thresholds.toolWatchMs) continue;
    if (elapsedMs < (found.find((c) => c.kind === "hung-shell")?.elapsedMs ?? 0)) continue;

    const command = asText(shell["command"]) ?? "shell";
    const label = command.split(/\s+/)[0] ?? "shell";
    const existing = found.findIndex((c) => c.kind === "hung-shell");
    const caution: Caution = {
      kind: "hung-shell",
      severity: severityFor(elapsedMs, thresholds.toolCautionMs),
      tool: label,
      status: "running",
      elapsedMs,
      key: `shell:${label}`,
    };
    if (existing >= 0) found[existing] = caution;
    else found.push(caution);
  }

  const threshold = Math.max(2, Math.floor(thresholds.repeatThreshold));
  if (calls.length >= threshold) {
    const tail = calls.slice(-threshold);
    const first = tail[0];
    if (
      first !== undefined &&
      !exempt(first.name) &&
      first.inputKey.length > 0 &&
      tail.some((call) => call.status !== "error") &&
      tail.every((call) => call.name === first.name && call.inputKey === first.inputKey)
    ) {
      found.push({
        kind: "repeat-loop",
        severity: "caution",
        tool: first.name,
        repeats: threshold,
        key: `repeat:${first.name}:${first.inputKey.slice(0, 64)}`,
      });
    }
  }

  if (calls.length >= threshold) {
    const tail = calls.slice(-threshold);
    const first = tail[0];
    if (
      first !== undefined &&
      !exempt(first.name) &&
      first.inputKey.length > 0 &&
      tail.every(
        (call) =>
          call.name === first.name && call.status === "error" && call.inputKey === first.inputKey,
      )
    ) {
      found.push({
        kind: "failure-loop",
        severity: "caution",
        tool: first.name,
        repeats: threshold,
        key: `failing:${first.name}:${first.inputKey.slice(0, 64)}`,
      });
    }
  }

  const hasLiveWork =
    calls.some((call) => !SETTLED_TOOL.has(call.status)) ||
    shells.some((raw) => asRecord(raw)?.["status"] === "running");
  if (input.openTurn === true && sessionRunning && !hasLiveWork) {
    const settledAt = newestActivity(calls) ?? input.lastMessageAt;
    if (settledAt !== undefined) {
      const elapsedMs = now - settledAt;
      if (elapsedMs >= thresholds.turnWatchMs) {
        found.push({
          kind: "silent-turn",
          severity: severityFor(elapsedMs, thresholds.turnCautionMs),
          elapsedMs,
          key: "silent-turn",
        });
      }
    }
  }

  return found.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      b.kind.length - a.kind.length ||
      a.key.localeCompare(b.key),
  );
}

export function hasSevereCaution(cautions: readonly Caution[]): boolean {
  return cautions.some((caution) => caution.severity === "caution");
}

export function worstCaution(cautions: readonly Caution[]): Caution | undefined {
  return [...cautions].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])[0];
}


export const WATCH_GLYPH = "▲";
export const CAUTION_GLYPH = "●";
const CLEAR_GLYPH = "○";

interface GlyphHint {
  readonly watch?: string;
  readonly caution?: string;
  readonly clear?: string;
}

export function glyphFor(caution: Caution | undefined, glyphs: GlyphHint = {}): string {
  if (caution === undefined) return glyphs.clear ?? CLEAR_GLYPH;
  return caution.severity === "caution" ? (glyphs.caution ?? CAUTION_GLYPH) : (glyphs.watch ?? WATCH_GLYPH);
}

function cautionBody(caution: Caution): string {
  const elapsed = caution.elapsedMs === undefined ? "" : ` ${formatElapsed(caution.elapsedMs)}`;
  switch (caution.kind) {
    case "hung-tool": {
      const phase = caution.status === "streaming" ? "streaming" : "running";
      return `${caution.tool ?? "tool"} ${phase}${elapsed}`;
    }
    case "hung-shell":
      return `${caution.tool ?? "shell"} running${elapsed}`;
    case "repeat-loop":
      return `${caution.tool ?? "tool"} ×${caution.repeats ?? 0} identical`;
    case "failure-loop":
      return `${caution.tool ?? "tool"} failing ×${caution.repeats ?? 0}`;
    case "silent-turn":
      return `no progress${elapsed}`;
    default:
      return "unknown";
  }
}

export interface CautionMark {
  readonly glyph: string;
  readonly tone: "warning" | "error";
  readonly text: string;
}

export function cautionMark(caution: Caution, glyphs: GlyphHint = {}): CautionMark {
  const glyph = glyphFor(caution, glyphs);
  return {
    glyph,
    tone: caution.severity === "caution" ? "error" : "warning",
    text: `${glyph} ${cautionBody(caution)}`,
  };
}

export function cautionText(caution: Caution, glyphs: GlyphHint = {}): string {
  return cautionMark(caution, glyphs).text;
}

export function cautionDetail(caution: Caution): string {
  const elapsed = caution.elapsedMs === undefined ? "a while" : formatElapsed(caution.elapsedMs);
  const tool = caution.tool ?? "a tool";
  switch (caution.kind) {
    case "hung-tool":
      if (caution.status === "streaming") {
        return `${tool} has been streaming its arguments for ${elapsed}. Either a very large call, or the model has lost the thread.`;
      }
      return `${tool} has been running for ${elapsed} without returning. Slow, or waiting on something that will never finish.`;
    case "hung-shell":
      return `A shell command has been running for ${elapsed}. A build, or a process that will never exit.`;
    case "repeat-loop":
      return `${tool} was called ${caution.repeats ?? 0} times with identical input. That is usually a loop rather than a retry.`;
    case "failure-loop":
      return `${tool} failed ${caution.repeats ?? 0} times in a row. The agent is retrying something that is not working.`;
    case "silent-turn":
      return `The session is running but nothing has settled for ${elapsed}. Either the model is still thinking, or the turn is wedged.`;
    default:
      return "Something looks wrong, but this build cannot say what.";
  }
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3_600);
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m${ss}s`;
  return minutes > 0 ? `${minutes}m${ss}s` : `${seconds}s`;
}
