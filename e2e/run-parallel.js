// Runs the whole suite in parts side by side: npm run test:e2e:fast [-- playwright arguments, e.g. --project=api]
// Each part has its own database (caredaydesk_p1_e2e, ...), ports, outbox and Vite cache, so the parts never touch
// each other; inside a part it is still one test at a time. E2E_PARTS sets how many (default 3).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { E2E, ROOT } from './support/env.js';

const parts = Math.max(1, Number(process.env.E2E_PARTS || 3));
const args = process.argv.slice(2);
const outDir = path.join(ROOT, 'e2e', 'test-results');
fs.mkdirSync(outDir, { recursive: true });

const run = (n) => new Promise((resolve) => {
  const url = new URL(E2E.databaseUrl);
  url.pathname = `/caredaydesk_p${n}_e2e`;
  const log = path.join(outDir, `part-${n}.log`);
  const out = fs.createWriteStream(log);
  const child = spawn(process.execPath, [path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', `--shard=${n}/${parts}`, '--reporter=list', `--output=${path.join(outDir, `part-${n}`)}`, ...args], {
    cwd: ROOT,
    env: {
      ...process.env, E2E_DATABASE_URL: url.toString(), E2E_API_PORT: String(4200 + n), E2E_WEB_PORT: String(5200 + n),
      VITE_CACHE_DIR: `node_modules/.vite-part-${n}`, PWTEST_CACHE_DIR: path.join(outDir, `cache-${n}`), FORCE_COLOR: '0',
    },
  });
  child.stdout.pipe(out, { end: false });
  child.stderr.pipe(out, { end: false });
  child.on('close', (code) => { out.end(); resolve({ n, code, log }); });
});

const started = Date.now();
const results = await Promise.all(Array.from({ length: parts }, (_, i) => run(i + 1)));
for (const { n, code, log } of results) {
  const text = fs.readFileSync(log, 'utf8');
  const failed = text.split('\n').filter((l) => /^\s*(✘|x)\s/.test(l));
  const counts = text.match(/^\s+\d+ (passed|failed|skipped|did not run|flaky).*$/gm) ?? ['(no summary: see the log)'];
  console.log(`part ${n}: ${counts.map((c) => c.trim()).join(', ')} · exit ${code} · ${path.relative(ROOT, log)}`);
  for (const l of failed) console.log(`  ${l.trim()}`);
}
console.log(`${Math.round((Date.now() - started) / 1000)} s`);
process.exit(results.some((r) => r.code) ? 1 : 0);
