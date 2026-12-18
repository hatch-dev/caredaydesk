// Wall-clock dates and times in a clinic's time zone, and the instants they stand for.

const partsFormat = new Map();
function formatter(tz) {
  if (!partsFormat.has(tz)) {
    partsFormat.set(
      tz,
      new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      }),
    );
  }
  return partsFormat.get(tz);
}

function parts(instant, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute), s: Number(p.second) };
}

/** How far the zone is ahead of UTC at an instant, in ms. */
const offsetAt = (t, tz) => {
  const p = parts(t, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(t / 1000) * 1000;
};

/** The instant of "2026-12-15" "10:30" in a time zone. */
export function zonedInstant(date, hhmm, tz) {
  const guess = Date.parse(`${date}T${hhmm}:00Z`);
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz); // once more, for days the clocks change
  return new Date(t);
}

const pad = (n) => String(n).padStart(2, '0');

/** { date: "2026-12-15", time: "10:30", minutes: 630 } of an instant in a time zone. */
export function localParts(instant, tz) {
  const p = parts(instant, tz);
  return { date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, time: `${pad(p.h)}:${pad(p.min)}`, minutes: p.h * 60 + p.min };
}

export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const dayKeyOf = (iso) => DAY_KEYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];
export const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const hhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
