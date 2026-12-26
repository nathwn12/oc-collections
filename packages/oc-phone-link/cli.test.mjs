import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./cli.mjs", import.meta.url));

function seedState(over = {}) {
  return {
    v: 6,
    pairCode: "246810",
    pausePairing: false,
    keys: [
      { h: "aa".repeat(32), issued: 1, lastUsed: 1, lastIp: null, device: "phone-a", name: "Pixel 9" },
      { h: "bb".repeat(32), issued: 1, lastUsed: 1, lastIp: null, device: "phone-b", name: "Pixel 10" },
    ],
    owner: "ef".repeat(16),
    ...over,
  };
}

function seedDir(over) {
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-"));
  const state = seedState(over);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { dir, state, owner: state.owner };
}

function run(dir, command, extraEnv = {}) {
  return spawnSync(process.execPath, [CLI, command], {
    encoding: "utf8",
    env: { ...process.env, OC_PHONE_LINK_DATA_DIR: dir, OC_PHONE_LINK_PORT_BASE: "49599", ...extraEnv },
  });
}

function runAsync(dir, command, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, command], {
      env: { ...process.env, OC_PHONE_LINK_DATA_DIR: dir, OC_PHONE_LINK_PORT_BASE: "49599", ...extraEnv },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function listen(srv, port) {
  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => resolve());
  });
}

function close(srv) {
  return new Promise((resolve) => {
    try { srv.closeAllConnections?.(); srv.close(() => resolve()); } catch { resolve(); }
  });
}

async function freeBase() {
  for (let base = 49610; base < 49690; base += 3) {
    const srv = createServer();
    try {
      await listen(srv, base + 2);
      await close(srv);
      return base;
    } catch {
      try { await close(srv); } catch {}
    }
  }
  throw new Error("no free loopback port for the CLI live-reset test");
}

const noPinWording = (text, label) => assert.doesNotMatch(text, /\bPIN\b/i, label + " must not mention PIN");

test("status prints data dir, pair code and device count without owner or hashes", () => {
  const { dir, state, owner } = seedDir();
  const r = run(dir, "status");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(dir), "prints the data dir");
  assert.ok(r.stdout.includes("246810"), "prints the pair code");
  assert.match(r.stdout, /paired|device/i, "names the paired device count");
  assert.match(r.stdout, /2\b/, "shows 2 paired devices");
  assert.equal(r.stdout.includes(owner), false, "owner token must not be printed");
  for (const k of state.keys) {
    assert.equal(r.stdout.includes(k.h), false, "full key hash must not be printed");
    assert.equal(r.stdout.includes(k.h.slice(0, 16)), false, "device id must not be printed");
  }
  noPinWording(r.stdout, "status output");
});

test("status reports the paused state only while pairing is paused", () => {
  const { dir } = seedDir({ pausePairing: true });
  const r = run(dir, "status");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /paused/i);
  assert.ok(r.stdout.includes("246810"));
  const dir2 = seedDir().dir;
  const r2 = run(dir2, "status");
  assert.equal(r2.status, 0, r2.stderr);
  assert.doesNotMatch(r2.stdout, /paused/i);
  assert.ok(r2.stdout.includes("246810"));
});

test("code prints only the pair code", () => {
  const { dir, owner } = seedDir();
  const r = run(dir, "code");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("246810"), "prints the pair code");
  assert.equal(r.stdout.includes(owner), false, "owner token never printed");
  assert.doesNotMatch(r.stdout, /state|data dir|paired|device/i, "no state summary");
  noPinWording(r.stdout, "code output");
});

test("code with no state prints the no-state message and creates nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-empty-"));
  const r = run(dir, "code");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no state/i, "says there is no state yet");
  assert.ok(r.stdout.includes(dir), "names the data dir it looked in");
  assert.doesNotMatch(r.stdout, /\b\d{6}\b/, "prints no pair code");
  assert.equal(r.stderr.trim(), "", "nothing on stderr");
  assert.equal(existsSync(join(dir, "state.json")), false, "no state file created");
  noPinWording(r.stdout, "code output");
});

