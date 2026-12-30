// Recruitment: job openings, the candidates of each by stage, their CV and interviews. Hiring opens the usual staff invite.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable } from '../pageKit.jsx';
import { dayText } from '../attendanceKit.jsx';
import { PageHead, Said, shortDay, useAct, useFileUrl, useFilter } from '../ops/opsKit.jsx';
import { Confirm, FormModal, HrGate, nameOptions, useFields } from './hrKit.jsx';

const RATING = [['5', '5 · Excellent'], ['4', '4 · Very good'], ['3', '3 · Good'], ['2', '2 · Doubtful'], ['1', '1 · No']];

function JobDialog({ job, page, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ title: job?.title ?? '', departmentId: job?.departmentId ?? '', role: job?.role ?? '', type: job?.type ?? 'full_time', openings: job?.openings ?? 1, description: job?.description ?? '', status: job?.status ?? 'open' }, act);
  return (
    <FormModal title={job ? 'Edit the job' : 'Add a job opening'} wide act={act} button="Save" onClose={onClose} onSubmit={async () => { if (await act.run('save', job ? `/hr/jobs/${job.id}` : '/hr/jobs', f.v, { method: job ? 'PUT' : 'POST' })) onDone('Job saved.'); }}>
      <div className="form-grid">
        {f.input('title', 'Job title', { maxLength: 100, placeholder: 'e.g. Dental nurse' })}
        {f.select('departmentId', 'Department (optional)', nameOptions(page.departments), { empty: 'None' })}
        {f.select('role', 'Role in the app (optional)', nameOptions(page.roles), { empty: 'Choose when hiring' })}
        {f.select('type', 'Employment', nameOptions(page.types))}
        {f.input('openings', 'Openings', { type: 'number', min: 1, max: 100 })}
        {job && f.select('status', 'Status', [['open', 'Open'], ['closed', 'Closed']])}
        {f.area('description', 'Description (optional)', { maxLength: 2000, className: 'full', rows: 4 })}
      </div>
    </FormModal>
  );
}
function CandidateDialog({ candidate: c, job, onClose, onDone, onRemove }) {
  const act = useAct();
  const f = useFields({ name: c?.name ?? '', email: c?.email ?? '', mobile: c?.mobile ?? '', source: c?.source ?? '', notes: c?.notes ?? '', file: null }, act);
  const [savedId, setSavedId] = useState(c?.id ?? null); // set once saved: a CV that fails doesn't make a second candidate
  const save = async () => {
    const { file, ...body } = f.v;
    const r = await act.run('save', savedId ? `/hr/candidates/${savedId}` : '/hr/candidates', { ...body, job }, { method: savedId ? 'PUT' : 'POST' });
    if (!r) return;
    setSavedId(r.id);
    if (file) { const form = new FormData(); form.append('file', file); if (!(await act.run('file', `/hr/candidates/${r.id}/file`, null, { form }))) return; }
    onDone('Candidate saved.');
  };
  return (
    <FormModal title={c ? c.name : 'Add a candidate'} wide act={act} button="Save" onSubmit={save} onClose={onClose}>
      <div className="form-grid">
        {f.input('name', 'Name', { maxLength: 100 })}{f.input('source', 'Found through (optional)', { maxLength: 60, placeholder: 'e.g. Referral' })}
        {f.input('email', 'Email', { type: 'email', maxLength: 254 })}{f.input('mobile', 'Phone', { maxLength: 24, inputMode: 'tel' })}
        {f.file('file', 'CV (optional)', { hint: c?.file ? `Now: ${c.file}. A new file replaces it.` : 'PDF or photo' })}
        {f.area('notes', 'Notes (optional)', { maxLength: 1000, className: 'full' })}
      </div>
      {c && c.stage !== 'hired' && <button type="button" className="linklike danger-text mt-12" onClick={() => onRemove(c)}>Remove this candidate</button>}
    </FormModal>
  );
}
function InterviewDialog({ candidate, interview: i, page, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ date: i?.date ?? '', time: i?.time ?? '10:00', interviewer: i?.interviewerId ?? '', place: i?.place ?? '' }, act);
  return (
    <FormModal title={`Interview with ${candidate.name}`} act={act} button="Save" onClose={onClose} onSubmit={async () => { if (await act.run('save', i ? `/hr/interviews/${i.id}` : '/hr/interviews', { ...f.v, candidate: candidate.id }, { method: i ? 'PUT' : 'POST' })) onDone('Interview planned. The interviewer is told.'); }}>
      <div className="form-grid">
        {f.input('date', 'Day', { type: 'date', min: page.today })}{f.input('time', 'Time', { type: 'time' })}
        {f.select('interviewer', 'Interviewer', nameOptions(page.people), { empty: 'Choose…' })}{f.input('place', 'Where (optional)', { maxLength: 120, placeholder: 'e.g. Room 2, or a call' })}
      </div>
      <p className="muted small mt-8">Tell {candidate.name} yourself: the app doesn’t message candidates.</p>
    </FormModal>
  );
}
function ResultDialog({ interview: i, name, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ rating: '', notes: '' }, act);
  const send = async (status) => { if (await act.run(status, `/hr/interviews/${i.id}/close`, { ...f.v, status })) onDone(status === 'done' ? 'Interview saved.' : 'Interview cancelled.'); };
  return (
    <FormModal title={`Interview with ${name}`} act={act} button="Save" onSubmit={() => send('done')} onClose={onClose}>
      <div className="grid">{f.select('rating', 'Rating', RATING, { empty: 'Choose…' })}{f.area('notes', 'What you thought', { maxLength: 2000, rows: 5 })}</div>
      <button type="button" className="linklike danger-text mt-12" disabled={!!act.busy} onClick={() => send('cancelled')}>Cancel the interview</button>
    </FormModal>
  );
}
const Talk = ({ i }) => <>{dayText(i.date)}, {i.time} · {i.interviewer ?? 'Former staff'}{i.status === 'done' ? ` · ${i.rating} of 5` : i.status === 'cancelled' ? ' · cancelled' : ''}</>;

