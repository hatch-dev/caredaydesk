// Every 10 minutes: marks forgotten check-outs, closes each clinic's attendance once its day has ended, and sends the
// morning's alerts. The pages mark and close too when they are opened. Off with MESSAGE_SCHEDULER=off.
import { config } from '../config.js';
import { query } from '../db.js';
import { closeDays } from './attendance.js';
import { sendAttendanceAlerts } from './attendanceAlerts.js';

let running = false;
export async function closeAttendance() {
  if (running) return;
  running = true;
  try {
    for (const c of (await query(`SELECT * FROM clinics WHERE settings->'attendance'->>'on' = 'true'`)).rows) {
      try {
        await closeDays(c);
        await sendAttendanceAlerts(c);
      } catch (err) {
        console.error(`[attendance] ${c.slug} not closed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

export function startAttendanceClose() {
  if (!config.messageScheduler) return null;
  const timer = setInterval(() => closeAttendance().catch((e) => console.error('[attendance]', e.message)), 10 * 60_000);
  timer.unref();
  return timer;
}
