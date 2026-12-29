// Once a day per clinic, from 08:00 its time: days whose collections were never closed, stock that expires, and HR's dates. Each is
// told once (see `once` in notifications.js), so a restart or a second server process repeats nothing.
import { config } from '../config.js';
import { query } from '../db.js';
import { localParts } from '../lib/zonedTime.js';
import { dailyCheck } from './notifyEvents.js';
import { hrDaily } from './hr/overview.js';
import { EXPIRY_SOON_DAYS } from './stock.js';
import { unclosedDays } from './unclosedDays.js';

const FROM = 8 * 60;
const done = new Map(); // clinic id → the day it was checked

export async function checkClinic(clinic) {
  const today = localParts(new Date(), clinic.timezone || 'UTC').date;
  await dailyCheck(clinic, { unclosed: await unclosedDays(clinic, today), soonDays: EXPIRY_SOON_DAYS });
  await hrDaily(clinic);
}

let running = false;
async function sweep() {
  if (running) return;
  running = true;
  try {
    for (const c of (await query(`SELECT * FROM clinics WHERE status = 'active'`)).rows) {
      const p = localParts(new Date(), c.timezone || 'UTC');
      if (p.minutes < FROM || done.get(c.id) === p.date) continue;
      try {
        await checkClinic(c);
        done.set(c.id, p.date);
      } catch (err) {
        console.error(`[daily check] ${c.slug} failed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

/** Every 10 minutes, with the message scheduler (off with MESSAGE_SCHEDULER=off). */
export function startDailyNotifications() {
  if (!config.messageScheduler) return null;
  const timer = setInterval(() => sweep().catch((e) => console.error('[daily check]', e.message)), 10 * 60_000);
  timer.unref();
  return timer;
}
