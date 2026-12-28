import { config } from './config.js';
import { pool } from './db.js';
import { createApp } from './app.js';
import { startMessageScheduler } from './services/messages.js';
import { startTaskScheduler } from './services/taskSchedules.js';
import { startDaySummaryScheduler } from './services/daySummary.js';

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
  if (!config.adminTwoStep) console.warn('[auth] ADMIN_TWO_STEP=off: platform admins sign in with their password only.');
  if (!config.clinicTwoStep) console.warn('[auth] CLINIC_TWO_STEP=off: clinic staff sign in with their password only.');
});

startMessageScheduler();
startTaskScheduler();
startDaySummaryScheduler();

const shutdown = () => {
  server.close(() => pool.end().then(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
