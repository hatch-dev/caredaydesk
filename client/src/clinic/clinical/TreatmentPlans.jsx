// Treatment plans: multi-visit plans with what is done so far, the estimate and the next step. A plan is changed in
// a visit (step 3), so "Open" goes to the patient's latest visit.
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';

const SHOW = [['open', 'Open'], ['proposed', 'Waiting for patient'], ['accepted', 'Accepted'], ['draft', 'Draft'], ['completed', 'Completed'], ['declined', 'Declined']];
const TONE = { draft: 'muted', proposed: 'warn', accepted: 'info', in_progress: 'info', completed: 'ok', declined: 'danger' };
const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export default function TreatmentPlans() {
  const { to } = useClinic();
  const meta = useClinicMeta();
  const [q, setQ] = useState('');
  const [show, setShow] = useState('open');
  const term = q.trim().length >= 2 ? q.trim() : '';
  const { data, error, reload } = useClinicData(`/treatment-plans?status=${show}&q=${encodeURIComponent(term)}`);
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page desk-page">
      <div className="page-head">
        <div>
          <h1>Treatment plans</h1>
          <p className="sub">
            {data.own ? 'Plans for your patients. ' : ''}
            {data.counts.open ? `${data.counts.open} open · ${data.counts.proposed} waiting for the patient` : 'No open plans.'}
          </p>
        </div>
      </div>
      <section className="card">
        <div className="list-tools">
          <input className="input" type="search" aria-label="Search plans" placeholder="Patient, patient ID or plan" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg" role="group" aria-label="Show">
            {SHOW.map(([k, l]) => (
              <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l} ({data.counts[k]})</button>
            ))}
          </div>
        </div>
        {data.plans.length === 0 ? <p className="rooms-empty muted">No plans{term ? ' match' : ' here'}.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th scope="col">Patient</th><th scope="col">Plan</th><th scope="col">Done</th><th scope="col" className="num">Estimate</th><th scope="col">Next</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {data.plans.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link to={to(`patients/${p.patient.id}`)}>{p.patient.name}</Link>
                      <span className="muted small block">{p.patient.patientNo}</span>
                    </td>
                    <td>
                      {p.title} <span className="muted small">v{p.version}</span>
                      {p.practitioners && <span className="muted small block">{p.practitioners}</span>}
                    </td>
                    <td className="nowrap">
                      {p.done} of {p.total}
                      <span className="plan-bar" aria-hidden="true"><span style={{ width: `${p.total ? Math.round((p.done / p.total) * 100) : 0}%` }} /></span>
                    </td>
                    <td className="num nowrap">
                      {money(p.estimate)}
                      {p.doneValue > 0 && <span className="muted small block">{money(p.doneValue)} done</span>}
                    </td>
                    <td>{p.next ? <>{p.next.name}{p.next.on && <span className="muted small block">{short(p.next.on)}</span>}</> : <span className="muted">—</span>}</td>
                    <td>
                      <span className={`badge ${TONE[p.status] ?? 'muted'}`}>{p.statusLabel}</span>
                      {p.acceptedHow === 'portal' && <span className="muted small block">In the patient portal</span>}
                      {p.status === 'declined' && p.declinedReason && <span className="muted small block">{p.declinedReason}</span>}
                    </td>
                    <td>{p.visitId && ['draft', 'proposed', 'accepted', 'in_progress'].includes(p.status) && <Link className="btn sm" to={to(`visits/${p.visitId}/3`)} aria-label={`Open plan: ${p.patient.name}`}>Open</Link>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
