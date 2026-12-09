#!/usr/bin/env node
// check-docs.mjs - mechanical truth check for maintainer docs.
//
// Scope: the docs this repo owns and can edit: the root index documents and
// the four workspace package trees. Imports are audited by their own repos.
//
// A backticked token is treated as a path claim when it looks like a path:
// it is not absolute, not a URL/anchor, contains no glob or placeholder
// characters, and contains either a slash or a known file extension. The
// token passes if it resolves relative to the document's directory or to the
// repo root. Backticked tokens inside fenced code blocks are examples, not
// prose claims, and are skipped.
//
// The packages this repo releases are also npm's front doors: npm renders
// packages/<pkg>/README.md and GitHub shows that same file, so those READMEs
// must stay slim and self-contained. The front-door set and the package walk
// both come from scripts/index-registry.ps1 (scope `released`) - the one
// inventory of what this repo publishes - so neither list can drift into a
// stale second registry. They fail on a version literal beside their own
// package name (the stale pin that shipped twice) and on a relative link or
// <img src> (npm has no repo tree to resolve one against). The two exceptions
// are the brand header mark and the house footer glyph: a relative image passes
// when it resolves to a real file inside the package that `files` ships. A
// missing or unshipped relative image still fails. The full document lives beside them in
// docs/GUIDE.md. Prerequisites such as a Node floor are not pins and do not trip
// the version rule. Absolute blob/main URLs into this repo are verified
// hermetically here (the CI lychee run is offline, so blob rot would otherwise
// stay green forever): the path must exist in-tree and any #anchor must match
// a heading slug in the target. Each front door must also carry the brand H2
// vocabulary (FRONT_DOOR_SECTIONS below): Why, Install, Use it, Tools,
// Requirements, Status, Links. The five spine sections are required; Why and
// Tools are optional. No per-package override exists. Status is one brand label
// line, Links is last with the licence entry final, a page is at most 90 lines,
// and a public page carries no machine-local path. Drift fails here.
//
// Usage:
//   node scripts/check-docs.mjs            # in-scope docs
//   node scripts/check-docs.mjs --file X   # one file (used by the self-test)
//   node scripts/check-docs.mjs --file X --pkg NAME  # front-door rule as NAME
//   node scripts/check-docs.mjs --print-front-doors  # JSON coverage for the self-test
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");

// The released-scope entries of scripts/index-registry.ps1 are the canonical
// inventory of packages this repo publishes. Derive the front doors and the
// package walk from that one table. Fail closed if it stops parsing: a silent
// drop back to a smaller set would reopen the coverage hole.
function releasedPackages() {
  const text = fs.readFileSync(path.join(ROOT, "scripts/index-registry.ps1"), "utf8");
  const re = /^\s*'([^']+)'\s*=\s*\[pscustomobject\]@\{\s*\r?\n\s*Scope\s*=\s*'released'\s*\r?\n\s*Reason\s*=\s*'packages\/([^;]+);/gm;
  const found = [];
  let m;
  while ((m = re.exec(text))) found.push({ dir: `packages/${m[2]}`, name: m[1] });
  const dirs = new Set(found.map((p) => p.dir));
  if (found.length !== 10 || dirs.size !== 10 || found.some((p) => !p.name || !p.dir)) {
    throw new Error(`check-docs: expected 10 released packages in scripts/index-registry.ps1, parsed ${found.length}`);
  }
  return found;
}
const RELEASED = releasedPackages();
const NAMES = new Set(["AGENTS.md", "CONTRIBUTING.md", "INSTALL.md", "PUBLISHING.md", "README.md", "SKILL.md"]);
const IN_SCOPE = ["README.md", "AGENTS.md", ...RELEASED.map((p) => p.dir)];
// Bare filenames are only claims when they name a maintainer document or a
// manifest. Config examples such as `opencode.jsonc` are not repo paths.
// `MIGRATIONS.md` lives in docs/ and its bare name stays claimed on purpose: the
// token still resolves from docs/ itself, while a stale reference to the old
// root location names a file that is gone and fails.
const BARE_CLAIMS = new Set([
  "README.md", "AGENTS.md", "CONTRIBUTING.md", "INSTALL.md", "PUBLISHING.md",
  "SKILL.md", "CHANGELOG.md", "MIGRATIONS.md", "LICENSE", "package.json",
  "package-lock.json", "Cargo.toml", "Cargo.lock",
]);

