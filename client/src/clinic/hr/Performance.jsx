// Performance: reviews, goals and feedback, for everyone (HR portal) or my own, with the reviews I write.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { Checkbox, ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable, Seg, Tiles, Toolbar } from '../pageKit.jsx';
import { Facts, PageHead, Said, shortDay, useAct, useFilter, useWhen } from '../ops/opsKit.jsx';
import { Confirm, FormModal, HrGate, nameOptions, useFields } from './hrKit.jsx';

const REVIEW_TONE = { own: 'warn', review: 'info', shared: 'info', closed: 'ok' };
const others = (page) => nameOptions(page.people.filter((p) => !p.me));

/** One review: the part that is mine to write now, or all of it to read. */
function ReviewDialog({ review: r, page, onClose, onDone, onRemove }) {
  const act = useAct();
  const f = useFields({ ownWords: '', strengths: r.strengths, improve: r.improve, answer: '' }, act);
  const [ratings, setRatings] = useState(r.ratings);
  const send = async (path, body, message) => { if (await act.run(path, `/hr/reviews/${r.id}/${path}`, body)) onDone(message); };
  const title = `${r.me ? 'My review' : `${r.person}’s review`}, ${r.period}`;
  if (r.can.ownWords) {
    return (
      <FormModal title={title} act={act} button="Send" onSubmit={() => send('own-words', f.v, 'Sent to your reviewer.')} onClose={onClose}>
        {f.area('ownWords', 'How did your work go?', { rows: 6, maxLength: 2000, hint: `${r.reviewer ?? 'Your reviewer'} reads this before writing the review.` })}
      </FormModal>
    );
  }
  if (r.can.review) {
    const save = (share) => send('review', { ratings, strengths: f.v.strengths, improve: f.v.improve, share }, share ? `Shared with ${r.person}.` : 'Saved. Only you see it until you share it.');
    return (
      <Modal title={title} wide onClose={onClose} actions={<><button type="button" className="btn" disabled={!!act.busy} onClick={() => save(false)}>Save for later</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={() => save(true)}>Share with {r.person}</button></>}>
        {r.ownWords ? <Facts rows={[['In their words', r.ownWords]]} /> : r.status === 'own' && <p className="muted">{r.person} hasn’t written their own part yet.</p>}
        <div className="hr-rate mt-12">
          {page.areas.map((a) => (
            <label key={a.key}><span>{a.label}</span>
              <select className="input" value={ratings[a.key] ?? ''} onChange={(e) => { setRatings({ ...ratings, [a.key]: e.target.value ? Number(e.target.value) : undefined }); act.clear('ratings'); }}>
                <option value="">Not rated</option>{page.scores.slice(1).map((s, i) => <option key={s} value={i + 1}>{i + 1} · {s}</option>)}
              </select>
            </label>
          ))}
        </div>
        {act.errors.ratings && <p className="error">{act.errors.ratings}</p>}
        <div className="grid mt-12">{f.area('strengths', 'What went well', { maxLength: 2000 })}{f.area('improve', 'What to work on (optional)', { maxLength: 2000 })}</div>
        <ErrorBox error={act.failure} />
      </Modal>
    );
  }
  return (
    <Modal title={title} wide onClose={onClose} actions={(
      <>
        {r.can.remove && onRemove && <button type="button" className="btn" onClick={() => onRemove(r)}>Remove</button>}
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {r.can.close && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => send('close', f.v, 'Done. Thank you.')}>I have read it</button>}
      </>
    )}>
      <Facts rows={[
        ['Reviewer', r.reviewer], ['Due', shortDay(r.dueOn)], ['Status', r.statusLabel], [r.me ? 'My words' : 'In their words', r.ownWords],
        ...page.areas.filter((a) => r.ratings[a.key]).map((a) => [a.label, `${r.ratings[a.key]} of 5 · ${page.scores[r.ratings[a.key]]}`]),
        ['Overall', r.score && <b key="s">{r.score} of 5</b>], ['What went well', r.strengths], ['What to work on', r.improve], [r.me ? 'My answer' : 'Their answer', r.answer],
      ]} />
      {r.can.close && <div className="mt-12">{f.area('answer', 'Your answer (optional)', { maxLength: 1000 })}</div>}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

function StartReview({ page, person, onClose, onDone }) {
  const act = useAct();
  const lead = (id) => page.people.find((p) => p.id === id)?.reportsTo ?? '';
  const f = useFields({ person, reviewer: lead(person), period: '', dueOn: '', ownWords: true }, act);
  return (
    <FormModal title="Start a review" act={act} button="Start" onClose={onClose} onSubmit={async () => { if (await act.run('start', '/hr/reviews', f.v)) onDone('Review started.'); }}>
      <div className="form-grid">
        {f.select('person', 'Who', others(page), { empty: 'Choose…', onChange: (e) => { const id = e.target.value; f.setV((v) => ({ ...v, person: id, reviewer: lead(id) || v.reviewer })); act.clear('person'); } })}
        {f.select('reviewer', 'Reviewed by', nameOptions(page.people), { empty: 'Choose…' })}
        {f.input('period', 'What it covers', { maxLength: 60, placeholder: 'e.g. July to December 2026' })}
        {f.input('dueOn', 'Due (optional)', { type: 'date', min: page.today })}
      </div>
      <div className="mt-12"><Checkbox checked={f.v.ownWords} onChange={(v) => f.set('ownWords', v)} title="They write about their own work first" /></div>
    </FormModal>
  );
}
function GoalDialog({ page, goal, person, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ person: goal?.personId ?? person, title: goal?.title ?? '', details: goal?.details ?? '', dueOn: goal?.dueOn ?? '', status: goal?.status ?? 'open' }, act);
  return (
    <FormModal title={goal ? `Goal of ${goal.person}` : 'Add a goal'} act={act} button="Save" onClose={onClose} onSubmit={async () => { if (await act.run('goal', goal ? `/hr/goals/${goal.id}` : '/hr/goals', f.v, { method: goal ? 'PUT' : 'POST' })) onDone('Goal saved.'); }}>
      <div className="form-grid">
        {!goal && f.select('person', 'Who', others(page), { empty: 'Choose…' })}
        {f.input('dueOn', 'By (optional)', { type: 'date' })}
        {goal && f.select('status', 'Status', [['open', 'Open'], ['done', 'Reached'], ['dropped', 'Dropped']])}
        {f.input('title', 'Goal', { maxLength: 120, className: 'full' })}
        {f.area('details', 'Details (optional)', { maxLength: 500, className: 'full' })}
      </div>
    </FormModal>
  );
}
function FeedbackDialog({ page, person, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ person, body: '', hrOnly: false }, act);
  return (
    <FormModal title="Give feedback" act={act} button="Send" onClose={onClose} onSubmit={async () => { if (await act.run('fb', '/hr/feedback', f.v)) onDone('Feedback saved.'); }}>
      <div className="grid">{f.select('person', 'Who', others(page), { empty: 'Choose…' })}{f.area('body', 'Feedback', { maxLength: 1000, rows: 4 })}
        <Checkbox checked={f.v.hrOnly} onChange={(v) => f.set('hrOnly', v)} title="Only for HR" desc="The person doesn’t see it." /></div>
    </FormModal>
  );
}
function ProgressDialog({ goal, onClose, onDone }) {
  const act = useAct();
  const [n, setN] = useState(goal.progress);
  return (
    <FormModal title={goal.title} act={act} button="Save" onClose={onClose} onSubmit={async () => { if (await act.run('p', `/hr/goals/${goal.id}/progress`, { progress: n })) onDone(n === 100 ? 'Goal reached.' : 'Progress saved.'); }}>
      <Field label={`${n}% done`} htmlFor="gl-p" error={act.errors.progress}><input id="gl-p" type="range" min={0} max={100} step={5} value={n} onChange={(e) => setN(Number(e.target.value))} /></Field>
    </FormModal>
  );
}

