'use strict';
// Signal-aware stub upstream: records its pid, answers initialize, and on
// SIGINT/SIGTERM records the signal name and exits 0.

const fs = require('node:fs');
if (process.env.STUB_PID_FILE) {
  fs.writeFileSync(process.env.STUB_PID_FILE, String(process.pid));
}
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (process.env.STUB_SIGNAL_FILE) {
      try { fs.writeFileSync(process.env.STUB_SIGNAL_FILE, signal); } catch {}
    }
    process.exit(0);
  });
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'stub-signal-upstream', version: '7.0.0' },
        },
      }) + '\n');
    }
  }
});
process.stdin.on('end', () => process.exit(Number(process.env.STUB_EXIT || 0)));
setInterval(() => {}, 1000);
