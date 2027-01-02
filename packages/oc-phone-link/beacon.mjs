import { createSocket } from "node:dgram";
import { request as httpRequest, Agent as HttpAgent, createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import { networkInterfaces, hostname } from "node:os";
import { spawnSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomInt, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
  } catch {
    return "0.0.0";
  }
})();
const APP_ID = "oc-phone-link";
const TRAY_EXE = join(dirname(fileURLToPath(import.meta.url)), "tray", "oc-phone-link-tray.exe");
const PORT_BASE = Number(process.env.OC_PHONE_LINK_PORT_BASE || 0);
const BIND_HOST = process.env.OC_PHONE_LINK_BIND_HOST || "0.0.0.0";
const NO_UDP = process.env.OC_PHONE_LINK_NO_UDP === "1";
const p_ = (n) => (PORT_BASE ? PORT_BASE + (n - 41337) : n);
const UDP_PORT = p_(41337);
const HTTPS_PORT = p_(41338);
const PROXY_PORT = p_(41340);
const LOOPBACK_PORT = p_(41339);
const EXPOSED_PORT = p_(41341);
const OPENCODE_PORT = 28894;
const validPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
const PROBE = "OC_PHONE_LINK/1";
const STATE_VERSION = 6;
const DEVICE_ID_MAX = 128;
const NAME_MAX = 128;
const REQ_WINDOW_MS = 60 * 1000;
const REQ_MAX = 10;
const BODY_CAP = 4096;
const LOG_MAX = 5 * 1024 * 1024;
const KEY_TTL = 180 * 24 * 60 * 60 * 1000;
const KEY_ROTATE_AFTER = 45 * 24 * 60 * 60 * 1000;
const KEY_COOKIE_MAX_AGE = 180 * 24 * 60 * 60;
const KEY_PERSIST_MS = 60 * 1000;
const KEY_CAP = 16;
const UPSTREAM_TIMEOUT_MS = 5000;
const MAX_CONNECTIONS = 512;
const PORT_POS_TTL_MS = 30000;
const PORT_NEG_TTL_MS = 30000;
const BIND_RETRY_MS = 2000;
let upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS;
let bindRetryMs = BIND_RETRY_MS;
let portNegTtlMs = PORT_NEG_TTL_MS;
const UPSTREAM_PROBE_MS = 400;
const PASSWORD_NEG_TTL = 30000;
const reqHits = new Map();
let now = () => Date.now();

const AUTH_FAIL_MAX = 5;
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;
const AUTH_GLOBAL_FAIL_MAX = 10;
const AUTH_GLOBAL_WINDOW_MS = 15 * 60 * 1000;
const AUTH_GLOBAL_LOCKOUT_MS = 15 * 60 * 1000;
const AUTH_MAP_MAX = 1024;
const authFails = new Map();
const authGlobalFails = { count: 0, first: 0, until: 0 };

function resetAuthGlobalFails() {
  authGlobalFails.count = 0;
  authGlobalFails.first = 0;
  authGlobalFails.until = 0;
}

function authGlobalBlocked() {
  if (!authGlobalFails.count && !authGlobalFails.until) return 0;
  const t = now();
  if (authGlobalFails.until) {
    if (t < authGlobalFails.until) return Math.max(1, Math.ceil((authGlobalFails.until - t) / 1000));
    resetAuthGlobalFails();
    return 0;
  }
  if (t - authGlobalFails.first >= AUTH_GLOBAL_WINDOW_MS) resetAuthGlobalFails();
  return 0;
}

function noteAuthGlobalFail() {
  const t = now();
  if (authGlobalFails.until) {
    if (t < authGlobalFails.until) return false;
    resetAuthGlobalFails();
  }
  if (!authGlobalFails.count || t - authGlobalFails.first >= AUTH_GLOBAL_WINDOW_MS) {
    authGlobalFails.count = 0;
    authGlobalFails.first = t;
  }
  authGlobalFails.count += 1;
  if (authGlobalFails.count < AUTH_GLOBAL_FAIL_MAX) return false;
  authGlobalFails.until = t + AUTH_GLOBAL_LOCKOUT_MS;
  authGlobalFails.count = 0;
  authGlobalFails.first = 0;
  log("auth global lockout", AUTH_GLOBAL_FAIL_MAX, "wrong pair codes in", (AUTH_GLOBAL_WINDOW_MS / 60000) + "m; locked", (AUTH_GLOBAL_LOCKOUT_MS / 60000) + "m");
  return true;
}

function capAuthFails(t) {
  if (authFails.size <= AUTH_MAP_MAX) return;
  for (const [key, val] of authFails) if (t - val.first >= AUTH_WINDOW_MS && !val.until) authFails.delete(key);
  if (authFails.size > AUTH_MAP_MAX) {
    let oldestKey = null;
    let oldest = Infinity;
    for (const [key, val] of authFails) {
      const age = val.until || val.first;
      if (age < oldest) { oldest = age; oldestKey = key; }
    }
    if (oldestKey !== null) authFails.delete(oldestKey);
  }
}

function authBlocked(ip) {
  const globalWait = authGlobalBlocked();
  const e = authFails.get(ip);
  if (!e) return globalWait;
  const t = now();
  if (e.until) {
    if (t < e.until) return Math.max(globalWait, Math.ceil((e.until - t) / 1000));
    authFails.delete(ip);
    return globalWait;
  }
  if (t - e.first >= AUTH_WINDOW_MS) { authFails.delete(ip); return globalWait; }
  return globalWait;
}

function noteAuthFail(ip) {
  const t = now();
  let e = authFails.get(ip);
  if (!e || (t - e.first >= AUTH_WINDOW_MS && !e.until)) e = { count: 0, first: t, until: 0 };
  e.count += 1;
  let armed = false;
  if (e.count >= AUTH_FAIL_MAX && !e.until) {
    e.until = t + AUTH_LOCKOUT_MS;
    armed = true;
  }
  authFails.set(ip, e);
  capAuthFails(t);
  if (armed) log("auth lockout", ip, AUTH_FAIL_MAX, "wrong pair codes in", (AUTH_WINDOW_MS / 60000) + "m; locked", (AUTH_LOCKOUT_MS / 60000) + "m");
  const globalArmed = noteAuthGlobalFail();
  return armed || globalArmed;
}

function beginGuess(ip) {
  if (authGlobalBlocked()) return false;
  const t = now();
  const e = authFails.get(ip);
  if (e && e.until) {
    if (t < e.until) return false;
    authFails.delete(ip);
  }
  return true;
}

function noteAuthOk(ip) {
  authFails.delete(ip);
  resetAuthGlobalFails();
}

const AUTH_INFLIGHT_MAX = 6;
const AUTH_INFLIGHT_TOTAL = 32;
const AUTH_BODY_TIMEOUT_MS = 5000;
let authInFlight = 0;
const authInFlightByIp = new Map();

function authEnter(ip) {
  const n = authInFlightByIp.get(ip) || 0;
  if (authInFlight >= AUTH_INFLIGHT_TOTAL || n >= AUTH_INFLIGHT_MAX) return false;
  authInFlight += 1;
  authInFlightByIp.set(ip, n + 1);
  return true;
}

function authLeave(ip) {
  const n = authInFlightByIp.get(ip) || 0;
  if (n <= 1) authInFlightByIp.delete(ip);
  else authInFlightByIp.set(ip, n - 1);
  authInFlight = Math.max(0, authInFlight - 1);
}

function throttled(ip) {
  const t = Date.now();
  const arr = (reqHits.get(ip) || []).filter((x) => t - x < REQ_WINDOW_MS);
  if (arr.length >= REQ_MAX) { reqHits.set(ip, arr); return true; }
  arr.push(t);
  reqHits.set(ip, arr);
  return false;
}

const DATA_DIR = process.env.OC_PHONE_LINK_DATA_DIR ||
  join(process.env.LOCALAPPDATA || process.cwd(), "OCPhoneLink");
const LOG = join(DATA_DIR, "agent.log");
const STATE = join(DATA_DIR, "state.json");
const TLS_DIR = join(DATA_DIR, "tls");

let state = null;

function log(...a) {
  const line = new Date().toISOString() + " " + a.join(" ").replace(/[\r\n]+/g, " ");
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    if (existsSync(LOG) && statSync(LOG).size > LOG_MAX) renameSync(LOG, LOG + ".1");
    appendFileSync(LOG, line + "\n");
  } catch {}
}

const isHex = (s, bytes) => typeof s === "string" && s.length === bytes * 2 && /^[0-9a-f]+$/i.test(s);
const PAIR_CODE_RE = /^\d{6}$/;
const validPairCode = (c) => typeof c === "string" && PAIR_CODE_RE.test(c);
function makePairCode() {
  return String(randomInt(0, 1000000)).padStart(6, "0");
}
function newPairCode(oldCode) {
  for (let i = 0; i < 1000; i += 1) {
    const c = makePairCode();
    if (c !== oldCode) return c;
  }
  const n = ((Number(oldCode) || 0) + 1) % 1000000;
  return String(n).padStart(6, "0");
}
function pairCodeMatches(input, expected) {
  if (typeof input !== "string" || typeof expected !== "string") return false;
  if (!input.length || !expected.length) return false;
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  try { return timingSafeEqual(a, b); } catch { return false; }
}
const blankState = () => ({ v: STATE_VERSION, pairCode: makePairCode(), pausePairing: false,
  keys: [], owner: randomBytes(16).toString("hex") });

