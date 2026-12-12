import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import bifrost, { githubCacheRoot } from "../dist/index.js"
import { githubCacheId, githubCacheLayoutRoot, sha256Hex } from "../dist/github.js"

process.env.OC_BIFROST_REPORT = "off"

const HOST_CONFIG_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-config-"))
process.env.XDG_CONFIG_HOME = HOST_CONFIG_ROOT
test.after(() => fs.rmSync(HOST_CONFIG_ROOT, { recursive: true, force: true }))


function fakeContext() {
  const registered = new Map()
  const record = (key, callback) => {
    const list = registered.get(key) ?? []
    list.push(callback)
    registered.set(key, list)
  }
  const ctx = {
    location: { directory: process.cwd(), project: { id: "test" } },
    options: {},
    app: { name: "opencode", version: "2.0.0", channel: "test" },
    tool: {
      hook: async (name, callback) => record(`tool:${name}`, callback),
      transform: async () => {},
      list: async () => [],
      reload: async () => {},
    },
    shell: { hook: async (name, callback) => record(`shell:${name}`, callback) },
    session: { hook: async (name, callback) => record(`session:${name}`, callback) },
    permission: { hook: async (name, callback) => record(`permission:${name}`, callback) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
    storage: { get: async () => undefined, set: async () => {} },
  }
  const fire = async (key, event) => {
    for (const callback of registered.get(key) ?? []) await callback(event)
  }
  return { ctx, registered, fire }
}

function writeFixture(dir, name, exportName) {
  const file = path.join(dir, name)
  fs.writeFileSync(
    file,
    [
      `export const ${exportName}Plugin = async (input, options) => ({`,
      `  "tool.execute.before": async (_input, output) => {`,
      `    output.args.command = options.tag + ":" + output.args.command`,
      `  },`,
      `  dispose: async () => {`,
      `    ;(globalThis.__bifrostDisposed ??= []).push(options.tag)`,
      `  },`,
      `})`,
    ].join("\n"),
  )
  return pathToFileURL(file).href
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-"))
}

const shellEvent = (command) => ({
  tool: "shell",
  sessionID: "s",
  agent: "a",
  messageID: "m",
  id: "c",
  input: { command },
})

test("multi-plugin: N plugins mount, each with its OWN options, in declaration order", async () => {
  globalThis.__bifrostDisposed = []
  const dir = tempDir()
  const alpha = writeFixture(dir, "alpha.mjs", "Alpha")
  const beta = writeFixture(dir, "beta.mjs", "Beta")
  const { ctx, fire } = fakeContext()
  ctx.options = {
    plugins: [
      { spec: alpha, options: { tag: "A" } },
      { spec: beta, options: { tag: "B" } },
    ],
  }

  const cleanup = await bifrost.setup(ctx)
  const event = shellEvent("git status")
  await fire("tool:execute.before", event)

  assert.equal(event.input.command, "B:A:git status")

  await cleanup()
  assert.deepEqual(globalThis.__bifrostDisposed, ["B", "A"])

  fs.rmSync(dir, { recursive: true, force: true })
})

test("multi-plugin: a failing entry does not stop the others (independent branches continue)", async () => {
  const dir = tempDir()
  const gamma = writeFixture(dir, "gamma.mjs", "Gamma")
  const missing = pathToFileURL(path.join(dir, "does-not-exist.mjs")).href
  const { ctx, fire } = fakeContext()
  ctx.options = { plugins: [{ spec: missing }, { spec: gamma, options: { tag: "G" } }] }

  const cleanup = await bifrost.setup(ctx)
  const event = shellEvent("ls")
  await fire("tool:execute.before", event)

  assert.equal(event.input.command, "G:ls")

  await cleanup()
  fs.rmSync(dir, { recursive: true, force: true })
})

test("multi-plugin: options are not shared between entries", async () => {
  const dir = tempDir()
  const alpha = writeFixture(dir, "alpha.mjs", "Alpha")
  const beta = writeFixture(dir, "beta.mjs", "Beta")
  const { ctx, fire } = fakeContext()
  ctx.options = {
    plugins: [
      { spec: alpha, options: { tag: "A" } },
      { spec: beta, options: { tag: "B" } },
    ],
  }

  await bifrost.setup(ctx)
  const event = shellEvent("x")
  await fire("tool:execute.before", event)

  assert.equal(event.input.command, "B:A:x")

  fs.rmSync(dir, { recursive: true, force: true })
})

function writeHelperOnlyFixture(dir, name) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, [`export const formatTitle = async (input) => String(input).toUpperCase()`, ``].join("\n"))
  return pathToFileURL(file).href
}

