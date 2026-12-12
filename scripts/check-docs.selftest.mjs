#!/usr/bin/env node
// check-docs.selftest.mjs - prove the documentation gate can go red, offline.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const checker = path.join(import.meta.dirname, "check-docs.mjs");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "check-docs-selftest-"));
const ignoredDir = path.join(ROOT, "packages/oc-bifrost/dist");
const ignoredFile = path.join(ignoredDir, `check-docs-${randomUUID().slice(0, 8)}-fixture.md`);
let createdIgnoredDir = false;
// Front-door asset fixtures live inside a real package tree so the checker sees
// a real nearest package root and its real `files` manifest. Every fixture path
// carries this run's id, so no two runs share a path and a stale file from an
// earlier run is never mistaken for our own.
const runId = `${process.pid}-${randomUUID().slice(0, 8)}`;
const shimDir = path.join(ROOT, "packages/rea-shim");
const shippedReadme = path.join(shimDir, `check-docs-${runId}-shipped-fixture.md`);
const missingReadme = path.join(shimDir, `check-docs-${runId}-missing-asset-fixture.md`);
const unshippedReadme = path.join(shimDir, `check-docs-${runId}-unshipped-asset-fixture.md`);
const unshippedDir = path.join(shimDir, `check-docs-${runId}-unshipped`);
const unshippedAsset = path.join(unshippedDir, "asset.svg");
const unshippedSrc = `check-docs-${runId}-unshipped/asset.svg`;
const otherDir = path.join(shimDir, `check-docs-${runId}-other`);
// Only files this run actually created are ever removed: a pre-existing file is
// never deleted, and an existing file at a fixture path aborts the run (wx)
// rather than being overwritten.
const created = [];
function writeFixture(file, data) {
  fs.writeFileSync(file, data, { flag: "wx" });
  created.push(file);
}
let fail = 0;
try {
  // 0. The fixture writer refuses to overwrite: an existing file at a fixture
  //    path aborts the run instead of being replaced, and is left byte-identical.
  const sentinel = path.join(temp, "exists.md");
  fs.writeFileSync(sentinel, "keep\n");
  let refused = false;
  try { writeFixture(sentinel, "clobber\n"); } catch { refused = true; }
  if (!refused || fs.readFileSync(sentinel, "utf8") !== "keep\n") {
    console.log("FAIL: a fixture write did not refuse an existing file");
    fail++;
  }

  // 1. The real tree passes (run before the ignored fixture creates dist/).
  //    No exception list: a pin in any front-door README, restored or new,
  //    must fail this control.
  const realRun = spawnSync(process.execPath, [checker], { cwd: ROOT, encoding: "utf8" });
  const summary = (realRun.stdout || "").trim().split(/\r?\n/).pop();
  console.log(`real tree: exit=${realRun.status}; ${summary}`);
  if (realRun.status !== 0) {
    console.log("FAIL: the real tree did not pass");
    fail++;
  }
  if (!/front-doors=10\b/.test(summary)) {
    console.log("FAIL: the real tree did not check all ten front doors");
    fail++;
  }

  // 2. Missing path that git ignores: build output, so it passes.
  createdIgnoredDir = !fs.existsSync(ignoredDir);
  fs.mkdirSync(ignoredDir, { recursive: true });
  writeFixture(ignoredFile, "# Ignored\n\nSee `missing.ts`.\n");
  const ignoredRun = spawnSync(process.execPath, [checker, "--file", ignoredFile], { encoding: "utf8" });
  console.log(`ignored missing path: exit=${ignoredRun.status}`);
  if (ignoredRun.status !== 0) {
    console.log("FAIL: a git-ignored missing path did not pass");
    fail++;
  }

  // 3. Missing path that is not ignored: a real broken link, so it fails.
  const bad = path.join(temp, "bad.md");
  fs.writeFileSync(bad, "# Bad\n\nSee `missing/dir/file.ts`.\n");
  const badRun = spawnSync(process.execPath, [checker, "--file", bad], { encoding: "utf8" });
  console.log(`non-ignored missing path: exit=${badRun.status}`);
  if (badRun.status === 0) {
    console.log("FAIL: a missing path exited 0");
    fail++;
  }
  if (!badRun.stdout.includes("missing/dir/file.ts")) {
    console.log("FAIL: the bad token was not named");
    fail++;
  }

  // 4. Front door with a stale pin beside its own package name: the drift that
  //    shipped twice, so it fails and names the offending line.
  const pinned = path.join(temp, "pinned.md");
  fs.writeFileSync(pinned, [
    "# oc-flight-deck",
    "",
    "## Install",
    "",
    "```json",
    '{ "plugins": ["oc-flight-deck@0.20.3"] }',
    "```",
    "",
  ].join("\n"));
  const pinnedRun = spawnSync(process.execPath, [checker, "--file", pinned, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`front door with a pin: exit=${pinnedRun.status}`);
  if (pinnedRun.status === 0) {
    console.log("FAIL: a pinned front-door README exited 0");
    fail++;
  }
  if (!pinnedRun.stdout.includes("oc-flight-deck@0.20.3")) {
    console.log("FAIL: the stale pin was not named");
    fail++;
  }

  // 5. Front door with a relative link: npm has no repo tree to resolve it
  //    against, so it fails.
  const relativeLink = path.join(temp, "relative-link.md");
  fs.writeFileSync(relativeLink, "# oc-flight-deck\n\nSee [the guide](docs/GUIDE.md).\n");
  const relativeRun = spawnSync(process.execPath, [checker, "--file", relativeLink, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`front door with a relative link: exit=${relativeRun.status}`);
  if (relativeRun.status === 0) {
    console.log("FAIL: a relative markdown link exited 0");
    fail++;
  }
  if (!relativeRun.stdout.includes("relative markdown link: docs/GUIDE.md")) {
    console.log("FAIL: the relative link was not named");
    fail++;
  }

  // 6. Front door with prerequisites and an absolute link: a Node floor is not
  //    a pin, so it passes.
  const clean = path.join(temp, "clean.md");
  fs.writeFileSync(clean, [
    "# oc-flight-deck",
    "",
    "Requires Node 22.14.0 and OpenCode 2.1.1 or newer.",
    "",
    "## Install",
    "",
    "## Use it",
    "",
    "## Requirements",
    "",
    "## Status",
    "",
    "**Active** — maintained, issues welcome.",
    "",
    "## Links",
    "",
    "- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md)",
    "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)",
    "",
  ].join("\n"));
  const cleanRun = spawnSync(process.execPath, [checker, "--file", clean, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`front door with prerequisites: exit=${cleanRun.status}`);
  if (cleanRun.status !== 0) {
    console.log(`FAIL: a Node floor and an absolute link did not pass\n${cleanRun.stdout}`);
    fail++;
  }

  // 7. Front door whose footer names the canonical asset the package actually
  //    ships: npm has the file, so the relative <img src> resolves and passes.
  const footer = [
    "# rea-shim",
    "",
    "## Install",
    "",
    "## Use it",
    "",
    "## Requirements",
    "",
    "## Status",
    "",
    "**Active** — maintained, issues welcome.",
    "",
    "## Links",
    "",
    "- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md)",
    "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)",
    "",
    "<!-- nathwn12 house footer: identical in every repo. Do not edit. -->",
    '<p align="center"><a href="https://github.com/nathwn12"><img src="assets/signature-glyph.svg" width="96" alt="nathwn12" /></a></p>',
    "",
  ].join("\n");
  writeFixture(shippedReadme, footer);
  const shippedRun = spawnSync(process.execPath, [checker, "--file", shippedReadme, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`front door with a shipped relative asset: exit=${shippedRun.status}`);
  if (shippedRun.status !== 0) {
    console.log(`FAIL: a relative image shipped in the package did not pass\n${shippedRun.stdout}`);
    fail++;
  }

  // 8. Same footer, asset absent from disk: npm would render a broken image, so
  //    it fails and names the source.
  writeFixture(missingReadme, footer.replace("assets/signature-glyph.svg", "assets/missing-signature.svg"));
  const missingRun = spawnSync(process.execPath, [checker, "--file", missingReadme, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`front door with a missing relative asset: exit=${missingRun.status}`);
  if (missingRun.status === 0) {
    console.log("FAIL: a missing relative image exited 0");
    fail++;
  }
  if (!missingRun.stdout.includes("relative image source: assets/missing-signature.svg")) {
    console.log("FAIL: the missing relative image was not named");
    fail++;
  }

  // 9. Asset present on disk but outside the package's `files` manifest: it is
  //    not in the tarball, so it fails the same way.
  fs.mkdirSync(unshippedDir);
  writeFixture(unshippedAsset, "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  writeFixture(unshippedReadme, footer.replace("assets/signature-glyph.svg", unshippedSrc));
  const unshippedRun = spawnSync(process.execPath, [checker, "--file", unshippedReadme, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`front door with an unshipped relative asset: exit=${unshippedRun.status}`);
  if (unshippedRun.status === 0) {
    console.log("FAIL: an unshipped relative image exited 0");
    fail++;
  }
  if (!unshippedRun.stdout.includes(`relative image source: ${unshippedSrc}`)) {
    console.log("FAIL: the unshipped relative image was not named");
    fail++;
  }

  // 10. A different image the package really ships is still refused: the relative
  //     exception is the house footer asset alone, not any file `files` covers.
  fs.mkdirSync(otherDir);
  fs.mkdirSync(path.join(otherDir, "assets"));
  writeFixture(path.join(otherDir, "package.json"), '{ "name": "fixture", "files": ["assets/"] }\n');
  writeFixture(path.join(otherDir, "assets/other.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  const otherReadme = path.join(otherDir, "other.md");
  writeFixture(otherReadme, '<p align="center"><img src="assets/other.svg" alt="other" /></p>\n');
  const otherRun = spawnSync(process.execPath, [checker, "--file", otherReadme, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`front door with a non-footer shipped image: exit=${otherRun.status}`);
  if (otherRun.status === 0) {
    console.log("FAIL: a shipped image that is not the house footer asset exited 0");
    fail++;
  }
  if (!otherRun.stdout.includes("relative image source: assets/other.svg")) {
    console.log("FAIL: the non-footer relative image was not named");
    fail++;
  }

  // 11. Front-door coverage: the npm front doors and the package walk must
  //     come from the canonical released registry, all seven of them. Private
  //     workspaces, external-import packages and legacy launcher aliases are
  //     not front doors. On a checker still stuck at four this goes red.
  const listedRun = spawnSync(process.execPath, [checker, "--print-front-doors"], { cwd: ROOT, encoding: "utf8" });
  let listed = null;
  try { listed = JSON.parse((listedRun.stdout || "").trim()); } catch {}
  const expectedDoors = [
    ["packages/janua", "@nathwn12/janua"],
    ["packages/oc-bifrost", "@nathwn12/oc-bifrost"],
    ["packages/oc-discord-rpc", "oc-discord-rpc"],
    ["packages/oc-flight-deck", "oc-flight-deck"],
    ["packages/oc-harness-setup", "oc-harness-setup"],
    ["packages/oc-phone-link", "oc-phone-link"],["packages/oc-plugin-view", "oc-plugin-view"],
    ["packages/oc-talk", "oc-talk"],
    ["packages/oc-title", "oc-title"],
    ["packages/rea-shim", "rea-shim"],
  ];
  const listedKey = Array.isArray(listed)
    ? JSON.stringify(listed.map((p) => [p.dir, p.name]).sort())
    : null;
  const expectedKey = JSON.stringify(expectedDoors.sort());
  console.log(`front-door coverage: exit=${listedRun.status}; entries=${Array.isArray(listed) ? listed.length : "unparseable"}`);
  if (listedKey !== expectedKey) {
    console.log(`FAIL: front doors must be the ten released packages; got ${listedKey ?? "none"}`);
    fail++;
  }
  // 12. Front door with a blob/main URL naming a path that does not exist in
  //     this repo: offline hermetic check fails and names the URL.
  const blobBase = (url) => [
    "# rea-shim", "",
    "## Install", "", "## Use it", "",
    "## Requirements", "", "## Status", "", "**Active** — maintained, issues welcome.", "", "## Links", "",
    "- [x](" + url + ")",
    "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)",
    "",
  ].join("\n");
  const brokenBlob = path.join(temp, "broken-blob.md");
  fs.writeFileSync(brokenBlob, blobBase("https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/NOPE.md"));
  const brokenBlobRun = spawnSync(process.execPath, [checker, "--file", brokenBlob, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`broken blob path: exit=${brokenBlobRun.status}`);
  if (brokenBlobRun.status === 0) { console.log("FAIL: a broken blob path exited 0"); fail++; }
  if (!brokenBlobRun.stdout.includes("broken blob link")) { console.log("FAIL: the broken blob path was not named"); fail++; }

  // 13. Blob URL whose path exists but whose anchor matches no heading slug.
  const brokenAnchor = path.join(temp, "broken-anchor.md");
  fs.writeFileSync(brokenAnchor, blobBase("https://github.com/nathwn12/oc-collections/blob/main/packages/oc-harness-setup/docs/GUIDE.md#no-such-heading"));
  const brokenAnchorRun = spawnSync(process.execPath, [checker, "--file", brokenAnchor, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`broken blob anchor: exit=${brokenAnchorRun.status}`);
  if (brokenAnchorRun.status === 0) { console.log("FAIL: a broken blob anchor exited 0"); fail++; }
  if (!brokenAnchorRun.stdout.includes("broken blob anchor")) { console.log("FAIL: the broken blob anchor was not named"); fail++; }

  // 14. Blob URL with a real path and a real heading anchor: passes.
  const goodAnchor = path.join(temp, "good-anchor.md");
  fs.writeFileSync(goodAnchor, blobBase("https://github.com/nathwn12/oc-collections/blob/main/packages/oc-harness-setup/docs/GUIDE.md#uninstall"));
  const goodAnchorRun = spawnSync(process.execPath, [checker, "--file", goodAnchor, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`valid blob anchor: exit=${goodAnchorRun.status}`);
  if (goodAnchorRun.status !== 0) { console.log(`FAIL: a valid blob anchor did not pass\n${goodAnchorRun.stdout}`); fail++; }

  // 15. Front door missing one declared skeleton heading: undeclared drift,
  //     so it fails and names the missing heading.
  const noStatus = path.join(temp, "no-status.md");
  fs.writeFileSync(noStatus, [
    "# oc-flight-deck", "",
    "## Install", "", "## Use it", "", "## Requirements", "", "## Links", "",
    "- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md)",
    "",
  ].join("\n"));
  const noStatusRun = spawnSync(process.execPath, [checker, "--file", noStatus, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`missing skeleton heading: exit=${noStatusRun.status}`);
  if (noStatusRun.status === 0) { console.log("FAIL: a missing skeleton heading exited 0"); fail++; }
  if (!noStatusRun.stdout.includes("missing required heading: Status")) { console.log("FAIL: the missing heading was not named"); fail++; }

  // 16. The rea-shim front door is held to the same declared skeleton. It once
  //     carried a private section set through an override table; that exception
  //     is gone, so a rea-shim fixture missing a heading must fail like any
  //     other, and the check must name the heading. A restored override, or a
  //     skeleton that skips rea-shim, turns this red.
  const noRequirements = path.join(temp, "no-requirements.md");
  fs.writeFileSync(noRequirements, [
    "# rea-shim", "",
    "## Install", "", "## Use it", "", "## Status", "", "**Active** — maintained, issues welcome.", "", "## Links", "",
    "- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md)",
    "",
  ].join("\n"));
  const noRequirementsRun = spawnSync(process.execPath, [checker, "--file", noRequirements, "--pkg", "rea-shim"], { encoding: "utf8" });
  console.log(`rea-shim missing skeleton heading: exit=${noRequirementsRun.status}`);
  if (noRequirementsRun.status === 0) { console.log("FAIL: a rea-shim front door missing a skeleton heading exited 0"); fail++; }
  if (!noRequirementsRun.stdout.includes("missing required heading: Requirements")) { console.log("FAIL: the missing rea-shim heading was not named"); fail++; }  // 17-24. One red fixture per brand rule. All share one front-door shape:
  // there is no per-package override table to hide a drift behind.
  const door = (over = {}) => {
    const parts = {
      install: "## Install\n\n`npm i oc-flight-deck`",
      use: "## Use it\n\nRun it once.",
      req: "## Requirements\n\nNode 22 or newer.",
      status: "## Status\n\n**Active** — maintained, issues welcome.",
      links: "## Links\n\n"
        + "- [Issues](https://github.com/nathwn12/oc-collections/issues)\n"
        + "- [Releases](https://github.com/nathwn12/oc-collections/releases)\n"
        + "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)",
      ...over,
    };
    return ["# oc-flight-deck", "", parts.install, "", parts.use, "", parts.req, "", parts.status, "", parts.links, ""].join("\n");
  };
  const red = (label, file, needle, over) => {
    fs.writeFileSync(file, door(over));
    const run = spawnSync(process.execPath, [checker, "--file", file, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
    console.log(`${label}: exit=${run.status}`);
    if (run.status === 0) { console.log(`FAIL: ${label} exited 0`); fail++; }
    if (!run.stdout.includes(needle)) { console.log(`FAIL: ${label} did not name "${needle}"`); fail++; }
  };
  red("missing Install", path.join(temp, "no-install-red.md"),
    "missing required heading: Install", { install: "Install it from npm." });
  red("4-sentence Status", path.join(temp, "status-sentences.md"),
    "## Status is not exactly one brand model label line",
    { status: "## Status\n\nActive. Maintained. Issues welcome. Reports answered quickly." });
  red("wrong Links order", path.join(temp, "links-order.md"),
    "## Links order is", {
      links: "## Links\n\n"
        + "- [Guide](docs/GUIDE.md)\n"
        + "- [Issues](https://github.com/nathwn12/oc-collections/issues)\n"
        + "- [Releases](https://github.com/nathwn12/oc-collections/releases)\n"
        + "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)",
    });
  red("licence not last", path.join(temp, "licence-not-last.md"),
    "licence is not the final ## Links entry", {
      links: "## Links\n\n"
        + "- [Issues](https://github.com/nathwn12/oc-collections/issues)\n"
        + "- [Releases](https://github.com/nathwn12/oc-collections/releases)\n"
        + "- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)\n"
        + "- [Changelog](https://github.com/nathwn12/oc-collections/blob/main/CHANGELOG.md)",
    });
  const tooLong = path.join(temp, "too-long.md");
  fs.writeFileSync(tooLong, door() + "\n".repeat(80));
  const tooLongRun = spawnSync(process.execPath, [checker, "--file", tooLong, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`over 90 lines: exit=${tooLongRun.status}`);
  if (tooLongRun.status === 0) { console.log("FAIL: a page over 90 lines exited 0"); fail++; }
  if (!tooLongRun.stdout.includes("package page is")) { console.log("FAIL: the page ceiling was not named"); fail++; }
  red("%USERPROFILE% path", path.join(temp, "userprofile.md"), "%USERPROFILE%", {
    install: "## Install\n\n`npm i oc-flight-deck`\n\nConfig file: `%USERPROFILE%\\.config\\opencode\\opencode.jsonc`.",
  });
  red("C:\\Users path", path.join(temp, "users-path.md"), "drive-letter path", {
    install: "## Install\n\n`npm i oc-flight-deck`\n\nConfig file: `C:\\Users\\nathan\\.config\\opencode\\opencode.jsonc`.",
  });
  red("bad blob anchor (brand door)", path.join(temp, "bad-anchor-red.md"),
    "broken blob anchor", {
      links: "## Links\n\n- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md#no-such-heading)",
    });  // 25. A brand-legal optional H2 passes: the allowlist is the npm profile's
  //     seven sections, not a shortened local skeleton.
  const toolsDoor = path.join(temp, "tools-h2.md");
  fs.writeFileSync(toolsDoor, door({
    use: "## Use it\n\nRun it once.\n\n## Tools\n\nOne tool, one line.",
  }));
  const toolsRun = spawnSync(process.execPath, [checker, "--file", toolsDoor, "--pkg", "oc-flight-deck"], { encoding: "utf8" });
  console.log(`optional Tools H2: exit=${toolsRun.status}`);
  if (toolsRun.status !== 0) { console.log(`FAIL: a brand-legal Tools H2 did not pass\n${toolsRun.stdout}`); fail++; }} finally {
  for (const f of created) fs.rmSync(f, { force: true });
  try { fs.rmdirSync(unshippedDir); } catch {}
  fs.rmSync(otherDir, { recursive: true, force: true });
  if (createdIgnoredDir) {
    try { fs.rmdirSync(ignoredDir); } catch {}
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`selftest failed=${fail}`);
process.exitCode = fail === 0 ? 0 : 1;