function isPrivatePeer(value) {
  let ip = String(value === undefined || value === null ? "" : value).trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) ip = mapped[1];
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return false;
    const [a, b] = parts;
    return a === 10 || a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254);
  }
  if (ip === "::1") return true;
  const head = /^([0-9a-f]{1,4})(?::|$)/.exec(ip);
  if (!head) return false;
  const n = parseInt(head[1], 16);
  return (n & 0xfe00) === 0xfc00 || (n & 0xffc0) === 0xfe80;
}
state = blankState();

const keyHash = (k) => (typeof k === "string" ? k : k && k.h);
const validKey = (k) => isHex(keyHash(k), 32) &&
  (typeof k === "string" ||
    (k && typeof k === "object" && Number.isFinite(k.issued) && Number.isFinite(k.lastUsed)));
const normalizeKey = (k) => (typeof k === "string"
  ? { h: k.toLowerCase(), issued: now(), lastUsed: now(), lastIp: null, device: null, name: null }
  : { h: String(k.h).toLowerCase(), issued: k.issued, lastUsed: k.lastUsed,
      lastIp: typeof k.lastIp === "string" ? k.lastIp : null,
      device: typeof k.device === "string" ? k.device : null,
      name: typeof k.name === "string" ? k.name : null });

function loadState() {
  let raw;
  try { raw = readFileSync(STATE, "utf8"); }
  catch (e) {
    if (e.code !== "ENOENT") {
      return { ok: false, error: "state read failed: " + (e.code || e.message) };
    }
    const fresh = blankState();
    if (!saveState(fresh)) return { ok: false, error: "state create failed" };
    log("state created");
    return { ok: true, state: fresh };
  }

  let s;
  try { s = JSON.parse(raw); }
  catch (e) { return { ok: false, error: "state parse failed: " + e.message }; }
  if (!s || typeof s !== "object" || Array.isArray(s)) {
    return { ok: false, error: "state is not an object" };
  }

  if (s.v !== 5 && s.v !== 6) {
    const fresh = blankState();
    log("state cleared: invalid or older version; new pair code created");
    if (!saveState(fresh)) return { ok: false, error: "state reset not persisted" };
    return { ok: true, state: fresh };
  }

  let changed = false;
  if (s.keys === undefined) {
    s.keys = [];
    changed = true;
  } else if (!Array.isArray(s.keys) || !s.keys.every(validKey)) {
    return { ok: false, error: "state keys are invalid" };
  } else if (s.keys.some((k) => typeof k !== "object")) {
    s.keys = s.keys.map(normalizeKey);
    changed = true;
  }

  if (!isHex(s.owner, 16)) {
    if (s.owner !== undefined && s.owner !== null) return { ok: false, error: "state owner is invalid" };
    s.owner = randomBytes(16).toString("hex");
    changed = true;
  }

  const pruned = s.keys.filter((k) => now() - (k.lastUsed || 0) > KEY_TTL).length;
  if (pruned) {
    s.keys = s.keys.filter((k) => now() - (k.lastUsed || 0) <= KEY_TTL);
    changed = true;
  }

  if (s.v === 5) {
    const migrated = {
      v: STATE_VERSION,
      pairCode: makePairCode(),
      pausePairing: false,
      keys: s.keys,
      owner: s.owner,
    };
    if (!saveState(migrated)) return { ok: false, error: "state migration not persisted" };
    if (pruned) log("state keys pruned", pruned);
    log("state migrated: PIN replaced with pair code; paired devices kept");
    return { ok: true, state: migrated };
  }

  if (!validPairCode(s.pairCode)) {
    const fresh = blankState();
    log("state cleared: invalid pair code; new pair code created");
    if (!saveState(fresh)) return { ok: false, error: "state reset not persisted" };
    return { ok: true, state: fresh };
  }

  if (typeof s.pausePairing !== "boolean") {
    s.pausePairing = false;
    changed = true;
  }
  for (const f of ["pin", "pinClaim", "pinResetNeeded", "devices", "pending"]) {
    if (f in s) { delete s[f]; changed = true; }
  }

  if (changed) {
    if (pruned) log("state keys pruned", pruned);
    s.v = STATE_VERSION;
    if (!saveState(s)) log("state normalize not persisted");
  }
  return { ok: true, state: s };
}

function saveState(s) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STATE + ".tmp";
    writeFileSync(tmp, JSON.stringify(s, null, 2));
    renameSync(tmp, STATE);
    return true;
  } catch (e) { log("state save fail", e.message); return false; }
}

function stateAfterResetFlag(s, argv) {
  if (!Array.isArray(argv) || !argv.includes("--reset")) return s;
  return { v: STATE_VERSION, pairCode: s.pairCode, pausePairing: s.pausePairing === true,
    keys: s.keys, owner: s.owner };
}

function hexEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = a.toLowerCase(), y = b.toLowerCase();
  if (x.length !== y.length || x.length === 0) return false;
  try { return timingSafeEqual(Buffer.from(x), Buffer.from(y)); } catch { return false; }
}

function suppliedKey(req) {
  try {
    const u = new URL(req.url || "/", "https://127.0.0.1");
    const q = u.searchParams.get("ocpl_key");
    if (q) return { key: q, viaQuery: true };
  } catch {}
  const cookie = String(req.headers.cookie || "");
  const c = cookie.match(/(?:^|;\s*)ocpl_key=([^;]*)/);
  if (c && c[1]) {
    try { return { key: decodeURIComponent(c[1]), viaQuery: false }; }
    catch { return { key: c[1], viaQuery: false }; }
  }
  const h = String(req.headers["x-ocpl-key"] || "");
  if (h) return { key: h, viaQuery: false };
  return null;
}

const ACTIVE_KEY = Symbol("ocpl.activeKey");
const ROTATED_KEY = Symbol("ocpl.rotatedKey");
const keyPersistAt = new WeakMap();

function keyRecord(hash) {
  const i = (state.keys || []).findIndex((k) => hexEq(keyHash(k), hash));
  if (i < 0) return null;
  let rec = state.keys[i];
  if (typeof rec === "string") { rec = normalizeKey(rec); state.keys[i] = rec; }
  return rec;
}

function activeKey(req) {
  const s = suppliedKey(req);
  if (!s) return null;
  const hash = sha256hex(s.key);
  const rec = keyRecord(hash);
  if (!rec) return null;
  if (now() - (rec.lastUsed || 0) > KEY_TTL) return null;
  return { key: s.key, viaQuery: s.viaQuery, hash: hash, rec: rec };
}

function touchKey(req, ak) {
  if (!ak) return;
  const t = now();
  ak.rec.lastIp = (req.socket && req.socket.remoteAddress) || null;
  if (!Number.isFinite(ak.rec.issued)) ak.rec.issued = t;
  ak.rec.lastUsed = t;
  let rotated = null;
  if (t - ak.rec.issued >= KEY_ROTATE_AFTER) {
    if (ak.rec.device) {
      const key = randomBytes(24).toString("hex");
      const hash = sha256hex(key);
      if (!keyRecord(hash)) {
        state.keys.push({ h: hash, issued: t, lastUsed: t, lastIp: ak.rec.lastIp,
          device: ak.rec.device, name: ak.rec.name || null });
        if (state.keys.length > KEY_CAP) state.keys = state.keys.slice(-KEY_CAP);
        rotated = key;
        log("device key rotated", ak.rec.lastIp || "?");
      }
    }
    ak.rec.issued = t;
  }
  if (rotated || t - (keyPersistAt.get(ak.rec) || 0) >= KEY_PERSIST_MS) {
    if (saveState(state)) keyPersistAt.set(ak.rec, t);
  }
  if (rotated) req[ROTATED_KEY] = rotated;
}

function keyOk(req) {
  const ak = activeKey(req);
  if (!ak) return false;
  req[ACTIVE_KEY] = ak;
  touchKey(req, ak);
  return true;
}

function ownerToken(req) {
  const cookie = String((req && req.headers && req.headers.cookie) || "");
  const m = cookie.match(/(?:^|;\s*)ocpl_owner=([^;]*)/);
  if (!m || !m[1]) return null;
  let token = m[1];
  try { token = decodeURIComponent(token); } catch {}
  return hexEq(token, state.owner) ? token : null;
}

function gate(req, opts) {
  if (keyOk(req)) return null;
  if (opts && opts.owner && ownerToken(req)) return null;
  return "pair";
}

function clearAuthState() {
  authFails.clear();
  resetAuthGlobalFails();
}

function resetKeysAndCode() {
  const beforeKeys = (state.keys || []).slice();
  const beforeCode = state.pairCode;
  state.keys = [];
  state.pairCode = newPairCode(beforeCode);
  if (!saveState(state)) {
    state.keys = beforeKeys;
    state.pairCode = beforeCode;
    log("reset not persisted: rolled back");
    return { ok: false, error: "save-failed" };
  }
  clearAuthState();
  log("device keys reset and pair code rotated; owner kept");
  return { ok: true, pairCode: state.pairCode };
}