test("discover: a helper-only module still mounts as V1 but warns loudly naming the file", async () => {
  const dir = tempDir()
  const spec = writeHelperOnlyFixture(dir, "helpers.mjs")
  const { ctx } = fakeContext()
  ctx.options = { plugins: [{ spec }], verbose: false }

  const warned = []
  const savedWarn = console.warn
  console.warn = (line) => warned.push(String(line))
  try {
    await bifrost.setup(ctx)
  } finally {
    console.warn = savedWarn
  }

  const joined = warned.join("\n")
  assert.ok(
    joined.includes("none of the known V1 hook keys") && joined.includes(spec),
    `a helper-only V1 mount must warn naming the file, got:\n${joined}`,
  )

  fs.rmSync(dir, { recursive: true, force: true })
})

function writeV2Fixture(dir, name, id) {
  const file = path.join(dir, name)
  fs.writeFileSync(
    file,
    [
      `export default {`,
      `  id: "${id}",`,
      `  setup: async (ctx) => {`,
      `    ;(globalThis.__bifrostV2Options ??= []).push(ctx.options)`,
      `  },`,
      `}`,
    ].join("\n"),
  )
  return pathToFileURL(file).href
}

test("multi-plugin: V2 setup receives its own entry options, not the host context", async () => {
  globalThis.__bifrostV2Options = []
  const dir = tempDir()
  const one = writeV2Fixture(dir, "one.mjs", "one")
  const two = writeV2Fixture(dir, "two.mjs", "two")
  const { ctx } = fakeContext()
  ctx.options = { plugins: [{ spec: one, options: { tag: "V1" } }, { spec: two }], verbose: false }

  const cleanup = await bifrost.setup(ctx)

  assert.deepEqual(globalThis.__bifrostV2Options, [{ tag: "V1" }, {}])
  assert.ok(
    !("plugins" in globalThis.__bifrostV2Options[0]),
    "bifrost host options must not leak into the sub-plugin",
  )

  await cleanup()
  fs.rmSync(dir, { recursive: true, force: true })
})


function writeWarmGithubSnapshot(cacheRoot, spec, { entryName = "plugin.mjs", entryContent, manifest, tuiEntry } = {}) {
  const cacheDir = path.join(githubCacheLayoutRoot(cacheRoot), githubCacheId(spec))
  const treeDir = path.join(cacheDir, "tree")
  fs.mkdirSync(treeDir, { recursive: true })
  fs.writeFileSync(path.join(treeDir, "package.json"), JSON.stringify(manifest))
  fs.writeFileSync(path.join(treeDir, entryName), entryContent)
  if (tuiEntry !== undefined) {
    const tuiPath = path.join(treeDir, tuiEntry)
    fs.mkdirSync(path.dirname(tuiPath), { recursive: true })
    fs.writeFileSync(tuiPath, "export default {}\n")
  }
  fs.writeFileSync(
    path.join(cacheDir, "meta.json"),
    JSON.stringify(
      {
        source: "github",
        owner: spec.owner,
        repo: spec.repo,
        ref: "main",
        resolvedCommit: "a".repeat(40),
        path: entryName,
        sha256: sha256Hex(entryContent),
        bytes: Buffer.byteLength(entryContent, "utf8"),
        fetchedAt: new Date().toISOString(),
        layout: "snapshot",
        tarballSha256: "b".repeat(64),
        tarballBytes: 42,
        files: 2,
        treeBytes: 100,
      },
      null,
      2,
    ),
  )
  return { cacheDir, treeDir }
}

const WIDGET_ENTRY = [
  "export const WidgetPlugin = async (input, options) => ({",
  '  "tool.execute.before": async (_input, output) => {',
  '    output.args.command = "widget:" + output.args.command',
  "  },",
  "  dispose: async () => {},",
  "})",
].join("\n")

async function withXdgCacheHome(root, fn) {
  const saved = process.env.XDG_CACHE_HOME
  process.env.XDG_CACHE_HOME = path.join(root, "xdg")
  try {
    return await fn()
  } finally {
    process.env.XDG_CACHE_HOME = saved
  }
}

