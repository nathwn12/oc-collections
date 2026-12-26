import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer as createHttpServer, Server as HttpServer } from "node:http";
import { createServer as createNetServer, Server as NetServer } from "node:net";
import { request as httpsRequest, Server as HttpsServer } from "node:https";
import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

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
const PIN = "1234";
const nowMs = () => Date.now();
const ownerHeaders = () => ({ cookie: "ocpl_owner=" + __test.getState().owner });
const keyHeaders = () => ({ "x-ocpl-key": KEY });

async function seed() {
  const st = __test.freshState();
  const salt = "ab".repeat(16);
  st.pin = { salt, hash: (await __test.pinHash(PIN, salt)).toString("hex"), at: nowMs(), len: PIN.length };
  st.keys = [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(),
    lastIp: null, device: "phone-a", name: "Pixel 9" }];
  __test.setState(st);
  writeFileSync(__test.paths.state, JSON.stringify(st));
  __test.clearLimits();
  __test.setClock();
  __test.setUpstreamPort(HTTPS_PORT);
  __test.resetDeriveStats();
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

describe("seam unit tests", { concurrency: false }, () => {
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

  test("L3 stored key: 10 fresh-session requests, 0 PIN prompts", async () => {
    for (let i = 0; i < 10; i += 1) {
      const s = await call(__test.handleAgent, { headers: keyHeaders() });
      assert.equal(s.statusCode, 200, "header request " + i);
      assert.notEqual(JSON.parse(s.body).error, "pin");
    }
    const viaCookie = await call(__test.handleAgent, { headers: { cookie: "ocpl_key=" + KEY } });
    assert.equal(viaCookie.statusCode, 200);
    const viaQuery = await call(__test.handleAgent, { url: "/info?ocpl_key=" + KEY });
    assert.equal(viaQuery.statusCode, 200);
  });

  test("loopback is not auth: no key gets 401 pin on /info and on the proxy", async () => {
    for (const ip of ["127.0.0.1", "::1", "192.168.1.50"]) {
      const info = await call(__test.handleAgent, { ip });
      assert.equal(info.statusCode, 401, ip);
      assert.equal(JSON.parse(info.body).error, "pin");
      const proxied = await call(__test.proxy, { ip });
      assert.equal(proxied.statusCode, 401, ip);
      assert.equal(JSON.parse(proxied.body).error, "pin");
    }
  });

  test("no PIN gives setup; a wrong key gives pin; an owner cookie only unlocks /info", async () => {
    __test.setState({ ...__test.freshState(), keys: [] });
    const setup = await call(__test.handleAgent, { ip: "127.0.0.1" });
    assert.equal(setup.statusCode, 401);
    assert.equal(JSON.parse(setup.body).error, "setup");
    __test.setState({ ...__test.getState(), pin: __test.getState().pin || {
      salt: "ab".repeat(16), hash: "00".repeat(32), at: nowMs() } });
    const wrong = await call(__test.handleAgent, { headers: { "x-ocpl-key": "wrong" } });
    assert.equal(wrong.statusCode, 401);
    assert.equal(JSON.parse(wrong.body).error, "pin");
    const asOwner = await call(__test.handleAgent, { headers: ownerHeaders() });
    assert.equal(asOwner.statusCode, 200, "the owner cookie is accepted on /info");
    const ownerProxy = await call(__test.proxy, { headers: ownerHeaders() });
    assert.equal(ownerProxy.statusCode, 401, "the owner cookie is not a proxy key");
  });

  test("/info and the public payload never carry a password, paired flag or owner", async () => {
    const info = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(info.statusCode, 200);
    const j = JSON.parse(info.body);
    assert.equal(j.v, 2);
    assert.equal(j.password, undefined);
    assert.equal(j.paired, undefined);
    assert.equal(j.owner, undefined);
    assert.ok(!info.body.includes(process.env.OC_PHONE_LINK_PASSWORD));
    assert.equal(typeof j.devices, "number");
    assert.ok(!__test.payload().toString().includes(process.env.OC_PHONE_LINK_PASSWORD));
  });

  test("L3 revoked key returns 401 pin", async () => {
    const r = await call(__test.handleLoopback, { url: "/revoke", method: "POST", ip: "127.0.0.1",
      headers: ownerHeaders() }, { key: __test.sha256hex(KEY) });
    assert.equal(r.statusCode, 303, "panel revoke redirects");
    assert.deepEqual(__test.getState().keys, []);
    const s = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(s.statusCode, 401);
    assert.equal(JSON.parse(s.body).error, "pin");
  });

  test("L3 key expires after 180 days idle", async () => {
    __test.getState().keys[0].lastUsed = nowMs() - __test.constants.KEY_TTL - 1;
    const s = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(s.statusCode, 401);
    assert.equal(JSON.parse(s.body).error, "pin");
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
    assert.ok(m2, "the renewed cookie carries an absolute expiry");
    assert.equal(Date.parse(m2[1]) - e1, 80 * day, "the cookie expiry slid 80 days with the clock");

    const live = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(live.statusCode, 200, "the key is still accepted at day 80");
    t += 11 * day;
    const after = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(after.statusCode, 200, "a key used at day 80 still opens day 91");
    __test.setClock();
  });

  test("v5 legacy string key normalises into a tagged record", async () => {
    const salt = "ab".repeat(16);
    const legacy = {
      v: 5,
      pin: { salt, hash: (await __test.pinHash(PIN, salt)).toString("hex"), at: nowMs(), len: PIN.length },
      keys: [__test.sha256hex(KEY)],
      owner: "0f".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(typeof loaded.state.keys[0], "object");
    assert.equal(loaded.state.keys[0].lastIp, null);
    assert.equal(loaded.state.keys[0].device, null);
    assert.equal(loaded.state.keys[0].name, null);
    assert.ok(Number.isFinite(loaded.state.keys[0].issued));
  });

  test("v4 migration clears PIN and keys and drops devices and pending", async () => {
    const legacy = {
      v: 4,
      pin: { salt: "11".repeat(16), hash: "22".repeat(32), at: 1 },
      keys: [{ h: __test.sha256hex(KEY), issued: 1, lastUsed: 1 }],
      devices: [{ id: "phone-1", token: "plaintext-token", name: "old", pairedAt: 1 }],
      pending: [{ id: "phone-2", token: "plaintext-token" }],
    };
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.state.v, 5);
    assert.equal(loaded.state.pin, null, "a pre-2.1 PIN is never kept");
    assert.deepEqual(loaded.state.keys, [], "pre-2.1 keys are never kept");
    assert.match(loaded.state.owner, /^[0-9a-f]{32}$/);
    assert.equal("devices" in loaded.state, false);
    assert.equal("pending" in loaded.state, false);
    const onDisk = JSON.parse(readFileSync(__test.paths.state, "utf8"));
    assert.deepEqual(onDisk, loaded.state);
    const logs = readFileSync(__test.paths.log, "utf8");
    assert.match(logs, /state migrated: PIN and keys cleared; set a 4-digit PIN on the PC, then pair the phone again/);
    assert.equal((logs.match(/state migrated/g) || []).length, 1, "one migration line only");
  });

  test("a legacy eight-digit PIN is cleared on load; keys and owner survive byte-identically", async () => {
    const salt = "ef".repeat(16);
    const legacy = {
      v: __test.constants.STATE_VERSION,
      pin: { salt, hash: (await __test.pinHash("12345678", salt)).toString("hex"), at: nowMs() },
      pinClaim: { ip: "192.168.1.50", name: "Pixel 9", at: nowMs() },
      keys: [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(),
        lastIp: null, device: "phone-a", name: "Pixel 9" }],
      owner: "0f".repeat(16),
    };
    const keysBefore = JSON.stringify(legacy.keys);
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    writeFileSync(__test.paths.log, "");
    const first = __test.loadState();
    assert.equal(first.ok, true, first.error);
    assert.equal(first.state.pin, null, "the dead PIN is cleared");
    assert.equal(first.state.pinClaim, null, "its claim is cleared too");
    assert.equal(JSON.stringify(first.state.keys), keysBefore, "keys survive byte-identically");
    assert.equal(first.state.owner, legacy.owner, "the owner token survives");
    assert.equal(first.state.v, __test.constants.STATE_VERSION, "the version is untouched");
    assert.equal(first.state.pinResetNeeded, true, "this PIN-less state stays loadable");
    assert.deepEqual(JSON.parse(readFileSync(__test.paths.state, "utf8")), first.state);
    const logs = readFileSync(__test.paths.log, "utf8");
    assert.match(logs, /legacy PIN cleared/);
    assert.match(logs, /set a 4-digit PIN on the PC/);
    assert.match(logs, /paired devices stay paired/);
    assert.equal((logs.match(/state migrated/g) || []).length, 1, "one migration line only");

    writeFileSync(__test.paths.log, "");
    const second = __test.loadState();
    assert.equal(second.ok, true, second.error);
    assert.equal(JSON.stringify(second.state.keys), keysBefore, "a second load clears nothing further");
    assert.equal(second.state.pin, null);
    assert.equal(readFileSync(__test.paths.log, "utf8"), "", "a second load is silent");
  });

  test("a PIN with a recorded length survives a load and a restart unchanged", async () => {
    const salt = "12".repeat(16);
    const current = {
      v: __test.constants.STATE_VERSION,
      pin: { salt, hash: (await __test.pinHash(PIN, salt)).toString("hex"), at: nowMs(), len: PIN.length },
      pinClaim: null,
      keys: [],
      owner: "34".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(current));
    writeFileSync(__test.paths.log, "");
    for (let i = 0; i < 2; i += 1) {
      const loaded = __test.loadState();
      assert.equal(loaded.ok, true, loaded.error);
      assert.deepEqual(loaded.state.pin, current.pin, "the recorded length is kept");
      assert.equal(loaded.state.pin.len, 4);
      assert.equal(loaded.state.pinResetNeeded, undefined);
      __test.setState(loaded.state);
    }
    assert.doesNotMatch(readFileSync(__test.paths.log, "utf8"), /legacy PIN cleared/);
    const panel = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1",
      headers: { cookie: "ocpl_owner=" + current.owner } });
    assert.match(panel.body, /PIN set \(4 digits\)/, "the panel echoes the recorded length");
  });

  test("setPin records the digit length and clears the migration marker", async () => {
    __test.setState(__test.freshState());
    const s = await call(__test.handleAgent,
      { url: "/setup", method: "POST", ip: "192.168.1.50" }, { pin: "4821" });
    assert.equal(s.statusCode, 200, s.body);
    assert.equal(__test.getState().pin.len, 4);
    assert.equal(__test.getState().pinResetNeeded, undefined);
  });

  test("a paired key works before and after a new four-digit PIN follows the migration", async () => {
    const salt = "d0".repeat(16);
    const legacy = {
      v: __test.constants.STATE_VERSION,
      pin: { salt, hash: (await __test.pinHash("87654321", salt)).toString("hex"), at: nowMs() },
      keys: [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs(),
        lastIp: null, device: "phone-a", name: "Pixel 9" }],
      owner: "56".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(legacy));
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    __test.setState(loaded.state);
    __test.clearLimits();

    const before = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(before.statusCode, 200, "the paired key still works right after migration: " + before.body);
    const noPin = await call(__test.handleAgent, { url: "/auth", method: "POST" }, { pin: PIN });
    assert.equal(noPin.statusCode, 409, "a cleared PIN gives no-pin on /auth");
    assert.equal(JSON.parse(noPin.body).error, "no-pin");

    const setup = await call(__test.handleAgent,
      { url: "/setup", method: "POST", ip: "127.0.0.1",
        headers: { ...ownerHeaders(), "content-type": "application/json" } }, { pin: PIN });
    assert.equal(setup.statusCode, 200, setup.body);
    const auth = await call(__test.handleAgent, { url: "/auth", method: "POST", ip: "192.168.1.60" }, { pin: PIN });
    assert.equal(auth.statusCode, 200, auth.body);
    assert.match(JSON.parse(auth.body).key, /^[0-9a-f]{48}$/);
    const after = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(after.statusCode, 200, "the original key still works after a new PIN was set");
  });

  test("POST /auth responds even when request close beats the handler (Bun)", async () => {
    async function authCloseEarly(pin) {
      const q = mockReq({ url: "/auth", method: "POST", ip: "192.168.1.60" });
      const s = mockRes();
      const pending = __test.handleAgent(q, s);
      q.emit("data", JSON.stringify({ pin }));
      q.emit("close");
      q.emit("end");
      const settled = await Promise.race([
        Promise.resolve(pending).then(() => "done"),
        new Promise((r) => setTimeout(() => r("timeout"), 3000)),
      ]);
      assert.equal(settled, "done", "handler must settle, not hang silently");
      return s;
    }
    const wrong = await authCloseEarly("0000");
    assert.equal(wrong.statusCode, 401, String(wrong.body));
    const right = await authCloseEarly(PIN);
    assert.equal(right.statusCode, 200, String(right.body));
    assert.match(JSON.parse(right.body).key, /^[0-9a-f]{48}$/);
  });

  test("a mismatched state version still clears everything fail-closed", async () => {
    const salt = "aa".repeat(16);
    const future = {
      v: __test.constants.STATE_VERSION + 1,
      pin: { salt, hash: (await __test.pinHash(PIN, salt)).toString("hex"), at: nowMs(), len: 4 },
      pinClaim: { ip: "192.168.1.50", name: "Pixel 9", at: nowMs() },
      keys: [{ h: __test.sha256hex(KEY), issued: nowMs(), lastUsed: nowMs() }],
      owner: "78".repeat(16),
    };
    writeFileSync(__test.paths.state, JSON.stringify(future));
    writeFileSync(__test.paths.log, "");
    const loaded = __test.loadState();
    assert.equal(loaded.ok, true, loaded.error);
    assert.equal(loaded.state.pin, null);
    assert.equal(loaded.state.pinClaim, null);
    assert.deepEqual(loaded.state.keys, []);
    assert.match(loaded.state.owner, /^[0-9a-f]{32}$/);
    assert.notEqual(loaded.state.owner, future.owner, "fail-closed mints a fresh owner token");
    assert.equal(loaded.state.pinResetNeeded, undefined);
    assert.match(readFileSync(__test.paths.log, "utf8"), /state migrated: PIN and keys cleared/);
  });

  test("L8 rotation on use keeps the old key valid, keeps the tag and records the IP", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - __test.constants.KEY_ROTATE_AFTER - 1;
    const first = await call(__test.handleAgent, { headers: keyHeaders(), ip: "192.168.1.77" });
    assert.equal(first.statusCode, 200);
    assert.equal(st.keys.length, 2, "one new key minted");
    assert.equal(st.keys[1].device, "phone-a");
    assert.equal(st.keys[1].name, "Pixel 9");
    assert.equal(st.keys[1].lastIp, "192.168.1.77");
    const second = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(second.statusCode, 200, "old key still accepted");
    assert.equal(st.keys.length, 2, "no repeat rotation on the old key");
  });

  test("per-key revoke drops exactly one key", async () => {
    const st = __test.getState();
    const other = "other-key";
    st.keys.push({ h: __test.sha256hex(other), issued: nowMs(), lastUsed: nowMs(),
      lastIp: null, device: "phone-b", name: "Other" });
    const r = await call(__test.handleAgent, { url: "/revoke", method: "POST", ip: "127.0.0.1",
      headers: { ...ownerHeaders(), "content-type": "application/json" } },
      { key: __test.sha256hex(other) });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 1, keys: 1 });
    assert.equal(st.keys.length, 1);
    assert.equal(st.keys[0].h, __test.sha256hex(KEY));
  });

  test("POST /request is retired", async () => {
    const r = await call(__test.handleAgent, { url: "/request", method: "POST" }, { device: "x" });
    assert.equal(r.statusCode, 410);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: "retired" });
  });

  test("gate refuses loopback without a key; owner cookie needs the owner option", () => {
    assert.equal(__test.gate(mockReq({ ip: "127.0.0.1" })), "pin");
    assert.equal(__test.gate(mockReq({ ip: "::1" })), "pin");
    assert.equal(__test.gate(mockReq({ headers: ownerHeaders() })), "pin");
    assert.equal(__test.gate(mockReq({ headers: ownerHeaders() }), { owner: true }), null);
    assert.equal(__test.gate(mockReq({ headers: keyHeaders() })), null);
    assert.equal(__test.constants.PIN_ITER, 600000);
  });

  test("PIN derivations never exceed the global semaphore of 2", async () => {
    const salt = "cd".repeat(16);
    __test.resetDeriveStats();
    const hashes = await Promise.all(Array.from({ length: 5 }, () => __test.pinHash("8765", salt)));
    assert.equal(hashes.length, 5);
    assert.ok(__test.deriveStats().peak <= 2, "peak " + __test.deriveStats().peak);
    assert.equal(__test.deriveStats().total, 5);
  });

  test("an upgrade without a device key is refused with 401", () => {
    const sock = new EventEmitter();
    const bytes = [];
    sock.write = (b) => { bytes.push(String(b)); };
    sock.end = (b) => { if (b) bytes.push(String(b)); };
    sock.destroy = () => {};
    __test.upgradeProxy(mockReq({ url: "/ws", headers: {}, ip: "127.0.0.1" }), sock, Buffer.alloc(0));
    const wire = bytes.join("");
    assert.match(wire, /^HTTP\/1\.1 401 Unauthorized/);
    assert.match(wire, /"error":"pin"/);
  });

  test("four-digit pairing constants and validation pattern", () => {
    assert.equal(__test.pinPattern, "^\\d{4}$");
    assert.equal(__test.constants.AUTH_FAIL_MAX, 5);
    assert.equal(__test.constants.AUTH_WINDOW_MS, 5 * 60 * 1000);
    assert.equal(__test.constants.AUTH_LOCKOUT_MS, 15 * 60 * 1000);
    assert.equal(__test.constants.KEY_TTL, 180 * 24 * 60 * 60 * 1000);
    assert.equal(__test.constants.KEY_COOKIE_MAX_AGE, 180 * 24 * 60 * 60);
    assert.equal(__test.constants.STATE_VERSION, 5, "existing device keys survive the upgrade");
  });

  test("/setup accepts exactly four digits and mints a device key", async () => {
    __test.setState(__test.freshState());
    const s = await call(__test.handleAgent,
      { url: "/setup", method: "POST", ip: "192.168.1.50" },
      { pin: "4821", device: "phone-a", name: "Pixel 9" });
    assert.equal(s.statusCode, 200, s.body);
    assert.match(JSON.parse(s.body).key, /^[0-9a-f]{48}$/);
    assert.equal(__test.getState().keys.length, 1);
    assert.equal(__test.getState().keys[0].device, "phone-a");
  });

  test("three, five and eight digit codes are rejected by /auth, /setup and the panel", async () => {
    for (const pin of ["123", "12345", "12345678"]) {
      const auth = await call(__test.handleAgent, { url: "/auth", method: "POST" }, { pin });
      assert.equal(auth.statusCode, 400, pin + " " + auth.body);
      assert.equal(JSON.parse(auth.body).error, "pin-invalid");
    }
    __test.setState(__test.freshState());
    for (const pin of ["123", "12345", "12345678"]) {
      const setup = await call(__test.handleAgent,
        { url: "/setup", method: "POST", ip: "192.168.1.50" }, { pin });
      assert.equal(setup.statusCode, 400, pin + " " + setup.body);
      assert.equal(JSON.parse(setup.body).error, "pin-invalid");
      const panel = await call(__test.handleLoopback,
        { url: "/setup", method: "POST", ip: "127.0.0.1",
          headers: { ...ownerHeaders(), "content-type": "application/json" } }, { pin });
      assert.equal(panel.statusCode, 400, "panel rejects " + pin);
    }
    assert.equal(__test.getState().pin, null, "no invalid code created a PIN");
  });

  test("rate limit: five wrong PINs then a 429 lockout logged once, expiring after 15 minutes", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    const ip = "198.51.100.7";
    try {
      for (let i = 0; i < 5; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "wrong attempt " + i + ": " + r.body);
      }
      const blocked = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip }, { pin: PIN });
      assert.equal(blocked.statusCode, 429, blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
      const retry = JSON.parse(blocked.body).retryAfter;
      assert.ok(retry >= 890 && retry <= 900, "retryAfter " + retry);
      assert.equal(blocked.headers["Retry-After"], String(retry));
      const logs = readFileSync(__test.paths.log, "utf8");
      assert.equal((logs.match(/auth lockout 198\.51\.100\.7/g) || []).length, 1,
        "the lockout is logged exactly once");
      t += __test.constants.AUTH_LOCKOUT_MS + 1;
      const ok = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip }, { pin: PIN });
      assert.equal(ok.statusCode, 200, "a correct PIN works after the lockout: " + ok.body);
      assert.match(JSON.parse(ok.body).key, /^[0-9a-f]{48}$/);
    } finally { __test.setClock(); }
  });

  test("rate limit: failures older than five minutes stop counting", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    const ip = "198.51.100.9";
    try {
      for (let i = 0; i < 4; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "attempt " + i);
      }
      t += 5 * 60 * 1000 + 1;
      const fifth = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip }, { pin: "0000" });
      assert.equal(fifth.statusCode, 401, "the window reset the counter, no lockout");
      const ok = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip }, { pin: PIN });
      assert.equal(ok.statusCode, 200, "a correct PIN is still accepted");
    } finally { __test.setClock(); }
  });

  test("global PIN budget: rotating IPs trip a lock and stop derivation", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      __test.resetDeriveStats();
      const under = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.20" }, { pin: "0000" });
      assert.equal(under.statusCode, 401, "one wrong PIN under the budget: " + under.body);
      assert.equal(__test.deriveStats().total, 1, "an under-budget attempt still derives");
      const okUnder = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.21" }, { pin: PIN });
      assert.equal(okUnder.statusCode, 200, "a correct PIN under the budget works: " + okUnder.body);
      assert.match(JSON.parse(okUnder.body).key, /^[0-9a-f]{48}$/);
      assert.equal(__test.deriveStats().total, 2);
      __test.clearLimits();
      __test.resetDeriveStats();
      for (let i = 0; i < 10; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100." + (22 + i) }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "rotating wrong attempt " + i + ": " + r.body);
      }
      assert.equal(__test.deriveStats().total, 10, "ten rotating wrong PINs each derived");
      const blockedCorrect = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.32" }, { pin: PIN });
      assert.equal(blockedCorrect.statusCode, 429, "the eleventh source is globally locked: " + blockedCorrect.body);
      assert.equal(JSON.parse(blockedCorrect.body).error, "throttled");
      const retry = JSON.parse(blockedCorrect.body).retryAfter;
      assert.ok(retry >= 890 && retry <= 900, "global retryAfter " + retry);
      assert.equal(blockedCorrect.headers["Retry-After"], String(retry));
      assert.equal(__test.deriveStats().total, 10, "a globally locked attempt must not derive");
      const blockedWrong = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.33" }, { pin: "0000" });
      assert.equal(blockedWrong.statusCode, 429, "a wrong PIN from a new source is locked too: " + blockedWrong.body);
      assert.equal(__test.deriveStats().total, 10, "a globally locked wrong attempt must not derive");
      assert.ok(__test.constants.AUTH_GLOBAL_FAIL_MAX >= 10 && __test.constants.AUTH_GLOBAL_FAIL_MAX <= 50,
        "global threshold " + __test.constants.AUTH_GLOBAL_FAIL_MAX);
      assert.equal(__test.constants.AUTH_GLOBAL_WINDOW_MS, 15 * 60 * 1000);
      assert.ok(__test.constants.AUTH_GLOBAL_LOCKOUT_MS >= __test.constants.AUTH_LOCKOUT_MS,
        "global lock " + __test.constants.AUTH_GLOBAL_LOCKOUT_MS);
      t += __test.constants.AUTH_GLOBAL_LOCKOUT_MS + 1;
      const after = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.34" }, { pin: PIN });
      assert.equal(after.statusCode, 200, "a correct PIN works after the global lock: " + after.body);
      assert.equal(__test.deriveStats().total, 11);
    } finally { __test.setClock(); }
  });

  test("global PIN budget: per-IP-arming failures still count globally", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      __test.resetDeriveStats();
      for (let i = 0; i < 5; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100.70" }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "first source wrong attempt " + i + ": " + r.body);
      }
      for (let i = 0; i < 5; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100.71" }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "second source wrong attempt " + i + ": " + r.body);
      }
      assert.equal(__test.deriveStats().total, 10, "ten wrong PINs each derived");
      const blocked = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.72" }, { pin: PIN });
      assert.equal(blocked.statusCode, 429, "the two per-IP-arming failures counted toward the global lock: " + blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
      assert.equal(__test.deriveStats().total, 10, "a globally locked attempt must not derive");
    } finally { __test.setClock(); }
  });

  test("global PIN budget: owner success resets the count; expiry does not instantly re-lock", async () => {
    let t = nowMs();
    __test.setClock(() => t);
    try {
      for (let i = 0; i < 4; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100.40" }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "source A wrong attempt " + i + ": " + r.body);
      }
      for (let i = 0; i < 4; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100.41" }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "source B wrong attempt " + i + ": " + r.body);
      }
      const ninth = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.42" }, { pin: "0000" });
      assert.equal(ninth.statusCode, 401, "source C ninth wrong PIN: " + ninth.body);
      const owner = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.43" }, { pin: PIN });
      assert.equal(owner.statusCode, 200, "owner PIN succeeds after nine fails: " + owner.body);
      const afterOwner = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.44" }, { pin: "0000" });
      assert.equal(afterOwner.statusCode, 401, "one attacker fail after owner success: " + afterOwner.body);
      const stillOpen = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.45" }, { pin: PIN });
      assert.equal(stillOpen.statusCode, 200, "one post-owner fail does not lock everyone: " + stillOpen.body);
      __test.clearLimits();
      __test.resetDeriveStats();
      for (let i = 0; i < 9; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100." + (46 + i) }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "pre-owner wrong attempt " + i + ": " + r.body);
      }
      const ownerAgain = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.55" }, { pin: PIN });
      assert.equal(ownerAgain.statusCode, 200, "owner PIN succeeds after nine more fails: " + ownerAgain.body);
      for (let i = 0; i < 9; i += 1) {
        const r = await call(__test.handleAgent,
          { url: "/auth", method: "POST", ip: "198.51.100." + (56 + i) }, { pin: "0000" });
        assert.equal(r.statusCode, 401, "post-owner wrong attempt " + i + " is under the budget: " + r.body);
      }
      const tenth = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.65" }, { pin: "0000" });
      assert.equal(tenth.statusCode, 401, "the tenth post-owner fail derives and arms: " + tenth.body);
      assert.equal(__test.deriveStats().total, 20, "9 wrong + owner + 9 wrong + tenth each derived");
      const blocked = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.66" }, { pin: PIN });
      assert.equal(blocked.statusCode, 429, "the tenth post-owner fail locks: " + blocked.body);
      assert.equal(JSON.parse(blocked.body).error, "throttled");
      assert.equal(__test.deriveStats().total, 20, "a globally locked attempt must not derive");
      t += __test.constants.AUTH_GLOBAL_LOCKOUT_MS + 1;
      const single = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.67" }, { pin: "0000" });
      assert.equal(single.statusCode, 401, "one fail after lock expiry does not instantly re-lock: " + single.body);
      const after = await call(__test.handleAgent,
        { url: "/auth", method: "POST", ip: "198.51.100.68" }, { pin: PIN });
      assert.equal(after.statusCode, 200, "a correct PIN works after one post-expiry fail: " + after.body);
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
      'const owner = "ocpl_owner=" + __test.getState().owner;',
      'const setup = await call(__test.handleLoopback, { url: "/setup", method: "POST", ip: "127.0.0.1", headers: { cookie: owner, "content-type": "application/json" } }, { pin: "1234" });',
      'if (setup.statusCode !== 303) { console.log("SETUP", setup.statusCode, setup.body); process.exit(2); }',
      'for (let i = 0; i < 10; i += 1) { const r = await call(__test.handleAgent, { url: "/auth", method: "POST", ip: "203.0.113." + (10 + i) }, { pin: "0000" }); if (r.statusCode !== 401) { console.log("WRONG", i, r.statusCode, r.body); process.exit(3); } }',
      '__test.clearLimits();',
      '__test.setClock(() => Date.now() + 3600000);',
      '__test.setUpstreamTimeout(1);',
      '__test.setBindRetryDelay(1);',
      '__test.setState(__test.freshState());',
      'const blocked = await call(__test.handleAgent, { url: "/auth", method: "POST", ip: "203.0.113.99" }, { pin: "1234" });',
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

  test("server connection cap is finite", () => {
    assert.equal(__test.constants.MAX_CONNECTIONS, 512);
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
    try {
      const pair = () => call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.80" });
      const results = await Promise.all([pair(), pair()]);
      for (const r of results) {
        assert.equal(r.statusCode, 200, "pairing info: " + r.body);
        assert.equal(JSON.parse(r.body).port, 28894, "unresolved upstream falls back to the default port");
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
      console.log("stub spawns netstat/opencode within/past window: " + netstatWithin + "/" + opencodeWithin + " -> " + netstatCount + "/" + opencodeCount + ", drift ms: " + maxDrift);
      assert.ok(maxDrift < 200, "100ms timer drift during stub resolution was " + maxDrift + "ms");
      assert.equal(netstatWithin, 1, "single-flight plus negative cache hold netstat spawns to one per window");
      assert.equal(opencodeWithin, 1, "single-flight plus negative cache hold opencode spawns to one per window");
      assert.equal(netstatCount, 2, "past the injected negative TTL netstat resolves again");
      assert.equal(opencodeCount, 2, "past the injected negative TTL opencode resolves again");
    } finally {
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

  test("key idle expiry boundary: accepted at 180 days exactly, refused after it", async () => {
    const day = 24 * 60 * 60 * 1000;
    let t = nowMs();
    __test.setClock(() => t);
    try {
      const rec = __test.getState().keys[0];
      rec.issued = t;
      rec.lastUsed = t - 180 * day;
      const at = await call(__test.handleAgent, { headers: keyHeaders() });
      assert.equal(at.statusCode, 200, "exactly 180 days idle is still valid");
      rec.lastUsed = t - 180 * day - 1;
      const over = await call(__test.handleAgent, { headers: keyHeaders() });
      assert.equal(over.statusCode, 401, "one ms past 180 days is refused");
      assert.equal(JSON.parse(over.body).error, "pin");
    } finally { __test.setClock(); }
  });

  test("a presented key with an old issue date is not expired by wall clock alone", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - 1000 * 24 * 60 * 60 * 1000;
    st.keys[0].lastUsed = nowMs();
    const r = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(r.statusCode, 200);
    assert.equal(st.keys.length, 2, "rotation minted a replacement on use");
    assert.equal(st.keys[1].device, "phone-a");
  });

  test("revoke-all fails closed after rotation", async () => {
    const st = __test.getState();
    st.keys[0].issued = nowMs() - __test.constants.KEY_ROTATE_AFTER - 1;
    assert.equal((await call(__test.handleAgent, { headers: keyHeaders() })).statusCode, 200);
    assert.equal(st.keys.length, 2);
    const r = await call(__test.handleAgent,
      { url: "/revoke", method: "POST", ip: "127.0.0.1",
        headers: { ...ownerHeaders(), "content-type": "application/json" } }, {});
    assert.equal(r.statusCode, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, revoked: 2, keys: 0 });
    const after = await call(__test.handleAgent, { headers: keyHeaders() });
    assert.equal(after.statusCode, 401);
    assert.equal(JSON.parse(after.body).error, "pin");
  });

  test("/info?pair=1 with a code set exposes LAN URLs, HTTPS port and pinRequired=false, never the code", async () => {
    const r = await call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.20" });
    assert.equal(r.statusCode, 200, r.body);
    const j = JSON.parse(r.body);
    assert.equal(j.v, 2);
    assert.equal(j.pinRequired, false);
    assert.equal(j.httpsPort, __test.constants.HTTPS_PORT);
    assert.equal(j.proxyPort, __test.constants.PROXY_PORT);
    assert.ok(Array.isArray(j.urls) && j.urls.length > 0, "LAN URLs present");
    assert.ok(j.urls.every((u) => /^https:\/\//.test(u)));
    assert.ok(Array.isArray(j.agentUrls) && j.agentUrls.length > 0);
    for (const field of ["pin", "hash", "salt", "password", "owner", "key", "devices", "paired"]) {
      assert.equal(j[field], undefined, field + " is not exposed");
    }
    assert.ok(!r.body.includes(PIN));
    assert.ok(!r.body.includes(process.env.OC_PHONE_LINK_PASSWORD));
  });

  test("/info?pair=1 without a code reports pinRequired=true and plain /info stays gated", async () => {
    __test.setState({ ...__test.freshState(), keys: [] });
    const r = await call(__test.handleAgent, { url: "/info?pair=1", ip: "198.51.100.21" });
    assert.equal(r.statusCode, 200);
    const j = JSON.parse(r.body);
    assert.equal(j.pinRequired, true);
    assert.equal(j.pin, undefined);
    assert.equal(j.hash, undefined);
    const gated = await call(__test.handleAgent, { url: "/info" });
    assert.equal(gated.statusCode, 401, "plain /info keeps its device-key gate");
    assert.equal(JSON.parse(gated.body).error, "setup");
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

describe("socket integration", { concurrency: false }, () => {
  test("L7 killed upstream: JSON 502 in <=1s, 5/5; /health names down state", async () => {
    const upstream = createHttpServer((_q, res) => { res.writeHead(200); res.end("up"); });
    await listen(upstream, 0);
    __test.setUpstreamPort(upstream.address().port);
    const stop = startBeacon();
    try {
      await waitForHealth();
      const healthy = await httpsGet(HTTPS_PORT, "/health");
      assert.equal(healthy.status, 200);
      assert.equal(JSON.parse(healthy.body).upstream, "up");

      await close(upstream);
      const times = [];
      for (let i = 0; i < 5; i += 1) {
        const r = await httpsGet(PROXY_PORT, "/dead", { headers: keyHeaders() });
        times.push(Math.round(r.ms));
        assert.equal(r.status, 502, r.body);
        assert.equal(JSON.parse(r.body).error, "upstream");
      }
      assert.ok(times.every((t) => t <= 1000), "502 times: " + times.join(", ") + " ms");
      const after = await httpsGet(HTTPS_PORT, "/health");
      assert.equal(after.status, 200);
      assert.equal(JSON.parse(after.body).upstream, "down");
      console.log("L7 502 ms: " + times.join(", "));
    } finally { stop(); await close(upstream); }
  });

  test("ctx upstream port fast path spawns no resolver", async (t) => {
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
      assert.equal(JSON.parse(r.body).port, 28894, "ctx port wins");
      assert.equal(stubCount(counterDir, "netstat"), 0, "ctx port spawns no netstat");
      assert.equal(stubCount(counterDir, "opencode"), 0, "ctx port spawns no opencode");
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
      const r = await httpsGet(PROXY_PORT, "/hung", { headers: keyHeaders() });
      assert.equal(r.status, 502, r.body);
      assert.equal(JSON.parse(r.body).error, "upstream");
      assert.ok(r.ms >= 250 && r.ms <= 2000, "connect timeout was " + Math.round(r.ms) + " ms");
      console.log("L7 hung 502 ms: " + Math.round(r.ms));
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
      const r = await httpsGet(PROXY_PORT, "/sse", { headers: keyHeaders() });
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
      const r = await httpsGet(PROXY_PORT, "/info?ocpl_key=" + KEY, { headers: keyHeaders() });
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
        headers: { ...keyHeaders(), referer: leak },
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
      console.log("L6 reclaim ms: " + ms);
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
      const keyed = await httpCall(port, "/info", undefined, { "x-ocpl-key": KEY });
      assert.equal(keyed.status, 200, "the exposed listener serves gated /info");
      const noKey = await httpCall(port, "/info");
      assert.equal(noKey.status, 401);
      assert.equal(JSON.parse(noKey.text).error, "pin");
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
      for (const a of addrs) {
        assert.ok(logs.includes("discovery addresses " + a), a + " is named at startup");
      }
    } finally { stop(); }
  });
});

describe("lifecycle teardown", { concurrency: false }, () => {
  const G = Symbol.for("oc-phone-link.beacon");
  const clearBeacon = () => {
    const s = globalThis[G];
    if (typeof s === "function") { try { s(); } catch {} }
    globalThis[G] = null;
  };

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
    await waitForHealth();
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
});

describe("writer-pass locks: example config, panel first-run, cached paths", { concurrency: false }, () => {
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

  test("example config parses, ships in package files, and covers every env var the code reads", () => {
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
    assert.ok(exampleText.includes("OPENCODE_SERVER_PASSWORD"), "the password alias is documented");
    for (const k of Object.keys(parsed.env)) {
      assert.ok(codeVars.includes(k), "active example key " + k + " is a real code var (no phantom keys)");
    }
    assert.equal(parsed.env.OC_PHONE_LINK_BIND_HOST, "0.0.0.0", "the one active example value matches the beacon default");

    const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    assert.ok(pkg.files.includes("phone-link.example.jsonc"), "the example ships in the npm package");
  });

  test("panel first-run surface: checklist, nav anchors, short code, manual pair URL, Doctor without secrets", async () => {
    assert.equal(__test.ensureCert(), true, "cert available so the short code renders");
    const panel = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(panel.statusCode, 200);
    const body = panel.body;
    assert.match(body, /<html lang="en">/);
    assert.match(body, /name="viewport"/);
    for (const a of ["setup", "pin", "pairing", "devices", "doctor"]) {
      assert.ok(body.includes('href="#' + a + '"'), "nav anchor #" + a);
      assert.ok(body.includes('id="' + a + '"'), "section #" + a);
    }
    assert.match(body, /Setup — do these in order/);
    assert.match(body, /Compare the short code/);
    assert.match(body, /Pair the phone:/);
    assert.match(body, /PIN set \(4 digits\)/);
    assert.match(body, /Short code \(compare with the phone\)/);
    assert.match(body, /\b[0-9a-f]{4}(?: [0-9a-f]{4}){3}\b/, "a grouped 16-hex short code is shown");
    assert.match(body, /full fp:/);
    assert.ok(body.includes(":" + HTTPS_PORT + "/info?pair=1"), "the manual pairing URL carries the HTTPS port");
    assert.match(body, /Upstream password:/);
    assert.doesNotMatch(body, /OpenCode ready/, "status no longer claims OpenCode readiness from the password alone");
    assert.match(body, /Doctor — if something is not working/);
    assert.ok(body.includes(":" + __test.constants.UDP_PORT), "Doctor lists the UDP port");
    assert.ok(body.includes(":" + __test.constants.HTTPS_PORT), "Doctor lists the HTTPS port");
    assert.ok(body.includes(":" + __test.constants.PROXY_PORT), "Doctor lists the proxy port");
    assert.ok(body.includes(__test.paths.data), "Doctor names the data folder");
    assert.ok(body.includes(__test.paths.log), "Doctor names the log file");
    assert.ok(!body.includes(process.env.OC_PHONE_LINK_PASSWORD), "Doctor never shows the upstream password");
    assert.ok(!body.includes(__test.getState().owner), "the panel never shows the owner token");
    assert.ok(!body.includes(KEY), "the panel never shows a device key");
    assert.ok(!body.includes(__test.getState().pin.hash), "the panel never shows the PIN hash");
    assert.ok(!body.includes(__test.getState().pin.salt), "the panel never shows the PIN salt");
    assert.ok(body.includes('data-revoke-key="'), "per-key revoke button exists");
    assert.ok(body.includes('data-name="'), "per-key revoke carries the device name for its confirm");
    assert.match(body, /confirm\(/, "destructive actions confirm");
    assert.match(body, /must pair again/);
    assert.match(body, /releases\/tag\/oc-phone-link-latest/, "footer links the app download");
    assert.match(body, /docs\/GUIDE\.md/, "footer links the guide");
    assert.ok(body.includes("Exactly 4 digits, please."), "plain-language error dictionary is served");
    assert.ok(body.includes("Too many tries. Wait a moment, then try again."), "throttle copy is served");
  });

  test("guide tells owners to ask their agent to reset the PIN", () => {
    const guide = readFileSync(new URL("./docs/GUIDE.md", import.meta.url), "utf8");
    assert.match(guide, /## PIN persistence and reset \(manual only\)/);
    assert.match(guide, /ask your agent to reset your oc-phone-link PIN/i);
  });

  test("panel empty states name the next action; the PIN input disappears once a PIN exists", async () => {
    const st = __test.freshState();
    st.keys = [];
    __test.setState(st);
    const first = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(first.statusCode, 200);
    assert.match(first.body, /No PIN yet/);
    assert.match(first.body, /<input id="pin"/, "the PIN field is offered on first run");
    assert.match(first.body, /No phone paired yet\. Next:/);
    assert.match(first.body, /same Wi-Fi/);

    await seed();
    const set = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(set.statusCode, 200);
    assert.doesNotMatch(set.body, /<input id="pin"/, "no PIN field once a PIN is set");
    assert.match(set.body, /phones? paired — later launches reuse the key/);
  });

  test("loopback first-run denials are human text with the log path and no token leak", async () => {
    const owner = __test.getState().owner;
    const bare = await call(__test.handleLoopback, { url: "/", ip: "127.0.0.1" });
    assert.equal(bare.statusCode, 403);
    assert.match(bare.body, /Open the panel link printed when OpenCode started/);
    assert.ok(bare.body.includes(__test.paths.log), "the denial names the log file");
    assert.ok(!bare.body.includes(owner), "the denial never leaks the owner token");

    const badTok = await call(__test.handleLoopback,
      { url: "/?owner=" + "0".repeat(32), ip: "127.0.0.1" });
    assert.equal(badTok.statusCode, 403);
    assert.match(badTok.body, /not valid/);
    assert.match(badTok.body, /127\.0\.0\.1:\d+\/\?owner=/, "the denial shows the panel link shape");

    const missing = await call(__test.handleLoopback,
      { url: "/nope", ip: "127.0.0.1", headers: ownerHeaders() });
    assert.equal(missing.statusCode, 404);
    assert.match(missing.body, /Nothing here\. The panel is at http:\/\/127\.0\.0\.1:\d+\//);

    const remote = await call(__test.handleLoopback,
      { url: "/", ip: "192.168.1.50", headers: ownerHeaders() });
    assert.equal(remote.statusCode, 403);
    assert.match(remote.body, /only available on this PC/);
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
