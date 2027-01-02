import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer as createHttpServer, Server as HttpServer } from "node:http";
import { createServer as createNetServer, Server as NetServer } from "node:net";
import { request as httpsRequest, Server as HttpsServer } from "node:https";
import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, copyFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

const PKG_DIR = dirname(fileURLToPath(import.meta.url));
const DIR = mkdtempSync(join(tmpdir(), "ocpl-test-"));
async function blockBindable(base) {
  const held = [];
  try {
    for (let i = 0; i < 5; i += 1) {
      const s = createNetServer();
      const ok = await new Promise((resolve) => {
        s.once("error", () => resolve(false));
        s.listen(base + i, "127.0.0.1", () => resolve(true));
      });
      if (!ok) return false;
      held.push(s);
    }
    return true;
  } finally {
    for (const s of held) await new Promise((resolve) => { try { s.close(resolve); } catch { resolve(); } });
  }
}
const BASE = (await blockBindable(49500)) ? 49500 : 51200;
const HTTPS_PORT = BASE + 1;
const LOOPBACK_PORT = BASE + 2;
const PROXY_PORT = BASE + 3;
process.env.OC_PHONE_LINK_DATA_DIR = DIR;
process.env.OC_PHONE_LINK_BIND_HOST = "127.0.0.1";
process.env.OC_PHONE_LINK_PORT_BASE = String(BASE);
process.env.OC_PHONE_LINK_PASSWORD = "test-password-never-in-json";
process.env.OC_PHONE_LINK_NO_UDP = "1";
process.env.OC_PHONE_LINK_TEST = "1";

let agentDestroyCalls = 0;
const realAgentDestroy = HttpAgent.prototype.destroy;
HttpAgent.prototype.destroy = function (...args) {
  agentDestroyCalls += 1;
  return realAgentDestroy.apply(this, args);
};
let serverCloseSeq = [];
const realHttpCloseAll = HttpServer.prototype.closeAllConnections;
const realHttpsCloseAll = HttpsServer.prototype.closeAllConnections;
const realServerClose = NetServer.prototype.close;
HttpServer.prototype.closeAllConnections = function (...args) {
  serverCloseSeq.push("all");
  return realHttpCloseAll.apply(this, args);
};
HttpsServer.prototype.closeAllConnections = function (...args) {
  serverCloseSeq.push("all");
  return realHttpsCloseAll.apply(this, args);
};
NetServer.prototype.close = function (...args) {
  serverCloseSeq.push("close");
  return realServerClose.apply(this, args);
};

const { __test, startBeacon } = await import("./beacon.mjs");
const { default: plugin } = await import("./index.js");

const KEY = "stored-key";
const OTHER_KEY = "other-device-key";
const PAIR = "246810";
const nowMs = () => Date.now();
const PACKAGE_VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
const ownerHeaders = () => ({ cookie: "ocpl_owner=" + __test.getState().owner });
const keyHeaders = (key) => ({ "x-ocpl-key": key || KEY });
const jsonHeaders = () => ({ ...ownerHeaders(), "content-type": "application/json" });
const wrongCode = () => (__test.getState().pairCode === "000000" ? "111111" : "000000");

let ipSeq = 0;
const nextIp = () => "198.51.100." + (100 + (ipSeq++ % 150));

async function seed() {
  const st = __test.freshState();
  st.v = 6;
  st.pairCode = PAIR;
  st.pausePairing = false;
  st.keys = [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(),
    lastIp: "192.168.1.50", device: "phone-a", name: "Pixel 9" }];
  __test.setState(st);
  writeFileSync(__test.paths.state, JSON.stringify(st));
  __test.clearLimits();
  __test.setClock();
  __test.setUpstreamPort(HTTPS_PORT);
  try { rmSync(__test.paths.state + ".tmp", { recursive: true, force: true }); } catch {}
  ipSeq = 0;
}

function mockReq(opts) {
  const q = new EventEmitter();
  q.url = opts.url || "/info";
  q.method = opts.method || "GET";
  q.headers = opts.headers || {};
  q.socket = { remoteAddress: opts.ip === undefined ? "192.168.1.50" : opts.ip };
  q.resume = () => {};
  q.pipe = () => {};
  return q;
}
function mockRes() {
  const s = new EventEmitter();
  s.writeHead = (code, headers) => { s.statusCode = code; s.headers = headers; };
  s.end = (body) => { s.body = body; };
  s.flushHeaders = () => {};
  return s;
}
async function call(fn, opts, payload) {
  const q = mockReq(opts || {});
  const s = mockRes();
  const pending = fn(q, s);
  if (payload !== undefined) { q.emit("data", JSON.stringify(payload)); q.emit("end"); }
  if (pending && typeof pending.then === "function") await pending;
  return s;
}
function lbPost(path, body, extraHeaders, ip) {
  return call(__test.handleLoopback, { url: path, method: "POST", ip: ip || "127.0.0.1",
    headers: { ...jsonHeaders(), ...(extraHeaders || {}) } }, body);
}
function agentOwnerPost(path, body, ip) {
  return call(__test.handleAgent, { url: path, method: "POST", ip: ip || "127.0.0.1",
    headers: { ...jsonHeaders() } }, body);
}
function pairReq(code, extra, ip) {
  return call(__test.handleAgent, { url: "/pair", method: "POST", ip: ip || "192.168.1.50" },
    { code, ...(extra || {}) });
}
function addOtherKey() {
  const st = __test.getState();
  st.keys.push({ h: __test.sha256hex(OTHER_KEY), issued: nowMs(), lastUsed: nowMs(),
    lastIp: "192.168.1.51", device: "phone-b", name: "Pixel 10" });
  writeFileSync(__test.paths.state, JSON.stringify(st));
  return __test.sha256hex(OTHER_KEY);
}
function withBadSaveDir(fn) {
  return async () => {
    const tmp = __test.paths.state + ".tmp";
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    try { return await fn(); } finally { rmSync(tmp, { recursive: true, force: true }); }
  };
}
function httpsGet(port, path, opts = {}) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = httpsRequest({
      host: "127.0.0.1", port, path, method: "GET", rejectUnauthorized: false,
      headers: opts.headers || {},
    }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, body, headers: res.headers, ms: performance.now() - t0 }));
    });
    r.on("error", reject);
    r.end();
  });
}
function httpCall(port, path, body, headers) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = httpRequest({ host: "127.0.0.1", port, path,
      method: payload ? "POST" : "GET",
      headers: { ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}),
        ...headers } }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function httpJson(host, port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = httpsRequest({ host, port, path, method, rejectUnauthorized: false,
      headers: payload ? { "content-type": "application/json", "content-length": payload.length } : {} }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}
function upgradeGet(port, path, headers) {
  return new Promise((resolve, reject) => {
    const r = httpsRequest({ host: "127.0.0.1", port, path, rejectUnauthorized: false, headers },
      (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode, body: "" })); });
    r.on("upgrade", (res, socket, head) => {
      let data = head ? head.toString() : "";
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch {}
        reject(new Error("timed out after 3000ms waiting for upgrade data on " + path));
      }, 3000);
      if (data) { try { socket.destroy(); } catch {} finish({ status: res.statusCode, data }); return; }
      socket.on("data", (c) => {
        data += c.toString();
        try { socket.destroy(); } catch {}
        finish({ status: res.statusCode, data });
      });
      socket.on("end", () => finish({ status: res.statusCode, data }));
    });
    r.on("error", reject);
    r.end();
  });
}
const listen = (srv, port) => new Promise((r) => srv.listen(port, "127.0.0.1", r));
const close = (srv) => new Promise((r) => { if (srv.closeAllConnections) srv.closeAllConnections(); srv.close(r); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function pollUntil(label, done, timeoutMs = 3000) {
  const deadline = performance.now() + timeoutMs;
  let lastError = null;
  while (performance.now() < deadline) {
    try {
      const value = await done();
      if (value) return value;
    } catch (e) { lastError = e; }
    await wait(10);
  }
  throw new Error("timed out after " + timeoutMs + "ms waiting for " + label + (lastError ? ": " + lastError.message : ""));
}
async function waitForHealth() {
  return pollUntil("beacon /health", async () => {
    const r = await httpsGet(HTTPS_PORT, "/health");
    return r.status === 200 ? r : null;
  });
}
async function waitForAllListeners() {
  return pollUntil("beacon listeners", async () => {
    const agent = await httpsGet(HTTPS_PORT, "/health");
    const proxyPort = await httpsGet(PROXY_PORT, "/info");
    const panel = await httpCall(LOOPBACK_PORT, "/");
    return agent.status === 200 && proxyPort.status && panel.status ? [agent, proxyPort, panel] : null;
  });
}
let stubDirCache = null;
function buildStubs() {
  if (stubDirCache) return stubDirCache;
  const csc = join(process.env.SystemRoot || "C:/Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (!existsSync(csc)) return null;
  const dir = mkdtempSync(join(tmpdir(), "ocpl-stub-"));
  const src = join(dir, "Stub.cs");
  writeFileSync(src, [
    "using System; using System.Diagnostics; using System.IO;",
    "class S { static void Main() {",
    "  try { var d = Environment.GetEnvironmentVariable(\"STUB_COUNTER_DIR\"); if (!string.IsNullOrEmpty(d)) { var f = Path.GetFileNameWithoutExtension(Process.GetCurrentProcess().MainModule.FileName); File.AppendAllText(Path.Combine(d, f + \".txt\"), \"x\\n\"); } } catch {}",
    "  int ms = 0; int.TryParse(Environment.GetEnvironmentVariable(\"STUB_SLEEP_MS\"), out ms); if (ms > 0) System.Threading.Thread.Sleep(ms);",
    "} }",
  ].join("\n"));
  const exe = join(dir, "stub.exe");
  const r = spawnSync(csc, ["/nologo", "/out:" + exe, src], { encoding: "utf8" });
  if (r.status !== 0) return null;
  copyFileSync(exe, join(dir, "netstat.exe"));
  copyFileSync(exe, join(dir, "opencode.exe"));
  stubDirCache = dir;
  return dir;
}
function stubCount(dir, name) {
  const f = join(dir, name + ".txt");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).length : 0;
}

beforeEach(seed);


describe("state v6 and pair code helpers", { concurrency: false }, () => {
  test("freshState is v6 with a random 6-digit pairCode, pausePairing false, no keys and a 32-hex owner", () => {
    const a = __test.freshState();
    const b = __test.freshState();
    assert.equal(a.v, 6);
    assert.match(a.pairCode, /^\d{6}$/);
    assert.equal(typeof a.pairCode, "string");
    assert.equal(a.pausePairing, false);
    assert.deepEqual(a.keys, []);
    assert.match(a.owner, /^[0-9a-f]{32}$/);
    assert.notEqual(a.owner, b.owner);
    assert.notEqual(a.pairCode, b.pairCode, "two fresh states draw different codes");
    for (const f of ["pin", "pinClaim", "pinResetNeeded"]) assert.equal(f in a, false, "no PIN field: " + f);
  });

  test("pairCodeMatches compares codes in constant-time helper form and rejects missing input/expected", () => {
    assert.equal(typeof __test.pairCodeMatches, "function");
    assert.equal(__test.pairCodeMatches("123456", "123456"), true);
    assert.equal(__test.pairCodeMatches("123456", "654321"), false);
    assert.equal(__test.pairCodeMatches("12345", "123456"), false, "shorter input is false");
    assert.equal(__test.pairCodeMatches("1234567", "123456"), false, "longer input is false");
    assert.equal(__test.pairCodeMatches("123456", undefined), false, "missing expected is false");
    assert.equal(__test.pairCodeMatches(undefined, "123456"), false, "missing input is false");
    assert.equal(__test.pairCodeMatches(null, "123456"), false);
    assert.equal(__test.pairCodeMatches("123456", null), false);
    assert.equal(__test.pairCodeMatches("", ""), false);
    assert.equal(__test.pairCodeMatches("246810", "246810"), true);
  });

  test("v5 state migrates: exact log line, keys and owner kept, PIN fields gone, pairCode added, pause false", () => {
    const salt = "ab".repeat(16);
    const legacy = {
      v: 5,
      pin: { salt, hash: "cd".repeat(32), at: nowMs(), len: 4 },
      pinClaim: { ip: "192.168.1.50", name: "Pixel 9", at: nowMs() },
      keys: [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(),
        lastIp: "192.168.1.50", device: "phone-a", name: "Pixel 9" }],
      owner: "0f".repeat(16),
    };
    const keysBefore = JSON.stringify(legacy.keys);
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    writeFileSync(__test.paths.log, "");
    const first = __test.loadState();
    assert.equal(first.ok, true, first.error);
    assert.equal(first.state.v, 6);
    assert.match(first.state.pairCode, /^\d{6}$/);
    assert.equal(typeof first.state.pairCode, "string");
    assert.equal(first.state.pausePairing, false);
    for (const f of ["pin", "pinClaim", "pinResetNeeded"]) assert.equal(f in first.state, false, f + " is dropped");
    assert.equal(JSON.stringify(first.state.keys), keysBefore, "keys survive byte-identically");
    assert.equal(first.state.owner, legacy.owner, "owner token survives");
    const onDisk = JSON.parse(readFileSync(__test.paths.state, "utf8"));
    assert.deepEqual(onDisk, first.state, "migrated state is saved");
    const logLines = readFileSync(__test.paths.log, "utf8").split("\n").filter(Boolean);
    assert.equal(logLines.length, 1, "exactly one migration log line");
    assert.ok(logLines[0].includes("state migrated: PIN replaced with pair code; paired devices kept"),
      "exact migration line: " + logLines[0]);
    writeFileSync(__test.paths.log, "");
    const second = __test.loadState();
    assert.equal(second.ok, true, second.error);
    assert.equal(second.state.pairCode, first.state.pairCode, "second load keeps the code");
    assert.equal(JSON.stringify(second.state.keys), keysBefore);
    assert.equal(readFileSync(__test.paths.log, "utf8"), "", "a second load is silent");
  });

  test("v5 legacy string key normalises into a tagged record and keeps the PIN out", () => {
    const legacy = {
      v: 5,
      pin: { salt: "ab".repeat(16), hash: "cd".repeat(32), at: nowMs(), len: 4 },
      keys: [__test.sha256hex(KEY)],
      owner: "0f".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.state.v, 6);
    assert.equal("pin" in loaded.state, false);
    assert.match(loaded.state.pairCode, /^\d{6}$/);
    assert.equal(typeof loaded.state.keys[0], "object");
    assert.equal(loaded.state.keys[0].h, __test.sha256hex(KEY));
    assert.equal(loaded.state.keys[0].lastIp, null);
    assert.equal(loaded.state.keys[0].device, null);
    assert.equal(loaded.state.keys[0].name, null);
    assert.ok(Number.isFinite(loaded.state.keys[0].issued));
  });

  test("v6 state survives a load unchanged (pairCode, pausePairing true, keys) and stays silent", () => {
    const current = {
      v: 6,
      pairCode: "135790",
      pausePairing: true,
      keys: [{ h: __test.sha256hex(KEY), issued: 5, lastUsed: nowMs(),
        lastIp: "192.168.1.50", device: "phone-a", name: "Pixel 9" }],
      owner: "34".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(current));
    writeFileSync(__test.paths.log, "");
    for (let i = 0; i < 2; i += 1) {
      const loaded = __test.loadState();
      assert.equal(loaded.ok, true, loaded.error);
      assert.equal(loaded.state.v, 6);
      assert.equal(loaded.state.pairCode, "135790");
      assert.equal(loaded.state.pausePairing, true);
      assert.deepEqual(loaded.state.keys, current.keys);
      assert.equal(loaded.state.owner, current.owner);
    }
    assert.equal(readFileSync(__test.paths.log, "utf8"), "", "a clean v6 load logs nothing");
  });

  test("v6 missing pausePairing normalises to false; non-boolean pausePairing normalises to false", () => {
    const base = { v: 6, pairCode: "112233", keys: [], owner: "44".repeat(16) };
    writeFileSync(__test.paths.state, JSON.stringify(base));
    const missing = __test.loadState();
    assert.equal(missing.ok, true, missing.error);
    assert.equal(missing.state.pausePairing, false);
    assert.equal(missing.state.pairCode, "112233");
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pausePairing, false, "normalised value saved");
    writeFileSync(__test.paths.state, JSON.stringify({ ...base, pausePairing: "yes" }));
    const nonBool = __test.loadState();
    assert.equal(nonBool.ok, true, nonBool.error);
    assert.equal(nonBool.state.pausePairing, false);
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pausePairing, false);
    writeFileSync(__test.paths.state, JSON.stringify({ ...base, pausePairing: 1 }));
    assert.equal(__test.loadState().state.pausePairing, false);
  });

  test("v6 with an invalid pairCode becomes a fresh blank state, saved", () => {
    for (const bad of ["12345", "1234567", "abcdef", 123456, null, ""]) {
      const invalid = { v: 6, pairCode: bad, pausePairing: true, keys: [{ h: __test.sha256hex(KEY), issued: 1, lastUsed: nowMs() }], owner: "55".repeat(16) };
      writeFileSync(__test.paths.state, JSON.stringify(invalid));
      writeFileSync(__test.paths.log, "");
      const loaded = __test.loadState();
      assert.equal(loaded.ok, true, String(bad) + " " + loaded.error);
      assert.equal(loaded.state.v, 6);
      assert.match(loaded.state.pairCode, /^\d{6}$/);
      assert.notEqual(loaded.state.pairCode, bad);
      assert.deepEqual(loaded.state.keys, [], "keys cleared for " + String(bad));
      assert.equal(loaded.state.owner === "55".repeat(16), false, "fresh owner for " + String(bad));
      assert.equal(loaded.state.pausePairing, false);
      assert.deepEqual(JSON.parse(readFileSync(__test.paths.state, "utf8")), loaded.state, "saved for " + String(bad));
      assert.match(readFileSync(__test.paths.log, "utf8"), /clear/i, "logged as cleared for " + String(bad));
    }
  });

  test("v4 (older) and v7 (invalid) versions become a fresh blank v6 state, saved and logged as cleared", () => {
    const old = {
      v: 4,
      pin: { salt: "11".repeat(16), hash: "22".repeat(32), at: 1 },
      keys: [{ h: __test.sha256hex(KEY), issued: 1, lastUsed: 1 }],
      devices: [{ id: "phone-1", token: "plaintext-token", name: "old", pairedAt: 1 }],
      pending: [{ id: "phone-2", token: "plaintext-token" }],
    };
    const future = { v: 7, pairCode: "123456", pausePairing: true, keys: [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs() }], owner: "78".repeat(16) };
    for (const legacy of [old, future]) {
      writeFileSync(__test.paths.state, JSON.stringify(legacy));
      writeFileSync(__test.paths.log, "");
      const loaded = __test.loadState();
      assert.equal(loaded.ok, true, loaded.error);
      assert.equal(loaded.state.v, 6);
      assert.match(loaded.state.pairCode, /^\d{6}$/);
      assert.equal(typeof loaded.state.pausePairing, "boolean");
      assert.deepEqual(loaded.state.keys, []);
      assert.match(loaded.state.owner, /^[0-9a-f]{32}$/);
      assert.notEqual(loaded.state.owner, legacy.owner, "fail-closed mints a fresh owner token");
      assert.equal("devices" in loaded.state, false);
      assert.equal("pending" in loaded.state, false);
      assert.equal("pin" in loaded.state, false);
      assert.deepEqual(JSON.parse(readFileSync(__test.paths.state, "utf8")), loaded.state);
      const lines = readFileSync(__test.paths.log, "utf8").split("\n").filter(Boolean);
      assert.equal(lines.length, 1, "one cleared log line");
      assert.match(lines[0], /clear/i);
    }
  });

  test("v6 key TTL pruning still runs on load", () => {
    const stale = nowMs() - __test.constants.KEY_TTL - 1000;
    const state = {
      v: 6,
      pairCode: "221144",
      pausePairing: false,
      keys: [
        { h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(), lastIp: null, device: "phone-a", name: "A" },
        { h: __test.sha256hex(OTHER_KEY), issued: stale, lastUsed: stale, lastIp: null, device: "phone-b", name: "B" },
      ],
      owner: "66".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(state));
    writeFileSync(__test.paths.log, "");
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.state.keys.length, 1);
    assert.equal(loaded.state.keys[0].h, __test.sha256hex(KEY));
    assert.match(readFileSync(__test.paths.log, "utf8"), /state keys pruned 1/);
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).keys.length, 1);
  });

  test("stateAfterResetFlag never restores PIN fields; it stays v6-shaped", () => {
    const st = { v: 6, pairCode: "334455", pausePairing: true, keys: [{ h: __test.sha256hex(KEY), issued: 1, lastUsed: 2 }], owner: "77".repeat(16) };
    const out = __test.stateAfterResetFlag(st, ["node", "x.mjs", "--reset"]);
    assert.equal(out.v, 6);
    for (const f of ["pin", "pinClaim", "pinResetNeeded"]) assert.equal(f in out, false, "no " + f);
    assert.equal(out.pairCode, st.pairCode);
    assert.equal(out.pausePairing, true);
    assert.deepEqual(out.keys, st.keys);
    assert.equal(out.owner, st.owner);
    assert.equal(__test.stateAfterResetFlag(st, ["node", "x.mjs"]), st, "no flag returns the state untouched");
  });

  test("v6 constants: STATE_VERSION 6, key TTLs and lockout parameters unchanged", () => {
    assert.equal(__test.constants.STATE_VERSION, 6);
    assert.equal(__test.constants.KEY_TTL, 180 * 24 * 60 * 60 * 1000);
    assert.equal(__test.constants.KEY_ROTATE_AFTER, 45 * 24 * 60 * 60 * 1000);
    assert.equal(__test.constants.KEY_COOKIE_MAX_AGE, 180 * 24 * 60 * 60);
    assert.equal(__test.constants.KEY_CAP, 16);
    assert.equal(__test.constants.AUTH_FAIL_MAX, 5);
    assert.equal(__test.constants.AUTH_WINDOW_MS, 5 * 60 * 1000);
    assert.equal(__test.constants.AUTH_LOCKOUT_MS, 15 * 60 * 1000);
    assert.equal(__test.constants.AUTH_GLOBAL_FAIL_MAX, 10);
    assert.equal(__test.constants.AUTH_GLOBAL_WINDOW_MS, 15 * 60 * 1000);
    assert.equal(__test.constants.AUTH_GLOBAL_LOCKOUT_MS, 15 * 60 * 1000);
  });
});

