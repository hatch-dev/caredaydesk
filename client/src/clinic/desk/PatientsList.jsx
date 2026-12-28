// Patients: the clinic's patients, newest first, or those matching a search, 20 to a page; Register patient (R04) from here.
// Each row shows who the patient is, how to reach them and their next and last visit; the whole row opens the record.
// Filters narrow it to patients with a visit booked, added this month or with an alert, each with its count.
// The search, the filter and the page are kept in the address, so Back from a record returns to the same page.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { toneOf } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { AlertChips, whenIn } from './deskKit.jsx';
import { Seg } from '../pageKit.jsx';

/** The search that counts: two characters or more, else none. */
const effective = (text) => (text.trim().length >= 2 ? text.trim().slice(0, 60) : '');

// The filters: key, button label, and how the count line and the empty state put it.
const SHOWS = [
  ['all', 'All', ''],
  ['booked', 'Visit booked', 'with a visit booked'],
  ['new', 'New this month', 'added this month'],
  ['alerts', 'With alerts', 'with an alert'],
  ['owing', 'Owe money', 'with money due'],
  ['lapsed', 'Not seen for 6 months', 'not seen for 6 months'],
  ['followup', 'Follow-up due', 'with a follow-up due'],
];
// Who owes money shows to people who see invoices.
const showsFor = (user) => SHOWS.filter(([k]) => k !== 'owing' || ['view', 'full'].includes(user.permissions?.['billing.invoices']));
const showOf = (v, shows) => (shows.some(([k]) => k === v) ? v : 'all');

/** Page numbers to show: the first, the last and two either side of this one, with gaps as null. */
function pageList(page, pages) {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  if (page <= 3) [2, 3, 4].forEach((n) => n <= pages && keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => n >= 1 && keep.add(n));
  const sorted = [...keep].sort((a, b) => a - b);
  return sorted.flatMap((n, i) => (i && n - sorted[i - 1] > 1 ? [null, n] : [n]));
}

