
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SKILLS_GET_METHOD, SKILLS_LIST_METHOD } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { McpGateway } from './gateway.js';
import { SessionManager } from './sessions.js';
import { toolFailure, toolSuccess } from './errors.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const INSTRUCTIONS = [
  'janua gives you persistent interactive terminals: this server is for long-lived work you will talk to',
  'over several calls (dev servers, REPLs, anything that prompts). A command whose output you want once',
  'is not a tool here: run it in the shell, and in a script that needs the match pattern, the timeout or',
  'the JSON result use the CLI `janua run`.',
  'Use pty_spawn for long-lived work you will talk to over several calls (dev servers, REPLs, anything that',
  'prompts), and give it a name to address the session by that name later. Keep the returned sessionId or name,',
  'read with pty_read using the cursor it returns so output is never duplicated, write with pty_write, resize',
  'with pty_resize when a full-screen program finds the terminal too small, and pty_kill when done. Every',
  'sessionId input also accepts a session name. mcp_start mounts any stdio MCP server under a name at',
  'runtime and mcp_call forwards tool calls to it; mcp_list shows mounted servers with their tools '
  + 'namespaced as <server>/<tool>, and mcp_stop removes one.',
].join(' ');

function wrap(handler) {
  return async (args) => {
    try {
      return toolSuccess(await handler(args));
    } catch (err) {
      return toolFailure(err);
    }
  };
}

const SKILL_CACHE = Object.freeze({ ttlMs: 0, cacheScope: 'private' });
const PASS_THROUGH_PARAMS = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: 'janua',
    validate: (value) => ({ value }),
  }),
});

function completeSkillsShape(result) {
  const out = { ...result, resultType: 'complete', ...SKILL_CACHE };
  if (Array.isArray(out.skills)) {
    out.skills = out.skills.map((entry) =>
      entry && !entry.name && entry.frontmatter?.name
        ? { ...entry, name: entry.frontmatter.name }
        : entry);
  }
  if (out.skill && !out.skill.name && out.skill.frontmatter?.name) {
    out.skill = { ...out.skill, name: out.skill.frontmatter.name };
  }
  return out;
}

