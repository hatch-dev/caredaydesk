// A01 Reports: how the clinic is doing over a date range, filtered by practitioner, service and booking source.
// Tabs in groups: Overview; Appointments (all, no-shows, cancellations, new and returning, busiest hours, waiting time);
// Money (daily collections, receivables, tax, discounts); Team and services (practitioner revenue, booked hours, service
// mix). Money counts confirmed payments only. Any tab exports to CSV, or to PDF through the browser's print dialog.
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { addDays, formatMoney, longDate } from './desk/deskKit.jsx';
import Icon from '../components/Icon.jsx';
import { csvCell } from '../format.js';
import { CardHead, Empty, ListTable, Tiles } from './pageKit.jsx';
import ReportSection, { SECTIONS, attendanceDays } from './ReportSections.jsx';

const more = (key) => [key, SECTIONS[key].label];
const GROUPS = [
  ['Overview', [['overview', 'Overview']]],
  ['Appointments', [['appointments', 'All appointments'], ['no-shows', 'No-shows'], more('cancellations'), more('patients'), more('hours'), more('waiting')]],
  ['Money', [['collections', 'Daily collections'], ['receivables', 'Receivables'], more('tax'), more('discounts')]],
  ['Team and services', [['practitioners', 'Practitioner revenue'], more('booked'), ['services', 'Service mix'], more('attendance')]],
];
const TABS = GROUPS.flatMap(([, tabs]) => tabs);
const METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank'], ['online', 'Online']];
const shortDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const pct = (n) => `${n}%`;
const STATUS_TONE = { completed: 'ok', confirmed: 'info', arrived: 'info', in_treatment: 'info', no_show: 'warn', cancelled: 'muted' };
const ageTone = (days) => (days > 60 ? 'old' : days > 30 ? 'late' : '');

function rangeOf(preset, today, custom) {
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'last_month') {
    const first = `${today.slice(0, 8)}01`;
    const end = addDays(first, -1);
    return { from: `${end.slice(0, 8)}01`, to: end };
  }
  if (preset === 'custom') return custom;
  return { from: `${today.slice(0, 8)}01`, to: today };
}

/** Keeps a custom range in order and within a year, moving the end the user didn't just change. */
function clamp(r, changed) {
  let { from, to } = r;
  if (changed === 'from' && (to < from || to > addDays(from, 365))) to = from > to ? from : addDays(from, 365);
  if (changed === 'to' && (from > to || from < addDays(to, -365))) from = from > to ? to : addDays(to, -365);
  return { from, to };
}

