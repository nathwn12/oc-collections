// Regex evaluation lives in this worker so a catastrophic pattern can be
// stopped by terminating the thread instead of blocking the janua event loop.
import { parentPort } from 'node:worker_threads';

parentPort.on('message', (job) => {
  let matched = false;
  let error;
  try {
    matched = new RegExp(job.source).test(job.text);
  } catch (err) {
    error = err?.message ?? String(err);
  }
  parentPort.postMessage({ id: job.id, matched, error });
});