// Slash-bearing tokens that are not repo paths: host config/cache/state
// locations, GitHub owner/repo slugs, and upstream project paths.
const NON_REPO_PREFIXES = [
  ".opencode/", "./legacy/", "legacy/", "plugin/", "plugins/", "state/",
  "oc-bifrost/github", "nathwn12/", "rtk-ai/", "hooks/opencode/",
];

// Genuinely illustrative tokens, each with a reason. Keep this list small:
// if it grows, the docs are describing things that do not exist.
const SKIPS = [
  { file: "AGENTS.md", token: "docs/repo-guide", reason: "example branch name, not a path" },
  { file: "packages/oc-harness-setup/CONTRIBUTING.md", token: "docs/repo-guide-shape", reason: "example branch name, not a path" },
];
// The brand npm profile's H2 vocabulary, in model order. One set for every
// package; no per-package override exists. Why and Tools are optional; the
// five spine sections below are required on every front door.
const FRONT_DOOR_SECTIONS = ["Why", "Install", "Use it", "Tools", "Requirements", "Status", "Links"];
const REQUIRED_SECTIONS = ["Install", "Use it", "Requirements", "Status", "Links"];
const STATUS_LABELS = [
  "**Active** — maintained, issues welcome.",
  "**Maintenance** — works, changes only on breakage.",
  "**Unverified** — as-is, use at your own risk.",
  "**Experimental** — pre-release; interfaces may change.",
];
const LINKS_ORDER = ["issues", "releases", "docs", "upstream", "licence"];
const PACKAGE_LINE_CEILING = 90;

