// The sections of Reports that load when their tab is opened (server: reportSections.js): tax, discounts,
// cancellations, new and returning patients, busiest hours, waiting time, booked hours and staff attendance. Each is one
// table, with its totals above it, and exports to CSV like the other tabs.
import { ColumnChart, SrTable } from '../components/charts.jsx';
import { CardHead, Empty, ListTable, Tiles } from './pageKit.jsx';
import '../styles/billing-reports.css';

const pct = (n) => `${n}%`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const hourOf = (h) => `${String(h).padStart(2, '0')}:00`;
/** 95 → "1 h 35 min". */
const duration = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
const inHours = (m) => Math.round((m / 60) * 100) / 100;
const taxName = (r) => (r.rate ? `${r.name} ${r.rate}%` : r.name);

function Table({ head, className = 'rp-two', children, foot }) {
  return (
    <ListTable className={className}>
      <thead><tr>{head.map(([l, num]) => <th key={l} scope="col" className={num ? 'num' : undefined}>{l}</th>)}</tr></thead>
      <tbody>{children}</tbody>
      {foot}
    </ListTable>
  );
}
// A total row has no header above it on a phone, so its figures carry their own label.
const Num = ({ children, strong, label }) => <td className="num nowrap" data-label={label}>{strong ? <b>{children}</b> : children}</td>;

// One hue from light to dark: the more bookings, the darker. The last two carry white text.
const SHADES = ['#ddf1f0', '#9ddedb', '#11c2ba', '#0b807b', '#085e5a'];
const shadeOf = (n, max) => Math.min(SHADES.length - 1, Math.floor(((n - 1) / Math.max(1, max)) * SHADES.length));