describe("tray spawn", { concurrency: false }, () => {
  const EXE = join(PKG_DIR, "tray", "oc-phone-link-tray.exe");

  function trayCapture() {
    const calls = [];
    const child = {
      killCalls: 0,
      unrefCalls: 0,
      on() { return child; },
      once() { return child; },
      kill() { child.killCalls += 1; },
      unref() { child.unrefCalls += 1; },
    };
    const fn = (...args) => { calls.push(args); return child; };
    return { calls, child, fn };
  }
  function trayArgs(callArgs) {
    const exe = callArgs.find((a) => typeof a === "string");
    const opts = callArgs.find((a) => a && typeof a === "object" && !Array.isArray(a));
    return { exe, opts: opts || {} };
  }
  const good = () => ({ platform: "win32", env: process.env, exeExists: true, testSeam: false });

  test("trayPlan is a pure guard: win32, opt-out value, TEST_SEAM and missing exe", () => {
    assert.equal(typeof __test.trayPlan, "function");
    assert.ok(__test.trayPlan(good()), "win32 + exe + no opt-out plans a spawn");
    assert.ok(!__test.trayPlan({ ...good(), platform: "linux" }), "non-win32 never spawns");
    assert.ok(!__test.trayPlan({ ...good(), platform: "darwin" }), "non-win32 never spawns");
    assert.ok(!__test.trayPlan({ ...good(), env: { ...process.env, OC_PHONE_LINK_TRAY: "0" } }), "OC_PHONE_LINK_TRAY=0 opts out");
    assert.ok(__test.trayPlan({ ...good(), env: { ...process.env, OC_PHONE_LINK_TRAY: "1" } }), "only exact 0 opts out");
    assert.ok(__test.trayPlan({ ...good(), env: { ...process.env, OC_PHONE_LINK_TRAY: "" } }), "empty value does not opt out");
    assert.ok(!__test.trayPlan({ ...good(), testSeam: true }), "test seam suppresses spawn");
    assert.ok(!__test.trayPlan({ ...good(), exeExists: false }), "missing exe suppresses spawn");
  });

  test("startTray spawns the bundled exe with merged env, stdio ignore, hidden window and unref; stopTray kills and clears", () => {
    const cap = trayCapture();
    const prev = __test.setTraySpawn(cap.fn);
    try {
      __test.startTray(good());
      assert.equal(cap.calls.length, 1, "spawn called once");
      const { exe, opts } = trayArgs(cap.calls[0]);
      assert.equal(exe, EXE, "spawns tray/oc-phone-link-tray.exe beside beacon.mjs");
      assert.equal(opts.stdio, "ignore");
      assert.equal(opts.windowsHide, true);
      assert.ok(opts.env && typeof opts.env === "object", "spawn carries an env");
      assert.equal(opts.env.OC_PHONE_LINK_DATA_DIR, __test.paths.data);
      assert.equal(opts.env.OC_PHONE_LINK_PORT_BASE, process.env.OC_PHONE_LINK_PORT_BASE);
      const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "PATH";
      assert.ok(pathKey in opts.env, "inherits the parent process env");
      assert.equal(cap.child.unrefCalls, 1, "child is unref'd");
      assert.equal(__test.trayChild(), cap.child, "child tracked");
      __test.stopTray();
      assert.equal(cap.child.killCalls, 1, "stopTray kills the child");
      assert.equal(__test.trayChild(), null, "reference cleared");
    } finally { __test.stopTray(); __test.setTraySpawn(prev); }
  });

  test("startTray launches nothing for non-win32, OC_PHONE_LINK_TRAY=0, TEST_SEAM or missing exe", () => {
    __test.stopTray();
    assert.equal(__test.trayChild() ?? null, null, "no leftover tray before the guard checks");
    const cap = trayCapture();
    const prev = __test.setTraySpawn(cap.fn);
    try {
      __test.startTray({ ...good(), platform: "linux" });
      __test.startTray({ ...good(), platform: "darwin" });
      __test.startTray({ ...good(), env: { ...process.env, OC_PHONE_LINK_TRAY: "0" } });
      __test.startTray({ ...good(), testSeam: true });
      __test.startTray({ ...good(), exeExists: false });
      assert.equal(cap.calls.length, 0, "no spawn under any guard");
      assert.equal(__test.trayChild() ?? null, null);
    } finally { __test.setTraySpawn(prev); }
  });

  test("tray spawn failure is swallowed and logged without secrets", () => {
    const prev = __test.setTraySpawn(() => { throw new Error("spawn EACCES"); });
    try {
      const before = existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "";
      assert.doesNotThrow(() => __test.startTray(good()));
      const after = existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "";
      const added = after.slice(before.length);
      assert.match(added, /tray/i, "spawn failure logged");
      assert.equal(__test.trayChild() ?? null, null, "no child tracked after failed spawn");
      assert.ok(!added.includes(__test.getState().owner), "no owner token in log");
      assert.ok(!added.includes(__test.getState().pairCode), "no pair code in log");
    } finally { __test.setTraySpawn(prev); __test.stopTray(); }
  });

  test("packaging guard: the bundled tray exe ships in files[] and is a real, plausible-size binary", () => {
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8"));
    const rel = "tray/oc-phone-link-tray.exe";
    assert.ok(Array.isArray(pkg.files), "package.json has a files[] allowlist");
    assert.ok(pkg.files.includes(rel), "files[] ships " + rel);
    assert.equal(__test.trayExe, EXE, "TRAY_EXE resolves to the packaged exe");
    assert.ok(existsSync(EXE), "the exe exists at " + EXE);
    const size = statSync(EXE).size;
    assert.ok(size > 1024 * 1024, "exe is larger than 1 MiB (got " + size + " bytes)");
    assert.ok(size < 4 * 1024 * 1024, "exe is under the 4 MB build cap (got " + size + " bytes)");
  });

  test("quiet spawn: the tray spawn path writes to neither stdout nor stderr, and repeated startTray spawns once", () => {
    __test.stopTray();
    const cap = trayCapture();
    const prev = __test.setTraySpawn(cap.fn);
    const origOut = process.stdout.write;
    const origErr = process.stderr.write;
    let outWrites = 0;
    let errWrites = 0;
    try {
      process.stdout.write = () => { outWrites += 1; return true; };
      process.stderr.write = () => { errWrites += 1; return true; };
      const first = __test.startTray(good());
      const second = __test.startTray(good());
      assert.equal(first, cap.child, "startTray tracks the child");
      assert.equal(second, cap.child, "a second startTray returns the same tracked child");
      assert.equal(cap.calls.length, 1, "activation-only: one spawn no matter how often startTray runs");
      assert.equal(__test.trayChild(), cap.child, "tracked child unchanged");
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
      __test.stopTray();
      __test.setTraySpawn(prev);
    }
    assert.equal(outWrites, 0, "tray spawn wrote nothing to stdout");
    assert.equal(errWrites, 0, "tray spawn wrote nothing to stderr");
    const { opts } = trayArgs(cap.calls[0]);
    assert.equal(opts.stdio, "ignore", "tray child never inherits stdio");
    assert.equal(opts.windowsHide, true, "tray child never opens a console window");
  });
});


