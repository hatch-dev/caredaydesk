// HR portal, time: leave from asking to approval, leave entered for others, the weekly schedule, shift changes and swaps,
// and overtime in attendance.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q } from '../support/db.js';
import { day, hrClinic } from '../support/hr.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });
let c;
test.beforeAll(async () => { test.setTimeout(180_000); c = await hrClinic('time'); });
test.afterAll(() => c?.done());
const names = (list) => list.map((x) => x.name);

test('leave: asked for, checked, approved by HR, and taken off the balance; nobody decides their own', async () => {
  const [a, b] = [day(10), day(12)];
  const { request } = await c.ok('nurse', 'POST', '/leave', { type: 'annual', startDate: a, endDate: b, note: 'Wedding' });
  expect(request).toMatchObject({ status: 'pending', days: 3 });
  for (const who of ['hr', 'manager', 'owner']) expect(await c.told(who)).toContainEqual(expect.stringContaining('QA nurse'));
  expect(await c.told('lab')).toEqual([]);
  expect((await c.call('nurse', 'POST', '/leave', { type: 'sick', startDate: b, endDate: b })).fields.startDate).toMatch(/^Overlaps/);
  expect((await c.call('nurse', 'POST', '/leave', { type: 'annual', startDate: day(20), endDate: day(35) })).fields.endDate).toMatch(/working days; 9 days of annual leave left|days of annual leave left in/);
  expect(await c.status('lab', 'POST', `/leave/${request.id}/approve`, {})).toBe(403);
  expect((await c.call('hr', 'POST', `/leave/${request.id}/reject`, {})).fields).toEqual({ note: 'Say why, so they can plan around it' });
  expect((await c.get('hr', '/leave')).toApprove[0]).toMatchObject({ id: request.id, checks: { alsoOff: [], balance: { allowance: 12, waiting: 3 } } });
  await c.ok('hr', 'POST', `/leave/${request.id}/approve`, {});
  expect(await c.status('manager', 'POST', `/leave/${request.id}/approve`, {})).toBe(409);
  const year = a.slice(0, 4);
  const history = await c.get('manager', `/leave/history?year=${year}`);
  expect(history.rows.map((r) => [r.person.name, r.status])).toEqual([['QA nurse', 'approved']]);
  expect(history.balances.find((x) => x.name === 'QA nurse').types[0]).toMatchObject({ taken: 3, left: 9 });
  const own = (await c.ok('hr', 'POST', '/leave', { type: 'sick', startDate: a, endDate: a })).request;
  expect(await c.status('hr', 'POST', `/leave/${own.id}/approve`, {})).toBe(403);
  await c.ok('manager', 'POST', `/leave/${own.id}/reject`, { note: 'Payroll is due' });
  expect((await c.get('hr', '/leave')).mine[0]).toMatchObject({ status: 'rejected' });
  // The owner's needs nobody.
  expect((await c.ok('owner', 'POST', '/leave', { type: 'annual', startDate: a, endDate: a })).request.status).toBe('approved');
});

test('the leave calendar: everyone’s for who approves leave, the person’s own for anyone', async () => {
  const [a, b] = [day(10), day(12)];
  const cal = await c.get('manager', `/leave/calendar?view=day&date=${b}`);
  expect(cal).toMatchObject({ view: 'day', from: b, to: b });
  expect(cal.leave.map((r) => [r.person.name, r.startDate, r.endDate, r.status])).toEqual([['QA nurse', a, b, 'approved']]);
  expect(names(cal.people)).toContain('QA lab');
  const month = await c.get('hr', `/leave/calendar?date=${a}`);
  expect([month.view, month.from, month.to.slice(0, 7)]).toEqual(['month', `${a.slice(0, 7)}-01`, a.slice(0, 7)]);
  expect(month.leave.some((r) => r.status === 'rejected'), 'turned down leave isn’t on it').toBe(false);
  expect(await c.status('lab', 'GET', '/leave/calendar')).toBe(403);
  // The next holiday, for whoever runs leave: not one gone by, nor a day opening late.
  expect((await c.get('hr', '/leave')).nextHoliday).toBeNull();
  await q(`INSERT INTO clinic_holidays (clinic_id, day, name, open_from, open_to) VALUES ($1, $2, 'Past', NULL, NULL), ($1, $3, 'Late start', '12:00', '18:00'), ($1, $4, 'Harvest', NULL, NULL)`, [c.clinicId, day(-3), day(40), day(41)]);
  expect((await c.get('hr', '/leave')).nextHoliday).toEqual({ day: day(41), name: 'Harvest' });
  expect((await c.get('lab', '/leave')).nextHoliday).toBeNull();
  await q('DELETE FROM clinic_holidays WHERE clinic_id = $1', [c.clinicId]);
  const own = await c.get('lab', `/leave/calendar?mine=1&view=week&date=${a}`);
  expect([names(own.people), own.leave]).toEqual([['QA lab'], []]);
  expect((await c.get('nurse', `/leave/calendar?mine=1&view=week&date=${a}`)).leave).toHaveLength(1);
});

