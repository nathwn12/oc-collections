
import { createRequire } from 'node:module';
import { SessionManager } from './sessions.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json');

const USAGE = `janua ${version}

Usage:
  janua run [options] -- <command> [args...]
  janua mcp                     start the stdio MCP server (the default)
  janua serve [--endpoint <e>]  run the daemon that owns sessions, in the
                                foreground, on a Windows named pipe or a
                                Unix domain socket
  janua list [--endpoint <e>]   list the sessions the daemon holds
  janua attach <name> [--endpoint <e>] [--cursor <n>]
                                print one daemon session and its buffered
                                output; the session keeps running
  janua stop [--endpoint <e>]   stop the daemon; its sessions end with it
  janua upgrade [version]       install a version beside the running one, verify
                                it, then point current.json at it
  janua --version, -v           print the version
  janua --help, -h              print this help

Run options:
  --cwd <dir>        working directory for the command
  --timeout <ms>     give up after this long (default 120000, max 3600000)
  --stdin <text>     write this text to the command stdin immediately
  --max-bytes <n>    cap returned output (default and max 1048576)
  --raw              keep ANSI escape sequences (default: strip them)
  --shell            take the whole command as one shell command line
  --tty              give the command a real PTY for an interactive program
                     (default: pipes, which start far faster)
  --name <name>      name the session, reported in the JSON
  --match <re>       stop early when the output matches this regular expression
  --json             print the whole result as JSON instead of just data

By default run gives the command pipes, not a terminal: one-shot commands start
in milliseconds and stdout and stderr are merged as they arrive. --tty gives it
a real terminal, so a program that prompts or draws a full-screen UI behaves as
it does in a console. pty_spawn (MCP) always uses a PTY.

Without --json the command's output is written to stdout unchanged (no added
newline) and the exit status is the command's own; 124 means --timeout ran out
and 2 means a usage or spawn failure.

The daemon (serve/list/attach/stop) listens on a Windows named pipe or a
Unix domain socket under JANUA_HOME (override with --endpoint). list, attach
and stop are clients: they need a running daemon and say so when there is
none. A session survives a client restart, so attach again after a crash and
the session is still there; several clients can read one session. Stopping
the daemon ends its sessions with it.

upgrade installs the newest published version (or the one named) under
JANUA_HOME, checks that it answers --version and can run a command, and only then
switches current.json. The previous version stays on disk and a process already
running keeps running; restart the MCP client to load the new one.
`;

class UsageError extends Error {}

function writeStdout(text) {
  return new Promise((resolve) => {
    process.stdout.write(text, () => resolve());
  });
}

function writeStderr(text) {
  return new Promise((resolve) => {
    process.stderr.write(text, () => resolve());
  });
}

function optionValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) throw new UsageError(`${flag} needs a value`);
  return value;
}

function integerOption(argv, index, flag) {
  const raw = optionValue(argv, index, flag);
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new UsageError(`${flag} needs an integer, got "${raw}"`);
  return value;
}

function parseRunArgs(argv) {
  const parsed = { args: [] };
  let index = 0;
  let command;

  while (index < argv.length) {
    const token = argv[index];
    if (token === '--') {
      index += 1;
      command = argv[index];
      parsed.args = argv.slice(index + 1);
      break;
    }
    if (token === '-' || !token.startsWith('-')) {
      command = token;
      parsed.args = argv.slice(index + 1);
      break;
    }
    index += 1;
    switch (token) {
      case '--json':
        parsed.json = true;
        break;
      case '--raw':
        parsed.raw = true;
        break;
      case '--shell':
        parsed.shell = true;
        break;
      case '--tty':
        parsed.tty = true;
        break;
      case '--cwd':
        parsed.cwd = optionValue(argv, index, token);
        index += 1;
        break;
      case '--stdin':
        parsed.stdin = optionValue(argv, index, token);
        index += 1;
        break;
      case '--match':
        parsed.match = optionValue(argv, index, token);
        index += 1;
        break;
      case '--name':
        parsed.name = optionValue(argv, index, token);
        index += 1;
        break;
      case '--timeout':
        parsed.timeoutMs = integerOption(argv, index, token);
        index += 1;
        break;
      case '--max-bytes':
        parsed.maxBytes = integerOption(argv, index, token);
        index += 1;
        break;
      default:
        throw new UsageError(`unknown option ${token}`);
    }
  }

  if (!command) {
    throw new UsageError('no command given: put it after --, for example janua run -- node -v');
  }
  if (parsed.shell && parsed.args.length > 0) {
    throw new UsageError('--shell takes one command line, so quote it: janua run --shell -- "npm run build"');
  }
  parsed.command = command;
  return parsed;
}

