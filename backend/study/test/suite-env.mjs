/**
 * Test environment bootstrap — MUST be imported before any src/ module so the
 * config module evaluates with these values. Isolates data writes into a temp
 * directory.
 */
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yxsuite-'));
