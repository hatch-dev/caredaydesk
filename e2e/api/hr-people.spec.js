// HR portal, people: who may see what, employee records, departments, documents, onboarding, recruitment up to the invite,
// performance and announcements.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q } from '../support/db.js';
import { PDF, day, hrClinic } from '../support/hr.js';
import { startScanner, stopScanner } from '../support/scanner.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });
let c;
test.beforeAll(async () => { test.setTimeout(180_000); await startScanner(); c = await hrClinic('people'); });
test.afterAll(async () => { await c?.done(); await stopScanner(); });

const record = (over = {}) => ({ job: '', departmentId: '', employeeNo: 'EMP-1', joinedOn: '', type: 'full_time', employmentStatus: 'confirmed', ...over });

test('each role reaches its own part of HR; everyone reaches HR; off, there is none', async () => {
  const pages = { '/hr/people': ['owner', 'hr', 'manager'], '/leave/history': ['owner', 'hr', 'manager'], '/hr/schedule': ['owner', 'hr', 'manager'], '/hr/payroll': ['owner', 'hr'], '/hr/performance': ['owner', 'hr', 'manager'], '/hr/jobs': ['owner', 'hr', 'manager'], '/hr': ['owner', 'hr', 'manager'] };
  for (const [path, may] of Object.entries(pages)) for (const who of ['owner', 'hr', 'manager', 'nurse', 'finance', 'staff']) expect(await c.status(who, 'GET', path), `${who} ${path}`).toBe(may.includes(who) ? 200 : 403);
  for (const who of Object.keys(c.ids)) for (const path of ['/my-hr', '/my-hr/home', '/my-hr/details', '/my-hr/shifts', '/my-hr/payslips', '/my-hr/performance', '/my-hr/interviews', '/hr/notices', '/leave']) expect(await c.status(who, 'GET', path), `${who} ${path}`).toBe(200);
  // HR and other staff see no patients.
  for (const who of ['hr', 'staff']) expect(await c.status(who, 'GET', '/patients')).toBe(403);
  await c.ok('owner', 'PUT', '/modules', { hr: false });
  for (const path of ['/my-hr', '/hr/people', '/leave']) expect(await c.status('owner', 'GET', path)).toBe(404);
  await c.ok('owner', 'PUT', '/modules', { hr: true });
});

test('employee records use the staff accounts: one record each, changed by HR, with the owner’s left to the owner', async () => {
  const list = await c.get('hr', '/hr/people');
  expect(list.rows).toHaveLength(Object.keys(c.ids).length);
  expect(new Set(list.rows.map((r) => r.employeeNo)).size).toBe(list.rows.length);
  expect(await one('SELECT count(*)::int AS n FROM hr_employees WHERE clinic_id = $1', [c.clinicId])).toEqual({ n: list.rows.length });
  const { id: dept } = await c.ok('hr', 'POST', '/hr/departments', { name: 'Nursing' });
  expect((await c.call('hr', 'POST', '/hr/departments', { name: 'nursing' })).fields).toEqual({ name: 'Another department has this name' });
  const no = list.rows.find((r) => r.id === c.ids.nurse).employeeNo;
  const path = `/hr/people/${c.ids.nurse}`;
  await c.ok('hr', 'PUT', path, record({ employeeNo: no, job: 'Senior nurse', departmentId: dept, joinedOn: day(-400), employmentStatus: 'probation', probationEnds: day(5), reportsTo: c.ids.doctor, address: '12 Lake Road', birthDate: '1990-05-01' }));
  expect((await c.get('manager', path)).person).toMatchObject({ job: 'Senior nurse', department: 'Nursing', reportsToName: 'QA doctor', statusLabel: 'On probation', probationEnds: day(5), birthDate: '1990-05-01' });
  expect((await c.call('hr', 'PUT', path, record({ employeeNo: list.rows.find((r) => r.id === c.ids.lab).employeeNo }))).fields).toEqual({ employeeNo: 'Another employee has this number' });
  expect((await c.call('hr', 'PUT', path, record({ type: 'x', employmentStatus: 'x', joinedOn: 'x', reportsTo: c.ids.nurse }))).fields).toMatchObject({ type: 'Choose one', employmentStatus: 'Choose one', joinedOn: 'Enter a date', reportsTo: 'Choose someone else' });
  expect(await c.status('hr', 'PUT', `/hr/people/${c.ids.owner}`, record())).toBe(403);
  expect(await c.status('lab', 'GET', path)).toBe(403);
  // Their own: address and emergency contact, nothing HR decides.
  await c.ok('nurse', 'PUT', '/my-hr/details', { address: '14 Lake Road', emergencyName: 'Asha', emergencyPhone: '+91 98450 11111', birthDate: '1990-05-01', job: 'Director' });
  expect((await c.get('nurse', '/my-hr/details')).person).toMatchObject({ address: '14 Lake Road', emergencyName: 'Asha', job: 'Senior nurse' });
  expect((await c.get('hr', '/hr/people?q=senior')).rows.map((r) => r.id)).toEqual([c.ids.nurse]);
  expect((await c.get('hr', `/hr/people?department=${dept}`)).rows).toHaveLength(1);
  expect((await c.get('hr', '/hr/people?status=probation')).rows.map((r) => r.id)).toEqual([c.ids.nurse]);
  expect((await c.get('nurse', '/my-hr/home')).next).toHaveLength(7);
});