// ---------------------------------------------------------------- the lists
const Due = ({ day, late }) => <>{shortDay(day)}{late && <span className="badge danger ml-6">Overdue</span>}</>;
const late = (x, today, open) => open && !!x.dueOn && x.dueOn < today;
const lateReview = (r, today) => late(r, today, ['own', 'review'].includes(r.status));
const lateGoal = (g, today) => late(g, today, g.status === 'open');
const Meter = ({ of, text }) => <span className="pk-rate"><span className="plan-bar" aria-hidden="true"><span style={{ width: `${of}%` }} /></span>{text}</span>;

/** `one`: all of one person, so their name isn't repeated. */
function Reviews({ rows, mine, one, today, onOpen }) {
  if (!rows.length) return <Empty icon="clipboard">No reviews yet.</Empty>;
  return (
    <ListTable>
      <thead><tr><th>Review</th><th>Reviewed by</th><th>Due</th><th>Overall</th><th>Status</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td><button type="button" className="tk-title" onClick={() => onOpen(r)}>{one ? r.period : mine && r.me ? 'My review' : r.person}</button>{!one && <span className="muted small block">{r.period}</span>}</td>
            <td>{r.reviewer}</td><td><Due day={r.dueOn} late={lateReview(r, today)} /></td><td>{r.score && <Meter of={r.score * 20} text={`${r.score} of 5`} />}</td>
            <td>{r.can.ownWords || r.can.review || r.can.close ? <button type="button" className="btn sm primary" onClick={() => onOpen(r)}>{r.can.close ? 'Read' : 'Write'}<span className="sr-only"> {r.me ? 'my review' : `${r.person}’s review`}</span></button> : <span className={`badge ${REVIEW_TONE[r.status]}`}>{r.statusLabel}</span>}</td>
          </tr>
        ))}
      </tbody>
    </ListTable>
  );
}
function Goals({ rows, mine, one, today, onEdit, onProgress }) {
  if (!rows.length) return <Empty icon="activity">No goals yet.</Empty>;
  return (
    <ListTable>
      <thead><tr><th>Goal</th>{!one && <th>Name</th>}<th>By</th><th>Progress</th><th><span className="sr-only">Change</span></th></tr></thead>
      <tbody>
        {rows.map((g) => (
          <tr key={g.id}>
            <td><b>{g.title}</b>{g.details && <span className="muted small block">{g.details}</span>}</td>{!one && <td>{g.person}</td>}<td><Due day={g.dueOn} late={lateGoal(g, today)} /></td>
            <td>{g.status === 'open' ? <Meter of={g.progress} text={`${g.progress}%`} /> : <span className={`badge ${g.status === 'done' ? 'ok' : 'muted'}`}>{g.status === 'done' ? 'Reached' : 'Dropped'}</span>}</td>
            <td><span className="at-decide">{g.can.progress && <button type="button" className="btn sm" onClick={() => onProgress(g)} aria-label={`Update ${g.title}`}>Update</button>}{!mine && g.can.edit && <button type="button" className="btn sm" onClick={() => onEdit(g)} aria-label={`Edit ${g.title}`}>Edit</button>}</span></td>
          </tr>
        ))}
      </tbody>
    </ListTable>
  );
}
function Feedback({ rows, one }) {
  const when = useWhen();
  if (!rows.length) return <Empty icon="message">No feedback yet.</Empty>;
  return <ul className="hr-rows pad">{rows.map((f) => <li key={f.id}>{!one && <b>{f.person}</b>}<p className="hr-text">{f.body}</p><span className="muted small">{f.from ?? 'Former staff'} · {when(f.at)}{f.hrOnly && ' · only for HR'}</span></li>)}</ul>;
}

