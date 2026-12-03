import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const PACKAGE = path.join(import.meta.dirname, '..');
const CLI = process.env.OC_TALK_GUARD_CLI;
const VERSION = process.env.OC_TALK_GUARD_VERSION || '2.4.4';
const PLUGIN_ENTRY = process.env.OC_TALK_GUARD_PLUGIN_ENTRY ? path.resolve(process.env.OC_TALK_GUARD_PLUGIN_ENTRY) : path.join(PACKAGE, 'src', 'index.js');
const TRANSPORT_ENTRY = process.env.OC_TALK_GUARD_TRANSPORT_ENTRY ? path.resolve(process.env.OC_TALK_GUARD_TRANSPORT_ENTRY) : path.join(PACKAGE, 'src', 'transport.mjs');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-talk-guard-'));
const MIN_LIVE_TESTS = 4;
const TWO_SESSION_TEST = 'live: a send from one real session lands in another, and both inboxes carry the addressed ids';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function processInfo(pid) {
  if (process.platform === 'win32') {
    const script = '$p = Get-CimInstance Win32_Process -Filter "ProcessId = ' + pid + '"; if ($p) { "$($p.ParentProcessId)|$($p.ExecutablePath)|$($p.CommandLine)" }';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (r.error || r.status !== 0) return null;
    const parts = (String(r.stdout || '').trim().split(/\r?\n/).pop() || '').split('|');
    if (parts.length < 3) return null;
    return { ppid: Number(parts[0]), executable: parts[1], command: parts.slice(2).join('|') };
  }
  const r = spawnSync('ps', ['-o', 'ppid=,comm=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return null;
  const match = /^\s*(\d+)\s+(\S+)\s+([\s\S]+)$/.exec(String(r.stdout || '').trim().split(/\r?\n/)[0] || '');
  return match ? { ppid: Number(match[1]), executable: match[2], command: match[3] } : null;
}

function sameExecutable(found, expected) {
  if (!found || !expected) return false;
  if (process.platform !== 'win32') return path.basename(found) === path.basename(expected);
  return path.resolve(found).toLowerCase() === path.resolve(expected).toLowerCase();
}

function verifyOwnedService(pid, launcherPID) {
  if (!alive(pid) || pid === process.pid) return false;
  let current = pid;
  for (let depth = 0; depth < 6; depth++) {
    const info = processInfo(current);
    if (!info) return false;
    if (depth === 0 && (!sameExecutable(info.executable, CLI) || !/\bserve\b/.test(info.command) || !/--service/.test(info.command))) return false;
    if (current === launcherPID) return true;
    if (!Number.isInteger(info.ppid) || info.ppid <= 0) return false;
    current = info.ppid;
  }
  return false;
}

function scrub(text, secret) {
  let value = String(text === undefined || text === null ? '' : text);
  if (secret) {
    value = value.split(secret).join('[redacted]');
    value = value.split(Buffer.from('opencode:' + secret).toString('base64')).join('[redacted]');
    value = value.split(encodeURIComponent(secret)).join('[redacted]');
  }
  return value;
}

function isolate(stateFile) {
  const env = { ...process.env };
  env.XDG_CONFIG_HOME = path.join(ROOT, 'config');
  env.XDG_DATA_HOME = path.join(ROOT, 'data');
  env.XDG_CACHE_HOME = path.join(ROOT, 'cache');
  env.XDG_STATE_HOME = path.join(ROOT, 'state');
  env.OPENCODE_CONFIG_DIR = env.XDG_CONFIG_HOME;
  env.OPENCODE_DISABLE_PROJECT_CONFIG = '1';
  env.HOME = ROOT;
  env.USERPROFILE = ROOT;
  env.TEMP = path.join(ROOT, 'tmp');
  env.TMP = env.TEMP;
  env.TMPDIR = env.TEMP;
  env.npm_config_cache = path.join(ROOT, 'cache', 'npm');
  env.OC_TALK_STATE_FILE = stateFile;
  delete env.OC_TALK_PLUGIN_ENTRY;
  delete env.OC_TALK_TRANSPORT_ENTRY;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function request(port, pathname, password) {
  const auth = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  return new Promise((resolve) => {
    const req = http.request(
      { method: 'GET', host: '127.0.0.1', port, path: pathname, headers: { authorization: auth, accept: 'application/json' } },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ ok: true, status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', (error) => resolve({ ok: false, code: (error && error.code) || 'request_failed' }));
    req.setTimeout(5000, () => req.destroy());
    req.end();
  });
}

function waitExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(ms)]);
}

function liveResults(output, declared) {
  const lines = [...output.matchAll(/^\s*(ok|not ok)\s+\d+\s*-\s*(live:[^\r\n]*)$/gm)];
  const skipped = lines.filter((line) => /\bSKIP\b/.test(line[2])).map((line) => line[2].trim());
  const passed = lines.filter((line) => line[1] === 'ok' && !/\bSKIP\b/.test(line[2])).map((line) => line[2].trim());
  if (skipped.length) throw new Error('live test skipped: ' + skipped.join('; '));
  if (passed.length < declared) throw new Error('live tests passed ' + passed.length + ' of ' + declared + ' declared');
  if (!passed.some((name) => name.includes(TWO_SESSION_TEST))) throw new Error('the two-session live test did not pass');
  return passed.length;
}

let child = null;
let state = null;
let ownedPid = null;
let status = 1;
let failure = '';

try {
  if (!CLI) throw new Error('OC_TALK_GUARD_CLI is not set');
  for (const dir of ['config', 'data', 'cache', 'state', 'tmp', 'cwd']) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
  const stateFile = path.join(ROOT, 'state', 'opencode', 'service.json');
  if (fs.existsSync(stateFile)) throw new Error('the isolated state file already exists');
  const env = isolate(stateFile);
  const cliStat = fs.statSync(CLI);
  if (!cliStat.isFile()) throw new Error('OC_TALK_GUARD_CLI is not a file');
  if (cliStat.size < 1024 * 1024) throw new Error('the pinned CLI binary is a stub; its lifecycle script was blocked');
  console.log('guard: cli executable bytes=' + cliStat.size);

  const version = spawnSync(CLI, ['--version'], { encoding: 'utf8', env, timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true });
  if (version.error || version.status !== 0) throw new Error('the pinned CLI did not run');
  const printed = String(version.stdout || '').trim();
  if (!printed.includes(VERSION)) throw new Error('expected OpenCode ' + VERSION + ', got ' + printed);
  console.log('guard: cli ' + printed);

  child = spawn(CLI, ['serve', '--hostname', '127.0.0.1', '--port', '0', '--service'], {
    cwd: path.join(ROOT, 'cwd'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.resume();
  child.stderr.resume();
  console.log('guard: launcher pid=' + child.pid);

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (fs.existsSync(stateFile)) {
      try {
        state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      } catch {
        state = null;
      }
    }
    if (state) break;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('service exited before publishing its endpoint (code=' + child.exitCode + ', signal=' + child.signalCode + ')');
    await sleep(100);
  }
  if (!state) throw new Error('service did not publish an endpoint within 45s');
  if (state.version !== VERSION) throw new Error('published service version is ' + String(state.version) + ', not ' + VERSION);
  if (typeof state.password !== 'string' || !state.password) throw new Error('published service has no credential');
  if (!alive(state.pid) || state.pid === process.pid) throw new Error('published service pid is not a usable running process');
  if (state.pid === child.pid) ownedPid = state.pid;
  if (!verifyOwnedService(state.pid, child.pid)) throw new Error('published service pid is not a verified child of this guard');
  ownedPid = state.pid;
  const published = new URL(state.url);
  if (published.protocol !== 'http:' || !['127.0.0.1', '0.0.0.0', 'localhost'].includes(published.hostname)) throw new Error('published endpoint is not loopback http');
  const port = Number(published.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('published endpoint has no usable port');

  const doc = await request(port, '/openapi.json', state.password);
  if (!doc.ok || doc.status !== 200) throw new Error('the spawned service did not serve /openapi.json');
  let spec;
  try {
    spec = JSON.parse(doc.body);
  } catch {
    throw new Error('the spawned service returned a non-JSON openapi document');
  }
  if (!spec || !spec.paths || !spec.paths['/api/session/{sessionID}/synthetic'] || !spec.paths['/api/session/{sessionID}/synthetic'].post) {
    throw new Error('the spawned service does not expose the V2 synthetic route');
  }
  console.log('guard: spawned service pid=' + state.pid + ' version=' + state.version + ' port=' + port + ' state=' + stateFile);

  const testEnv = isolate(stateFile);
  testEnv.OC_TALK_LIVE = '1';
  testEnv.OC_TALK_PLUGIN_ENTRY = PLUGIN_ENTRY;
  testEnv.OC_TALK_TRANSPORT_ENTRY = TRANSPORT_ENTRY;
  for (const entry of [PLUGIN_ENTRY, TRANSPORT_ENTRY]) {
    if (!fs.existsSync(entry) || !fs.statSync(entry).isFile()) throw new Error('plugin/transport entry is not a file: ' + entry);
  }
  const liveFile = path.join(PACKAGE, 'test', 'live.test.js');
  const declared = (fs.readFileSync(liveFile, 'utf8').match(/test\('live:/g) || []).length;
  if (declared < MIN_LIVE_TESTS) throw new Error('live suite declares only ' + declared + ' live tests');
  const tests = fs.readdirSync(path.join(PACKAGE, 'test')).filter((name) => name.endsWith('.test.js')).sort().map((name) => path.join(PACKAGE, 'test', name));
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests], {
    cwd: PACKAGE,
    env: testEnv,
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  const output = (result.stdout || '') + '\n' + (result.stderr || '');
  process.stdout.write(scrub(result.stdout, state.password));
  process.stderr.write(scrub(result.stderr, state.password));
  if (result.error) throw new Error('the test process failed to start');
  const passed = liveResults(output, declared);
  console.log('guard: live tests passed=' + passed + ' declared=' + declared + ' skipped=0');
  status = result.status === 0 ? 0 : 1;
  console.log('guard: tests exit=' + result.status);
} catch (error) {
  failure = error && error.message ? error.message : String(error);
  status = 1;
} finally {
  const stopped = [];
  if (ownedPid) {
    try {
      if (alive(ownedPid)) {
        process.kill(ownedPid, 'SIGTERM');
        stopped.push('service:terminated');
      } else {
        stopped.push('service:gone');
      }
    } catch {
      stopped.push('service:kill-failed');
    }
    for (let i = 0; i < 50 && alive(ownedPid); i++) await sleep(100);
    if (alive(ownedPid)) {
      try {
        process.kill(ownedPid, 'SIGKILL');
        stopped.push('service:killed');
      } catch {
        stopped.push('service:kill-failed');
      }
      await sleep(200);
    }
  }
  if (child) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      stopped.push('launcher:terminated');
    } else {
      stopped.push('launcher:gone');
    }
    await waitExit(child, 5000);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      stopped.push('launcher:killed');
    }
  }
  let removed = false;
  for (let i = 0; i < 20; i++) {
    try {
      fs.rmSync(ROOT, { recursive: true, force: true });
      removed = true;
      break;
    } catch {
      await sleep(200);
    }
  }
  console.log('guard: cleanup ' + (stopped.length ? stopped.join(' ') : 'nothing-started') + ' root=' + (removed ? 'removed' : 'kept'));
  if (!removed) {
    status = 1;
    failure = failure || 'isolated root was not removed';
  }
  if (failure) console.log('guard: FAIL ' + failure);
  if (status !== 0) console.log('guard: verdict fail');
  else console.log('guard: verdict pass');
}

process.exit(status);