test('bank details: payroll and the person only, encrypted, never changed by the person themselves', async () => {
  await c.ok('hr', 'PUT', `/hr/people/${c.ids.nurse}/bank`, { bankName: 'City Bank', accountNo: '1234567890' });
  expect((await one('SELECT private_enc FROM hr_employees WHERE clinic_user_id = $1', [c.ids.nurse])).private_enc).not.toContain('1234567890');
  expect((await c.get('nurse', '/my-hr/details')).bank.accountNo).toBe('1234567890');
  expect((await c.get('manager', `/hr/people/${c.ids.nurse}`)).bank).toBeNull();
  expect(await c.status('manager', 'PUT', `/hr/people/${c.ids.nurse}/bank`, {})).toBe(403);
  expect(await c.status('hr', 'PUT', `/hr/people/${c.ids.hr}/bank`, { accountNo: '1' })).toBe(403);
  expect(await c.told('nurse')).toContain('Your bank details were changed');
  expect(JSON.stringify(await q(`SELECT meta FROM audit_log WHERE action = 'hr.bank_updated' AND clinic_id = $1`, [c.clinicId]))).not.toContain('1234567890');
});

test('documents: the person sees theirs, not those kept for HR; onboarding is ticked by whom it is for', async () => {
  const at = `/hr/people/${c.ids.nurse}`;
  const licence = await c.ok('hr', 'POST', `${at}/documents`, { name: 'Nursing licence', expiresOn: day(10) }, PDF);
  const note = await c.ok('hr', 'POST', `${at}/documents`, { name: 'Reference', hrOnly: true }, PDF);
  expect((await c.call('hr', 'POST', `${at}/documents`, { name: 'Notes' }, { name: 'a.txt', type: 'text/plain', bytes: Buffer.from('just some plain text here') })).fields).toEqual({ file: 'Upload a PDF, JPG, PNG or WebP file' });
  expect((await c.get('nurse', '/my-hr/details')).documents.map((d) => d.name)).toEqual(['Nursing licence']);
  expect(await c.status('nurse', 'GET', `/hr/documents/${licence.id}`)).toBe(200);
  expect(await c.status('nurse', 'GET', `/hr/documents/${note.id}`)).toBe(404);
  expect(await c.status('lab', 'GET', `/hr/documents/${licence.id}`)).toBe(404);
  expect((await c.get('hr', '/hr')).coming.map((x) => x.text)).toEqual(expect.arrayContaining(['QA nurse: Nursing licence expires', 'QA nurse’s probation ends']));
  await c.ok('hr', 'DELETE', `/hr/documents/${note.id}`);
  await c.ok('hr', 'PUT', '/hr/onboarding-steps', { steps: [{ title: 'Sign the contract' }, { title: 'Read the policies', byEmployee: true }] });
  await c.ok('hr', 'POST', `${at}/onboarding`);
  expect(await c.status('hr', 'POST', `${at}/onboarding`)).toBe(409);
  const [sign, read] = (await c.get('nurse', '/my-hr/details')).onboarding;
  expect(await c.status('nurse', 'PUT', `/hr/onboarding/${sign.id}`, { done: true })).toBe(403);
  await c.ok('nurse', 'PUT', `/hr/onboarding/${read.id}`, { done: true });
  await c.ok('hr', 'PUT', `/hr/onboarding/${sign.id}`, { done: true });
  expect((await c.get('hr', at)).onboarding.every((s) => s.doneAt)).toBe(true);
});

