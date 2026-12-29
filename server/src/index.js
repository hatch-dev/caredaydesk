import { config } from './config.js';
import { pool } from './db.js';
import { createApp } from './app.js';
import { startMessageScheduler } from './services/messages.js';
import { startDaySummaryScheduler } from './services/daySummary.js';
import { startDailyNotifications } from './services/dailyNotifications.js';
import { startTaskAlerts } from './services/taskAlerts.js';
import { startAttendanceClose } from './services/attendanceClose.js';
import { startLive, stopLive } from './services/live.js';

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
startDaySummaryScheduler();
startDailyNotifications();
startTaskAlerts();
startAttendanceClose();
startLive();

const shutdown = () => {
  // Live streams never end by themselves: closed first, or the server would wait for them.
  stopLive();
  server.close(() => pool.end().then(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