// Hermetic check for absolute blob/main URLs into this repo. GitHub slug rule:
// lowercase, drop punctuation except word chars and hyphens, spaces to
// hyphens, later duplicates suffixed -1, -2, ...
const BLOB_RE = /^https:\/\/github\.com\/nathwn12\/oc-collections\/blob\/main\/([^#\s]+)(?:#(.+))?$/;
const slugCache = new Map();
function headingSlugs(absPath) {
  if (slugCache.has(absPath)) return slugCache.get(absPath);
  const slugs = new Set();
  const seen = new Map();
  let fenced = false;
  for (const line of fs.readFileSync(absPath, "utf8").split(/\r?\n/)) {
    if (/^\s*(```+|~~~+)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const text = m[1]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/`/g, "")
      .toLowerCase()
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-");
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    slugs.add(count === 0 ? text : text + "-" + count);
  }
  slugCache.set(absPath, slugs);
  return slugs;
}
function blobProblem(url) {
  const m = BLOB_RE.exec(url);
  if (!m) return null;
  let rel;
  try { rel = decodeURIComponent(m[1]); } catch { rel = m[1]; }
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return "broken blob link: " + url + " (no such path in repo: " + rel + ")";
  if (m[2] && /\.md$/i.test(rel)) {
    let anchor = m[2];
    try { anchor = decodeURIComponent(anchor); } catch {}
    if (!headingSlugs(abs).has(anchor)) return "broken blob anchor: " + url + " (no heading slug #" + anchor + " in " + rel + ")";
  }
  return null;
}

const args = process.argv.slice(2);
const files = [];
let forcedPkg = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--file" && args[i + 1]) { files.push(path.resolve(args[i + 1])); i++; }
  if (args[i] === "--pkg" && args[i + 1]) { forcedPkg = args[i + 1]; i++; }
}

// The npm front doors, keyed by package directory, valued by the exact name
// npm and the README use for that package. Derived from the canonical registry
// table above; `--print-front-doors` exposes it for the coverage self-test.
const FRONT_DOOR = new Map(RELEASED.map((p) => [p.dir, p.name]));
if (args.includes("--print-front-doors")) {
  console.log(JSON.stringify(RELEASED));
  process.exit(0);
}
// Absolute targets: a scheme (https:, mailto:, ...), a root path, or an anchor.
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

function walk(target, out = []) {
  if (!fs.existsSync(target)) return out;
  const st = fs.statSync(target);
  if (st.isFile()) {
    if (NAMES.has(path.basename(target))) out.push(target);
    return out;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    walk(path.join(target, entry.name), out);
  }
  return out;
}

const targets = files.length > 0
  ? files
  : IN_SCOPE.flatMap((p) => walk(path.join(ROOT, p)));

function tokensIn(file) {
  const found = [];
  let fenced = false;
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```+|~~~+)/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced) continue;
    const re = /`([^`\n]+)`/g;
    let m;
    while ((m = re.exec(lines[i]))) found.push({ token: m[1].trim(), line: i + 1 });
  }
  return found;
}

function isPathClaim(token) {
  if (!token || /\s/.test(token)) return false;
  if (/^(https?:|mailto:|tel:|data:|www\.|github\.com\/)/i.test(token)) return false;
  if (/^(?:\/|~|[A-Za-z]:[\\/]|\\\\)/.test(token)) return false;
  if (/[*?<>{}]/.test(token)) return false;
  if (token.startsWith("$") || token.startsWith("@") || token.startsWith("-")) return false;
  if (token.includes("=") || token.includes("|") || token.includes(":")) return false;
  if (/^\.\w+$/.test(token)) return false;
  if (NON_REPO_PREFIXES.some((p) => token.startsWith(p))) return false;
  if (!token.includes("/") && !BARE_CLAIMS.has(token)) return false;
  return true;
}

function nearestPackageRoot(file) {
  let dir = path.dirname(file);
  while (dir.startsWith(ROOT) && dir !== ROOT) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    dir = path.dirname(dir);
  }
  return ROOT;
}

function skipped(file, token) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  return SKIPS.some((s) => s.file === rel && s.token === token);
}

// Missing + git-ignored is build output, not a broken link; this is a git rule, not a filename allowlist.
function isGitIgnored(absPath) {
  const rel = path.relative(ROOT, absPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const normalized = rel.split(path.sep).join("/");
  // Try both forms: a missing directory matches `dist/`, a missing file
  // matches `dist/file`; git needs the directory form for the former.
  for (const candidate of [normalized, `${normalized}/`]) {
    const result = spawnSync("git", ["check-ignore", "-q", "--", candidate], { cwd: ROOT, stdio: "ignore" });
    if (result.status === 0) return true;
  }
  return false;
}

// The front-door identity of a file: one of the released package READMEs (or a
// fixture told which package it stands for). Null for everything else.
function frontDoorName(file, forced) {
  if (forced) return forced;
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const parts = rel.split("/");
  if (parts.length !== 3 || parts[2] !== "README.md") return null;
  return FRONT_DOOR.get(`${parts[0]}/${parts[1]}`) ?? null;
}

// One npm `files` entry as a predicate over a package-relative posix path.
// npm ships a bare directory entry with everything under it, and matches a
// glob entry against the path; this keeps the same two shapes.
function filesEntryMatches(entry, relPath) {
  const pattern = entry.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!pattern) return false;
  if (!/[*?[\]]/.test(pattern)) return relPath === pattern || relPath.startsWith(`${pattern}/`);
  const re = pattern
    .split("**")
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
    .join(".*");
  return new RegExp(`^${re}$`).test(relPath) || new RegExp(`^${re}/`).test(relPath);
}

// The brand assets a front door may carry relatively: the header mark and the
// house footer glyph. No other relative image passes, and no relative markdown
// link passes. npm renders the README out of the published tarball, so each
// asset must be real and shipped by the package's `files` manifest. Returns
// the package-relative path when the asset qualifies.
const BRAND_ASSETS = new Set(["assets/icon.svg", "assets/signature-glyph.svg"]);

function shippedAsset(src, dir, pkgRoot) {
  const abs = path.resolve(dir, src);
  const rel = path.relative(pkgRoot, abs).split(path.sep).join("/");
  if (!BRAND_ASSETS.has(rel)) return null;
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(manifest.files)) return null;
  return manifest.files.some((entry) => filesEntryMatches(String(entry), rel)) ? rel : null;
}