function revokeTarget(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false };
  if (body.id !== undefined && typeof body.id !== "string") return { ok: false };
  if (body.key !== undefined && typeof body.key !== "string") return { ok: false };
  const id = typeof body.id === "string" ? body.id.trim().toLowerCase() : "";
  const key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
  if (id && !/^[0-9a-f]{1,64}$/.test(id)) return { ok: false };
  if (key && !/^[0-9a-f]{1,64}$/.test(key)) return { ok: false };
  return { ok: true, id, key };
}

function revoke(target) {
  const before = state.keys.slice();
  let id = "";
  let hash = "";
  if (target && typeof target === "object") {
    id = typeof target.id === "string" ? target.id.trim().toLowerCase() : "";
    hash = typeof target.key === "string" ? target.key.trim().toLowerCase() : "";
  } else if (typeof target === "string") {
    hash = target.trim().toLowerCase();
  }
  let mode = "all";
  if (id) {
    mode = "id";
    state.keys = state.keys.filter((k) => !String(keyHash(k) || "").toLowerCase().startsWith(id));
  } else if (hash) {
    mode = "key";
    state.keys = state.keys.filter((k) => !hexEq(keyHash(k), hash));
  } else {
    state.keys = [];
  }
  const revoked = before.length - state.keys.length;
  if (!saveState(state)) {
    state.keys = before;
    log("revoke not persisted: rolled back");
    return { ok: false, revoked: 0, keys: before.length, saved: false };
  }
  log("revoke", mode, "removed:", revoked, "left:", state.keys.length);
  return { ok: true, revoked: revoked, keys: state.keys.length, saved: true };
}

const LAN_CACHE_TTL_MS = 3000;
let lanCache = { at: 0, addrs: null };
let ifaceSource = networkInterfaces;
const isLinkLocalIPv4 = (addr) => typeof addr === "string" && addr.startsWith("169.254.");

function lanAddresses(forceFresh) {
  const t = Date.now();
  if (!forceFresh && lanCache.addrs && t - lanCache.at < LAN_CACHE_TTL_MS) return lanCache.addrs;
  const out = [];
  for (const [name, list] of Object.entries(ifaceSource())) {
    for (const a of list || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (isLinkLocalIPv4(a.address)) continue;
      if (/^(vEthernet|Loopback|WSL|VirtualBox|VMware|Hyper-V)/i.test(name)) continue;
      out.push({ name: name, address: a.address, netmask: a.netmask });
    }
  }
  out.sort((x, y) => (x.address.startsWith("192.168.") ? -1 : 0) - (y.address.startsWith("192.168.") ? -1 : 0));
  lanCache = { at: t, addrs: out };
  return out;
}

const unexpectedDiscoverySources = new Set();
const DISCOVERY_SOURCE_CAP = 256;

function discoveryAddresses() { return lanAddresses().map((a) => a.address); }

function discoveryRequest(rinfo) {
  const addrs = discoveryAddresses();
  const list = addrs.length ? addrs.join(",") : "none";
  const src = String((rinfo && rinfo.address) || "?");
  log("discovery request", src, "answer on", list);
  if (src === "?" || src === "127.0.0.1" || src === "::1" || src === "::ffff:127.0.0.1" || addrs.includes(src)) return;
  if (unexpectedDiscoverySources.has(src)) return;
  unexpectedDiscoverySources.add(src);
  if (unexpectedDiscoverySources.size > DISCOVERY_SOURCE_CAP) {
    unexpectedDiscoverySources.delete(unexpectedDiscoverySources.values().next().value);
  }
  log("discovery unexpected source", src, "answer on", list);
}

function fingerprintOf(pemCert) {
  const body = pemCert.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return createHash("sha256").update(Buffer.from(body, "base64")).digest("hex");
}

const shortFingerprint = (fp) => String(fp || "").slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");

let tls = { cert: "", key: "", fingerprint: "", ips: [] };

function ensureCert() {
  try { mkdirSync(TLS_DIR, { recursive: true }); } catch {}
  const certPath = join(TLS_DIR, "cert.pem");
  const keyPath = join(TLS_DIR, "key.pem");
  const sanPath = join(TLS_DIR, "san.json");
  const ips = Array.from(new Set(["127.0.0.1"].concat(lanAddresses(true).map((a) => a.address)))).sort();
  let current = null;
  try {
    current = JSON.parse(readFileSync(sanPath, "utf8"));
    if (!current || !Array.isArray(current.ips)) current = null;
    else current = { ...current, ips: current.ips.filter((v) => !isLinkLocalIPv4(v)) };
  } catch {}
  const same = current && current.ips.length === ips.length &&
    current.ips.every((v, i) => v === ips[i]);
  if (!same || !existsSync(certPath) || !existsSync(keyPath)) {
    const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath, "-out", certPath, "-days", "3650",
      "-subj", "/CN=oc-phone-link",
      "-addext", "subjectAltName=" + ips.map((ip) => "IP:" + ip).join(",")];
    log("tls: issuing cert for", ips.length, "address(es)");
    const r = spawnSync("openssl", args, { windowsHide: true, encoding: "utf8", timeout: 30000 });
    if (r.error) {
      log("tls: openssl not found; refusing to serve");
      return false;
    }
    if (r.status !== 0) {
      log("tls: openssl failed", (r.stderr || "").slice(0, 200));
      return false;
    }
    try { writeFileSync(sanPath, JSON.stringify({ ips: ips }, null, 2)); }
    catch (e) { log("tls: san set not persisted", e.message); return false; }
  }
  const certPem = readFileSync(certPath, "utf8");
  tls = {
    cert: certPem,
    key: readFileSync(keyPath, "utf8"),
    fingerprint: fingerprintOf(certPem),
    ips: ips,
  };
  return true;
}

function spawnText(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      finish({ ok: false, out: "", err: String((e && e.message) || e) });
      return;
    }
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, out: "", err: "timeout" });
    }, timeoutMs);
    if (timer.unref) timer.unref();
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { if (out.length < 1000000) out += d; });
    child.stderr.on("data", (d) => { if (err.length < 1000000) err += d; });
    child.on("error", (e) => finish({ ok: false, out: out.trim(), err: String((e && e.message) || e) }));
    child.on("close", (code) => finish({ ok: code === 0, out: out.trim(), err: err.trim() }));
  });
}

const runAsync = (args) => spawnText("opencode", args, 20000);

let cache = { at: 0, password: "" };
let passwordFlight = null;
async function resolvePassword() {
  const fromEnv = process.env.OC_PHONE_LINK_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD || "";
  if (fromEnv) { cache = { at: Date.now(), password: fromEnv }; return fromEnv; }
  if (Date.now() - cache.at < PASSWORD_NEG_TTL) return cache.password;
  if (passwordFlight) return passwordFlight;
  passwordFlight = (async () => {
    try {
      const r = await runAsync(["service", "get", "password"]);
      const value = r.ok && r.out ? r.out.split(/\r?\n/).pop().trim() : "";
      cache = { at: Date.now(), password: value };
      return value;
    } finally {
      passwordFlight = null;
    }
  })();
  return passwordFlight;
}

const BEACON_PORTS = new Set([UDP_PORT, HTTPS_PORT, PROXY_PORT, LOOPBACK_PORT, EXPOSED_PORT]);

async function resolveSelfPort() {
  const r = await spawnText("netstat", ["-ano", "-p", "TCP"], 15000);
  if (!r.ok) return 0;
  const own = String(process.pid);
  const found = new Set();
  for (const line of r.out.split(/\r?\n/)) {
    const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (!m || m[2] !== own) continue;
    const p = Number(m[1]);
    if (p >= 1024 && !BEACON_PORTS.has(p)) found.add(p);
  }
  if (found.size > 1) {
    log("selfPort ambiguous", found.size, "listeners; use opencode service status");
    return 0;
  }
  return found.size === 1 ? found.values().next().value : 0;
}

let optsPort = 0;
let portCache = { at: 0, port: 0, ttl: 0 };
let portFlight = null;
function cachedPort() { return portCache.port || OPENCODE_PORT; }
async function resolvePort() {
  if (portCache.port && Date.now() - portCache.at < portCache.ttl) return portCache.port;
  if (Number.isFinite(optsPort) && optsPort > 0) {
    portCache = { at: Date.now(), port: optsPort, ttl: PORT_POS_TTL_MS };
    log("upstream port", portCache.port, "source", "ctx");
    return portCache.port;
  }
  if (portFlight) return portFlight;
  portFlight = (async () => {
    try {
      let p = 0;
      let source = "default";
      const envPort = Number(process.env.OC_PHONE_LINK_UPSTREAM || 0);
      if (validPort(envPort)) {
        p = envPort;
        source = "env";
      } else {
        const sp = await resolveSelfPort();
        if (sp) { p = sp; source = "selfPort"; }
        else {
          const s = await runAsync(["service", "status"]);
          const m = s.out.match(/:(\d+)\s*$/m);
          if (m && validPort(Number(m[1]))) { p = Number(m[1]); source = "opencode service status"; }
        }
      }
      portCache = { at: Date.now(), port: validPort(p) ? p : OPENCODE_PORT, ttl: validPort(p) ? PORT_POS_TTL_MS : portNegTtlMs };
      log("upstream port", portCache.port, "source", source);
      return portCache.port;
    } finally {
      portFlight = null;
    }
  })();
  return portFlight;
}

