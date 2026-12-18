// Starts the real API (server/src/index.js) against the e2e database.
// Restarting it gives a fresh in-memory rate-limit window (100 auth requests per 15 min per IP).
import { spawn } from 'node:child_process';
import { E2E, SERVER_DIR, SERVER_ENV } from './env.js';

const isUp = async () => {
  try {
    return (await fetch(`${E2E.apiUrl}/api/health`)).ok;
  } catch {
    return false;
  }
};

export class ApiServer {
  url = E2E.apiUrl;
  #child = null;
  #log = '';
  #file;

  async start() {
    if (await isUp()) {
      throw new Error(`Port ${E2E.apiPort} is already in use (a leftover API server?). Stop it or set E2E_API_PORT.`);
    }
    this.#log = '';
    const child = spawn(process.execPath, ['src/index.js'], { cwd: SERVER_DIR, env: SERVER_ENV });
    child.stdout.on('data', (d) => (this.#log += d));
    child.stderr.on('data', (d) => (this.#log += d));
    let exited = false;
    child.once('exit', () => (exited = true));
    this.#child = child;
    for (let i = 0; i < 150; i++) {
      if (exited) throw new Error(`API server exited during start:\n${this.#log}`);
      if (await isUp()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`API server did not answer /api/health within 15 s:\n${this.#log}`);
  }

  async stop() {
    const child = this.#child;
    this.#child = null;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  /** Restarts once per spec file (the first file uses the process started with the worker). */
  async ensureFreshFor(file) {
    if (this.#file !== undefined && this.#file !== file) await this.restart();
    this.#file = file;
  }

  get log() {
    return this.#log;
  }
}
