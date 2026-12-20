
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ERROR_CODES, JanuaError, invalidArgs } from './errors.js';

const PACKAGE_NAME = '@nathwn12/janua';

export const POINTER_FILE = 'current.json';
export const LOCK_FILE = 'upgrade.lock';
const VERSIONS_DIR = 'versions';
export const CLI_ENTRY = `node_modules/${PACKAGE_NAME}/bin/janua-cli.js`;
export const RUN_MARKER = 'UPGRADE_OK';

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PROBE_TIMEOUT_MS = 15000;
const INSTALL_TIMEOUT_MS = 600000;
const STAGE_PREFIX = '.stage-';
const OLD_PREFIX = '.old-';

export function resolveHome(env = process.env, platform = process.platform) {
  if (env.JANUA_HOME) return env.JANUA_HOME;
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(base, 'janua');
  }
  const base = env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'janua');
}

export function readPointer(home = resolveHome()) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(home, POINTER_FILE), 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.version !== 'string' || !VERSION_PATTERN.test(parsed.version)) {
    return null;
  }
  const bin = parsed.bin === undefined ? CLI_ENTRY : parsed.bin;
  if (bin !== CLI_ENTRY) return null;
  return { version: parsed.version, bin };
}

export function pointerBinPath(home = resolveHome()) {
  const pointer = readPointer(home);
  if (!pointer) return null;
  const bin = join(home, VERSIONS_DIR, pointer.version, pointer.bin);
  return existsSync(bin) ? bin : null;
}

function upgradeFailed(message) {
  return new JanuaError(ERROR_CODES.UPGRADE_FAILED, message);
}

function assertVersion(version) {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
    throw invalidArgs(`"${version}" is not a version like 0.4.0`);
  }
  return version;
}

function describe(err) {
  return err && err.message ? err.message : String(err);
}

const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

function isBusy(err) {
  return Boolean(err && BUSY_CODES.has(err.code));
}

function busyRefusal(what, err) {
  return new JanuaError(
    ERROR_CODES.UPGRADE_FAILED,
    `${what} (${err.code}: ${describe(err)}); a session running the current version may hold it open — `
    + 'end only those sessions (never the MCP client), then run `janua upgrade` again; '
    + 'the current version was not changed',
  );
}

function removeQuiet(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
  }
}


function probe(bin, args) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  if (result.error) return { ok: false, code: -1, out: result.error.message };
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return { ok: result.status === 0, code: result.status ?? -1, out };
}

function verify(prefix, version) {
  const bin = join(prefix, CLI_ENTRY);
  if (!existsSync(bin)) return { ok: false, reason: `${prefix} has no ${CLI_ENTRY}` };

  const versioned = probe(bin, ['--version']);
  if (!versioned.ok || versioned.out !== version) {
    return {
      ok: false,
      reason: `--version exit ${versioned.code}, answered "${versioned.out}", want "${version}"`,
    };
  }

  const ran = probe(bin, [
    'run',
    '--',
    process.execPath,
    '-e',
    `process.stdout.write(${JSON.stringify(RUN_MARKER)})`,
  ]);
  if (!ran.ok || ran.out !== RUN_MARKER) {
    return {
      ok: false,
      reason: `run exit ${ran.code}, answered "${ran.out}", want "${RUN_MARKER}"`,
    };
  }

  return { ok: true };
}


function quoteForCmd(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg}"` : arg;
}

export function npmCommandLine(args) {
  if (process.platform !== 'win32') return { file: 'npm', args, shell: false };
  return { file: ['npm', ...args].map(quoteForCmd).join(' '), args: [], shell: true };
}

function runNpm(args, timeoutMs) {
  const command = npmCommandLine(args);
  const result = spawnSync(command.file, command.args, {
    encoding: 'utf8',
    shell: command.shell,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error) throw upgradeFailed(`npm could not run: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ');
    throw upgradeFailed(`npm ${args[0]} failed with exit ${result.status}: ${detail}`);
  }
  return `${result.stdout ?? ''}`;
}

export function npmInstallArgs(version) {
  return ['install', PACKAGE_NAME + '@' + version, '--omit=dev', '--no-audit', '--no-fund'];
}

export function npmInstall({ prefix, version }) {
  runNpm(['install', '--prefix', prefix, `${PACKAGE_NAME}@${version}`, '--omit=dev', '--no-audit', '--no-fund'], INSTALL_TIMEOUT_MS);
}

export function npmLatest() {
  const out = runNpm(['view', PACKAGE_NAME, 'version'], 60000).trim();
  return assertVersion(out.split('\n').pop().trim());
}


const OWNER_FILE = 'owner.json';

function readOwner(lockDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(lockDir, OWNER_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function release(lockDir, token) {
  const owner = readOwner(lockDir);
  if (!owner || owner.token !== token) return;
  try {
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
  }
}

function acquireLock(home, { now = Date.now } = {}) {
  const lockDir = join(home, LOCK_FILE);
  const token = randomUUID();

  try {
    mkdirSync(lockDir);
  } catch (err) {
    if (!err || err.code !== 'EEXIST') {
      throw upgradeFailed(`cannot take ${lockDir}: ${describe(err)}`);
    }
    const owner = readOwner(lockDir);
    const who = owner && Number.isInteger(owner.pid) ? ` (pid ${owner.pid})` : '';
    throw new JanuaError(
      ERROR_CODES.UPGRADE_IN_PROGRESS,
      `another upgrade holds ${lockDir}${who}; if no \`janua upgrade\` is running, `
      + 'delete that directory and run the upgrade again',
    );
  }

  try {
    writeFileSync(
      join(lockDir, OWNER_FILE),
      `${JSON.stringify({ pid: process.pid, startedAt: now(), token })}\n`,
    );
  } catch (err) {
    rmSync(lockDir, { recursive: true, force: true });
    throw upgradeFailed(`cannot record the upgrade owner in ${lockDir}: ${describe(err)}`);
  }

  return () => release(lockDir, token);
}


