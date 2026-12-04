#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import path from "node:path"
import process from "node:process"

const REPOSITORY = process.env.GITHUB_REPOSITORY || "nathwn12/oc-collections"
const API_ROOT = "https://api.github.com"
const PER_PAGE = 100
const MAX_PAGES = 10
const TIMEOUT_MS = 15_000

export function productFromTag(tag) {
  const value = String(tag ?? "")
  if (value.endsWith("-latest")) return value.slice(0, -"-latest".length)
  const at = value.lastIndexOf("@")
  if (at > 0) return value.slice(0, at)
  const versioned = /^(.+)-v?\d+\.\d+\.\d+$/.exec(value)
  return versioned ? versioned[1] : value
}

export function expectedAsset(product) {
  return `${product}.apk`
}

export function evaluate(releases) {
  if (!Array.isArray(releases)) throw new Error("GitHub API returned no releases array")
  const groups = new Map()
  for (const release of releases) {
    if (!release || release.draft === true || typeof release.published_at !== "string") continue
    const tag = typeof release.tag_name === "string" ? release.tag_name : ""
    const product = productFromTag(tag)
    const name = typeof release.name === "string" && release.name ? release.name : tag
    const assets = Array.isArray(release.assets)
      ? release.assets.map((asset) => (asset && typeof asset.name === "string" ? asset.name : "")).filter(Boolean)
      : []
    if (!groups.has(product)) groups.set(product, [])
    groups.get(product).push({ name, tag, assets })
  }
  const violations = []
  for (const [product, pages] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const rollingTag = `${product}-latest`
    if (pages.length !== 1) {
      violations.push(
        `product ${product}: ${pages.length} published release pages (${pages.map((page) => `tag ${page.tag || "(no tag)"}`).join(", ")}); one page is allowed, tagged ${rollingTag}`,
      )
    }
    for (const page of pages) {
      const label = `product ${product}, page "${page.name}", tag ${page.tag || "(no tag)"}`
      if (page.tag !== rollingTag) {
        violations.push(`${label}: tag is not ${rollingTag}`)
        continue
      }
      const asset = expectedAsset(product)
      if (!page.assets.includes(asset)) {
        violations.push(
          `${label}: no asset named ${asset}${page.assets.length ? ` (assets: ${page.assets.join(", ")})` : ""}`,
        )
      }
    }
  }
  return { groups, violations }
}

export function render(result) {
  const lines = []
  if (result.violations.length === 0) {
    let pages = 0
    for (const list of result.groups.values()) pages += list.length
    lines.push(`release-pages: ${result.groups.size} product(s), ${pages} published page(s): ok`)
    for (const [product, list] of [...result.groups].sort(([a], [b]) => a.localeCompare(b))) {
      for (const page of list) {
        lines.push(`release-pages:   ${product}: page "${page.name}", tag ${page.tag}, asset ${expectedAsset(product)}`)
      }
    }
    lines.push("release-pages: ok")
  } else {
    for (const violation of result.violations) lines.push(`release-pages: FAIL ${violation}`)
    lines.push(`release-pages: FAIL ${result.violations.length} violation(s)`)
  }
  return lines.join("\n")
}

export function renderFailure(error) {
  return [
    `release-pages: FAIL cannot check published release pages: ${error.message}`,
    "release-pages: FAIL fail closed: the repository's release pages are unverified",
  ].join("\n")
}

function workflowToken() {
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = process.env[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return null
}

export async function fetchReleases(options = {}) {
  const {
    repository = REPOSITORY,
    getToken = workflowToken,
    fetchImpl = globalThis.fetch,
    timeoutMs = TIMEOUT_MS,
    maxPages = MAX_PAGES,
  } = options
  const endpoint = `${API_ROOT}/repos/${repository}/releases`
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "oc-collections-release-page-check",
    "X-GitHub-Api-Version": "2022-11-28",
  }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  const releases = []
  for (let page = 1; page <= maxPages; page++) {
    let response
    try {
      response = await fetchImpl(`${endpoint}?per_page=${PER_PAGE}&page=${page}`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new Error(`GitHub API unreachable at ${endpoint}: ${error.message}`)
    }
    if (!response.ok) {
      let detail = ""
      try {
        const body = await response.json()
        detail = body && typeof body.message === "string" ? `: ${body.message}` : ""
      } catch {}
      throw new Error(`GitHub API GET ${endpoint} returned HTTP ${response.status}${detail}`)
    }
    let data
    try {
      data = await response.json()
    } catch (error) {
      throw new Error(`GitHub API response at ${endpoint} is not JSON: ${error.message}`)
    }
    if (!Array.isArray(data)) throw new Error(`GitHub API response at ${endpoint} is not a list of releases`)
    releases.push(...data)
    if (data.length < PER_PAGE) return releases
  }
  throw new Error(`GitHub API returned more than ${maxPages * PER_PAGE} releases at ${endpoint}`)
}

export async function main(options = {}) {
  try {
    const releases = await fetchReleases(options)
    const result = evaluate(releases)
    console.log(render(result))
    if (result.violations.length > 0) process.exitCode = 1
    return result
  } catch (error) {
    console.error(renderFailure(error))
    process.exitCode = 1
    return null
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ""
if (invokedPath === fileURLToPath(import.meta.url)) await main()