test("reset with an owner posts /reset to the live loopback beacon with the owner cookie, keeps a backup and reports the new code", async () => {
  const base = await freeBase();
  const seen = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie || "", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, pairCode: "908172" }));
    });
  });
  await listen(srv, base + 2);
  try {
    const { dir, state } = seedDir();
    const r = await runAsync(dir, "reset", { OC_PHONE_LINK_PORT_BASE: String(base) });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(seen.length, 1, "one loopback call");
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/reset");
    assert.ok(seen[0].cookie.includes("ocpl_owner=" + state.owner), "owner cookie sent");
    const backups = readdirSync(dir).filter((n) => n.startsWith("state.json.bak-"));
    assert.equal(backups.length, 1, "one timestamped backup kept");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, backups[0]), "utf8")), state, "backup holds the pre-reset state");
    assert.ok(r.stdout.includes("908172"), "reports the rotated code returned by the beacon");
    assert.equal(r.stdout.includes(state.owner), false, "owner token never printed");
    noPinWording(r.stdout, "reset output");
  } finally { await close(srv); }
});

test("reset without a reachable beacon edits state.json directly: clears keys, rotates code, keeps owner and pausePairing, drops PIN fields", async () => {
  const base = await freeBase();
  const oldState = seedState({
    pausePairing: true,
    pin: { salt: "ab".repeat(16), hash: "cd".repeat(32), at: 1, len: 4 },
    pinClaim: { ip: "192.168.1.50", name: "Pixel 9", at: 1 },
    pinResetNeeded: true,
  });
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-"));
  writeFileSync(join(dir, "state.json"), JSON.stringify(oldState));
  const r = run(dir, "reset", { OC_PHONE_LINK_PORT_BASE: String(base) });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const after = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  assert.equal(after.v, 6);
  assert.deepEqual(after.keys, []);
  assert.match(after.pairCode, /^\d{6}$/);
  assert.notEqual(after.pairCode, oldState.pairCode, "pair code rotated");
  assert.equal(after.owner, oldState.owner, "owner kept");
  assert.equal(after.pausePairing, true, "pausePairing kept");
  for (const f of ["pin", "pinClaim", "pinResetNeeded"]) assert.equal(f in after, false, f + " removed");
  const backups = readdirSync(dir).filter((n) => n.startsWith("state.json.bak-"));
  assert.equal(backups.length, 1, "one timestamped backup kept");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, backups[0]), "utf8")), oldState, "backup holds the pre-reset state");
  assert.ok(r.stdout.includes(after.pairCode), "reports the rotated pair code");
  assert.equal(r.stdout.includes(oldState.owner), false, "owner never printed");
  noPinWording(r.stdout, "reset output");
});

test("reset falls back to the state file when the live beacon refuses", async () => {
  const base = await freeBase();
  let seenRefused = 0;
  const srv = createServer((req, res) => {
    seenRefused += 1;
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "save-failed" }));
  });
  await listen(srv, base + 2);
  try {
    const { dir, state } = seedDir({ pausePairing: false });
    const r = await runAsync(dir, "reset", { OC_PHONE_LINK_PORT_BASE: String(base) });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(seenRefused, 1, "the live beacon was asked once and refused");
    const after = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual(after.keys, []);
    assert.match(after.pairCode, /^\d{6}$/);
    assert.notEqual(after.pairCode, state.pairCode);
    assert.equal(after.owner, state.owner);
    assert.equal(after.pausePairing, false);
    const backups = readdirSync(dir).filter((n) => n.startsWith("state.json.bak-"));
    assert.equal(backups.length, 1, "one backup kept");
    assert.ok(r.stdout.includes(after.pairCode), "reports the rotated pair code");
    noPinWording(r.stdout, "reset output");
  } finally { await close(srv); }
});

test("reset with no state is a no-op success", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-empty-"));
  const r = run(dir, "reset");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to reset/);
  assert.equal(existsSync(join(dir, "state.json")), false);
  noPinWording(r.stdout, "reset output");
});

test("help lists status, code and reset with no PIN wording", () => {
  const { dir } = seedDir();
  for (const cmd of ["help", "--help", "-h"]) {
    const r = run(dir, cmd);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /status/);
    assert.match(r.stdout, /code/);
    assert.match(r.stdout, /reset/);
    noPinWording(r.stdout, "help output (" + cmd + ")");
  }
});

test("unknown command exits non-zero and names status, code and reset", () => {
  const { dir } = seedDir();
  const r = run(dir, "bogus");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /status/);
  assert.match(r.stderr, /code/);
  assert.match(r.stderr, /reset/);
  noPinWording(r.stderr, "unknown command error");
});
