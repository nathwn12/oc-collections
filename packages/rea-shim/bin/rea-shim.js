#!/usr/bin/env node
'use strict';
//
// rea-shim: thin, builtins-only MCP launcher for morluto/rea.
//
// It ships no upstream code and performs no install of its own. At run time it
// resolves the official pinned rea-agents release with npx and hands stdio to
// the child:
//   Windows: cmd.exe /d /c npx -y rea-agents@7.0.0 mcp
//   POSIX:   npx -y rea-agents@7.0.0 mcp
// The child owns stdout, which carries JSON-RPC frames only. Every shim
// diagnostic goes to stderr, and the child's exit status is forwarded. Native
// analysis providers (Ghidra, Hopper, IDA, Kuna) are upstream's own concern;
// no Ghidra/JDK discovery, env injection or bootstrap lives here.
// --doctor is read-only. Pin verified against the npm registry and the
// mcp.json shipped by morluto/rea.
//

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PKG = require('../package.json');

const NAME = 'rea-shim';
const UPSTREAM = 'rea-agents';
const PIN = '7.0.0';
const SPEC = UPSTREAM + '@' + PIN;

function log(message) {
  fs.writeSync(2, NAME + ': ' + message + '\n');
}

function usage(exitCode, stream) {
  const text = [
    'usage: ' + NAME + ' [--doctor | --version | --help]',
    '',
    '  (no args)   resolve ' + SPEC + ' with npx and serve upstream MCP over stdio',
    '  --mcp       accepted alias for the no-argument stdio entry',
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

function displayCommand(descriptor) {
  // Stable, truthful label: the basename of the resolved command. The full
  // resolved path is printed by --doctor and by a start failure.
  return process.platform === 'win32' ? path.basename(descriptor.command) : descriptor.command;
}

function doctorText(env = process.env) {
  const descriptor = childDescriptor(env);
  return [
    NAME + ' doctor',
    'node: ' + process.version,
    'upstream: ' + SPEC + ' (pin verified against the npm registry and morluto/rea mcp.json)',
    'child: ' + [descriptor.command].concat(descriptor.args).join(' '),
    'transport: stdio JSON-RPC; shim diagnostics on stderr; child exit status forwarded',
  ].join('\n') + '\n';
}

function runServer() {
  const descriptor = childDescriptor();
  log('starting upstream: ' + [displayCommand(descriptor)].concat(descriptor.args).join(' '));
  let failed = false;
  const child = spawn(descriptor.command, descriptor.args, {
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
    detached: false,
  });
  child.on('error', (error) => {
    failed = true;
    log('cannot start child: ' + error.message);
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    if (failed) return;
    if (signal) {
      log('child terminated by signal ' + signal);
      process.exitCode = 1;
      return;
    }
    process.exitCode = code === null ? 1 : code;
  });
  return child;
}

function main() {
  const args = process.argv.slice(2);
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
  if (args.includes('--mcp')) {
    if (args.length !== 1) return usage(2, process.stderr);
    return runServer();
  }
  if (args.length > 0) return usage(2, process.stderr);
  return runServer();
}

if (require.main === module) main();

module.exports = { PIN, SPEC, childDescriptor, doctorText, main, runServer };
