export const LEASE_TTL_MS = 5 * 60 * 1000;
export const LEASE_FIELDS = ['leaseUntil', 'heartbeat', 'takeoverReason', 'takeoverAt'];

export function leaseUntil(at, ttl = LEASE_TTL_MS) {
  const start = Date.parse(at);
  return new Date((Number.isFinite(start) ? start : Date.now()) + ttl).toISOString();
}

export function isExpired(row, now) {
  const until = row && row.leaseUntil;
  if (typeof until !== 'string' || !until) return false;
  const t = Date.parse(until);
  if (!Number.isFinite(t)) return false;
  const n = Date.parse(now);
  return t <= (Number.isFinite(n) ? n : Date.now());
}

export function stamp(row, at, ttl = LEASE_TTL_MS) {
  row.heartbeat = at;
  row.leaseUntil = leaseUntil(at, ttl);
  return row;
}

export function noteTakeover(row, reason, at) {
  row.takeoverReason = String(reason);
  row.takeoverAt = at;
  return row;
}
