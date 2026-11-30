'use strict';
// Stub upstream MCP server: answers initialize and tools/list only, records
// every received frame, and exits with STUB_EXIT. No target, no analysis.

const fs = require('node:fs');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    fs.appendFileSync(process.env.STUB_DUMP, line + '\n');
    const message = JSON.parse(line);
    if (message.method === 'notifications/initialized') continue;
    let result = {};
    if (message.method === 'initialize') {
      result = {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'stub-upstream', version: '7.0.0' },
      };
    } else if (message.method === 'tools/list') {
      result = { tools: [
        { name: 'stub_probe', description: 'stub tool one', inputSchema: { type: 'object' } },
        { name: 'stub_second', description: 'stub tool two', inputSchema: { type: 'object' } },
      ] };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
  }
});
process.stdin.on('end', () => process.exit(Number(process.env.STUB_EXIT || 0)));
