import { test } from "node:test"
import assert from "node:assert/strict"
import { discover } from "../dist/discover.js"

test("discover: V1 default factory export", () => {
  const result = discover({ default: async () => ({}) }, "./legacy/thing.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.id, "thing")
})

test("discover: V1 named Plugin export", () => {
  const factory = async () => ({})
  const result = discover({ RtkOpenCodePlugin: factory }, "rtk.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.factory, factory)
})

test("discover: V1 named export is discovered by SHAPE when the name has no Plugin suffix", () => {
  const factory = async () => ({ "experimental.chat.system.transform": async () => {} })
  const result = discover({ SystemPromptLogger: factory }, "index.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.id, "SystemPromptLogger")
  assert.equal(result.factory, factory)
  assert.match(result.note, /by shape/)
})

test("discover: another suffixless V1 factory (DirenvLoader-shaped) is discovered by shape", () => {
  const factory = async () => ({ event: async () => {} })
  const result = discover({ DirenvLoader: factory }, "src/index.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.id, "DirenvLoader")
  assert.equal(result.factory, factory)
})

test("discover: a plugin-named export still wins over an earlier helper function", () => {
  const plugin = async () => ({})
  const helper = async () => {}
  const result = discover({ helper, MySpecialPlugin: plugin }, "special.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.factory, plugin)
})

test("discover: a suffixless helper-only module is still refused when no export is a factory", () => {
  const result = discover({ SystemPromptLogger: { init: true } }, "not-a-plugin.ts")
  assert.equal(result.kind, "unknown")
  assert.match(result.reason, /no V1 factory/)
})

test("discover: V1 module server export", () => {
  const server = async () => ({})
  const result = discover({ id: "legacy.mod", server }, "mod.ts")
  assert.equal(result.kind, "v1")
  assert.equal(result.id, "legacy.mod")
})

test("discover: V2 definition is recognised", () => {
  const result = discover({ default: { id: "modern", setup: () => {} } }, "modern.ts")
  assert.equal(result.kind, "v2")
  assert.equal(result.id, "modern")
})

test("discover: a dual-export file mounts its V2 default and leaves the V1 named export alone", () => {
  const v1 = async () => ({})
  const result = discover(
    { SuperpowersPlugin: v1, default: { id: "superpowers", setup: () => {} } },
    "superpowers.ts",
  )
  assert.equal(result.kind, "v2")
  assert.equal(result.id, "superpowers")
})

test("discover: unknown module is reported, never guessed", () => {
  const result = discover({ somethingElse: 1 }, "nope.ts")
  assert.equal(result.kind, "unknown")
})

test("discover: effect-only V2 definition is refused, not classified as mountable V2", () => {
  const result = discover({ default: { id: "fx", effect: () => {} } }, "fx.ts")
  assert.equal(result.kind, "unknown")
  assert.match(result.reason, /Effect-native/)
  assert.match(result.reason, /directly by the host/)
})

test("discover: a V2 definition with both setup and effect still mounts via setup", () => {
  const result = discover({ default: { id: "both", setup: () => {}, effect: () => {} } }, "both.ts")
  assert.equal(result.kind, "v2")
  assert.equal(result.id, "both")
})
