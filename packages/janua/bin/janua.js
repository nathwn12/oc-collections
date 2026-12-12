#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import { pointerBinPath } from '../lib/upgrade.js';

const argv = process.argv.slice(2);
const target = pointerBinPath();

if (target) {
  const child = spawn(process.execPath, [target, ...argv], { stdio: 'inherit' });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
      }
    });
  }

  child.on('error', (err) => {
    process.stderr.write(`janua: cannot start ${target}: ${err.message}\n`);
    process.exit(1);
  });

  child.on('exit', (code, signal) => {
    if (signal) process.exit(128 + (constants.signals[signal] ?? 0));
    process.exit(code ?? 1);
  });
} else {
  const { main } = await import('../lib/cli.js');
  await main(argv);
}