function infoFields(resolvedPort, addrs) {
  const list = addrs || lanAddresses();
  const primary = list[0] ? list[0].address : "127.0.0.1";
  return {
    v: 2,
    app: APP_ID,
    agent: VERSION,
    name: hostname(),
    url: "https://" + primary + ":" + PROXY_PORT,
    agentUrl: "https://" + primary + ":" + HTTPS_PORT,
    port: resolvedPort,
    hosts: list.map((a) => a.address),
    fingerprint: tls.fingerprint,
    ts: Date.now(),
  };
}

function publicInfo() { return infoFields(cachedPort()); }

async function publicInfoAsync(addrs) { return infoFields(await resolvePort(), addrs); }

async function privateInfoAsync() { return { ...(await publicInfoAsync()), devices: state.keys.length }; }

function proxyUrls() {
  const addrs = lanAddresses();
  return addrs.length
    ? addrs.map((a) => "https://" + a.address + ":" + PROXY_PORT)
    : ["https://127.0.0.1:" + PROXY_PORT];
}

const deviceId = (k) => String(keyHash(k) || "").slice(0, 16).toLowerCase();
const deviceView = (k) => {
  const rec = typeof k === "string" ? normalizeKey(k) : k;
  return {
    id: deviceId(rec),
    name: rec.name === undefined ? null : rec.name,
    device: rec.device === undefined ? null : rec.device,
    issued: Number.isFinite(rec.issued) ? rec.issued : null,
    lastUsed: Number.isFinite(rec.lastUsed) ? rec.lastUsed : null,
    lastIp: rec.lastIp === undefined ? null : rec.lastIp,
  };
};

async function pairingInfoAsync() {
  const addrs = lanAddresses();
  const pUrls = proxyUrls();
  const agentUrls = addrs.map((a) => "https://" + a.address + ":" + HTTPS_PORT);
  return {
    ...(await publicInfoAsync(addrs)),
    urls: pUrls,
    agentUrls: agentUrls.length ? agentUrls : ["https://127.0.0.1:" + HTTPS_PORT],
    httpsPort: HTTPS_PORT,
    proxyPort: PROXY_PORT,
    pairRequired: true,
  };
}
function payload() {
  void resolvePort();
  return Buffer.from(JSON.stringify(publicInfo()));
}

const LOOPBACK_ORIGIN = /^https?:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?$/i;

function cors(req) {
  const h = {
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
  };
  const origin = req && req.headers ? req.headers.origin || "" : "";
  if (LOOPBACK_ORIGIN.test(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Vary"] = "Origin";
  }
  return h;
}

function json(req, res, code, obj, extra) {
  res.writeHead(code, { ...cors(req), ...extra, "Content-Type": "application/json", "Referrer-Policy": "no-referrer" });
  res.end(JSON.stringify(obj));
}

const KEY_COOKIE_ATTRS = "Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + KEY_COOKIE_MAX_AGE;
const OWNER_COOKIE_ATTRS = "Path=/; HttpOnly; SameSite=Strict";
const keyCookieAttrs = () => KEY_COOKIE_ATTRS + "; Expires=" +
  new Date(now() + KEY_COOKIE_MAX_AGE * 1000).toUTCString();

function addCookieWith(headers, name, value, attrs) {
  const c = name + "=" + encodeURIComponent(value) + "; " + attrs;
  const prev = headers["set-cookie"];
  headers["set-cookie"] = prev ? (Array.isArray(prev) ? prev.concat([c]) : [prev, c]) : [c];
}

function addCookie(headers, name, value) {
  addCookieWith(headers, name, value, keyCookieAttrs());
}

const isLocal = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"]
  .includes(req.socket && req.socket.remoteAddress);

function ownerPost(req) {
  if (!isLocal(req)) return false;
  if (!ownerToken(req)) return false;
  const site = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = String(req.headers.origin || "");
  if (origin && !LOOPBACK_ORIGIN.test(origin)) return false;
  const type = String(req.headers["content-type"] || "").toLowerCase();
  if (type && !type.startsWith("application/json")) return false;
  return true;
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    let done = false;
    const parse = () => { try { return JSON.parse(raw || "{}"); } catch { return null; } };
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { req.destroy?.(); } catch {}
      finish(parse());
    }, AUTH_BODY_TIMEOUT_MS);
    timer.unref?.();
    const onData = (c) => {
      raw += c;
      if (raw.length > BODY_CAP) { try { req.destroy?.(); } catch {} finish(null); }
    };
    if (req instanceof Readable && typeof req[Symbol.asyncIterator] === "function") {
      (async () => {
        try {
          for await (const c of req) {
            onData(c);
            if (done) return;
          }
          finish(parse());
        } catch { finish(parse()); }
      })();
      return;
    }
    if (req.readableEnded || req.complete) { finish(parse()); return; }
    req.on("data", onData);
    req.on("end", () => finish(parse()));
    req.on("close", () => finish(parse()));
    req.on("error", () => finish(parse()));
  });
}

const esc = (s) => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stamp = (v) => Number.isFinite(v) ? new Date(v).toLocaleString() : "\u2014";