/** The candidates of a job: a column for each stage. A card is dragged to the next one, or its stage chosen on it. */
function Candidates({ page, job, act, open, move }) {
  const { to } = useClinic();
  const url = useFileUrl();
  const [over, setOver] = useState(null);
  const inStage = (k) => page.candidates.filter((c) => c.stage === k);
  const card = (c) => {
    const active = !['hired', 'rejected'].includes(c.stage);
    return (
      <li key={c.id} className="hr-cand" draggable={c.stage !== 'hired'} onDragStart={(e) => { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; }}>
        <button type="button" className="tk-title" onClick={() => open('candidate', c)}>{c.name}</button>
        <span className="muted small">{[c.source, c.email || c.mobile].filter(Boolean).join(' · ')}</span>
        {c.file && <a className="small" href={url(`/hr/candidates/${c.id}/file`)} target="_blank" rel="noopener">CV</a>}
        {c.interviews.map((i) => (
          <span key={i.id} className="hr-cand-talk">
            {i.status === 'planned' ? <><button type="button" className="linklike" onClick={() => open('result', { ...i, name: c.name })}><Talk i={i} /></button> <button type="button" className="linklike muted" onClick={() => open('interview', c, i)}>Change</button></> : <Talk i={i} />}
            {i.notes && <span className="muted block">{i.notes}</span>}
          </span>
        ))}
        {c.stage !== 'hired' && <select className="input hr-stage" aria-label={`Stage of ${c.name}`} disabled={!!act.busy} value={c.stage} onChange={(e) => move(c, e.target.value)}>{page.stages.filter((s) => s.key !== 'hired').map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>}
        {(active || c.staffId) && (
          <span className="hr-cand-do">
            {active && <button type="button" className="btn sm" onClick={() => open('interview', c)} aria-label={`Plan an interview with ${c.name}`}>Interview</button>}
            {active && page.canHire && <Link className="btn sm primary" to={to(`staff/invite?candidate=${c.id}`)} aria-label={`Hire ${c.name}`}>Hire</Link>}
            {c.staffId && <Link className="btn sm" to={to(`hr/people/${c.staffId}`)} aria-label={`Open ${c.name}’s record`}>Open record</Link>}
          </span>
        )}
      </li>
    );
  };
  const drop = (e, k) => { e.preventDefault(); setOver(null); const c = page.candidates.find((x) => x.id === e.dataTransfer.getData('text/plain')); if (c && c.stage !== k && c.stage !== 'hired') move(c, k); };
  return (
    <>
      <div className="hr-board">
        {page.stages.map((s) => {
          const list = inStage(s.key);
          // Hiring goes through the staff invite, so nobody is dropped there.
          const takes = s.key !== 'hired' && { onDragOver: (e) => { e.preventDefault(); setOver(s.key); }, onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }, onDrop: (e) => drop(e, s.key) };
          return (
            <section key={s.key} className={`hr-col ${s.key}${over === s.key ? ' over' : ''}`} aria-label={s.label} {...takes}>
              <h2>{s.label} <span className="seg-count">{list.length}</span></h2>
              {list.length > 0 ? <ul>{list.map(card)}</ul> : <p className="muted small">Nobody</p>}
            </section>
          );
        })}
      </div>
      {job.description && <section className="card desk-card mt-16" aria-labelledby="job-about"><CardHead id="job-about" icon="file" title="About the job" /><p className="hr-text">{job.description}</p></section>}
    </>
  );
}

