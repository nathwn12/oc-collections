import type { OCContext, V1PluginInput } from "./types.js"
import { createShell, hostShell, type Shell } from "./shell.js"
import { log } from "./log.js"
import type { Reporter } from "./report.js"

export interface ContextFacadeOptions {
  reporter: Reporter
  directory?: string
}

function toV1Message(message: unknown): { info: Record<string, unknown>; parts: unknown[] } {
  const source = (message ?? {}) as Record<string, unknown>
  const { type, model, content, text, ...rest } = source
  const info: Record<string, unknown> = { ...rest, role: type }
  if (model && typeof model === "object") {
    const ref = model as { id?: unknown; providerID?: unknown }
    if (typeof ref.providerID === "string") info.providerID = ref.providerID
    if (typeof ref.id === "string") info.modelID = ref.id
  }
  const parts = Array.isArray(content)
    ? content
    : typeof text === "string" && text !== ""
      ? [{ type: "text", text }]
      : []
  return { info, parts }
}

function createClientFacade(ctx: OCContext, reporter: Reporter): unknown {
  const unsupported = (path: string) => {
    reporter.warn(`client.${path} is not provided by the V1 compatibility layer`)
    throw new Error(`[oc-bifrost] client.${path} is not supported on the V2 runtime`)
  }

  reporter.warn(
    "client.tui.* is refused: V2 server plugins have no toast surface; tui.toast.show is rendered in the TUI process",
  )
  reporter.warn("client.session.children is refused: V2 exposes no plugin-scoped child-session listing")

  const session: Record<string, unknown> = {
    messages: async (input?: { path?: { id?: unknown } }) => {
      const id = input?.path?.id
      if (typeof id !== "string") {
        throw new Error("[oc-bifrost] client.session.messages requires { path: { id } }")
      }
      const context = ctx.session?.context
      if (typeof context !== "function") return unsupported("session.messages")
      const messages = await context({ sessionID: id })
      const list = Array.isArray(messages) ? messages : []
      return { data: list.map(toV1Message) }
    },
  }
  const sessionDomain = new Proxy(session, {
    get(target, property) {
      const key = String(property)
      if (key in target) return target[key]
      return () => unsupported(`session.${key}`)
    },
  })

  const app = {
    log: async (input?: { body?: Record<string, unknown> }) => {
      const body = input?.body ?? {}
      const service = typeof body.service === "string" ? body.service : "plugin"
      const message = typeof body.message === "string" ? body.message : ""
      log("info", "app.log", {
        plugin: service,
        correlationId: reporter.correlationId,
        messageLength: message.length,
      })
      return {}
    },
    get: async () => ({ name: ctx.app.name, version: ctx.app.version, channel: ctx.app.channel }),
  }

  const target: Record<string, unknown> = {
    app,
    session: sessionDomain,
    project: {
      get: async () => ctx.location.project,
      list: async () => [ctx.location.project],
    },
  }

  return new Proxy(target, {
    get(object, property) {
      const key = String(property)
      if (key in object) return object[key]
      if (["tui", "auth", "provider", "config", "file", "find", "event", "command"].includes(key)) {
        return new Proxy(
          {},
          {
            get(_t, method) {
              return () => unsupported(`${key}.${String(method)}`)
            },
          },
        )
      }
      return undefined
    },
  })
}

export function buildV1Context(ctx: OCContext, reporter: Reporter): V1PluginInput {
  const directory = ctx.location?.directory ?? process.cwd()
  const shell: Shell = hostShell() ?? createShell()

  reporter.warn(
    `serverUrl is a placeholder ("http://127.0.0.1"): V2 provides no server address, so fetch URLs built from it target the wrong host`,
  )

  const facade = {
    client: createClientFacade(ctx, reporter),
    project: ctx.location?.project,
    directory,
    worktree: directory,
    serverUrl: new URL("http://127.0.0.1"),
    experimental_workspace: {
      register(type: string) {
        reporter.warn(`experimental_workspace.register("${type}") is not supported on V2`)
      },
    },
    $: shell,
  }

  return facade as unknown as V1PluginInput
}