describe("pair-code protocol on the HTTPS agent", { concurrency: false }, () => {
  test("/pair with the right code mints a 48-hex key, keeps existing keys, rotates the code, rejects the old code and logs no secrets", async () => {
      const st = __test.getState();
      const oldCode = st.pairCode;
      const r = await pairReq(oldCode, { device: "phone-b", name: "Pixel 10" });
      assert.equal(r.statusCode, 200, String(r.body));
      const j = JSON.parse(r.body);
      assert.deepEqual(Object.keys(j).sort(), ["key", "ok"], "response carries only ok and key");
      assert.equal(j.ok, true);
      assert.match(j.key, /^[0-9a-f]{48}$/, "24 random bytes as 48 hex");
      assert.equal(st.keys.length, 2, "existing device key kept, new key appended");
      assert.equal(st.keys[0].h, __test.sha256hex(KEY), "existing key record untouched");
      const rec = st.keys[1];
      assert.equal(rec.h, __test.sha256hex(j.key));
      assert.equal(rec.device, "phone-b");
      assert.equal(rec.name, "Pixel 10");
      assert.equal(rec.lastIp, "192.168.1.50");
      assert.ok(Number.isFinite(rec.issued) && Number.isFinite(rec.lastUsed));
      assert.match(st.pairCode, /^\d{6}$/);
      assert.notEqual(st.pairCode, oldCode, "pairCode rotated after pairing");
      assert.deepEqual(JSON.parse(readFileSync(__test.paths.state, "utf8")), st, "state saved");
      const oldTry = await pairReq(oldCode, {}, nextIp());
      assert.equal(oldTry.statusCode, 401, String(oldTry.body));
      assert.deepEqual(JSON.parse(oldTry.body), { ok: false, error: "bad-code" });
      const oldKey = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
      assert.equal(oldKey.statusCode, 200, "existing key still works after pairing");
      const newKey = await call(__test.handleAgent, { headers: keyHeaders(j.key) });
      assert.equal(newKey.statusCode, 200, "new key works");
      const logs = readFileSync(__test.paths.log, "utf8");
      assert.ok(!logs.includes(oldCode), "old pair code never logged");
      assert.ok(!logs.includes(st.pairCode), "new pair code never logged");
      assert.ok(!logs.includes(j.key), "minted key never logged");
      assert.ok(!logs.includes(st.owner), "owner token never logged");
  });

  test("/pair caps device and name at 128 chars, turning longer values into null", async () => {
    const r1 = await pairReq(__test.getState().pairCode, { device: "d".repeat(129), name: "n".repeat(129) });
    assert.equal(r1.statusCode, 200, String(r1.body));
    const rec1 = __test.getState().keys.at(-1);
    assert.equal(rec1.device, null);
    assert.equal(rec1.name, null);
    const r2 = await pairReq(__test.getState().pairCode, { device: "d".repeat(128), name: "n".repeat(128) });
    assert.equal(r2.statusCode, 200, String(r2.body));
    const rec2 = __test.getState().keys.at(-1);
    assert.equal(rec2.device, "d".repeat(128));
    assert.equal(rec2.name, "n".repeat(128));
  });

  test("/pair caps keys at 16 dropping the oldest record", async () => {
    const st = __test.getState();
    st.keys = Array.from({ length: 16 }, (_, i) => ({ h: __test.sha256hex("k" + i),
      issued: nowMs() - 1000 + i, lastUsed: nowMs(), lastIp: null, device: "d" + i, name: null }));
    writeFileSync(__test.paths.state, JSON.stringify(st));
    const r = await pairReq(st.pairCode);
    assert.equal(r.statusCode, 200, String(r.body));
    assert.equal(st.keys.length, 16);
    assert.equal(st.keys.some((k) => k.h === __test.sha256hex("k0")), false, "oldest dropped");
    assert.equal(st.keys.some((k) => k.h === __test.sha256hex("k15")), true, "newer existing keys kept");
    assert.equal(st.keys.at(-1).h, __test.sha256hex(JSON.parse(r.body).key));
  });

  test("/pair rejects wrong and malformed codes with 401 bad-code and leaves state untouched", async () => {
    const st = __test.getState();
    const before = JSON.stringify(st);
    const badCodes = [wrongCode(), "12345", "abcdef", "", undefined, 123456];
    for (let i = 0; i < badCodes.length; i += 1) {
      const body = badCodes[i] === undefined ? {} : { code: badCodes[i] };
      const r = await call(__test.handleAgent, { url: "/pair", method: "POST", ip: "203.0.113." + (i + 1) }, body);
      assert.equal(r.statusCode, 401, JSON.stringify(badCodes[i]) + " " + r.body);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "bad-code" });
    }
    assert.equal(JSON.stringify(st), before, "state untouched by failed codes");
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pairCode, st.pairCode);
  });

  test("malformed codes count as failed guesses toward the per-IP lockout", async () => {
    const ip = "203.0.113.50";
    for (let i = 0; i < 4; i += 1) {
      const r = await pairReq(wrongCode(), {}, ip);
      assert.equal(r.statusCode, 401, r.body);
    }
    const fifth = await pairReq("123", {}, ip);
    assert.equal(fifth.statusCode, 401, fifth.body);
    const blocked = await pairReq(__test.getState().pairCode, {}, ip);
    assert.equal(blocked.statusCode, 429, "the malformed fifth guess armed the lockout: " + blocked.body);
    assert.equal(JSON.parse(blocked.body).error, "throttled");
  });

  test("pausePairing blocks /pair before code comparison, does not count as a failed guess, and resume works", async () => {
    const st = __test.getState();
    st.pausePairing = true;
    writeFileSync(__test.paths.state, JSON.stringify(st));
    const code = st.pairCode;
    for (let i = 0; i < 12; i += 1) {
      const r = await pairReq(i % 2 ? wrongCode() : code, {}, "198.51.100." + (10 + i));
      assert.equal(r.statusCode, 403, "paused attempt " + i + ": " + r.body);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "pairing-paused" });
    }
    assert.equal(st.keys.length, 1, "no key minted while paused");
    assert.equal(st.pairCode, code, "code not rotated while paused");
    const resume = await lbPost("/pairing", { enabled: true });
    assert.equal(resume.statusCode, 200, String(resume.body));
    assert.deepEqual(JSON.parse(resume.body), { ok: true, pairingEnabled: true });
    assert.equal(st.pausePairing, false);
    const ok = await pairReq(code, {}, "198.51.100.40");
    assert.equal(ok.statusCode, 200, "resumed pairing accepts the code; paused attempts counted toward nothing: " + ok.body);
    assert.match(JSON.parse(ok.body).key, /^[0-9a-f]{48}$/);
  });

  test("POST /pair responds even when request close beats the handler (Bun)", async () => {
    async function pairCloseEarly(code) {
      const q = mockReq({ url: "/pair", method: "POST", ip: "192.168.1.60" });
      const s = mockRes();
      const pending = __test.handleAgent(q, s);
      q.emit("data", JSON.stringify({ code }));
      q.emit("close");
      q.emit("end");
      const settled = await Promise.race([
        Promise.resolve(pending).then(() => "done"),
        new Promise((r) => setTimeout(() => r("timeout"), 3000)),
      ]);
      assert.equal(settled, "done", "handler must settle, not hang silently");
      return s;
    }
    const wrong = await pairCloseEarly(wrongCode());
    assert.equal(wrong.statusCode, 401, String(wrong.body));
    assert.equal(JSON.parse(wrong.body).error, "bad-code");
    const right = await pairCloseEarly(__test.getState().pairCode);
    assert.equal(right.statusCode, 200, String(right.body));
    assert.match(JSON.parse(right.body).key, /^[0-9a-f]{48}$/);
  });

  test("/pair save failure rolls back the appended key and the old pair code", withBadSaveDir(async () => {
    const st = __test.getState();
    const oldCode = st.pairCode;
    const beforeKeys = st.keys.length;
    const r = await pairReq(oldCode);
    assert.equal(r.statusCode, 500, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: "save-failed" });
    assert.equal(st.keys.length, beforeKeys, "key append rolled back");
    assert.equal(st.pairCode, oldCode, "pair code rotation rolled back");
  }));

  test("rate limit: five wrong codes from one IP arm a 15-minute lockout logged once; expiry frees the IP", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    const ip = "198.51.100.7";
    try {
      for (let i = 0; i < 5; i += 1) {
        const r = await pairReq(wrongCode(), {}, ip);
        assert.equal(r.statusCode, 401, "wrong attempt " + i + ": " + r.body);
        assert.equal(JSON.parse(r.body).error, "bad-code");
      }
      const blocked = await pairReq(__test.getState().pairCode, {}, ip);
      assert.equal(blocked.statusCode, 429, blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
      const retry = JSON.parse(blocked.body).retryAfter;
      assert.ok(retry >= 890 && retry <= 900, "retryAfter " + retry);
      assert.equal(blocked.headers["Retry-After"], String(retry));
      const lockLines = readFileSync(__test.paths.log, "utf8").split("\n").filter((l) => /lockout/i.test(l) && l.includes(ip));
      assert.equal(lockLines.length, 1, "the lockout is logged exactly once for this IP");
      t += __test.constants.AUTH_LOCKOUT_MS + 1;
      const ok = await pairReq(__test.getState().pairCode, {}, ip);
      assert.equal(ok.statusCode, 200, "the right code works after the lockout: " + ok.body);
      assert.match(JSON.parse(ok.body).key, /^[0-9a-f]{48}$/);
    } finally { __test.setClock(); }
  });

  test("rate limit: failures older than five minutes stop counting", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    const ip = "198.51.100.9";
    try {
      for (let i = 0; i < 4; i += 1) {
        const r = await pairReq(wrongCode(), {}, ip);
        assert.equal(r.statusCode, 401, "attempt " + i);
      }
      t += __test.constants.AUTH_WINDOW_MS + 1;
      const fifth = await pairReq(wrongCode(), {}, ip);
      assert.equal(fifth.statusCode, 401, "the window reset the counter, no lockout");
      const ok = await pairReq(__test.getState().pairCode, {}, ip);
      assert.equal(ok.statusCode, 200, "the right code is still accepted");
    } finally { __test.setClock(); }
  });

  test("global budget: rotating IPs trip a lock, refuse even the right code, and expire cleanly", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      for (let i = 0; i < 10; i += 1) {
        const r = await pairReq(wrongCode(), {}, "198.51.100." + (22 + i));
        assert.equal(r.statusCode, 401, "rotating wrong attempt " + i + ": " + r.body);
      }
      const blockedCorrect = await pairReq(__test.getState().pairCode, {}, "198.51.100.32");
      assert.equal(blockedCorrect.statusCode, 429, "the eleventh source is globally locked: " + blockedCorrect.body);
      assert.equal(JSON.parse(blockedCorrect.body).error, "throttled");
      const retry = JSON.parse(blockedCorrect.body).retryAfter;
      assert.ok(retry >= 890 && retry <= 900, "global retryAfter " + retry);
      assert.equal(blockedCorrect.headers["Retry-After"], String(retry));
      const blockedWrong = await pairReq(wrongCode(), {}, "198.51.100.33");
      assert.equal(blockedWrong.statusCode, 429, "a wrong code from a new source is locked too");
      assert.ok(__test.constants.AUTH_GLOBAL_FAIL_MAX >= 10 && __test.constants.AUTH_GLOBAL_FAIL_MAX <= 50);
      assert.ok(__test.constants.AUTH_GLOBAL_LOCKOUT_MS >= __test.constants.AUTH_LOCKOUT_MS);
      t += __test.constants.AUTH_GLOBAL_LOCKOUT_MS + 1;
      const after = await pairReq(__test.getState().pairCode, {}, "198.51.100.34");
      assert.equal(after.statusCode, 200, "the right code works after the global lock: " + after.body);
      assert.match(JSON.parse(after.body).key, /^[0-9a-f]{48}$/);
    } finally { __test.setClock(); }
  });

  test("global budget: per-IP-arming failures still count globally", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      for (let i = 0; i < 5; i += 1) {
        const r = await pairReq(wrongCode(), {}, "198.51.100.70");
        assert.equal(r.statusCode, 401, "first source wrong attempt " + i + ": " + r.body);
      }
      for (let i = 0; i < 5; i += 1) {
        const r = await pairReq(wrongCode(), {}, "198.51.100.71");
        assert.equal(r.statusCode, 401, "second source wrong attempt " + i + ": " + r.body);
      }
      const blocked = await pairReq(__test.getState().pairCode, {}, "198.51.100.72");
      assert.equal(blocked.statusCode, 429, "the two per-IP-arming failures counted toward the global lock: " + blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
    } finally { __test.setClock(); }
  });

  test("global budget: a success resets the count, and lock expiry does not instantly re-lock", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      for (let i = 0; i < 4; i += 1) assert.equal((await pairReq(wrongCode(), {}, "198.51.100.40")).statusCode, 401);
      for (let i = 0; i < 4; i += 1) assert.equal((await pairReq(wrongCode(), {}, "198.51.100.41")).statusCode, 401);
      assert.equal((await pairReq(wrongCode(), {}, "198.51.100.42")).statusCode, 401, "ninth wrong code under the budget");
      const success = await pairReq(__test.getState().pairCode, {}, "198.51.100.43");
      assert.equal(success.statusCode, 200, "right code succeeds after nine fails: " + success.body);
      const afterSuccess = await pairReq(wrongCode(), {}, "198.51.100.44");
      assert.equal(afterSuccess.statusCode, 401, "one attacker fail after success");
      const stillOpen = await pairReq(__test.getState().pairCode, {}, "198.51.100.45");
      assert.equal(stillOpen.statusCode, 200, "one post-success fail does not lock everyone: " + stillOpen.body);
      __test.clearLimits();
      for (let i = 0; i < 9; i += 1) assert.equal((await pairReq(wrongCode(), {}, "198.51.100." + (46 + i))).statusCode, 401);
      assert.equal((await pairReq(__test.getState().pairCode, {}, "198.51.100.55")).statusCode, 200);
      for (let i = 0; i < 9; i += 1) assert.equal((await pairReq(wrongCode(), {}, "198.51.100." + (56 + i))).statusCode, 401);
      const tenth = await pairReq(wrongCode(), {}, "198.51.100.65");
      assert.equal(tenth.statusCode, 401, "the tenth post-success fail derives and arms");
      const blocked = await pairReq(__test.getState().pairCode, {}, "198.51.100.66");
      assert.equal(blocked.statusCode, 429, "the tenth fail locks the global budget: " + blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
      t += __test.constants.AUTH_GLOBAL_LOCKOUT_MS + 1;
      const single = await pairReq(wrongCode(), {}, "198.51.100.67");
      assert.equal(single.statusCode, 401, "one fail after lock expiry does not instantly re-lock");
      const after = await pairReq(__test.getState().pairCode, {}, "198.51.100.68");
      assert.equal(after.statusCode, 200, "the right code works after one post-expiry fail: " + after.body);
    } finally { __test.setClock(); }
  });

  test("flag-absent import cannot clear an armed global lock", async () => {
    const subDir = mkdtempSync(join(tmpdir(), "ocpl-noflag-"));
    const script = [
      'import { EventEmitter } from "node:events";',
      'delete process.env.OC_PHONE_LINK_TEST;',
      'const { __test } = await import(process.env.OCPL_BEACON_FILE);',
      'function mockReq(o) { const q = new EventEmitter(); q.url = o.url; q.method = o.method || "GET"; q.headers = o.headers || {}; q.socket = { remoteAddress: o.ip }; q.resume = () => {}; q.pipe = () => {}; return q; }',
      'function mockRes() { const s = new EventEmitter(); s.writeHead = (c, h) => { s.statusCode = c; s.headers = h; }; s.end = (b) => { s.body = b; }; return s; }',
      'async function call(fn, o, p) { const q = mockReq(o); const s = mockRes(); const pending = fn(q, s); if (p !== undefined) { q.emit("data", JSON.stringify(p)); q.emit("end"); } if (pending && typeof pending.then === "function") await pending; return s; }',
      'const code = __test.getState().pairCode;',
      'const wrong = code === "000000" ? "111111" : "000000";',
      'for (let i = 0; i < 10; i += 1) { const r = await call(__test.handleAgent, { url: "/pair", method: "POST", ip: "203.0.113." + (10 + i) }, { code: wrong }); if (r.statusCode !== 401) { console.log("WRONG", i, r.statusCode, r.body); process.exit(3); } }',
      '__test.clearLimits();',
      '__test.setClock(() => Date.now() + 3600000);',
      '__test.setUpstreamTimeout(1);',
      '__test.setBindRetryDelay(1);',
      '__test.setState(__test.freshState());',
      'const blocked = await call(__test.handleAgent, { url: "/pair", method: "POST", ip: "203.0.113.99" }, { code });',
      'console.log("RESULT", blocked.statusCode, blocked.body);',
      'if (blocked.statusCode !== 429) process.exit(4);',
      'console.log("FLAG_ABSENT_LOCK_HELD");',
    ].join("\n");
    const env = { ...process.env, OC_PHONE_LINK_TEST: "", OCPL_BEACON_FILE: new URL("./beacon.mjs", import.meta.url).href, OC_PHONE_LINK_DATA_DIR: subDir, OC_PHONE_LINK_BIND_HOST: "127.0.0.1", OC_PHONE_LINK_NO_UDP: "1" };
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env, timeout: 120000 });
    assert.equal(child.status, 0, "subprocess: " + child.stdout + child.stderr);
    assert.match(child.stdout, /FLAG_ABSENT_LOCK_HELD/);
    assert.match(child.stdout, /RESULT 429/);
  });
});


