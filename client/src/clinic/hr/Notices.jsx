// Announcements: everyone reads what is for them and confirms a policy; whoever posts also adds them, sees who has
// read each, and removes them (HR portal).
import { useEffect, useRef, useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { Checkbox, ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty } from '../pageKit.jsx';
import { dayText } from '../attendanceKit.jsx';
import { PageHead, Said, useAct, useFileUrl, useWhen } from '../ops/opsKit.jsx';
import { Confirm, DayLeaf, FormModal, HrGate, nameOptions, useFields } from './hrKit.jsx';

const TONE = { notice: 'info', policy: 'warn', holiday: 'ok', news: 'muted' };
const LOOK = { notice: ['bell', 'blue'], policy: ['clipboardCheck', 'amber'], holiday: ['calendar', 'teal'], news: ['message', 'violet'] };

function PostDialog({ data, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ kind: 'notice', title: '', body: '', role: '', departmentId: '', confirm: false, file: null }, act);
  const save = async () => {
    const form = new FormData();
    for (const k of ['kind', 'title', 'body', 'role', 'departmentId', 'confirm']) form.append(k, f.v[k]);
    if (f.v.file) form.append('file', f.v.file);
    if (await act.run('post', '/hr/notices', null, { form })) onDone('Posted.');
  };
  return (
    <FormModal title="New announcement" wide act={act} button="Post" onSubmit={save} onClose={onClose}>
      <div className="form-grid">
        {f.select('kind', 'Type', nameOptions(data.kinds))}{f.input('title', 'Title', { maxLength: 120 })}
        {f.area('body', 'Text', { rows: 6, maxLength: 5000, className: 'full' })}
        {f.select('role', 'Role', nameOptions(data.roles), { empty: 'Everyone' })}{f.select('departmentId', 'Department', nameOptions(data.departments), { empty: 'All' })}
        {f.file('file', 'File (optional)', { hint: 'PDF or photo' })}
      </div>
      <div className="mt-12"><Checkbox checked={f.v.confirm} onChange={(v) => f.set('confirm', v)} title="Ask everyone to confirm they have read it" /></div>
    </FormModal>
  );
}
function Readers({ notice, onClose }) {
  const { data, error } = useClinicData(`/hr/notices/${notice.id}/readers`);
  const when = useWhen();
  return (
    <Modal title={`Who has read “${notice.title}”`} onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && <ul className="hr-rows">{data.people.map((p) => <li key={p.name} className="hr-row"><span>{p.name}</span><span className={p.confirmedAt || (p.readAt && !data.confirm) ? 'small' : 'muted small'}>{p.confirmedAt ? `Confirmed ${when(p.confirmedAt)}` : p.readAt ? `Read ${when(p.readAt)}` : 'Not yet'}</span></li>)}</ul>}
    </Modal>
  );
}

/** `manage`: with the tools of whoever posts. */
function List({ manage = false, adding = false, onClose }) {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData('/hr/notices');
  const url = useFileUrl();
  const when = useWhen();
  const act = useAct();
  const [d, setD] = useState(null);
  const told = useRef(new Set());
  // Seen on the page: read. A policy is still to be confirmed.
  useEffect(() => {
    for (const n of data?.notices ?? []) if (n.fresh && !told.current.has(n.id)) { told.current.add(n.id); api(`/hr/notices/${n.id}/read`, { method: 'POST', body: {} }).catch(() => {}); }
  }, [data, api]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const done = async (m) => { setD(null); onClose?.(); await reload({ background: true }); if (m) act.setNotice(m); };
  return (
    <>
      <Said act={act} />
      {data.holidays.length > 0 && (
        <section className="card desk-card mb-16" aria-labelledby="hol-title">
          <CardHead id="hol-title" icon="calendar" tone="teal" title="Coming holidays" />
          <ul className="hr-chips">{data.holidays.map((h) => <li key={h.date}><DayLeaf day={h.date} /><span><b>{h.name}</b><span className="muted small block">{h.from ? `Open ${h.from}–${h.to}` : dayText(h.date)}</span></span></li>)}</ul>
        </section>
      )}
      {data.notices.length === 0 ? <section className="card"><Empty icon="bell">No announcements yet.</Empty></section> : (
        <div className="hr-stack">
          {data.notices.map((n) => (
            <article key={n.id} className="card hr-notice" aria-label={n.title}>
              <header><span className={`side-ic ${LOOK[n.kind]?.[1] ?? 'blue'}`} aria-hidden="true"><Icon name={LOOK[n.kind]?.[0] ?? 'bell'} size={16} /></span><h2>{n.title}</h2><span className={`badge ${TONE[n.kind]}`}>{n.kindLabel}</span>{n.fresh && <span className="badge info">New</span>}</header>
              <p className="hr-text">{n.body}</p>
              {n.file && <p><a href={url(`/hr/notices/${n.id}/file`)} target="_blank" rel="noopener">{n.file}</a></p>}
              <footer>
                <span className="muted small">{n.by ?? 'Former staff'} · {when(n.at)}{manage && ` · for ${n.to}`}</span>
                <span className="hr-row-do">
                  {manage && <button type="button" className="btn sm" onClick={() => setD({ kind: 'readers', n })}>{n.seen} of {n.audience} {n.confirm ? 'confirmed' : 'read'}</button>}
                  {manage && <button type="button" className="btn sm" onClick={() => setD({ kind: 'remove', n })} aria-label={`Remove ${n.title}`}>Remove</button>}
                  {n.needsMe ? <button type="button" className="btn sm primary" disabled={!!act.busy} onClick={async () => { if (await act.run(n.id, `/hr/notices/${n.id}/read`, { confirm: true })) done('Confirmed. Thank you.'); }}>I have read this</button> : n.confirmedAt && <span className="badge ok">You confirmed it</span>}
                </span>
              </footer>
            </article>
          ))}
        </div>
      )}
      {adding && <PostDialog data={data} onClose={onClose} onDone={done} />}
      {d?.kind === 'readers' && <Readers notice={d.n} onClose={() => setD(null)} />}
      {d?.kind === 'remove' && <Confirm title={`Remove “${d.n.title}”?`} text="Nobody sees it any more." button="Remove" act={act} onClose={() => setD(null)} onYes={async () => { if (await act.run('del', `/hr/notices/${d.n.id}`, undefined, { method: 'DELETE' })) done('Removed.'); }} />}
    </>
  );
}
export const MyNotices = () => <List />;
export default function HrNotices() {
  const [adding, setAdding] = useState(false);
  return (
    <HrGate need={['hr.notices']}>
      <div className="page desk-page pk-page">
        <PageHead title="Announcements"><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> New announcement</button></PageHead>
        <List manage adding={adding} onClose={() => setAdding(false)} />
      </div>
    </HrGate>
  );
}