test('recruitment: a candidate is interviewed, then hired through the staff invite, with their record filled in', async () => {
  const { id: dept } = await c.ok('hr', 'POST', '/hr/departments', { name: 'Front desk' });
  const { id: job } = await c.ok('hr', 'POST', '/hr/jobs', { title: 'Receptionist', departmentId: dept, role: 'reception', type: 'part_time', openings: 1 });
  expect((await c.call('hr', 'POST', '/hr/candidates', { job, name: 'Mira Shah' })).fields).toEqual({ email: 'Enter an email address or a phone number' });
  const { id: mira } = await c.ok('hr', 'POST', '/hr/candidates', { job, name: 'Mira Shah', email: 'qa-hr-mira@example.test', mobile: '+91 98450 22222' });
  await c.ok('hr', 'POST', `/hr/candidates/${mira}/file`, {}, PDF);
  await c.ok('hr', 'POST', '/hr/interviews', { candidate: mira, date: day(1), time: '11:00', interviewer: c.ids.reception, place: 'Room 1' });
  expect(await c.told('reception')).toContain('Interview with Mira Shah');
  // The interviewer sees theirs with the CV, and nothing else of recruitment.
  const [talk] = (await c.get('reception', '/my-hr/interviews')).interviews;
  expect(talk).toMatchObject({ candidate: 'Mira Shah', job: 'Receptionist', time: '11:00', hasCv: true });
  expect(await c.status('reception', 'GET', `/hr/candidates/${mira}/file`)).toBe(200);
  expect(await c.status('nurse', 'GET', `/hr/candidates/${mira}/file`)).toBe(404);
  await c.ok('reception', 'POST', `/hr/interviews/${talk.id}/close`, { status: 'done', rating: 4, notes: 'Calm and clear' });
  expect((await c.get('hr', `/hr/jobs?job=${job}`)).candidates[0]).toMatchObject({ stage: 'interview', interviews: [{ rating: 4, notes: 'Calm and clear' }] });
  await c.ok('hr', 'POST', `/hr/candidates/${mira}/stage`, { stage: 'offer' });
  expect((await c.get('hr', `/hr/candidates/${mira}/invite`)).candidate).toMatchObject({ name: 'Mira Shah', email: 'qa-hr-mira@example.test', role: 'reception' });
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 30 WHERE clinic_id = $1', [c.clinicId]);
  const { staff } = await c.ok('hr', 'POST', '/staff', { name: 'Mira Shah', email: 'qa-hr-mira@example.test', role: 'reception', mobile: '+91 98450 22222', mobileCountry: 'IN', candidate: mira });
  const made = await c.get('hr', `/hr/people/${staff.id}`);
  expect(made.person).toMatchObject({ job: 'Receptionist', department: 'Front desk', type: 'part_time', status: 'invited' });
  expect(made.documents.map((d) => [d.name, d.hrOnly])).toEqual([['CV', true]]);
  expect(made.onboarding).toHaveLength(2);
  // Invited until they join, then on probation: the overview, the list and the report agree.
  const probation = async () => [(await c.get('hr', '/hr')).counts.probation, (await c.get('hr', '/hr/people?status=probation')).rows.length, (await c.get('hr', '/hr/reports?kind=employees')).rows.filter((r) => r.status === 'On probation').length];
  const [before] = await probation();
  expect(await probation()).toEqual([before, before, before]);
  await q(`UPDATE clinic_users SET status = 'active' WHERE id = $1`, [staff.id]);
  expect(await probation()).toEqual([before + 1, before + 1, before + 1]);
  await q(`UPDATE clinic_users SET status = 'invited' WHERE id = $1`, [staff.id]);
  expect((await c.get('hr', `/hr/jobs?job=${job}`)).jobs.find((j) => j.id === job)).toMatchObject({ status: 'closed', hired: 1 });
  expect(await c.status('hr', 'DELETE', `/hr/candidates/${mira}`)).toBe(409);
  // HR can't make an owner or a manager's equal.
  expect(await c.status('hr', 'POST', '/staff', { name: 'X', email: 'qa-hr-x@example.test', role: 'owner', mobile: '+91 98450 22223', mobileCountry: 'IN' })).toBeGreaterThanOrEqual(400);
});