describe("loopback control API", { concurrency: false }, () => {
  test("POST /pairing pauses and resumes pairing, persists, and rejects invalid bodies with 400 invalid", async () => {
    const pause = await lbPost("/pairing", { enabled: false });
    assert.equal(pause.statusCode, 200, String(pause.body));
    assert.deepEqual(JSON.parse(pause.body), { ok: true, pairingEnabled: false });
    assert.equal(__test.getState().pausePairing, true);
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pausePairing, true);
    const status = await call(__test.handleLoopback, { url: "/status", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(JSON.parse(status.body).pairingEnabled, false);
    const resume = await lbPost("/pairing", { enabled: true });
    assert.equal(resume.statusCode, 200, String(resume.body));
    assert.deepEqual(JSON.parse(resume.body), { ok: true, pairingEnabled: true });
    assert.equal(__test.getState().pausePairing, false);
    for (const bad of [{}, { enabled: "yes" }, { enabled: 1 }, { enabled: 0 }, { enabled: null }]) {
      const r = await lbPost("/pairing", bad);
      assert.equal(r.statusCode, 400, JSON.stringify(bad) + " " + r.body);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "invalid" });
    }
    assert.equal(__test.getState().pausePairing, false, "invalid bodies changed nothing");
  });

  test("/pairing save failure rolls back pausePairing and returns 500 save-failed", withBadSaveDir(async () => {
    const r = await lbPost("/pairing", { enabled: false });
    assert.equal(r.statusCode, 500, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: "save-failed" });
    assert.equal(__test.getState().pausePairing, false, "pause rolled back");
  }));

  test("POST /rotate mints a different 6-digit code, persists it and invalidates the old one", async () => {
    const st = __test.getState();
    const old = st.pairCode;
    const r = await lbPost("/rotate", {});
    assert.equal(r.statusCode, 200, String(r.body));
    const j = JSON.parse(r.body);
    assert.equal(j.ok, true);
    assert.match(j.pairCode, /^\d{6}$/);
    assert.notEqual(j.pairCode, old);
    assert.equal(st.pairCode, j.pairCode);
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pairCode, j.pairCode, "persisted");
    const oldTry = await pairReq(old, {}, nextIp());
    assert.equal(oldTry.statusCode, 401, String(oldTry.body));
    assert.equal(JSON.parse(oldTry.body).error, "bad-code");
    const ok = await pairReq(j.pairCode, {}, nextIp());
    assert.equal(ok.statusCode, 200, "new code pairs: " + ok.body);
  });

  test("/rotate clears failed-attempt state (per-IP and global)", async () => {
    const ip = "198.51.100.31";
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await pairReq(wrongCode(), {}, ip)).statusCode, 401);
    }
    const r1 = await lbPost("/rotate", {});
    assert.equal(r1.statusCode, 200, String(r1.body));
    const code1 = JSON.parse(r1.body).pairCode;
    const one = await pairReq(wrongCode(), {}, ip);
    assert.equal(one.statusCode, 401, "first fail after rotate: " + one.body);
    const ok = await pairReq(code1, {}, ip);
    assert.equal(ok.statusCode, 200, "the four pre-rotate failures were cleared: " + ok.body);

    __test.clearLimits();
    for (let i = 0; i < 9; i += 1) {
      assert.equal((await pairReq(wrongCode(), {}, "198.51.100." + (140 + i))).statusCode, 401);
    }
    const r2 = await lbPost("/rotate", {});
    assert.equal(r2.statusCode, 200, String(r2.body));
    const code2 = JSON.parse(r2.body).pairCode;
    const oneMore = await pairReq(wrongCode(), {}, "198.51.100.120");
    assert.equal(oneMore.statusCode, 401, "first fail after rotate: " + oneMore.body);
    const ok2 = await pairReq(code2, {}, "198.51.100.121");
    assert.equal(ok2.statusCode, 200, "the nine pre-rotate failures were cleared globally: " + ok2.body);
  });

  test("/rotate save failure rolls back the code and returns 500 save-failed", withBadSaveDir(async () => {
    const old = __test.getState().pairCode;
    const r = await lbPost("/rotate", {});
    assert.equal(r.statusCode, 500, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: "save-failed" });
    assert.equal(__test.getState().pairCode, old, "rotation rolled back");
  }));

  test("GET /status returns pairCode, pairingEnabled, URLs, device ids without hashes, and a live upstream boolean", async () => {
    const st = __test.getState();
    st.keys.push({ h: __test.sha256hex(OTHER_KEY), issued: nowMs(), lastUsed: nowMs(), lastIp: "192.168.1.51", device: "phone-b", name: "Pixel 10" });
    const iface = { address: "192.168.1.50", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.168.1.50/24" };
    __test.setNetworkInterfaces(() => ({ Ethernet: [iface] }));
    const upstream = createHttpServer((_q, res) => { res.writeHead(200); res.end("up"); });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    try {
      const r = await call(__test.handleLoopback, { url: "/status", ip: "127.0.0.1", headers: ownerHeaders() });
      assert.equal(r.statusCode, 200, String(r.body));
      const j = JSON.parse(r.body);
      assert.equal(j.ok, true);
      assert.equal(j.version, PACKAGE_VERSION);
      assert.equal(j.pairCode, st.pairCode);
      assert.equal(j.pairingEnabled, true);
      assert.equal(j.httpsPort, HTTPS_PORT);
      assert.equal(j.proxyPort, PROXY_PORT);
      assert.equal(j.url, "https://192.168.1.50:" + PROXY_PORT);
      assert.deepEqual(j.urls, ["https://192.168.1.50:" + PROXY_PORT]);
      assert.equal(typeof j.upstream, "boolean");
      assert.equal(j.upstream, true, "upstream live probe reports up while the upstream listens");
      assert.equal(Array.isArray(j.devices), true);
      assert.equal(j.devices.length, 2);
      const d = j.devices.find((x) => x.device === "phone-a");
      assert.ok(d, "device list carries phone-a");
      assert.deepEqual(Object.keys(d).sort(), ["device", "id", "issued", "lastIp", "lastUsed", "name"]);
      assert.equal(d.id, __test.sha256hex(KEY).slice(0, 16), "id is the first 16 hex of the key hash");
      assert.equal(d.name, "Pixel 9");
      assert.equal(d.lastIp, "192.168.1.50");
      assert.equal(Number.isFinite(d.issued) && Number.isFinite(d.lastUsed), true);
      assert.ok(!r.body.includes(__test.sha256hex(KEY)), "full hash never leaves /status");
      assert.ok(!r.body.includes(__test.sha256hex(OTHER_KEY)), "full hash never leaves /status");
      assert.ok(!r.body.includes(KEY) && !r.body.includes(OTHER_KEY), "raw keys never appear");
      assert.ok(!r.body.includes(st.owner), "owner token never appears");
      await close(upstream);
      const down = await call(__test.handleLoopback, { url: "/status", ip: "127.0.0.1", headers: ownerHeaders() });
      assert.equal(down.statusCode, 200);
      assert.equal(JSON.parse(down.body).upstream, false, "upstream is a live boolean, false when the upstream is closed");
    } finally {
      __test.setNetworkInterfaces();
      __test.setUpstreamPort(HTTPS_PORT);
      try { await close(upstream); } catch {}
    }
  });

  test("/status falls back to the loopback proxy URL without a LAN address; paused sets pairingEnabled false", async () => {
    try {
      __test.setNetworkInterfaces(() => ({}));
      __test.getState().pausePairing = true;
      const r = await call(__test.handleLoopback, { url: "/status", ip: "127.0.0.1", headers: ownerHeaders() });
      assert.equal(r.statusCode, 200, String(r.body));
      const j = JSON.parse(r.body);
      assert.equal(j.url, "https://127.0.0.1:" + PROXY_PORT);
      assert.deepEqual(j.urls, ["https://127.0.0.1:" + PROXY_PORT]);
      assert.equal(j.pairingEnabled, false);
      assert.equal(j.pairCode, __test.getState().pairCode);
    } finally { __test.setNetworkInterfaces(); }
  });

  test("POST /revoke { id } revokes the single key whose hash starts with id, case-insensitively", async () => {
    const otherHash = addOtherKey();
    const id = otherHash.slice(0, 16);
    const r = await lbPost("/revoke", { id: id.toUpperCase() });
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 1, keys: 1 });
    const st = __test.getState();
    assert.equal(st.keys.length, 1);
    assert.equal(st.keys[0].h, __test.sha256hex(KEY));
    const revoked = await call(__test.handleAgent, { headers: keyHeaders(OTHER_KEY) });
    assert.equal(revoked.statusCode, 401);
    assert.equal(JSON.parse(revoked.body).error, "pair");
    const kept = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(kept.statusCode, 200);
    const miss = await lbPost("/revoke", { id: "ffffffffffffffff" });
    assert.equal(miss.statusCode, 200, String(miss.body));
    assert.deepEqual(JSON.parse(miss.body), { ok: true, revoked: 0, keys: 1 });
  });

  test("POST /revoke { key } revokes the one key whose full hash matches", async () => {
    const otherHash = addOtherKey();
    const r = await lbPost("/revoke", { key: otherHash });
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 1, keys: 1 });
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(OTHER_KEY) })).statusCode, 401);
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(KEY) })).statusCode, 200);
  });

  test("POST /revoke with no target or an empty id revokes every key", async () => {
    addOtherKey();
    const r = await lbPost("/revoke", {});
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 2, keys: 0 });
    assert.deepEqual(__test.getState().keys, []);
    for (const k of [KEY, OTHER_KEY]) {
      const s = await call(__test.handleAgent, { headers: keyHeaders(k) });
      assert.equal(s.statusCode, 401);
      assert.equal(JSON.parse(s.body).error, "pair");
    }
    const st = __test.getState();
    st.keys = [
      { h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(), lastIp: null, device: "phone-a", name: "A" },
      { h: __test.sha256hex(OTHER_KEY), issued: nowMs(), lastUsed: nowMs(), lastIp: null, device: "phone-b", name: "B" },
    ];
    writeFileSync(__test.paths.state, JSON.stringify(st));
    const empty = await lbPost("/revoke", { id: "" });
    assert.equal(empty.statusCode, 200, String(empty.body));
    assert.deepEqual(JSON.parse(empty.body), { ok: true, revoked: 2, keys: 0 }, "empty id revokes all");
  });

  test("/revoke save failure rolls back and returns 500 save-failed with keys kept", withBadSaveDir(async () => {
    const otherHash = addOtherKey();
    const r = await lbPost("/revoke", { key: otherHash });
    assert.equal(r.statusCode, 500, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: "save-failed", revoked: false, keys: 2 });
    assert.equal(__test.getState().keys.length, 2, "keys rolled back");
    const still = await call(__test.handleAgent, { headers: keyHeaders(OTHER_KEY) });
    assert.equal(still.statusCode, 200, "the key still works after the failed save");
  }));

  test("agent POST /revoke is owner-only, revokes by full hash and empty means all", async () => {
    const otherHash = addOtherKey();
    const nonOwner = await call(__test.handleAgent, { url: "/revoke", method: "POST", ip: "192.168.1.50" }, { key: otherHash });
    assert.equal(nonOwner.statusCode, 403);
    assert.deepEqual(JSON.parse(nonOwner.body), { ok: false, error: "owner-only" });
    const nonLocalOwner = await agentOwnerPost("/revoke", { key: otherHash }, "192.168.1.50");
    assert.equal(nonLocalOwner.statusCode, 403, "owner post is loopback only");
    const one = await agentOwnerPost("/revoke", { key: otherHash });
    assert.equal(one.statusCode, 200, String(one.body));
    assert.deepEqual(JSON.parse(one.body), { ok: true, revoked: 1, keys: 1 });
    const all = await agentOwnerPost("/revoke", {});
    assert.equal(all.statusCode, 200, String(all.body));
    assert.deepEqual(JSON.parse(all.body), { ok: true, revoked: 1, keys: 0 });
    const after = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(after.statusCode, 401);
    assert.equal(JSON.parse(after.body).error, "pair");
  });

  test("agent POST /revoke { id } revokes only the targeted key, not every key", async () => {
    const otherHash = addOtherKey();
    const id = otherHash.slice(0, 16);
    const r = await agentOwnerPost("/revoke", { id: id.toUpperCase() });
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 1, keys: 1 });
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(OTHER_KEY) })).statusCode, 401);
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(KEY) })).statusCode, 200);
  });

  test("POST /revoke rejects malformed targets on both routes without revoking keys", async () => {
    addOtherKey();
    for (const body of [{ id: 123 }, { key: 123 }, { id: "xyz" }, { id: ["ab"] }, null]) {
      const loop = await lbPost("/revoke", body);
      assert.equal(loop.statusCode, 400, "loopback " + JSON.stringify(body) + " -> " + loop.body);
      assert.deepEqual(JSON.parse(loop.body), { ok: false, error: "invalid" });
      const agent = await agentOwnerPost("/revoke", body);
      assert.equal(agent.statusCode, 400, "agent " + JSON.stringify(body) + " -> " + agent.body);
      assert.deepEqual(JSON.parse(agent.body), { ok: false, error: "invalid" });
    }
    assert.equal(__test.getState().keys.length, 2, "no key was revoked");
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(KEY) })).statusCode, 200);
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(OTHER_KEY) })).statusCode, 200);
  });

  test("POST /reset revokes all keys, rotates the code, keeps owner and keeps pausePairing", async () => {
    const st = __test.getState();
    const owner = st.owner;
    const old = st.pairCode;
    addOtherKey();
    st.pausePairing = true;
    writeFileSync(__test.paths.state, JSON.stringify(st));
    const r = await lbPost("/reset", {});
    assert.equal(r.statusCode, 200, String(r.body));
    const j = JSON.parse(r.body);
    assert.equal(j.ok, true);
    assert.match(j.pairCode, /^\d{6}$/);
    assert.notEqual(j.pairCode, old);
    assert.deepEqual(st.keys, []);
    assert.equal(st.owner, owner, "owner kept");
    assert.equal(st.pausePairing, true, "pausePairing kept when paused");
    assert.equal(st.pairCode, j.pairCode);
    assert.equal(JSON.parse(readFileSync(__test.paths.state, "utf8")).pairCode, j.pairCode, "persisted");
    for (const k of [KEY, OTHER_KEY]) {
      const s = await call(__test.handleAgent, { headers: keyHeaders(k) });
      assert.equal(s.statusCode, 401);
      assert.equal(JSON.parse(s.body).error, "pair");
    }
    const pausedPair = await pairReq(j.pairCode, {}, nextIp());
    assert.equal(pausedPair.statusCode, 403, "reset did not clear pausePairing");
    assert.deepEqual(JSON.parse(pausedPair.body), { ok: false, error: "pairing-paused" });
    await lbPost("/pairing", { enabled: true });
    const a = await agentOwnerPost("/reset", {});
    assert.equal(a.statusCode, 200, String(a.body));
    const aj = JSON.parse(a.body);
    assert.match(aj.pairCode, /^\d{6}$/);
    assert.notEqual(aj.pairCode, j.pairCode);
    assert.equal(st.owner, owner);
    assert.equal(st.pausePairing, false, "pausePairing kept when unpaused");
    assert.deepEqual(st.keys, []);
  });

  test("/reset clears failed-attempt counts", async () => {
    for (let i = 0; i < 9; i += 1) {
      const w = await pairReq(wrongCode(), {}, "198.51.100." + (150 + i));
      assert.equal(w.statusCode, 401, w.body);
    }
    const r = await lbPost("/reset", {});
    assert.equal(r.statusCode, 200, String(r.body));
    const newCode = JSON.parse(r.body).pairCode;
    const one = await pairReq(wrongCode(), {}, "198.51.100.190");
    assert.equal(one.statusCode, 401, "global counter was cleared; one wrong code does not lock");
    const ok = await pairReq(newCode, {}, "198.51.100.191");
    assert.equal(ok.statusCode, 200, "the new code pairs after reset: " + ok.body);
    assert.match(JSON.parse(ok.body).key, /^[0-9a-f]{48}$/);
  });

  test("loopback /setup is 404", async () => {
    const r = await lbPost("/setup", { pin: "1234" });
    assert.equal(r.statusCode, 404, String(r.body));
  });
});