async function loopPage() {
  const [pw, resolvedPort] = await Promise.all([resolvePassword(), resolvePort()]);
  const ready = pw !== "";
  const deviceCount = (state.keys || []).length;
  const paused = state.pausePairing === true;
  const addrs = lanAddresses();
  const pairUrls = (addrs.length ? addrs : [{ address: "127.0.0.1" }])
    .map((a) => "https://" + a.address + ":" + HTTPS_PORT + "/info?pair=1");
  const tunnel = process.env.OC_PHONE_LINK_TRANSPORT === "tunnel";
  const keyRows = (state.keys || []).map((k) => {
    const rec = typeof k === "string" ? normalizeKey(k) : k;
    return "<tr><td>" + esc(rec.name || "\u2014") + "</td><td>" + esc(rec.device || "\u2014") + "</td>" +
      "<td>" + esc(stamp(rec.issued)) + "</td><td>" + esc(stamp(rec.lastUsed)) + "</td>" +
      "<td>" + esc(rec.lastIp || "\u2014") + "</td>" +
      '<td><button class="danger" data-revoke-id="' + esc(deviceId(rec)) + '" data-name="' +
      esc(rec.name || rec.device || "this phone") + '">Revoke</button></td></tr>';
  }).join("");
  const devicesBlock = deviceCount
    ? '<table><tr><th>Name</th><th>Device</th><th>Issued</th><th>Last used</th><th>Last IP</th><th></th></tr>' + keyRows + '</table>'
    : '<p class="dim">No phone paired yet. Install the app from Releases (link below), open it on the same Wi-Fi, ' +
      'then enter the 6-digit pair code above once.</p>';
  const pairCodeBlock =
    '<p class="paircode mono" id="paircode">' + esc(state.pairCode) + '</p>' +
    (paused
      ? '<p class="bad" id="paused-flag">Pairing paused \u2014 new phones cannot pair until you resume.</p>'
      : '<p class="dim">Enter this one-time code in the phone app. It changes after every successful pairing.</p>');
  const pairingButton = paused
    ? '<button data-pairing="1" data-enabled="1">Resume pairing</button>'
    : '<button data-pairing="1" data-enabled="0">Pause pairing</button>';
  const pairBlock = pairUrls.map((u) => '<p class="mono">' + esc(u) + '</p>').join("");
  const doctor =
    '<p>Panel (this page, this PC only): <span class="mono">http://127.0.0.1:' + LOOPBACK_PORT + '/</span><br>' +
    'Phone discovery UDP :' + UDP_PORT + ' \u00b7 HTTPS pairing :' + HTTPS_PORT + ' \u00b7 Phone proxy :' + PROXY_PORT +
    (tunnel ? ' \u00b7 Tunnel :' + EXPOSED_PORT : '') + '<br>' +
    'Bind host: <span class="mono">' + esc(BIND_HOST) + '</span> \u00b7 UDP discovery: ' + (NO_UDP ? "off (pair by address below)" : "on") +
    ' \u00b7 Transport: ' + (tunnel ? "tunnel" : "local Wi-Fi (default)") + '<br>' +
    'Upstream OpenCode port: :' + resolvedPort + ' \u00b7 Data folder: <span class="mono">' + esc(DATA_DIR) + '</span><br>' +
    'Log file: <span class="mono">' + esc(LOG) + '</span></p>';
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>oc-phone-link panel</title></head>\n' +
    '<style>\n' +
    '  :root{color-scheme:dark}\n' +
    '  body{margin:0;background:#04060c;color:#eaf4ff;font:15px/1.5 ui-sans-serif,system-ui,sans-serif}\n' +
    '  main{max-width:760px;margin:0 auto;padding:32px 20px 64px}\n' +
    '  h1{font-size:22px;margin:0 0 4px} h2{font-size:14px;letter-spacing:.18em;text-transform:uppercase;color:#7c8fa6;margin:28px 0 8px}\n' +
    '  nav{display:flex;gap:14px;flex-wrap:wrap;margin:14px 0 4px} nav a{color:#7fe3ff}\n' +
    '  table{width:100%;border-collapse:collapse;font-size:14px}\n' +
    '  td,th{border:1px solid #14202e;padding:6px 10px;text-align:left}\n' +
    '  .dim{color:#7c8fa6} .ok{color:#7dffc4} .bad{color:#ff9d9d}\n' +
    '  .mono{font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all}\n' +
    '  .paircode{font-size:42px;letter-spacing:.28em;margin:8px 0 6px;color:#7dffc4;font-weight:700}\n' +
    '  button{background:#7fe3ff;border:0;border-radius:10px;padding:6px 14px;font-size:14px;cursor:pointer}\n' +
    '  button.danger{background:#3a1418;color:#ffb3b3}\n' +
    '</style></head><body><main>\n  <h1>oc-phone-link</h1>\n' +
    '  <div class="dim">Beacon ' + esc(VERSION) + ' on this PC \u00b7 Upstream password: ' +
    '<span class="' + (ready ? "ok" : "bad") + '">' + (ready ? "found" : "not found yet") + '</span>' +
    ' (OpenCode port :' + resolvedPort + ')</div>\n' +
    '  <nav><a href="#pair-code">Pair code</a><a href="#pairing">Pairing</a>' +
    '<a href="#devices">Devices</a><a href="#doctor">Doctor</a></nav>\n' +
    '  <h2 id="pair-code">Pair code</h2>\n  ' + pairCodeBlock + '\n' +
    '  <p>' + pairingButton + ' <button data-rotate="1">New pair code</button> ' +
    '<button class="danger" data-reset-pair="1">Reset pair code</button></p>\n' +
    '  <p class="dim">New pair code replaces the code above; paired phones stay paired. ' +
    'Reset pair code forgets every paired phone and creates a new code.</p>\n' +
    '  <h2 id="pairing">Pairing</h2>\n' +
    '  <p>Short code (compare with the phone): <strong class="mono">' + esc(shortFingerprint(tls.fingerprint)) + '</strong>' +
    ' \u00b7 This PC: <span class="mono">' + esc(hostname()) + '</span></p>\n' +
    '  <p class="mono">full fp:' + esc(tls.fingerprint) + '</p>\n' +
    '  <p class="dim">If the phone cannot find this PC (same Wi-Fi? firewall prompt accepted?), enter this ' +
    'pairing address in the app instead of discovery:</p>\n' + pairBlock + '\n' +
    '  <h2 id="devices">Devices</h2>\n  ' + devicesBlock + '\n' +
    '  <h2 id="manage">Manage</h2>\n' +
    '  <p class="dim">Revoke all drops every phone key; each phone must pair again with the current pair code.</p>\n' +
    '  <p><button class="danger" data-revoke-all="1">Revoke all</button></p>\n' +
    '  <h2 id="doctor">Doctor \u2014 if something is not working</h2>\n  ' + doctor + '\n' +
    '  <p class="dim">Still stuck? Note the log line around the time it failed, then check the ' +
    '<a href="https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md">guide troubleshooting</a>.</p>\n' +
    '  <p><a href="https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest">Download the Android app (Releases)</a></p>\n' +
    '</main>\n<script>\n' +
    '  const ERRORS = {\n' +
    '    "save-failed": "The PC could not write its state file. Nothing was changed; check the log file in Doctor below.",\n' +
    '    "invalid": "That request was not valid.",\n' +
    '    "throttled": "Too many tries. Wait a moment, then try again.",\n' +
    '    "owner-only": "This page needs the panel link printed when OpenCode started. Reopen that exact link (your sign-in may have cleared)."\n' +
    '  };\n' +
    '  const post = (path, body) => fetch(path, { method: "POST",\n' +
    '    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })\n' +
    '    .then(async (r) => {\n' +
    '      if (!r.ok) {\n' +
    '        let msg = "The PC could not complete that action. See Doctor below.";\n' +
    '        try {\n' +
    '          const j = await r.json();\n' +
    '          if (j.error && ERRORS[j.error]) msg = ERRORS[j.error];\n' +
    '          if (j.retryAfter) msg += " Try again in " + j.retryAfter + "s.";\n' +
    '        } catch {}\n' +
    '        alert(msg);\n' +
    '        return;\n' +
    '      }\n' +
    '      location.reload();\n' +
    '    })\n' +
    '    .catch(() => alert("The PC did not answer. Is OpenCode still running?"));\n' +
    '  document.querySelectorAll("[data-pairing]").forEach((b) =>\n' +
    '    b.onclick = () => post("/pairing", { enabled: b.dataset.enabled === "1" }));\n' +
    '  document.querySelectorAll("[data-rotate]").forEach((b) =>\n' +
    '    b.onclick = () => { if (confirm("Create a new pair code? The old code stops working.")) post("/rotate", {}); });\n' +
    '  document.querySelectorAll("[data-reset-pair]").forEach((b) =>\n' +
    '    b.onclick = () => { if (confirm("Forget every paired phone and create a new pair code?")) post("/reset", {}); });\n' +
    '  document.querySelectorAll("[data-revoke-id]").forEach((b) =>\n' +
    '    b.onclick = () => { if (confirm("Revoke " + (b.dataset.name || "this phone") + "? It must pair again.")) post("/revoke", { id: b.dataset.revokeId }); });\n' +
    '  document.querySelectorAll("[data-revoke-all]").forEach((b) =>\n' +
    '    b.onclick = () => { if (confirm("Forget every device? Every phone must pair again.")) post("/revoke", {}); });\n' +
    '</script></body></html>';
}
function stripBeaconParams(path) {
  try {
    const u = new URL(path || "/", "https://127.0.0.1");
    for (const key of Array.from(u.searchParams.keys())) {
      if (/^ocpl_/i.test(key) || /^(device|token)$/i.test(key)) u.searchParams.delete(key);
    }
    return u.pathname + (u.search || "") + (u.hash || "");
  } catch { return path; }
}

async function forwardedHeaders(req) {
  const fwd = { ...req.headers, host: "127.0.0.1:" + (await resolvePort()) };
  for (const k of Object.keys(fwd)) {
    if (/^x-ocpl-/i.test(k) || /^refer(?:r)?er$/i.test(k)) delete fwd[k];
  }
  if (!fwd.authorization || !String(fwd.authorization).length) {
    const pw = await resolvePassword();
    if (pw) fwd.authorization = "Basic " + Buffer.from("opencode:" + pw).toString("base64");
  }
  if (fwd.cookie) {
    const kept = String(fwd.cookie).split(";").map((p) => p.trim())
      .filter((p) => p && !/^ocpl_/i.test(p));
    if (kept.length) fwd.cookie = kept.join("; ");
    else delete fwd.cookie;
  }
  return fwd;
}

const agent = new HttpAgent({ keepAlive: true, maxSockets: 32 });

async function proxy(req, res) {
  const why = gate(req);
  if (why) {
    log("proxy gated", (req.socket && req.socket.remoteAddress) || "?", why, (req.url || "/").split("?")[0]);
    return json(req, res, 401, { ok: false, error: why });
  }
  let fwd;
  let upstreamPort;
  try {
    fwd = await forwardedHeaders(req);
    upstreamPort = await resolvePort();
  } catch (e) {
    log("proxy resolve failed", e.message);
    return json(req, res, 502, { ok: false, error: "upstream" });
  }
  const ak = req[ACTIVE_KEY] || activeKey(req);
  const upstream = httpRequest({
    host: "127.0.0.1",
    port: upstreamPort,
    method: req.method,
    path: stripBeaconParams(req.url),
    headers: fwd,
    agent: agent,
    timeout: 0,
  }, (r) => {
    clearTimeout(timer);
    const headers = { ...r.headers };
    if ("access-control-allow-origin" in headers) {
      const origin = req.headers.origin || "";
      if (LOOPBACK_ORIGIN.test(origin)) headers["access-control-allow-origin"] = origin;
      else delete headers["access-control-allow-origin"];
    }
    if (ak) addCookie(headers, "ocpl_key", req[ROTATED_KEY] || ak.key);
    headers["referrer-policy"] = "no-referrer";
    res.writeHead(r.statusCode || 502, headers);
    if (res.flushHeaders) res.flushHeaders();
    r.pipe(res);
  });
  const timer = setTimeout(() => upstream.destroy(new Error("upstream-no-headers")), upstreamTimeoutMs);
  if (timer.unref) timer.unref();
  const failUpstream = () => {
    clearTimeout(timer);
    if (!res.headersSent) json(req, res, 502, { ok: false, error: "upstream" });
    else res.end();
  };
  upstream.on("error", failUpstream);
  req.pipe(upstream);
}

