// The Dashboard of staff who don't get the clinic-wide one (GET /home/mine): count tiles and two charts for their
// own job. Practitioners: their own day, open plans, visits and top services. Nurses and assistants: the patients of
// the practitioners they assist, and their tasks. Reception (and anyone else): arrivals, walk-ins, bills to collect,
// follow-ups to book, bookings and today by status. Lab and pharmacy staff: what waits at each step of their work. Each tile opens its page when the person may see it.
import { useEffect } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Stat } from '../components/ui.jsx';
import { BarList, ChartCard, ColumnChart, SrTable } from '../components/charts.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { granted, useClinicMeta } from './ClinicLayout.jsx';
import { formatMoney } from './desk/deskKit.jsx';
import { BookingsChart, SERIES, rangeLabel } from './HomeCharts.jsx';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const columnsOf = (days, key) => days.map((d) => ({ key: d.date, short: String(Number(d.date.slice(8, 10))), label: d.label, count: d[key] }));

function Tiles({ tiles }) {
  const { user, to } = useClinic();
  const may = (t) => t.path && (!t.perm || granted(user.permissions?.[t.perm])) && (!t.when || t.when(user));
  return (
    <div className="stats kpis hc-counts">
      {tiles.map((t) => {
        const stat = <Stat icon={t.icon} tone={t.tone} label={t.label} value={t.value} hint={t.hint} />;
        return may(t)
          ? <Link key={t.key} to={to(t.path)} className="stat-link" aria-label={`${t.label}: ${t.value}, ${t.hint}`}>{stat}</Link>
          : <div key={t.key}>{stat}</div>;
      })}
    </div>
  );
}

function StatusCard({ data }) {
  const rows = data.todayByStatus.statuses;
  return (
    <ChartCard
      id="md-status" icon="users" tone="warn" title="Today by status"
      value={data.todayByStatus.total} sub={data.todayByStatus.total === 1 ? 'appointment today, not counting cancelled' : 'appointments today, not counting cancelled'}
      table={<SrTable caption="Today by status" head={['Status', 'Appointments']} rows={rows.map((s) => [s.label, s.count])} />}
    >
      <BarList rows={rows} label="Appointments" />
    </ChartCard>
  );
}