describe("agent surface: removed routes, public pairing info, auth gating", { concurrency: false }, () => {
  test("POST /setup, GET/POST /auth are 404; POST /request stays 410", async () => {
    const setup = await call(__test.handleAgent, { url: "/setup", method: "POST", ip: "192.168.1.50" }, { pin: "1234" });
    assert.equal(setup.statusCode, 404, String(setup.body));
    assert.equal(JSON.parse(setup.body).ok, false);
    for (const method of ["GET", "POST"]) {
      const auth = await call(__test.handleAgent, { url: "/auth", method, ip: "192.168.1.50" }, method === "POST" ? { pin: "1234", code: "123456" } : undefined);
      assert.equal(auth.statusCode, 404, method + " /auth " + auth.body);
      assert.equal(JSON.parse(auth.body).ok, false);
    }
    const req = await call(__test.handleAgent, { url: "/request", method: "POST" }, { device: "x" });
    assert.equal(req.statusCode, 410);
    assert.deepEqual(JSON.parse(req.body), { ok: false, error: "retired" });
  });

  test("plain GET / and /info need a device key or owner cookie; no key gives 401 pair", async () => {
    for (const url of ["/", "/info"]) {
      for (const ip of ["127.0.0.1", "::1", "192.168.1.50"]) {
        const no = await call(__test.handleAgent, { url, ip });
        assert.equal(no.statusCode, 401, url + " from " + ip);
        assert.deepEqual(JSON.parse(no.body), { ok: false, error: "pair" });
      }
      const withKey = await call(__test.handleAgent, { url, headers: keyHeaders(KEY) });
      assert.equal(withKey.statusCode, 200, url + " with key");
      const withOwner = await call(__test.handleAgent, { url, headers: ownerHeaders() });
      assert.equal(withOwner.statusCode, 200, url + " with owner cookie");
      const wrong = await call(__test.handleAgent, { url, headers: keyHeaders("wrong") });
      assert.equal(wrong.statusCode, 401, url + " wrong key");
      assert.deepEqual(JSON.parse(wrong.body), { ok: false, error: "pair" });
    }
    const info = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    const j = JSON.parse(info.body);
    assert.equal(j.v, 2);
    for (const f of ["password", "paired", "owner", "pairCode", "code"]) assert.equal(j[f], undefined, f + " not exposed");
    assert.equal(typeof j.devices, "number");
    assert.ok(!info.body.includes(process.env.OC_PHONE_LINK_PASSWORD));
    assert.ok(!__test.payload().toString().includes(process.env.OC_PHONE_LINK_PASSWORD));
    assert.ok(!__test.payload().toString().includes(__test.getState().pairCode));
  });

  test("the owner cookie unlocks /info but never the proxy", async () => {
    const asOwner = await call(__test.handleAgent, { headers: ownerHeaders() });
    assert.equal(asOwner.statusCode, 200);
    for (const ip of ["127.0.0.1", "192.168.1.50"]) {
      const ownerProxy = await call(__test.proxy, { headers: ownerHeaders(), ip });
      assert.equal(ownerProxy.statusCode, 401, ip);
      assert.deepEqual(JSON.parse(ownerProxy.body), { ok: false, error: "pair" });
      const noKey = await call(__test.proxy, { ip });
      assert.equal(noKey.statusCode, 401, ip);
      assert.deepEqual(JSON.parse(noKey.body), { ok: false, error: "pair" });
    }
  });

  test("gate needs a device key; owner cookie needs the owner option; upgrade without a key is 401 pair", () => {
    assert.equal(__test.gate(mockReq({ ip: "127.0.0.1" })), "pair");
    assert.equal(__test.gate(mockReq({ ip: "::1" })), "pair");
    assert.equal(__test.gate(mockReq({ headers: ownerHeaders() })), "pair");
    assert.equal(__test.gate(mockReq({ headers: ownerHeaders() }), { owner: true }), null);
    assert.equal(__test.gate(mockReq({ headers: keyHeaders(KEY) })), null);
    const sock = new EventEmitter();
    const bytes = [];
    sock.write = (b) => { bytes.push(String(b)); };
    sock.end = (b) => { if (b) bytes.push(String(b)); };
    sock.destroy = () => {};
    __test.upgradeProxy(mockReq({ url: "/ws", headers: {}, ip: "127.0.0.1" }), sock, Buffer.alloc(0));
    const wire = bytes.join("");
    assert.match(wire, /^HTTP\/1\.1 401 Unauthorized/);
    assert.match(wire, /"error":"pair"/);
  });

  test("L3 stored key: 10 fresh-session requests, 0 pair prompts", async () => {
    for (let i = 0; i < 10; i += 1) {
      const s = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
      assert.equal(s.statusCode, 200, "header request " + i);
      assert.notEqual(JSON.parse(s.body).error, "pair");
    }
    const viaCookie = await call(__test.handleAgent, { headers: { cookie: "ocpl_key=" + KEY } });
    assert.equal(viaCookie.statusCode, 200);
    const viaQuery = await call(__test.handleAgent, { url: "/info?ocpl_key=" + KEY });
    assert.equal(viaQuery.statusCode, 200);
  });

  test("L3 cookie is secure, http-only, strict and persistent", () => {
    assert.match(__test.cookieAttrs, /Secure/);
    assert.match(__test.cookieAttrs, /HttpOnly/);
    assert.match(__test.cookieAttrs, /SameSite=Strict/);
    assert.match(__test.cookieAttrs, /Max-Age=15552000/);
    const h = {};
    __test.addCookie(h, "ocpl_key", KEY);
    assert.equal(h["set-cookie"].length, 1);
    assert.match(h["set-cookie"][0], /^ocpl_key=/);
    assert.match(h["set-cookie"][0], /Max-Age=15552000/);
    assert.match(__test.ownerCookieAttrs, /HttpOnly/);
    assert.match(__test.ownerCookieAttrs, /SameSite=Strict/);
    assert.doesNotMatch(__test.ownerCookieAttrs, /Secure/);
  });

  test("a key cookie renews its expiry from the clock on every use", async () => {
    const day = 24 * 60 * 60 * 1000;
    let t = nowMs();
    __test.setClock(() => t);
    const first = {};
    __test.addCookie(first, "ocpl_key", KEY);
    const firstLine = first["set-cookie"][0];
    assert.match(firstLine, /Max-Age=15552000/);
    const m1 = /Expires=([^;]+)/.exec(firstLine);
    assert.ok(m1, "the cookie carries an absolute expiry");
    const e1 = Date.parse(m1[1]);
    t += 80 * day;
    const later = {};
    __test.addCookie(later, "ocpl_key", KEY);
    const secondLine = later["set-cookie"][0];
    assert.match(secondLine, /Max-Age=15552000/, "the 180-day window is reissued at day 80");
    const m2 = /Expires=([^;]+)/.exec(secondLine);
    assert.ok(m2);
    assert.equal(Date.parse(m2[1]) - e1, 80 * day, "the cookie expiry slid 80 days with the clock");
    const live = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(live.statusCode, 200, "the key is still accepted at day 80");
    t += 11 * day;
    const after = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(after.statusCode, 200, "a key used at day 80 still opens day 91");
    __test.setClock();
  });

  test("L3 key expires after 180 days idle; boundary is inclusive at exactly 180 days", async () => {
    const day = 24 * 60 * 60 * 1000;
    let t = nowMs();
    __test.setClock(() => t);
    try {
      const rec = __test.getState().keys[0];
      rec.issued = t;
      rec.lastUsed = t - 180 * day;
      const at = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
      assert.equal(at.statusCode, 200, "exactly 180 days idle is still valid");
      rec.lastUsed = t - 180 * day - 1;
      const over = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
      assert.equal(over.statusCode, 401, "one ms past 180 days is refused");
      assert.equal(JSON.parse(over.body).error, "pair");
    } finally { __test.setClock(); }
  });

  test("a presented key with an old issue date is not expired by wall clock alone and rotates on use", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - 1000 * 24 * 60 * 60 * 1000;
    st.keys[0].lastUsed = nowMs();
    const r = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(r.statusCode, 200);
    assert.equal(st.keys.length, 2, "rotation minted a replacement on use");
    assert.equal(st.keys[1].device, "phone-a");
  });

  test("L8 rotation on use keeps the old key valid, keeps the tag and records the IP", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - __test.constants.KEY_ROTATE_AFTER - 1;
    const first = await call(__test.handleAgent, { headers: keyHeaders(KEY), ip: "192.168.1.77" });
    assert.equal(first.statusCode, 200);
    assert.equal(st.keys.length, 2, "one new key minted");
    assert.equal(st.keys[1].device, "phone-a");
    assert.equal(st.keys[1].name, "Pixel 9");
    assert.equal(st.keys[1].lastIp, "192.168.1.77");
    const second = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(second.statusCode, 200, "old key still accepted");
    assert.equal(st.keys.length, 2, "no repeat rotation on the old key");
  });

  test("revoke-all fails closed after rotation", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - __test.constants.KEY_ROTATE_AFTER - 1;
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders(KEY) })).statusCode, 200);
    assert.equal(st.keys.length, 2);
    const r = await agentOwnerPost("/revoke", {});
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 2, keys: 0 });
    const after = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(after.statusCode, 401);
    assert.equal(JSON.parse(after.body).error, "pair");
  });

  test("a revoked key returns 401 pair", async () => {
    const r = await agentOwnerPost("/revoke", { key: __test.sha256hex(KEY) });
    assert.equal(r.statusCode, 200, String(r.body));
    assert.deepEqual(__test.getState().keys, []);
    const s = await call(__test.handleAgent, { headers: keyHeaders(KEY) });
    assert.equal(s.statusCode, 401);
    assert.equal(JSON.parse(s.body).error, "pair");
  });

  test("/info?pair=1 is public, returns pairingInfo with pairRequired true, keeps v2 fields and never leaks the pair code", async () => {
    const st = __test.getState();
    const r = await call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.20" });
    assert.equal(r.statusCode, 200, r.body);
    const j = JSON.parse(r.body);
    assert.equal(j.v, 2);
    assert.equal(j.app, "oc-phone-link");
    assert.equal(typeof j.agent, "string");
    assert.equal(typeof j.name, "string");
    assert.equal(typeof j.ts, "number");
    assert.equal(j.pairRequired, true);
    assert.equal("pinRequired" in j, false, "pinRequired dropped");
    assert.equal(j.httpsPort, __test.constants.HTTPS_PORT);
    assert.equal(j.proxyPort, __test.constants.PROXY_PORT);
    assert.ok(Array.isArray(j.urls) && j.urls.length > 0, "LAN URLs present");
    assert.ok(j.urls.every((u) => /^https:\/\//.test(u)));
    assert.ok(Array.isArray(j.agentUrls) && j.agentUrls.length > 0);
    assert.ok(Array.isArray(j.hosts));
    assert.equal(typeof j.fingerprint, "string");
    assert.equal(typeof j.port, "number");
    assert.equal(j.url, "https://" + (j.hosts[0] || "127.0.0.1") + ":" + j.proxyPort);
    assert.equal(j.agentUrl, "https://" + (j.hosts[0] || "127.0.0.1") + ":" + j.httpsPort);
    for (const field of ["pairCode", "code", "pin", "pinRequired", "hash", "salt", "password", "owner", "key", "devices", "paired"]) {
      assert.equal(j[field], undefined, field + " is not exposed");
    }
    assert.ok(!r.body.includes(st.pairCode), "pair code never in public pairing info");
    assert.ok(!r.body.includes(st.owner), "owner token never in public pairing info");
    assert.ok(!r.body.includes(process.env.OC_PHONE_LINK_PASSWORD));
    assert.doesNotMatch(r.body, /"pairCode"|"code"/);
  });

  test("server connection cap is finite", () => {
    assert.equal(__test.constants.MAX_CONNECTIONS, 512);
  });

  test("discovery log line names the answer addresses and logs an unexpected source once", () => {
    __test.clearLimits();
    const src = "203.0.113.77";
    const other = "203.0.113.78";
    const dotEsc = (s) => s.replace(/\./g, "\\.");
    __test.discoveryRequest({ address: src, port: 41337 });
    __test.discoveryRequest({ address: src, port: 41337 });
    __test.discoveryRequest({ address: other, port: 41337 });
    const logs = readFileSync(__test.paths.log, "utf8");
    const list = __test.discoveryAddresses().join(",") || "none";
    assert.equal((logs.match(new RegExp("discovery request " + dotEsc(src) + " answer on", "g")) || []).length, 2);
    assert.equal((logs.match(new RegExp("discovery unexpected source " + dotEsc(src) + " answer on", "g")) || []).length, 1);
    assert.equal((logs.match(new RegExp("discovery unexpected source " + dotEsc(other) + " answer on", "g")) || []).length, 1);
    assert.ok(logs.includes("discovery request " + src + " answer on " + list));
    __test.discoveryRequest({ address: __test.discoveryAddresses()[0] || "127.0.0.1", port: 41337 });
    const after = readFileSync(__test.paths.log, "utf8");
    assert.ok(!after.includes("discovery unexpected source 127.0.0.1"), "loopback is expected");
  });

  test("lanAddresses skips IPv4 link-local 169.254.0.0/16 so the cert SAN stays stable", () => {
    const iface = (address) => ({ address, netmask: "255.255.255.0", family: "IPv4",
      mac: "00:00:00:00:00:00", internal: false, cidr: address + "/24" });
    const withLinkLocal = () => ({
      Ethernet: [iface("192.168.1.50")],
      "Disconnected Adapter": [iface("169.254.12.34"), iface("169.254.0.1")],
      "vEthernet (WSL)": [iface("172.20.0.1")],
    });
    const withoutLinkLocal = () => ({ Ethernet: [iface("192.168.1.50")] });
    try {
      __test.setNetworkInterfaces(withLinkLocal);
      const addrs = __test.lanAddresses(true).map((a) => a.address);
      assert.deepEqual(addrs, ["192.168.1.50"], "link-local addresses are not LAN addresses");
      __test.setNetworkInterfaces(withoutLinkLocal);
      assert.deepEqual(__test.lanAddresses(true).map((a) => a.address), ["192.168.1.50"],
        "the SAN set is unchanged when a disconnected adapter flickers");
      __test.setNetworkInterfaces(withLinkLocal);
      assert.equal(__test.ensureCert(), true);
      const san1 = readFileSync(join(__test.paths.tls, "san.json"), "utf8");
      const fp1 = __test.sha256hex(readFileSync(join(__test.paths.tls, "cert.pem"), "utf8"));
      __test.setNetworkInterfaces(withoutLinkLocal);
      assert.equal(__test.ensureCert(), true);
      assert.equal(readFileSync(join(__test.paths.tls, "san.json"), "utf8"), san1,
        "a flickering link-local address does not change the SAN set");
      assert.equal(__test.sha256hex(readFileSync(join(__test.paths.tls, "cert.pem"), "utf8")), fp1,
        "a flickering link-local address does not rotate the pinned cert");
      const legacy = JSON.parse(san1);
      legacy.ips = Array.from(new Set(legacy.ips.concat("169.254.12.34"))).sort();
      writeFileSync(join(__test.paths.tls, "san.json"), JSON.stringify(legacy));
      __test.setNetworkInterfaces(withLinkLocal);
      assert.equal(__test.ensureCert(), true);
      assert.equal(__test.sha256hex(readFileSync(join(__test.paths.tls, "cert.pem"), "utf8")), fp1,
        "a legacy persisted link-local SAN entry does not rotate the pinned cert");
    } finally {
      __test.setNetworkInterfaces();
      __test.ensureCert();
    }
  });
});