export default function HrRecruitment() {
  return <HrGate need={['hr.hiring']}><Hiring /></HrGate>;
}
function Hiring() {
  const [jobId, setJob] = useFilter('job', '');
  const { data, error, reload } = useClinicData(`/hr/jobs?job=${jobId}`);
  const [d, setD] = useState(null);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const job = data.jobs.find((j) => j.id === data.job);
  const close = () => setD(null);
  const done = async (m) => { setD(null); await reload({ background: true }); act.setNotice(m); };
  const open = (kind, item, more) => { act.setNotice(null); setD({ kind, item, more }); };
  const move = async (c, stage) => { if (await act.run(c.id, `/hr/candidates/${c.id}/stage`, { stage })) done(`${c.name}: ${data.stages.find((s) => s.key === stage).label}.`); };
  return (
    <div className="page desk-page pk-page">
      {job ? (
        <PageHead title={job.title} back={['Recruitment', 'hr/recruitment']} sub={[job.department, job.typeLabel, `${job.hired} of ${job.openings} hired`, job.status === 'closed' && 'Closed'].filter(Boolean).join(' · ')}>
          <button type="button" className="btn" onClick={() => open('job', job)}>Edit the job</button>
          <button type="button" className="btn primary" onClick={() => open('candidate', null)}><Icon name="plus" size={15} /> Add candidate</button>
        </PageHead>
      ) : <PageHead title="Recruitment"><button type="button" className="btn primary" onClick={() => open('job', null)}><Icon name="plus" size={15} /> Add a job</button></PageHead>}
      <Said act={act} />
      {job ? <Candidates page={data} job={job} act={act} open={open} move={move} /> : (
        <section className="card pk-list" aria-label="Jobs">
          {data.jobs.length === 0 ? <Empty icon="badge">No job openings yet.</Empty> : (
            <ListTable>
              <thead><tr><th>Job</th><th className="num">Applied</th><th className="num">Interview</th><th className="num">Offer</th><th className="num">Hired</th><th>Added</th><th>Status</th></tr></thead>
              <tbody>
                {data.jobs.map((j) => (
                  <tr key={j.id}>
                    <td><button type="button" className="tk-title" onClick={() => setJob(j.id)}>{j.title}</button><span className="muted small block">{[j.department, j.typeLabel].filter(Boolean).join(' · ')}</span></td>
                    <td className="num">{j.applied}</td><td className="num">{j.interview}</td><td className="num">{j.offer}</td><td className="num">{j.hired} of {j.openings}</td>
                    <td>{shortDay(j.at.slice(0, 10))}</td><td><span className={`badge ${j.status === 'open' ? 'ok' : 'muted'}`}>{j.status === 'open' ? 'Open' : 'Closed'}</span></td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          )}
        </section>
      )}
      {d?.kind === 'job' && <JobDialog job={d.item} page={data} onClose={close} onDone={done} />}
      {d?.kind === 'candidate' && <CandidateDialog candidate={d.item} job={job.id} onClose={close} onDone={done} onRemove={(c) => setD({ kind: 'remove', item: c })} />}
      {d?.kind === 'interview' && <InterviewDialog candidate={d.item} interview={d.more} page={data} onClose={close} onDone={done} />}
      {d?.kind === 'result' && <ResultDialog interview={d.item} name={d.item.name} onClose={close} onDone={done} />}
      {d?.kind === 'remove' && <Confirm title={`Remove ${d.item.name}?`} text="Their details, CV and interviews are deleted." button="Remove" act={act} onClose={close} onYes={async () => { if (await act.run('del', `/hr/candidates/${d.item.id}`, undefined, { method: 'DELETE' })) done('Candidate removed.'); }} />}
    </div>
  );
}

/** The interviews this person holds, on their own HR page. */
export function MyInterviews() {
  const { data, error, reload } = useClinicData('/my-hr/interviews');
  const url = useFileUrl();
  const act = useAct();
  const [open, setOpen] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <Said act={act} />
      <section className="card pk-list" aria-label="My interviews">
        {data.interviews.length === 0 ? <Empty icon="users">No interviews.</Empty> : (
          <ListTable>
            <thead><tr><th>When</th><th>Candidate</th><th>Where</th><th>Result</th></tr></thead>
            <tbody>{data.interviews.map((i) => (
              <tr key={i.id}>
                <td><b>{dayText(i.date)}, {i.time}</b></td><td>{i.candidate}<span className="muted small block">{i.job}</span>{i.hasCv && <a className="small" href={url(`/hr/candidates/${i.candidateId}/file`)} target="_blank" rel="noopener">CV<span className="sr-only"> of {i.candidate}</span></a>}</td><td>{i.place}</td>
                <td>{i.status === 'planned' ? <button type="button" className="btn sm primary" onClick={() => setOpen(i)} aria-label={`Add the result for ${i.candidate}`}>Add result</button> : <>{i.rating} of 5<span className="muted small block">{i.notes}</span></>}</td>
              </tr>
            ))}</tbody>
          </ListTable>
        )}
      </section>
      {open && <ResultDialog interview={open} name={open.candidate} onClose={() => setOpen(null)} onDone={async (m) => { setOpen(null); await reload({ background: true }); act.setNotice(m); }} />}
    </>
  );
}
