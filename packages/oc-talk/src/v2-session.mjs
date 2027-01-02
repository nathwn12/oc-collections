function param(args, name) {
  const hit = args.find((item) => typeof item === 'string' && item.startsWith(name + '='));
  return hit === undefined ? undefined : hit.slice(name.length + 1);
}

function unwrap(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'data' in value
    && !('id' in value) && !('sessionID' in value)) return value.data;
  return value;
}

function failure(error, signal) {
  if (signal && signal.aborted) return { ok: false, code: 'timeout', detail: 'request aborted' };
  const message = error && error.message ? String(error.message) : String(error);
  const code = error && typeof error.code === 'string' ? error.code : '';
  if (code === 'session_not_found' || /session_not_found|not found|no such session/i.test(message)) {
    return { ok: false, code: 'session_not_found', detail: message };
  }
  return { ok: false, code: 'backend_error', detail: message };
}

function hostMessages(ctx, sessionID, signal) {
  if (ctx.session && typeof ctx.session.context === 'function') {
    return ctx.session.context({ sessionID }, { signal });
  }
  if (ctx.session && typeof ctx.session.messages === 'function') {
    return ctx.session.messages({ sessionID }, { signal });
  }
  throw new Error('session.context is not available');
}

export function createSessionRunner(ctx) {
  const session = ctx && ctx.session;
  if (!session || typeof session.get !== 'function' || typeof session.list !== 'function'
    || typeof session.synthetic !== 'function') return null;
  if (typeof session.context !== 'function' && typeof session.messages !== 'function') return null;

  return async function runSessionApi(args, opts = {}) {
    const signal = opts.signal;
    try {
      const [verb, target] = args;
      if (verb === 'session.get') {
        const result = await session.get({ sessionID: param(args, 'sessionID') }, { signal });
        return { ok: true, json: { data: unwrap(result) } };
      }
      if (verb === 'session.list') {
        const input = {};
        const limit = param(args, 'limit');
        const cursor = param(args, 'cursor');
        const parentID = param(args, 'parentID');
        const search = param(args, 'search');
        if (limit !== undefined) input.limit = Number(limit);
        if (cursor !== undefined) input.cursor = cursor;
        if (parentID !== undefined) input.parentID = parentID;
        if (search !== undefined) input.search = search;
        const result = await session.list(input, { signal });
        const rows = Array.isArray(result) ? result
          : Array.isArray(result && result.data) ? result.data
          : Array.isArray(result && result.items) ? result.items : [];
        const responseCursor = (result && !Array.isArray(result) && result.cursor) || {};
        return { ok: true, json: { data: rows, cursor: responseCursor } };
      }
      if (verb === 'session.message.list') {
        const sessionID = param(args, 'sessionID');
        const rawResult = await hostMessages(ctx, sessionID, signal);
        const raw = unwrap(rawResult);
        const all = Array.isArray(raw) ? raw : [];
        const type = param(args, 'type');
        const filtered = type ? all.filter((m) => m && (m.type === type || m.role === type)) : all.slice();
        const order = param(args, 'order');
        const ordered = order === 'asc' ? filtered : filtered.slice().reverse();
        const limitRaw = Number(param(args, 'limit') || 20);
        const limit = Math.max(1, Math.min(100, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 20));
        const cursorRaw = param(args, 'cursor');
        const startParsed = cursorRaw !== undefined ? Number(cursorRaw) : 0;
        const start = Number.isInteger(startParsed) && startParsed >= 0 ? startParsed : 0;
        const page = ordered.slice(start, start + limit);
        const next = start + limit < ordered.length ? String(start + limit) : null;
        return {
          ok: true,
          json: {
            data: page,
            cursor: { next, previous: start > 0 ? String(Math.max(0, start - limit)) : null },
          },
        };
      }
      if (verb === 'post') {
        const dataIndex = args.indexOf('--data');
        const body = dataIndex > 0 ? JSON.parse(args[dataIndex + 1] || '{}') : {};
        if (String(target).endsWith('/synthetic')) {
          const sessionID = String(target).split('/')[3];
          const input = { sessionID, text: body.text, delivery: body.delivery || 'steer' };
          if (body.id !== undefined) input.id = body.id;
          if (body.metadata !== undefined) input.metadata = body.metadata;
          if (body.description !== undefined) input.description = body.description;
          if (body.resume !== undefined) input.resume = body.resume;
          const result = await session.synthetic(input, { signal });
          return { ok: true, json: { data: unwrap(result) || {} } };
        }
      }
      return { ok: false, code: 'backend_error', detail: 'unsupported call: ' + String(verb) };
    } catch (error) {
      return failure(error, signal);
    }
  };
}
