// Chart pieces shared by the clinic Dashboard (clinic/HomeCharts.jsx) and the admin dashboard (AdminCharts.jsx): plain
// SVG and HTML, each chart with a hover tooltip and a table for screen readers.
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';

// The first slot of the validated chart palette, for one-series charts; grid and axis inks.
export const ONE = '#257de0';
export const GRID = '#e7e7e7';
export const AXIS = '#c2c2c2';

/** The width of an element, kept up to date. */
export function useWidth() {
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

/** Round axis steps: 0, step, 2·step … covering max, about four of them. `whole`: counts, so no step below 1. */
export function ticksFor(max, whole = false) {
  if (max <= 0) return [0, 1];
  if (whole && max <= 4) return Array.from({ length: max + 1 }, (_, i) => i);
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = (whole ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out = [];
  for (let v = 0; v < max + step * 0.001; v += step) out.push(Math.round(v * 100) / 100);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** A path for a bar of height h whose top corners are rounded and bottom is square. */
export function roundTop(x, y, w, h, r) {
  const k = Math.min(r, h, w / 2);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + k}Q${x},${y} ${x + k},${y}H${x + w - k}Q${x + w},${y} ${x + w},${y + k}V${y + h}Z`;
}

export function Tip({ x, y, width, children }) {
  const left = Math.max(4, Math.min(x, width - 4));
  return (
    <div className="hc-tip" style={{ left, top: y }} role="presentation">
      {children}
    </div>
  );
}

/** Horizontal bars, one hue; the value at each bar's tip. */
export function BarList({ rows, label, empty }) {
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

export function ChartCard({ id, icon, tone, title, value, sub, legend, table, children }) {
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

export function SrTable({ caption, head, rows }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}


/** One series of counts as columns (e.g. per month), with a tooltip per column. rows: { key, short, label, count }. */
export function ColumnChart({ rows, unit, empty }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const H = 190;
  const pad = { l: 30, r: 4, t: 10, b: 22 };
  const ticks = ticksFor(Math.max(...rows.map((r) => r.count), 0), true);
  const top = ticks[ticks.length - 1];
  const plotW = Math.max(0, width - pad.l - pad.r);
  const plotH = H - pad.t - pad.b;
  const band = plotW / rows.length;
  const barW = Math.min(28, band * 0.62);
  const y = (v) => pad.t + plotH - (v / top) * plotH;
  const a = active == null ? null : rows[active];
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
          {rows.map((r, i) => {
            const cx = pad.l + band * i + band / 2;
            return (
              <g key={r.key}>
                {active === i && <rect x={pad.l + band * i} y={pad.t} width={band} height={plotH} fill="#f3f5f8" />}
                {r.count > 0 && <path d={roundTop(cx - barW / 2, y(r.count), barW, y(0) - y(r.count), 4)} fill={ONE} />}
                <text x={cx} y={H - 6} textAnchor="middle" className="hc-tick">{r.short}</text>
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
        <Tip x={pad.l + band * active + band / 2} y={y(a.count) - 8} width={width}>
          <b>{a.label}</b>
          <span className="hc-tip-row total">{unit}<em>{a.count}</em></span>
        </Tip>
      )}
      {rows.every((r) => r.count === 0) && <p className="hc-empty">{empty}</p>}
    </div>
  );
}
