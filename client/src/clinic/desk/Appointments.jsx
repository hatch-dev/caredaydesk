// Appointments: the clinic's appointments across dates, to find one, go through a period, or close what past days left
// open ("Not closed"). Search and filters are kept in the address, 25 to a page. An appointment opens in the calendar's
// side panel with its actions; the filtered list prints as a day list, or downloads as CSV.
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PrintSheet from '../../components/PrintSheet.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { csvCell, plural } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import { Panel } from './Calendar.jsx';
import { Pager } from './PatientsList.jsx';
import { StatusBadge, longDate } from './deskKit.jsx';
import '../../styles/desk-lists.css';

const RANGES = [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['next7', 'Next 7 days'], ['past30', 'Past 30 days'], ['open', 'Not closed'], ['any', 'Any date'], ['custom', 'Choose dates']];
const STATUSES = [['confirmed', 'Scheduled'], ['arrived', 'Arrived'], ['in_treatment', 'In treatment'], ['completed', 'Completed'], ['no_show', 'No-show'], ['cancelled', 'Cancelled']];
const SOURCES = [['online', 'Online'], ['desk', 'Front desk'], ['walk_in', 'Walk-in']];
const SOURCE = Object.fromEntries(SOURCES);
const EMPTY = {
  today: 'No appointments today.', tomorrow: 'No appointments tomorrow.', next7: 'No appointments in the next 7 days.', past30: 'No appointments in the past 30 days.',
  open: 'Nothing left open: every past appointment is closed.', any: 'No appointments yet.', custom: 'No appointments on these dates.',
};
const effective = (text) => (text.trim().length >= 2 ? text.trim().slice(0, 60) : '');

