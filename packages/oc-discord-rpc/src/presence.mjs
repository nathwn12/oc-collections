
export const LIMITS = Object.freeze({
  TEXT: 128,
  IMAGE: 300,
  NAME: 128,
  BUTTON_LABEL: 32,
  BUTTON_URL: 512,
  BUTTONS: 2,
  IMAGE_TEXT_MIN: 2,
});

const DEFAULTS = Object.freeze({ appName: 'OpenCode', largeImage: '', buttons: [] });
const HTTP_URL = /^https?:\/\//i;

function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function configOf(options) {
  const source = options && typeof options === 'object' ? options : {};
  return {
    appName: source.appName === undefined || source.appName === null
      ? DEFAULTS.appName
      : asText(source.appName),
    largeImage: asText(source.largeImage),
    appVersion: asText(source.appVersion),
    buttons: source.buttons === undefined || source.buttons === null ? [] : source.buttons,
  };
}

function snapshotOf(snapshot) {
  return snapshot && typeof snapshot === 'object' ? snapshot : {};
}

const EXTENSION = /[\p{M}\u{1f3fb}-\u{1f3ff}]/u;

function extendsCluster(point, previous) {
  return Boolean(previous) && (previous.endsWith('\u200d') || EXTENSION.test(point) || point === '\uFE0F' || point === '\u200D');
}

export function truncate(text, max) {
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  const source = typeof text === 'string' ? text : '';
  const points = Array.from(source);
  if (limit === 0 || points.length === 0) return '';
  if (points.length <= limit) return source;

  const groups = [];
  for (const point of points) {
    const previous = groups[groups.length - 1];
    if (previous !== undefined && extendsCluster(point, previous)) groups[groups.length - 1] = previous + point;
    else groups.push(point);
  }

  const kept = [];
  let used = 0;
  for (const group of groups) {
    const size = Array.from(group).length;
    if (used + size > limit) break;
    used += size;
    kept.push(group);
  }
  return kept.join('');
}

const EFFORT_NAMES = Object.freeze({
  low: 'Low', medium: 'Medium', high: 'High',
  xhigh: 'XHigh', max: 'Max', minimal: 'Minimal',
});

export function formatEffort(value) {
  const raw = asText(value);
  if (!raw || raw.toLowerCase() === 'default') return '';
  return EFFORT_NAMES[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1);
}

const TOKEN_CASE = Object.freeze({ deepseek: 'DeepSeek', opencode: 'OpenCode', gpt: 'GPT' });

export function prettifyModel(value) {
  const raw = asText(value);
  if (!raw) return '';
  const words = [];
  for (const part of raw.split(/[-_/]/)) {
    if (!part) continue;
    for (const piece of part.split(/(?<!\d)\.(?!\d)/)) {
      if (piece) words.push(piece);
    }
  }
  return words.map((word) => TOKEN_CASE[word.toLowerCase()]
    ?? word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

export function describe(snapshot, options) {
  const cfg = configOf(options);
  const data = snapshotOf(snapshot);
  const model = asText(data.model);
  const effort = formatEffort(data.effort);
  let details = '';
  let state = '';
  if (model) {
    const name = asText(data.modelName) || prettifyModel(asText(data.modelID) || model);
    details = truncate('Coding with ' + name, LIMITS.TEXT);
    if (effort) state = truncate('Reasoning ' + effort, LIMITS.TEXT);
  }
  return { details, state };
}

function validButtons(buttons) {
  if (!Array.isArray(buttons)) return [];
  const out = [];
  for (const button of buttons) {
    if (out.length >= LIMITS.BUTTONS) break;
    if (!button || typeof button !== 'object') continue;
    const url = asText(button.url);
    if (!HTTP_URL.test(url)) continue;
    let host = '';
    try { host = new URL(url).hostname; }
    catch { continue; }
    const label = asText(button.label) || host;
    if (!label) continue;
    out.push({ label: truncate(label, LIMITS.BUTTON_LABEL), url: truncate(url, LIMITS.BUTTON_URL) });
  }
  return out;
}

export function buildActivity(snapshot, options) {
  const cfg = configOf(options);
  const data = snapshotOf(snapshot);
  const { details, state } = describe(data, cfg);
  if (!cfg.appName) return { activity: null, reason: 'no app name: nothing to show' };

  const activity = { type: 0 };
  if (details) activity.details = details;
  if (state) activity.state = state;
  activity.name = truncate(cfg.appName, LIMITS.NAME);

  const assets = {};
  const largeImage = truncate(cfg.largeImage, LIMITS.IMAGE);
  if (largeImage) assets.large_image = largeImage;
  const provider = asText(data.modelProviderID);
  const version = cfg.appVersion;
  if (provider || version) {
    const text = provider && version ? provider + ' \u00b7 ' + version : (provider || version);
    assets.large_text = truncate(text, LIMITS.TEXT);
  }
  if (Object.keys(assets).length) activity.assets = assets;

  const openedAt = data.openedAt;
  if (typeof openedAt === 'number' && Number.isFinite(openedAt)) {
    activity.timestamps = { start: Math.floor(openedAt / 1000) };
  }

  const buttons = validButtons(cfg.buttons);
  if (buttons.length) activity.buttons = buttons;

  const chosen = ['name'];
  if (details) chosen.push('model');
  if (state) chosen.push('reasoning');
  if (activity.timestamps) chosen.push('openedAt');
  if (assets.large_text) chosen.push('provider+version');
  else if (activity.assets) chosen.push('image');
  if (activity.buttons) chosen.push('buttons');
  return { activity, reason: 'card: ' + chosen.join(' + ') };
}

export function normalizeInterval(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 4000;
  if (ms === 0) return 0;
  return ms < 1000 ? 1000 : ms;
}

export function planAction(request, nowMs) {
  const req = request && typeof request === 'object' ? request : {};
  if (req.revision === req.sentRevision) return { action: 'idle', waitMs: 0 };
  if (req.desired === false) return { action: 'clear', waitMs: 0 };

  const interval = normalizeInterval(req.intervalMs ?? req.interval);
  const last = req.lastSentMs;
  if (interval > 0 && typeof last === 'number' && Number.isFinite(last) && last > 0) {
    const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : 0;
    const remaining = last + interval - now;
    if (remaining > 0) return { action: 'wait', waitMs: remaining };
  }
  return { action: 'send', waitMs: 0 };
}

export function gateAfterAction(action, gateBefore, gateNow, sentAtMs) {
  if (action === 'send' && gateNow === gateBefore) return sentAtMs;
  return gateNow;
}
