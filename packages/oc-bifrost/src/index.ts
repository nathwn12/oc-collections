import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Plugin } from "@opencode/plugin"
import { createReporter, renderReport } from "./report.js"
import { createReportSink } from "./sink.js"
import { discover, effectOnlyRefusal } from "./discover.js"
import { buildV1Context } from "./context.js"
import { hasKnownV1Hook, registerV1Hooks } from "./hooks.js"
import { scanStrandedV1, strandedWarning } from "./scan.js"
import { PRESETS, checkPrerequisite, type Preset, type PrerequisiteCheck } from "./preset.js"
import { checkFreshness, freshnessEnabled, pinnedNote } from "./freshness.js"
import {
  githubCacheRepoPrefix,
  githubPluginKey,
  mountNote,
  parseGithubSpec,
  remoteTrustEnabled,
  resolveGithubPlugin,
  type GithubResolveResult,
  type GithubSpec,
} from "./github.js"
import {
  isBareRegistrySpecifier,
  parseRegistrySpecifier,
  registryCacheRoot,
  registryMountNote,
  resolveRegistryPlugin,
  type RegistryResolveResult,
  type RegistrySpec,
} from "./registry.js"
import { wireTui } from "./wire-tui.js"
import { readBifrostFileConfig, resolveBifrostConfigDir, resolveBifrostOptions } from "./config-file.js"
import { createCorrelationId, log } from "./log.js"
import type { BifrostOptions, OCContext, PluginEntry } from "./types.js"

export { COMPAT_MATRIX, matrixRow } from "./compat-matrix.js"
export type { MatrixRow } from "./compat-matrix.js"
export { PRESETS } from "./preset.js"
export type { Preset, PresetRequires } from "./preset.js"
export { compareTags, pinnedNote, freshnessEnabled, checkFreshness } from "./freshness.js"
export type { FreshnessResult } from "./freshness.js"

function normalizeEntries(options: BifrostOptions | undefined): Array<{ spec: string; options?: Record<string, unknown> }> {
  const raw: unknown = options?.plugins
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    console.warn("[oc-bifrost] options.plugins must be an array of plugin specs; ignoring it")
    return []
  }
  const entries: Array<{ spec: string; options?: Record<string, unknown> }> = []
  for (const entry of raw) {
    if (typeof entry === "string") {
      if (entry.trim() !== "") entries.push({ spec: entry })
      else console.warn("[oc-bifrost] ignoring an empty plugin entry in options.plugins")
      continue
    }
    if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      const record = entry as Partial<PluginEntry> & { spec?: unknown; options?: unknown }
      if (typeof record.spec === "string" && record.spec.trim() !== "") {
        const options = record.options
        if (options === undefined || (options !== null && typeof options === "object" && !Array.isArray(options))) {
          entries.push({ spec: record.spec, options: options as Record<string, unknown> | undefined })
          continue
        }
      }
    }
    console.warn("[oc-bifrost] ignoring an invalid plugin entry in options.plugins")
  }
  return entries
}

export function githubCacheRoot(
  homeDirectory = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const cacheHome = env.XDG_CACHE_HOME || path.join(homeDirectory, ".cache")
  return path.join(cacheHome, "opencode", "oc-bifrost", "github")
}

export function registryCacheRootFor(
  homeDirectory = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  return registryCacheRoot(homeDirectory, env)
}

export function wireTuiEnabled(option: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (option !== undefined) return option
  const raw = String(env?.OC_BIFROST_WIRE_TUI ?? "").trim().toLowerCase()
  return raw === "1" || raw === "true"
}

export type ResolvedSpec =
  | { kind: "module"; url: string }
  | { kind: "preset"; id: string }
  | { kind: "github"; spec: GithubSpec }
  | { kind: "registry"; spec: RegistrySpec }

export function unsupportedSpecifierMessage(spec: string): string {
  return (
    `[oc-bifrost] unsupported specifier "${spec}": accepted forms are: preset:, github:, ` +
    `a registry package (a bare name such as "oc-todo", "oc-todo@0.4.0", "@scope/pkg@^1.0.0", ` +
    `"pkg@latest", or the same behind an "npm:", "pnpm:", or "bun:" prefix), ~/path, ./path ` +
    `(or an absolute path), file://`
  )
}