describe("loopback panel and owner auth", { concurrency: false }, () => {
  const panel = () => call(__test.handleLoopback, { url: "/", ip: "127.0.0.1", headers: ownerHeaders() });

  test("panel shows the 6-digit pair code, pause controls, New pair code, device list, revoke and reset without any PIN", async () => {
    const st = __test.getState();
    assert.equal(__test.ensureCert(), true, "cert available so the short fingerprint renders");
    const r = await panel();
    assert.equal(r.statusCode, 200);
    const body = r.body;
    assert.match(body, /<html lang="en">/);
    assert.match(body, /name="viewport"/);
    assert.ok(body.includes(st.pairCode), "the 6-digit pair code is shown");
    assert.match(body, new RegExp("\\b" + st.pairCode + "\\b"));
    assert.match(body, /\/pairing/, "pause control posts /pairing");
    assert.match(body, /\bPause\b/, "Pause control while pairing is enabled");
    assert.doesNotMatch(body, /\bpaused\b/i, "no paused indicator while pairing is enabled");
    assert.match(body, /New pair code/);
    assert.match(body, /\/rotate/);
    assert.ok(body.includes("Pixel 9"), "device name listed");
    assert.ok(body.includes("phone-a"), "device id listed");
    assert.ok(body.includes(__test.sha256hex(KEY).slice(0, 16)), "device revocation id listed");
    assert.match(body, /\/revoke/);
    assert.match(body, /Revoke all/);
    assert.match(body, /Reset pair code/);
    assert.match(body, /\/reset/);
    assert.match(body, /\b[0-9a-f]{4}(?: [0-9a-f]{4}){3}\b/, "a grouped 16-hex short fingerprint is shown");
    assert.match(body, /full fp:/);
    assert.ok(body.includes(":" + HTTPS_PORT + "/info?pair=1"), "manual pairing URL carries the HTTPS port");
    assert.ok(body.includes(":" + __test.constants.UDP_PORT), "Doctor lists the UDP port");
    assert.ok(body.includes(":" + HTTPS_PORT), "Doctor lists the HTTPS port");
    assert.ok(body.includes(":" + PROXY_PORT), "Doctor lists the proxy port");
    assert.ok(body.includes(__test.paths.data), "Doctor names the data folder");
    assert.ok(body.includes(__test.paths.log), "Doctor names the log file");
    assert.ok(!body.includes(process.env.OC_PHONE_LINK_PASSWORD), "never shows the upstream password");
    assert.ok(!body.includes(st.owner), "never shows the owner token");
    assert.ok(!body.includes(KEY), "never shows a raw device key");
    assert.ok(!body.includes(__test.sha256hex(KEY)), "never shows a full device hash");
    assert.doesNotMatch(body, /\bPIN\b/i, "no PIN label anywhere");
    assert.doesNotMatch(body, /<input[^>]*pin/i, "no PIN input");
    assert.doesNotMatch(body, /four[- ]digit|eight[- ]digit|App: version 2\./i, "no old app-version/PIN notes");
    assert.match(body, /releases\/tag\/oc-phone-link-latest/, "footer links the app download");
    assert.match(body, /docs\/GUIDE\.md/, "footer links the guide");
  });

  test("paused panel shows a paused indicator and a Resume control", async () => {
    __test.getState().pausePairing = true;
    const r = await panel();
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /\bpaused\b/i, "paused indicator shown");
    assert.match(r.body, /\bResume\b/, "Resume control shown while paused");
    assert.match(r.body, /\/pairing/);
    assert.ok(r.body.includes(__test.getState().pairCode), "pair code still shown while paused");
  });

  test("empty device list still shows the pair code and no PIN input", async () => {
    __test.getState().keys = [];
    const r = await panel();
    assert.equal(r.statusCode, 200);
    assert.ok(r.body.includes(__test.getState().pairCode));
    assert.doesNotMatch(r.body, /\bPIN\b/i);
    assert.doesNotMatch(r.body, /<input[^>]*pin/i);
  });

  test("loopback: non-owner API calls get 403 owner-only JSON; unauth GET / stays human HTML with log path and no token leak", async () => {
    const owner = __test.getState().owner;
    for (const [path, method] of [["/status", "GET"], ["/pairing", "POST"], ["/rotate", "POST"], ["/revoke", "POST"], ["/reset", "POST"]]) {
      const r = await call(__test.handleLoopback, { url: path, method, ip: "127.0.0.1",
        headers: { "content-type": "application/json" } }, method === "POST" ? {} : undefined);
      assert.equal(r.statusCode, 403, path);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: "owner-only" });
    }
    const bare = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1" });
    assert.equal(bare.statusCode, 403);
    assert.match(bare.body, /Open the panel link printed when OpenCode started/);
    assert.ok(bare.body.includes(__test.paths.log), "the denial names the log file");
    assert.ok(!bare.body.includes(owner), "the denial never leaks the owner token");
    const badTok = await call(__test.handleLoopback, { url: "/?owner=" + "0".repeat(32), ip: "127.0.0.1" });
    assert.equal(badTok.statusCode, 403);
    assert.match(badTok.body, /not valid/);
    assert.match(badTok.body, /127\.0\.0\.1:\d+\/\?owner=/, "the denial shows the panel link shape");
    const redirect = await call(__test.handleLoopback, { url: "/?owner=" + owner, ip: "127.0.0.1" });
    assert.equal(redirect.statusCode, 303);
    assert.equal(redirect.headers.Location, "/");
    const cookieHeader = redirect.headers["set-cookie"];
    assert.ok(cookieHeader, "sets the owner cookie");
    const setC = Array.isArray(cookieHeader) ? cookieHeader.join(";") : String(cookieHeader);
    assert.match(setC, /ocpl_owner=/);
    assert.ok(setC.includes(owner));
    const missing = await call(__test.handleLoopback, { url: "/nope", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(missing.statusCode, 404);
    assert.match(missing.body, /Nothing here\. The panel is at http:\/\/127\.0\.0\.1:\d+\//);
    const remote = await call(__test.handleLoopback, { url: "/", ip: "192.168.1.50", headers: ownerHeaders() });
    assert.equal(remote.statusCode, 403);
    assert.match(remote.body, /only available on this PC/);
  });

  test("unresolved upstream resolution is single-flight, negative-cached, and never blocks the loop", async (t) => {
    const stubDir = buildStubs();
    if (!stubDir) { t.skip("csc.exe unavailable for stub build"); return; }
    const counterDir = mkdtempSync(join(tmpdir(), "ocpl-stubcount-"));
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "Path";
    const oldPath = process.env[pathKey];
    const oldUpstream = process.env.OC_PHONE_LINK_UPSTREAM;
    process.env[pathKey] = stubDir + ";" + oldPath;
    process.env.STUB_SLEEP_MS = "250";
    process.env.STUB_COUNTER_DIR = counterDir;
    delete process.env.OC_PHONE_LINK_UPSTREAM;
    __test.setUpstreamPort(0);
    __test.setPortNegTtl(600);
    let maxDrift = 0;
    let nextTick = Date.now() + 100;
    const iv = setInterval(() => {
      const now = Date.now();
      maxDrift = Math.max(maxDrift, now - nextTick);
      nextTick = now + 100;
    }, 100);
    let turns = 0;
    let resolutionTurns = 0;
    let spinning = false;
    const spin = () => {
      if (!spinning) return;
      turns += 1;
      setImmediate(spin);
    };
    try {
      const pair = () => call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.80" });
      spinning = true;
      setImmediate(spin);
      const results = await Promise.all([pair(), pair()]);
      spinning = false;
      resolutionTurns = turns;
      for (const r of results) {
        assert.equal(r.statusCode, 200, "pairing info: " + r.body);
        const j = JSON.parse(r.body);
        assert.equal(j.port, 28894, "unresolved upstream falls back to the default port");
        assert.equal(j.pairRequired, true);
      }
      await wait(150);
      const within = await pair();
      assert.equal(within.statusCode, 200, "within-window pairing info: " + within.body);
      const netstatWithin = stubCount(counterDir, "netstat");
      const opencodeWithin = stubCount(counterDir, "opencode");
      await wait(700);
      const expired = await pair();
      assert.equal(expired.statusCode, 200, "past-window pairing info: " + expired.body);
      const netstatCount = stubCount(counterDir, "netstat");
      const opencodeCount = stubCount(counterDir, "opencode");
      assert.ok(resolutionTurns >= 5, "upstream resolution stayed async: event loop turned " + resolutionTurns + " times during two sequential 250ms stub spawns (async spawn lets the loop turn many times; a sync/blocking resolution freezes turns at ~0-1)");
      assert.ok(maxDrift < 1000, "100ms timer drift during stub resolution was " + maxDrift + "ms (bound 1000ms)");
      assert.equal(netstatWithin, 1, "single-flight plus negative cache hold netstat spawns to one per window");
      assert.equal(opencodeWithin, 1, "single-flight plus negative cache hold opencode spawns to one per window");
      assert.equal(netstatCount, 2, "past the injected negative TTL netstat resolves again");
      assert.equal(opencodeCount, 2, "past the injected negative TTL opencode resolves again");
    } finally {
      spinning = false;
      clearInterval(iv);
      process.env[pathKey] = oldPath;
      delete process.env.STUB_SLEEP_MS;
      delete process.env.STUB_COUNTER_DIR;
      if (oldUpstream === undefined) delete process.env.OC_PHONE_LINK_UPSTREAM;
      else process.env.OC_PHONE_LINK_UPSTREAM = oldUpstream;
      __test.setPortNegTtl();
      __test.setUpstreamPort(HTTPS_PORT);
    }
  });
});


