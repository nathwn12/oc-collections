



const MAX_SESSIONS = 32;

function asString(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text || undefined;
}

export function splitModel(value) {
  let raw;
  let effort;
  let id;
  let modelID;
  let providerID;
  if (typeof value === 'string') {
    raw = value;
    id = value;
    modelID = value;
  } else if (value && typeof value === 'object') {
    effort = asString(value.variant) ?? asString(value.effort);
    id = asString(value.id);
    modelID = asString(value.modelID) ?? id;
    providerID = asString(value.providerID);
    raw = id
      ?? (modelID ? (providerID ? providerID + '/' + modelID : modelID) : undefined);
  }
  const withoutVariant = (text) => {
    const found = asString(text);
    if (!found) return undefined;
    const hash = found.indexOf('#');
    return asString(hash < 0 ? found : found.slice(0, hash));
  };
  id = withoutVariant(id);
  modelID = withoutVariant(modelID);
  if (raw === undefined) return { model: undefined, effort, id, modelID, providerID };

  const hash = raw.indexOf('#');
  const model = asString(hash < 0 ? raw : raw.slice(0, hash));
  const embedded = hash < 0 ? undefined : asString(raw.slice(hash + 1));
  return { model, effort: effort ?? embedded, id, modelID, providerID };
}

export function createState() {
  return { sessions: new Map(), currentID: undefined, lastModel: undefined, revision: 0 };
}

function fieldOf(data, key) {
  if (!data || typeof data !== 'object') return undefined;
  if (data[key] !== undefined) return data[key];
  if (data.info && typeof data.info === 'object' && data.info[key] !== undefined) return data.info[key];
  return undefined;
}

function sessionIDOf(event, data) {
  const raw = fieldOf(data, 'sessionID') ?? data?.info?.id ?? event?.durable?.aggregateID;
  return typeof raw === 'string' && raw ? raw : undefined;
}

function textOf(value) {
  return typeof value === 'string' ? value : undefined;
}

function stampOf(now) {
  return typeof now === 'number' && Number.isFinite(now) ? now : 0;
}

function modelParts(row) {
  if (!row || !row.model) return undefined;
  return { model: row.model, effort: row.effort, ref: row.modelRef };
}

function displayedParts(state) {
  const id = state?.currentID;
  const row = id && state.sessions instanceof Map ? state.sessions.get(id) : undefined;
  return modelParts(row) ?? state?.lastModel;
}

function preferredCurrent(sessions, excludeID) {
  let bestID;
  let bestScore = -Infinity;
  for (const [key, row] of sessions) {
    if (key === excludeID || !row || row.parentID || row.parentId) continue;
    const score = (row.model ? 1000000 : 0) + row.lastSeen;
    if (score > bestScore) { bestScore = score; bestID = key; }
  }
  return bestID;
}

function cardKey(state) {
  const parts = displayedParts(state);
  const ref = parts?.ref;
  return [parts?.model, parts?.effort, ref ? JSON.stringify(ref) : undefined];
}

function seedModel(record, data) {
  const value = fieldOf(data, 'model');
  if (value === undefined) return;
  const split = splitModel(value);
  record.model = split.model;
  record.effort = split.effort;
  record.modelRef = split.model === undefined ? undefined : {
    id: split.id,
    modelID: split.modelID,
    providerID: split.providerID,
  };
}

function blankRecord(sessionID, seen) {
  return {
    sessionID,
    parentID: undefined,
    title: undefined,
    agent: undefined,
    model: undefined,
    effort: undefined,
    modelRef: undefined,
    busy: false,
    retrying: false,
    lastSeen: seen,
  };
}