function useDialogs(page, reload) {
  const [d, setD] = useState(null);
  const act = useAct();
  const done = async (m) => { setD(null); await reload({ background: true }); act.setNotice(m); };
  const close = () => setD(null);
  const el = page && d && ({
    review: () => <ReviewDialog review={d.item} page={page} onClose={close} onDone={done} onRemove={(r) => setD({ kind: 'remove', item: r })} />,
    start: () => <StartReview page={page} person={d.person} onClose={close} onDone={done} />, goal: () => <GoalDialog page={page} goal={d.item} person={d.person} onClose={close} onDone={done} />,
    feedback: () => <FeedbackDialog page={page} person={d.person} onClose={close} onDone={done} />, progress: () => <ProgressDialog goal={d.item} onClose={close} onDone={done} />,
    remove: () => <Confirm title="Remove this review?" text={`${d.item.person}, ${d.item.period}. What was written so far is deleted.`} button="Remove" act={act} onClose={close} onYes={async () => { if (await act.run('del', `/hr/reviews/${d.item.id}`, undefined, { method: 'DELETE' })) done('Review removed.'); }} />,
  })[d.kind]();
  return { open: (kind, item = null, person = '') => { act.setNotice(null); setD({ kind, item, person }); }, el, act };
}

export default function HrPerformance() {
  return <HrGate need={['hr.reviews']}><Everyone /></HrGate>;
}
const ADD = { reviews: ['start', 'Start a review'], goals: ['goal', 'Add a goal'], feedback: ['feedback', 'Give feedback'] };
function Everyone() {
  const [tab, setTab] = useFilter('tab', 'reviews');
  const [person, setPerson] = useFilter('person', '');
  const { data, error, reload } = useClinicData(`/hr/performance?person=${person}`);
  const d = useDialogs(data, reload);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const key = ADD[tab] ? tab : 'reviews';
  const scores = data.reviews.filter((r) => r.score && ['shared', 'closed'].includes(r.status));
  const goals = data.goals.filter((g) => g.status !== 'dropped');
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Performance"><button type="button" className="btn primary" onClick={() => d.open(ADD[key][0], null, person)}><Icon name="plus" size={15} /> {ADD[key][1]}</button></PageHead>
      <Said act={d.act} />
      <Tiles items={[
        { label: 'Reviews under way', value: data.reviews.filter((r) => ['own', 'review'].includes(r.status)).length, icon: 'clipboard' },
        { label: 'Overdue', value: data.reviews.filter((r) => lateReview(r, data.today)).length + data.goals.filter((g) => lateGoal(g, data.today)).length, sub: 'reviews and goals', icon: 'clock', tone: 'amber' },
        { label: 'Average rating', value: scores.length ? `${(scores.reduce((n, r) => n + r.score, 0) / scores.length).toFixed(1)} of 5` : '–', sub: scores.length > 0 && `from ${scores.length} ${scores.length === 1 ? 'review' : 'reviews'}`, icon: 'activity', tone: 'violet' },
        { label: 'Goals reached', value: `${goals.filter((g) => g.status === 'done').length} of ${goals.length}`, icon: 'check', tone: 'teal' },
      ]} />
      <Toolbar>
        <Seg label="Performance" options={[['reviews', 'Reviews'], ['goals', 'Goals'], ['feedback', 'Feedback']]} value={key} onChange={setTab} />
        <select className="input op-sel" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}><option value="">Everyone</option>{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </Toolbar>
      <section className="card pk-list" aria-label={key}>
        {key === 'reviews' ? <Reviews rows={data.reviews} today={data.today} onOpen={(r) => d.open('review', r)} /> : key === 'goals' ? <Goals rows={data.goals} today={data.today} onEdit={(g) => d.open('goal', g)} onProgress={(g) => d.open('progress', g)} /> : <Feedback rows={data.feedback} />}
      </section>
      {d.el}
    </div>
  );
}

