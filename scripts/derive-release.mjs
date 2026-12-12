#!/usr/bin/env node
/**
 * Derive the version a release run must produce.
 *
 * The release lane takes no version from a human. One release unit is one
 * package (`--package <name>`); the base is the highest `<name>@X.Y.Z` tag for
 * that package, and with no tag the base is the package's manifest version and
 * the derivation says so. The commit range is `<base>..HEAD`, scoped to the
 * paths that package owns:
 *
 *   git log --no-merges -z --format='%H%x09%s%x09%b' <base>..HEAD -- <dir> bun.lock
 *
 * `-z` terminates each record with NUL so a multi-line body cannot be confused
 * with the next commit; the format string is otherwise the one the lane names.
 *
 * Invariant: a package's range holds the commits that changed a path the
 * package owns, and no others. It owns its own directory, plus the root
 * lockfile — the lockfile counts only for a commit that changes that package's
 * version cell in it, which is what `readOwnedCommits` decides. These packages
 * version independently on one shared release branch, so an unscoped
 * `base..HEAD` would derive six versions from one commit: a commit outside a
 * package's paths cannot derive a version for it, and a package with no commit
 * in its paths derives nothing and is skipped.
 *
 * Level, highest wins: major on `!` or `BREAKING CHANGE`; else minor on `feat`;
 * else patch on `fix`/`perf`/`docs`. A docs commit counts only when it lands in
 * a path the package owns: root docs touch no package and release nothing.
 * A 0.x base bumps the minor instead of the major.
 *
 * Refusals (each names what to change):
 *   EMPTY_RANGE        no commit since the base
 *   NO_RELEASABLE      every commit has a non-releasable type
 *   NON_CONVENTIONAL   subjects that are not `type(scope)!: description`, or
 *                      name a type this lane does not know (listed verbatim)
 *   CHANGELOG_EMPTY    `## [Unreleased]` in the package changelog is empty and
 *                      there is no section for the derived version
 *   MANIFEST_MISMATCH  the derived version is not the package manifest version
 *
 * `release:` is an ignored type, not an unknown one: this repository wrote
 * `release: <package> <version>` commits before the derivation existed, and
 * they stay in a package's range until its next tag. Any other unknown type is
 * still refused, because a typo such as `feats:` would ship as no change.
 *
 * Modes:
 *   --package <name>              derive and enforce every refusal (release gate)
 *   --package <name> --prepare    the release lane will close the changelog and
 *                                 write the manifest and lockfile in the
 *                                 runner (the root index is static), so
 *                                 CHANGELOG_EMPTY and MANIFEST_MISMATCH
 *                                 become notes, never refusals
 *   --package <name> --dry-run    print the derivation, list refusals as
 *                                 "would refuse", exit 0
 *   --package <name> --json       the same result as one JSON object
 *   --all                         every releasable package with a derived
 *                                 version, in the allowlist order; the push
 *                                 lane's plan, so it implies --prepare
 *   --all --json                  `{ packages: [...], skipped: [...] }`
 *   --package <name> --version <v> --write-cells
 *                                 write <v> into the package manifest and the
 *                                 lockfile cell (runner only; the root index
 *                                 stays static; the caller restores them,
 *                                 never commits)
 *   --package <name> --version <v> --assert-cells
 *                                 assert the package manifest and the lockfile
 *                                 cell carry <v> and the root index cell is
 *                                 static (no version literal)
 *   --tag-exists <tag>            exit 0 when the local tag exists, 1 when it
 *                                 does not (the release lane's never-retag guard)
 *   --check                       run the offline fixtures
 *
 * `--all` is the batch lane's plan: it reports each package's own refusals but
 * exits 0, because one package refusing must not stop the others. The per
 * package gate is the same command without `--all`.
 *
 * Output for the workflow: with GITHUB_OUTPUT set, `name`, `version`, `tag`,
 * `base` and `level` are appended there (`--all` instead writes `matrix` and
 * `count`).
 *
 * Failures set process.exitCode and return; a forced exit can truncate the
 * lines still queued when CI pipes them.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { ROOT } from "./workspace-plan.mjs"
import { ALLOWED, compareVersions, parseTag, resolvePackage } from "./release-target.mjs"

// Conventional types this lane understands. A type outside this table is
// refused rather than ignored: `feats: ...` is a typo for a minor bump, and
// silence would ship it as no change at all.
const TYPES = {
  feat: "minor",
  fix: "patch",
  perf: "patch",
  // Docs count only inside a package's owned path; root docs own no package.
  docs: "patch",
  chore: "ignore",
  ci: "ignore",
  build: "ignore",
  refactor: "ignore",
  style: "ignore",
  test: "ignore",
  revert: "ignore",
  // Housekeeping commits this repo already wrote before the derivation
  // existed (`release: janua 0.1.2 and oc-talk 0.1.2`). Ignored, not unknown:
  // they are still inside a package's tag range until its next release.
  release: "ignore",
}

const LEVEL_RANK = { patch: 1, minor: 2, major: 3 }
const SUBJECT_RE = /^([a-z]+)(?:\(([^()]*)\))?(!)?: (.+)$/
// Git writes its own revert subject as `Revert "<original subject>"`, which is
// not `type(scope): description`. The spec's own type for the same intent is
// `revert: <original subject>`, so the shape is accepted here - and ONLY when
// the quoted original is itself a known conventional subject. `Revert the diff
// change` and `Revert "Fixed the thing"` stay refusals: a revert is exempt from
// the shape only because it names a commit that was not.
const GIT_REVERT_RE = /^Revert "(.+)"$/
// Non-null so `---` and `-1` cannot pass as a version; leading zeros are not
// semver and would produce a tag npm rejects.
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function git(args, root = ROOT) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" })
  if (result.error) throw new Error(`could not run git: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} exited ${result.status}: ${(result.stderr ?? "").trim()}`)
  }
  return result.stdout
}

// The root lockfile is the one path outside a package directory that can carry
// a package's version, so it is the one extra pathspec a package's range names.
const LOCKFILE = "bun.lock"

function refusal(code, message) {
  return { code, message }
}

/** The highest `<name>@X.Y.Z` tag for one package, or null when it has none. */
export function highestTag(tags, name) {
  let best = null
  for (const tag of tags) {
    let parsed
    try {
      parsed = parseTag(tag)
    } catch {
      continue // `archive/...` and the repository's own `v<version>` tags
    }
    if (parsed.name !== name) continue
    if (!VERSION_RE.test(parsed.version)) continue
    if (best === null || compareVersions(parsed.version, best.version) > 0) best = { tag, version: parsed.version }
  }
  return best
}

/** Read the tags git knows about in `root`, local and nothing else. */
export function readTags(root = ROOT) {
  return git(["tag", "--list"], root).split(/\r?\n/).filter(Boolean)
}

/** Exact membership: a prefix or a similar tag is never a match. */
export function hasTag(tags, tag) {
  return tags.includes(tag)
}

/** Commits in `<base>..HEAD` that touched `paths`, or all of HEAD when there is
 *  no base commit. With no `paths` the range is the whole repository. */