async function upgradeProxy(req, clientSocket, head, sockets) {
  if (sockets) {
    sockets.add(clientSocket);
    clientSocket.once("close", () => sockets.delete(clientSocket));
  }
  let why = "pair";
  try { why = gate(req); } catch (e) { why = "pair"; }
  if (why) {
    const body = JSON.stringify({ ok: false, error: why });
    try {
      clientSocket.write("HTTP/1.1 401 Unauthorized\r\n" +
        "Content-Type: application/json\r\nContent-Length: " + Buffer.byteLength(body) + "\r\n" +
        "Cache-Control: no-store\r\nConnection: close\r\n\r\n" + body);
      clientSocket.end();
    } catch {}
    return;
  }
  let fwd;
  let upstreamPort;
  try {
    fwd = await forwardedHeaders(req);
    upstreamPort = await resolvePort();
  } catch (e) {
    try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); } catch {}
    return;
  }
  const line = (req.method || "GET") + " " + stripBeaconParams(req.url) +
    " HTTP/" + (req.httpVersion || "1.1") + "\r\n";
  const headerBytes = Object.keys(fwd).map((k) => {
    const v = Array.isArray(fwd[k]) ? fwd[k].join(", ") : fwd[k];
    return k + ": " + v + "\r\n";
  }).join("");
  const upstream = connect({ host: "127.0.0.1", port: upstreamPort });
  if (sockets) {
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
  }
  let replied = false;
  upstream.on("connect", () => {
    try {
      upstream.write(line);
      upstream.write(headerBytes);
      upstream.write("\r\n");
      if (head && head.length) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    } catch (e) {
      log("upgrade write failed", e.message);
      replied = true;
      try { clientSocket.destroy(); } catch {}
    }
  });
  const timer = setTimeout(() => {
    if (!replied) {
      replied = true;
      try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); } catch {}
      try { upstream.destroy(); } catch {}
    }
  }, upstreamTimeoutMs);
  if (timer.unref) timer.unref();
  upstream.once("data", () => clearTimeout(timer));
  upstream.on("error", () => {
    clearTimeout(timer);
    if (!replied) {
      replied = true;
      try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"); } catch {}
    } else {
      try { clientSocket.destroy(); } catch {}
    }
  });
  clientSocket.on("error", () => { clearTimeout(timer); try { upstream.destroy(); } catch {} });
  clientSocket.on("close", () => { clearTimeout(timer); try { upstream.destroy(); } catch {} });
  upstream.on("close", () => { clearTimeout(timer); try { clientSocket.destroy(); } catch {} });
}

async function upstreamState(cb) {
  let resolvedPort = OPENCODE_PORT;
  let sock;
  try {
    resolvedPort = await resolvePort();
    sock = connect({ host: "127.0.0.1", port: resolvedPort, timeout: UPSTREAM_PROBE_MS });
  } catch (e) {
    log("upstream probe failed", e.message);
    cb("down", resolvedPort);
    return;
  }
  let done = false;
  const finish = (stateName) => {
    if (done) return;
    done = true;
    try { sock.destroy(); } catch {}
    cb(stateName, resolvedPort);
  };
  sock.once("connect", () => finish("up"));
  sock.once("timeout", () => finish("down"));
  sock.once("error", () => finish("down"));
}

async function handleAgent(req, res, opts) {
  try {
    const url = new URL(req.url || "/", "https://127.0.0.1");
    const exposed = !!(opts && opts.exposed);
    if (exposed && ["/setup", "/reset", "/revoke"].includes(url.pathname)) {
      return json(req, res, 404, { ok: false, error: "not-here" });
    }
    if (req.method === "OPTIONS") { res.writeHead(204, cors(req)); res.end(); return; }
    if (url.pathname === "/health") return upstreamState((upstream, upstreamPort) => {
      try { json(req, res, 200, { ok: true, agent: VERSION, upstream: upstream, port: upstreamPort }); }
      catch (e) { log("health error", e.message); }
    });
    if (url.pathname === "/setup" || url.pathname === "/auth") {
      if (req.resume) req.resume();
      return json(req, res, 404, { ok: false, error: "not-here" });
    }
    if (url.pathname === "/pair" && req.method === "POST") {
      const ip = (req.socket && req.socket.remoteAddress) || "?";
      if (state.pausePairing) {
        if (req.resume) req.resume();
        return json(req, res, 403, { ok: false, error: "pairing-paused" });
      }
      if (!beginGuess(ip)) {
        const wait = authBlocked(ip);
        if (req.resume) req.resume();
        return json(req, res, 429, { ok: false, error: "throttled", retryAfter: wait },
          { "Retry-After": String(wait) });
      }
      if (throttled(ip)) {
        if (req.resume) req.resume();
        return json(req, res, 429, { ok: false, error: "throttled", retryAfter: 1 },
          { "Retry-After": "1" });
      }
      if (!authEnter(ip)) {
        if (req.resume) req.resume();
        return json(req, res, 429, { ok: false, error: "throttled", retryAfter: 1 },
          { "Retry-After": "1" });
      }
      let released = false;
      let timer = null;
      const release = () => {
        if (released) return;
        released = true;
        if (timer) clearTimeout(timer);
        authLeave(ip);
      };
      timer = setTimeout(() => {
        log("pair body timeout", ip);
        release();
        try { req.destroy(); } catch {}
      }, AUTH_BODY_TIMEOUT_MS);
      if (timer.unref) timer.unref();
      const b = await readBody(req);
      const code = typeof b?.code === "string" ? b.code : "";
      if (!validPairCode(code)) {
        noteAuthFail(ip);
        log("pair rejected", ip);
        release();
        return json(req, res, 401, { ok: false, error: "bad-code" });
      }
      if (!beginGuess(ip)) {
        const wait = authBlocked(ip);
        release();
        return json(req, res, 429, { ok: false, error: "throttled", retryAfter: wait },
          { "Retry-After": String(wait) });
      }
      if (!pairCodeMatches(code, state.pairCode)) {
        noteAuthFail(ip);
        log("pair rejected", ip);
        release();
        return json(req, res, 401, { ok: false, error: "bad-code" });
      }
      const key = randomBytes(24).toString("hex");
      const t = now();
      const dev = typeof b.device === "string" && b.device.length > 0 &&
        b.device.length <= DEVICE_ID_MAX ? b.device : null;
      const name = typeof b.name === "string" && b.name.length > 0 &&
        b.name.length <= NAME_MAX ? b.name : null;
      if (!Array.isArray(state.keys)) state.keys = [];
      const beforeKeys = state.keys.slice();
      const beforeCode = state.pairCode;
      state.keys.push({ h: sha256hex(key), issued: t, lastUsed: t,
        lastIp: ip, device: dev, name: name });
      if (state.keys.length > KEY_CAP) state.keys = state.keys.slice(-KEY_CAP);
      state.pairCode = newPairCode(beforeCode);
      if (!saveState(state)) {
        state.keys = beforeKeys;
        state.pairCode = beforeCode;
        log("pair not persisted: rolled back", ip);
        release();
        return json(req, res, 500, { ok: false, error: "save-failed" });
      }
      noteAuthOk(ip);
      log("device paired", ip, "keys:", state.keys.length);
      release();
      return json(req, res, 200, { ok: true, key: key });
    }
    if (url.pathname === "/reset" && req.method === "POST") {
      if (!ownerPost(req)) {
        if (req.resume) req.resume();
        return json(req, res, 403, { ok: false, error: "owner-only" });
      }
      if (req.resume) req.resume();
      const r = resetKeysAndCode();
      if (!r.ok) return json(req, res, 500, { ok: false, error: "save-failed" });
      return json(req, res, 200, { ok: true, pairCode: r.pairCode });
    }
    if (url.pathname === "/info" && url.searchParams.has("pair")) {
      return json(req, res, 200, await pairingInfoAsync());
    }
    if (url.pathname === "/" || url.pathname === "/info") {
      const why = gate(req, { owner: true });
      if (why) return json(req, res, 401, { ok: false, error: why });
      return json(req, res, 200, await privateInfoAsync());
    }
    if (req.method === "POST" && url.pathname === "/request") {
      return json(req, res, 410, { ok: false, error: "retired" });
    }
    if (req.method === "POST" && url.pathname === "/revoke") {
      if (!ownerPost(req)) {
        if (req.resume) req.resume();
        return json(req, res, 403, { ok: false, error: "owner-only" });
      }
      const target = revokeTarget(await readBody(req));
      if (!target.ok) return json(req, res, 400, { ok: false, error: "invalid" });
      const r = revoke({ id: target.id, key: target.key });
      if (!r.saved) return json(req, res, 500, { ok: false, error: "save-failed", revoked: false, keys: r.keys });
      return json(req, res, 200, { ok: true, revoked: r.revoked, keys: r.keys });
    }
    return await proxy(req, res);
  } catch (e) {
    log("handler error", e.message);
    if (!res.headersSent) json(req, res, 500, { ok: false });
  }
}
function loopJson(res, code, obj, extra) {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer", ...(extra || {}) });
  res.end(JSON.stringify(obj));
}

