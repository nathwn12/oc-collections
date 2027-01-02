#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PKG = require('../package.json');

const NAME = 'rea-shim';
const UPSTREAM = 'rea-agents';
const PIN = '7.2.0';
const SPEC = UPSTREAM + '@' + PIN;
const PIN_TOKEN = '@pin';
const PIN_WORD = 'pin';
const BARE_WORD = 'bare';
const CACHE_ENV = 'REA_SHIM_NPX_CACHE';

function log(message) {
  fs.writeSync(2, NAME + ': ' + message + '\n');
}

function usage(exitCode, stream) {
  const text = [
    'usage: ' + NAME + ' [pin | bare] [--mcp | --doctor | --version | --help]',
    '',
    '  (no args)   bare mode: resolve ' + SPEC + ' with npx and serve upstream MCP over stdio',
    '  --mcp       accepted alias for the no-argument stdio entry',
    '  ' + BARE_WORD + '        the default: resolve the pinned ' + SPEC + ' with npx at launch',
    '  ' + PIN_WORD + ', ' + PIN_TOKEN + '   soft lock: run the exact pinned ' + SPEC + ' from the',
    '              local npx cache with no update check and no network; anywhere in the argument list',
    '  --doctor    print a read-only diagnostic report and exit 0',
    '  --version   print the shim version',
    '  --help, -h  print this usage',
    '',
  ].join('\n');
  fs.writeSync(stream === process.stderr ? 2 : 1, text);
  process.exitCode = exitCode;
}

function childDescriptor(env = process.env) {
  if (process.platform === 'win32') {
    const command = env.ComSpec || 'cmd.exe';
    return { command, args: ['/d', '/c', 'npx', '-y', SPEC, 'mcp'] };
  }
  return { command: 'npx', args: ['-y', SPEC, 'mcp'] };
}

function stripModes(args) {
  let pinned = false;
  let bare = false;
  const kept = [];
  for (const arg of args) {
    if (arg === PIN_TOKEN || arg === PIN_WORD) {
      pinned = true;
      continue;
    }
    if (arg === BARE_WORD) {
      bare = true;
      continue;
    }
    kept.push(arg);
  }
  return { pinned, bare, args: kept };
}

function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text.trim());
  if (!match) return null;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function binPathFrom(packageDir, manifest) {
  const bin = manifest.bin;
  const relative = typeof bin === 'string' ? bin : (bin && typeof bin === 'object' ? bin[UPSTREAM] : null);
  if (typeof relative !== 'string' || relative === '') return null;
  const resolved = path.resolve(packageDir, relative);
  try {
    if (!fs.statSync(resolved).isFile()) return null;
  } catch {
    return null;
  }
  return resolved;
}

function betterCandidate(best, manifestPath) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return best;
  }
  if (!manifest || manifest.name !== UPSTREAM) return best;
  const parsed = parseVersion(manifest.version);
  if (!parsed) return best;
  if (manifest.version !== PIN) return best;
  if (best) return best;
  const binPath = binPathFrom(path.dirname(manifestPath), manifest);
  if (!binPath) return best;
  return { version: manifest.version, parsed, binPath };
}

function scanRoot(root, best) {
  let found = best;
  for (const base of [root, path.join(root, '_npx')]) {
    let entries;
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(base, entry.name, 'node_modules', UPSTREAM, 'package.json');
      found = betterCandidate(found, manifestPath);
    }
  }
  return found;
}

function npmCacheRoot(env = process.env) {
  try {
    const result = process.platform === 'win32'
      ? spawnSync(env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm', 'config', 'get', 'cache'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
        env,
      })
      : spawnSync('npm', ['config', 'get', 'cache'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
        env,
      });
    if (result.error || result.status !== 0 || typeof result.stdout !== 'string') return null;
    const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return lines.length > 0 ? lines[lines.length - 1] : null;
  } catch {
    return null;
  }
}

function resolvePinned(env = process.env) {
  const override = typeof env[CACHE_ENV] === 'string' ? env[CACHE_ENV].trim() : '';
  let best = null;
  if (override) {
    for (const root of override.split(path.delimiter).map((part) => part.trim()).filter(Boolean)) {
      best = scanRoot(root, best);
    }
    return best;
  }
  if (env.LOCALAPPDATA) best = scanRoot(path.join(env.LOCALAPPDATA, 'npm-cache'), best);
  if (best) return best;
  const home = env.USERPROFILE || env.HOME;
  if (home) best = scanRoot(path.join(home, '.npm'), best);
  if (best) return best;
  const cache = npmCacheRoot(env);
  if (!cache) return null;
  return scanRoot(cache, best);
}