function download(name, appointments) {
  const head = ['Date', 'Time', 'Patient', 'Patient ID', 'Mobile', 'Service', 'Practitioner', 'Status', 'Booked by', 'Booking reference'];
  const rows = appointments.map((a) => [a.date, a.time, a.patient.name, a.patient.patientNo, a.patient.mobile, a.service, a.practitioner, a.statusLabel, SOURCE[a.source] ?? a.source, a.ref]);
  const url = URL.createObjectURL(new Blob([[head, ...rows].map((l) => l.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** A past appointment is marked no-show for good: ask first. */
function NoShowDialog({ appt: a, onClose, onDone }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/appointments/${a.id}/status`, { method: 'POST', body: { action: 'no_show' } });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Mark ${a.patient.name} as no-show?`} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Mark no-show'}</button>
      </>
    )}>
      <p>{longDate(a.date)}, {a.time} with {a.practitioner}. For a past day this can’t be undone.</p>
      <ErrorBox error={error} />
    </Modal>
  );
}

/** The list on paper: a table per day, nothing else. */
function DayLists({ data, title, clinic }) {
  const days = [...new Set(data.appointments.map((a) => a.date))];
  return (
    <div className="dl-print">
      <p>{clinic}</p>
      <h1>{title}</h1>
      {data.truncated && <p>The first {data.appointments.length} of {data.total} appointments. Choose fewer dates to print the rest.</p>}
      {days.map((d) => (
        <section key={d}>
          <h2>{longDate(d)}</h2>
          <table>
            <thead><tr><th>Time</th><th>Patient</th><th>Mobile</th><th>Service</th><th>Practitioner</th><th>Status</th></tr></thead>
            <tbody>
              {data.appointments.filter((a) => a.date === d).map((a) => (
                <tr key={a.id}>
                  <td>{a.time}</td><td><strong>{a.patient.name}</strong><br />{a.patient.patientNo}</td><td>{a.patient.mobile}</td>
                  <td>{a.service}</td><td>{a.practitioner}</td><td>{a.statusLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

export default function Appointments() {
  const { api, to, info, user } = useClinic();
  const [params, setParams] = useSearchParams();
  const get = (k) => params.get(k) ?? '';
  const range = RANGES.some(([k]) => k === get('range')) ? get('range') : 'today';
  const f = {
    range, from: range === 'custom' ? get('from') : '', to: range === 'custom' ? get('to') : '',
    q: effective(get('q')), practitioner: get('practitioner'), status: get('status'), source: get('source'),
  };
  const page = Math.max(1, Math.floor(Number(get('page'))) || 1);
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data, error, reload } = useClinicData(`/appointments?${query}&page=${page}`);
  const [q, setQ] = useState(f.q);
  const [selected, setSelected] = useState(null);
  const [noShow, setNoShow] = useState(null);
  const [printing, setPrinting] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const side = useRef(null);

  // The address as last set: a search still waiting to be sent must not bring back filters changed since.
  const live = useRef(params);
  useEffect(() => { live.current = params; }, [params]);
  // Any change of filter starts again at the first page; a default is left out of the address.
  const change = (next, opts) => {
    setSelected(null);
    setNotice(null);
    setFailure(null);
    const n = new URLSearchParams(live.current);
    n.delete('page');
    Object.entries(next).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    live.current = n;
    setParams(n, opts);
  };
  useEffect(() => {
    const t = setTimeout(() => { if (effective(q) !== (live.current.get('q') ?? '')) change({ q: effective(q) }, { replace: true }); }, 250);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back and Forward bring their own search back into the box.
  useEffect(() => { setQ((now) => (effective(now) === f.q ? now : f.q)); }, [f.q]);
  // Where the panel sits under the list (narrow screens), choosing an appointment goes to it.
  useEffect(() => {
    if (selected && window.matchMedia('(max-width: 1100px)').matches) side.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [selected]);

  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;

  const pickRange = (k) => change(k === 'custom' ? { range: k, from: data.from ?? data.today, to: data.to ?? data.today } : { range: k === 'today' ? '' : k, from: '', to: '' });
  // An end before the start moves the other date with it.
  const setDate = (k, v) => {
    if (!v) return;
    const n = { from: data.from, to: data.to, [k]: v };
    if (n.from > n.to) n[k === 'from' ? 'to' : 'from'] = v;
    change({ range: 'custom', ...n });
  };
  const filtered = f.q || f.practitioner || f.status || f.source;
  const clear = () => { setQ(''); change({ q: '', practitioner: '', status: '', source: '' }); };
  const dates = data.from && data.to ? (data.from === data.to ? longDate(data.from) : `${longDate(data.from)} to ${longDate(data.to)}`) : range === 'open' ? 'Past days, not closed' : 'Any date';
  const file = data.from && data.to ? `appointments-${data.from}${data.to === data.from ? '' : `-to-${data.to}`}.csv` : `appointments-${range === 'open' ? 'not-closed-' : ''}${data.today}.csv`;
  const run = async (what, fn) => {
    setBusy(what); setNotice(null); setFailure(null);
    try {
      await fn();
    } catch (err) {
      setFailure(err);
    }
    setBusy('');
  };
  const print = () => run('print', async () => setPrinting(await api(`/appointments?${query}&all=1`)));
  const exportCsv = () => run('csv', async () => {
    const r = await api('/appointments/export', { method: 'POST', body: f });
    download(file, r.appointments);
    setNotice(r.truncated ? `Downloaded the first ${r.appointments.length.toLocaleString('en-IN')} of ${r.total.toLocaleString('en-IN')} appointments. Choose fewer dates to get the rest.` : `${plural(r.total, 'appointment')} downloaded.`);
  });
  const canBook = user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none';
  const seesPatients = user.permissions?.['patients.view'] && user.permissions['patients.view'] !== 'none';
  const oneDay = data.from && data.from === data.to;

  return (
    <div className="page desk-page pk-page dl-page">
      <div className="page-head">
        <div>
          <h1>Appointments</h1>
          <p className="sub" aria-live="polite">{plural(data.total, 'appointment')} · {dates}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn" disabled={!!busy || !data.total} onClick={print}><Icon name="file" size={15} /> {busy === 'print' ? 'Preparing…' : 'Print'}</button>
          {data.canExport && <button type="button" className="btn" disabled={!!busy || !data.total} onClick={exportCsv}><Icon name="download" size={15} /> {busy === 'csv' ? 'Preparing…' : 'Download CSV'}</button>}
          {canBook && <Link to={to('appointments/new')} className="btn primary">+ Book appointment</Link>}
        </div>
      </div>
      <Toolbar className="dl-bar">
        <Seg label="Dates" value={range} onChange={pickRange} options={RANGES.map(([k, l]) => [k, l, k === 'open' && data.notClosed > 0 ? data.notClosed : undefined])} />
        {range === 'custom' && (
          <div className="dl-dates">
            <input type="date" className="input" aria-label="From" value={data.from ?? ''} onChange={(e) => setDate('from', e.target.value)} />
            <span className="muted">to</span>
            <input type="date" className="input" aria-label="To" value={data.to ?? ''} onChange={(e) => setDate('to', e.target.value)} />
          </div>
        )}
        <div className="dl-filters">
          <SearchBox label="Find an appointment" placeholder={seesPatients ? 'Patient, mobile, patient ID or booking reference' : 'Patient, patient ID or booking reference'} value={q} onChange={setQ} />
          {data.practitioners.length > 1 && (
            <select className="input" aria-label="Practitioner" value={f.practitioner} onChange={(e) => change({ practitioner: e.target.value })}>
              <option value="">All practitioners</option>
              {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <select className="input" aria-label="Status" value={f.status} onChange={(e) => change({ status: e.target.value })}>
            <option value="">Any status</option>
            {STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select className="input" aria-label="Booked by" value={f.source} onChange={(e) => change({ source: e.target.value })}>
            <option value="">Booked any way</option>
            {SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {filtered && <button type="button" className="linklike small" onClick={clear}>Clear filters</button>}
        </div>
      </Toolbar>
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}

      <div className={selected ? 'two-col cal-cols' : ''}>
        <section className="card pk-list" aria-label="Appointments">
          {data.appointments.length === 0 ? <Empty icon="calendar">{filtered ? 'No appointments match these filters.' : EMPTY[range]}</Empty> : (
            <ListTable className="dl-table">
              <thead><tr><th scope="col">{oneDay ? 'Time' : 'When'}</th><th scope="col">Patient</th><th scope="col">Service</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.appointments.map((a) => (
                  <tr key={a.id} className={selected === a.id ? 'on' : undefined} onClick={(e) => { if (!e.target.closest('a, button')) setSelected(a.id); }}>
                    <td className="dl-when"><b>{a.time}</b>{!oneDay && <span className="muted small block nowrap">{longDate(a.date)}</span>}</td>
                    <td><Person name={a.patient.name} to={seesPatients ? to(`patients/${a.patient.id}`) : undefined} tone={`tone-${a.status}`} sub={[a.patient.patientNo, a.patient.mobile].filter(Boolean).join(' · ')} /></td>
                    <td>{a.service}<span className="muted small block">with {a.practitioner}</span></td>
                    <td>
                      <StatusBadge status={a.status} label={a.statusLabel} />
                      <span className="muted small block">{SOURCE[a.source] ?? ''} · {a.ref}</span>
                    </td>
                    <td className="num">
                      <span className="dl-acts">
                        {a.date < data.today && a.actions.includes('no_show') && <button type="button" className="btn sm" aria-label={`No-show: ${a.patient.name}`} onClick={() => setNoShow(a)}>No-show</button>}
                        <button type="button" className="btn sm" aria-label={`Open ${a.patient.name}, ${longDate(a.date)} ${a.time}`} onClick={() => setSelected(a.id)}>Open</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          )}
          {data.pages > 1 && (
            <Pager page={data.page} pages={data.pages} total={data.total} pageSize={data.pageSize} onPage={(n) => {
              change({ page: n > 1 ? String(n) : '' });
              window.scrollTo({ top: 0 });
            }} />
          )}
        </section>
        {selected && <div ref={side} className="dl-side cal-colours"><Panel key={selected} id={selected} showDate reasons={data.cancelReasons} onChanged={reload} onClose={() => setSelected(null)} /></div>}
      </div>

      {noShow && (
        <NoShowDialog appt={noShow} onClose={() => setNoShow(null)} onDone={() => {
          setNotice(`${noShow.patient.name}, ${longDate(noShow.date)}: marked no-show.`);
          setNoShow(null);
          setSelected(null);
          reload();
        }} />
      )}
      {printing && <PrintSheet onDone={() => setPrinting(null)}><DayLists data={printing} title={`Appointments · ${dates}`} clinic={info.clinic?.name} /></PrintSheet>}
    </div>
  );
}