async function handleLoopback(req, res) {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!isLocal(req)) { if (req.resume) req.resume(); res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }); res.end("The panel is only available on this PC.\n"); return; }
    if (url.pathname === "/" && req.method === "GET" && url.searchParams.has("owner")) {
      const token = url.searchParams.get("owner") || "";
      if (!hexEq(token, state.owner)) { res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }); res.end("That panel link is not valid. Open the http://127.0.0.1:" + LOOPBACK_PORT + "/?owner=... link printed when OpenCode started.\n"); return; }
      const headers = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'",
      };
      addCookieWith(headers, "ocpl_owner", token, OWNER_COOKIE_ATTRS);
      res.writeHead(303, { ...headers, Location: "/" });
      res.end();
      return;
    }
    if (!ownerToken(req)) {
      if (req.resume) req.resume();
      if (url.pathname === "/" && req.method === "GET") {
        res.writeHead(403, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
          "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>oc-phone-link panel</title></head><body>" +
          "<h1>oc-phone-link panel</h1><p>Open the panel link printed when OpenCode started \u2014 it looks like " +
          "<span class=\"mono\">http://127.0.0.1:" + LOOPBACK_PORT + "/?owner=\u2026</span>. " +
          "If your browser cleared cookies, open that exact link again.</p>" +
          "<p>Log file: <span class=\"mono\">" + esc(LOG) + "</span></p></body></html>");
        return;
      }
      return loopJson(res, 403, { ok: false, error: "owner-only" });
    }
    if (req.method === "GET" && url.pathname === "/status") {
      const urls = proxyUrls();
      const devices = (state.keys || []).map(deviceView);
      const upstream = await new Promise((resolve) => {
        upstreamState((s) => resolve(s === "up")).catch(() => resolve(false));
      });
      return loopJson(res, 200, {
        ok: true,
        version: VERSION,
        pairCode: state.pairCode,
        pairingEnabled: !state.pausePairing,
        url: urls[0],
        urls: urls,
        httpsPort: HTTPS_PORT,
        proxyPort: PROXY_PORT,
        devices: devices,
        upstream: upstream,
      });
    }
    if (req.method === "POST" && ["/pairing", "/rotate", "/revoke", "/reset"].includes(url.pathname)) {
      if (!ownerPost(req)) {
        if (req.resume) req.resume();
        return loopJson(res, 403, { ok: false, error: "owner-only" });
      }
      if (url.pathname === "/pairing") {
        const b = await readBody(req);
        if (typeof b?.enabled !== "boolean") return loopJson(res, 400, { ok: false, error: "invalid" });
        const before = state.pausePairing;
        state.pausePairing = !b.enabled;
        if (!saveState(state)) {
          state.pausePairing = before;
          log("pairing toggle not persisted: rolled back");
          return loopJson(res, 500, { ok: false, error: "save-failed" });
        }
        log("pairing", state.pausePairing ? "paused" : "enabled");
        return loopJson(res, 200, { ok: true, pairingEnabled: !state.pausePairing });
      }
      if (url.pathname === "/rotate") {
        if (req.resume) req.resume();
        const before = state.pairCode;
        state.pairCode = newPairCode(before);
        if (!saveState(state)) {
          state.pairCode = before;
          log("pair code rotate not persisted: rolled back");
          return loopJson(res, 500, { ok: false, error: "save-failed" });
        }
        clearAuthState();
        log("pair code rotated");
        return loopJson(res, 200, { ok: true, pairCode: state.pairCode });
      }
      if (url.pathname === "/revoke") {
        const target = revokeTarget(await readBody(req));
        if (!target.ok) return loopJson(res, 400, { ok: false, error: "invalid" });
        const r = revoke({ id: target.id, key: target.key });
        if (!r.saved) return loopJson(res, 500, { ok: false, error: "save-failed", revoked: false, keys: r.keys });
        return loopJson(res, 200, { ok: true, revoked: r.revoked, keys: r.keys });
      }
      if (req.resume) req.resume();
      const r = resetKeysAndCode();
      if (!r.ok) return loopJson(res, 500, { ok: false, error: "save-failed" });
      return loopJson(res, 200, { ok: true, pairCode: r.pairCode });
    }
    if (url.pathname === "/setup") {
      return loopJson(res, 404, { ok: false, error: "not-here" });
    }
    if (url.pathname === "/" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'",
      });
      res.end(await loopPage());
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Nothing here. The panel is at http://127.0.0.1:" + LOOPBACK_PORT + "/ (open the panel link printed when OpenCode started).\n");
  } catch (e) {
    log("loopback error", e.message);
    try { if (!res.headersSent) { res.writeHead(500); res.end(); } else res.end(); } catch {}
  }
}
let traySpawn = spawn;
let trayProc = null;
let beaconOwner = null;

function trayPlan(overrides) {
  const o = overrides || {};
  const platform = o.platform !== undefined ? o.platform : process.platform;
  const env = o.env || process.env;
  const exe = o.exe || TRAY_EXE;
  const testSeam = o.testSeam !== undefined ? !!o.testSeam : TEST_SEAM;
  let exeExists;
  if (typeof o.exeExists === "function") exeExists = !!o.exeExists(exe);
  else if (o.exeExists !== undefined) exeExists = !!o.exeExists;
  else exeExists = existsSync(exe);
  if (platform !== "win32") return null;
  if (env && String(env.OC_PHONE_LINK_TRAY) === "0") return null;
  if (testSeam) return null;
  if (!exeExists) return null;
  const childEnv = { ...(env || {}), OC_PHONE_LINK_DATA_DIR: DATA_DIR,
    OC_PHONE_LINK_PORT_BASE: String(PORT_BASE || 0) };
  return { exe: exe, args: [], env: childEnv,
    options: { env: childEnv, stdio: "ignore", windowsHide: true } };
}

function setTraySpawn(fn) {
  const prev = traySpawn;
  traySpawn = typeof fn === "function" ? fn : spawn;
  return prev;
}

function startTray(overrides) {
  if (trayProc) return trayProc;
  const plan = trayPlan(overrides || {});
  if (!plan) return null;
  try {
    const child = traySpawn(plan.exe, plan.args, plan.options);
    if (!child) return null;
    if (typeof child.unref === "function") child.unref();
    trayProc = child;
    const exited = (code, signal) => {
      if (trayProc !== child) return;
      trayProc = null;
      log("tray exited", code === null || code === undefined ? "signal " + (signal || "?") : "code " + code);
    };
    if (typeof child.on === "function") {
      child.on("error", (e) => {
        log("tray spawn failed", (e && (e.code || e.message)) || "error");
        if (trayProc === child) trayProc = null;
      });
      child.on("exit", exited);
      child.on("close", exited);
    }
    log("tray started");
    return child;
  } catch (e) {
    log("tray spawn failed", (e && (e.code || e.message)) || "error");
    return null;
  }
}

function stopTray() {
  const child = trayProc;
  trayProc = null;
  if (!child) return;
  try { if (typeof child.kill === "function") child.kill(); } catch {}
}

function trayChild() { return trayProc; }