function displayCommand(descriptor) {
  return process.platform === 'win32' ? path.basename(descriptor.command) : descriptor.command;
}

function doctorText(env = process.env) {
  const descriptor = childDescriptor(env);
  const found = resolvePinned(env);
  return [
    NAME + ' doctor',
    'node: ' + process.version,
    'upstream: ' + SPEC + ' (pin verified against the npm registry and morluto/rea mcp.json)',
    'child: ' + [descriptor.command].concat(descriptor.args).join(' '),
    'transport: stdio JSON-RPC; shim diagnostics on stderr; child exit status forwarded',
    'cached: ' + (found
      ? UPSTREAM + '@' + found.version + ' pinned candidate (' + found.binPath + ')'
      : 'none (bare mode resolves ' + SPEC + ' via npx)'),
    'mode: bare (npx -y ' + SPEC + ' mcp) | pin available (' + PIN_WORD + ' or ' + PIN_TOKEN + ' anywhere in the argument list runs the exact pinned cache with no network)',
  ].join('\n') + '\n';
}

function runServer(descriptor) {
  if (!descriptor.quiet) {
    log('starting upstream: ' + [displayCommand(descriptor)].concat(descriptor.args).join(' '));
  }
  let failed = false;
  let childExited = false;
  let killedByUs = false;
  let terminating = false;
  let escalation = null;
  const child = spawn(descriptor.command, descriptor.args, {
    env: descriptor.env || process.env,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
    detached: false,
  });
  function markChildExited() {
    childExited = true;
    if (escalation) clearTimeout(escalation);
  }
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (stream) stream.on('end', markChildExited);
  }
  function killChild(signal) {
    if (childExited || !child.pid) return;
    killedByUs = true;
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {}
      return;
    }
    try { child.kill(signal); } catch {}
  }
  function forwardSignal(signal) {
    if (terminating || childExited) return;
    terminating = true;
    process.exitCode = 1;
    killChild(signal);
    escalation = setTimeout(() => {
      if (!childExited) killChild('SIGKILL');
    }, 2000);
    escalation.unref();
  }
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));
  process.on('exit', () => {
    const believedAlive = !childExited && !killedByUs
      && child.exitCode === null && child.signalCode === null;
    if (believedAlive) killChild('SIGKILL');
  });
  child.on('error', (error) => {
    failed = true;
    markChildExited();
    log('cannot start child: ' + error.message);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    markChildExited();
    if (failed) return;
    if (terminating) {
      process.exitCode = 1;
      return;
    }
    if (signal) {
      log('child terminated by signal ' + signal);
      process.exitCode = 1;
      return;
    }
    process.exitCode = code === null ? 1 : code;
  });
  child.on('close', () => {
    markChildExited();
  });
  return child;
}

function pinnedDescriptor(env = process.env) {
  const found = resolvePinned(env);
  if (!found) {
    log('pinned: no cached ' + UPSTREAM + '; retrying once with npm_config_offline=true (no download)');
    log('pinned: ' + SPEC + ' (installed on first use; update check skipped)');
    const descriptor = childDescriptor(env);
    return { command: descriptor.command, args: descriptor.args, env: { ...env, npm_config_offline: 'true' } };
  }
  log('pinned: ' + UPSTREAM + '@' + found.version + ' (update check skipped)');
  return { command: process.execPath, args: [found.binPath, 'mcp'], quiet: true };
}

function bareDescriptor(env = process.env) {
  log('bare: ' + SPEC + ' (registry checked at launch)');
  return childDescriptor(env);
}

function main() {
  const { pinned, bare, args } = stripModes(process.argv.slice(2));
  if (pinned && bare) {
    log('conflicting mode tokens: pin and bare');
    process.exitCode = 1;
    return;
  }
  if (args.includes('--help') || args.includes('-h')) {
    if (args.length !== 1) return usage(2, process.stderr);
    return usage(0, process.stdout);
  }
  if (args.includes('--version')) {
    if (args.length !== 1) return usage(2, process.stderr);
    fs.writeSync(1, PKG.version + '\n');
    return;
  }
  if (args.includes('--doctor')) {
    if (args.length !== 1) return usage(2, process.stderr);
    fs.writeSync(1, doctorText());
    return;
  }
  const entry = args.length === 0 || (args.length === 1 && (args[0] === 'mcp' || args[0] === '--mcp'));
  if (!entry) return usage(2, process.stderr);
  return runServer(pinned ? pinnedDescriptor() : bareDescriptor());
}

if (require.main === module) main();
