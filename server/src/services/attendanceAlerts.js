// The morning after, from 08:00 the clinic's time: whoever didn't check out yesterday is reminded, and those who correct
// attendance get one message with yesterday's absences and missing check-outs. Each is sent once (see `once` in
// notifications.js), so running it again repeats nothing. Run by attendanceClose.js, after the day is closed.
import { query } from '../db.js';
import { staffWho } from '../lib/records.js';
import { addDays, localParts } from '../lib/zonedTime.js';
import { attendanceOn, dayName, finishedDay } from './attendance.js';
import { notify } from './notifications.js';

const FROM = 8 * 60;
const names = (rows) => rows.map((d) => d.person.name).join(', ');

export async function sendAttendanceAlerts(clinic, now = new Date()) {
  if (!attendanceOn(clinic) || clinic.status !== 'active') return;
  const local = localParts(now, clinic.timezone || 'UTC');
  if (local.minutes < FROM) return;
  const day = addDays(local.date, -1);
  const list = await finishedDay(clinic, day);
  const missed = list.filter((d) => d.status === 'no_check_out');
  for (const d of missed) {
    await notify({ query }, clinic.id, [d.person.id], {
      kind: 'attendance.no_check_out', title: 'You didn’t check out yesterday', body: `${dayName(day)}: ask for a correction with the time you left.`, path: `attendance?day=${day}`, once: `attendance-out:${day}`,
    });
  }
  // Someone on a night shift is still in: the message waits until they check out, or it is clear they forgot.
  if (list.some((d) => d.status === 'working')) return;
  const absent = list.filter((d) => d.status === 'absent');
  if (!absent.length && !missed.length) return;
  await notify({ query }, clinic.id, await staffWho(clinic.id, (s) => s['attendance.staff'] === 'manage'), {
    kind: 'attendance.yesterday', title: `Yesterday: ${[absent.length && `${absent.length} absent`, missed.length && `${missed.length} without a check-out`].filter(Boolean).join(', ')}`,
    body: [absent.length && `Absent: ${names(absent)}`, missed.length && `No check-out: ${names(missed)}`].filter(Boolean).join(' · '), path: `attendance?tab=records&from=${day}&to=${day}`, once: `attendance-day:${day}`,
  });
}
