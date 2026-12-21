
export const ERROR_CODES = Object.freeze({
  INVALID_ARGS: 'invalid_args',
  SESSION_NOT_FOUND: 'session_not_found',
  SPAWN_FAILED: 'spawn_failed',
  PTY_WRITE_FAILED: 'pty_write_failed',
  PTY_RESIZE_FAILED: 'pty_resize_failed',
  TOO_MANY_SESSIONS: 'too_many_sessions',
  PTY_KILL_FAILED: 'pty_kill_failed',
  UPGRADE_FAILED: 'upgrade_failed',
  UPGRADE_IN_PROGRESS: 'upgrade_in_progress',
  DAEMON_NOT_RUNNING: 'daemon_not_running',
  DAEMON_ALREADY_RUNNING: 'daemon_already_running',
  DAEMON_FAILED: 'daemon_failed',
  VERSION_SKEW: 'version_skew',
  MCP_START_FAILED: 'mcp_start_failed',
  MCP_SERVER_NOT_FOUND: 'mcp_server_not_found',
  MCP_TOOL_NOT_FOUND: 'mcp_tool_not_found',
  MCP_SERVER_EXITED: 'mcp_server_exited',
  MCP_CALL_FAILED: 'mcp_call_failed',
  INTERNAL: 'internal_error',
});

export class JanuaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'JanuaError';
    this.code = code;
  }
}

export function invalidArgs(message) {
  return new JanuaError(ERROR_CODES.INVALID_ARGS, message);
}

export function sessionNotFound(reference) {
  return new JanuaError(
    ERROR_CODES.SESSION_NOT_FOUND,
    `no session with id or name "${reference}"`,
  );
}

export function describeCause(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

export function toolSuccess(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function toolFailure(err) {
  const code = err instanceof JanuaError ? err.code : ERROR_CODES.INTERNAL;
  const message = err instanceof JanuaError
    ? err.message
    : `unexpected failure: ${describeCause(err)}`;
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}: ${message}` }],
  };
}
