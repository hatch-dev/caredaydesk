// Runs a piece of server code in its own process, as the scheduler would. Waits without blocking: a blocked test process
// doesn't notice the API server closing an idle connection (after 5 s), and its next request then fails with ECONNRESET.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SERVER_DIR, SERVER_ENV } from './env.js';

export const runJob = (code, env = {}) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { cwd: SERVER_DIR, env: { ...SERVER_ENV, ...env } });