export function readCommits(baseRef, paths = null, root = ROOT) {
  const range = baseRef ? `${baseRef}..HEAD` : "HEAD"
  const args = ["log", "--no-merges", "-z", "--format=%H%x09%s%x09%b", range]
  if (paths && paths.length > 0) args.push("--", ...paths)
  const raw = git(args, root)
  const commits = []
  for (const record of raw.split("\0")) {
    if (!record.trim()) continue
    const [sha, subject = "", ...body] = record.replace(/^\r?\n/, "").split("\t")
    commits.push({ sha: sha.trim(), subject: subject.trim(), body: body.join("\t").trim() })
  }
  return { range, paths: paths ?? [], commits }
}

/**
 * The text of one `workspaces` entry in bun.lock, brace-matched from its key so
 * a brace inside a value cannot end it early. bun.lock is JSONC - bun writes
 * trailing commas - so the cell is read and written as text: re-serialising the
 * whole tree would rewrite 900 lines to move one version.
 */
function workspaceEntry(text, dir) {
  const section = text.indexOf('"workspaces"')
  if (section < 0) return null
  const key = `"${dir}":`
  const at = text.indexOf(key, section)
  if (at < 0) return null
  const open = text.indexOf("{", at + key.length)
  if (open < 0) return null
  let depth = 0
  let inString = false
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === "\\") i += 1
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{") depth += 1
    else if (ch === "}") {
      depth -= 1
      if (depth === 0) return { start: open, end: i + 1, text: text.slice(open, i + 1) }
    }
  }
  return null
}

/** The version cell a bun.lock workspace entry carries, or null when the
 *  lockfile is not there, does not name that directory, or names no version. */
export function lockVersion(text, dir) {
  const entry = workspaceEntry(text, dir)
  if (!entry) return null
  const cell = entry.text.match(/"version"\s*:\s*"([^"]+)"/)
  return cell ? cell[1] : null
}

/**
 * Rewrite one bun.lock workspace entry's version cell, byte-identical
 * everywhere else. A missing entry or cell throws: a lockfile the lane cannot
 * read is a refusal, never a silent skip.
 */
export function setLockVersion(text, dir, version) {
  if (!VERSION_RE.test(String(version))) throw new Error(`"${version}" is not X.Y.Z`)
  const entry = workspaceEntry(text, dir)
  if (!entry) throw new Error(`bun.lock has no workspaces["${dir}"] entry`)
  const cell = entry.text.match(/"version"\s*:\s*"[^"]+"/)
  if (!cell) throw new Error(`bun.lock workspaces["${dir}"] carries no version cell`)
  const updated = entry.text.replace(cell[0], `"version": "${version}"`)
  if (updated === entry.text) return text
  return text.slice(0, entry.start) + updated + text.slice(entry.end)
}

/** The lockfile's version cell for one package directory in one commit, or null
 *  when the commit has no lockfile or no entry for that directory. */
function lockCellVersion(ref, dir, root) {
  let raw
  try {
    raw = git(["show", `${ref}:${LOCKFILE}`], root)
  } catch {
    return null
  }
  try {
    return lockVersion(raw, dir)
  } catch {
    return null
  }
}

/** Did this commit change the package's lockfile cell to an unreleased version?
 *  A lockfile edit elsewhere belongs to nobody, and syncing a stale cell to the
 *  already-released version is not new release intent. */
function lockCellChanged(sha, dir, root, releasedVersion) {
  const version = lockCellVersion(sha, dir, root)
  const changed = version !== lockCellVersion(`${sha}^`, dir, root)
  return changed && (releasedVersion === null || version !== releasedVersion)
}

/**
 * The commits one package owns, newest first. Its own directory is the primary
 * range; a commit that touches only the root lockfile joins it only when that
 * commit changes the package's version cell there. A commit touching no owned
 * path is never in the range, however it is typed: this is what keeps one
 * package's change, docs included, from bumping the other five.
 */
export function readOwnedCommits(baseRef, dir, root = ROOT, releasedVersion = null) {
  const own = readCommits(baseRef, [dir], root)
  const lock = readCommits(baseRef, [LOCKFILE], root)
  const ownShas = new Set(own.commits.map((commit) => commit.sha))
  const lockOnly = new Set()
  for (const commit of lock.commits) {
    if (ownShas.has(commit.sha)) continue
    if (lockCellChanged(commit.sha, dir, root, releasedVersion)) lockOnly.add(commit.sha)
  }
  if (lockOnly.size === 0) return { range: own.range, paths: [dir, LOCKFILE], commits: own.commits }
  // Both sources have commits in this range: read the union in one pass so the
  // rendered order stays git's own, newest first.
  const union = readCommits(baseRef, [dir, LOCKFILE], root)
  const keep = new Set([...ownShas, ...lockOnly])
  return { range: union.range, paths: [dir, LOCKFILE], commits: union.commits.filter((commit) => keep.has(commit.sha)) }
}

/** Classify raw commits into the level they imply, what was ignored, what cannot parse. */
export function classify(commits) {
  const considered = []
  const ignored = []
  const rejected = []
  let level = null
  for (const commit of commits) {
    const subject = String(commit.subject ?? "")
    const body = String(commit.body ?? "")
    // A git revert names a conventional subject it undoes. The revert carries
    // no hop of its own: the hop belongs to the change being reverted, which is
    // in the same range and already counted (or not) on its own merits.
    const gitRevert = GIT_REVERT_RE.exec(subject)
    if (gitRevert) {
      const original = SUBJECT_RE.exec(gitRevert[1])
      if (!original || !(original[1] in TYPES)) {
        rejected.push({ ...commit, reason: `revert of a non-conventional subject ("${gitRevert[1]}")` })
        continue
      }
      ignored.push({
        sha: commit.sha,
        subject,
        type: "revert",
        scope: null,
        breaking: /BREAKING[- ]CHANGE/.test(body),
        level: "ignore",
        reverts: gitRevert[1],
      })
      continue
    }
    const match = SUBJECT_RE.exec(subject)
    if (!match) {
      rejected.push({ ...commit, reason: "not a conventional commit subject (`type(scope)!: description`)" })
      continue
    }
    const [, type, scope, bang] = match
    if (!(type in TYPES)) {
      rejected.push({ ...commit, reason: `unknown conventional type "${type}"` })
      continue
    }
    const breaking = Boolean(bang) || /BREAKING[- ]CHANGE/.test(body)
    const commitLevel = TYPES[type] === "ignore" ? "ignore" : breaking ? "major" : TYPES[type]
    const record = { sha: commit.sha, subject, type, scope: scope ?? null, breaking, level: commitLevel }
    if (commitLevel === "ignore") {
      ignored.push(record)
      continue
    }
    considered.push(record)
    if (level === null || LEVEL_RANK[commitLevel] > LEVEL_RANK[level]) level = commitLevel
  }
  return { level, considered, ignored, rejected }
}