export function resolveSpec(spec: string, directory: string): ResolvedSpec {
  if (spec === "~") {
    throw new Error(`[oc-bifrost] invalid specifier "~": expected a home path such as "~/plugins/my-plugin.ts"`)
  }
  if (spec.startsWith("~")) {
    if (!spec.startsWith("~/") && !spec.startsWith("~\\")) {
      throw new Error(`[oc-bifrost] invalid specifier "${spec}": home paths must look like "~/..."`)
    }
    return { kind: "module", url: pathToFileURL(path.resolve(os.homedir(), spec.slice(2))).href }
  }
  if (spec.startsWith("preset:")) {
    const id = spec.slice("preset:".length)
    if (!PRESETS[id]) {
      const valid = Object.keys(PRESETS).join(", ") || "(none)"
      throw new Error(`[oc-bifrost] unknown preset "${id}"; valid presets: ${valid}`)
    }
    return { kind: "preset", id }
  }
  if (spec.startsWith("github:")) {
    return { kind: "github", spec: parseGithubSpec(spec) }
  }
  const isRelative = spec.startsWith("./") || spec.startsWith("../") || path.isAbsolute(spec)
  if (isRelative) return { kind: "module", url: pathToFileURL(path.resolve(directory, spec)).href }
  if (spec.startsWith("file://")) return { kind: "module", url: spec }
  if (spec.startsWith("npm:") || spec.startsWith("pnpm:") || spec.startsWith("bun:")) {
    return { kind: "registry", spec: parseRegistrySpecifier(spec) }
  }
  if (!spec.includes(":") && isBareRegistrySpecifier(spec)) {
    return { kind: "registry", spec: parseRegistrySpecifier(spec) }
  }
  throw new Error(unsupportedSpecifierMessage(spec))
}

export function importFailureMessage(spec: string, directory: string, target: string, error: Error): string {
  return [
    `could not import "${spec}" — resolved against "${directory}" to "${target}".`,
    `  ${error.message}`,
    `  fix: relative specifiers resolve against the SESSION directory, not this plugin's own location.`,
    `  For a global install use an absolute path or "~/..."; the bundled offline fallback "preset:rtk" also works.`,
  ].join("\n")
}

