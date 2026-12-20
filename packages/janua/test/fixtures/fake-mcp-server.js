// Fake stdio MCP server for the gateway tests. Speaks newline-delimited
// JSON-RPC 2.0 with no dependencies, so the tests prove the gateway speaks
// the wire protocol instead of a shared SDK. Identity comes from
// FAKE_MCP_NAME, then argv[2], then "fake".
const identity = process.env.FAKE_MCP_NAME || process.argv[2] || 'fake';

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo text back, tagged with this server identity',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'boom',
    description: 'Always answers with a tool-level error result',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fail',
    description: 'Always fails with a JSON-RPC protocol error',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'crash',
    description: 'Exits immediately without answering',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function handle(message) {
  const { id, method, params } = message;
  const isRequest = id !== undefined && id !== null && typeof method === 'string';
  if (!isRequest) return;
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: identity, version: '1.0.0' },
    });
    return;
  }
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (name === 'echo') {
      reply(id, {
        content: [{ type: 'text', text: `${identity}:echo:${args.text}` }],
        structuredContent: { from: identity, echo: args.text },
      });
      return;
    }
    if (name === 'boom') {
      reply(id, {
        isError: true,
        content: [{ type: 'text', text: `${identity}:boom` }],
      });
      return;
    }
    if (name === 'fail') {
      replyError(id, -32000, `${identity}:fail`);
      return;
    }
    if (name === 'crash') {
      process.exit(3);
    }
    replyError(id, -32602, `unknown tool "${name}"`);
    return;
  }
  replyError(id, -32601, `method not found: ${method}`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim() === '') continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    handle(message);
  }
});
process.stdin.on('end', () => process.exit(0));