/** Apply one level to a base version. A 0.x base bumps the minor, not the major. */
export function bumpVersion(base, level) {
  const match = VERSION_RE.exec(base)
  if (!match) throw new Error(`base version "${base}" is not X.Y.Z`)
  const [major, minor, patch] = match.slice(1).map(Number)
  if (level === "major") return major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`
  if (level === "minor") return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** What a package changelog says about the derived version. */
export function readChangelog(text, version) {
  const lines = String(text ?? "").split(/\r?\n/)
  let unreleasedAt = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+\[?Unreleased\]?\s*$/i.test(lines[i])) {
      unreleasedAt = i
      break
    }
  }
  let unreleasedEntries = 0
  if (unreleasedAt >= 0) {
    for (let i = unreleasedAt + 1; i < lines.length; i++) {
      const line = lines[i]
      if (/^##\s/.test(line)) break
      if (!line.trim() || /^###/.test(line)) continue
      unreleasedEntries++
    }
  }
  const escaped = typeof version === "string" && version.length > 0 ? version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : null
  const versionSection =
    escaped === null ? false : new RegExp(`^##\\s+\\[?v?${escaped}\\]?(\\s|$)`, "m").test(String(text ?? ""))
  return { unreleased: unreleasedAt >= 0, unreleasedEntries, versionSection }
}

/**
 * The whole decision, pure: no filesystem and no git, so `--check` can drive
 * every branch. `changelog` is `{ path, text }` or null when the package has no
 * changelog file.
 */
export function evaluate(input) {
  const { name, dir, manifestVersion, baseVersion, baseSource, baseRef, range, paths = null, commits, changelog, prepare = false } = input
  const refusals = []
  const notes = []
  const classified = classify(commits)
  const scope = paths && paths.length > 0 ? paths.join(", ") : dir

  if (baseSource === "manifest") {
    notes.push(`no ${name}@X.Y.Z tag exists: base is the manifest version ${baseVersion}`)
  }
  if (classified.rejected.length > 0) {
    refusals.push(
      refusal(
        "NON_CONVENTIONAL",
        `${classified.rejected.length} commit subject(s) cannot be classified: ${classified.rejected
          .map((c) => `"${c.subject}"`)
          .join(", ")}`,
      ),
    )
  }

  let level = classified.level
  let version = null
  if (commits.length === 0) {
    refusals.push(refusal("EMPTY_RANGE", `no commit in ${range} touches ${scope}: nothing to release`))
  } else if (classified.rejected.length === 0 && classified.considered.length === 0) {
    refusals.push(
      refusal(
        "NO_RELEASABLE",
        `every commit in ${range} has a non-releasable type (${[...new Set(classified.ignored.map((c) => c.type))].join(", ")}): nothing to release`,
      ),
    )
  } else if (level !== null) {
    version = bumpVersion(baseVersion, level)
  }

  const changelogState = changelog === null ? null : readChangelog(changelog.text, version)
  // With --prepare the lane itself supplies the changelog close and the
  // version cells in the runner, so a manifest that is behind and a changelog
  // whose [Unreleased] is still empty are facts to report, never blockers.
  const supplied = prepare ? notes : refusals
  if (version !== null) {
    if (!changelog) {
      supplied.push(
        prepare
          ? `no ${dir}/CHANGELOG.md: the release lane has nothing to close`
          : refusal("CHANGELOG_EMPTY", `no ${dir}/CHANGELOG.md: write the changelog entry for ${version} first`),
      )
    } else if (!changelogState.versionSection && changelogState.unreleasedEntries === 0) {
      supplied.push(
        prepare
          ? `${changelog.path} has no entry for ${version}: the release lane closes an empty section`
          : refusal(
              "CHANGELOG_EMPTY",
              `${changelog.path} has no entry under "## [Unreleased]" and no "## [${version}]" section: write the entry before releasing`,
            ),
      )
    }
    if (version !== manifestVersion) {
      supplied.push(
        prepare
          ? `${dir}/package.json carries ${manifestVersion}: the release lane writes ${version} in the runner`
          : refusal(
              "MANIFEST_MISMATCH",
              `derived ${version} != ${dir}/package.json version ${manifestVersion}: set the manifest and the lockfile to ${version} (the root index is static)`,
            ),
      )
    }
  }

  return {
    package: name,
    dir,
    manifestVersion,
    base: { version: baseVersion, source: baseSource, ref: baseRef },
    range,
    paths,
    commits: { total: commits.length, ...classified },
    level,
    version,
    tag: version === null ? null : `${name}@${version}`,
    changelog: changelog === null ? null : { path: changelog.path, ...changelogState },
    notes,
    refusals,
    ok: refusals.length === 0,
  }
}

/** Everything the git-backed path needs, assembled from the working tree.
 *  `root` exists so `--check` can drive this against a throwaway fixture repo. */
export function runDerivation(name, prepare = false, root = ROOT) {
  const target = resolvePackage(name, root)
  const dir = path.relative(root, target.dir).split(path.sep).join("/")
  const tags = readTags(root)
  const best = highestTag(tags, name)
  const baseVersion = best ? best.version : target.version
  const baseSource = best ? "tag" : "manifest"
  const baseRef = best ? best.tag : null
  const { range, paths, commits } = readOwnedCommits(baseRef, dir, root, baseVersion)
  const changelogPath = path.join(target.dir, "CHANGELOG.md")
  const changelog = fs.existsSync(changelogPath)
    ? { path: `${dir}/CHANGELOG.md`, text: fs.readFileSync(changelogPath, "utf8") }
    : null
  return evaluate({
    name,
    dir,
    manifestVersion: target.version,
    baseVersion,
    baseSource,
    baseRef,
    range,
    paths,
    commits,
    changelog,
    prepare,
  })
}

function shortSha(sha) {
  return String(sha ?? "").slice(0, 7)
}

export function render(result) {
  const lines = []
  const baseLabel =
    result.base.source === "tag"
      ? `base tag ${result.base.ref}`
      : `base ${result.base.version} from the manifest (no <package>@X.Y.Z tag)`
  lines.push(`derive: package ${result.package} (${result.dir})`)
  lines.push(`derive: manifest version ${result.manifestVersion}`)
  lines.push(`derive: ${baseLabel}`)
  lines.push(`derive: range ${result.range}: ${result.commits.total} commit(s), merge commits excluded by --no-merges`)
  lines.push(
    `derive: scope ${(result.paths ?? [result.dir]).join(", ")}: a commit outside it cannot bump ${result.package}`,
  )
  for (const note of result.notes) lines.push(`derive: note ${note}`)
  let index = 0
  for (const commit of result.commits.considered) {
    index++
    lines.push(
      `derive:   considered ${String(index).padStart(2)} ${shortSha(commit.sha)} ${commit.level.padEnd(5)} ${commit.subject}`,
    )
  }
  for (const commit of result.commits.ignored) {
    index++
    lines.push(
      `derive:   ignored    ${String(index).padStart(2)} ${shortSha(commit.sha)} ${commit.type.padEnd(5)} ${commit.subject}`,
    )
  }
  for (const commit of result.commits.rejected) {
    index++
    lines.push(`derive:   rejected   ${String(index).padStart(2)} ${shortSha(commit.sha)} ${commit.subject} (${commit.reason})`)
  }
  if (result.level !== null && result.version !== null) {
    lines.push(`derive: level ${result.level}`)
    lines.push(`derive: derived version ${result.version} (${result.level} from ${result.base.version})`)
    lines.push(`derive: tag ${result.tag}`)
  }
  if (result.changelog !== null) {
    const { unreleasedEntries, versionSection } = result.changelog
    lines.push(
      `derive: changelog ${result.changelog.path}: ${unreleasedEntries} entr${unreleasedEntries === 1 ? "y" : "ies"} under [Unreleased]${
        versionSection ? `, section [${result.version}] already present` : ""
      }`,
    )
  }
  for (const item of result.refusals) lines.push(`derive: REFUSED ${item.code}: ${item.message}`)
  if (result.ok) lines.push("derive: ok")
  return lines.join("\n")
}

