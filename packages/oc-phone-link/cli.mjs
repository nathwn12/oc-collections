#!/usr/bin/env node
// oc-phone-link command line: status and manual reset only.
// The PIN and device keys persist across restarts and updates; nothing
// clears them automatically. Reset runs only when someone runs this
// command (or asks their agent to) on the PC that owns the state.
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

const DATA_DIR =
  process.env.OC_PHONE_LINK_DATA_DIR ||
  join(process.env.LOCALAPPDATA || process.cwd(), "OCPhoneLink");
const STATE = join(DATA_DIR, "state.json");
const PORT_BASE = Number(process.env.OC_PHONE_LINK_PORT_BASE || 0);
const LOOPBACK_PORT = PORT_BASE ? PORT_BASE + 2 : 41339;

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

function liveReset(owner) {
  return new Promise((resolve) => {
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
        res.resume();
        res.on("end", () => resolve(res.statusCode === 200));
      },
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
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
  const hadPin = !!(state.pin && state.pin.hash);
  const keyCount = Array.isArray(state.keys) ? state.keys.length : 0;
  const backup = backupState();
  console.log(`oc-phone-link: backed up state to ${backup}`);
  if (state.owner && (await liveReset(state.owner))) {
    console.log(
      `oc-phone-link: reset via running beacon (PIN ${hadPin ? "cleared" : "was not set"}, ${keyCount} device key(s) revoked). Set a new PIN on the PC panel, then pair the phone again.`,
    );
    return 0;
  }
  state.pin = null;
  state.pinClaim = null;
  state.keys = [];
  delete state.pinResetNeeded;
  const tmp = STATE + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE);
  console.log(
    `oc-phone-link: reset state file directly (PIN ${hadPin ? "cleared" : "was not set"}, ${keyCount} device key(s) revoked). Set a new PIN on the PC panel, then pair the phone again.`,
  );
  return 0;
}

function status() {
  const state = readState();
  if (!state) {
    console.log(`oc-phone-link: no state at ${STATE} (not set up yet).`);
    return 0;
  }
  const hasPin = !!(state.pin && state.pin.hash);
  const keys = Array.isArray(state.keys) ? state.keys.length : 0;
  console.log(`oc-phone-link: data dir ${DATA_DIR}`);
  console.log(`oc-phone-link: PIN ${hasPin ? `set (${state.pin.len || "?"} digits, saved)` : "not set"}`);
  console.log(`oc-phone-link: paired device keys ${keys}`);
  return 0;
}

const command = process.argv[2] || "status";
try {
  if (command === "reset") process.exitCode = await reset();
  else if (command === "status") process.exitCode = status();
  else if (command === "-h" || command === "--help" || command === "help") {
    console.log("Usage: oc-phone-link <status|reset>");
    console.log("  status  Show whether a PIN is saved and how many devices are paired.");
    console.log("  reset   Manually clear the saved PIN and all paired device keys (backup kept).");
  } else {
    console.error(`oc-phone-link: unknown command "${command}" (try: status | reset)`);
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`oc-phone-link: ${e.message}`);
  process.exitCode = 1;
}
