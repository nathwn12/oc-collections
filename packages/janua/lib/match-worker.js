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