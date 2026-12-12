
export type V1PluginOptions = Record<string, unknown>

export interface V1PluginInput {
  client: unknown
  project: { id?: string } & Record<string, unknown>
  directory: string
  worktree: string
  serverUrl: URL
  experimental_workspace: { register(type: string): void }
  $: unknown
}

export type V1ToolParameters = Record<string, unknown>

export interface V1ToolDefinition {
  description?: string
  args?: V1ToolParameters
  execute: (args: unknown, context?: unknown) => unknown
}


export interface V1ToolExecuteBeforeInput {
  tool: string
  sessionID: string
  callID: string
}

export interface V1ToolExecuteBeforeOutput {
  args: unknown
}

export interface V1ToolExecuteAfterInput {
  tool: string
  sessionID: string
  callID: string
  args: unknown
}

export interface V1ToolExecuteAfterOutput {
  title: string
  output: string
  metadata: unknown
}

export interface V1ShellEnvInput {
  cwd: string
}

export interface V1ShellEnvOutput {
  env: Record<string, string>
}

export interface V1ChatParamsInput {
  sessionID: unknown
  model: unknown
}

export interface V1ChatParamsOutput {
  temperature?: number
  topP?: number
  topK?: number
  maxOutputTokens?: number
  options?: Record<string, unknown>
}

export interface V1ChatHeadersInput {
  sessionID: unknown
  model: unknown
}

export interface V1ChatHeadersOutput {
  headers: Record<string, string>
}

export interface V1ChatMessageInput {
  sessionID: unknown
  messageID: unknown
}

export interface V1ChatMessageOutput {
  message: {
    role: string
    content?: string
    files?: unknown
    agents?: unknown
    skills?: unknown
  }
  parts: unknown[]
}

export interface V1PermissionAskInput {
  sessionID: unknown
  action: unknown
  resources: unknown
}

export interface V1PermissionAskOutput {
  status?: unknown
}

export interface V1MessagesTransformInput {
  sessionID: unknown
}

export interface V1MessagesTransformOutput {
  messages: Array<{ info: Record<string, unknown>; parts: unknown[] }>
}

export interface V1SystemTransformInput {
  sessionID: unknown
  model: unknown
}

export interface V1SystemTransformOutput {
  system: string[]
}

export interface V1CompactingInput {
  sessionID: unknown
}

export interface V1CompactingOutput {
  context: string[]
  prompt?: string
}

export interface V1ToolDefinitionInput {
  toolID: string
}

export interface V1ToolDefinitionOutput {
  description: string
  parameters: unknown
}

export interface V1Hooks {
  dispose?: () => unknown
  event?: (input: { event: unknown }) => unknown
  config?: (input: unknown) => unknown
  auth?: unknown
  provider?: unknown
  tool?: { [key: string]: V1ToolDefinition }
  "tool.execute.before"?: (input: V1ToolExecuteBeforeInput, output: V1ToolExecuteBeforeOutput) => unknown
  "tool.execute.after"?: (input: V1ToolExecuteAfterInput, output: V1ToolExecuteAfterOutput) => unknown
  "shell.env"?: (input: V1ShellEnvInput, output: V1ShellEnvOutput) => unknown
  "chat.params"?: (input: V1ChatParamsInput, output: V1ChatParamsOutput) => unknown
  "chat.headers"?: (input: V1ChatHeadersInput, output: V1ChatHeadersOutput) => unknown
  "chat.message"?: (input: V1ChatMessageInput, output: V1ChatMessageOutput) => unknown
  "permission.ask"?: (input: V1PermissionAskInput, output: V1PermissionAskOutput) => unknown
  "experimental.chat.messages.transform"?: (
    input: V1MessagesTransformInput,
    output: V1MessagesTransformOutput,
  ) => unknown
  "experimental.chat.system.transform"?: (input: V1SystemTransformInput, output: V1SystemTransformOutput) => unknown
  "experimental.session.compacting"?: (input: V1CompactingInput, output: V1CompactingOutput) => unknown
  "tool.definition"?: (input: V1ToolDefinitionInput, output: V1ToolDefinitionOutput) => unknown
  "command.execute.before"?: (input: unknown, output: unknown) => unknown
  "experimental.provider.small_model"?: (input: unknown, output: unknown) => unknown
  "experimental.compaction.autocontinue"?: (input: unknown, output: unknown) => unknown
  "experimental.text.complete"?: (input: unknown, output: unknown) => unknown
}

export type V1Plugin = (input: V1PluginInput, options?: V1PluginOptions) => Promise<V1Hooks>