async function runCommand(argv) {
  let parsed;
  try {
    parsed = parseRunArgs(argv);
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const input = { command: parsed.command, args: parsed.args };
  if (parsed.cwd !== undefined) input.cwd = parsed.cwd;
  if (parsed.timeoutMs !== undefined) input.timeoutMs = parsed.timeoutMs;
  if (parsed.stdin !== undefined) input.stdin = parsed.stdin;
  if (parsed.maxBytes !== undefined) input.maxBytes = parsed.maxBytes;
  if (parsed.match !== undefined) input.match = parsed.match;
  if (parsed.name !== undefined) input.name = parsed.name;
  if (parsed.shell) input.shell = true;
  if (parsed.tty) input.tty = true;
  if (parsed.raw) input.stripAnsi = false;

  const manager = new SessionManager();
  try {
    const result = await manager.run(input);
    const output = parsed.json ? `${JSON.stringify(result, null, 2)}\n` : result.data;
    await writeStdout(output);
    if (result.timedOut) return 124;
    return result.exitCode ?? 1;
  } catch (err) {
    const code = err && typeof err.code === 'string' ? err.code : 'internal_error';
    const message = err && typeof err.message === 'string' ? err.message : String(err);
    await writeStderr(`janua: ${code}: ${message}\n`);
    return 2;
  } finally {
    await manager.killAll();
  }
}

function formatUpgrade(receipt, marker) {
  if (receipt.alreadyCurrent) {
    return `janua upgrade: ${receipt.to} is already current\n`;
  }
  const lines = [
    `janua upgrade: ${receipt.from ?? 'none'} -> ${receipt.to}`,
    `  home:     ${receipt.home}`,
    `  staged:   versions/${receipt.to}${receipt.staged ? '' : ' (already installed)'}`,
    `  verified: --version ${receipt.to}, run ${marker}`,
    `  switched: current.json -> ${receipt.to}`,
  ];
  if (receipt.previous) lines.push(`  kept:     versions/${receipt.from}`);
  lines.push(`restart the MCP client to load ${receipt.to}`);
  return `${lines.join('\n')}\n`;
}

async function upgradeCommand(argv) {
  let version;
  try {
    if (argv.length > 1) throw new UsageError('upgrade takes one version at most');
    if (argv[0] !== undefined) {
      if (argv[0].startsWith('-')) throw new UsageError(`unknown option ${argv[0]}`);
      version = argv[0];
    }
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const { upgrade, RUN_MARKER } = await import('./upgrade.js');
  try {
    const receipt = await upgrade(version === undefined ? {} : { version });
    await writeStdout(formatUpgrade(receipt, RUN_MARKER));
    return 0;
  } catch (err) {
    const code = err && typeof err.code === 'string' ? err.code : 'internal_error';
    const message = err && typeof err.message === 'string' ? err.message : String(err);
    await writeStderr(`janua: ${code}: ${message}\n`);
    return code === 'invalid_args' ? 2 : 1;
  }
}

function parseEndpointArgs(argv, { name = false } = {}) {
  const parsed = {};
  let rest = argv;
  if (name) {
    const [first, ...tail] = argv;
    if (first === undefined || first.startsWith('-')) {
      throw new UsageError('attach needs a session name: janua attach <name>');
    }
    parsed.name = first;
    rest = tail;
  }
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === '--endpoint') {
      parsed.endpoint = optionValue(rest, index + 1, token);
      index += 1;
    } else if (token === '--cursor' && name) {
      const raw = optionValue(rest, index + 1, token);
      const cursor = Number(raw);
      if (!Number.isInteger(cursor) || cursor < 0) {
        throw new UsageError(`--cursor needs a non-negative integer, got "${raw}"`);
      }
      parsed.cursor = cursor;
      index += 1;
    } else {
      throw new UsageError(`unknown option ${token}`);
    }
  }
  return parsed;
}

function daemonExitCode(err) {
  const code = err && typeof err.code === 'string' ? err.code : 'internal_error';
  return code === 'invalid_args' ? 2 : 1;
}

async function reportDaemonError(err) {
  const code = err && typeof err.code === 'string' ? err.code : 'internal_error';
  const message = err && typeof err.message === 'string' ? err.message : String(err);
  await writeStderr(`janua: ${code}: ${message}\n`);
  return daemonExitCode(err);
}

