export type { V1Hooks, V1Plugin, V1PluginInput, V1PluginOptions } from "./v1-contract.js"

export type PluginEntry = string | { spec: string; options?: Record<string, unknown> }

export interface BifrostOptions {
  plugins?: PluginEntry[]
  strict?: boolean
  verbose?: boolean
  freshness?: "off" | "online"
  trustRemote?: boolean
  provision?: "host" | "npm" | "off"
  wireTui?: boolean
  cliJsonPath?: string
}

export type SupportLevel = "full" | "partial" | "unsupported" | "mounted"

export interface HookReport {
  hook: string
  level: SupportLevel
  note?: string
}


export interface ToolExecuteBefore {
  tool: string
  sessionID: string
  agent: string
  messageID: string
  id: unknown
  input: unknown
}

export interface ToolExecuteAfter {
  readonly tool: string
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: unknown
  readonly input: unknown
  readonly status: "completed" | "error"
  result?: { output?: unknown; content?: unknown; metadata?: unknown }
  error?: { message?: string; metadata?: unknown }
}

export interface ShellCreateBefore {
  command: string
  cwd: string
  timeout: number
  shell: string
  env: Record<string, string | undefined>
}

export interface ToolEditor {
  list(): readonly { id: string; name: string; description?: string; input?: unknown }[]
  get(id: string): { id: string; name: string; description?: string; input?: unknown } | undefined
  add(tool: Record<string, unknown>): void
  update(id: string, update: (tool: Record<string, unknown>) => void): void
  remove(id: string): void
}

export interface OCContext {
  readonly location: { readonly directory: string; readonly project: { readonly id: string } & Record<string, unknown> }
  readonly options: Record<string, unknown>
  readonly app: { readonly name: string; readonly version: string; readonly channel: string }
  readonly tool: {
    hook(name: "execute.before", cb: (event: ToolExecuteBefore) => unknown): Promise<unknown>
    hook(name: "execute.after", cb: (event: ToolExecuteAfter) => unknown): Promise<unknown>
    transform(cb: (editor: ToolEditor) => void): Promise<unknown>
    list(): Promise<readonly { id: string; name: string; description?: string; input?: unknown }[]>
    reload(): Promise<void>
  }
  readonly shell: {
    hook(name: "create.before", cb: (event: ShellCreateBefore) => unknown): Promise<unknown>
  }
  readonly session: {
    hook(name: string, cb: (event: Record<string, unknown>) => unknown): Promise<unknown>
    context?(input: { sessionID: string }): Promise<unknown>
  }
  readonly permission: {
    hook(name: "evaluate", cb: (event: Record<string, unknown>) => unknown): Promise<unknown>
  }
  readonly event: {
    subscribe(options?: { signal?: AbortSignal }): AsyncIterable<Record<string, unknown>>
  }
  readonly storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
  }
}
