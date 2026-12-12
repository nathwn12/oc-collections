// One bounded regex evaluator shared by a SessionManager. Every match runs in
// a worker thread with a hard time box; a timeout terminates the worker and
// reports no-match, so a catastrophic pattern can never hold the event loop.
import { Worker } from 'node:worker_threads';

export const DEFAULT_MATCH_TIMEOUT_MS = 250;
// Degraded mode only. The worker handles the full bounded slice; the sync path
// keeps its own ceiling so a missing worker cannot hand it a megabyte.
const MAX_SYNC_MATCH_CHARS = 8192;

function warn(message) {
  process.stderr.write(`janua: ${message}\n`);
}

function defaultWorkerFactory() {
  return new Worker(new URL('./match-worker.js', import.meta.url), { type: 'module' });
}

// A match may span two slices, so each slice keeps the tail of the one before
// it. The pattern source is at most 200 chars, so this tail bounds the context
// that any slice needs.
export function overlapTail(text, keepChars) {
  if (keepChars <= 0 || text.length <= keepChars) return text;
  return text.slice(-keepChars);
}

// A nested quantifier over a group, such as (a+)+$, can expand exponentially.
// The worker contains that cost; the sync fallback refuses it outright.
export function isUnsafePattern(source) {
  return /\([^)]*[+*][^)]*\)\s*[+*{]/.test(source);
}

export class MatchRuntime {
  #factory;
  #timeoutMs;
  #worker = null;
  #pending = new Map();
  #nextId = 0;
  #chain = Promise.resolve();
  #disabled = false;
  #warnedFallback = false;
  #warnedUnsafe = false;

  constructor(options = {}) {
    this.#factory = options.workerFactory ?? defaultWorkerFactory;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_MATCH_TIMEOUT_MS;
  }

  // One job at a time: a timeout can then settle every in-flight job before
  // the worker is replaced, with no stale reply reaching a later caller.
  test(source, text) {
    const job = this.#chain.then(() => this.#job(source, text));
    this.#chain = job.catch(() => false);
    return job;
  }

  #fallback(reason) {
    if (!this.#warnedFallback) {
      this.#warnedFallback = true;
      warn(`match worker unavailable (${reason}); using bounded sync matching`);
    }
    this.#disabled = true;
  }

  #syncTest(source, text) {
    if (isUnsafePattern(source)) {
      if (!this.#warnedUnsafe) {
        this.#warnedUnsafe = true;
        warn('match pattern rejected in sync fallback: nested quantifier');
      }
      return false;
    }
    const bounded = text.length > MAX_SYNC_MATCH_CHARS
      ? text.slice(-MAX_SYNC_MATCH_CHARS)
      : text;
    try {
      return new RegExp(source).test(bounded);
    } catch {
      return false;
    }
  }

  #settleAll(value) {
    for (const finish of this.#pending.values()) finish(value);
    this.#pending.clear();
  }

  #dropWorker() {
    const worker = this.#worker;
    this.#worker = null;
    if (!worker) return;
    try {
      void worker.terminate().catch(() => {});
    } catch {
      // already gone
    }
  }

  #spawn() {
    if (this.#disabled) return null;
    if (this.#worker !== null) return this.#worker;
    let worker;
    try {
      worker = this.#factory();
    } catch (err) {
      this.#fallback(err?.message ?? String(err));
      return null;
    }
    worker.on('message', (message) => {
      const finish = this.#pending.get(message?.id);
      if (!finish) return;
      finish(message?.error === undefined && message?.matched === true);
    });
    worker.on('error', (err) => {
      this.#fallback(err?.message ?? String(err));
      this.#settleAll(false);
      this.#dropWorker();
    });
    worker.on('exit', () => {
      // A deliberate terminate clears #worker first; any other exit kills the
      // worker for good, so later jobs take the sync path.
      if (this.#worker !== worker) return;
      this.#fallback('worker exited');
      this.#settleAll(false);
      this.#worker = null;
    });
    worker.unref?.();
    this.#worker = worker;
    return worker;
  }

  #job(source, text) {
    if (this.#disabled) return this.#syncTest(source, text);
    const worker = this.#spawn();
    if (worker === null) return this.#syncTest(source, text);
    return new Promise((resolve) => {
      const id = ++this.#nextId;
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve(value);
      };
      const timer = setTimeout(() => {
        warn(`match timed out after ${this.#timeoutMs}ms; treating as no-match`);
        this.#settleAll(false);
        this.#dropWorker();
      }, this.#timeoutMs);
      this.#pending.set(id, finish);
      try {
        worker.postMessage({ id, source, text });
      } catch (err) {
        warn(`match worker post failed (${err?.message ?? String(err)}); treating as no-match`);
        this.#settleAll(false);
        this.#dropWorker();
      }
    });
  }
}