test('leave entered for someone who called in sick counts at once, also for days gone by', async () => {
  expect(await c.status('nurse', 'POST', '/leave', { person: c.ids.lab, type: 'sick', startDate: day(-1), endDate: day() })).toBe(403);
  const { request } = await c.ok('hr', 'POST', '/leave', { person: c.ids.lab, type: 'sick', startDate: day(-1), endDate: day() });
  expect(request).toMatchObject({ status: 'approved', days: 2, person: { name: 'QA lab' } });
  expect((await c.call('hr', 'POST', '/leave', { person: c.ids.lab, type: 'sick', startDate: day(-90), endDate: day(-89) })).fields.startDate).toBeTruthy();
  expect((await c.call('hr', 'POST', '/leave', { person: c.ids.owner, type: 'sick', startDate: day(3), endDate: day(3) })).status).toBe(403);
});

test('a practitioner asks for leave in HR, and still sets their own changed hours', async () => {
  const at = `/staff/${c.ids.doctor}/leave`;
  const own = await c.call('doctor', 'POST', at, { kind: 'leave', startDate: day(14), endDate: day(14) });
  expect([own.status, own.json.error.code]).toEqual([403, 'APPLY_FOR_LEAVE']);
  await c.ok('doctor', 'POST', at, { kind: 'hours', startDate: day(15), endDate: day(15), sessions: [{ from: '10:00', to: '13:00' }] });
});

test('the weekly schedule replaces usual hours for a day, and tells the person once', async () => {
  const { id: early } = await c.ok('hr', 'POST', '/hr/shifts', { name: 'Early', from: '07:00', to: '13:00' });
  const { id: night } = await c.ok('hr', 'POST', '/hr/shifts', { name: 'Night', from: '22:00', to: '06:00' });
  expect((await c.call('hr', 'POST', '/hr/shifts', { name: 'early', from: '08:00', to: '08:00' })).fields).toEqual({ to: 'The same as the start' });
  const d = day(20);
  const row = async (who, from = 'hr') => (await c.get(from, `/hr/schedule?week=${d}`)).people.find((p) => p.id === c.ids[who]).days.find((x) => x.date === d);
  expect(await row('reception')).toMatchObject({ kind: 'work', planned: false, sessions: [{ from: '09:00', to: '18:00' }] });
  await c.ok('hr', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.reception, day: d, set: early }, { person: c.ids.reception, day: day(21), set: 'off' }, { person: c.ids.staff, day: d, set: night }] });
  expect(await row('reception')).toMatchObject({ kind: 'work', planned: true, shift: 'Early', sessions: [{ from: '07:00', to: '13:00' }] });
  expect((await c.get('hr', `/hr/schedule?week=${d}`)).people.find((p) => p.id === c.ids.staff).days.find((x) => x.date === d).sessions).toEqual([{ from: '22:00', to: '06:00' }]);
  expect(await c.told('reception')).toEqual(['Your shifts changed on 2 days']);
  // Many days planned at once are one short message.
  await c.ok('hr', 'PUT', '/hr/schedule', { changes: Array.from({ length: 10 }, (_, i) => ({ person: c.ids.staff, day: day(60 + i), set: early })) });
  const { body } = await one('SELECT body FROM clinic_notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [c.ids.staff]);
  expect(body).toMatch(/^(.+: Early, 07:00–13:00 · ){3}and 7 more$/);
  const month = await c.get('hr', `/hr/schedule?view=month&date=${d}`);
  expect([month.from, month.days.length]).toEqual([`${d.slice(0, 7)}-01`, new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).getUTCDate()]);
  const single = await c.get('reception', `/my-hr/shifts?view=day&date=${d}`);
  expect([single.people.length, single.people[0].days.length, single.people[0].minutes]).toEqual([1, 1, 360]);
  // Changing the shift leaves days already planned as they were.
  await c.ok('hr', 'PUT', `/hr/shifts/${early}`, { name: 'Early', from: '08:00', to: '14:00' });
  expect((await row('reception')).sessions).toEqual([{ from: '07:00', to: '13:00' }]);
  // Only a saved shift, "off" or "usual": times sent along are ignored.
  await c.ok('hr', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.reception, day: d, set: 'off', sessions: [{ from: 'x', to: 'y' }] }] });
  expect((await one('SELECT sessions FROM hr_rota WHERE clinic_user_id = $1 AND day = $2', [c.ids.reception, d])).sessions).toEqual([]);
  await c.ok('hr', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.reception, day: d, set: 'usual' }] });
  expect(await row('reception')).toMatchObject({ planned: false });
  expect((await c.call('hr', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.reception, day: day(-1), set: 'off' }] })).json.error.code).toBe('PAST');
  expect((await c.call('hr', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.doctor, day: d, set: night }] })).json.error.code).toBe('NIGHT');
  expect(await c.status('nurse', 'PUT', '/hr/schedule', { changes: [{ person: c.ids.nurse, day: d, set: 'off' }] })).toBe(403);
});