function stage({ versionsDir, version, install, home }) {
  const prefix = join(versionsDir, `${STAGE_PREFIX}${version}~${process.pid}~${randomUUID()}`);
  mkdirSync(prefix, { recursive: true });

  try {
    install({ prefix, version, home });
  } catch (err) {
    removeQuiet(prefix);
    throw err instanceof JanuaError ? err : upgradeFailed(`install failed: ${describe(err)}`);
  }

  const check = verify(prefix, version);
  if (!check.ok) {
    removeQuiet(prefix);
    throw upgradeFailed(`${version} is not usable: ${check.reason}`);
  }

  return prefix;
}

function restore(backup, target, rename) {
  try {
    rename(backup, target);
  } catch {
  }
}

function swap({ prefix, target, versionsDir, version, rename }) {
  const backup = join(versionsDir, `${OLD_PREFIX}${version}~${randomUUID()}`);
  rmSync(backup, { recursive: true, force: true });
  const hadTarget = existsSync(target);
  if (hadTarget) {
    try {
      rename(target, backup);
    } catch (err) {
      removeQuiet(prefix);
      throw isBusy(err)
        ? busyRefusal(`cannot set aside the existing ${version} at ${target}`, err)
        : upgradeFailed(`cannot set aside the existing ${version} at ${target}: ${describe(err)}`);
    }
  }

  try {
    rename(prefix, target);
  } catch (err) {
    removeQuiet(prefix);
    if (hadTarget) restore(backup, target, rename);
    throw isBusy(err)
      ? busyRefusal(`cannot move ${version} into ${target}`, err)
      : upgradeFailed(`cannot move ${version} into ${target}: ${describe(err)}`);
  }

  const check = verify(target, version);
  if (!check.ok) {
    removeQuiet(target);
    if (hadTarget) restore(backup, target, rename);
    throw upgradeFailed(`${version} does not answer from ${target}: ${check.reason}`);
  }

  if (hadTarget) removeQuiet(backup);
}

function sweep(versionsDir) {
  let entries;
  try {
    entries = readdirSync(versionsDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name.startsWith(STAGE_PREFIX)) {
      removeQuiet(join(versionsDir, name));
      continue;
    }
    if (!name.startsWith(OLD_PREFIX)) continue;
    const version = name.slice(OLD_PREFIX.length).split('~')[0];
    if (existsSync(join(versionsDir, version))) {
      removeQuiet(join(versionsDir, name));
    }
  }
}

function writePointer(home, version, rename) {
  const target = join(home, POINTER_FILE);
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ version, bin: CLI_ENTRY }, null, 2)}\n`);
    rename(tmp, target);
  } catch (err) {
    removeQuiet(tmp);
    throw isBusy(err)
      ? busyRefusal(`cannot switch ${target} to ${version}`, err)
      : upgradeFailed(`cannot write ${target}: ${describe(err)}`);
  }
}

export async function upgrade(options = {}) {
  const {
    version: requested,
    home = resolveHome(),
    install = npmInstall,
    resolveLatest = npmLatest,
    now = Date.now,
    rename = renameSync,
  } = options;

  if (requested !== undefined) assertVersion(requested);

  const versionsDir = join(home, VERSIONS_DIR);
  mkdirSync(versionsDir, { recursive: true });

  const releaseLock = acquireLock(home, { now });
  try {
    sweep(versionsDir);

    const from = readPointer(home)?.version ?? null;
    const version = requested === undefined ? resolveLatest() : requested;
    assertVersion(version);
    const started = now();
    const target = join(versionsDir, version);

    if (version === from && existsSync(join(target, CLI_ENTRY))) {
      return { from, to: version, home, alreadyCurrent: true, staged: false, verified: false, switched: false };
    }

    const kept = existsSync(target) ? verify(target, version) : { ok: false };
    let staged = false;

    if (!kept.ok) {
      const prefix = stage({ versionsDir, version, install, home });
      swap({ prefix, target, versionsDir, version, rename });
      staged = true;
    }

    writePointer(home, version, rename);

    return {
      from,
      to: version,
      home,
      versionDir: target,
      previous: from === null ? null : join(versionsDir, from),
      alreadyCurrent: false,
      staged,
      verified: true,
      switched: true,
      durationMs: now() - started,
    };
  } finally {
    releaseLock();
  }
}