export function Pager({ page, pages, total, pageSize, onPage }) {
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
  const shows = showsFor(user);
  const urlShow = showOf(params.get('show'), shows);
  const urlPage = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const [q, setQ] = useState(urlQ);
  const box = useRef(null);
  const card = useRef(null);
  const { data, error, reload } = useClinicData(`/patients?page=${urlPage}${urlQ ? `&q=${encodeURIComponent(urlQ)}` : ''}${urlShow !== 'all' ? `&show=${urlShow}` : ''}`);
  const typed = q.trim().length;
  const searching = !!urlQ;
  // The rows on screen are from an earlier search, filter or page while the new one loads.
  const stale = !!data && (data.q !== urlQ || (data.show ?? 'all') !== urlShow || (data.page !== urlPage && urlPage <= data.pages));
  const list = data?.patients;
  const total = data?.total ?? 0;
  const counts = data?.counts;

  // The address: the search, the filter and the page, each left out when it is the default.
  const address = ({ q: nq = urlQ, show = urlShow, page = 1 }) => ({
    ...(nq ? { q: nq } : {}), ...(show !== 'all' ? { show } : {}), ...(page > 1 ? { page: String(page) } : {}),
  });
  // What is typed reaches the address (and the server) after a short pause, starting again at page 1.
  const commit = (text) => {
    const next = effective(text);
    if (next === urlQ) return;
    setParams(address({ q: next }), { replace: true });
  };
  useEffect(() => {
    const t = setTimeout(() => commit(q), 250);
    return () => clearTimeout(t);
  }, [q, urlQ, urlShow]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back and Forward bring their own search back into the box.
  useEffect(() => {
    setQ((now) => (effective(now) === urlQ ? now : urlQ));
  }, [urlQ]);
  const goPage = (n) => {
    setParams(address({ page: n }));
    card.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  // With what is in the search box, so a filter chosen right after typing keeps both.
  const setShow = (show) => setParams(address({ q: effective(q), show }));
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
  const phrase = SHOWS.find(([k]) => k === urlShow)[2];
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const sub = !data || stale ? (searching ? 'Searching…' : '')
    : searching ? `${plural(total, 'match', 'matches')} for “${data.q}”${phrase ? ` ${phrase}` : ''}`
      : phrase ? `${plural(total, 'patient', 'patients')} ${phrase}, of ${counts?.all ?? total}`
        : `${plural(total, 'patient', 'patients')}${total > 0 ? ' · newest first' : ''}`;

  let empty = null;
  if (list && list.length === 0) {
    if (searching) {
      empty = {
        icon: 'search',
        title: `No patients match “${data.q}”${phrase ? ` ${phrase}` : ''}.`,
        hint: `Check the spelling, or try the mobile number, the email or the patient ID.${canEdit ? ' New here? Use Register patient above.' : ''}`,
      };
    } else if (phrase) {
      empty = { icon: 'users', title: `No patients ${phrase}.`, hint: 'Choose All to see every patient.' };
    } else {
      empty = {
        icon: 'users',
        title: 'No patients yet.',
        hint: `${canEdit ? 'Use Register patient above to add the first one. ' : ''}Patients who book online are added on their own.`,
      };
    }
  }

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
        <div className="pl-tools">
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
              placeholder="Search by name, mobile, email or patient ID" aria-label="Find a patient"
              aria-describedby="pl-search-hint"
            />
            {q
              ? <button type="button" className="pl-clear" onClick={clear} aria-label="Clear the search"><Icon name="close" size={16} /></button>
              : <kbd className="pl-kbd" title="Press / to search from anywhere on this page" aria-hidden="true">/</kbd>}
          </div>
          <Seg
            label="Show" value={urlShow} onChange={setShow}
            options={shows.map(([k, l]) => [k, l, counts ? counts[k] : undefined])}
          />
        </div>
        <p id="pl-search-hint" className={`pl-hint${typed === 1 ? '' : ' sr-only'}`}>
          {typed === 1 ? 'Type one more letter to search.' : 'Search by name, any part of the mobile number, the email, or the patient ID. Press / to search from anywhere on this page.'}
        </p>

        {error ? <ErrorBox error={error} onRetry={reload} /> : !list ? <Loading /> : empty ? (
          <div className="rec-empty pl-empty">
            <span className="rec-empty-ic" aria-hidden="true"><Icon name={empty.icon} size={20} /></span>
            <p className="rec-empty-text">{empty.title}</p>
            <p className="muted small">{empty.hint}</p>
            {(searching || phrase) && (
              <div className="rec-empty-actions">
                {searching && <button type="button" className="btn sm" onClick={clear}>Clear the search</button>}
                {phrase && <button type="button" className="btn sm" onClick={() => setShow('all')}>Show all patients</button>}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap" aria-busy={stale || undefined}>
              <table className={`table pl-table${stale ? ' stale' : ''}`}>
                <thead>
                  <tr>
                    <th scope="col">Patient</th>
                    <th scope="col" className="pl-contact">Contact</th>
                    <th scope="col" className="pl-when">Next visit</th>
                    <th scope="col" className="pl-when pl-last">Last visit</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className="pl-row" onClick={(e) => { if (!e.target.closest('a, button')) open(p); }}>
                      <td className="pl-who-cell">
                        <div className="pl-who">
                          <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{initials(p.name)}</span>
                          <div className="pl-who-text">
                            <span className="pl-name-line">
                              <Link to={to(`patients/${p.id}`)} className="pl-name">{p.name}</Link>
                              {p.portal && <span className="pl-badge" title="Has a patient portal account">Portal</span>}
                            </span>
                            <span className="pl-meta">
                              <span className="pl-no">{p.patientNo}</span>
                              {p.age != null && ` · ${p.age} yrs`}
                              {p.gender && ` · ${p.gender}`}
                              {p.guardian && ` · Family of ${p.guardian}`}
                            </span>
                            {p.alerts?.length > 0 && <AlertChips alerts={p.alerts} />}
                          </div>
                        </div>
                      </td>
                      <td className="pl-contact">
                        {p.mobile
                          ? <a href={`tel:${p.mobile.replace(/[^\d+]/g, '')}`} className="pl-tel"><Icon name="phone" size={13} />{p.mobile}</a>
                          : <span className="muted">No mobile</span>}
                        {p.email && <span className="pl-email"><Icon name="mail" size={13} /><span>{p.email}</span></span>}
                      </td>
                      <td className="pl-when" data-label="Next visit">
                        {p.nextVisit
                          ? <span className="pl-next"><Icon name="calendar" size={13} />{whenIn(tz, p.nextVisit)}</span>
                          : <span className="pl-none">None booked</span>}
                      </td>
                      <td className="pl-when pl-last" data-label="Last visit">
                        {p.lastVisit ? whenIn(tz, p.lastVisit) : <span className="pl-none">No visits yet</span>}
                      </td>
                      <td className="pl-actions">
                        {canBook && <Link to={to(`appointments/new?patient=${p.id}`)} className="btn sm pl-book"><Icon name="calendar" size={14} /> Book</Link>}
                        <Link to={to(`patients/${p.id}`)} className="pl-open" aria-label={`Open ${p.name}`} title="Open the record"><Icon name="chevron" size={16} /></Link>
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
