import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EMPTY_JANUA_HOME = mkdtempSync(join(tmpdir(), 'janua-test-'));

export function januaEnv() {
  return { ...process.env, JANUA_HOME: EMPTY_JANUA_HOME };
}