export default Plugin.define({
  id: "oc.bifrost",
  async setup(ctx) {
    const context = ctx as unknown as OCContext
    const correlationId = createCorrelationId()
    const sink = createReportSink({ env: process.env })
    const configIssues: string[] = []
    const options = resolveBifrostOptions(
      (context.options ?? {}) as BifrostOptions,
      readBifrostFileConfig(undefined, (issue) => configIssues.push(issue)),
    )
    for (const issue of configIssues) {
      const line = log("warn", "bridge.config_issue", { correlationId, detail: issue })
      sink.write(line)
    }
    const entries = normalizeEntries(options)
    const cleanups: Array<() => void | Promise<void>> = []
    const directory = context.location?.directory ?? process.cwd()

    const scan = scanStrandedV1({ directory })
    const stranded = scan.files
    if (stranded.length > 0 || scan.skippedOversized.length > 0) {
      const scanReporter = createReporter("scan", {
        strict: options.strict,
        verbose: options.verbose,
        sink: sink.write,
        correlationId,
      })
      const MAX = 5
      for (const file of stranded.slice(0, MAX)) scanReporter.warn(strandedWarning(file))
      if (stranded.length > MAX) {
        scanReporter.warn(`...and ${stranded.length - MAX} more stranded V1 file(s) in plugin discovery directories`)
      }
      if (scan.skippedOversized.length > 0) {
        scanReporter.warn(
          `${scan.skippedOversized.length} oversized file(s) in plugin discovery directories were skipped by the 1 MiB scan cap and not checked for stranded V1 shape`,
        )
      }
    }

    if (entries.length === 0) {
      const notice = "[oc-bifrost] no plugins configured; set options.plugins to bridge legacy plugins (a git install lists them in oc-bifrost.jsonc instead)"
      const line = log("warn", "bridge.no_plugins", { correlationId, detail: notice })
      sink.write(line)
      return
    }

    for (const entry of entries) {
      const reporter = createReporter(entry.spec, {
        strict: options.strict,
        verbose: options.verbose,
        sink: sink.write,
        correlationId,
      })

      let resolved: ResolvedSpec
      try {
        resolved = resolveSpec(entry.spec, directory)
      } catch (error) {
        reporter.warn((error as Error).message)
        if (options.strict) throw error
        continue
      }

      let specifier: string
      let presetNote: string | undefined
      let bundle: Preset | undefined
      let githubNote: string | undefined
      let registryNote: string | undefined
      let gh: GithubResolveResult | undefined
      if (resolved.kind === "preset") {
        bundle = PRESETS[resolved.id] as Preset
        const check: PrerequisiteCheck = await checkPrerequisite(bundle)
        if (!check.ok) {
          if (options.strict) throw new Error(`[oc-bifrost] ${check.message}`)
          reporter.warn(check.message)
          continue
        }
        presetNote = `${check.message}; ${pinnedNote(bundle)}`
        specifier = bundle.entry.href
      } else if (resolved.kind === "github") {
        try {
          gh = await resolveGithubPlugin(resolved.spec, {
            cacheRoot: githubCacheRoot(),
            trusted: remoteTrustEnabled(options.trustRemote, process.env),
            provision: options.provision,
            strict: options.strict,
          })
        } catch (error) {
          reporter.warn((error as Error).message)
          if (options.strict) throw error
          continue
        }
        specifier = gh.url
        githubNote = [mountNote(gh.meta, gh.fetched), ...(gh.warnings ?? []), ...(gh.provision ?? [])].join("; ")
      } else if (resolved.kind === "registry") {
        try {
          const reg: RegistryResolveResult = await resolveRegistryPlugin(resolved.spec, {
            cacheRoot: registryCacheRootFor(),
          })
          specifier = reg.url
          registryNote = registryMountNote(reg)
        } catch (error) {
          reporter.warn((error as Error).message)
          if (options.strict) throw error
          continue
        }
      } else {
        specifier = resolved.url
      }

      let module: Record<string, unknown>
      try {
        module = (await import(specifier)) as Record<string, unknown>
      } catch (error) {
        const provisionRows = gh?.provision ?? []
        const importMessage = importFailureMessage(entry.spec, directory, specifier, error as Error)
        reporter.warn(
          provisionRows.length === 0 ? importMessage : `${importMessage} (${provisionRows.join("; ")})`,
        )
        if (options.strict) throw error
        continue
      }

      const shape = discover(module, entry.spec)
      if (shape.kind === "unknown") {
        reporter.warn(`skipped "${entry.spec}": ${shape.reason}`)
        if (options.strict) throw new Error(`[oc-bifrost] skipped "${entry.spec}": ${shape.reason}`)
        continue
      }

      let mounted = false
      let setupRan = true
      try {
        if (shape.kind === "v2") {
          if (typeof shape.definition.setup === "function") {
            const cleanup = await shape.definition.setup({ ...context, options: entry.options ?? {} })
            if (typeof cleanup === "function") cleanups.push(cleanup as () => void | Promise<void>)
            reporter.record(`v2:${shape.id}`, "mounted", "V2 setup invoked with the host context")
          } else {
            reporter.record(
              `v2:${shape.id}`,
              "unsupported",
              effectOnlyRefusal(shape.id, entry.spec),
            )
            setupRan = false
          }
        } else {
          const v1Context = buildV1Context(context, reporter)
          const hooks = await shape.factory(v1Context, entry.options)
          if (!hasKnownV1Hook(hooks)) {
            reporter.warn(
              `"${entry.spec}" mounted as V1 but exposes none of the known V1 hook keys - likely a helper-only module picked by shape; nothing is bridged`,
            )
          }
          const registered = await registerV1Hooks(context, hooks, reporter)
          cleanups.push(...registered.cleanups)
          reporter.record(`v1:${shape.id}`, "mounted", shape.note ?? "V1 factory")
        }
        if (setupRan && resolved.kind === "preset" && presetNote) {
          reporter.record(`preset:${resolved.id}`, "mounted", presetNote)
        } else if (setupRan && resolved.kind === "github" && githubNote) {
          reporter.record(`github:${resolved.spec.owner}/${resolved.spec.repo}`, "mounted", githubNote)
        } else if (setupRan && resolved.kind === "registry" && registryNote) {
          reporter.record(`registry:${resolved.spec.bare}`, "mounted", registryNote)
        }
        mounted = setupRan
      } catch (error) {
        reporter.warn(`failed to mount "${entry.spec}": ${(error as Error).message}`)
        if (options.strict) throw error
      }

      if (mounted && bundle && freshnessEnabled(options.freshness, process.env)) {
        const spec = bundle
        void checkFreshness(spec).then(
          (freshness) => {
            if (freshness.status === "behind") reporter.warn(freshness.message)
          },
          () => {
          },
        )
      }

      if (
        mounted &&
        resolved.kind === "github" &&
        gh !== undefined &&
        gh.meta.layout === "snapshot" &&
        wireTuiEnabled(options.wireTui, process.env)
      ) {
        const treeDir = path.join(gh.cacheDir, "tree")
        const cliJsonPath = options.cliJsonPath ?? path.join(resolveBifrostConfigDir(process.env), "cli.json")
        try {
          const wired = await wireTui(treeDir, cliJsonPath, {
            treeFamily: githubCacheRepoPrefix(resolved.spec),
            pluginKey: githubPluginKey(resolved.spec),
            serverEntry: gh.meta.path,
          })
          reporter.record(
            `wire:${resolved.spec.owner}/${resolved.spec.repo}`,
            "mounted",
            wired.kind === "skipped"
              ? wired.reason
              : `TUI entry ${wired.entry} wired into ${cliJsonPath}` +
                  (wired.serverEntry === null ? "" : `; server entry ${wired.serverEntry} re-exports ${gh.meta.path}`),
          )
        } catch (error) {
          reporter.warn(
            `could not wire the TUI entry for "${entry.spec}" into ${cliJsonPath}: ${(error as Error).message}`,
          )
        }
      }

      if (options.verbose !== false) {
        const detail = `[oc-bifrost] ${entry.spec}\n${renderReport(reporter)}`
        const line = log("info", "bridge.mount_report", { plugin: entry.spec, correlationId, detail })
        sink.write(line)
      }
    }

    return async () => {
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch (error) {
          log("warn", "bridge.cleanup_failed", {
            correlationId,
            detail: `[oc-bifrost] cleanup failed: ${(error as Error).message}`,
          })
        }
      }
    }
  },
})
