// The clinic home's overview (A01): four charts drawn in plain SVG and HTML, from GET /home/stats. Each chart has a
// hover tooltip and a table for screen readers; the full figures are in Reports.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Stat } from '../components/ui.jsx';
import { AXIS, BarList, ChartCard, GRID, ONE, SrTable, Tip, roundTop, ticksFor, useWidth } from '../components/charts.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { granted, useClinicMeta } from './ClinicLayout.jsx';
import { formatMoney } from './desk/deskKit.jsx';

// Categorical slots 1–3 of the validated chart palette, in fixed order: one per booking source.
export const SERIES = [
  { key: 'online', color: '#257de0' },
  { key: 'desk', color: '#f47230' },
  { key: 'walk_in', color: '#00b894' },
];

const dayNum = (iso) => String(Number(iso.slice(8, 10)));
export const rangeLabel = (days) => (days.length ? `${days[0].label.replace(/^\w+ /, '')} – ${days[days.length - 1].label.replace(/^\w+ /, '')}` : '');

/** Appointments per day, stacked by source. */
export function BookingsChart({ data }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const H = 190;
  const pad = { l: 30, r: 4, t: 10, b: 22 };
  const days = data.days;
  const ticks = ticksFor(Math.max(...days.map((d) => d.total), 0), true);
  const top = ticks[ticks.length - 1];
  const plotW = Math.max(0, width - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const band = plotW / days.length;
  const barW = Math.min(24, band * 0.62);
  const y = (v) => pad.t + plotH - (v / top) * plotH;
  const a = active == null ? null : days[active];
  return (
    <div className="hc-plot" ref={ref}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth="1" shapeRendering="crispEdges" />
              <text x={pad.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="hc-tick">{t}</text>
            </g>
          ))}
          {days.map((d, i) => {
            const cx = pad.l + band * i + band / 2;
            const x = cx - barW / 2;
            const parts = SERIES.map((s) => ({ ...s, n: d[s.key] })).filter((s) => s.n > 0);
            let base = y(0);
            return (
              <g key={d.date}>
                {active === i && <rect x={pad.l + band * i} y={pad.t} width={band} height={plotH} fill="#f3f5f8" />}
                {parts.map((s, j) => {
                  const h = (s.n / top) * plotH;
                  const gap = j < parts.length - 1 ? 2 : 0;
                  const yTop = base - h;
                  const el = j === parts.length - 1
                    ? <path key={s.key} d={roundTop(x, yTop, barW, h, 4)} fill={s.color} />
                    : <rect key={s.key} x={x} y={yTop + gap} width={barW} height={Math.max(0, h - gap)} fill={s.color} />;
                  base = yTop;
                  return el;
                })}
                <text x={cx} y={H - 6} textAnchor="middle" className="hc-tick">{dayNum(d.date)}</text>
                <rect
                  x={pad.l + band * i} y={pad.t} width={band} height={plotH + pad.b} fill="transparent"
                  onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}
                />
              </g>
            );
          })}
        </svg>
      )}
      {a && (
        <Tip x={pad.l + band * active + band / 2} y={y(a.total) - 8} width={width}>
          <b>{a.label}</b>
          {SERIES.map((s) => (
            <span key={s.key} className="hc-tip-row"><i style={{ background: s.color }} />{data.sources.find((x) => x.key === s.key).label}<em>{a[s.key]}</em></span>
          ))}
          <span className="hc-tip-row total">Total<em>{a.total}</em></span>
        </Tip>
      )}
      {data.total === 0 && <p className="hc-empty">No appointments in these 14 days.</p>}
    </div>
  );
}