function download(name, head, rows) {
  const text = [head, ...rows].map((l) => l.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Each tab's table as CSV: [header, rows]. Money stays a plain number so spreadsheets can add it up. */
function csvOf(tab, d) {
  switch (tab) {
    case 'appointments':
    case 'no-shows': {
      const rows = tab === 'appointments' ? d.appointments.rows : d.noShows.rows;
      return [['Date', 'Time', 'Patient', 'Service', 'Practitioner', 'Source', 'Status', 'Ref'], rows.map((a) => [a.date, a.time, a.patient, a.service, a.practitioner, a.sourceLabel, a.statusLabel, a.ref])];
    }
    case 'collections':
      return [['Day', ...METHODS.map(([, l]) => l), 'Refunds', 'Net'], d.daily.rows.map((r) => [r.date, ...METHODS.map(([k]) => r[k]), r.refunds, r.net])];
    case 'receivables':
      return [['Invoice', 'Patient', 'Practitioner', 'Issued', 'Days', 'Total', 'Due'], d.receivables.rows.map((r) => [r.number, r.patient, r.practitioner, r.issued, r.days, r.total, r.due])];
    case 'services':
      return [['Service', 'Appointments', 'Share %', 'Invoiced'], d.serviceMix.map((s) => [s.name, s.appointments, s.share, s.invoiced])];
    default:
      return [['Practitioner', 'Appointments', 'Completed', 'No-shows', 'Cancelled', 'Invoiced', 'Collected'], d.practitioners.map((p) => [p.name, p.appointments, p.completed, p.noShows, p.cancelled, p.invoiced, p.collected])];
  }
}

/** Daily collections as bars: one series, hover or focus a bar for its method split. */
function CollectionsChart({ rows, money }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(...rows.map((r) => r.collected), 0);
  if (!max) return <Empty icon="card">No payments in this range.</Empty>;
  const every = Math.ceil(rows.length / 16);
  const h = rows[hover];
  const total = rows.reduce((n, r) => n + r.collected, 0);
  const best = rows.reduce((b, r) => (r.collected > (b?.collected ?? 0) ? r : b), null);
  const days = rows.filter((r) => r.collected).length;
  return (
    <div className="bars-wrap">
      <div className="rp-chart-sum">
        <span><b>{money(total)}</b> collected</span>
        <span>{days} day{days === 1 ? '' : 's'} with payments</span>
        {best && <span>Best day {best.label} · {money(best.collected)}</span>}
      </div>
      <div className="bars rp-bars" role="img" aria-label={`Collections per day, highest ${money(max)}`}>
        {rows.map((r, i) => (
          <div
            key={r.date}
            className={`bar-slot${hover === i ? ' on' : ''}`}
            tabIndex={0}
            aria-label={`${r.label}: ${money(r.collected)}`}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
          >
            <span className="bar" style={{ height: `${(r.collected / max) * 100}%` }} />
          </div>
        ))}
        <span className="rp-grid top" aria-hidden="true"><i>{money(max)}</i></span>
        <span className="rp-grid mid" aria-hidden="true"><i>{money(Math.round(max / 2))}</i></span>
        {h && (
          <div className="bar-tip" role="tooltip" style={{ left: `${((hover + 0.5) / rows.length) * 100}%` }}>
            <strong>{h.label} · {money(h.collected)}</strong>
            {METHODS.filter(([k]) => h[k]).map(([k, l]) => <span key={k}>{l} {money(h[k])}</span>)}
            {h.refunds > 0 && <span>Refunds −{money(h.refunds)}</span>}
          </div>
        )}
      </div>
      <div className="bars-axis" aria-hidden="true">
        {rows.map((r, i) => <span key={r.date}>{i % every === 0 ? Number(r.date.slice(8)) : ''}</span>)}
      </div>
    </div>
  );
}

function Mix({ rows }) {
  const top = rows.filter((s) => s.appointments).slice(0, 5);
  const rest = rows.filter((s) => s.appointments).slice(5).reduce((n, s) => n + s.share, 0);
  if (!top.length) return <Empty icon="chart">No appointments in this range.</Empty>;
  return (
    <ul className="mix">
      {[...top.map((s) => [s.id, s.name, s.share]), ...(rest > 0 ? [['other', 'Other', Math.round(rest * 10) / 10]] : [])].map(([id, name, share]) => (
        <li key={id}>
          <span className="mix-row"><span>{name}</span><span>{pct(share)}</span></span>
          <span className="mix-track"><span style={{ width: `${share}%` }} /></span>
        </li>
      ))}
    </ul>
  );
}

const Table = ({ head, children, foot, className }) => (
  <ListTable className={className}>
      <thead><tr>{head.map(([l, num]) => <th key={l} scope="col" className={num ? 'num' : undefined}>{l}</th>)}</tr></thead>
      <tbody>{children}</tbody>
      {foot}
    </ListTable>
);

function PractitionerTable({ rows, money }) {
  if (!rows.length) return <Empty icon="users">Nothing in this range.</Empty>;
  return (
    <Table className="rp-pr" head={[['Practitioner'], ['Appointments', 1], ['Completed', 1], ['No-shows', 1], ['Cancelled', 1], ['Invoiced', 1], ['Collected', 1]]}>
      {rows.map((p) => (
        <tr key={p.id}>
          <td className="rp-name"><b>{p.name}</b>{p.appointments > 0 && <span className="rp-done-bar" aria-hidden="true"><span style={{ width: `${Math.round((p.completed / p.appointments) * 100)}%` }} /></span>}</td><td className="num">{p.appointments}</td><td className="num">{p.completed}</td><td className="num">{p.noShows}</td>
          <td className="num">{p.cancelled}</td><td className="num">{money(p.invoiced)}</td><td className="num"><b>{money(p.collected)}</b></td>
        </tr>
      ))}
    </Table>
  );
}

function ApptTable({ rows, empty }) {
  if (!rows.length) return <Empty icon="calendar">{empty}</Empty>;
  return (
    <Table className="rp-ap" head={[['Date'], ['Time'], ['Patient'], ['Service'], ['Practitioner'], ['Source'], ['Status']]}>
      {rows.map((a) => (
        <tr key={a.id}>
          <td className="nowrap">{shortDay(a.date)}</td><td className="nowrap muted">{a.time}</td><td><b>{a.patient}</b></td><td>{a.service}</td><td>{a.practitioner}</td><td>{a.sourceLabel}</td>
          <td><span className={`badge ${STATUS_TONE[a.status] ?? 'muted'}`}>{a.statusLabel}</span>{a.depositOutcome === 'kept' && <span className="muted small block">Deposit kept</span>}</td>
        </tr>
      ))}
    </Table>
  );
}

export default function Reports() {
  const { to, user, api } = useClinic();
  const meta = useClinicMeta();
  const [exportError, setExportError] = useState(null);
  const [tab, setTab] = useState('overview');
  const [preset, setPreset] = useState('this_month');
  const [custom, setCustom] = useState(null);
  const [filters, setFilters] = useState({ practitioner: '', service: '', source: '' });
  const [today, setToday] = useState(null);
  const range = today ? rangeOf(preset, today, custom ?? { from: `${today.slice(0, 8)}01`, to: today }) : { from: '', to: '' };
  const qs = new URLSearchParams({ from: range.from, to: range.to, ...filters }).toString();
  const { data, error, reload } = useClinicData(`/reports?${qs}`);
  // The sections beside the main report load when they are opened.
  const extra = SECTIONS[tab];
  const section = useClinicData(extra && today ? `/reports/sections/${tab}?${qs}` : null);
  const sec = extra && section.data?.section === tab ? section.data : null;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (data && !today) setToday(data.range.today);
  if (error && !data) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;

  const o = data.overview;
  // Everyone's attendance needs its own permission: seeing all reports isn't enough.
  const attendance = meta.modules?.attendance && ['view', 'manage'].includes(user.permissions?.['attendance.staff']);
  const groups = attendance ? GROUPS : GROUPS.map(([l, tabs]) => [l, tabs.filter(([k]) => k !== 'attendance')]);
  const datesOnly = !!extra?.datesOnly;
  const label = TABS.find(([k]) => k === tab)[1];
  const group = groups.find(([, tabs]) => tabs.some(([k]) => k === tab));
  const named = (list, id, key = 'id') => list.find((x) => x[key] === id)?.name ?? list.find((x) => x[key] === id)?.label;
  const filterLine = [
    `${longDate(data.range.from)} to ${longDate(data.range.to)}`,
    !datesOnly && data.filters.practitioner && named(data.options.practitioners, data.filters.practitioner),
    !datesOnly && data.filters.service && named(data.options.services, data.filters.service),
    !datesOnly && data.filters.source && named(data.options.sources, data.filters.source, 'key'),
  ].filter(Boolean).join(' · ');
  const save = (name, [head, rows]) => download(`report-${name}-${data.range.from}-to-${data.range.to}.csv`, head, rows);
  /** Everyone's attendance leaves the app only once it is in the audit log. */
  const logged = async (what, then) => {
    setExportError(null);
    try {
      then(tab === 'attendance' ? await api(`/attendance/export?${new URLSearchParams({ from: data.range.from, to: data.range.to, what })}`) : null);
    } catch (err) {
      setExportError(err);
    }
  };
  const exportCsv = () => logged('summary', () => save(tab, extra ? extra.csv(sec) : csvOf(tab, data)));
  const exportPdf = () => logged('pdf', () => window.print());
  const exportDays = () => logged('days', (r) => save('attendance-days', attendanceDays(r.rows)));
  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));
  const choosePreset = (e) => {
    if (e.target.value === 'custom' && !custom) setCustom({ from: data.range.from, to: data.range.to });
    setPreset(e.target.value);
  };

  return (
    <div className="page desk-page reports-page pk-page">
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="sub">{data.own ? 'Your own figures' : 'How the clinic is doing'} · money counts confirmed payments only.</p>
        </div>
        <div className="head-actions no-print">
          <button type="button" className="btn" disabled={!!extra && !sec} onClick={exportCsv}><Icon name="download" size={15} /> Export CSV</button>
          <button type="button" className="btn" disabled={!!extra && !sec} onClick={exportPdf}><Icon name="file" size={15} /> Export PDF</button>
        </div>
      </div>

      <div className="tabs pk-tabs rp-groups no-print" role="tablist" aria-label="Report">
        {groups.map(([l, tabs]) => (
          <button key={l} type="button" role="tab" aria-selected={group[0] === l} className={group[0] === l ? 'on' : ''} onClick={() => group[0] !== l && setTab(tabs[0][0])}>{l}</button>
        ))}
      </div>
      {group[1].length > 1 && (
        <div className="rp-sub no-print" role="tablist" aria-label={`${group[0]} reports`}>
          {group[1].map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      )}
      <p className="print-only"><strong>{label}</strong> · {filterLine}</p>

      <div className="report-filters pk-toolbar pk-filters no-print">
        <div className="field">
          <label htmlFor="r-range">Date range</label>
          <select id="r-range" className="input" value={preset} onChange={choosePreset}>
            <option value="today">Today</option>
            <option value="this_month">This month</option>
            <option value="last_month">Last month</option>
            <option value="custom">Custom</option>
          </select>
        </div>
        {preset === 'custom' && (
          <>
            <div className="field"><label htmlFor="r-from">From</label><input id="r-from" type="date" className="input" value={range.from} onChange={(e) => e.target.value && setCustom((c) => clamp({ ...c, from: e.target.value }, 'from'))} /></div>
            <div className="field"><label htmlFor="r-to">To</label><input id="r-to" type="date" className="input" value={range.to} onChange={(e) => e.target.value && setCustom((c) => clamp({ ...c, to: e.target.value }, 'to'))} /></div>
          </>
        )}
        {!data.own && !datesOnly && (
          <div className="field">
            <label htmlFor="r-pract">Practitioner</label>
            <select id="r-pract" className="input" value={filters.practitioner} onChange={set('practitioner')}>
              <option value="">All</option>
              {data.options.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}
        {!datesOnly && <div className="field">
          <label htmlFor="r-service">Service</label>
          <select id="r-service" className="input" value={filters.service} onChange={set('service')}>
            <option value="">All</option>
            {data.options.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>}
        {!datesOnly && <div className="field">
          <label htmlFor="r-source">Booking source</label>
          <select id="r-source" className="input" value={filters.source} onChange={set('source')}>
            <option value="">All (online, desk, walk-in)</option>
            {data.options.sources.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </div>}
      </div>
      {tab !== 'receivables' && <div className="rp-range no-print">
        <Icon name="calendar" size={15} />
        <span><b>{shortDay(data.range.from)}{data.range.from !== data.range.to ? ` – ${longDate(data.range.to)}` : `, ${data.range.from.slice(0, 4)}`}</b>
          {datesOnly ? null : (data.filters.practitioner || data.filters.service || data.filters.source) ? ` · ${filterLine.split(' · ').slice(1).join(' · ')}` : ' · everyone, all services and sources'}</span>
        {(filters.practitioner || filters.service || filters.source || preset !== 'this_month') && (
          <button type="button" className="linklike small" onClick={() => { setFilters({ practitioner: '', service: '', source: '' }); setPreset('this_month'); }}>Clear filters</button>
        )}
      </div>}
      {error && <div className="mb-16"><ErrorBox error={error} onRetry={reload} /></div>}
      {exportError && <div className="mb-16"><ErrorBox error={exportError} /></div>}

      {extra && (section.error ? <ErrorBox error={section.error} onRetry={section.reload} /> : sec ? <ReportSection name={tab} data={sec} money={money}>{tab === 'attendance' && <button type="button" className="btn sm no-print" onClick={exportDays}><Icon name="download" size={15} /> Day by day CSV</button>}</ReportSection> : <Loading inline />)}

      {tab === 'overview' && (
        <>
          <Tiles className="five" items={[
            { label: 'Appointments', value: o.appointments, sub: `${pct(o.onlineShare)} booked online`, icon: 'calendar', tone: 'blue' },
            { label: 'No-show rate', value: pct(o.noShowRate), sub: `${o.noShows} no-show${o.noShows === 1 ? '' : 's'}`, icon: 'alert', tone: 'amber' },
            { label: 'Collected', value: money(o.collected), sub: `${pct(o.reconciledShare)} reconciled`, icon: 'card', tone: 'teal' },
            { label: 'Receivables', value: money(o.receivables), sub: `${o.openInvoices} invoice${o.openInvoices === 1 ? '' : 's'} open`, icon: 'receipt', tone: 'violet' },
            { label: 'Refunds', value: money(o.refunds), sub: [`${o.refundCount} paid out`, o.refundsToPay > 0 && `${money(o.refundsToPay)} to pay out`, o.refundsToApprove > 0 && `${money(o.refundsToApprove)} to approve`].filter(Boolean).join(' · '), icon: 'refund', tone: 'red' },
          ]} />
          <div className="two-col report-cols mt-16">
            <section className="card" aria-labelledby="chart-title">
              <CardHead id="chart-title" icon="chart" title="Daily collections"><span className="muted small">Confirmed payments</span></CardHead>
              <CollectionsChart rows={data.daily.rows} money={money} />
            </section>
            <section className="card" aria-labelledby="mix-title">
              <CardHead id="mix-title" icon="layers" tone="violet" title="Service mix" />
              <Mix rows={data.serviceMix} />
            </section>
          </div>
          <section className="card mt-16" aria-labelledby="pr-title">
            <CardHead id="pr-title" icon="users" tone="teal" title="Practitioner revenue and attendance" />
            <PractitionerTable rows={data.practitioners} money={money} />
          </section>
        </>
      )}

      {tab === 'appointments' && (
        <section className="card" aria-labelledby="ap-title">
          <CardHead id="ap-title" icon="calendar" title={`Appointments · ${data.appointments.total}`} />
          <div className="rp-chips">
            {data.appointments.byStatus.filter((s) => s.count).map((s) => <span key={s.label} className="rp-chip">{s.label} <b>{s.count}</b></span>)}
            {data.appointments.bySource.length > 0 && <span className="rp-chip-sep" aria-hidden="true" />}
            {data.appointments.bySource.map((s) => <span key={s.label} className="rp-chip src">{s.label} <b>{s.count}</b></span>)}
          </div>
          <ApptTable rows={data.appointments.rows} empty="No appointments in this range." />
          {data.appointments.truncated && <p className="muted small mt-8">Showing the first 1,000. Export CSV has the same rows; narrow the range for the rest.</p>}
        </section>
      )}

      {tab === 'no-shows' && (
        <section className="card" aria-labelledby="ns-title">
          <CardHead id="ns-title" icon="alert" tone="amber" title={`No-shows · ${data.noShows.count}`} />
          <p className="muted small">{pct(data.noShows.rate)} of {o.appointments} booked appointments (cancelled ones not counted).</p>
          <ApptTable rows={data.noShows.rows} empty="No no-shows in this range." />
        </section>
      )}

      {tab === 'collections' && (
        <section className="card" aria-labelledby="dc-title">
          <CardHead id="dc-title" icon="card" tone="teal" title="Daily collections" />
          <p className="muted small">Desk payments and gateway-confirmed online payments, less refunds paid out. Pending online payments aren’t counted.</p>
          <Table
            head={[['Day'], ...METHODS.map(([, l]) => [l, 1]), ['Refunds', 1], ['Net', 1]]}
            foot={<tfoot><tr><td><strong>Total</strong></td>{METHODS.map(([k]) => <td key={k} className="num">{money(data.daily.totals[k])}</td>)}<td className="num">{money(data.daily.totals.refunds ? -data.daily.totals.refunds : 0)}</td><td className="num"><strong>{money(data.daily.totals.net)}</strong></td></tr></tfoot>}
          >
            {data.daily.rows.map((r) => (
              <tr key={r.date} className={r.collected || r.refunds ? undefined : 'muted'}>
                <td>{r.label}</td>
                {METHODS.map(([k]) => <td key={k} className="num">{money(r[k])}</td>)}
                <td className="num">{r.refunds ? money(-r.refunds) : money(0)}</td>
                <td className="num">{money(r.net)}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}

      {tab === 'receivables' && (
        <section className="card" aria-labelledby="rc-title">
          <CardHead id="rc-title" icon="receipt" tone="violet" title={`Receivables · ${money(data.receivables.total)}`} />
          <p className="muted small">Owed now, on issued invoices; the date range doesn’t apply.</p>
          <Tiles className="four flat mt-8 mb-16" items={data.receivables.buckets.map((b) => (
            { label: b.label, value: money(b.amount), sub: `${b.count} invoice${b.count === 1 ? '' : 's'}` }
          ))} />
          {data.receivables.rows.length === 0 ? <Empty icon="check">Nothing is owed.</Empty> : (
            <Table className="rp-rc" head={[['Invoice'], ['Patient'], ['Practitioner'], ['Issued'], ['Days', 1], ['Total', 1], ['Due', 1]]}>
              {data.receivables.rows.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.number}</b></td><td><Link to={to(`patients/${r.patientId}`)}>{r.patient}</Link></td><td>{r.practitioner}</td><td>{shortDay(r.issued)}</td>
                  <td className="num"><span className={`rp-age ${ageTone(r.days)}`}>{r.days} day{r.days === 1 ? '' : 's'}</span></td><td className="num">{money(r.total)}</td><td className="num"><b className="pk-owed">{money(r.due)}</b></td>
                </tr>
              ))}
            </Table>
          )}
        </section>
      )}

      {tab === 'practitioners' && (
        <section className="card" aria-labelledby="pt-title">
          <CardHead id="pt-title" icon="users" tone="teal" title="Practitioner revenue" />
          <p className="muted small">Invoiced: invoices issued in the range. Collected: confirmed payments in the range for their appointments.</p>
          <PractitionerTable rows={data.practitioners} money={money} />
        </section>
      )}

      {tab === 'services' && (
        <section className="card" aria-labelledby="sm-title">
          <CardHead id="sm-title" icon="layers" tone="violet" title="Service mix" />
          <p className="muted small">Share of booked appointments (not cancelled); invoiced from invoice lines issued in the range.</p>
          {data.serviceMix.length === 0 ? <Empty icon="layers">Nothing in this range.</Empty> : (
            <Table head={[['Service'], ['Appointments', 1], ['Share', 1], ['Invoiced', 1]]}>
              {data.serviceMix.map((s) => (
                <tr key={s.id}><td className="rp-name"><b>{s.name}</b><span className="rp-done-bar violet" aria-hidden="true"><span style={{ width: `${s.share}%` }} /></span></td><td className="num">{s.appointments}</td><td className="num">{pct(s.share)}</td><td className="num">{money(s.invoiced)}</td></tr>
              ))}
            </Table>
          )}
        </section>
      )}
    </div>
  );
}
