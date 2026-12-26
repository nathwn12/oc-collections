#!/usr/bin/env node
import { randomInt } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

const DATA_DIR =
  process.env.OC_PHONE_LINK_DATA_DIR ||
  join(process.env.LOCALAPPDATA || process.cwd(), "OCPhoneLink");
const STATE = join(DATA_DIR, "state.json");
const PORT_BASE = Number(process.env.OC_PHONE_LINK_PORT_BASE || 0);
const LOOPBACK_PORT = PORT_BASE ? PORT_BASE + 2 : 41339;
const PAIR_CODE_RE = /^\d{6}$/;

function readState() {
  if (!existsSync(STATE)) return null;
  return JSON.parse(readFileSync(STATE, "utf8"));
}

function backupState() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${STATE}.bak-${stamp}`;
  copyFileSync(STATE, backup);
  return backup;
}

function newPairCode(oldCode) {
  for (let i = 0; i < 1000; i += 1) {
    const c = String(randomInt(0, 1000000)).padStart(6, "0");
    if (c !== oldCode) return c;
  }
  const n = ((Number(oldCode) || 0) + 1) % 1000000;
  return String(n).padStart(6, "0");
}

function liveReset(owner) {
  return new Promise((resolve) => {
    let body = "";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: LOOPBACK_PORT,
        path: "/reset",
        method: "POST",
        headers: {
          Cookie: `ocpl_owner=${owner}`,
          "Content-Type": "application/json",
        },
        timeout: 3000,
      },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (c) => { if (body.length < 4096) body += c; });
        res.on("error", () => finish(null));
        res.on("end", () => {
          if (res.statusCode !== 200) return finish(null);
          try {
            const j = JSON.parse(body || "{}");
            if (j && j.ok && typeof j.pairCode === "string" && PAIR_CODE_RE.test(j.pairCode)) {
              return finish(j.pairCode);
            }
          } catch {}
          finish(null);
        });
      },
    );
    req.on("error", () => finish(null));
    req.on("timeout", () => {
      req.destroy();
      finish(null);
    });
    req.end("{}");
  });
}

async function reset() {
  const state = readState();
  if (!state) {
    console.log(`oc-phone-link: no state at ${STATE}; nothing to reset.`);
    return 0;
  }
  const keyCount = Array.isArray(state.keys) ? state.keys.length : 0;
  const backup = backupState();
  console.log(`oc-phone-link: backed up state to ${backup}`);
  if (state.owner) {
    const liveCode = await liveReset(state.owner);
    if (liveCode) {
      console.log(
        `oc-phone-link: reset via running beacon (${keyCount} device key(s) revoked, pair code rotated to ${liveCode}).`,
      );
      return 0;
    }
  }
  const next = {
    v: 6,
    pairCode: newPairCode(state.pairCode),
    pausePairing: state.pausePairing === true,
    keys: [],
    owner: state.owner,
  };
  const tmp = STATE + ".tmp";
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, STATE);
  console.log(
    `oc-phone-link: reset state file directly (${keyCount} device key(s) revoked, pair code rotated to ${next.pairCode}).`,
  );
  return 0;
}

function status() {
  const state = readState();
  if (!state) {
    console.log(`oc-phone-link: no state at ${STATE} (not set up yet).`);
    return 0;
  }
  const keys = Array.isArray(state.keys) ? state.keys.length : 0;
  const pairCode = typeof state.pairCode === "string" && state.pairCode.length
    ? state.pairCode : "(none)";
  console.log(`oc-phone-link: data dir ${DATA_DIR}`);
  console.log(`oc-phone-link: pair code ${pairCode}`);
  if (state.pausePairing === true) console.log("oc-phone-link: pairing paused");
  console.log(`oc-phone-link: paired device keys ${keys}`);
  return 0;
}

function code() {
  const state = readState();
  if (!state) {
    console.log(`oc-phone-link: no state at ${STATE} (not set up yet).`);
    return 0;
  }
  if (typeof state.pairCode === "string" && PAIR_CODE_RE.test(state.pairCode)) {
    console.log(state.pairCode);
    return 0;
  }
  console.log(`oc-phone-link: no pair code in ${STATE}.`);
  return 0;
}

const command = process.argv[2] || "status";
try {
  if (command === "reset") process.exitCode = await reset();
  else if (command === "status") process.exitCode = status();
  else if (command === "code") process.exitCode = code();
  else if (command === "-h" || command === "--help" || command === "help") {
    console.log("Usage: oc-phone-link <status|code|reset>");
    console.log("  status  Show data dir, pair code, paused state and how many devices are paired.");
    console.log("  code    Print the current 6-digit pair code.");
    console.log("  reset   Revoke all paired device keys and rotate the pair code (backup kept).");
  } else {
    console.error(`oc-phone-link: unknown command "${command}" (try: status | code | reset)`);
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`oc-phone-link: ${e.message}`);
  process.exitCode = 1;
}