/** Money collected less refunds, per day. */
function RevenueChart({ data, money }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const H = 190;
  const pad = { l: 52, r: 10, t: 10, b: 22 };
  const days = data.days;
  const values = days.map((d) => d.amount);
  const lo = Math.min(0, ...values);
  const ticksUp = ticksFor(Math.max(...values, 0));
  const top = ticksUp[ticksUp.length - 1];
  const ticks = lo < 0 ? [...ticksFor(-lo).slice(1).map((t) => -t).reverse(), ...ticksUp] : ticksUp;
  const bottom = Math.min(0, ticks[0]);
  const plotW = Math.max(0, width - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const step = days.length > 1 ? plotW / (days.length - 1) : 0;
  const x = (i) => pad.l + step * i;
  const y = (v) => pad.t + plotH - ((v - bottom) / (top - bottom)) * plotH;
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join('');
  const area = `${line}L${x(values.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const compact = (v) => (Math.abs(v) >= 1000 ? new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(v) : String(v));
  const pick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round((e.clientX - box.left - pad.l) / (step || 1));
    setActive(Math.max(0, Math.min(days.length - 1, i)));
  };
  return (
    <div className="hc-plot" ref={ref}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden="true" onMouseMove={pick} onMouseLeave={() => setActive(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth="1" shapeRendering="crispEdges" />
              <text x={pad.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="hc-tick">{compact(t)}</text>
            </g>
          ))}
          {days.map((d, i) => (i % 2 === (days.length - 1) % 2 ? <text key={d.date} x={x(i)} y={H - 6} textAnchor="middle" className="hc-tick">{dayNum(d.date)}</text> : null))}
          <path d={area} fill={ONE} fillOpacity="0.1" />
          {active != null && <line x1={x(active)} x2={x(active)} y1={pad.t} y2={pad.t + plotH} stroke={AXIS} strokeWidth="1" />}
          <path d={line} fill="none" stroke={ONE} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {active != null && <circle cx={x(active)} cy={y(values[active])} r="4.5" fill={ONE} stroke="#fff" strokeWidth="2" />}
          <rect x={pad.l - step / 2} y={pad.t} width={plotW + step} height={plotH + pad.b} fill="transparent" />
        </svg>
      )}
      {active != null && (
        <Tip x={x(active)} y={y(values[active]) - 10} width={width}>
          <b>{days[active].label}</b>
          <span className="hc-tip-row total">Collected less refunds<em>{money(values[active])}</em></span>
        </Tip>
      )}
      {values.every((v) => v === 0) && <p className="hc-empty wide">No payments in these 14 days.</p>}
    </div>
  );
}

/** The count tiles above the charts; each opens its page when the person may see it. */
function CountTiles({ data, money }) {
  const { user, to } = useClinic();
  const may = (perm) => !perm || granted(user.permissions?.[perm]);
  const c = data.counts;
  const own = data.own;
  const tiles = [
    { key: 'today', icon: 'sun', tone: 'primary', label: 'Today', value: data.todayByStatus.total, hint: own ? 'your appointments today' : 'appointments today', path: 'today' },
    { key: 'upcoming', icon: 'calendar', tone: 'violet', label: 'Next 7 days', value: c.upcoming, hint: 'booked and still to come', path: 'calendar', perm: 'calendar.view' },
    { key: 'patients', icon: 'users', tone: 'success', label: own ? 'Your patients' : 'Patients', value: c.patients, hint: c.newPatients ? `+${c.newPatients} new this month` : 'none new this month', path: 'patients', perm: 'patients.view' },
    { key: 'waiting', icon: 'clock', tone: 'warn', label: 'Waiting list', value: c.waiting, hint: c.waiting ? 'waiting for a free time' : 'no one waiting', path: 'today' },
    { key: 'unpaid', icon: 'receipt', tone: 'danger', label: 'Unpaid bills', value: money(c.unpaid.due), hint: c.unpaid.count ? `${c.unpaid.count} ${c.unpaid.count === 1 ? 'invoice' : 'invoices'} to collect` : 'all paid', path: 'invoices', perm: 'billing.invoices' },
  ];
  return (
    <div className="stats kpis hc-counts">
      {tiles.map((t) => {
        const stat = <Stat icon={t.icon} tone={t.tone} label={t.label} value={t.value} hint={t.hint} />;
        return may(t.perm)
          ? <Link key={t.key} to={to(t.path)} className="stat-link" aria-label={`${t.label}: ${t.value}, ${t.hint}`}>{stat}</Link>
          : <div key={t.key}>{stat}</div>;
      })}
    </div>
  );
}

export default function HomeCharts({ extra = null }) {
  const { to } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/home/stats');
  // Today's figures move with the queue: refresh every minute.
  useEffect(() => {
    const t = setInterval(() => reload({ background: true }), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="mb-16"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <div className="hc-grid hc-loading" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="card hc-card hc-skeleton" />)}</div>;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const b = data.bookings;
  const online = b.sources.find((s) => s.key === 'online').count;
  const monthName = new Date(`${data.topServices.from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
  const statusRows = data.todayByStatus.statuses;

  return (
    <section className="hc" aria-labelledby="hc-title">
      {data.counts && <CountTiles data={data} money={money} />}
      {extra}
      <div className="hc-head">
        <div>
          <h2 id="hc-title">Overview</h2>
          <p className="muted small">{data.own ? 'Your appointments and payments' : 'Last 14 days, today and this month'}</p>
        </div>
        <Link to={to('reports')} className="card-link">Open reports <Icon name="chevron" size={16} /></Link>
      </div>
      <div className="hc-grid">
        <ChartCard
          id="hc-bookings" icon="activity" tone="primary" title="Bookings, last 14 days"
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

        <ChartCard
          id="hc-revenue" icon="receipt" tone="success" title="Revenue, last 14 days"
          value={money(data.revenue.total)} sub={`${rangeLabel(data.revenue.days)} · collected less refunds`}
          table={<SrTable caption="Revenue by day" head={['Day', 'Collected less refunds']} rows={data.revenue.days.map((d) => [d.label, money(d.amount)])} />}
        >
          <RevenueChart data={data.revenue} money={money} />
        </ChartCard>

        <ChartCard
          id="hc-status" icon="users" tone="warn" title="Today by status"
          value={data.todayByStatus.total} sub={data.todayByStatus.total === 1 ? 'appointment today, not counting cancelled' : 'appointments today, not counting cancelled'}
          table={<SrTable caption="Today by status" head={['Status', 'Appointments']} rows={statusRows.map((s) => [s.label, s.count])} />}
        >
          <BarList rows={statusRows} label="Appointments" />
        </ChartCard>

        <ChartCard
          id="hc-services" icon="layers" tone="violet" title="Top services this month"
          value={data.topServices.appointments} sub={`${data.topServices.appointments === 1 ? 'appointment' : 'appointments'} in ${monthName} so far`}
          table={<SrTable caption={`Top services in ${monthName}`} head={['Service', 'Booked']} rows={data.topServices.services.map((s) => [s.name, s.count])} />}
        >
          <BarList rows={data.topServices.services} label="Booked" empty="No bookings this month yet." />
        </ChartCard>
      </div>
    </section>
  );
}
