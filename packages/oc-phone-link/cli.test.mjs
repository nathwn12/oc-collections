import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./cli.mjs", import.meta.url));

function seedDir() {
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-"));
  const state = {
    v: 5,
    pin: { salt: "ab".repeat(16), hash: "cd".repeat(32), at: 1, len: 4 },
    pinClaim: { ip: "192.168.1.50", name: "Pixel 9", at: 1 },
    keys: [
      { h: "aa".repeat(32), issued: 1, lastUsed: 1 },
      { h: "bb".repeat(32), issued: 1, lastUsed: 1 },
    ],
    owner: "ef".repeat(16),
  };
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  return { dir, owner: state.owner };
}

function run(dir, command) {
  return spawnSync(process.execPath, [CLI, command], {
    encoding: "utf8",
    env: { ...process.env, OC_PHONE_LINK_DATA_DIR: dir, OC_PHONE_LINK_PORT_BASE: "49599" },
  });
}

test("status reports saved PIN and key count without printing secrets", () => {
  const { dir, owner } = seedDir();
  const r = run(dir, "status");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PIN set \(4 digits, saved\)/);
  assert.match(r.stdout, /paired device keys 2/);
  assert.equal(r.stdout.includes(owner), false, "owner token must not be printed");
});

test("reset clears PIN and keys, keeps owner, and leaves a backup", () => {
  const { dir, owner } = seedDir();
  const r = run(dir, "reset");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /reset/);
  const after = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  assert.equal(after.pin, null);
  assert.equal(after.pinClaim, null);
  assert.deepEqual(after.keys, []);
  assert.equal(after.owner, owner, "owner token survives reset (panel link stays valid)");
  const backups = readdirSync(dir).filter((n) => n.startsWith("state.json.bak-"));
  assert.equal(backups.length, 1, "one timestamped backup kept");
  const before = JSON.parse(readFileSync(join(dir, backups[0]), "utf8"));
  assert.equal(before.pin.len, 4, "backup still holds the old PIN record");
});

test("reset with no state is a no-op success", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocpl-cli-empty-"));
  const r = run(dir, "reset");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing to reset/);
  assert.equal(existsSync(join(dir, "state.json")), false);
});