function emitOutputs(result) {
  const file = process.env.GITHUB_OUTPUT
  if (!file || !result.ok) return
  fs.appendFileSync(file, `name=${result.package}\nversion=${result.version}\ntag=${result.tag}\nbase=${result.base.version}\nlevel=${result.level}\ndir=${result.dir}\n`)
  // One shape for both dispatch modes: the workflow always fans out over a
  // matrix, and a single package is a matrix of one.
  emitMatrix([result])
}

/** The batch matrix the release workflow fans out over. */
function emitMatrix(results) {
  const file = process.env.GITHUB_OUTPUT
  if (!file) return
  const include = results.map((result) => ({
    name: result.package,
    version: result.version,
    tag: result.tag,
    dir: result.dir,
  }))
  fs.appendFileSync(file, `matrix=${JSON.stringify({ include })}\ncount=${include.length}\n`)
}

/** Split a batch derivation into the packages to release and the ones to skip. */
export function selectAll(results) {
  return {
    release: results.filter((result) => result.version !== null),
    skipped: results.filter((result) => result.version === null),
  }
}

/** Derive every releasable package, in the allowlist order. `--all` is the
 *  push lane's plan, so it prepares (the lane writes the cells and closes the
 *  changelog in the runner). Each package derives from its own paths only, so a
 *  commit that touches one package is listed for that package alone. */
export function deriveAll(prepare = true, root = ROOT) {
  return selectAll(ALLOWED.map((name) => runDerivation(name, prepare, root)))
}

export function renderAll({ release, skipped }) {
  const lines = []
  lines.push(
    `all: ${release.length + skipped.length} package(s): ${release.length} with a derived version, ${skipped.length} with none`,
  )
  if (release.length === 0) {
    lines.push("all: nothing to release")
    return lines.join("\n")
  }
  for (const result of release) {
    const codes = result.refusals.map((item) => item.code)
    lines.push(
      `all:   ${result.package} ${result.manifestVersion} -> ${result.version} (${result.level}, base ${result.base.version} from the ${result.base.source}) tag ${result.tag}${
        codes.length > 0 ? ` refused: ${codes.join(", ")}` : ""
      }`,
    )
  }
  for (const result of skipped) {
    const reasons = result.refusals.map((item) => `${item.code}: ${item.message}`).join("; ")
    lines.push(`all:   skipped ${result.package}: ${reasons || "no derivation"}`)
  }
  return lines.join("\n")
}

/**
 * Assert the cells that carry the version, each read from its own file.
 * The root index cell carries none: it is static and must name no literal.
 */
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Set one index table row's version cell (the fourth pipe field) to the
 * static dash. The index carries no version literal - versions live in
 * package.json - so a legacy backticked version is normalised back to the
 * dash, never written. The row's other cells and the file's line endings
 * stay byte-identical; a missing row or an unrecognised cell throws instead
 * of guessing.
 */
