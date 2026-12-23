// Patients: the clinic's patients, newest first, or those matching a search, 20 to a page; Register patient (R04) from here.
// Each row shows who the patient is, how to reach them and their next and last visit; the whole row opens the record.
// The search and the page are kept in the address, so Back from a record returns to the same page.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { toneOf } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { AlertChips, whenIn } from './deskKit.jsx';

/** The search that counts: two characters or more, else none. */
const effective = (text) => (text.trim().length >= 2 ? text.trim().slice(0, 60) : '');

/** Page numbers to show: the first, the last and two either side of this one, with gaps as null. */
function pageList(page, pages) {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  if (page <= 3) [2, 3, 4].forEach((n) => n <= pages && keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => n >= 1 && keep.add(n));
  const sorted = [...keep].sort((a, b) => a - b);
  return sorted.flatMap((n, i) => (i && n - sorted[i - 1] > 1 ? [null, n] : [n]));
}

function Pager({ page, pages, total, pageSize, onPage }) {
  const from = (page - 1) * pageSize + 1;
  const upto = Math.min(page * pageSize, total);
  return (
    <nav className="pl-pager" aria-label="Pages">
      <p className="pl-range">Showing <strong>{from}–{upto}</strong> of <strong>{total}</strong></p>
      <div className="pl-pages">
        <button type="button" className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <span className="pl-back"><Icon name="chevron" size={14} /></span> Previous
        </button>
        {pageList(page, pages).map((n, i) => (n == null
          ? <span key={`gap${i}`} className="pl-gap" aria-hidden="true">…</span>
          : (
            <button key={n} type="button" className={`pl-num${n === page ? ' on' : ''}`} aria-current={n === page ? 'page' : undefined}
              aria-label={`Page ${n}`} onClick={() => n !== page && onPage(n)}>{n}</button>
          )))}
        <button type="button" className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next <Icon name="chevron" size={14} />
        </button>
      </div>
    </nav>
  );
}

export default function PatientsList() {
  const { user, to } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const urlQ = effective(params.get('q') ?? '');
  const urlPage = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const [q, setQ] = useState(urlQ);
  const box = useRef(null);
  const card = useRef(null);
  const { data, error, reload } = useClinicData(`/patients?page=${urlPage}${urlQ ? `&q=${encodeURIComponent(urlQ)}` : ''}`);
  const typed = q.trim().length;
  const searching = !!urlQ;
  // The rows on screen are from an earlier search while the new one loads.
  const stale = !!data && (data.q !== urlQ || (data.page !== urlPage && urlPage <= data.pages));
  const list = data?.patients;
  const total = data?.total ?? 0;

  // What is typed reaches the address (and the server) after a short pause, starting again at page 1.
  const commit = (text) => {
    const next = effective(text);
    if (next === urlQ) return;
    setParams(next ? { q: next } : {}, { replace: true });
  };
  useEffect(() => {
    const t = setTimeout(() => commit(q), 250);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back and Forward bring their own search back into the box.
  useEffect(() => {
    setQ((now) => (effective(now) === urlQ ? now : urlQ));
  }, [urlQ]);
  const goPage = (n) => {
    setParams({ ...(urlQ ? { q: urlQ } : {}), ...(n > 1 ? { page: String(n) } : {}) });
    card.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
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

  const clear = () => { setQ(''); commit(''); box.current?.focus(); };
  const open = (p) => navigate(to(`patients/${p.id}`));
  const sub = !data || stale ? (searching ? 'Searching…' : '')
    : searching ? `${total} ${total === 1 ? 'match' : 'matches'} for “${data.q}”`
      : `${total} ${total === 1 ? 'patient' : 'patients'}${total > 0 ? ' · newest first' : ''}`;

  return (
    <div className="page desk-page pl-page">
      <div className="page-head">
        <div>
          <h1>Patients</h1>
          <p className="sub" aria-live="polite">{sub}</p>
        </div>
        {canEdit && <Link to={to('patients/new')} className="btn primary"><Icon name="plus" size={15} /> Register patient</Link>}
      </div>

      <section className="card pl-card" ref={card}>
        <div className="pl-search">
          <Icon name="search" size={18} />
          <input
            ref={box} type="search" className="input" value={q} autoFocus
            onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) { e.preventDefault(); clear(); }
              if (e.key !== 'Enter') return;
              if (data && !stale && data.q && data.q === effective(q) && total === 1) open(list[0]);
              else commit(q);
            }}
            placeholder="Search by name, mobile number or patient ID" aria-label="Find a patient"
            aria-describedby="pl-search-hint"
          />
          {q && <button type="button" className="pl-clear" onClick={clear} aria-label="Clear the search"><Icon name="close" size={16} /></button>}
        </div>
        <p id="pl-search-hint" className="pl-hint">
          {typed === 1 ? 'Type one more letter to search.' : 'For example “Priya”, “98450” or “CDD-P-00233”. Press / to search from anywhere on this page.'}
        </p>

        {error ? <ErrorBox error={error} onRetry={reload} /> : !list ? <Loading /> : list.length === 0 ? (
          <div className="rec-empty pl-empty">
            <span className="rec-empty-ic" aria-hidden="true"><Icon name={searching ? 'search' : 'users'} size={20} /></span>
            <p className="rec-empty-text">{searching ? `No patients match “${data.q}”.` : 'No patients yet.'}</p>
            <p className="muted small">{searching ? `Check the spelling, or try the mobile number or the patient ID.${canEdit ? ' New here? Use Register patient above.' : ''}` : `${canEdit ? 'Use Register patient above to add the first one. ' : ''}Patients who book online are added on their own.`}</p>
            {searching && <div className="rec-empty-actions"><button type="button" className="btn sm" onClick={clear}>Clear the search</button></div>}
          </div>
        ) : (
          <>
            <div className="table-wrap" aria-busy={stale || undefined}>
              <table className={`table pl-table${stale ? ' stale' : ''}`}>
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
            {data.pages > 1 && <Pager page={data.page} pages={data.pages} total={total} pageSize={data.pageSize} onPage={goPage} />}
          </>
        )}
      </section>
    </div>
  );
}