export function startBeacon(opts) {
  const G = Symbol.for("oc-phone-link.beacon");
  const prev = globalThis[G];
  if (typeof prev === "function") {
    try { prev(); } catch (e) { log("previous beacon stop failed", e.message); }
    globalThis[G] = null;
  }
  const requestedPort = Number(opts && opts.port);
  optsPort = validPort(requestedPort) ? requestedPort : 0;
  const loaded = loadState();
  if (!loaded.ok) {
    log("state unavailable, refusing to serve:", loaded.error);
    console.error("oc-phone-link: state unavailable:", loaded.error);
    return () => {};
  }
  if (!ensureCert()) {
    log("tls unavailable, refusing to serve");
    console.error("oc-phone-link: TLS unavailable (openssl); refusing to serve");
    return () => {};
  }

  const reset = stateAfterResetFlag(loaded.state, process.argv);
  state = reset;
  if (reset !== loaded.state) {
    if (!saveState(state)) {
      state = loaded.state;
      log("state reset not persisted: rolled back");
    }
  }
  log("state loaded", "keys:", state.keys.length);
  const startAddrs = discoveryAddresses();
  log("discovery addresses", startAddrs.length ? startAddrs.join(",") : "none");

  let udp = null;
  let udpOk = !NO_UDP;
  let announce = null;
  if (NO_UDP) {
    log("udp disabled: OC_PHONE_LINK_NO_UDP");
  } else {
    udp = createSocket({ type: "udp4", reuseAddr: false });
    udp.on("error", (e) => { udpOk = false; log("udp unavailable", e.code || e.message); });
    udp.on("message", (msg, rinfo) => {
      if (msg.toString().trim() !== PROBE) return;
      discoveryRequest(rinfo);
      try { udp.send(payload(), rinfo.port, rinfo.address); } catch (e) { log("reply fail", e.message); }
    });
    const udpHost = BIND_HOST === "0.0.0.0" ? "0.0.0.0" : BIND_HOST;
    udp.bind(UDP_PORT, udpHost, () => { udp.setBroadcast(true); log("udp listening", UDP_PORT, "bind", udpHost); });

    announce = setInterval(() => {
      if (!udpOk) return;
      const data = payload();
      const targets = new Set(["255.255.255.255"]);
      for (const a of lanAddresses()) {
        const ip = a.address.split(".").map(Number);
        const mask = (a.netmask || "255.255.255.0").split(".").map(Number);
        targets.add(ip.map((n, i) => (n & mask[i]) | (~mask[i] & 255)).join("."));
      }
      for (const t of targets) { try { udp.send(data, UDP_PORT, t); } catch {} }
    }, 3000);
    if (announce.unref) announce.unref();
  }

  const failServe = (tag) => (err) => { log(tag + " request failed", err && err.message ? err.message : String(err)); };
  const https = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => { handleAgent(req, res).catch(failServe("agent")); });
  https.maxConnections = MAX_CONNECTIONS;
  const proxyServer = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    proxy(req, res).catch((err) => {
      failServe("proxy")(err);
      try {
        if (!res.headersSent) json(req, res, 502, { ok: false, error: "upstream" });
        else res.end();
      } catch {}
    });
  });
  proxyServer.maxConnections = MAX_CONNECTIONS;
  proxyServer.requestTimeout = 0;
  proxyServer.headersTimeout = 60000;
  proxyServer.on("upgrade", (req, socket, head) => upgradeProxy(req, socket, head, upgradeSockets));
  const loopback = createHttpServer((req, res) => { handleLoopback(req, res).catch(failServe("loopback")); });
  loopback.maxConnections = MAX_CONNECTIONS;

  const servers = [];
  const upgradeSockets = new Set();
  const retryTimers = new Set();
  let stopping = false;
  const listen = (srv, portNum, host, tag) => {
    let wait = bindRetryMs;
    let retry = null;
    let tracked = false;
    srv.on("listening", () => {
      if (stopping) { try { srv.closeAllConnections(); } catch {} try { srv.close(); } catch {} return; }
      wait = bindRetryMs;
      if (!tracked) { tracked = true; servers.push(srv); }
      log(tag + " listening", portNum);
    });
    srv.on("error", (e) => {
      if (stopping) return;
      const code = e.code || e.message;
      if (code !== "EADDRINUSE" && code !== "EACCES") {
        log(tag + " unavailable", code);
        return;
      }
      if (retry) return;
      log(tag + " unavailable", code, "retry in " + wait + "ms");
      const timer = setTimeout(() => {
        retryTimers.delete(timer);
        retry = null;
        if (stopping) return;
        wait = Math.min(wait * 2, 30000);
        try { srv.listen(portNum, host); }
        catch (err) { log(tag + " retry failed", err.message); }
      }, wait);
      if (timer.unref) timer.unref();
      retry = timer;
      retryTimers.add(timer);
    });
    try { srv.listen(portNum, host); }
    catch (err) { log(tag + " listen failed", err.message); try { srv.close(); } catch {} }
  };
  listen(https, HTTPS_PORT, BIND_HOST, "https");
  listen(proxyServer, PROXY_PORT, BIND_HOST, "proxy");
  listen(loopback, LOOPBACK_PORT, "127.0.0.1", "loopback");

  if (process.env.OC_PHONE_LINK_TRANSPORT === "tunnel") {
    const exposed = createHttpServer((req, res) => { handleAgent(req, res, { exposed: true }).catch(failServe("exposed")); });
    exposed.maxConnections = MAX_CONNECTIONS;
    let exposedTracked = false;
    exposed.on("listening", () => {
      if (stopping) { try { exposed.closeAllConnections(); } catch {} try { exposed.close(); } catch {} return; }
      if (!exposedTracked) { exposedTracked = true; servers.push(exposed); }
    });
    exposed.on("error", (e) => log("exposed listener unavailable", e.code || e.message));
    exposed.listen(EXPOSED_PORT, "127.0.0.1");
    log("exposed listener 127.0.0.1:" + EXPOSED_PORT + " (plain http, tunnel-only)");
  }

  const aliveTimer = setInterval(() => {
    log("alive", VERSION, "keys", (state.keys || []).length, "up " + Math.round(process.uptime()) + "s");
  }, 600000);
  if (aliveTimer.unref) aliveTimer.unref();

  void resolvePort();
  void resolvePassword();
  log("beacon up", VERSION, "port " + cachedPort(), "bind " + BIND_HOST,
    "udp " + (NO_UDP ? "off" : "on"), "fp " + tls.fingerprint.slice(0, 12));
  startTray();
  console.log(JSON.stringify({
    app: APP_ID,
    agent: VERSION,
    url: publicInfo().url,
    panel: "http://127.0.0.1:" + LOOPBACK_PORT + "/?owner=" + state.owner,
  }));

  const stop = () => {
    const owns = beaconOwner === stop;
    stopping = true;
    for (const timer of retryTimers) clearTimeout(timer);
    retryTimers.clear();
    clearInterval(announce);
    clearInterval(aliveTimer);
    if (owns) stopTray();
    try { if (udp) udp.close(); } catch {}
    for (const sock of upgradeSockets) { try { sock.destroy(); } catch {} }
    upgradeSockets.clear();
    if (owns) { try { agent.destroy(); } catch {} }
    for (const srv of servers) {
      try { srv.closeAllConnections(); } catch {}
      try { srv.close(); } catch {}
    }
    if (owns) beaconOwner = null;
    if (globalThis[Symbol.for("oc-phone-link.beacon")] === stop) globalThis[Symbol.for("oc-phone-link.beacon")] = null;
    log("beacon stopped");
  };
  beaconOwner = stop;
  globalThis[Symbol.for("oc-phone-link.beacon")] = stop;
  return stop;
}

const sha256hex = (s) => createHash("sha256").update(String(s)).digest("hex");

const TEST_SEAM = !!process.env.OC_PHONE_LINK_TEST && process.env.OC_PHONE_LINK_TEST !== "0";
const testSeam = (fn) => (TEST_SEAM ? fn : () => {});

export const __test = {
  handleAgent,
  handleLoopback,
  loadState,
  stateAfterResetFlag,
  getState: () => (TEST_SEAM ? state : structuredClone(state)),
  setState: testSeam((s) => { state = s; }),
  freshState: blankState,
  clearLimits: testSeam(() => {
    reqHits.clear(); authFails.clear(); resetAuthGlobalFails(); unexpectedDiscoverySources.clear();
    authInFlight = 0; authInFlightByIp.clear();
  }),
  setClock: testSeam((fn) => { now = typeof fn === "function" ? fn : () => Date.now(); }),
  paths: { data: DATA_DIR, state: STATE, log: LOG, tls: TLS_DIR },
  pairCodeMatches,
  pairCodePattern: PAIR_CODE_RE.source,
  validPairCode,
  makePairCode,
  newPairCode,
  sha256hex,
  payload,
  gate,
  activeKey,
  touchKey,
  keyRecord,
  addCookie,
  revoke,
  resetKeysAndCode,
  proxy,
  upgradeProxy,
  forwardedHeaders,
  stripBeaconParams,
  ensureCert,
  ownerToken,
  ownerPost,
  isPrivatePeer,
  discoveryAddresses,
  discoveryRequest,
  shortFingerprint,
  selfPort: resolveSelfPort,
  resolveSelfPort,
  port: cachedPort,
  resolvePort,
  cachedPort,
  password: resolvePassword,
  resolvePassword,
  setUpstreamPort: testSeam((p) => { portCache = { at: Date.now(), port: p, ttl: 60000 }; }),
  setUpstreamTimeout: testSeam((ms) => { upstreamTimeoutMs = Number.isFinite(ms) && ms > 0 ? ms : UPSTREAM_TIMEOUT_MS; }),
  setBindRetryDelay: testSeam((ms) => { bindRetryMs = Number.isFinite(ms) && ms > 0 ? ms : BIND_RETRY_MS; }),
  setPortNegTtl: testSeam((ms) => { portNegTtlMs = Number.isFinite(ms) && ms > 0 ? ms : PORT_NEG_TTL_MS; }),
  setNetworkInterfaces: testSeam((fn) => {
    ifaceSource = typeof fn === "function" ? fn : networkInterfaces;
    lanCache = { at: 0, addrs: null };
  }),
  lanAddresses,
  proxyUrls,
  deviceView,
  trayPlan,
  trayExe: TRAY_EXE,
  setTraySpawn: testSeam(setTraySpawn),
  startTray: testSeam(startTray),
  stopTray: testSeam(stopTray),
  trayChild,
  cookieAttrs: KEY_COOKIE_ATTRS,
  ownerCookieAttrs: OWNER_COOKIE_ATTRS,
  constants: {
    STATE_VERSION, PASSWORD_NEG_TTL, KEY_TTL, KEY_ROTATE_AFTER,
    KEY_COOKIE_MAX_AGE, KEY_CAP, UPSTREAM_TIMEOUT_MS, BIND_RETRY_MS, UPSTREAM_PROBE_MS, EXPOSED_PORT,
    MAX_CONNECTIONS, PORT_POS_TTL_MS, PORT_NEG_TTL_MS,
    AUTH_FAIL_MAX, AUTH_WINDOW_MS, AUTH_LOCKOUT_MS,
    AUTH_GLOBAL_FAIL_MAX, AUTH_GLOBAL_WINDOW_MS, AUTH_GLOBAL_LOCKOUT_MS, DISCOVERY_SOURCE_CAP, HTTPS_PORT, PROXY_PORT, UDP_PORT,
  },
};