export function applyEvent(state, event, now) {
  const previous = state && typeof state === 'object' ? state : createState();
  const sessions = new Map(previous.sessions instanceof Map ? previous.sessions : []);
  const seen = stampOf(now);
  const type = typeof event?.type === 'string' ? event.type : '';
  const data = event?.data && typeof event.data === 'object' ? event.data : {};
  const id = sessionIDOf(event, data);

  if (!id || !type.startsWith('session.')) {
    return { sessions, currentID: previous.currentID, lastModel: previous.lastModel, revision: previous.revision };
  }

  const existing = sessions.get(id);
  const rawParent = textOf(fieldOf(data, 'parentID')) ?? textOf(fieldOf(data, 'parent_id')) ?? textOf(fieldOf(data, 'parentId'));
  const parentID = rawParent ?? existing?.parentID;
  const next = { ...(existing ?? blankRecord(id, seen)), lastSeen: seen };
  let currentID = previous.currentID;

  if (type === 'session.step.started' && id !== currentID) {
    return { sessions, currentID, lastModel: previous.lastModel, revision: previous.revision };
  }

  if (parentID) {
    if (currentID === id) currentID = preferredCurrent(sessions, id);
  } else {
    const modelValue = fieldOf(data, 'model');
    const hasModel = modelValue !== undefined && modelValue !== null
      && Boolean(splitModel(modelValue).model);
    const title = textOf(fieldOf(data, 'title'));
    const titleDiffers = title !== undefined && title !== next.title;
    const isExecution = type.startsWith('session.execution.');
    if (!isExecution && (!existing || hasModel || titleDiffers || !currentID)) currentID = id;
  }

  switch (type) {
    case 'session.created':
      next.parentID = parentID;
      next.title = textOf(fieldOf(data, 'title')) ?? next.title;
      next.agent = textOf(fieldOf(data, 'agent')) ?? next.agent;
      seedModel(next, data);
      break;
    case 'session.renamed': {
      const title = textOf(fieldOf(data, 'title'));
      if (title !== undefined) next.title = title;
      break;
    }
    case 'session.agent.selected': {
      const agent = textOf(fieldOf(data, 'agent'));
      if (agent !== undefined) next.agent = agent;
      break;
    }
    case 'session.model.selected': {
      seedModel(next, data);
      break;
    }
    case 'session.step.started': {
      seedModel(next, data);
      break;
    }
    case 'session.status': {
      const status = fieldOf(data, 'status');
      const kind = typeof status === 'string' ? status : status?.type;
      next.busy = kind === 'busy';
      next.retrying = kind === 'retry';
      break;
    }
    case 'session.idle':
      next.busy = false;
      next.retrying = false;
      break;
    case 'session.execution.started':
      next.busy = true;
      break;
    case 'session.execution.succeeded':
    case 'session.execution.failed':
    case 'session.execution.interrupted':
      next.busy = false;
      next.retrying = false;
      break;
    default:
      break;
  }

  sessions.set(id, next);
  if (sessions.size > MAX_SESSIONS) {
    let victimID;
    let oldest = Infinity;
    for (const [key, row] of sessions) {
      if (key === currentID) continue;
      if (row.lastSeen < oldest) { oldest = row.lastSeen; victimID = key; }
    }
    if (victimID !== undefined) sessions.delete(victimID);
  }

  const lastModel = modelParts(sessions.get(currentID)) ?? previous.lastModel;
  const before = cardKey(previous);
  const after = cardKey({ sessions, currentID, lastModel });
  const changed = before[0] !== after[0] || before[1] !== after[1] || before[2] !== after[2];
  return { sessions, currentID, lastModel, revision: changed ? previous.revision + 1 : previous.revision };
}

export function selectSnapshot(state, options) {
  const id = state?.currentID;
  const row = id && state.sessions instanceof Map ? state.sessions.get(id) : undefined;
  const parts = modelParts(row) ?? state?.lastModel;
  return {
    appName: options?.appName,
    model: parts?.model,
    modelID: parts?.ref?.modelID,
    modelProviderID: parts?.ref?.providerID,
    effort: parts?.effort,
    modelRef: parts?.ref,
    modelName: options?.modelName,
    openedAt: options?.openedAt,
    revision: revisionOf(state),
    sessions: state?.sessions instanceof Map ? state.sessions.size : 0,
  };
}

export function revisionOf(state) {
  return typeof state?.revision === 'number' ? state.revision : 0;
}