function Practitioner({ data }) {
  const c = data.counts;
  const v = data.visits;
  const monthName = new Date(`${data.topServices.from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
  return (
    <>
      <Tiles tiles={[
        { key: 'today', icon: 'sun', tone: 'primary', label: 'My patients today', value: c.today, hint: c.today ? `${c.done} seen so far` : 'no one booked today', path: 'my-visits' },
        { key: 'tosee', icon: 'clock', tone: 'warn', label: 'Still to see', value: c.toSee, hint: c.waiting ? `${c.waiting} waiting now` : 'no one waiting', path: 'my-visits' },
        { key: 'done', icon: 'check', tone: 'success', label: 'Done today', value: c.done, hint: c.inTreatment ? `${c.inTreatment} in treatment` : 'visits finished today', path: 'my-visits' },
        { key: 'plans', icon: 'clipboard', tone: 'violet', label: 'Open plans', value: c.plans, hint: c.plansWaiting ? `${c.plansWaiting} waiting for the patient` : 'none waiting for the patient', path: 'treatment-plans', perm: 'clinical.write' },
      ]} />
      <div className="hc-grid">
        <ChartCard
          id="md-visits" icon="activity" tone="primary" title="My visits, last 14 days"
          value={v.total} sub={`${rangeLabel(v.days)} · ${v.completed} completed`}
          table={<SrTable caption="My visits by day" head={['Day', 'Booked', 'Completed']} rows={v.days.map((d) => [d.label, d.total, d.completed])} />}
        >
          <ColumnChart rows={columnsOf(v.days, 'total')} unit="Visits" empty="No visits in the last 14 days." />
        </ChartCard>
        <ChartCard
          id="md-services" icon="layers" tone="violet" title="My top services this month"
          value={data.topServices.appointments} sub={`${data.topServices.appointments === 1 ? 'appointment' : 'appointments'} in ${monthName} so far`}
          table={<SrTable caption={`My top services in ${monthName}`} head={['Service', 'Booked']} rows={data.topServices.services.map((s) => [s.name, s.count])} />}
        >
          <BarList rows={data.topServices.services} label="Booked" empty="No bookings this month yet." />
        </ChartCard>
      </div>
    </>
  );
}

function Nurse({ data }) {
  const c = data.counts;
  const t = data.tasks;
  return (
    <>
      <Tiles tiles={[
        { key: 'today', icon: 'sun', tone: 'primary', label: 'Patients today', value: c.today, hint: 'with the practitioners you assist', path: 'today', perm: 'calendar.view' },
        { key: 'waiting', icon: 'clock', tone: 'warn', label: 'Waiting now', value: c.waiting, hint: c.waiting ? 'arrived, not yet seen' : 'no one waiting', path: 'today', perm: 'calendar.view' },
        { key: 'treat', icon: 'stethoscope', tone: 'violet', label: 'In treatment', value: c.inTreatment, hint: `${c.done} done today`, path: 'today', perm: 'calendar.view' },
        { key: 'tasks', icon: 'listChecks', tone: 'success', label: 'My tasks today', value: c.tasksToday, hint: c.tasksToday ? 'due today, still open' : 'nothing due today', path: 'tasks' },
        { key: 'overdue', icon: 'bell', tone: 'danger', label: 'Overdue tasks', value: c.tasksOverdue, hint: c.tasksOverdue ? 'past their time' : 'none overdue', path: 'tasks' },
      ]} />
      <div className="hc-grid">
        <StatusCard data={data} />
        <ChartCard
          id="md-tasks" icon="listChecks" tone="success" title="My tasks, last 14 days"
          value={t.done} sub={`${rangeLabel(t.days)} · done of ${plural(t.total, 'task', 'tasks')} due`}
          table={<SrTable caption="My tasks by day" head={['Day', 'Done', 'Couldn’t do', 'Open']} rows={t.days.map((d) => [d.label, d.done, d.notDone, d.open])} />}
        >
          <ColumnChart rows={columnsOf(t.days, 'done')} unit="Done" empty="No tasks were due in the last 14 days." />
        </ChartCard>
      </div>
    </>
  );
}

function Desk({ data, money, emergency }) {
  const c = data.counts;
  const b = data.bookings;
  const online = b.sources.find((s) => s.key === 'online').count;
  return (
    <>
      <Tiles tiles={[
        { key: 'today', icon: 'sun', tone: 'primary', label: 'Today', value: c.today, hint: `${c.done} completed so far`, path: 'today', perm: 'calendar.view' },
        { key: 'waiting', icon: 'clock', tone: 'warn', label: 'Waiting now', value: c.waiting, hint: c.toSee - c.waiting ? `${c.toSee - c.waiting} still to arrive` : 'no one else to arrive', path: 'today', perm: 'calendar.view' },
        { key: 'walkins', icon: 'users', tone: 'violet', label: 'Walk-ins today', value: c.walkIns, hint: c.walkIns ? 'seen without a booking' : 'none yet', path: 'today', perm: 'calendar.view' },
        ...(c.unpaid ? [{ key: 'unpaid', icon: 'receipt', tone: 'danger', label: 'Unpaid bills', value: money(c.unpaid.due), hint: c.unpaid.count ? `${plural(c.unpaid.count, 'invoice', 'invoices')} to collect` : 'all paid', path: 'invoices', perm: 'billing.invoices' }] : []),
        { key: 'recalls', icon: 'calendarCheck', tone: 'success', label: 'Follow-ups to book', value: c.recalls, hint: c.recalls ? 'patients due a next visit' : 'none due', path: 'today', perm: 'calendar.view' },
      ]} />
      {emergency}
      <div className="hc-grid">
        <ChartCard
          id="md-bookings" icon="activity" tone="primary" title="Bookings, last 14 days"
          value={b.total} sub={`${rangeLabel(b.days)} · ${b.total ? Math.round((online / b.total) * 100) : 0}% booked online`}
          legend={(
            <ul className="hc-legend">
              {SERIES.map((s) => {
                const src = b.sources.find((x) => x.key === s.key);
                return <li key={s.key}><i style={{ background: s.color }} />{src.label} <b>{src.count}</b></li>;
              })}
            </ul>
          )}
          table={<SrTable caption="Bookings by day" head={['Day', ...b.sources.map((s) => s.label), 'Total']} rows={b.days.map((d) => [d.label, d.online, d.desk, d.walk_in, d.total])} />}
        >
          <BookingsChart data={b} />
        </ChartCard>
        <StatusCard data={data} />
      </div>
    </>
  );
}

/** The lab: what waits at each step. Each tile opens that list. */
function Lab({ c }) {
  if (!c) return <p className="alert info">The lab is turned off for this clinic.</p>;
  const orders = (n) => (n === 1 ? 'order' : 'orders');
  return (
    <Tiles tiles={[
      { key: 'urgent', icon: 'alert', tone: 'danger', label: 'Urgent', value: c.urgent, hint: c.urgent ? 'not released yet, listed first' : 'none open', path: 'lab/orders' },
      { key: 'new', icon: 'clipboard', tone: 'primary', label: 'New', value: c.new, hint: `${orders(c.new)} to accept`, path: 'lab/orders?tab=new' },
      { key: 'collect', icon: 'stack', tone: 'warn', label: 'To collect', value: c.collect, hint: `${orders(c.collect)} waiting for a sample`, path: 'lab/orders?tab=collect' },
      { key: 'results', icon: 'activity', tone: 'violet', label: 'To enter', value: c.results, hint: `${orders(c.results)} ready for results`, path: 'lab/orders?tab=results' },
      { key: 'check', icon: 'clipboardCheck', tone: 'warn', label: 'To check', value: c.check, hint: `${orders(c.check)} to release`, path: 'lab/orders?tab=check' },
      { key: 'released', icon: 'check', tone: 'success', label: 'Released today', value: c.releasedToday, hint: `${orders(c.releasedToday)} finished`, path: 'lab/orders?tab=released' },
    ]} />
  );
}

/** The pharmacy: prescriptions waiting, and stock that needs attention. */
function Pharmacy({ c }) {
  if (!c) return <p className="alert info">The pharmacy is turned off for this clinic.</p>;
  return (
    <Tiles tiles={[
      { key: 'waiting', icon: 'file', tone: 'primary', label: 'To dispense', value: c.waiting, hint: c.partial ? `${c.partial} more partly dispensed` : 'prescriptions waiting', path: 'prescriptions', perm: 'pharmacy.dispense' },
      { key: 'today', icon: 'check', tone: 'success', label: 'Dispensed today', value: c.today, hint: c.today === 1 ? 'prescription' : 'prescriptions', path: 'prescriptions?tab=done', perm: 'pharmacy.dispense' },
      { key: 'low', icon: 'bell', tone: 'warn', label: 'Low stock', value: c.low, hint: c.low ? 'at or under the reorder level' : 'nothing to reorder', path: 'stock?show=low', perm: 'pharmacy.stock' },
      { key: 'expiring', icon: 'clock', tone: 'warn', label: 'Expiring soon', value: c.expiring, hint: 'medicines, within 60 days', path: 'stock?show=expiring', perm: 'pharmacy.stock' },
      { key: 'expired', icon: 'alert', tone: 'danger', label: 'Expired', value: c.expired, hint: c.expired ? 'take off the shelf' : 'none on the shelf', path: 'stock?show=expired', perm: 'pharmacy.stock' },
      { key: 'incoming', icon: 'download', tone: 'violet', label: 'Deliveries to come', value: c.incoming, hint: c.submitted ? `${c.submitted} more waiting for approval` : 'approved orders', path: 'purchase-orders?tab=incoming', perm: 'pharmacy.stock' },
    ]} />
  );
}

export default function MyDashboard({ emergency = null }) {
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/home/mine');
  // Today's figures move with the queue: refresh every minute.
  useEffect(() => {
    const t = setInterval(() => reload({ background: true }), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="mb-16"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <div className="hc-grid hc-loading" aria-busy="true">{[0, 1].map((i) => <div key={i} className="card hc-card hc-skeleton" />)}</div>;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  return (
    <section className="hc md" aria-label="Your overview">
      {data.kind === 'practitioner' && <Practitioner data={data} />}
      {data.kind === 'nurse' && <Nurse data={data} />}
      {data.kind === 'lab' && <Lab c={data.lab} />}
      {data.kind === 'pharmacy' && <Pharmacy c={data.pharmacy} />}
      {data.kind === 'desk' && <Desk data={data} money={money} emergency={emergency} />}
    </section>
  );
}
