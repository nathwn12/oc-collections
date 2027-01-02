export type PluginSource = {
  readonly type: string
  readonly target?: string
  readonly path?: string
}

export type PluginState = {
  readonly status: "active" | "failed"
  readonly error?: string
}

export type InstalledPlugin = {
  readonly id?: string
  readonly source: PluginSource
  readonly state: PluginState
}

export function labelOf(plugin: InstalledPlugin): string {
  const id =
    plugin.id?.endsWith(".host") === true ? plugin.id.slice(0, -".host".length) : plugin.id
  return id ?? plugin.source.target ?? plugin.source.path ?? "plugin"
}

const SELF_NAME = "oc-plugin-view"

function selfId(value: unknown): boolean {
  return value === SELF_NAME || value === SELF_NAME + ".host"
}

function selfTarget(value: unknown): boolean {
  if (typeof value !== "string") return false
  if (value === SELF_NAME || value.startsWith(SELF_NAME + "@")) return true
  return value.split(/[\\/]+/).some((segment) => segment === SELF_NAME)
}

function selfPath(value: unknown): boolean {
  if (typeof value !== "string") return false
  if (value.split(/[\\/]+/).some((segment) => segment === SELF_NAME)) return true
  const base = value.split(/[\\/]+/).pop() ?? ""
  return base.replace(/\.[^.]+$/, "") === SELF_NAME
}

function isSelf(plugin: InstalledPlugin): boolean {
  return selfId(plugin.id) || selfTarget(plugin.source?.target) || selfPath(plugin.source?.path)
}

export function installedPlugins(items: readonly InstalledPlugin[]): InstalledPlugin[] {
  return items
    .filter(
      (item) =>
        (item.source.type === "package" || item.source.type === "local") && !isSelf(item),
    )
    .sort((left, right) => {
      const failedLeft = left.state.status === "failed" ? 0 : 1
      const failedRight = right.state.status === "failed" ? 0 : 1
      if (failedLeft !== failedRight) return failedLeft - failedRight
      const a = labelOf(left).toLowerCase()
      const b = labelOf(right).toLowerCase()
      return a < b ? -1 : a > b ? 1 : 0
    })
}

export function counts(items: readonly InstalledPlugin[]): { active: number; errors: number } {
  let active = 0
  let errors = 0
  for (const item of items) {
    if (item.state.status === "active") active++
    if (item.state.status === "failed") errors++
  }
  return { active, errors }
}

export function statusLabel(status: InstalledPlugin["state"]["status"]): "Active" | "Error" {
  return status === "active" ? "Active" : "Error"
}