async function serveCommand(argv) {
  let parsed;
  try {
    parsed = parseEndpointArgs(argv);
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const { startDaemon } = await import('./daemon.js');
  let handle;
  try {
    handle = await startDaemon(parsed.endpoint === undefined ? {} : { endpoint: parsed.endpoint });
  } catch (err) {
    return reportDaemonError(err);
  }

  await writeStdout(`janua daemon listening on ${handle.endpoint}\n`);

  await new Promise((resolve) => {
    let settled = false;
    const stop = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    handle.done.then(stop);
  });
  await handle.close();
  return 0;
}

async function listCommand(argv) {
  let parsed;
  try {
    parsed = parseEndpointArgs(argv);
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const { connectDaemon } = await import('./daemon.js');
  let client;
  try {
    client = await connectDaemon(parsed.endpoint);
    const listed = await client.call('list');
    if (!listed.sessions || listed.sessions.length === 0) {
      await writeStdout('no sessions\n');
    } else {
      const lines = listed.sessions.map((session) => [
        session.name ?? '-',
        session.sessionId,
        session.title,
        `pid=${session.pid}`,
        session.exited ? 'exited' : 'running',
      ].join(' '));
      await writeStdout(`${lines.join('\n')}\n`);
    }
    return 0;
  } catch (err) {
    return reportDaemonError(err);
  } finally {
    client?.close();
  }
}

async function attachCommand(argv) {
  let parsed;
  try {
    parsed = parseEndpointArgs(argv, { name: true });
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const { connectDaemon } = await import('./daemon.js');
  let client;
  try {
    client = await connectDaemon(parsed.endpoint);
    const args = { name: parsed.name };
    if (parsed.cursor !== undefined) args.cursor = parsed.cursor;
    const attached = await client.call('attach', args);
    const session = attached.session;
    const header = [
      session.name ?? session.sessionId,
      session.sessionId,
      `pid=${session.pid}`,
      session.exited ? 'exited' : 'running',
    ].join(' ');
    await writeStdout(`${header}\n`);
    if (attached.data) await writeStdout(attached.data);
    return 0;
  } catch (err) {
    return reportDaemonError(err);
  } finally {
    client?.close();
  }
}

async function stopCommand(argv) {
  let parsed;
  try {
    parsed = parseEndpointArgs(argv);
  } catch (err) {
    await writeStderr(`janua: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  const { connectDaemon } = await import('./daemon.js');
  let client;
  try {
    client = await connectDaemon(parsed.endpoint);
    await client.call('shutdown');
    await writeStdout('janua daemon stopped\n');
    return 0;
  } catch (err) {
    return reportDaemonError(err);
  } finally {
    client?.close();
  }
}

async function startMcp() {
  const [{ StdioServerTransport }, { createServer }] = await Promise.all([
    import('@modelcontextprotocol/server/stdio'),
    import('./server.js'),
  ]);
  const { server, manager, gateway } = await createServer();

  let closing = false;
  async function shutdown(code = 0) {
    if (closing) return;
    closing = true;
    try {
      await Promise.allSettled([manager.killAll(), gateway.killAll()]);
    } finally {
      process.exit(code);
    }
  }

  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });
  process.stdin.on('end', () => { void shutdown(0); });
  process.stdin.on('close', () => { void shutdown(0); });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export async function main(argv = process.argv.slice(2)) {
  const [first, ...rest] = argv;
  if (first === undefined || first === 'mcp') {
    await startMcp();
    return;
  }
  if (first === '--version' || first === '-v') {
    await writeStdout(`${version}\n`);
    return;
  }
  if (first === '--help' || first === '-h' || first === 'help') {
    await writeStdout(USAGE);
    return;
  }
  if (first === 'run') {
    const code = await runCommand(rest);
    process.exit(code);
  }
  if (first === 'upgrade') {
    process.exit(await upgradeCommand(rest));
  }
  if (first === 'serve') {
    process.exit(await serveCommand(rest));
  }
  if (first === 'list') {
    process.exit(await listCommand(rest));
  }
  if (first === 'attach') {
    process.exit(await attachCommand(rest));
  }
  if (first === 'stop') {
    process.exit(await stopCommand(rest));
  }
  await writeStderr(`janua: unknown command "${first}"\n\n${USAGE}`);
  process.exitCode = 2;
}