function reinforceSkills(server) {
  const raw = server.server;
  for (const method of [SKILLS_LIST_METHOD, SKILLS_GET_METHOD]) {
    const stored = raw._getRequestHandler(method);
    if (typeof stored !== 'function') continue;
    raw.setRequestHandler(method, { params: PASS_THROUGH_PARAMS }, (params, ctx) =>
      Promise.resolve(stored({ params }, ctx)).then(completeSkillsShape));
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const SPAWN_OUTPUT = z.object({
  sessionId: z.string().describe('Session id to pass to the other tools.'),
  pid: z.number().describe('Process id of the program in the terminal.'),
  title: z.string().describe('Label shown by pty_list.'),
  name: z.string().nullable().describe('Name given at spawn, or null when the session is anonymous.'),
  reused: z.boolean().describe('True when the name already belonged to a live session and that session was returned instead of a new one.'),
});
const WRITE_OUTPUT = z.object({
  ok: z.boolean().describe('True when the call did what it says.'),
  data: z.string().optional().describe('Output read after the write; present only when waitMs > 0.'),
  cursor: z.number().optional().describe('Byte offset to pass to the next read; present only when waitMs > 0.'),
  exited: z.boolean().optional().describe('Whether the program has exited; present only when waitMs > 0.'),
  exitCode: z.number().nullable().optional().describe('Exit code once exited, otherwise null; present only when waitMs > 0.'),
  dropped: z.number().optional().describe('Bytes the buffer discarded before this read; present only when waitMs > 0.'),
  matched: z.boolean().optional().describe('Whether the text matched `match`; present only when waitMs > 0.'),
  incomplete: z.boolean().optional().describe('True when the bytes at cursor end inside a UTF-8 character that has not fully arrived; wait and read again from the same cursor (present only when waitMs > 0).'),
  truncated: z.boolean().optional().describe('True when the child exited inside a UTF-8 character or escape sequence; its remaining bytes can never arrive (present only when waitMs > 0).'),
});
const RESIZE_OUTPUT = z.object({
  ok: z.boolean().describe('True when the size was applied.'),
  cols: z.number().describe('Terminal columns now in force.'),
  rows: z.number().describe('Terminal rows now in force.'),
});
const KILL_OUTPUT = z.object({
  ok: z.boolean().describe('True when the program is gone.'),
  exited: z.boolean().describe('Whether the process is actually gone, confirmed after the kill.'),
  exitCode: z.number().nullable().describe('Exit code once the child reported one, otherwise null.'),
  pid: z.number().describe('Process id that was terminated.'),
  error: z.string().optional().describe('Typed failure with the fallback to use; present only when ok is false.'),
});
const READ_OUTPUT = z.object({
  data: z.string().describe('Output from cursor onward.'),
  cursor: z.number().describe('Byte offset to pass to the next read.'),
  exited: z.boolean().describe('Whether the program has exited.'),
  exitCode: z.number().nullable().describe('Exit code once exited, otherwise null.'),
  dropped: z.number().describe('Bytes the buffer discarded before this read.'),
  matched: z.boolean().describe('True when match was given and the text matched, or when no match was given.'),
  incomplete: z.boolean().describe('True when the bytes at cursor end inside a UTF-8 character that has not fully arrived: read again from the same cursor once its bytes land.'),
  truncated: z.boolean().describe('True when the child exited inside a UTF-8 character or escape sequence, so its remaining bytes can never arrive.'),
});
const SESSION_SHAPE = {
  sessionId: z.string(),
  name: z.string().nullable().describe('Name given at spawn, or null.'),
  pid: z.number(),
  title: z.string(),
  command: z.string(),
  args: z.array(z.string()).describe('Arguments the program was started with.'),
  cwd: z.string().describe('Working directory the program was started in.'),
  description: z.string().describe('What the session is for, as given at spawn.'),
  cols: z.number().describe('Terminal columns (0 for a pipe session).'),
  rows: z.number().describe('Terminal rows (0 for a pipe session).'),
  pipe: z.boolean().describe('True when the session runs with pipes and has no terminal to resize.'),
  exited: z.boolean(),
  exitCode: z.number().nullable(),
  bytes: z.number(),
  createdAt: z.string(),
};
const LIST_OUTPUT = z.object({
  sessions: z.array(z.object(SESSION_SHAPE)).describe('This page, newest last.'),
  total: z.number().describe('Sessions known in total, not just this page.'),
  nextOffset: z.number().nullable().describe('Offset of the next page, or null on the last one.'),
});
const MCP_TOOL_SHAPE = z.looseObject({
  name: z.string().describe('Tool name inside its server, as the server advertises it.'),
  qualifiedName: z.string().describe('Namespaced name "<server>/<tool>", unique across mounted servers.'),
  description: z.string().optional().describe('Tool description as the server advertises it.'),
  inputSchema: z.unknown().optional().describe('Tool input schema, passed through exactly as the server advertises it.'),
});
const MCP_START_OUTPUT = z.object({
  name: z.string().describe('Mount name given to mcp_start.'),
  pid: z.number().describe('Process id of the mounted server child.'),
  tools: z.array(MCP_TOOL_SHAPE).describe('Tools the server advertised at mount, namespaced by qualifiedName.'),
});
const MCP_LIST_OUTPUT = z.object({
  servers: z.array(z.looseObject({
    name: z.string().describe('Mount name given to mcp_start.'),
    pid: z.number().describe('Process id of the mounted server child.'),
    command: z.string().describe('Command the server was started with.'),
    args: z.array(z.string()).describe('Arguments the server was started with.'),
    exited: z.boolean().describe('Whether the server child has exited.'),
    exitCode: z.number().nullable().describe('Exit code once exited, otherwise null.'),
    tools: z.array(MCP_TOOL_SHAPE).describe('Tools advertised at mount, namespaced by qualifiedName.'),
  })).describe('Every mounted MCP server, in mount order.'),
});
const MCP_CALL_OUTPUT = z.looseObject({
  content: z.array(z.looseObject({
    type: z.string().describe('Content block type, as the server returned it.'),
  })).optional().describe('Content blocks, passed through exactly as the server returned them.'),
  structuredContent: z.unknown().optional().describe('Structured content, passed through exactly as the server returned it.'),
  isError: z.boolean().optional().describe('Tool-level error flag from the server, passed through when present.'),
});
const MCP_STOP_OUTPUT = z.object({
  name: z.string().describe('Mount name that was stopped.'),
  ok: z.boolean().describe('True when the child is gone and the mount was removed.'),
  exited: z.boolean().describe('Whether the process is actually gone, confirmed after the stop.'),
  exitCode: z.number().nullable().describe('Exit code once the child reported one, otherwise null.'),
  pid: z.number().describe('Process id that was terminated.'),
  error: z.string().optional().describe('Why the child survived; present only when ok is false.'),
});
const OPEN_WORLD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

export async function createServer(options = {}) {
  const manager = options.manager ?? new SessionManager();
  const gateway = options.gateway ?? new McpGateway();
  const server = new McpServer(
    { name: 'janua', version },
    { instructions: INSTRUCTIONS, capabilities: { resources: {} } },
  );

  server.registerTool(
    'pty_spawn',
    {
      title: 'Spawn interactive terminal',
      description:
        'Start a program in a persistent pseudo-terminal and return {sessionId, pid, title, name, reused}. '
        + 'The program keeps running until pty_kill or its own exit; nothing is run through a shell, '
        + 'so command and args are passed exactly as given. On Windows a bare name is resolved through '
        + 'PATH and PATHEXT, and a .cmd/.bat shim (npm, npx, pnpm, yarn, tsc) runs through cmd /c with its '
        + 'arguments quoted. Give a name to address the session by name later; a live name returns that same '
        + 'session with reused: true unless reuse is false, which is invalid_args. Use this for anything you '
        + 'need to talk to (dev servers, REPLs, installers that prompt), not for commands whose output you want once.',
      inputSchema: z.object({
        command: z.string().describe('Executable to run: a name resolved on PATH, or an absolute path. No shell string.'),
        args: z.array(z.string()).optional().describe('Arguments for command, one array entry each.'),
        cwd: z.string().optional().describe('Working directory for the program. Must exist. Defaults to the server process cwd.'),
        env: z.record(z.string(), z.string()).optional().describe('Extra environment variables, merged over the server environment.'),
        cols: z.number().int().min(1).max(1000).optional().describe('Terminal columns (default 80).'),
        rows: z.number().int().min(1).max(1000).optional().describe('Terminal rows (default 24).'),
        title: z.string().optional().describe('Short label for this session, shown by pty_list. Defaults to the command name.'),
        description: z.string().max(200).optional().describe('What this session is for, in 5-10 words, so a later read of pty_list makes sense on its own. Optional (defaults to the title) and at most 200 characters.'),
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).optional().describe('Optional stable name (1-64 characters: letter or digit first, then letters, digits, ".", "_" or "-"). Every sessionId input accepts it too.'),
        reuse: z.boolean().optional().describe('When name is already used by a live session, return that session instead of spawning (default true). false makes it invalid_args with name_taken.'),
      }),
      outputSchema: SPAWN_OUTPUT,
      annotations: MUTATING,
    },
    wrap(async (args) => manager.spawn(args)),
  );

  server.registerTool(
    'pty_write',
    {
      title: 'Write to terminal',
      description:
        'Send keystrokes to a running session. newline (default true) appends a line ending: a carriage return '
        + 'to a PTY session, which is what a shell or prompt is waiting for, or a newline to a pipe session '
        + 'from run, because a pipe has no terminal translation. Returns {ok}. Give waitMs (and optionally '
        + 'match, with the same '
        + 'semantics as pty_read) to read the answer in the same call: the response then also carries '
        + '{data, cursor, exited, exitCode, dropped, matched, incomplete, truncated}. Without waitMs nothing '
        + 'is read, so a caller that expects output must either pass waitMs here or call pty_read next.',
      inputSchema: z.object({
        sessionId: z.string().describe('Session id or name: the id pty_spawn or run returned, or the name given at spawn.'),
        data: z.string().describe('Text to send. Escape sequences such as \\u0003 (Ctrl+C) are sent literally.'),
        newline: z.boolean().optional().describe('Append a carriage return after data (default true).'),
        waitMs: z.number().int().min(0).max(10000).optional().describe('After writing, wait up to this many milliseconds for a reply and return it (default 0: write only).'),
        match: z.string().max(200).optional().describe('Regular expression (at most 200 characters) to wait for after writing; needs waitMs > 0.'),
        cursor: z.number().int().min(0).optional().describe('Byte offset to read from after writing. Omit to read from the start of the buffer.'),
        maxBytes: z.number().int().min(1).max(1048576).optional().describe('Maximum bytes to return after writing (default 8000).'),
        stripAnsi: z.boolean().optional().describe('Remove ANSI escape sequences from the reply (default true). The cursor still counts raw bytes.'),
      }),
      outputSchema: WRITE_OUTPUT,
      annotations: MUTATING,
    },
    wrap(async ({ sessionId, data, newline, waitMs, match, cursor, maxBytes, stripAnsi }) => {
      const written = manager.write(sessionId, data, newline ?? true);
      if (!waitMs) return written;
      const read = await manager.read(sessionId, { cursor, maxBytes, waitMs, match, stripAnsi });
      return { ...written, ...read };
    }),
  );

  server.registerTool(
    'pty_read',
    {
      title: 'Read terminal output',
      description:
        'Read output from a session, starting at cursor, and return {data, cursor, exited, exitCode, dropped, '
        + 'matched, incomplete, truncated}. '
        + 'Pass the cursor from the previous read to get only new output; omit it to read from the oldest byte '
        + 'still buffered. maxBytes bounds the returned data. A read may exceed it to finish the one UTF-8 '
        + 'character or escape sequence that straddles the end, and it stops widening at maxBytes + 65536 '
        + 'bytes: if an escape sequence is still unfinished there, the whole 65536-byte overage is returned '
        + 'as literal text and the cursor advances. The overage is never more than 65536 bytes. '
        + 'dropped > 0 means the ring buffer discarded that many bytes before this read. '
        + 'incomplete: true means the bytes at cursor end inside a UTF-8 character still in flight: wait and '
        + 'read again from that cursor rather than assuming the character is lost. truncated: true means the '
        + 'child exited inside a UTF-8 character or escape sequence, so the rest can never arrive. '
        + 'waitMs waits for the session to produce output (or exit) before returning; with stripAnsi '
        + 'a chunk holding only escape sequences does not count, so the read keeps waiting for visible text. '
        + 'match is a regular expression that makes the read wait until the text from cursor matches it, or the '
        + 'session exits, or waitMs runs out, then reports matched: false on timeout — so a non-zero waitMs is what '
        + 'makes match useful.',
      inputSchema: z.object({
        sessionId: z.string().describe('Session id or name: the id pty_spawn or run returned, or the name given at spawn.'),
        cursor: z.number().int().min(0).optional().describe('Byte offset from the previous read. Omit to read from the start of the buffer.'),
        maxBytes: z.number().int().min(1).max(1048576).optional().describe('Maximum bytes to return (default 8000).'),
        waitMs: z.number().int().min(0).max(10000).optional().describe('Wait up to this many milliseconds for new output (default 0).'),
        stripAnsi: z.boolean().optional().describe('Remove ANSI escape sequences from data (default true). The cursor still counts raw bytes.'),
        match: z.string().max(200).optional().describe('Regular expression (at most 200 characters) the text from cursor must match before the read returns; with stripAnsi false it matches the raw text.'),
      }),
      outputSchema: READ_OUTPUT,
      annotations: READ_ONLY,
    },
    wrap(async ({ sessionId, cursor, maxBytes, waitMs, stripAnsi, match }) =>
      manager.read(sessionId, {
        cursor,
        maxBytes: maxBytes ?? 8000,
        waitMs: waitMs ?? 0,
        stripAnsi: stripAnsi ?? true,
        match,
      })),
  );

  server.registerTool(
    'pty_resize',
    {
      title: 'Resize terminal',
      description:
        'Change the size of a running session\'s terminal, so a full-screen program stops being pinned to the '
        + 'geometry it was spawned with. cols and rows are integers 1..1000; give both, or give one and the other '
        + 'keeps the size in force. The program is told at once: on POSIX it receives SIGWINCH, on Windows the '
        + 'ConPTY itself is resized, so a TUI redraws at the new size instead of staying at the old one. Returns '
        + '{ok, cols, rows} for the size now in force, which pty_list also reports. A call naming neither dimension '
        + 'is invalid_args; resizing a session whose program has already exited is pty_resize_failed, and so is a '
        + 'pipe session from run, which has no terminal (rerun it with tty: true when it needs a PTY).',
      inputSchema: z.object({
        sessionId: z.string().describe('Session id or name: the id pty_spawn or run returned, or the name given at spawn.'),
        cols: z.number().int().min(1).max(1000).optional().describe('Terminal columns to apply. Omit to keep the current columns; at least one of cols and rows is required.'),
        rows: z.number().int().min(1).max(1000).optional().describe('Terminal rows to apply. Omit to keep the current rows; at least one of cols and rows is required.'),
      }),
      outputSchema: RESIZE_OUTPUT,
      annotations: MUTATING,
    },
    wrap(async ({ sessionId, cols, rows }) => manager.resize(sessionId, { cols, rows })),
  );

  server.registerTool(
    'pty_kill',
    {
      title: 'Kill terminal',
      description:
        'Terminate a session\'s program and confirm it is gone: returns {ok, exited, exitCode, pid}. '
        + 'exited is the state observed after the kill, not the request, so ok:false with an error naming the pid '
        + 'means the process survived and the message carries the fallback. Idempotent: killing an already-exited '
        + 'session returns ok:true, exited:true. The session stays listed with its exit code so its last output '
        + 'can still be read.',
      inputSchema: z.object({
        sessionId: z.string().describe('Session id or name: the id pty_spawn or run returned, or the name given at spawn.'),
        signal: z.string().optional().describe('POSIX signal name (default SIGTERM). Ignored on Windows, where the process tree is terminated.'),
      }),
      outputSchema: KILL_OUTPUT,
      annotations: DESTRUCTIVE,
    },
    wrap(async ({ sessionId, signal }) => manager.kill(sessionId, signal ?? 'SIGTERM')),
  );

  server.registerTool(
    'pty_list',
    {
      title: 'List terminals',
      description:
        'List sessions this server knows about, newest last, one page at a time: sessionId, name, pid, title, '
        + 'command, args, cwd, description, cols, rows, pipe, exited, exitCode, bytes emitted, and createdAt. name is '
        + 'the name given at spawn (or null). cols and rows are the size in force now, so a session resized with '
        + 'pty_resize reports the new geometry here; pipe is true for a run session with no terminal, and its '
        + 'cols and rows are 0. Returns {sessions, total, nextOffset}: total counts every '
        + 'session known, and nextOffset is null on the last page. Use it to recover a session id or name you lost, '
        + 'or to recall what an existing session was for.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(200).optional().describe('Sessions to return (default 50, max 200).'),
        offset: z.number().int().min(0).optional().describe('Sessions to skip from the oldest (default 0).'),
      }),
      outputSchema: LIST_OUTPUT,
      annotations: READ_ONLY,
    },
    wrap(async ({ limit, offset }) => manager.list({ limit, offset })),
  );

  server.registerTool(
    'mcp_start',
    {
      title: 'Mount MCP server',
      description:
        'Launch any stdio MCP server at runtime — command, args and env, no config edit — and mount it '
        + 'under name, returning {name, pid, tools}. The server is spoken to over its stdio pipes '
        + '(initialize, then tools/list); its tools are namespaced as <server>/<tool> in every listing, '
        + 'so a tool name another mounted server also uses never overwrites anything. A name a live '
        + 'server already holds is invalid_args with name_taken. A command that cannot be started or '
        + 'cannot finish the handshake is mcp_start_failed and nothing stays mounted. Mounted children '
        + 'belong to this gateway: they end with mcp_stop or when this server exits.',
      inputSchema: z.object({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).describe('Mount name (1-64 characters: letter or digit first, then letters, digits, ".", "_" or "-"). Tools are namespaced under it.'),
        command: z.string().describe('Executable to run: a name resolved on PATH, or an absolute path. No shell string.'),
        args: z.array(z.string()).optional().describe('Arguments for command, one array entry each.'),
        env: z.record(z.string(), z.string()).optional().describe('Extra environment variables, merged over the server environment.'),
      }),
      outputSchema: MCP_START_OUTPUT,
      annotations: OPEN_WORLD,
    },
    wrap(async (args) => gateway.start(args)),
  );

  server.registerTool(
    'mcp_list',
    {
      title: 'List mounted MCP servers',
      description:
        'List every MCP server mounted with mcp_start, in mount order: name, pid, command, args, exited, '
        + 'exitCode and tools. Each tool carries its own name as the server advertises it, a qualifiedName '
        + 'of <server>/<tool> that is unique across mounts, and its description and inputSchema passed '
        + 'through exactly. An exited server stays listed (exited: true, with its exitCode) until '
        + 'mcp_stop removes it, so a crash is visible here before the next mcp_call reports it.',
      inputSchema: z.object({}),
      outputSchema: MCP_LIST_OUTPUT,
      annotations: READ_ONLY,
    },
    wrap(async () => gateway.list()),
  );

  server.registerTool(
    'mcp_call',
    {
      title: 'Call mounted MCP tool',
      description:
        'Forward one tool call to a mounted server and return its result exactly: content blocks, '
        + 'structuredContent and a tool-level isError flag all pass through unchanged, so the caller sees '
        + 'what the server answered in its own shape. Failures of the mount itself are typed instead: '
        + 'mcp_server_not_found (no such mount), mcp_tool_not_found (the mount never advertised that tool), '
        + 'mcp_server_exited (the child died, including during this call), and mcp_call_failed (the server '
        + 'answered with a protocol error, or the call timed out).',
      inputSchema: z.object({
        server: z.string().describe('Mount name given to mcp_start.'),
        tool: z.string().describe('Tool name inside that server, as mcp_list shows it (without the <server>/ prefix).'),
        arguments: z.record(z.string(), z.unknown()).optional().describe('Arguments for the tool, in the shape its inputSchema declares.'),
      }),
      outputSchema: MCP_CALL_OUTPUT,
      annotations: OPEN_WORLD,
    },
    wrap(async (args) => gateway.call(args)),
  );

  server.registerTool(
    'mcp_stop',
    {
      title: 'Unmount MCP server',
      description:
        'Terminate a mounted server\'s child and remove the mount: returns {name, ok, exited, exitCode, '
        + 'pid}. exited is the state confirmed after the stop request, so ok:false with an error means '
        + 'the child survived, stays listed, and mcp_stop can be retried. Stopping a server that already '
        + 'exited removes its mount and returns ok:true. An unknown name is mcp_server_not_found.',
      inputSchema: z.object({
        name: z.string().describe('Mount name given to mcp_start.'),
      }),
      outputSchema: MCP_STOP_OUTPUT,
      annotations: DESTRUCTIVE,
    },
    wrap(async ({ name }) => gateway.stop(name)),
  );

  const skillsDir = fileURLToPath(new URL('../skills/', import.meta.url));
  const skills = await loadSkills(skillsDir);
  skills.attach(server);
  reinforceSkills(server);

  return { server, manager, gateway, skills };
}
