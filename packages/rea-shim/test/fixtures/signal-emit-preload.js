'use strict';

const fs = require('node:fs');
const childProcess = require('node:child_process');
const taskkillLog = process.env.REA_SHIM_TEST_TASKKILL_LOG;
if (taskkillLog) {
  const originalSpawnSync = childProcess.spawnSync;
  childProcess.spawnSync = function (...args) {
    try {
      if (args[0] === 'taskkill') {
        const taskkillArgs = Array.isArray(args[1]) ? args[1].join(' ') : String(args[1]);
        fs.appendFileSync(taskkillLog, 'taskkill ' + taskkillArgs + '\n');
      }
    } catch {}
    return originalSpawnSync.apply(this, args);
  };
}
const trigger = process.env.REA_SHIM_TEST_TRIGGER_FILE;
const signal = process.env.REA_SHIM_TEST_EMIT_SIGNAL || 'SIGTERM';
const action = process.env.REA_SHIM_TEST_ACTION || 'emit';
const isShim = /rea-shim\.js$/.test(process.argv[1] || '');
if (trigger && isShim) {
  const timer = setInterval(() => {
    let exists = false;
    try { exists = fs.existsSync(trigger); } catch {}
    if (!exists) return;
    clearInterval(timer);
    if (action === 'exit') process.exit(0);
    else process.emit(signal);
  }, 10);
  timer.unref();
}
