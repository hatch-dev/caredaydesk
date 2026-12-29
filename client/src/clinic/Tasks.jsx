// Tasks given to staff, one person each: mine, those I gave, and (for whoever may give tasks to anyone) all of them.
// A task opens in a dialog with its next step and its history; ?task=<id> opens one from a notification.
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Modal } from '../components/ui.jsx';
import { FieldError } from './visit/visitKit.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { Empty, SearchBox, Seg, Toolbar } from './pageKit.jsx';
import TaskForm from './TaskForm.jsx';
import { Ask, Facts, PageHead, Said, shortDay, useAct, useFileUrl, useFilter, useWhen } from './ops/opsKit.jsx';
import { onNotesChanged } from './notesSignal.js';

const TONE = { open: 'muted', in_progress: 'info', to_check: 'warn', done: 'ok', not_done: 'danger', missed: 'danger', cancelled: 'muted' };
const TAB = { mine: 'My tasks', given: 'Given by me', all: 'All tasks' };
const NOTHING = {
  open: { mine: 'You have no open tasks.', given: 'None of the tasks you gave are open.', all: 'No open tasks.' },
  overdue: 'Nothing is overdue.', closed: 'No closed tasks yet.', repeats: 'No repeating tasks. Choose “Repeat” when you give a task.',
};
const dueText = (t) => `${shortDay(t.dueDate)}${t.dueTime ? `, ${t.dueTime}` : ''}`;

function Badges({ t }) {
  return (
    <>
      <span className={`badge ${TONE[t.status]}`}>{t.statusLabel}</span>
      {t.overdue && <span className="badge danger">Overdue</span>}
      {t.high && <span className="badge warn">High priority</span>}
    </>
  );
}

const ASK = {
  done: { title: 'Mark as done?', label: 'Note', optional: true, button: 'Done', message: (t) => (t.needsCheck ? `Done. ${t.by.name} will check it.` : 'Done.') },
  cant: { title: 'You can’t do this task?', text: 'It goes back to the person who gave it.', label: 'Why', options: ['Not enough time', 'Something is missing', 'Not my job'], button: 'Tell them', message: (t) => `${t.by.name} is told.` },
  'send-back': { title: 'Send the task back?', text: 'The person starts on it again.', label: 'What still needs doing', button: 'Send back', message: (t) => `Sent back to ${t.to.name}.` },
  cancel: { title: 'Cancel this task?', label: 'Reason', optional: true, button: 'Cancel task', danger: true, message: () => 'The task is cancelled.' },
};

