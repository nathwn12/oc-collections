import type { OCContext, V1Hooks } from "./types.js"
import type { V1ToolDefinition, V1ToolParameters } from "./v1-contract.js"
import type { Reporter } from "./report.js"

type Handler = (...args: unknown[]) => unknown

function asHandler(value: unknown): Handler | undefined {
  return typeof value === "function" ? (value as Handler) : undefined
}

export class V1ToolDefinitionError extends Error {
  readonly code = "oc-bifrost/v1-tool-definition"
  readonly tool: string
  readonly field: "execute" | "args"

  constructor(tool: string, field: "execute" | "args", detail: string) {
    super(
      `[oc-bifrost] V1 tool "${tool}" cannot be bridged: ${detail}. ` +
        `A tool definition needs a callable execute(input) and, when present, an object args schema. ` +
        `Registering it anyway would make the tool answer with empty content.`,
    )
    this.name = "V1ToolDefinitionError"
    this.tool = tool
    this.field = field
  }
}

function assertBridgeableTool(name: string, definition: unknown): V1ToolDefinition {
  if (definition === null || typeof definition !== "object") {
    throw new V1ToolDefinitionError(name, "execute", `the definition is ${definition === null ? "null" : typeof definition}, not an object`)
  }
  const def = definition as Record<string, unknown>
  if (typeof def.execute !== "function") {
    throw new V1ToolDefinitionError(
      name,
      "execute",
      def.execute === undefined ? "execute is missing" : `execute is ${typeof def.execute}, not a function`,
    )
  }
  if (def.args !== undefined) {
    if (def.args === null || typeof def.args !== "object" || Array.isArray(def.args)) {
      throw new V1ToolDefinitionError(
        name,
        "args",
        `args is ${def.args === null ? "null" : Array.isArray(def.args) ? "an array" : typeof def.args}, not an object schema`,
      )
    }
  }
  return def as unknown as V1ToolDefinition
}

const DEFAULT_TOOL_PARAMETERS: V1ToolParameters = { type: "object", properties: {}, additionalProperties: true }

function validateToolMap(value: unknown): Array<{ name: string; definition: V1ToolDefinition }> {
  if (value === undefined) return []
  if (value === null || typeof value !== "object") {
    throw new V1ToolDefinitionError(
      "tool",
      "execute",
      `the tool map is ${value === null ? "null" : typeof value}, not an object`,
    )
  }
  return Object.entries(value as Record<string, unknown>).map(([name, definition]) => ({
    name,
    definition: assertBridgeableTool(name, definition),
  }))
}

function v1ToolName(tool: unknown): unknown {
  return tool === "shell" ? "bash" : tool
}

function v2ToolName(tool: string): string {
  return tool === "bash" ? "shell" : tool
}

function messageFingerprint(message: unknown, original: boolean): string {
  try {
    return JSON.stringify(message) ?? (original ? "original" : "output")
  } catch {
    return original ? "__bifrost-unserializable-original__" : "__bifrost-unserializable-output__"
  }
}

function toPlainMessage(message: unknown): Record<string, unknown> {
  const envelope = (message ?? {}) as { info?: Record<string, unknown>; parts?: unknown }
  const info = (envelope.info ?? {}) as Record<string, unknown>
  const plain: Record<string, unknown> = {}
  plain.role = typeof info.role === "string" ? info.role : "user"
  if (info.id !== undefined) plain.id = info.id
  plain.content = Array.isArray(envelope.parts) ? envelope.parts : []
  return plain
}

const TERMINAL_EXECUTION_EVENTS = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
])

function toV1Event(event: Record<string, unknown>): Record<string, unknown> {
  const data = (event.data ?? {}) as Record<string, unknown>
  if (TERMINAL_EXECUTION_EVENTS.has(event.type as string)) {
    return { ...event, type: "session.idle", properties: { sessionID: data.sessionID } }
  }
  if (event.type === "session.idle") {
    return { ...event, properties: { sessionID: data.sessionID } }
  }
  return event
}

export interface RegisterResult {
  cleanups: Array<() => void | Promise<void>>
}