test('shift changes: asked and approved; a swap needs the colleague first, then exchanges the hours', async () => {
  const shifts = (await c.get('hr', '/hr/schedule')).shifts;
  const early = shifts.find((s) => s.name === 'Early');
  const d = day(25);
  const plan = async (who) => (await c.get(who, `/my-hr/shifts?week=${d}`)).people[0].days.find((x) => x.date === d).sessions;
  await c.ok('pharmacy', 'POST', '/my-hr/shifts/requests', { day: d, kind: 'shift', shift: early.id, reason: 'School run' });
  expect((await c.call('pharmacy', 'POST', '/my-hr/shifts/requests', { day: d, kind: 'off', reason: 'x' })).fields).toEqual({ day: 'You already asked for a change that day' });
  const [ask] = (await c.get('hr', '/hr/schedule')).requests;
  expect(ask).toMatchObject({ person: 'QA pharmacy', wants: 'Early, 08:00–14:00', can: { decide: true } });
  expect((await c.call('hr', 'POST', `/hr/shift-requests/${ask.id}/decide`, { approve: false })).fields).toEqual({ answer: 'Say why' });
  await c.ok('hr', 'POST', `/hr/shift-requests/${ask.id}/decide`, { approve: true });
  expect(await plan('pharmacy')).toEqual([{ from: '08:00', to: '14:00' }]);
  expect((await c.told('pharmacy'))).toEqual(['The shift change is approved']);
  // The pharmacist swaps with finance, who works the usual hours.
  await c.ok('finance', 'POST', '/my-hr/shifts/requests', { day: d, kind: 'swap', with: c.ids.pharmacy, reason: 'Course that afternoon' });
  expect((await c.get('hr', '/hr/schedule')).requests).toEqual([]);
  const mine = (await c.get('pharmacy', '/my-hr/shifts')).requests.find((r) => r.can.agree);
  expect(await c.status('lab', 'POST', `/my-hr/shifts/requests/${mine.id}/answer`, { agree: true })).toBe(403);
  await c.ok('pharmacy', 'POST', `/my-hr/shifts/requests/${mine.id}/answer`, { agree: true });
  await c.ok('manager', 'POST', `/hr/shift-requests/${mine.id}/decide`, { approve: true });
  expect([await plan('pharmacy'), await plan('finance')]).toEqual([[{ from: '09:00', to: '18:00' }], [{ from: '08:00', to: '14:00' }]]);
  // Nobody approves their own but the owner; withdrawn ones can't be decided.
  await c.ok('manager', 'POST', '/my-hr/shifts/requests', { day: d, kind: 'off', reason: 'Errand' });
  const own = (await c.get('hr', '/hr/schedule')).requests[0];
  expect(await c.status('manager', 'POST', `/hr/shift-requests/${own.id}/decide`, { approve: true })).toBe(403);
  await c.ok('manager', 'POST', `/my-hr/shifts/requests/${own.id}/withdraw`);
  expect(await c.status('hr', 'POST', `/hr/shift-requests/${own.id}/decide`, { approve: true })).toBe(409);
});

test('attendance expects the planned shift, and counts overtime from half an hour', async () => {
  const y = day(-2);
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{attendance}', $2::jsonb) WHERE id = $1`, [c.clinicId, JSON.stringify({ on: true, graceMinutes: 10, since: day(-5) })]);
  await q(`INSERT INTO hr_rota (clinic_user_id, day, clinic_id, sessions) VALUES ($1, $2, $3, '[{"from":"08:00","to":"14:00"}]')`, [c.ids.reception, y, c.clinicId]);
  const d = await one(`INSERT INTO attendance_days (clinic_id, clinic_user_id, day, kind) VALUES ($1, $2, $3, 'work') RETURNING id`, [c.clinicId, c.ids.reception, y]);
  await q('INSERT INTO attendance_entries (day_id, clinic_user_id, in_at, out_at) VALUES ($1, $2, $3, $4)', [d.id, c.ids.reception, `${y}T08:00:00+05:30`, `${y}T15:30:00+05:30`]);
  const r = await c.get('hr', `/hr/reports?kind=attendance&from=${y}&to=${y}`);
  expect(r.rows.find((x) => x.id === c.ids.reception)).toMatchObject({ present: 1, late: 0, workedMinutes: 450, overtimeMinutes: 90 });
  expect(r.rows.find((x) => x.id === c.ids.finance)).toMatchObject({ absent: 1 });
});