/** Photos and files the person adds as proof. */
function Files({ t, files, act }) {
  const url = useFileUrl();
  const input = useRef(null);
  const base = `/tasks/${t.id}/files`;
  if (!files.length && !t.can.attach) return null;
  const add = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    await act.run('upload', base, null, { form });
    if (input.current) input.current.value = '';
  };
  return (
    <section className="tk-files" aria-labelledby="tk-files-title">
      <div className="tk-files-head">
        <h3 id="tk-files-title" className="tk-h3">Photos and files</h3>
        {t.can.attach && (
          <label className="btn sm">{act.busy === 'upload' ? 'Uploading…' : 'Add'}
            <input ref={input} type="file" className="sr-only" aria-label="Add a photo or file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={!!act.busy} onChange={(e) => add(e.target.files?.[0])} />
          </label>
        )}
      </div>
      {t.needsFile && t.can.attach && !files.some((x) => x.mine) && <p className="muted small">Add a photo or file before you mark it as done.</p>}
      <FieldError error={act.errors.file} />
      <ul className="tk-file-list">
        {files.map((x) => (
          <li key={x.id}>
            <a href={url(`${base}/${x.id}`)} target="_blank" rel="noopener">{x.name}</a>
            {!x.mine && <span className="muted small">{x.by}</span>}
            {x.canRemove && <button type="button" className="btn sm ghost danger" disabled={!!act.busy} onClick={() => act.run('rm', `${base}/${x.id}`, {}, { method: 'DELETE' })}>Remove</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One task: what it is, its next step, and everything that happened to it. */
function TaskView({ id, onClose, onEdit, onDone, onSeen }) {
  const { api, to } = useClinic();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/tasks/${id}`);
  const [ask, setAsk] = useState(null);
  const act = useAct(() => reload({ background: true }));
  const t = data?.task;
  useEffect(() => { if (t?.id && t.to.me) onSeen(); }, [t?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Modal title="Task" onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}><ErrorBox error={error} /></Modal>;
  if (!t) return <Modal title="Task" onClose={onClose}><Loading /></Modal>;
  if (ask) {
    const { message, ...a } = ASK[ask];
    return <Ask {...a} field="note" onClose={() => setAsk(null)} onSend={async (note) => { await api(`/tasks/${t.id}/act`, { method: 'POST', body: { action: ask, note } }); onDone(message(t)); }} />;
  }
  const step = async (action, message) => { if (await act.run(action, `/tasks/${t.id}/act`, { action })) { if (message) onDone(message); else onSeen(); } };
  const waitsForFile = t.needsFile && !data.files.some((x) => x.mine);
  const { can } = t;
  return (
    <Modal wide title={t.title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {can.cancel && <button type="button" className="btn ghost danger" onClick={() => setAsk('cancel')}>Cancel task</button>}
        {can.edit && <button type="button" className={`btn${t.status === 'not_done' ? ' primary' : ''}`} onClick={() => onEdit(t)}>{t.status === 'not_done' || t.to.left ? 'Give it again' : 'Change'}</button>}
        {can.cant && <button type="button" className="btn" onClick={() => setAsk('cant')}>Can’t do it</button>}
        {can.start && <button type="button" className="btn" disabled={!!act.busy} onClick={() => step('start')}>Start</button>}
        {can.finish && <button type="button" className="btn primary" disabled={waitsForFile} onClick={() => setAsk('done')}>Done</button>}
        {can.sendBack && <button type="button" className="btn" onClick={() => setAsk('send-back')}>Send back</button>}
        {can.check && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => step('accept', 'Accepted.')}>Accept</button>}
      </>
    )}>
      <div className="op-badges"><Badges t={t} /></div>
      {t.sentBack && <p className="alert warn mt-12"><span><b>Sent back:</b> {t.sentBack}</span></p>}
      {t.status === 'not_done' && <p className="alert error mt-12"><span><b>Couldn’t do it:</b> {t.note}</span></p>}
      {t.instructions && <p className="op-comment">{t.instructions}</p>}
      <div className="mt-12">
        <Facts rows={[
          ['Due', dueText(t)], ['Repeats', t.repeats], ['For', t.to.me ? 'You' : t.to.left ? [t.to.name, 'No longer works here'] : t.to.name], ['Given by', [t.by.me ? 'You' : t.by.name, when(t.givenAt)]],
          ['Patient', t.patient && [<Link key="p" to={to(`patients/${t.patient.id}`)}>{t.patient.name}</Link>, t.patient.patientNo]],
          ['Seen', !t.to.me && (t.seenAt ? when(t.seenAt) : 'Not yet')], ['Note', t.status !== 'not_done' && t.note], ['Check', t.needsCheck && !t.checkedAt && 'Checked when it’s done'], ['Proof', t.needsFile && 'A photo or file is asked for'],
        ]} />
      </div>
      <Files t={t} files={data.files} act={act} />
      <h3 className="tk-h3">History</h3>
      <ol className="tk-history" aria-label="History">
        {data.history.map((h) => <li key={h.id}><b>{h.label}</b>{h.text && `${h.label === 'Given' ? '' : ':'} ${h.text}`}<span className="muted small block">{h.who} · {when(h.at)}</span></li>)}
      </ol>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

/** The repeating tasks this person gave, or all of them: to change from the next one on, or to stop. */
function Repeats({ list, onEdit, onStop, busy }) {
  return (
    <section className="card rec-card" aria-label="Repeating tasks">
      <ul className="rec-rows tk-rows">
        {list.map((r) => (
          <li key={r.id}>
            <div className="op-ref">
              <b className="tk-name">{r.title}</b>
              <span className="muted small">{[`${r.text}${r.dueTime ? `, ${r.dueTime}` : ''}`, `for ${r.to.me ? 'you' : r.to.name}`, !r.by.me && `from ${r.by.name}`, r.patient?.name].filter(Boolean).join(' · ')}</span>
            </div>
            {r.canChange && (
              <span className="op-badges">
                <button type="button" className="btn sm" onClick={() => onEdit(r)}>Change</button>
                <button type="button" className="btn sm ghost danger" disabled={!!busy} onClick={() => window.confirm(`Stop repeating “${r.title}”? The one that is there now stays.`) && onStop(r)}>Stop</button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Tasks() {
  const [tab, setTab] = useFilter('tab', 'mine');
  const [show, setShow] = useFilter('show', 'open');
  const [person, setPerson] = useFilter('person', '');
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(null); // {} for a new one, { task } or { rule } to change one
  const act = useAct();
  useEffect(() => { const t = setTimeout(() => setSearch(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const { data, error, reload } = useClinicData(`/tasks?${new URLSearchParams({ tab, show, person, q: search })}`);
  useEffect(() => onNotesChanged(() => reload({ background: true })), [reload]);
  const open = params.get('task');
  const setOpen = (id) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('task', id); else n.delete('task'); return n; }, { replace: true });
  const changeTab = (k) => setParams((p) => { const n = new URLSearchParams(p); if (k === 'mine') { n.delete('tab'); if (n.get('show') === 'repeats') n.delete('show'); } else n.set('tab', k); n.delete('person'); return n; }, { replace: true });
  const done = async (m) => { setForm(null); setOpen(null); await reload(); act.setNotice(m); };
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const stop = async (r) => { if (await act.run('stop', `/tasks/repeats/${r.id}/stop`)) await done(`“${r.title}” no longer repeats.`); };
  const nothing = search || person ? 'No tasks match.' : NOTHING[show]?.[data.tab] ?? NOTHING[show];
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Tasks" sub="One person is responsible for each task.">
        {data.canGive && <button type="button" className="btn primary" onClick={() => { act.setNotice(null); setForm({}); }}>+ Give a task</button>}
      </PageHead>
      <Said act={act} />
      <Toolbar>
        {data.tabs.length > 1 && <Seg label="Whose tasks" options={data.tabs.map((x) => [x.key, TAB[x.key], x.count])} value={data.tab} onChange={changeTab} />}
        <Seg label="Show" options={[['open', 'Open'], ['overdue', 'Overdue', data.counts.overdue], ['closed', 'Closed'], ...(data.tab !== 'mine' ? [['repeats', 'Repeating']] : [])]} value={data.show} onChange={setShow} />
        {data.people.length > 1 && (
          <select className="input tk-person" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        {data.tab !== 'mine' && <SearchBox label="Search tasks" placeholder="Search tasks" value={q} onChange={setQ} />}
      </Toolbar>
      {data.repeats?.length > 0 ? <Repeats list={data.repeats} busy={act.busy} onStop={stop} onEdit={(rule) => { act.setNotice(null); setForm({ rule }); }} /> : !data.tasks.length ? <section className="card pk-list"><Empty icon="listChecks">{nothing}</Empty></section> : (
        <section className="card rec-card" aria-label={TAB[data.tab]}>
          <ul className="rec-rows tk-rows">
            {data.tasks.map((t) => (
              <li key={t.id}>
                <div className="op-ref">
                  <button type="button" className="tk-title" onClick={() => { act.setNotice(null); setOpen(t.id); }}>{t.title}</button>
                  <span className="muted small">{[`Due ${dueText(t)}`, data.tab === 'mine' ? `from ${t.by.name}` : `for ${t.to.me ? 'you' : t.to.name}`, data.tab === 'all' && !t.by.me && `from ${t.by.name}`, t.patient?.name, t.repeats && 'repeats'].filter(Boolean).join(' · ')}</span>
                  {t.status === 'not_done' && <span className="small"><b>Why:</b> {t.note}</span>}
                  {t.sentBack && <span className="small"><b>Sent back:</b> {t.sentBack}</span>}
                </div>
                <span className="op-badges"><Badges t={t} />{data.tab !== 'mine' && t.status === 'open' && !t.to.me && <span className="muted small">{t.seenAt ? 'Seen' : 'Not seen yet'}</span>}</span>
              </li>
            ))}
          </ul>
          {data.more && <p className="muted small mt-12">Only the first 200 are shown. Search or filter to find others.</p>}
        </section>
      )}
      {open && !form && <TaskView key={open} id={open} onClose={() => setOpen(null)} onEdit={(task) => setForm({ task })} onDone={done} onSeen={() => reload({ background: true })} />}
      {form && <TaskForm task={form.task} rule={form.rule} onClose={() => setForm(null)} onDone={done} />}
    </div>
  );
}