export function setIndexCell(text, label) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  const row = new RegExp(`^\\|\\s*${escapeRe(label)}\\s*\\|`)
  const at = lines.findIndex((line) => row.test(line))
  if (at < 0) throw new Error(`README.md has no row for ${label}`)
  const cells = lines[at].split("|")
  if (cells.length < 5) throw new Error(`README.md ${label} row is not a 5-column table row`)
  if (!/^\s*(`[^`]+`|-)\s*$/.test(cells[3])) throw new Error(`README.md ${label} version cell is neither a backticked value nor the static dash`)
  cells[3] = " - "
  lines[at] = cells.join("|")
  return lines.join(eol)
}

/**
 * Write the derived version into the two cells that carry it: the package
 * manifest (the tarball's version) and the lockfile workspace entry. The
 * root index row is static - no version literal - so it is only normalised
 * to the dash if a legacy literal is still there. Idempotent. The release
 * lane runs this in the runner and restores the files afterwards; nothing
 * here is committed.
 */
export function writeCells(name, version) {
  if (!VERSION_RE.test(String(version))) throw new Error(`"${version}" is not X.Y.Z`)
  const target = resolvePackage(name)
  const dir = path.relative(ROOT, target.dir).split(path.sep).join("/")
  const changes = []

  const manifestPath = path.join(target.dir, "package.json")
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  if (manifest.version !== version) {
    manifest.version = version
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
    changes.push(`${dir}/package.json`)
  }

  const readmePath = path.join(ROOT, "README.md")
  const readme = fs.readFileSync(readmePath, "utf8")
  const rewritten = setIndexCell(readme, name.replace(/^@[^/]+\//, ""))
  if (rewritten !== readme) {
    fs.writeFileSync(readmePath, rewritten)
    changes.push("README.md")
  }

  const lockPath = path.join(ROOT, LOCKFILE)
  const lock = fs.readFileSync(lockPath, "utf8")
  const locked = lockVersion(lock, dir)
  if (locked === null) throw new Error(`bun.lock has no workspaces["${dir}"].version cell`)
  if (locked !== version) {
    fs.writeFileSync(lockPath, setLockVersion(lock, dir, version))
    changes.push(LOCKFILE)
  }

  return { name, version, dir, changes }
}

export function assertCells(name, version) {
  const target = resolvePackage(name)
  const dir = path.relative(ROOT, target.dir).split(path.sep).join("/")
  const problems = []
  const cells = []

  cells.push({ cell: "manifest", path: `${dir}/package.json`, value: target.version })
  if (target.version !== version) problems.push(`${dir}/package.json version ${target.version} != ${version}`)

  const label = name.replace(/^@[^/]+\//, "")
  const readmePath = path.join(ROOT, "README.md")
  const row = fs
    .readFileSync(readmePath, "utf8")
    .split(/\r?\n/)
    .find((line) => new RegExp(`^\\|\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`).test(line))
  if (!row) {
    cells.push({ cell: "index", path: "README.md", value: null })
    problems.push(`README.md has no row for ${label}`)
  } else {
    const cell = (row.split("|")[3] ?? "").trim()
    cells.push({ cell: "index", path: "README.md", value: cell })
    const literal = /\d+\.\d+\.\d+/.exec(cell)
    if (literal) problems.push(`README.md ${label} version cell carries a version literal (${literal[0]}); versions live in package.json`)
  }

  const locked = lockVersion(fs.readFileSync(path.join(ROOT, LOCKFILE), "utf8"), dir)
  cells.push({ cell: "lockfile", path: `${LOCKFILE} workspaces["${dir}"].version`, value: locked })
  if (locked !== version) problems.push(`${LOCKFILE} workspaces["${dir}"].version ${locked} != ${version}`)

  return { name, version, cells, problems, ok: problems.length === 0 }
}

// Offline fixtures for every branch: the gate must be able to say no, and it
// must say no for the reason it claims. Each case is pure input plus the verdict.
const FIXTURE_CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- a new thing.\n\n## [1.2.3] - 2026-01-01\n\n### Fixed\n\n- an old thing.\n"
const CLOSED_CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n## [1.3.0] - 2026-11-02\n\n### Added\n\n- a new thing.\n"
const EMPTY_CHANGELOG = "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n### Fixed\n\n- an old thing.\n"

const FIXTURES = [
  {
    name: "major-bang",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "a1", subject: "feat(api)!: drop the v1 shape" }],
    manifestVersion: "2.0.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "major", version: "2.0.0" },
  },
  {
    name: "major-body",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "a2", subject: "feat(api): drop the v1 shape", body: "BREAKING CHANGE: v1 callers must move" }],
    manifestVersion: "2.0.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "major", version: "2.0.0" },
  },
  {
    name: "minor",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [
      { sha: "b1", subject: "feat: add a reader" },
      { sha: "b2", subject: "fix: hold the last byte" },
    ],
    manifestVersion: "1.3.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "minor", version: "1.3.0", considered: 2 },
  },
  {
    name: "patch",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "c1", subject: "fix(pkg): stop losing the tail" }],
    manifestVersion: "1.2.4",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "patch", version: "1.2.4" },
  },
  {
    name: "patch-perf",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "c2", subject: "perf: read in one pass" }],
    manifestVersion: "1.2.4",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "patch", version: "1.2.4" },
  },
  {
    name: "zero-major",
    baseVersion: "0.3.1",
    baseSource: "tag",
    commits: [{ sha: "d1", subject: "feat!: change the reply shape" }],
    manifestVersion: "0.4.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "major", version: "0.4.0" },
  },
  {
    name: "zero-patch",
    baseVersion: "0.3.1",
    baseSource: "tag",
    commits: [{ sha: "d2", subject: "fix: keep the size in force" }],
    manifestVersion: "0.3.2",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "patch", version: "0.3.2" },
  },
  {
    name: "first-release",
    baseVersion: "0.1.0",
    baseSource: "manifest",
    commits: [{ sha: "e1", subject: "feat: first shape" }],
    manifestVersion: "0.2.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "minor", version: "0.2.0", note: "base is the manifest version 0.1.0" },
  },
  {
    name: "docs-counts-and-ignore-lists",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [
      { sha: "f1", subject: "docs: say what the tool does" },
      { sha: "f2", subject: "feat: add a reader" },
      { sha: "f3", subject: "chore: sync the lockfile" },
    ],
    manifestVersion: "1.3.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "minor", version: "1.3.0", considered: 2, ignored: 1 },
  },
  {
    name: "accept-changelog-closed",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "g1", subject: "feat: add a reader" }],
    manifestVersion: "1.3.0",
    changelog: CLOSED_CHANGELOG,
    expect: { ok: true, level: "minor", version: "1.3.0", versionSection: true },
  },
  {
    name: "refuse-empty-range",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [],
    manifestVersion: "1.2.3",
    changelog: EMPTY_CHANGELOG,
    expect: { ok: false, codes: ["EMPTY_RANGE"], version: null },
  },
  {
    name: "refuse-only-chore",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "h2", subject: "chore: sync the lockfile" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NO_RELEASABLE"], version: null, ignored: 1 },
  },
  {
    name: "docs-only-patch",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "h1", subject: "docs(pkg): craft the npm README" }],
    manifestVersion: "1.2.4",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "patch", version: "1.2.4", considered: 1, ignored: 0 },
  },
  {
    name: "refuse-non-conventional",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "i1", subject: "Updated the readme" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"], rejected: 1 },
  },
  {
    name: "refuse-unknown-type",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "i2", subject: "feats: add a reader" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"], rejected: 1 },
  },
  // A revert is a legitimate commit, not a malformed subject. Git writes its
  // own as `Revert "<original subject>"`; the Conventional Commits type for the
  // same intent is `revert: <original subject>`. Both are accepted, and neither
  // carries a hop of its own: the hop belongs to the change being reverted.
  {
    name: "accept-git-revert-of-conventional",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [
      { sha: "v1", subject: "feat: add a reader" },
      { sha: "v2", subject: 'Revert "feat: add a reader"' },
    ],
    manifestVersion: "1.3.0",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: true, level: "minor", version: "1.3.0", considered: 1, ignored: 1, rejected: 0 },
  },
  {
    name: "accept-revert-type",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "v3", subject: "revert: fix(pkg): stop losing the tail" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NO_RELEASABLE"], ignored: 1, rejected: 0 },
  },
  {
    name: "refuse-git-revert-of-unconventional",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "v4", subject: 'Revert "Fixed the thing"' }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"], rejected: 1 },
  },
  {
    name: "refuse-git-revert-without-quotes",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "v5", subject: "Revert the diff change" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"], rejected: 1 },
  },
  {
    name: "refuse-git-revert-of-unknown-type",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "v6", subject: 'Revert "feats: add a reader"' }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"], rejected: 1 },
  },
  {
    name: "refuse-manifest-mismatch",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "j1", subject: "feat: add a reader" }],
    manifestVersion: "1.2.4",
    changelog: FIXTURE_CHANGELOG,
    expect: { ok: false, codes: ["MANIFEST_MISMATCH"], version: "1.3.0" },
  },
  {
    name: "refuse-changelog-empty",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "k1", subject: "feat: add a reader" }],
    manifestVersion: "1.3.0",
    changelog: EMPTY_CHANGELOG,
    expect: { ok: false, codes: ["CHANGELOG_EMPTY"], version: "1.3.0" },
  },
  {
    name: "prepare-supplies-the-cells",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "p1", subject: "feat: add a reader" }],
    manifestVersion: "1.2.3",
    changelog: FIXTURE_CHANGELOG,
    prepare: true,
    expect: { ok: true, version: "1.3.0", note: "the release lane writes 1.3.0 in the runner" },
  },
  {
    name: "prepare-closes-an-empty-changelog",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "p2", subject: "fix: hold the tail" }],
    manifestVersion: "1.2.4",
    changelog: EMPTY_CHANGELOG,
    prepare: true,
    expect: { ok: true, version: "1.2.4", note: "closes an empty section" },
  },
  {
    name: "prepare-still-refuses-a-typo-type",
    baseVersion: "1.2.3",
    baseSource: "tag",
    commits: [{ sha: "p3", subject: "feats: add a reader" }],
    manifestVersion: "1.3.0",
    changelog: FIXTURE_CHANGELOG,
    prepare: true,
    expect: { ok: false, codes: ["NON_CONVENTIONAL"] },
  },
]

export function runFixtures() {
  let passed = 0
  let total = 0
  const failures = []
  for (const fixture of FIXTURES) {
    const result = evaluate({
      name: "@fixture/unit",
      dir: "packages/fixture",
      manifestVersion: fixture.manifestVersion,
      baseVersion: fixture.baseVersion,
      baseSource: fixture.baseSource,
      baseRef: fixture.baseSource === "tag" ? `@fixture/unit@${fixture.baseVersion}` : null,
      range: fixture.baseSource === "tag" ? `@fixture/unit@${fixture.baseVersion}..HEAD` : "HEAD",
      commits: fixture.commits,
      changelog: fixture.changelog === null ? null : { path: "packages/fixture/CHANGELOG.md", text: fixture.changelog },
      prepare: fixture.prepare === true,
    })
    const problems = []
    const expect = fixture.expect
    if (result.ok !== expect.ok) problems.push(`ok=${result.ok}, expected ${expect.ok}`)
    if ("level" in expect && result.level !== expect.level) problems.push(`level=${result.level}, expected ${expect.level}`)
    if ("version" in expect && result.version !== expect.version) {
      problems.push(`version=${result.version}, expected ${expect.version}`)
    }
    if ("considered" in expect && result.commits.considered.length !== expect.considered) {
      problems.push(`considered=${result.commits.considered.length}, expected ${expect.considered}`)
    }
    if ("ignored" in expect && result.commits.ignored.length !== expect.ignored) {
      problems.push(`ignored=${result.commits.ignored.length}, expected ${expect.ignored}`)
    }
    if ("rejected" in expect && result.commits.rejected.length !== expect.rejected) {
      problems.push(`rejected=${result.commits.rejected.length}, expected ${expect.rejected}`)
    }
    if ("versionSection" in expect && result.changelog?.versionSection !== expect.versionSection) {
      problems.push(`versionSection=${result.changelog?.versionSection}, expected ${expect.versionSection}`)
    }
    for (const code of expect.codes ?? []) {
      if (!result.refusals.some((item) => item.code === code)) {
        problems.push(`missing refusal ${code} (got ${result.refusals.map((i) => i.code).join(", ") || "none"})`)
      }
    }
    if (expect.note && !result.notes.some((note) => note.includes(expect.note))) {
      problems.push(`missing note "${expect.note}"`)
    }
    if (problems.length > 0) {
      failures.push({ name: fixture.name, problems })
      console.log(`FAIL ${fixture.name}: ${problems.join("; ")}`)
    } else {
      passed++
      const verdict = expect.ok ? `${fixture.baseVersion} -> ${result.version} (${result.level})` : `refused (${expect.codes.join(", ")})`
      console.log(`PASS ${fixture.name}: ${verdict}`)
    }
  }
  // `--all` is what decides which packages a batch run touches, so its split is
  // a decided fact too: a package with no releasable commit is skipped, never
  // attempted, and a package with a derived version is listed even when its own
  // gate would refuse it.
  const allCase = (commits, options = {}) =>
    evaluate({
      name: "@fixture/unit",
      dir: "packages/fixture",
      manifestVersion: "1.2.3",
      baseVersion: "1.2.3",
      baseSource: "tag",
      baseRef: "@fixture/unit@1.2.3",
      range: "@fixture/unit@1.2.3..HEAD",
      commits,
      changelog: { path: "packages/fixture/CHANGELOG.md", text: FIXTURE_CHANGELOG },
      ...options,
    })
  const ALL_CASES = [
    {
      name: "all-lists-derived-only",
      results: [allCase([{ sha: "m1", subject: "feat: add a reader" }]), allCase([{ sha: "m2", subject: "fix: hold the tail" }]), allCase([])],
      expect: { release: 2, skipped: 1 },
    },
    {
      name: "all-skips-everything",
      results: [allCase([{ sha: "n1", subject: "chore: sync the lockfile" }])],
      expect: { release: 0, skipped: 1 },
    },
    {
      name: "all-prepares-the-cells",
      results: [
        allCase([{ sha: "n2", subject: "feat: add a reader" }], {
          manifestVersion: "1.2.3",
          changelog: { path: "packages/fixture/CHANGELOG.md", text: EMPTY_CHANGELOG },
          prepare: true,
        }),
      ],
      expect: { release: 1, skipped: 0, ok: true },
    },
  ]
  for (const fixture of ALL_CASES) {
    total++
    const split = selectAll(fixture.results)
    const problems = []
    if (split.release.length !== fixture.expect.release) {
      problems.push(`release=${split.release.length}, expected ${fixture.expect.release}`)
    }
    if (split.skipped.length !== fixture.expect.skipped) {
      problems.push(`skipped=${split.skipped.length}, expected ${fixture.expect.skipped}`)
    }
    if ("ok" in fixture.expect && split.release[0]?.ok !== fixture.expect.ok) {
      problems.push(`ok=${split.release[0]?.ok}, expected ${fixture.expect.ok}`)
    }
    if (problems.length > 0) {
      failures.push({ name: fixture.name, problems })
      console.log(`FAIL ${fixture.name}: ${problems.join("; ")}`)
    } else {
      passed++
      console.log(`PASS ${fixture.name}: ${split.release.length} to release, ${split.skipped.length} skipped`)
    }
  }
  // The runner-write step and the never-retag guard are pure functions here, so
  // both can fail offline: a wrong row or a similar tag must never pass.
  const README_FIXTURE = "| janua | MCP | `0.3.1` | x |\n| oc-talk | plugin | `0.1.7` | y |\n"
  const CELL_CASES = [
    {
      name: "cell-normalises-a-legacy-literal-to-the-static-dash",
      label: "janua",
      expect: "| janua | MCP | - | x |\n| oc-talk | plugin | `0.1.7` | y |\n",
    },
    {
      name: "cell-idempotent-on-a-static-dash-row",
      label: "janua",
      text: "| janua | MCP | - | x |\n",
      expect: "| janua | MCP | - | x |\n",
    },
    { name: "cell-refuses-an-unknown-row", label: "nope", throws: true },
    {
      name: "cell-refuses-an-unrecognised-cell",
      label: "janua",
      text: "| janua | MCP | soon | x |\n",
      throws: true,
    },
  ]
  for (const fixture of CELL_CASES) {
    total++
    const problems = []
    let result
    try {
      result = setIndexCell(fixture.text ?? README_FIXTURE, fixture.label)
    } catch (error) {
      if (!fixture.throws) problems.push(`threw: ${error.message}`)
    }
    if (fixture.throws && result !== undefined) problems.push("did not throw")
    if (!fixture.throws && result !== fixture.expect) problems.push("text differs from the expected index")
    if (problems.length > 0) {
      failures.push({ name: fixture.name, problems })
      console.log(`FAIL ${fixture.name}: ${problems.join("; ")}`)
    } else {
      passed++
      console.log(`PASS ${fixture.name}: ${fixture.throws ? "refused" : "written"}`)
    }
  }
  const TAG_CASES = [
    { name: "tag-exists", tags: ["oc-talk@0.1.7", "v0.2.6"], tag: "oc-talk@0.1.7", expect: true },
    { name: "tag-absent", tags: ["oc-talk@0.1.7"], tag: "oc-talk@0.1.8", expect: false },
    { name: "tag-exact-not-prefix", tags: ["oc-talk@0.1.7"], tag: "oc-talk@0.1", expect: false },
  ]
  for (const fixture of TAG_CASES) {
    total++
    const actual = hasTag(fixture.tags, fixture.tag)
    if (actual !== fixture.expect) {
      failures.push({ name: fixture.name, problems: [`hasTag=${actual}, expected ${fixture.expect}`] })
      console.log(`FAIL ${fixture.name}: hasTag=${actual}, expected ${fixture.expect}`)
    } else {
      passed++
      console.log(`PASS ${fixture.name}: ${actual ? "exists (skip)" : "absent (release)"}`)
    }
  }
  total += FIXTURES.length
  for (const fixture of GIT_CASES) {
    total++
    const { problems, listed } = runGitCase(fixture)
    if (problems.length > 0) {
      failures.push({ name: fixture.name, problems })
      console.log(`FAIL ${fixture.name}: ${problems.join("; ")}`)
    } else {
      passed++
      console.log(`PASS ${fixture.name}: ${listed.length === 0 ? "no package derives" : listed.join(", ")}`)
    }
  }
  console.log(`derive-release: fixtures ${total} passed ${passed} failed ${failures.length}`)
  return failures.length === 0
}

// The scoping rule is a git fact, so it is proved against real commits in a
// throwaway repository rather than against a synthetic list of file names: the
// pathspec is what decides, and only git can say what the pathspec matched.
const FIXTURE_BASE = "0.1.0"
const FIXTURE_PACKAGES = [
  { dir: "oc-bifrost", name: "@nathwn12/oc-bifrost", scoped: true },
  { dir: "janua", name: "@nathwn12/janua", scoped: true },
  { dir: "oc-discord-rpc", name: "oc-discord-rpc", scoped: false },
  { dir: "oc-flight-deck", name: "oc-flight-deck", scoped: false },
  { dir: "oc-harness-setup", name: "oc-harness-setup", scoped: false },
  { dir: "oc-phone-link", name: "oc-phone-link", scoped: false },
  { dir: "oc-plugin-view", name: "oc-plugin-view", scoped: false },
  { dir: "oc-talk", name: "oc-talk", scoped: false },
  { dir: "oc-title", name: "oc-title", scoped: false },
  { dir: "rea-shim", name: "rea-shim", scoped: false },
]
const FIXTURE_LOCK = {
  lockfileVersion: 2,
  configVersion: 0,
  workspaces: Object.fromEntries([
    ["", { name: "fixture-root" }],
    ...FIXTURE_PACKAGES.map((pkg) => [`packages/${pkg.dir}`, { name: pkg.name, version: FIXTURE_BASE }]),
  ]),
  packages: Object.fromEntries(FIXTURE_PACKAGES.map((pkg) => [pkg.name, [`${pkg.name}@workspace:packages/${pkg.dir}`]])),
}

/** The fixture lockfile with one deliberate edit, as the bytes a commit carries. */
function fixtureLock(edit) {
  const copy = JSON.parse(JSON.stringify(FIXTURE_LOCK))
  if (edit) edit(copy)
  return JSON.stringify(copy, null, 2) + "\n"
}

function writeFixtureFile(root, rel, content) {
  const full = path.join(root, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

/**
 * One throwaway repository: every fixture package's manifest, a root lockfile carrying every
 * package's version cell, one tag per package at the base, then `commits`.
 * The caller removes the returned directory.
 */
function fixtureRepo(commits, initialLockEdit = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "derive-release-"))
  const run = (args) =>
    spawnSync(
      "git",
      // Pinned identity and no signing: the fixture must not depend on the
      // machine's git config or open a pinentry prompt.
      ["-c", "user.name=derive fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, encoding: "utf8" },
    )
  const gitOrFail = (args) => {
    const result = run(args)
    if (result.status !== 0) {
      throw new Error(`fixture git ${args.join(" ")} exited ${result.status}: ${(result.stderr ?? "").trim()}`)
    }
    return result.stdout
  }
  gitOrFail(["init", "-b", "main", "--quiet"])
  writeFixtureFile(root, "package.json", JSON.stringify({ name: "fixture-root", private: true, workspaces: ["packages/*"] }, null, 2) + "\n")
  writeFixtureFile(root, LOCKFILE, fixtureLock(initialLockEdit))
  for (const pkg of FIXTURE_PACKAGES) {
    const manifest = { name: pkg.name, version: FIXTURE_BASE }
    if (pkg.scoped) manifest.publishConfig = { access: "public" }
    writeFixtureFile(root, `packages/${pkg.dir}/package.json`, JSON.stringify(manifest, null, 2) + "\n")
  }
  gitOrFail(["add", "-A"])
  gitOrFail(["commit", "--quiet", "-m", "chore: seed the fixture"])
  for (const pkg of FIXTURE_PACKAGES) gitOrFail(["tag", `${pkg.name}@${FIXTURE_BASE}`])
  for (const commit of commits) {
    for (const [rel, content] of Object.entries(commit.files)) writeFixtureFile(root, rel, content)
    gitOrFail(["add", "-A"])
    gitOrFail(["commit", "--quiet", "-m", commit.subject])
  }
  return root
}

const GIT_CASES = [
  {
    name: "git-scopes-a-package-commit",
    commits: [{ subject: "feat(janua): add pty_resize", files: { "packages/janua/index.js": "export const name = 1\n" } }],
    expect: { "@nathwn12/janua": "0.2.0" },
  },
  {
    name: "git-ignores-a-root-docs-commit",
    commits: [{ subject: "docs: explain the release lane", files: { "docs/release.md": "# release lane\n", "README.md": "# fixture\n" } }],
    expect: {},
  },
  {
    name: "git-counts-a-package-docs-commit",
    commits: [{ subject: "docs(janua): craft the npm README", files: { "packages/janua/README.md": "# janua\n" } }],
    expect: { "@nathwn12/janua": "0.1.1" },
  },
  {
    name: "git-counts-a-lockfile-cell-change",
    commits: [
      {
        subject: "fix(janua): sync the lockfile",
        files: {
          [LOCKFILE]: fixtureLock((lock) => {
            lock.workspaces["packages/janua"].version = "0.1.1"
          }),
        },
      },
    ],
    expect: { "@nathwn12/janua": "0.1.1" },
  },
  {
    name: "git-ignores-lockfile-cell-sync-to-manifest",
    initialLockEdit: (lock) => {
      lock.workspaces["packages/janua"].version = "0.0.9"
    },
    commits: [
      {
        subject: "feat(oc-unlisted): add model fallback",
        files: {
          "packages/oc-unlisted/index.js": "export const fallback = true\n",
          [LOCKFILE]: fixtureLock((lock) => {
            lock.workspaces["packages/janua"].version = FIXTURE_BASE
          }),
        },
      },
    ],
    expect: {},
  },
  {
    name: "git-counts-shared-lockfile-version-intent",
    commits: [
      {
        subject: "feat: prepare shared package versions",
        files: {
          "docs/release.md": "shared release intent\n",
          [LOCKFILE]: fixtureLock((lock) => {
            lock.workspaces["packages/janua"].version = "0.2.0"
          }),
        },
      },
    ],
    expect: { "@nathwn12/janua": "0.2.0" },
  },
  {
    name: "git-ignores-a-lockfile-edit-with-no-cell",
    commits: [
      {
        subject: "fix(rea-shim): add a dependency",
        files: {
          [LOCKFILE]: fixtureLock((lock) => {
            lock.workspaces["packages/rea-shim"].dependencies = { "left-pad": "^1.0.0" }
          }),
        },
      },
    ],
    expect: {},
  },
  {
    name: "git-accepts-a-git-revert-subject",
    commits: [
      { subject: "feat(janua): add pty_kill", files: { "packages/janua/index.js": "export const name = 2\n" } },
      { subject: 'Revert "feat(janua): add pty_kill"', files: { "packages/janua/index.js": "export const name = 3\n" } },
    ],
    expect: { "@nathwn12/janua": "0.2.0" },
  },
]

/** Derive every fixture package over one fixture repo and report every package that
 *  disagrees with the expected version (`null` = derives nothing). */
function runGitCase(fixture) {
  const problems = []
  let root = null
  const listed = Object.entries(fixture.expect).map(([name, version]) => `${name} ${version}`)
  try {
    root = fixtureRepo(fixture.commits, fixture.initialLockEdit)
    const split = deriveAll(true, root)
    const derived = Object.fromEntries(split.release.map((result) => [result.package, result.version]))
    for (const pkg of FIXTURE_PACKAGES) {
      const expected = fixture.expect[pkg.name] ?? null
      const actual = derived[pkg.name] ?? null
      if (actual !== expected) problems.push(`${pkg.name}=${actual ?? "none"}, expected ${expected ?? "none"}`)
    }
    // Skipped for the right reason: no owned commit at all, not a failed parse.
    for (const result of split.skipped) {
      if (!result.refusals.some((item) => item.code === "EMPTY_RANGE")) {
        problems.push(`${result.package} skipped without EMPTY_RANGE (${result.refusals.map((i) => i.code).join(", ") || "none"})`)
      }
    }
  } catch (error) {
    problems.push(`threw: ${error.message}`)
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true })
  }
  return { problems, listed }
}

function usage() {
  return [
    "usage: derive-release.mjs --package <name> [--prepare] [--dry-run] [--json]",
    "       derive-release.mjs --all [--json]",
    "       derive-release.mjs --package <name> --version <v> --write-cells",
    "       derive-release.mjs --package <name> --version <v> --assert-cells",
    "       derive-release.mjs --tag-exists <tag>",
    "       derive-release.mjs --check",
  ].join("\n")
}

/** Argument parsing kept separate so `--check` stays dependency-free. */
function parseArgs(argv) {
  const options = {
    mode: "derive",
    packageName: null,
    version: null,
    tag: null,
    dryRun: false,
    json: false,
    all: false,
    prepare: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--check") options.mode = "check"
    else if (arg === "--assert-cells") options.mode = "assert-cells"
    else if (arg === "--write-cells") options.mode = "write-cells"
    else if (arg === "--all") options.all = true
    else if (arg === "--prepare") options.prepare = true
    else if (arg === "--dry-run") options.dryRun = true
    else if (arg === "--json") options.json = true
    else if (arg === "--package" && argv[i + 1]) options.packageName = argv[++i]
    else if (arg === "--version" && argv[i + 1]) options.version = argv[++i]
    else if (arg === "--tag-exists" && argv[i + 1]) {
      options.mode = "tag-exists"
      options.tag = argv[++i]
    } else throw new Error(`unknown argument "${arg}"\n${usage()}`)
  }
  return options
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`derive-release: ${error.message}`)
    process.exitCode = 2
    return
  }

  try {
    if (options.mode === "check") {
      if (!runFixtures()) process.exitCode = 1
      return
    }

    if (options.mode === "tag-exists") {
      if (!options.tag) {
        console.error(`derive-release: --tag-exists needs a tag\n${usage()}`)
        process.exitCode = 2
        return
      }
      const exists = hasTag(readTags(), options.tag)
      console.log(`tag: ${options.tag} ${exists ? "exists" : "absent"}`)
      if (!exists) process.exitCode = 1
      return
    }

    if (options.mode === "write-cells") {
      if (!options.packageName || !options.version) {
        console.error(`derive-release: --write-cells needs --package and --version\n${usage()}`)
        process.exitCode = 2
        return
      }
      const written = writeCells(options.packageName, options.version)
      for (const where of written.changes) console.log(`cells: wrote ${written.version} to ${where}`)
      if (written.changes.length === 0) console.log(`cells: ${written.name} already carries ${written.version}`)
      console.log(`cells: ${written.name} ${written.version} in the runner only; nothing was committed`)
      return
    }

    if (options.mode === "assert-cells") {
      if (!options.packageName || !options.version) {
        console.error(`derive-release: --assert-cells needs --package and --version\n${usage()}`)
        process.exitCode = 2
        return
      }
      const check = assertCells(options.packageName, options.version)
      for (const { cell, path: where, value } of check.cells) {
        console.log(`cells: ${cell.padEnd(8)} ${String(value).padEnd(10)} ${where}`)
      }
      for (const problem of check.problems) console.log(`cells: FAIL ${problem}`)
      if (!check.ok) {
        process.exitCode = 1
        return
      }
      console.log(`cells: ${check.name} carries ${check.version} in the manifest and the lockfile; the index stays static`)
      return
    }

    if (options.all) {
      // Batch plan, not a gate: a package that refuses is reported here and
      // skipped by the run, never allowed to stop the packages beside it.
      const split = deriveAll()
      if (options.json) {
        console.log(JSON.stringify({ packages: split.release, skipped: split.skipped }, null, 2))
      } else {
        console.log(renderAll(split))
      }
      if (options.dryRun) console.log("all: dry run: nothing was written and nothing was tagged")
      else emitMatrix(split.release)
      return
    }

    if (!options.packageName) {
      console.error(`derive-release: --package <name> or --all is required\n${usage()}`)
      process.exitCode = 2
      return
    }
    const result = runDerivation(options.packageName, options.prepare)
    if (options.json) console.log(JSON.stringify(result, null, 2))
    else console.log(render(result))

    if (!result.ok) {
      if (options.dryRun) {
        console.log("derive: dry run: no refusal is enforced here; the release gate runs without --dry-run")
      } else {
        process.exitCode = 1
      }
      return
    }
    if (options.dryRun) {
      console.log("derive: dry run: nothing was written; the release gate runs without --dry-run")
      return
    }
    emitOutputs(result)
  } catch (error) {
    console.error(`derive-release: ${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
