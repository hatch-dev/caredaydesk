// The clinic home's overview (A01): four charts drawn in plain SVG and HTML, from GET /home/stats. Each chart has a
// hover tooltip and a table for screen readers; the full figures are in Reports.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { formatMoney } from './desk/deskKit.jsx';

// Categorical slots 1–3 of the validated chart palette, in fixed order: one per booking source.
const SERIES = [
  { key: 'online', color: '#257de0' },
  { key: 'desk', color: '#f47230' },
  { key: 'walk_in', color: '#00b894' },
];
const ONE = '#257de0';
const GRID = '#e7e7e7';
const AXIS = '#c2c2c2';
const INK = '#5b6270';

/** The width of an element, kept up to date. */
function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** Round axis steps: 0, step, 2·step … covering max, about four of them. */
function ticksFor(max) {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out = [];
  for (let v = 0; v < max + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

const dayNum = (iso) => String(Number(iso.slice(8, 10)));
const rangeLabel = (days) => (days.length ? `${days[0].label.replace(/^\w+ /, '')} – ${days[days.length - 1].label.replace(/^\w+ /, '')}` : '');

/** A path for a bar of height h whose top corners are rounded and bottom is square. */
function roundTop(x, y, w, h, r) {
  const k = Math.min(r, h, w / 2);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + k}Q${x},${y} ${x + k},${y}H${x + w - k}Q${x + w},${y} ${x + w},${y + k}V${y + h}Z`;
}

function Tip({ x, y, width, children }) {
  const left = Math.max(4, Math.min(x, width - 4));
  return (
    <div className="hc-tip" style={{ left, top: y }} role="presentation">
      {children}
    </div>
  );
}

/** Appointments per day, stacked by source. */
function BookingsChart({ data }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const H = 190;
  const pad = { l: 30, r: 4, t: 10, b: 22 };
  const days = data.days;
  const ticks = ticksFor(Math.max(...days.map((d) => d.total), 0));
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

/** Horizontal bars, one hue; the value at each bar's tip. */
function BarList({ rows, label, empty }) {
  const [active, setActive] = useState(null);
  const max = Math.max(...rows.map((r) => r.count), 0);
  const total = rows.reduce((s, r) => s + r.count, 0);
  if (!rows.length || (empty && total === 0)) return <p className="hc-empty static">{empty}</p>;
  return (
    <ul className="hc-bars" aria-hidden="true">
      {rows.map((r) => (
        <li key={r.key ?? r.id} onMouseEnter={() => setActive(r)} onMouseLeave={() => setActive(null)}>
          <span className="hc-bar-name" title={r.label ?? r.name}>{r.label ?? r.name}</span>
          <span className="hc-bar-track">
            {r.count > 0 && <span className="hc-bar" style={{ width: `calc((100% - 34px) * ${r.count / max})`, background: ONE }} />}
            <span className="hc-bar-value">{r.count}</span>
          </span>
          {active === r && (
            <span className="hc-tip inline" role="presentation">
              <b>{r.label ?? r.name}</b>
              <span className="hc-tip-row total">{label}<em>{r.count}{total ? ` · ${Math.round((r.count / total) * 100)}%` : ''}</em></span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function ChartCard({ id, icon, tone, title, value, sub, legend, table, children }) {
  return (
    <section className="card hc-card" aria-labelledby={`${id}-title`}>
      <div className="card-title-row hc-title">
        <span className={`card-icon ${tone}`} aria-hidden="true"><Icon name={icon} size={17} /></span>
        <h3 id={`${id}-title`}>{title}</h3>
      </div>
      <div className="hc-value">{value}</div>
      <p className="hc-sub">{sub}</p>
      {legend}
      {children}
      {table}
    </section>
  );
}

function SrTable({ caption, head, rows }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

/** `changes` goes up whenever the queue below changes, so today's figures follow it. */
export default function HomeCharts({ changes = 0 }) {
  const { to } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/home/stats');
  const seen = useRef(changes);
  useEffect(() => {
    if (seen.current === changes) return;
    seen.current = changes;
    reload();
  }, [changes, reload]);
  if (error) return <div className="mb-16"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <div className="hc-grid hc-loading" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="card hc-card hc-skeleton" />)}</div>;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const b = data.bookings;
  const online = b.sources.find((s) => s.key === 'online').count;
  const monthName = new Date(`${data.topServices.from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
  const statusRows = data.todayByStatus.statuses;

  return (
    <section className="hc" aria-labelledby="hc-title">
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