export const KNOWN_V1_HOOK_KEYS = [
  "tool.execute.before",
  "tool.execute.after",
  "shell.env",
  "chat.params",
  "chat.headers",
  "chat.message",
  "permission.ask",
  "experimental.chat.messages.transform",
  "experimental.chat.system.transform",
  "experimental.session.compacting",
  "tool.definition",
  "tool",
  "event",
  "dispose",
  "config",
  "auth",
  "provider",
  "command.execute.before",
  "experimental.provider.small_model",
  "experimental.compaction.autocontinue",
  "experimental.text.complete",
] as const

export function hasKnownV1Hook(hooks: unknown): boolean {
  if (!hooks || typeof hooks !== "object") return false
  const table = hooks as Record<string, unknown>
  if (table.tool && typeof table.tool === "object" && Object.keys(table.tool).length > 0) return true
  return KNOWN_V1_HOOK_KEYS.some((key) => key !== "tool" && typeof table[key] === "function")
}

function v1Model(model: unknown): unknown {
  if (!model || typeof model !== "object") return model
  const ref = model as Record<string, unknown>
  if (typeof ref.modelID === "string") return model
  if (typeof ref.id !== "string") return model
  return { ...ref, modelID: ref.id }
}

export async function registerV1Hooks(
  ctx: OCContext,
  hooks: V1Hooks,
  reporter: Reporter,
): Promise<RegisterResult> {
  const cleanups: Array<() => void | Promise<void>> = []
  const table = hooks as unknown as Record<string, unknown>
  const toolDefinitions = validateToolMap(table.tool)

  const refused: Array<[string, string]> = [
    ["config", "no one-to-one V2 destination for V1 global config mutation; per-domain transforms exist with different semantics"],
    ["auth", "no one-to-one V2 destination for the generic V1 auth hook; ctx.integration.transform + integration APIs exist with different semantics"],
    ["provider", "no one-to-one V2 destination for the generic V1 provider hook; ctx.provider.transform / ctx.model.transform exist with different semantics"],
    ["command.execute.before", "no one-to-one global V2 hook; command transforms register owned commands only (CommandEditor.add) and cannot intercept other commands, so a bridge could bypass command guards"],
    ["experimental.provider.small_model", "no V2 equivalent"],
    ["experimental.compaction.autocontinue", "no V2 equivalent"],
    ["experimental.text.complete", "no V2 equivalent"],
  ]
  for (const [hook, note] of refused) {
    if (table[hook] !== undefined) reporter.record(hook, "unsupported", note)
  }

  const before = asHandler(table["tool.execute.before"])
  if (before) {
    await ctx.tool.hook("execute.before", async (event) => {
      const presented = v1ToolName(event.tool)
      const input = { tool: presented, sessionID: event.sessionID, callID: String(event.id) }
      const output = { args: event.input }
      await before(input, output)
      if (output.args !== event.input) event.input = output.args
      if (typeof input.tool === "string") {
        if (input.tool !== presented) event.tool = v2ToolName(input.tool)
      } else if (input.tool !== presented) {
        reporter.warn(
          `tool.execute.before ignored a non-string input.tool reassignment (typeof ${typeof input.tool}); event.tool unchanged`,
        )
      }
    })
    reporter.record("tool.execute.before", "full", "mutable event.input + event.tool write-back")
  }

  const after = asHandler(table["tool.execute.after"])
  if (after) {
    await ctx.tool.hook("execute.after", async (event) => {
      const input = {
        tool: v1ToolName(event.tool),
        sessionID: event.sessionID,
        callID: String(event.id),
        args: event.input,
      }
      const output: { title: string; output: string; metadata: unknown } = {
        title: "",
        output: "",
        metadata: undefined,
      }
      await after(input, output)
      if (event.status === "completed" && event.result) {
        if (output.output) event.result.output = output.output
        if (output.metadata !== undefined) event.result.metadata = output.metadata
      } else if (event.status === "error" && event.error) {
        if (output.output) event.error.message = output.output
        if (output.metadata !== undefined) event.error.metadata = output.metadata
      }
    })
    reporter.record("tool.execute.after", "partial", "completed: result.output/metadata, error: error.message/metadata; title ignored on both branches")
  }

  const shellEnv = asHandler(table["shell.env"])
  if (shellEnv) {
    await ctx.shell.hook("create.before", async (event) => {
      const output = { env: { ...event.env } as Record<string, string> }
      await shellEnv({ cwd: event.cwd }, output)
      event.env = { ...event.env, ...output.env }
    })
    reporter.record("shell.env", "full", "shell create.before event.env")
  }

  const chatParams = asHandler(table["chat.params"])
  if (chatParams) {
    const paramsSeen = new WeakSet<object>()
    const onParamsRequest = async (event: Record<string, unknown>) => {
      if (paramsSeen.has(event)) return
      paramsSeen.add(event)
      const options = (event.options ?? {}) as Record<string, unknown>
      const output = {
        temperature: options.temperature,
        topP: options.topP,
        topK: options.topK,
        maxOutputTokens: options.maxTokens,
        options: {} as Record<string, unknown>,
      }
      await chatParams({ sessionID: event.sessionID, model: v1Model(event.model) }, output)
      const writeNumber = (field: string, option: string, value: unknown) => {
        if (value === undefined) return
        if (typeof value === "number" && Number.isFinite(value)) {
          options[option] = value
          return
        }
        reporter.warn(
          `chat.params ignored output.${field} (typeof ${typeof value}): generation settings are finite numbers`,
        )
      }
      writeNumber("temperature", "temperature", output.temperature)
      writeNumber("topP", "topP", output.topP)
      writeNumber("topK", "topK", output.topK)
      writeNumber("maxOutputTokens", "maxTokens", output.maxOutputTokens)
      const extra = output.options
      if (extra !== undefined) {
        if (extra !== null && typeof extra === "object" && !Array.isArray(extra)) Object.assign(options, extra)
        else {
          reporter.warn(
            `chat.params ignored output.options (${Array.isArray(extra) ? "an array" : extra === null ? "null" : typeof extra}): provider options must be an object`,
          )
        }
      }
      event.options = options
    }
    for (const kind of ["context", "compaction", "generate", "title"] as const) {
      await ctx.session.hook(kind, onParamsRequest)
    }
    reporter.record("chat.params", "partial", "mapped onto session context/compaction/generate/title generation options")
  }

  const chatHeaders = asHandler(table["chat.headers"])
  if (chatHeaders) {
    await ctx.session.hook("model.request", async (event) => {
      const base = event.headers ?? {}
      const output = { headers: { ...base } as Record<string, string> }
      await chatHeaders({ sessionID: event.sessionID, model: v1Model(event.model) }, output)
      event.headers = output.headers
    })
    reporter.record("chat.headers", "full", "session model.request headers")
  }

  const chatMessage = asHandler(table["chat.message"])
  if (chatMessage) {
    await ctx.session.hook("prompt", async (event) => {
      const prompt = (event as { prompt?: { text?: string; files?: unknown; agents?: unknown; skills?: unknown } }).prompt
      const original = (prompt && typeof prompt.text === "string" ? prompt.text : "") as string
      const originalFiles = prompt?.files
      const originalAgents = prompt?.agents
      const originalSkills = prompt?.skills
      const output = {
        message: { role: "user", content: original, files: originalFiles, agents: originalAgents, skills: originalSkills },
        parts: [{ type: "text", text: original }] as unknown[],
      }
      await chatMessage({ sessionID: event.sessionID, messageID: event.messageID }, output)
      const message = output.message as { content?: unknown; files?: unknown; agents?: unknown; skills?: unknown }
      const content = message?.content
      const textParts = Array.isArray(output.parts)
        ? (output.parts as Array<{ type?: string; text?: unknown }>)
            .filter((part) => part?.type === "text" && typeof part.text === "string")
            .map((part) => part.text as string)
        : []
      const partsJoin = textParts.join("")
      const rewritten =
        typeof content === "string" && content !== original
          ? content
          : textParts.length > 0 && partsJoin !== original
            ? partsJoin
            : original
      if (prompt) {
        if (rewritten !== original) prompt.text = rewritten
        if (message.files !== originalFiles) prompt.files = message.files
        if (message.agents !== originalAgents) prompt.agents = message.agents
        if (message.skills !== originalSkills) prompt.skills = message.skills
      }
    })
    reporter.record("chat.message", "partial", "prompt hook; pre-filled V1 message/parts -> event.prompt.text/files/agents/skills write-back; non-text content parts ignored; an empty string rewrite clears the prompt")
  }

  const permissionAsk = asHandler(table["permission.ask"])
  if (permissionAsk) {
    await ctx.permission.hook("evaluate", async (event) => {
      const output = { status: event.effect }
      await permissionAsk(
        { sessionID: event.sessionID, action: event.action, resources: event.resources },
        output,
      )
      if (typeof output.status === "string") event.effect = output.status
    })
    reporter.record("permission.ask", "full", "permission evaluate effect")
  }

  const messagesTransform = asHandler(table["experimental.chat.messages.transform"])
  if (messagesTransform) {
    const messagesSeen = new WeakSet<object>()
    const onMessagesRequest = async (event: Record<string, unknown>) => {
      if (messagesSeen.has(event)) return
      messagesSeen.add(event)
      const v2Messages = (event.messages ?? []) as Array<Record<string, unknown>>
      const output: { messages: Array<{ info: Record<string, unknown>; parts: unknown[] }> } = {
        messages: v2Messages.map((message) => {
          const info: Record<string, unknown> = { role: message.role }
          if (message.id !== undefined) info.id = message.id
          const sessionID = (message.sessionID as string | undefined) ?? (event.sessionID as string | undefined)
          if (sessionID !== undefined) info.sessionID = sessionID
          if (event.agent !== undefined) info.agent = event.agent
          const modelRef = event.model as { id?: unknown; providerID?: unknown } | undefined
          if (typeof modelRef?.providerID === "string" && typeof modelRef?.id === "string") {
            info.model = { providerID: modelRef.providerID, modelID: modelRef.id }
          } else if (typeof modelRef?.id === "string") {
            const slash = modelRef.id.indexOf("/")
            if (slash > 0) {
              info.model = {
                providerID: modelRef.id.slice(0, slash),
                modelID: modelRef.id.slice(slash + 1),
              }
            }
          }
          const content = message.content
          return { info, parts: Array.isArray(content) ? (content as unknown[]) : [] }
        }),
      }
      const fingerprints = output.messages.map((message) => messageFingerprint(message, true))
      await messagesTransform({ sessionID: event.sessionID }, output)
      if (Array.isArray(output.messages)) {
        const originals = v2Messages.slice()
        if (output.messages.length === originals.length) {
          event.messages = output.messages.map((message, index) =>
            messageFingerprint(message, false) === fingerprints[index]
              ? originals[index]
              : toPlainMessage(message),
          )
        } else if (output.messages.length > originals.length) {
          const prints = output.messages.map((message) => messageFingerprint(message, false))
          const diverged = prints.findIndex(
            (print, index) => index >= fingerprints.length || print !== fingerprints[index],
          )
          const stop = diverged === -1 ? output.messages.length : diverged
          event.messages = output.messages.map((message, index) =>
            index < stop && index < originals.length ? originals[index] : toPlainMessage(message),
          )
        } else {
          event.messages = output.messages.map((message) => toPlainMessage(message))
        }
      }
    }
    for (const kind of ["context", "compaction", "generate", "title"] as const) {
      await ctx.session.hook(kind, onMessagesRequest)
    }
    reporter.record("experimental.chat.messages.transform", "full", "V2 Message[] -> V1 {info,parts}[] pre-fill on session context/compaction/generate/title; originals kept whole only when the shape is unchanged, otherwise plain messages from the hook's own envelope")
  }

  const systemTransform = asHandler(table["experimental.chat.system.transform"])
  if (systemTransform) {
    const systemSeen = new WeakSet<object>()
    const onSystemRequest = async (event: Record<string, unknown>) => {
      if (systemSeen.has(event)) return
      systemSeen.add(event)
      const system = (event.system ?? []) as unknown[]
      const originals = system.slice()
      const originalTexts = system.map((part) =>
        typeof part === "string" ? part : ((part as { text?: unknown } | null | undefined)?.text as string | undefined) ?? "",
      )
      const output = { system: originalTexts }
      await systemTransform({ sessionID: event.sessionID, model: v1Model(event.model) }, output)
      if (Array.isArray(output.system)) {
        if (output.system.length === originals.length) {
          event.system = output.system.map((text, index) =>
            text === originalTexts[index] ? originals[index] : { type: "text", text },
          )
        } else if (output.system.length > originals.length) {
          const diverged = output.system.findIndex(
            (text, index) => index >= originalTexts.length || text !== originalTexts[index],
          )
          const stop = diverged === -1 ? output.system.length : diverged
          event.system = output.system.map((text, index) =>
            index < stop && index < originals.length ? originals[index] : { type: "text", text },
          )
        } else {
          event.system = output.system.map((text) => ({ type: "text", text }))
        }
      }
    }
    for (const kind of ["context", "compaction", "generate", "title"] as const) {
      await ctx.session.hook(kind, onSystemRequest)
    }
    reporter.record("experimental.chat.system.transform", "partial", "string[] <-> SystemPart[] round-trip on session context/compaction/generate/title; originals kept only when the shape is unchanged, otherwise plain text parts")
  }

  const compacting = asHandler(table["experimental.session.compacting"])
  if (compacting) {
    await ctx.session.hook("compaction", async (event) => {
      const output = { context: [] as string[], prompt: undefined as string | undefined }
      await compacting({ sessionID: event.sessionID }, output)
      if (Array.isArray(output.context)) {
        const system = (event.system ?? []) as Array<{ type?: string; text?: string }>
        for (const text of output.context) system.push({ type: "text", text })
      }
    })
    reporter.record("experimental.session.compacting", "partial", "context appended to compaction system; V1 prompt replacement has no V2 destination (SessionCompaction carries no prompt field)")
  }

  const toolDefinition = asHandler(table["tool.definition"])
  if (toolDefinition) {
    const snapshot = new Map<string, { description?: string; parameters?: unknown }>()
    for (const tool of await ctx.tool.list()) {
      const output: { description: string; parameters: unknown } = {
        description: tool.description ?? "",
        parameters: tool.input,
      }
      await toolDefinition({ toolID: tool.id }, output)
      snapshot.set(tool.id, { description: output.description, parameters: output.parameters })
    }
    await ctx.tool.transform((editor) => {
      for (const [id, applied] of snapshot) {
        editor.update(id, (tool) => {
          if (applied.description) tool.description = applied.description
          if (applied.parameters !== undefined) tool.input = applied.parameters
        })
      }
    })
    reporter.record("tool.definition", "partial", "apply-time snapshot; transform callbacks must stay synchronous")
  }

  if (toolDefinitions.length > 0) {
    await ctx.tool.transform((editor) => {
      for (const { name, definition } of toolDefinitions) {
        editor.add({
          name,
          description: definition.description ?? name,
          input: definition.args ?? DEFAULT_TOOL_PARAMETERS,
          execute: async (input: unknown) => {
            const result = await definition.execute(input)
            return typeof result === "string" ? { content: result } : result
          },
        })
      }
    })
    reporter.record("tool", "partial", `${toolDefinitions.length} V1 tool(s) registered via ctx.tool.transform`)
  }

  const eventHook = asHandler(table.event)
  if (eventHook) {
    const controller = new AbortController()
    cleanups.push(() => controller.abort())
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        try {
          await eventHook({ event: toV1Event(event) })
        } catch (error) {
          reporter.warn(`event hook threw: ${(error as Error).message}`)
        }
      }
    })().catch((error) => {
      reporter.warn(`event subscription failed: ${(error as Error)?.message ?? String(error)}`)
    })
    reporter.record(
      "event",
      "partial",
      "V2 session.execution.succeeded|failed|interrupted -> V1 session.idle envelope; other names/payloads pass through",
    )
  }

  const dispose = asHandler(table.dispose)
  if (dispose) {
    cleanups.push(async () => {
      await dispose()
    })
    reporter.record("dispose", "full", "setup cleanup")
  }

  return { cleanups }
}