test('performance: goals, feedback, and a review from the person’s own words to read', async () => {
  await c.ok('hr', 'POST', '/hr/goals', { person: c.ids.nurse, title: 'Finish first aid training', dueOn: day(30) });
  const page = await c.get('nurse', '/my-hr/performance');
  expect(page.goals).toHaveLength(1);
  await c.ok('nurse', 'POST', `/hr/goals/${page.goals[0].id}/progress`, { progress: 100 });
  expect((await c.get('nurse', '/my-hr/performance')).goals[0]).toMatchObject({ status: 'done', progress: 100 });
  expect(await c.told('hr')).toContain('QA nurse reached a goal');
  await c.ok('hr', 'POST', '/hr/feedback', { person: c.ids.nurse, body: 'Great with children' });
  await c.ok('hr', 'POST', '/hr/feedback', { person: c.ids.nurse, body: 'Watch lateness', hrOnly: true });
  expect((await c.get('nurse', '/my-hr/performance')).feedback.map((f) => f.body)).toEqual(['Great with children']);
  // "HR only" about someone in HR isn't shown to them either.
  await c.ok('owner', 'POST', '/hr/feedback', { person: c.ids.hr, body: 'Between us', hrOnly: true });
  expect((await c.get('hr', '/hr/performance')).feedback.map((f) => f.body).sort()).toEqual(['Great with children', 'Watch lateness']);
  expect((await c.get('owner', '/hr/performance')).feedback).toHaveLength(3);
  expect(await c.status('hr', 'POST', '/hr/feedback', { person: c.ids.hr, body: 'I am great' })).toBe(403);
  expect((await c.call('hr', 'POST', '/hr/reviews', { person: c.ids.nurse, reviewer: c.ids.nurse, period: '2026' })).fields).toEqual({ reviewer: 'Choose someone else: nobody reviews themselves' });
  await c.ok('hr', 'POST', '/hr/reviews', { person: c.ids.nurse, reviewer: c.ids.doctor, period: 'July to December' });
  const mine = async (who) => (await c.get(who, '/my-hr/performance')).reviews[0];
  const { id } = await mine('nurse');
  await c.ok('nurse', 'POST', `/hr/reviews/${id}/own-words`, { ownWords: 'I trained two juniors' });
  await c.ok('doctor', 'POST', `/hr/reviews/${id}/review`, { ratings: { quality: 5, teamwork: 4 }, strengths: 'Careful work', share: false });
  expect(await mine('nurse')).toMatchObject({ strengths: '', score: null });
  expect(await c.status('lab', 'POST', `/hr/reviews/${id}/review`, { ratings: { quality: 1 }, strengths: 'x', share: true })).toBe(403);
  await c.ok('doctor', 'POST', `/hr/reviews/${id}/review`, { ratings: { quality: 5, teamwork: 4 }, strengths: 'Careful work', share: true });
  expect(await mine('nurse')).toMatchObject({ strengths: 'Careful work', score: 4.5, status: 'shared' });
  await c.ok('nurse', 'POST', `/hr/reviews/${id}/close`, { answer: 'Thank you' });
  expect((await c.get('hr', `/hr/performance?person=${c.ids.nurse}`)).reviews[0]).toMatchObject({ status: 'closed', answer: 'Thank you' });
  expect(await c.status('hr', 'DELETE', `/hr/reviews/${id}`)).toBe(409);
});

test('announcements reach the role they are for; a policy is confirmed, and HR sees who has', async () => {
  expect(await c.status('nurse', 'POST', '/hr/notices', { kind: 'notice', title: 'x', body: 'y' })).toBe(403);
  const { id } = await c.ok('hr', 'POST', '/hr/notices', { kind: 'policy', title: 'Hand washing', body: 'Before every patient.', role: 'nurse', confirm: true }, PDF);
  expect(await c.told('nurse')).toContain('Hand washing');
  expect(await c.told('lab')).not.toContain('Hand washing');
  expect((await c.get('lab', '/hr/notices')).notices).toEqual([]);
  expect(await c.status('lab', 'GET', `/hr/notices/${id}/file`)).toBe(404);
  expect(await c.status('nurse', 'GET', `/hr/notices/${id}/file`)).toBe(200);
  await c.ok('nurse', 'POST', `/hr/notices/${id}/read`, {});
  expect((await c.get('nurse', '/my-hr')).notices).toBe(1);
  await c.ok('nurse', 'POST', `/hr/notices/${id}/read`, { confirm: true });
  expect((await c.get('nurse', '/my-hr')).notices).toBe(0);
  expect((await c.get('hr', '/hr/notices')).notices[0]).toMatchObject({ audience: 1, seen: 1 });
  expect((await c.get('hr', `/hr/notices/${id}/readers`)).people).toMatchObject([{ name: 'QA nurse', confirmedAt: expect.any(String) }]);
  await c.ok('hr', 'DELETE', `/hr/notices/${id}`);
  expect((await c.get('nurse', '/hr/notices')).notices).toEqual([]);
});
