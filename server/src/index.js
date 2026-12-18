import { config } from './config.js';
import { pool } from './db.js';
import { createApp } from './app.js';
import { startMessageScheduler } from './services/messages.js';

const app = createApp();

try {
  await pool.query('SELECT 1');
} catch (err) {
  console.error(`[db] Cannot connect to PostgreSQL: ${err.message}`);
  console.error('Check DATABASE_URL in server/.env, then run "npm run migrate".');
  process.exit(1);
}

const server = app.listen(config.port, () => {
  console.log(`CareDayDesk API listening on http://localhost:${config.port}`);
});

startMessageScheduler();

const shutdown = () => {
  server.close(() => pool.end().then(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
