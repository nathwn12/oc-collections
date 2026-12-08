import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownedProcess, ownedProcessCacheFile } from "../src/tui/owned-process.js";
import { readCodex } from "../src/tui/codex-quota.js";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check: () => boolean, label: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("timed out after " + timeoutMs + "ms waiting for " + label);
    await sleep(10);
  }
}
async function waitFile(path: string) {
  await waitFor(() => {
    try { return existsSync(path) && readFileSync(path, "utf8").trim().length > 0; } catch { return false; }
  }, "fixture pid file " + path, 15_000);
  return Number(readFileSync(path, "utf8"));
}
async function gone(pid: number) {
  await waitFor(() => {
    try { process.kill(pid, 0); return false; } catch { return true; }
  }, "owned fixture pid " + pid + " to exit", 5_000);
}

test.skipIf(process.platform !== "win32")("Windows job reaps a detached descendant when its supervisor is killed", async () => {
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-job-"));
  const command = ownedProcess(process.execPath, [join(import.meta.dir, "dex-owned-fixture.cjs"), "tree", directory]);
  const child = spawn(command.command, command.args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  try {
    const native = await waitFile(join(directory, "native"));
    const descendant = await waitFile(join(directory, "descendant"));
    child.kill("SIGKILL");
    await gone(child.pid!);
    await gone(native);
    await gone(descendant);
  } finally { child.kill("SIGKILL"); rmSync(directory, { recursive: true, force: true }); }
}, 25000);

test.skipIf(process.platform !== "win32")("Windows job reaps its private server and detached descendant after owner crash", async () => {
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-owner-"));
  const owner = spawn(process.execPath, [join(import.meta.dir, "dex-owned-fixture.cjs"), "owner", directory], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const supervisor = await waitFile(join(directory, "supervisor"));
    const native = await waitFile(join(directory, "native"));
    const descendant = await waitFile(join(directory, "descendant"));
    owner.kill("SIGKILL");
    await gone(owner.pid!);
    await gone(supervisor);
    await gone(native);
    await gone(descendant);
  } finally { owner.kill("SIGKILL"); rmSync(directory, { recursive: true, force: true }); }
}, 25000);

test.skipIf(process.platform !== "win32")("Windows job reaps remaining descendants after successful quota and timeout", async () => {
  for (const mode of ["tree-success", "tree"]) {
    const directory = mkdtempSync(join(tmpdir(), "flight-deck-request-"));
    try {
      const command = ownedProcess(process.execPath, [join(import.meta.dir, "dex-owned-fixture.cjs"), mode, directory]);
      const pending = readCodex(undefined, { ...command, timeoutMs: mode === "tree" ? 4000 : 12000 });
      const native = await waitFile(join(directory, "native"));
      const descendant = await waitFile(join(directory, "descendant"));
      const result = await pending;
      if (mode === "tree-success") expect(result?.account).toEqual({ type: "chatgpt", planType: "plus" });
      else expect(result).toBeUndefined();
      await gone(native);
      await gone(descendant);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}, 30000);

function launchTrivial(): Promise<number> {
  const command = ownedProcess(process.execPath, ["-e", ""]);
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.on("error", reject);
    child.on("exit", code => resolve(code ?? -1));
  });
}

async function withCacheDir(run: () => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "flight-deck-owned-cache-"));
  const previous = process.env.OC_FLIGHT_DECK_OWNED_CACHE_DIR;
  process.env.OC_FLIGHT_DECK_OWNED_CACHE_DIR = directory;
  try { await run(); } finally {
    if (previous === undefined) delete process.env.OC_FLIGHT_DECK_OWNED_CACHE_DIR;
    else process.env.OC_FLIGHT_DECK_OWNED_CACHE_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  }
}

test.skipIf(process.platform !== "win32")("owned-process assembly cache is published once and reused by a second launch", async () => {
  await withCacheDir(async () => {
    const cacheFile = ownedProcessCacheFile();
    expect(existsSync(cacheFile)).toBe(false);
    expect(await launchTrivial()).toBe(0);
    expect(existsSync(cacheFile)).toBe(true);
    const published = statSync(cacheFile);
    expect(published.size).toBeGreaterThan(0);
    expect(await launchTrivial()).toBe(0);
    expect(statSync(cacheFile).mtimeMs).toBe(published.mtimeMs);
  });
}, 30000);

test.skipIf(process.platform !== "win32")("owned-process assembly cache falls back when the cached assembly is corrupt", async () => {
  await withCacheDir(async () => {
    const cacheFile = ownedProcessCacheFile();
    writeFileSync(cacheFile, "not a dll");
    expect(await launchTrivial()).toBe(0);
    expect(await launchTrivial()).toBe(0);
  });
}, 30000);

test.skipIf(process.platform !== "win32")("owned-process assembly cache survives concurrent first launches", async () => {
  await withCacheDir(async () => {
    const codes = await Promise.all([launchTrivial(), launchTrivial(), launchTrivial(), launchTrivial()]);
    expect(codes).toEqual([0, 0, 0, 0]);
    const cacheFile = ownedProcessCacheFile();
    expect(existsSync(cacheFile)).toBe(true);
    const header = readFileSync(cacheFile).subarray(0, 2).toString();
    expect(header).toBe("MZ");
    expect(await launchTrivial()).toBe(0);
  });
}, 60000);