describe("socket integration", { concurrency: false }, () => {
  test("L7 killed upstream: JSON 502 in <=1s, 5/5; /health names up then down", async () => {
    const upstream = createHttpServer((_q, res) => { res.writeHead(200); res.end("up"); });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const healthy = await httpsGet(HTTPS_PORT, "/health");
      assert.equal(healthy.status, 200);
      const hj = JSON.parse(healthy.body);
      assert.equal(hj.ok, true);
      assert.equal(hj.agent, PACKAGE_VERSION);
      assert.equal(hj.upstream, "up");
      assert.equal(typeof hj.port, "number");
      await close(upstream);
      const times = [];
      for (let i = 0; i < 5; i += 1) {
        const r = await httpsGet(PROXY_PORT, "/dead", { headers: keyHeaders(KEY) });
        times.push(Math.round(r.ms));
        assert.equal(r.status, 502, r.body);
        assert.equal(JSON.parse(r.body).error, "upstream");
      }
      assert.ok(times.every((t) => t <= 1000), "502 times: " + times.join(", ") + " ms");
      const after = await httpsGet(HTTPS_PORT, "/health");
      assert.equal(after.status, 200);
      assert.equal(JSON.parse(after.body).upstream, "down");
    } finally { stop(); await close(upstream); }
  });

  test("ctx upstream port fast path spawns no resolver and pairs over HTTPS with the rotated code", async (t) => {
    const stubDir = buildStubs();
    if (!stubDir) { t.skip("csc.exe unavailable for stub build"); return; }
    const counterDir = mkdtempSync(join(tmpdir(), "ocpl-stubcount-"));
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") || "Path";
    const oldPath = process.env[pathKey];
    const oldUpstream = process.env.OC_PHONE_LINK_UPSTREAM;
    process.env[pathKey] = stubDir + ";" + oldPath;
    process.env.STUB_SLEEP_MS = "2000";
    process.env.STUB_COUNTER_DIR = counterDir;
    delete process.env.OC_PHONE_LINK_UPSTREAM;
    __test.setUpstreamPort(0);
    const stop = startBeacon({ port: 28894 });
    try {
      await waitForHealth();
      const r = await httpsGet(HTTPS_PORT, "/info?pair=1");
      assert.equal(r.status, 200, "pairing info: " + r.body);
      const j = JSON.parse(r.body);
      assert.equal(j.port, 28894, "ctx port wins");
      assert.equal(j.pairRequired, true);
      assert.ok(!r.body.includes(JSON.parse(readFileSync(__test.paths.state, "utf8")).pairCode), "pair code not in pairing info");
      assert.equal(stubCount(counterDir, "netstat"), 0, "ctx port spawns no netstat");
      assert.equal(stubCount(counterDir, "opencode"), 0, "ctx port spawns no opencode");
      const code = JSON.parse(readFileSync(__test.paths.state, "utf8")).pairCode;
      const paired = await httpJson("127.0.0.1", HTTPS_PORT, "POST", "/pair", { code, device: "phone-s", name: "Socket Phone" });
      assert.equal(paired.status, 200, paired.text);
      const key = JSON.parse(paired.text).key;
      assert.match(key, /^[0-9a-f]{48}$/);
      const after = JSON.parse(readFileSync(__test.paths.state, "utf8"));
      assert.match(after.pairCode, /^\d{6}$/);
      assert.notEqual(after.pairCode, code, "pair code rotated on the live beacon");
      const info = await httpsGet(HTTPS_PORT, "/info", { headers: keyHeaders(key) });
      assert.equal(info.status, 200, "minted key opens /info over HTTPS");
    } finally {
      stop();
      process.env[pathKey] = oldPath;
      delete process.env.STUB_SLEEP_MS;
      delete process.env.STUB_COUNTER_DIR;
      if (oldUpstream === undefined) delete process.env.OC_PHONE_LINK_UPSTREAM;
      else process.env.OC_PHONE_LINK_UPSTREAM = oldUpstream;
    }
  });

  test("L7 hung upstream (no response headers) 502s on the connect timeout", async () => {
    const hung = createHttpServer(() => {});
    await listen(hung, 0);
    assert.equal(__test.constants.UPSTREAM_TIMEOUT_MS, 5000, "production upstream timeout default");
    __test.setUpstreamTimeout(300);
    __test.setUpstreamPort(hung.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const r = await httpsGet(PROXY_PORT, "/hung", { headers: keyHeaders(KEY) });
      assert.equal(r.status, 502, r.body);
      assert.equal(JSON.parse(r.body).error, "upstream");
      assert.ok(r.ms >= 250 && r.ms <= 2000, "connect timeout was " + Math.round(r.ms) + " ms");
    } finally { __test.setUpstreamTimeout(); stop(); await close(hung); }
  });

  test("L7 a slow body after headers is not killed", async () => {
    const slow = createHttpServer((_q, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      setTimeout(() => res.end("slow-but-alive"), 900);
    });
    await listen(slow, 0);
    __test.setUpstreamPort(slow.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const r = await httpsGet(PROXY_PORT, "/sse", { headers: keyHeaders(KEY) });
      assert.equal(r.status, 200, r.body);
      assert.equal(r.body, "slow-but-alive");
      assert.ok(r.ms >= 850, "the body arrived after the old 800 ms idle kill: " + Math.round(r.ms));
    } finally { stop(); await close(slow); }
  });

  test("L7 an upgrade is gated, then replays with injected auth and stripped cookies", async () => {
    const upstream = createNetServer();
    let seen = "";
    upstream.on("connection", (sock) => {
      sock.on("data", (c) => {
        seen += c.toString();
        if (seen.includes("\r\n\r\n") && !sock.written) {
          sock.written = true;
          sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nECHO");
        }
      });
    });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const denied = await upgradeGet(PROXY_PORT, "/ws?ocpl_key=leak", {
        connection: "upgrade", upgrade: "websocket",
      });
      assert.equal(denied.status, 401);
      const allowed = await upgradeGet(PROXY_PORT, "/ws?ocpl_key=" + encodeURIComponent(KEY) + "&x=1", {
        connection: "upgrade", upgrade: "websocket",
        "x-ocpl-key": KEY, cookie: "ocpl_owner=secret; session=keep",
      });
      assert.equal(allowed.status, 101);
      assert.match(allowed.data, /ECHO/);
      assert.match(seen, /^GET \/ws\?x=1 HTTP\/1\.1/);
      assert.match(seen, /authorization: Basic /i);
      assert.doesNotMatch(seen, /ocpl_key/i);
      assert.doesNotMatch(seen, /ocpl_owner/i);
      assert.doesNotMatch(seen, /x-ocpl-key/i);
      assert.match(seen, /session=keep/);
    } finally { stop(); await close(upstream); }
  });

  test("L3 Set-Cookie on the proxy response carries Max-Age", async () => {
    const upstream = createHttpServer((_q, res) => { res.writeHead(200); res.end("up"); });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const r = await httpsGet(PROXY_PORT, "/info?ocpl_key=" + KEY, { headers: keyHeaders(KEY) });
      assert.equal(r.status, 200, r.body);
      const cookies = r.headers["set-cookie"] || [];
      assert.ok(cookies.some((c) => /^ocpl_key=/.test(c) && /Max-Age=15552000/.test(c)), JSON.stringify(cookies));
    } finally { stop(); await close(upstream); }
  });

  test("L7 a query-bootstrapped key in Referer never reaches upstream; replies carry no-referrer", async () => {
    let seen = null;
    const upstream = createHttpServer((q, res) => {
      seen = q.headers;
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("up");
    });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const leak = "https://x/?ocpl_key=" + KEY + "&auth_token=leak-me";
      const r = await httpsGet(PROXY_PORT, "/probe", {
        headers: { ...keyHeaders(KEY), referer: leak },
      });
      assert.equal(r.status, 200, r.body);
      assert.equal(r.body, "up");
      assert.ok(seen, "the upstream saw the proxied request");
      assert.equal(seen.referer, undefined, "no Referer reached upstream");
      assert.equal(seen.referrer, undefined, "no Referrer reached upstream");
      assert.ok(!Object.keys(seen).some((k) => /^refer(?:r)?er$/i.test(k)));
      assert.ok(!Object.values(seen).some((v) => String(v).includes(KEY)), "the key URL did not leak upstream");
      assert.equal(r.headers["referrer-policy"], "no-referrer");
    } finally { stop(); await close(upstream); }
  });

  test("L6 bind retry reclaims the port: /health 200 in <=32s, no restart", async () => {
    const holder = createHttpServer((_q, res) => { res.writeHead(200); res.end("holder"); });
    await listen(holder, HTTPS_PORT);
    writeFileSync(__test.paths.log, "");
    assert.equal(__test.constants.BIND_RETRY_MS, 2000, "production bind retry default");
    __test.setBindRetryDelay(200);
    const t0 = performance.now();
    const stop = startBeacon();
    try {
      await pollUntil("beacon bind retry scheduled", () =>
        readFileSync(__test.paths.log, "utf8").includes("https unavailable"));
      assert.ok(readFileSync(__test.paths.log, "utf8").includes("retry in 200ms"),
        "the injected bind retry delay was scheduled");
      await close(holder);
      const answer = await pollUntil("beacon /health after reclaim", async () => {
        const r = await httpsGet(HTTPS_PORT, "/health");
        return r.status === 200 ? r : null;
      }, 32000);
      const ms = Math.round(performance.now() - t0);
      assert.equal(answer && answer.status, 200, "beacon answered /health after the holder died");
      assert.ok(ms <= 32000, "reclaim took " + ms + " ms");
      assert.equal(globalThis[Symbol.for("oc-phone-link.beacon")], stop, "same beacon, no restart");
    } finally { __test.setBindRetryDelay(); stop(); }
  });

  test("tunnel transport binds a plain-HTTP exposed listener with no owner routes", async () => {
    process.env.OC_PHONE_LINK_TRANSPORT = "tunnel";
    const stop = startBeacon();
    try {
      await waitForHealth();
      const port = __test.constants.EXPOSED_PORT;
      await pollUntil("exposed listener", async () => {
        const r = await httpCall(port, "/info");
        return r.status === 200 || r.status === 401 ? r : null;
      });
      const cookies = { cookie: "ocpl_owner=" + __test.getState().owner };
      for (const path of ["/setup", "/reset", "/revoke"]) {
        const r = await httpCall(port, path, {}, { ...cookies, "sec-fetch-site": "same-origin" });
        assert.equal(r.status, 404, path + " " + r.text);
        assert.deepEqual(JSON.parse(r.text), { ok: false, error: "not-here" });
      }
      const pairInfo = await httpCall(port, "/info?pair=1");
      assert.equal(pairInfo.status, 200, pairInfo.text);
      const pj = JSON.parse(pairInfo.text);
      assert.equal(pj.pairRequired, true);
      assert.ok(!pairInfo.text.includes(__test.getState().pairCode));
      const keyed = await httpCall(port, "/info", undefined, { "x-ocpl-key": KEY });
      assert.equal(keyed.status, 200, "the exposed listener serves gated /info");
      const noKey = await httpCall(port, "/info");
      assert.equal(noKey.status, 401);
      assert.equal(JSON.parse(noKey.text).error, "pair");
    } finally {
      stop();
      delete process.env.OC_PHONE_LINK_TRANSPORT;
    }
  });

  test("the certificate SAN reissues when the persisted address set changes", async () => {
    const sanPath = join(DIR, "tls", "san.json");
    assert.equal(existsSync(sanPath), true, "the SAN set is persisted next to the cert");
    const persisted = JSON.parse(readFileSync(sanPath, "utf8"));
    assert.ok(persisted.ips.includes("127.0.0.1"));
    persisted.ips = ["127.0.0.1", "10.9.8.7"];
    writeFileSync(sanPath, JSON.stringify(persisted));
    assert.equal(__test.ensureCert(), true);
    const fresh = JSON.parse(readFileSync(sanPath, "utf8"));
    assert.doesNotMatch(JSON.stringify(fresh.ips), /10\.9\.8\.7/);
    assert.ok(fresh.ips.includes("127.0.0.1"));
    assert.match(readFileSync(join(DIR, "tls", "cert.pem"), "utf8"), /BEGIN CERTIFICATE/);
  });

  test("startup logs the interface addresses discovery answers on", async () => {
    writeFileSync(__test.paths.log, "");
    const stop = startBeacon();
    try {
      await pollUntil("discovery addresses startup log", () => {
        const text = readFileSync(__test.paths.log, "utf8");
        return __test.discoveryAddresses().every((a) => text.includes("discovery addresses " + a)) ? text : null;
      });
      const logs = readFileSync(__test.paths.log, "utf8");
      const addrs = __test.discoveryAddresses();
      assert.match(logs, /discovery addresses /);
      const line = logs.split("\n").find((l) => l.includes("discovery addresses "));
      const named = line.slice(line.indexOf("discovery addresses ") + "discovery addresses ".length).trim();
      assert.equal(named, addrs.length ? addrs.join(",") : "none",
        "the startup line names every address discovery answers on");
      for (const a of addrs) {
        assert.ok(named.split(",").includes(a), a + " is named at startup");
      }
    } finally { stop(); }
  });
});