// The brand model's section and link vocabulary, shared by every front door.
function norm(s) {
  return String(s).trim().toLowerCase().replace(/\s+/g, " ");
}
function normStatusLine(s) {
  return String(s)
    .replace(/\*\*:\s*/g, "** - ")
    .replace(/\s+[-\u2013\u2014\u2212]\s+/g, " - ")
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}
function scanH2s(text) {
  const lines = text.split(/\r?\n/);
  const found = [];
  let fence = null;
  lines.forEach((line, idx) => {
    if (/^\s*(```+|~~~+)/.test(line)) {
      const marker = line.trim()[0];
      if (!fence) fence = marker;
      else if (marker === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = /^ {0,3}##[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (m) found.push({ text: m[1].trim(), line: idx + 1, body: [] });
    else if (found.length) found[found.length - 1].body.push(line);
  });
  for (const sec of found) sec.body = sec.body.join("\n");
  return found;
}
function linkClass(title, target) {
  const t = `${title} ${target}`.toLowerCase();
  if (/licen[cs]e/.test(t)) return "licence";
  if (/upstream|forked from|original (author|project)/.test(t)) return "upstream";
  if (/issues?|help|support|discussions/.test(t)) return "issues";
  if (/releases?/.test(t)) return "releases";
  if (/\.md($|[#?])/.test(target) && !/^https?:\/\//i.test(target)) return "docs";
  return null;
}
function machineLocalHits(text) {
  const hits = [];
  if (/\b[A-Za-z]:[\\/]/.test(text)) hits.push("drive-letter path");
  if (/\\Users\\/i.test(text) || /\/Users\/[A-Za-z0-9_.-]+\//.test(text)) hits.push("named user profile path");
  if (/%USERPROFILE%/i.test(text)) hits.push("%USERPROFILE%");
  if (/%APPDATA%|%LOCALAPPDATA%/i.test(text)) hits.push("machine environment variable");
  if (/\$env:(?:localappdata|appdata|userprofile|programdata)/i.test(text)) hits.push("machine environment variable");
  return hits;
}
// A version literal beside the package's own name breaks npm consumers two
// ways: it ships a pin that goes stale on the next release, and it reads as the
// current version after the manifest has moved. Prerequisites (`Node 22.14.0`,
// `OpenCode 2.1.1`) name no package and pass.
function frontDoorProblems(text, name, dir, pkgRoot) {
  const problems = [];
  const add = (what, line = 1) => problems.push({ line, what });
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const versionRe = new RegExp(`${escaped}["'\`\\s:@]+\\d+\\.\\d+\\.\\d+`, "i");
  let fenced = false;
  let lineNo = 0;
  for (const line of text.split(/\r?\n/)) {
    lineNo++;
    if (/^\s*(```+|~~~+)/.test(line)) { fenced = !fenced; continue; }
    const pin = versionRe.exec(line);
    if (pin) problems.push({ line: lineNo, what: `version literal beside the package name: ${pin[0]}` });
    if (fenced) continue;
    for (const m of line.matchAll(/(!?)\[[^\]]*\]\(\s*<?([^)\s>]+)/g)) {
      const target = m[2];
      const blob = blobProblem(target);
      if (blob) problems.push({ line: lineNo, what: blob });
      if (ABSOLUTE.test(target)) continue;
      if (m[1] === "!" && shippedAsset(target, dir, pkgRoot)) continue;
      problems.push({ line: lineNo, what: `${m[1] === "!" ? "relative image source" : "relative markdown link"}: ${target}` });
    }
    for (const m of line.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["']/gi)) {
      const blob = blobProblem(m[1]);
      if (blob) problems.push({ line: lineNo, what: blob });
    }
    for (const m of line.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      if (ABSOLUTE.test(m[1])) continue;
      if (shippedAsset(m[1], dir, pkgRoot)) continue;
      problems.push({ line: lineNo, what: `relative image source: ${m[1]}` });
    }
  }

  const lineCount = text === "" ? 0 : (text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length);
  if (lineCount > PACKAGE_LINE_CEILING) add(`package page is ${lineCount} lines (ceiling ${PACKAGE_LINE_CEILING})`);
  for (const h of machineLocalHits(text)) add(`machine-local content: ${h}`);

  const h2s = scanH2s(text);
  const names = h2s.map((h) => h.text);
  const seen = new Set();
  for (const h of h2s) {
    const want = FRONT_DOOR_SECTIONS.find((s) => norm(s) === norm(h.text));
    if (!want) add(`unknown front-door H2: ${h.text} (allowed: ${FRONT_DOOR_SECTIONS.join(", ")})`, h.line);
    else if (seen.has(want)) add(`## ${want} appears twice`, h.line);
    seen.add(want || norm(h.text));
  }
  for (const want of REQUIRED_SECTIONS) {
    if (!names.some((n) => norm(n) === norm(want))) add(`missing required heading: ${want} (front-door model for ${name})`);
  }
  const present = names
    .map((n) => ({ name: n, idx: FRONT_DOOR_SECTIONS.findIndex((s) => norm(s) === norm(n)) }))
    .filter((p) => p.idx >= 0);
  for (let i = 1; i < present.length; i++) {
    if (present[i].idx <= present[i - 1].idx) {
      add(`## ${present[i].name} is out of order after ## ${present[i - 1].name}`, h2s.find((h) => norm(h.text) === norm(present[i].name)).line);
      break;
    }
  }
  const first = present.length ? norm(present[0].name) : "";
  const whyOpens = first === "why" && present[1] && norm(present[1].name) === "install";
  if (first && first !== "install" && !whyOpens) add("## Install is not the first H2 (unless ## Why opens)", h2s[0].line);

  const statusSec = h2s.filter((h) => norm(h.text) === "status").pop();
  if (statusSec) {
    const body = statusSec.body
      .replace(/<!--[\s\S]*?-->/g, "")
      .split("\n").map((l) => l.trim()).filter(Boolean);
    if (body.length !== 1 || !STATUS_LABELS.some((l) => normStatusLine(l) === normStatusLine(body[0]))) {
      add("## Status is not exactly one brand model label line", statusSec.line);
    }
  }

  const lastH2 = h2s[h2s.length - 1];
  if (lastH2 && norm(lastH2.text) !== "links") add("## Links is not the last H2", lastH2.line);
  const si = names.findIndex((n) => norm(n) === "status");
  const li = names.map((n) => norm(n)).lastIndexOf("links");
  if (si >= 0 && li >= 0 && li - si !== 1) add("## Status is not immediately before ## Links", h2s[li].line);

  const linksSec = h2s.filter((h) => norm(h.text) === "links").pop();
  if (linksSec) {
    let linkBody = linksSec.body;
    const footerAt = linkBody.indexOf("<!-- nathwn12 house footer");
    if (footerAt >= 0) linkBody = linkBody.slice(0, footerAt);
    const lines = linkBody.split("\n").map((l) => l.trim()).filter(Boolean);
    const entries = lines.map((l) => /^- \[([^\]]*)\]\(([^)]*)\)$/.exec(l));
    lines.forEach((l, i) => {
      if (!entries[i]) add(`## Links entry is not one link per line: ${l.slice(0, 90)}`, linksSec.line + 1 + i);
    });
    const ok = entries.filter(Boolean).map((m) => ({ title: m[1], target: m[2] }));
    const kinds = ok.map((e) => linkClass(e.title, e.target)).filter(Boolean);
    for (let i = 1; i < kinds.length; i++) {
      if (LINKS_ORDER.indexOf(kinds[i]) < LINKS_ORDER.indexOf(kinds[i - 1])) {
        add(`## Links order is ${LINKS_ORDER.join(" > ")}; got ${kinds.join(" > ")}`, linksSec.line);
        break;
      }
    }
    const last = ok[ok.length - 1];
    if (!last || !/licen[cs]e/i.test(`${last.title} ${last.target}`)) add("licence is not the final ## Links entry", linksSec.line);
  }
  return problems;
}

let checked = 0;
let failed = 0;
let frontDoors = 0;
const seen = new Set();
for (const file of targets) {
  if (seen.has(file)) continue;
  seen.add(file);
  const rel = path.relative(ROOT, file).split(path.sep).join("/") || path.basename(file);
  const door = frontDoorName(file, forcedPkg);
  if (door) {
    frontDoors++;
    const problems = frontDoorProblems(fs.readFileSync(file, "utf8"), door, path.dirname(file), nearestPackageRoot(file));
    for (const { line, what } of problems) {
      failed++;
      console.log(`FAIL ${rel}:${line}: ${what}`);
    }
  }
  for (const { token, line } of tokensIn(file)) {
    const clean = token.split("#")[0].split("?")[0].replace(/^["']|["']$/g, "");
    if (!isPathClaim(clean)) continue;
    if (skipped(file, token)) continue;
    checked++;
    const candidates = [
      path.resolve(path.dirname(file), clean),
      path.resolve(ROOT, clean),
      path.resolve(nearestPackageRoot(file), clean),
    ];
    if (candidates.some((p) => fs.existsSync(p))) continue;
    if (candidates.some(isGitIgnored)) continue;
    failed++;
    console.log(`FAIL ${rel}:${line}: ${token}`);
  }
}

console.log(`docs: files=${seen.size} path-claims=${checked} front-doors=${frontDoors} failed=${failed}`);
if (failed > 0) process.exitCode = 1;
