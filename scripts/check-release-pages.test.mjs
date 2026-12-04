import test from "node:test"
import assert from "node:assert/strict"

import { evaluate, render, renderFailure, productFromTag, fetchReleases } from "./check-release-pages.mjs"

const page = (tag, name, assets = [], extra = {}) => ({
  tag_name: tag,
  name,
  draft: false,
  published_at: "2026-12-03T20:30:53Z",
  assets: assets.map((asset) => ({ name: asset })),
  ...extra,
})

test("one rolling page with the stable asset passes", () => {
  const result = evaluate([page("oc-phone-link-latest", "oc-phone-link", ["oc-phone-link.apk"])])
  assert.deepEqual(result.violations, [])
  assert.match(render(result), /^release-pages: 1 product\(s\), 1 published page\(s\): ok$/m)
  assert.match(render(result), /^release-pages: ok$/m)
})

test("product is read from a rolling, versioned or v-version tag", () => {
  assert.equal(productFromTag("oc-phone-link-latest"), "oc-phone-link")
  assert.equal(productFromTag("oc-phone-link@2.4.1"), "oc-phone-link")
  assert.equal(productFromTag("oc-phone-link-v2.4.1"), "oc-phone-link")
  assert.equal(productFromTag("@nathwn12/oc-bifrost@1.6.10"), "@nathwn12/oc-bifrost")
})

test("a versioned page names the product, page and tag", () => {
  const result = evaluate([
    page("oc-phone-link@2.4.1", "oc-phone-link@2.4.1", ["oc-phone-link.apk"]),
    page("oc-phone-link-latest", "oc-phone-link", ["oc-phone-link.apk"]),
  ])
  const lines = render(result).split("\n")
  assert.equal(result.violations.length, 2)
  assert.ok(lines.includes('release-pages: FAIL product oc-phone-link: 2 published release pages (tag oc-phone-link@2.4.1, tag oc-phone-link-latest); one page is allowed, tagged oc-phone-link-latest'))
  assert.ok(lines.includes('release-pages: FAIL product oc-phone-link, page "oc-phone-link@2.4.1", tag oc-phone-link@2.4.1: tag is not oc-phone-link-latest'))
})

test("a versioned page alone fails on its tag", () => {
  const result = evaluate([page("oc-phone-link@2.4.1", "oc-phone-link@2.4.1", ["oc-phone-link.apk"])])
  assert.deepEqual(result.violations, ['product oc-phone-link, page "oc-phone-link@2.4.1", tag oc-phone-link@2.4.1: tag is not oc-phone-link-latest'])
})

test("a rolling page without the stable asset fails", () => {
  const result = evaluate([page("oc-phone-link-latest", "oc-phone-link", ["oc-phone-link-2.4.1.apk"])])
  assert.deepEqual(result.violations, [
    'product oc-phone-link, page "oc-phone-link", tag oc-phone-link-latest: no asset named oc-phone-link.apk (assets: oc-phone-link-2.4.1.apk)',
  ])
})

test("draft pages are not published pages", () => {
  const result = evaluate([page("oc-phone-link@2.4.1", "draft", [], { draft: true })])
  assert.equal(result.groups.size, 0)
  assert.deepEqual(result.violations, [])
})

test("evaluation fails closed on a non-list response", () => {
  assert.throws(() => evaluate({ message: "not a list" }), /no releases array/)
})

test("fetch uses the workflow token and the repository endpoint", async () => {
  let seen
  const releases = await fetchReleases({
    getToken: () => "test-token",
    fetchImpl: async (url, init) => {
      seen = { url, init }
      return { ok: true, json: async () => [] }
    },
  })
  assert.deepEqual(releases, [])
  assert.equal(seen.init.headers.Authorization, "Bearer test-token")
  assert.match(seen.url, /^https:\/\/api\.github\.com\/repos\/nathwn12\/oc-collections\/releases\?per_page=100&page=1$/)
})

test("fetch fails closed on an API error, an unreachable API and a bad payload", async () => {
  await assert.rejects(
    () => fetchReleases({ fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ message: "API rate limit exceeded" }) }) }),
    /HTTP 403: API rate limit exceeded/,
  )
  await assert.rejects(
    () => fetchReleases({ fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND") } }),
    /GitHub API unreachable/,
  )
  await assert.rejects(
    () => fetchReleases({ fetchImpl: async () => ({ ok: true, json: async () => ({ message: "nope" }) }) }),
    /not a list of releases/,
  )
})

test("fail-closed output says the pages are unverified", () => {
  const output = renderFailure(new Error("GitHub API unreachable at endpoint"))
  assert.match(output, /cannot check published release pages: GitHub API unreachable at endpoint/)
  assert.match(output, /fail closed: the repository's release pages are unverified/)
})