/** Hours down, weekdays across: seven columns fit a phone. */
function HoursTable({ d }) {
  const max = Math.max(...d.rows.flatMap((r) => r.counts));
  return (
    <div className="rp-heat-wrap">
      <table className="rp-heat">
        <caption className="sr-only">Bookings by hour and weekday</caption>
        <thead><tr><th scope="col"><span className="sr-only">Hour</span></th>{d.rows.map((r) => <th key={r.day} scope="col" aria-label={r.day}>{r.day.slice(0, 3)}</th>)}<th scope="col">Total</th></tr></thead>
        <tbody>
          {d.hours.map((h, i) => (
            <tr key={h}>
              <th scope="row">{hourOf(h)}</th>
              {d.rows.map((r) => {
                const n = r.counts[i];
                const s = n ? shadeOf(n, max) : -1;
                return <td key={r.day} className={s < 0 ? 'none' : s > 2 ? 'dark' : undefined} style={s < 0 ? undefined : { background: SHADES[s] }}>{n || '–'}</td>;
              })}
              <td className="sum">{d.rows.reduce((t, r) => t + r.counts[i], 0)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th scope="row">Total</th>{d.rows.map((r) => <td key={r.day} className="sum">{r.total}</td>)}<td className="sum">{d.total}</td></tr></tfoot>
      </table>
    </div>
  );
}

/** Every finished day of the attendance report, one line each: [head, rows]. */
export const attendanceDays = (rows) => [
  ['Day', 'Name', 'Role', 'Expected', 'Check-ins', 'Hours worked', 'Status', 'Minutes late', 'Minutes left early'],
  rows.map((d) => [d.date, d.name, d.role, d.expected.map((s) => `${s.from}–${s.to}`).join(', '), d.times, inHours(d.workedMinutes), d.statusLabel, d.late || '', d.early || '']),
];

/** key: { label, icon, tone, note, empty, isEmpty?, action?, datesOnly?, csv(d) → [head, rows], body(d, money) } */
export const SECTIONS = {
  attendance: {
    label: 'Attendance', icon: 'clipboardCheck', tone: 'teal', empty: 'No finished days of attendance in this range.', datesOnly: true,
    note: 'Finished days only, so today isn’t in it. Present includes late days and those without a check-out, whose hours aren’t counted until they are corrected.',
    csv: (d) => [
      ['Name', 'Role', 'Days expected', 'Present', 'Late', 'Left early', 'Absent', 'On leave', 'No check-out', 'Hours worked', 'Hours expected', 'Overtime hours'],
      d.rows.map((r) => [r.name, r.role, r.workingDays, r.present, r.late, r.left_early, r.absent, r.leave, r.no_check_out, inHours(r.workedMinutes), inHours(r.expectedMinutes), inHours(r.overtimeMinutes)]),
    ],
    body: (d) => (
      <Table className="rp-two rp-at" head={[['Name'], ['Days expected', 1], ['Present', 1], ['Late', 1], ['Left early', 1], ['Absent', 1], ['On leave', 1], ['No check-out', 1], ['Worked', 1], ['Expected', 1], ['Overtime', 1]]}>
        {d.rows.map((r) => (
          <tr key={r.id}>
            <td><b>{r.name}</b><span className="muted small block">{r.role}</span></td>
            <Num>{r.workingDays}</Num><Num>{r.present}</Num><Num>{r.late}</Num><Num>{r.left_early}</Num><Num>{r.absent}</Num><Num>{r.leave}</Num><Num>{r.no_check_out}</Num><Num strong>{duration(r.workedMinutes)}</Num><Num>{duration(r.expectedMinutes)}</Num><Num>{r.overtimeMinutes ? duration(r.overtimeMinutes) : 0}</Num>
          </tr>
        ))}
      </Table>
    ),
  },
  tax: {
    label: 'Tax', icon: 'receipt', tone: 'violet', empty: 'No invoices were issued in this range.',
    note: 'Tax on the invoices issued in the range, by rate. Credit notes are taken off. Paid so far: the tax in what patients have already paid on them.',
    csv: (d) => [['Tax', 'Rate %', 'Invoices', 'Taxable amount', 'Tax charged', 'Credited back', 'Net tax', 'Paid so far'], d.rows.map((r) => [r.name, r.rate, r.invoices, r.taxable, r.charged, r.credited, r.net, r.paid])],
    body: (d, money) => (
      <Table head={[['Tax'], ['Invoices', 1], ['Taxable amount', 1], ['Tax charged', 1], ['Credited back', 1], ['Net tax', 1], ['Paid so far', 1]]}
        foot={<tfoot><tr><td>Total</td><td /><Num label="Taxable amount">{money(d.totals.taxable)}</Num><Num label="Tax charged">{money(d.totals.charged)}</Num><Num label="Credited back">{money(d.totals.credited ? -d.totals.credited : 0)}</Num><Num label="Net tax">{money(d.totals.net)}</Num><Num label="Paid so far">{money(d.totals.paid)}</Num></tr></tfoot>}>
        {d.rows.map((r) => (
          <tr key={`${r.name}-${r.rate}`}>
            <td><b>{taxName(r)}</b></td><Num>{r.invoices}</Num><Num>{money(r.taxable)}</Num><Num>{money(r.charged)}</Num><Num>{money(r.credited ? -r.credited : 0)}</Num><Num strong>{money(r.net)}</Num><Num>{money(r.paid)}</Num>
          </tr>
        ))}
      </Table>
    ),
  },
  discounts: {
    label: 'Discounts', icon: 'badge', tone: 'amber', empty: 'No discounts were given in this range.',
    note: 'Discounts on the invoices issued in the range, by who gave them.',
    csv: (d) => [['Given by', 'Invoices', 'Discount', 'Average %', 'Largest %', 'Approved by a manager'], d.rows.map((r) => [r.name, r.invoices, r.discount, r.average, r.largest, r.approved])],
    body: (d, money) => (
      <>
        <Tiles className="four flat" items={[
          { label: 'Discounts given', value: money(d.totals.discount), sub: plural(d.totals.invoices, 'invoice') },
          { label: 'Share of the prices', value: pct(d.totals.share), sub: 'of everything invoiced' },
        ]} />
        <Table head={[['Given by'], ['Invoices', 1], ['Discount', 1], ['Average', 1], ['Largest', 1], ['Approved by a manager', 1]]}>
          {d.rows.map((r) => <tr key={r.id}><td><b>{r.name}</b></td><Num>{r.invoices}</Num><Num strong>{money(r.discount)}</Num><Num>{pct(r.average)}</Num><Num>{pct(r.largest)}</Num><Num>{r.approved}</Num></tr>)}
        </Table>
      </>
    ),
  },
  cancellations: {
    label: 'Cancellations', icon: 'close', tone: 'red', empty: 'Nothing was cancelled in this range.',
    note: 'Bookings in the range that were cancelled. Late: cancelled after the free-cancellation time of the booking. Moved bookings aren’t counted.',
    csv: (d) => [['Reason', 'Cancelled by', 'Cancelled', 'Share %', 'Late'], d.rows.map((r) => [r.reason, r.by, r.count, r.share, r.late])],
    body: (d) => (
      <>
        <Tiles className="four flat" items={[
          { label: 'Cancelled', value: d.totals.cancelled, sub: `${pct(d.totals.rate)} of ${plural(d.totals.booked, 'booking')}` },
          { label: 'Late', value: d.totals.late, sub: `${pct(d.totals.lateShare)} of the cancelled ones` },
          { label: 'By patients', value: d.totals.byPatient },
          { label: 'By the clinic', value: d.totals.byClinic },
        ]} />
        <Table head={[['Reason'], ['Cancelled by'], ['Cancelled', 1], ['Share', 1], ['Late', 1]]}>
          {d.rows.map((r) => <tr key={`${r.by}-${r.reason}`}><td><b>{r.reason}</b></td><td>{r.by}</td><Num strong>{r.count}</Num><Num>{pct(r.share)}</Num><Num>{r.late}</Num></tr>)}
        </Table>
      </>
    ),
  },
  patients: {
    label: 'New and returning', icon: 'users', tone: 'teal', empty: 'No patients in this range.', isEmpty: (d) => !d.totals.patients,
    note: 'New: their first visit to the clinic. Cancelled and missed bookings aren’t counted; bookings still to come in the range are.',
    csv: (d) => [['From', 'New', 'Returning', 'Patients'], d.rows.map((r) => [r.key, r.new, r.returning, r.total])],
    body: (d) => (
      <>
        <Tiles className="four flat" items={[
          { label: 'Patients', value: d.totals.patients, sub: plural(d.totals.visits, 'visit') },
          { label: 'New', value: d.totals.new, sub: pct(d.totals.newShare) },
          { label: 'Returning', value: d.totals.returning, sub: pct(Math.round((100 - d.totals.newShare) * 10) / 10) },
        ]} />
        {d.rows.length > 1 && (
          <div className="rp-chart">
            <h3>New patients by {d.step}</h3>
            <ColumnChart rows={thin(d.rows).map((r) => ({ key: r.key, short: r.short, label: r.label, count: r.new }))} unit="New patients" empty="No new patients in this range." />
            <SrTable caption={`New patients by ${d.step}`} head={['Period', 'New']} rows={d.rows.map((r) => [r.label, r.new])} />
          </div>
        )}
        <Table className="rp-line" head={[[{ day: 'Day', week: 'Week', month: 'Month' }[d.step]], ['New', 1], ['Returning', 1], ['Patients', 1]]}>
          {d.rows.map((r) => <tr key={r.key} className={r.total ? undefined : 'muted'}><td>{r.label}</td><Num>{r.new}</Num><Num>{r.returning}</Num><Num strong>{r.total}</Num></tr>)}
        </Table>
      </>
    ),
  },
  hours: {
    label: 'Busiest hours', icon: 'clock', tone: 'blue', empty: 'No bookings in this range.', isEmpty: (d) => !d.total,
    note: 'Bookings by the hour they start, cancelled ones left out. Darker is busier.',
    csv: (d) => [['Hour', ...d.rows.map((r) => r.day), 'Total'], d.hours.map((h, i) => [hourOf(h), ...d.rows.map((r) => r.counts[i]), d.rows.reduce((t, r) => t + r.counts[i], 0)])],
    body: (d) => (
      <>
        <p>Busiest: <b>{d.busiest.day}, {hourOf(d.busiest.hour)}</b> with {plural(d.busiest.count, 'booking')}.</p>
        <HoursTable d={d} />
      </>
    ),
  },
  waiting: {
    label: 'Waiting time', icon: 'clock', tone: 'amber', empty: 'No waiting times in this range.',
    note: 'From check-in to being sent in. Visits completed without “Send in” are left out.',
    csv: (d) => [['Practitioner', 'Visits', 'Average minutes', 'Longest minutes', 'Over 30 minutes'], d.rows.map((r) => [r.name, r.visits, r.average, r.longest, r.over])],
    body: (d) => (
      <>
        <Tiles className="four flat" items={[
          { label: 'Average wait', value: duration(d.totals.average), sub: plural(d.totals.visits, 'visit') },
          { label: 'Longest wait', value: duration(d.totals.longest) },
          { label: 'Over 30 minutes', value: d.totals.over, sub: plural(d.totals.over, 'visit') },
        ]} />
        <Table head={[['Practitioner'], ['Visits', 1], ['Average', 1], ['Longest', 1], ['Over 30 min', 1]]}>
          {d.rows.map((r) => <tr key={r.id}><td><b>{r.name}</b></td><Num>{r.visits}</Num><Num strong>{duration(r.average)}</Num><Num>{duration(r.longest)}</Num><Num>{r.over}</Num></tr>)}
        </Table>
      </>
    ),
  },
  booked: {
    label: 'Booked hours', icon: 'calendarCheck', tone: 'teal', empty: 'No practitioners to show.',
    note: 'How much of the working hours is booked. Leave, changed days and clinic holidays are taken off; earlier weeks use today’s weekly hours.',
    csv: (d) => [['Practitioner', 'Working hours', 'Booked hours', 'Free hours', 'Booked %'], d.rows.map((r) => [r.name, inHours(r.working), inHours(r.booked), inHours(r.free), r.share])],
    body: (d) => (
      <Table head={[['Practitioner'], ['Working hours', 1], ['Booked', 1], ['Free', 1], ['Booked share', 1]]}
        foot={d.rows.length > 1 ? <tfoot><tr><td>Total</td><Num label="Working hours">{duration(d.totals.working)}</Num><Num label="Booked">{duration(d.totals.booked)}</Num><Num label="Free">{duration(d.totals.free)}</Num><Num label="Booked share">{pct(d.totals.share)}</Num></tr></tfoot> : null}>
        {d.rows.map((r) => (
          <tr key={r.id}>
            <td className="rp-name"><b>{r.name}</b><span className="rp-done-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, r.share)}%` }} /></span></td>
            <Num>{duration(r.working)}</Num><Num>{duration(r.booked)}</Num><Num>{duration(r.free)}</Num><Num strong>{pct(r.share)}</Num>
          </tr>
        ))}
      </Table>
    ),
  },
};

/** At most eight labels under the columns, so they don't run into each other. */
function thin(rows) {
  const every = Math.ceil(rows.length / 8);
  return rows.map((r, i) => (i % every ? { ...r, short: '' } : r));
}

export default function ReportSection({ name, data, money, children }) {
  const s = SECTIONS[name];
  const empty = s.isEmpty ? s.isEmpty(data) : !data.rows.length;
  return (
    <section className="card rp-sec" aria-labelledby="sec-title">
      <CardHead id="sec-title" icon={s.icon} tone={s.tone} title={s.label}>{!empty && children}</CardHead>
      <p className="muted small rp-note">{s.note}</p>
      {empty ? <Empty icon={s.icon}>{s.empty}</Empty> : s.body(data, money)}
    </section>
  );
}
