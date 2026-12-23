// Patients: the clinic's patients, newest first, or those matching a search; Register patient (R04) from here.
// Each row shows who the patient is, how to reach them and their next and last visit; the whole row opens the record.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { toneOf } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { AlertChips, usePatientSearch, whenIn } from './deskKit.jsx';

export default function PatientsList() {
  const { user, to } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const recent = useClinicData('/patients');
  const [q, setQ] = useState('');
  const box = useRef(null);
  const found = usePatientSearch(q);
  const typed = q.trim().length;
  const searching = typed >= 2;
  const list = searching ? (found.busy && found.q !== q.trim() ? null : found.patients) : recent.data?.patients;
  const error = searching ? found.error : recent.error;
  const total = recent.data?.total ?? 0;
  const canEdit = user.permissions?.['patients.edit'] === true;
  const canBook = user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none';
  const tz = meta?.timezone;

  // "/" jumps to the search box, as on most lists.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '') || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      box.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const clear = () => { setQ(''); box.current?.focus(); };
  const open = (p) => navigate(to(`patients/${p.id}`));
  const sub = searching
    ? (list ? `${list.length === 20 ? 'Top 20' : list.length} ${list.length === 1 ? 'match' : 'matches'} for “${q.trim()}”` : 'Searching…')
    : recent.data ? `${total} ${total === 1 ? 'patient' : 'patients'}${total > 0 ? ' · newest first' : ''}` : '';

  return (
    <div className="page desk-page pl-page">
      <div className="page-head">
        <div>
          <h1>Patients</h1>
          <p className="sub" aria-live="polite">{sub}</p>
        </div>
        {canEdit && <Link to={to('patients/new')} className="btn primary"><Icon name="plus" size={15} /> Register patient</Link>}
      </div>

      <section className="card pl-card">
        <div className="pl-search">
          <Icon name="search" size={18} />
          <input
            ref={box} type="search" className="input" value={q} autoFocus
            onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) { e.preventDefault(); clear(); }
              if (e.key === 'Enter' && searching && list?.length === 1) open(list[0]);
            }}
            placeholder="Search by name, mobile number or patient ID" aria-label="Find a patient"
            aria-describedby="pl-search-hint"
          />
          {q && <button type="button" className="pl-clear" onClick={clear} aria-label="Clear the search"><Icon name="close" size={16} /></button>}
        </div>
        <p id="pl-search-hint" className="pl-hint">
          {typed === 1 ? 'Type one more letter to search.' : 'For example “Priya”, “98450” or “CDD-P-00233”. Press / to search from anywhere on this page.'}
        </p>

        {error ? <ErrorBox error={error} onRetry={recent.reload} /> : !list ? <Loading /> : list.length === 0 ? (
          <div className="rec-empty pl-empty">
            <span className="rec-empty-ic" aria-hidden="true"><Icon name={searching ? 'search' : 'users'} size={20} /></span>
            <p className="rec-empty-text">{searching ? `No patients match “${q.trim()}”.` : 'No patients yet.'}</p>
            <p className="muted small">{searching ? `Check the spelling, or try the mobile number or the patient ID.${canEdit ? ' New here? Use Register patient above.' : ''}` : `${canEdit ? 'Use Register patient above to add the first one. ' : ''}Patients who book online are added on their own.`}</p>
            {searching && <div className="rec-empty-actions"><button type="button" className="btn sm" onClick={clear}>Clear the search</button></div>}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table pl-table">
                <thead>
                  <tr>
                    <th scope="col">Patient</th>
                    <th scope="col" className="pl-contact">Contact</th>
                    <th scope="col">Next visit</th>
                    <th scope="col" className="pl-last">Last visit</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className="pl-row" onClick={(e) => { if (!e.target.closest('a, button')) open(p); }}>
                      <td>
                        <div className="pl-who">
                          <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{initials(p.name)}</span>
                          <div className="pl-who-text">
                            <Link to={to(`patients/${p.id}`)} className="pl-name">{p.name}</Link>
                            <span className="pl-meta">
                              {p.patientNo}
                              {p.age != null && ` · ${p.age} yrs`}
                              {p.gender && ` · ${p.gender}`}
                              {p.guardian && ` · Family of ${p.guardian}`}
                            </span>
                            {p.alerts?.length > 0 && <AlertChips alerts={p.alerts} />}
                          </div>
                        </div>
                      </td>
                      <td className="pl-contact">
                        {p.mobile ? <a href={`tel:${p.mobile.replace(/[^\d+]/g, '')}`} className="pl-tel">{p.mobile}</a> : <span className="muted">No mobile</span>}
                        {p.email && <span className="pl-email">{p.email}</span>}
                      </td>
                      <td className="nowrap">{p.nextVisit ? <span className="pl-next">{whenIn(tz, p.nextVisit)}</span> : <span className="muted">None booked</span>}</td>
                      <td className="nowrap pl-last">{p.lastVisit ? whenIn(tz, p.lastVisit) : <span className="muted">—</span>}</td>
                      <td className="pl-actions">
                        {canBook && <Link to={to(`appointments/new?patient=${p.id}`)} className="btn sm"><Icon name="calendar" size={14} /> Book</Link>}
                        <Link to={to(`patients/${p.id}`)} className="btn sm" aria-label={`Open ${p.name}`}>Open <Icon name="chevron" size={14} /></Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!searching && total > list.length && (
              <p className="pl-more muted">Showing the {list.length} newest of {total}. Search to find anyone else.</p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