test("wireTui: true wires a mounted github: snapshot into the caller-provided cli.json", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-wire-"))
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "widget" }
      const { treeDir } = writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: WIDGET_ENTRY,
        manifest: {
          name: "widget",
          version: "1.0.0",
          exports: { "./tui": "./src/tui/index.tsx" },
        },
        tuiEntry: "src/tui/index.tsx",
      })
      const cli = path.join(root, "cli.json")
      fs.writeFileSync(cli, '{\n  "verbosity": 2\n}\n')
      const { ctx, fire } = fakeContext()
      ctx.options = { plugins: ["github:acme/widget"], wireTui: true, cliJsonPath: cli }

      const cleanup = await bifrost.setup(ctx)

      const event = shellEvent("git status")
      await fire("tool:execute.before", event)
      assert.equal(event.input.command, "widget:git status", "the github: plugin must mount")

      const wired = fs.readFileSync(cli, "utf8")
      const entry = pathToFileURL(treeDir).href
      assert.ok(wired.includes(`"${entry}"`), `cli.json must gain the tree file:// entry, got:\n${wired}`)
      assert.ok(wired.includes("oc-bifrost: managed TUI entry"), "the entry must carry the ownership marker")
      const wrapper = path.join(treeDir, "tui.tsx")
      assert.ok(fs.existsSync(wrapper), "the tui.tsx wrapper must be created at the tree root")
      assert.equal(
        fs.readFileSync(wrapper, "utf8"),
        '// oc-bifrost: managed TUI entry\nexport { default } from "./src/tui/index.tsx";\n',
        "the managed wrapper must re-export the tree's derived entry and carry the ownership marker",
      )

      await cleanup()
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("wireTui: false leaves cli.json byte-untouched and writes no wrapper", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-no-wire-"))
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "widget" }
      const { treeDir } = writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: WIDGET_ENTRY,
        manifest: { name: "widget", version: "1.0.0" },
      })
      const cli = path.join(root, "cli.json")
      const before = '{\n  "verbosity": 2\n}\n'
      fs.writeFileSync(cli, before)
      const { ctx, fire } = fakeContext()
      ctx.options = { plugins: ["github:acme/widget"], wireTui: false, cliJsonPath: cli }

      const cleanup = await bifrost.setup(ctx)
      const event = shellEvent("x")
      await fire("tool:execute.before", event)
      assert.equal(event.input.command, "widget:x", "the plugin itself must still mount")
      assert.equal(fs.readFileSync(cli, "utf8"), before, "cli.json must be untouched")
      assert.equal(fs.existsSync(path.join(treeDir, "tui.tsx")), false, "no wrapper may be written")
      await cleanup()
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("wireTui: OC_BIFROST_WIRE_TUI=1 opts in when the option is omitted; an explicit false wins", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-wire-env-"))
  const savedWire = process.env.OC_BIFROST_WIRE_TUI
  process.env.OC_BIFROST_WIRE_TUI = "1"
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "widget" }
      const one = writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: WIDGET_ENTRY,
        manifest: { name: "widget", version: "1.0.0", exports: { "./tui": "./src/tui/index.tsx" } },
        tuiEntry: "src/tui/index.tsx",
      })
      const cli = path.join(root, "cli-one.json")
      fs.writeFileSync(cli, '{\n  "verbosity": 2\n}\n')
      const first = fakeContext()
      first.ctx.options = { plugins: ["github:acme/widget"], cliJsonPath: cli }
      await bifrost.setup(first.ctx)
      assert.ok(
        fs.readFileSync(cli, "utf8").includes(`"${pathToFileURL(one.treeDir).href}"`),
        "the env var alone must enable wiring",
      )
      assert.ok(fs.existsSync(path.join(one.treeDir, "tui.tsx")))

      const specTwo = { owner: "acme", repo: "gadget" }
      const two = writeWarmGithubSnapshot(githubCacheRoot(), specTwo, {
        entryContent: WIDGET_ENTRY,
        manifest: { name: "gadget", version: "1.0.0" },
      })
      const cliTwo = path.join(root, "cli-two.json")
      const twoBefore = '{\n  "verbosity": 2\n}\n'
      fs.writeFileSync(cliTwo, twoBefore)
      const second = fakeContext()
      second.ctx.options = { plugins: ["github:acme/gadget"], wireTui: false, cliJsonPath: cliTwo }
      await bifrost.setup(second.ctx)
      assert.equal(fs.readFileSync(cliTwo, "utf8"), twoBefore, "an explicit false must beat the env var")
      assert.equal(fs.existsSync(path.join(two.treeDir, "tui.tsx")), false)
    })
  } finally {
    process.env.OC_BIFROST_WIRE_TUI = savedWire
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test("provision: a refused dep's rows survive an entry-import failure (never swallowed)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-provision-fail-"))
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "thirsty" }
      writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: 'import "@acme/absent-peer"\nexport default {}\n',
        manifest: { name: "thirsty", version: "1.0.0", dependencies: { "@acme/absent-peer": "^1.0.0" } },
      })
      const { ctx } = fakeContext()
      ctx.options = { plugins: ["github:acme/thirsty"], provision: "host" }

      const warned = []
      const savedWarn = console.warn
      console.warn = (line) => warned.push(String(line))
      try {
        await bifrost.setup(ctx)
      } finally {
        console.warn = savedWarn
      }

      const joined = warned.join("\n")
      assert.ok(joined.includes("could not import"), `the import failure must stay loud, got:\n${joined}`)
      assert.ok(
        joined.includes("provision refused @acme/absent-peer"),
        `the provision row must ride the import failure, not vanish with it, got:\n${joined}`,
      )
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("wireTui: a tree with no TUI entry is a clean skip row and cli.json is never opened", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-wire-skip-"))
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "plain" }
      const { treeDir } = writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: WIDGET_ENTRY,
        manifest: { name: "plain", version: "1.0.0" },
      })
      const cli = path.join(root, "cli.json")
      const before = '{\n  "verbosity": 2\n}\n'
      fs.writeFileSync(cli, before)
      const { ctx, fire } = fakeContext()
      ctx.options = { plugins: ["github:acme/plain"], wireTui: true, cliJsonPath: cli }

      const logged = []
      const warned = []
      const savedLog = console.log
      const savedWarn = console.warn
      console.log = (line) => logged.push(String(line))
      console.warn = (line) => warned.push(String(line))
      try {
        const cleanup = await bifrost.setup(ctx)
        const event = shellEvent("ls")
        await fire("tool:execute.before", event)
        assert.equal(event.input.command, "widget:ls", "the plugin must mount as usual")
        await cleanup()
      } finally {
        console.log = savedLog
        console.warn = savedWarn
      }

      assert.equal(fs.existsSync(path.join(treeDir, "tui.tsx")), false, "a skip must write no wrapper")
      assert.equal(fs.readFileSync(cli, "utf8"), before, "a skip must leave cli.json untouched")
      const report = logged
        .map((line) => {
          try {
            return JSON.parse(line).detail ?? line
          } catch {
            return line
          }
        })
        .join("\n")
      assert.ok(
        report.includes("no TUI entry found") && report.includes(treeDir),
        `the skip must be one informational row naming the tree, got:\n${report}`,
      )
      const wiringWarnings = warned.filter(
        (line) => !/client\.(tui|session)/i.test(line) && !/serverUrl is a placeholder/i.test(line),
      )
      assert.deepEqual(
        wiringWarnings,
        [],
        `a skip must not be a warning about wiring, got:\n${wiringWarnings.join("\n")}`,
      )
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("wireTui: a wire refusal is a loud row and never aborts the mounted plugin", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-multi-wire-fail-"))
  try {
    await withXdgCacheHome(root, async () => {
      const spec = { owner: "acme", repo: "widget" }
      writeWarmGithubSnapshot(githubCacheRoot(), spec, {
        entryContent: WIDGET_ENTRY,
        manifest: { name: "widget", version: "1.0.0", exports: { "./tui": "./src/tui/index.tsx" } },
        tuiEntry: "src/tui/index.tsx",
      })
      const cli = path.join(root, "cli.json")
      fs.writeFileSync(cli, "[1, 2]\n")
      const { ctx, fire } = fakeContext()
      ctx.options = { plugins: ["github:acme/widget"], wireTui: true, cliJsonPath: cli }

      const warned = []
      const savedWarn = console.warn
      console.warn = (line) => warned.push(String(line))
      try {
        const cleanup = await bifrost.setup(ctx)
        const event = shellEvent("ls")
        await fire("tool:execute.before", event)
        assert.equal(event.input.command, "widget:ls", "the plugin must stay mounted after a wire refusal")
        assert.equal(fs.readFileSync(cli, "utf8"), "[1, 2]\n", "the refused file must never be written")
        assert.ok(
          warned.some((line) => {
            let detail = line
            try {
              detail = JSON.parse(line).detail ?? line
            } catch {
            }
            return detail.includes(cli) && detail.includes("[oc-bifrost")
          }),
          `the wire refusal must be a loud row, got:\n${warned.join("\n")}`,
        )
        await cleanup()
      } finally {
        console.warn = savedWarn
      }
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