describe("lifecycle teardown", { concurrency: false }, () => {
  const G = Symbol.for("oc-phone-link.beacon");
  const WIN32 = { platform: "win32", env: process.env, exeExists: true, testSeam: false };
  const clearBeacon = () => {
    const s = globalThis[G];
    if (typeof s === "function") { try { s(); } catch {} }
    globalThis[G] = null;
  };
  function fakeTray() {
    const children = [];
    const spawnFn = () => {
      const child = new EventEmitter();
      child.killCalls = 0;
      child.unrefCalls = 0;
      child.kill = () => { child.killCalls += 1; };
      child.unref = () => { child.unrefCalls += 1; };
      children.push(child);
      return child;
    };
    return { children, spawnFn };
  }

  test("stop() destroys the module-level keep-alive HttpAgent", async () => {
    clearBeacon();
    const stop = startBeacon();
    await waitForHealth();
    agentDestroyCalls = 0;
    stop();
    assert.ok(agentDestroyCalls >= 1, "stop() called agent.destroy() on the keep-alive agent");
  });

  test("stop() calls closeAllConnections() before close() on every server", async () => {
    clearBeacon();
    const stop = startBeacon();
    const up = await waitForAllListeners();
    assert.equal(up.length, 3, "all three listeners answer before teardown");
    serverCloseSeq = [];
    stop();
    assert.ok(serverCloseSeq.includes("all"), "stop() called srv.closeAllConnections()");
    assert.ok(serverCloseSeq.includes("close"), "stop() called srv.close()");
    assert.ok(serverCloseSeq.indexOf("all") < serverCloseSeq.indexOf("close"),
      "closeAllConnections() ran before close(): " + serverCloseSeq.join(","));
  });

  test("a late teardown from an earlier setup cannot stop the reloaded beacon", () => {
    clearBeacon();
    const t1 = plugin.setup({});
    t1();
    const t2 = plugin.setup({});
    const current = globalThis[G];
    assert.equal(typeof current, "function", "the reload started a fresh beacon");
    t1();
    assert.equal(globalThis[G], current, "the stale teardown did not tear down the reloaded beacon");
    t2();
    assert.equal(globalThis[G], null, "the reloaded beacon is torn down by its own teardown");
  });

  test("a late teardown from an earlier setup leaves the reloaded beacon's tray and shared HttpAgent alone", async () => {
    clearBeacon();
    const tray = fakeTray();
    const prevSpawn = __test.setTraySpawn(tray.spawnFn);
    try {
      const t1 = plugin.setup({});
      await waitForHealth();
      const a = __test.startTray(WIN32);
      assert.equal(__test.trayChild(), a, "the first beacon owns tray A");
      const t2 = plugin.setup({});
      await waitForHealth();
      const b = __test.startTray(WIN32);
      assert.equal(__test.trayChild(), b, "the reloaded beacon owns tray B");
      assert.notEqual(b, a, "tray B replaces tray A");
      a.killCalls = 0;
      agentDestroyCalls = 0;
      t1();
      assert.equal(__test.trayChild(), b, "the stale teardown left the reloaded tray tracked");
      assert.equal(a.killCalls, 0, "the stale teardown did not kill tray A again");
      assert.equal(b.killCalls, 0, "the stale teardown did not kill the live tray B");
      assert.equal(agentDestroyCalls, 0, "the stale teardown left the shared keep-alive agent alive");
      assert.equal((await httpsGet(HTTPS_PORT, "/health")).status, 200, "the live beacon still serves");
      t2();
      assert.equal(b.killCalls, 1, "the owning teardown kills its own tray");
      assert.equal(__test.trayChild(), null, "the tray handle is cleared");
      assert.equal(globalThis[G], null, "the beacon handle is cleared");
    } finally { __test.stopTray(); __test.setTraySpawn(prevSpawn); }
  });

  test("a tray that exits clears the tracked handle, logs, and allows a respawn", () => {
    clearBeacon();
    const tray = fakeTray();
    const prevSpawn = __test.setTraySpawn(tray.spawnFn);
    try {
      const a = __test.startTray(WIN32);
      assert.equal(__test.trayChild(), a, "tray A is tracked");
      const before = existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "";
      a.emit("exit", 0, null);
      const added = (existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "").slice(before.length);
      assert.equal(__test.trayChild(), null, "an exited tray is no longer tracked");
      assert.match(added, /tray[^\n]*exit/i, "the tray exit is logged");
      assert.ok(!added.includes(__test.getState().pairCode), "no pair code in the tray exit log");
      assert.ok(!added.includes(__test.getState().owner), "no owner token in the tray exit log");
      const b = __test.startTray(WIN32);
      assert.equal(tray.children.length, 2, "the next startTray spawns a fresh child");
      assert.ok(b && b !== a, "the new child replaces the dead one");
      assert.equal(__test.trayChild(), b, "the new child is tracked");
      a.emit("close", 0, null);
      assert.equal(__test.trayChild(), b, "a stale close from the dead child cannot clear the live handle");
      const before2 = existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "";
      b.emit("exit", 1, null);
      const added2 = (existsSync(__test.paths.log) ? readFileSync(__test.paths.log, "utf8") : "").slice(before2.length);
      assert.equal(__test.trayChild(), null, "the live child's exit clears the handle");
      assert.equal(added2.match(/tray[^\n]*exit/gi)?.length, 1, "exit and close on one child log exactly once");
    } finally { __test.stopTray(); __test.setTraySpawn(prevSpawn); }
  });
});

describe("docs, example config and cached LAN paths", { concurrency: false }, () => {
  const stripJsoncComments = (text) => {
    let out = "";
    let inStr = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (inStr) {
        out += c;
        if (c === "\\") { out += text[i + 1] || ""; i += 1; }
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; out += c; continue; }
      if (c === "/" && text[i + 1] === "/") {
        while (i < text.length && text[i] !== "\n") i += 1;
        out += "\n";
        continue;
      }
      out += c;
    }
    return out;
  };

  test("example config parses, ships in package files, covers every env var the code reads including OC_PHONE_LINK_TRAY", () => {
    const exampleText = readFileSync(new URL("./phone-link.example.jsonc", import.meta.url), "utf8");
    const parsed = JSON.parse(stripJsoncComments(exampleText));
    assert.deepEqual(parsed.plugins, ["oc-phone-link"]);
    assert.ok(parsed.env && typeof parsed.env === "object", "an env block exists");
    const codeText = ["./beacon.mjs", "./index.js"]
      .map((p) => readFileSync(new URL(p, import.meta.url), "utf8")).join("\n");
    const codeVars = [...new Set(codeText.match(/OC_PHONE_LINK_[A-Z_]+/g) || [])].sort();
    assert.ok(codeVars.length >= 7, "env vars found in code: " + codeVars.join(", "));
    for (const v of codeVars) {
      assert.ok(exampleText.includes(v), "example documents " + v);
    }
    assert.ok(codeVars.includes("OC_PHONE_LINK_TRAY"), "beacon reads OC_PHONE_LINK_TRAY");
    assert.ok(exampleText.includes("OC_PHONE_LINK_TRAY"), "example documents the tray opt-out");
    assert.match(exampleText, /OC_PHONE_LINK_TRAY[^\n]*\n?(?:[^\n]*\n){0,4}[^\n]*"0"/, "tray opt-out value 0 is documented");
    assert.ok(exampleText.includes("OPENCODE_SERVER_PASSWORD"), "the password alias is documented");
    for (const k of Object.keys(parsed.env)) {
      assert.ok(codeVars.includes(k), "active example key " + k + " is a real code var (no phantom keys)");
    }
    assert.equal(parsed.env.OC_PHONE_LINK_BIND_HOST, "0.0.0.0", "the one active example value matches the beacon default");
    const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    assert.ok(pkg.files.includes("phone-link.example.jsonc"), "the example ships in the npm package");
  });

  test("README and GUIDE describe the pair-code protocol and carry no stale PIN/no-tray claims", () => {
    const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
    const guide = readFileSync(new URL("./docs/GUIDE.md", import.meta.url), "utf8");
    for (const [name, text] of [["README", readme], ["GUIDE", guide]]) {
      assert.doesNotMatch(text, /four[- ]digit|eight[- ]digit/i, name + " has no old digit-length claims");
      assert.doesNotMatch(text, /\bno tray\b/i, name + " no longer says no tray");
      assert.doesNotMatch(text, /pinRequired/, name + " no longer documents pinRequired");
      assert.doesNotMatch(text, /2\.5\.0/, name + " carries no 2.5.0 pairing requirement");
      assert.doesNotMatch(text, /set (a|the|your) [^.]{0,24}PIN|enter (the|a|your|it) [^.]{0,24}PIN|PIN entry/i,
        name + " does not tell readers to set or enter a PIN");
      assert.match(text, /6-digit|six-digit/i, name + " names the 6-digit pair code");
      assert.match(text, /tray/i, name + " mentions the bundled tray app");
      assert.match(text, /pause/i, name + " mentions pausing pairing");
    }
    assert.match(readme, /one-time|rotates|single-use/i, "README calls the code one-time");
    assert.match(guide, /OC_PHONE_LINK_TRAY/, "GUIDE documents the tray opt-out");
    assert.match(guide, /oc-phone-link (status|code|reset)/, "GUIDE covers the CLI commands");
    assert.match(guide, /state migrated: PIN replaced with pair code; paired devices kept/, "GUIDE records the exact migration log line");
  });

  test("cached LAN paths stay identical: pair=1 twice, payload twice (minus ts), hosts match discovery", async () => {
    const withoutTs = (j) => { const { ts, ...rest } = j; return rest; };
    const a = await call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.30" });
    const b = await call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.30" });
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(b.statusCode, 200, b.body);
    const ja = JSON.parse(a.body);
    const jb = JSON.parse(b.body);
    assert.deepEqual(withoutTs(ja), withoutTs(jb), "repeated pair=1 answers are identical apart from ts");
    assert.deepEqual(ja.hosts, __test.discoveryAddresses(), "pair=1 hosts are the discovery addresses");
    assert.equal(ja.pairRequired, true);
    const expectUrls = (port, fallback) => ja.hosts.length
      ? ja.hosts.map((h) => "https://" + h + ":" + port) : [fallback];
    assert.deepEqual(ja.urls, expectUrls(ja.proxyPort, "https://127.0.0.1:" + ja.proxyPort),
      "proxy URLs derive from the same address list (loopback fallback when none)");
    assert.deepEqual(ja.agentUrls, expectUrls(ja.httpsPort, "https://127.0.0.1:" + ja.httpsPort),
      "agent URLs derive from the same address list (loopback fallback when none)");
    const p1 = JSON.parse(__test.payload().toString());
    const p2 = JSON.parse(__test.payload().toString());
    assert.deepEqual(withoutTs(p1), withoutTs(p2), "repeated discovery payloads are identical apart from ts");
    assert.deepEqual(p1.hosts, __test.discoveryAddresses(), "payload hosts are the discovery addresses");
    assert.deepEqual(__test.discoveryAddresses(), __test.discoveryAddresses());
  });
});