export const MyPerformance = () => <OnePerson path="/my-hr/performance" mine />;
/** On an employee's record. */
export const PersonPerformance = ({ id }) => <OnePerson path={`/hr/performance?person=${id}`} id={id} />;
function OnePerson({ path, mine = false, id = '' }) {
  const { data, error, reload } = useClinicData(path);
  const d = useDialogs(data, reload);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const mayAdd = !mine && data.people.some((p) => p.id === id);
  const card = (el, icon, title, kind, body) => (
    <section className="card desk-card" aria-labelledby={el}>
      <CardHead id={el} icon={icon} title={title}>{mayAdd && <button type="button" className="btn sm" onClick={() => d.open(ADD[kind][0], null, id)}><Icon name="plus" size={14} /> {ADD[kind][1]}</button>}</CardHead>
      {body}
    </section>
  );
  return (
    <>
      <Said act={d.act} />
      <div className="hr-stack">
        {card('mp-r', 'clipboard', 'Reviews', 'reviews', <Reviews mine={mine} one={!mine} today={data.today} rows={data.reviews} onOpen={(r) => d.open('review', r)} />)}
        {card('mp-g', 'activity', mine ? 'My goals' : 'Goals', 'goals', <Goals mine={mine} one today={data.today} rows={data.goals} onEdit={(g) => d.open('goal', g)} onProgress={(g) => d.open('progress', g)} />)}
        {card('mp-f', 'message', 'Feedback', 'feedback', <Feedback one rows={data.feedback} />)}
      </div>
      {d.el}
    </>
  );
}
