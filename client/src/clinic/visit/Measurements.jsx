// CL-17: key measurements across visits, one small line chart each. Hover, tap or focus a day for its values; the same
// numbers are in a table for screen readers.
import { useState } from 'react';
import { CardTitle } from './visitKit.jsx';

const W = 300;
const H = 96;
const PAD = { x: 10, y: 12 };
const day = (iso, opts = { day: 'numeric', month: 'short', year: '2-digit' }) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });

function Chart({ m }) {
  const [on, setOn] = useState(null);
  const dates = [...new Set(m.lines.flatMap((l) => l.points.map((p) => p.date)))].sort();
  const values = m.lines.flatMap((l) => l.points.map((p) => p.value));
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const span = hi - lo || Math.max(1, Math.abs(hi) * 0.1);
  const [t0, t1] = [Date.parse(dates[0]), Date.parse(dates.at(-1))];
  const x = (date) => PAD.x + ((Date.parse(date) - t0) / (t1 - t0)) * (W - 2 * PAD.x);
  const y = (v) => H - PAD.y - ((v - lo + (hi === lo ? span / 2 : 0)) / span) * (H - 2 * PAD.y);
  const shown = on ?? dates.at(-1);
  const valueAt = (l, date) => l.points.find((p) => p.date === date)?.value;
  const nearest = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setOn(dates.reduce((b, d) => (Math.abs(x(d) - px) < Math.abs(x(b) - px) ? d : b), dates[0]));
  };
  const move = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setOn(dates[Math.min(dates.length - 1, Math.max(0, dates.indexOf(shown) + step))]);
  };
  return (
    <figure className="ms-chart">
      <figcaption>
        <b>{m.label}</b>
        <span className="muted small">{day(shown)}</span>
      </figcaption>
      <div className="ms-values">
        {m.lines.map((l, i) => (
          <span key={l.label}><i className={`ms-key s${i}`} aria-hidden="true" />{m.lines.length > 1 && <span className="muted small">{l.label}</span>} <b>{valueAt(l, shown) ?? '–'}</b></span>
        ))}
        {m.unit && <span className="muted small">{m.unit}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} aria-label={`${m.label} on ${dates.length} days, from ${lo} to ${hi} ${m.unit}`}
        onPointerMove={nearest} onPointerDown={nearest} onPointerLeave={() => setOn(null)} onKeyDown={move} onBlur={() => setOn(null)}>
        <line className="ms-base" x1={0} x2={W} y1={H - 1} y2={H - 1} />
        <line className="ms-cross" x1={x(shown)} x2={x(shown)} y1={4} y2={H - 1} />
        {m.lines.map((l, i) => (
          <g key={l.label} className={`ms-line s${i}`}>
            <polyline points={l.points.map((p) => `${x(p.date)},${y(p.value)}`).join(' ')} />
            {l.points.filter((p) => p.date === shown).map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r={4.5} />)}
          </g>
        ))}
      </svg>
      <div className="ms-axis" aria-hidden="true"><span>{day(dates[0])}</span><span>{day(dates.at(-1))}</span></div>
      <table className="sr-only">
        <caption>{m.label}{m.unit && ` (${m.unit})`}</caption>
        <thead><tr><th scope="col">Date</th>{m.lines.map((l) => <th key={l.label} scope="col">{l.label}</th>)}</tr></thead>
        <tbody>{dates.map((d) => <tr key={d}><th scope="row">{day(d)}</th>{m.lines.map((l) => <td key={l.label}>{valueAt(l, d) ?? ''}</td>)}</tr>)}</tbody>
      </table>
    </figure>
  );
}

export default function Measurements({ list }) {
  if (!list?.length) return null;
  return (
    <section className="card rec-card ms-card" aria-labelledby="ms-title">
      <CardTitle id="ms-title" icon="activity" tone="rose" title="Over time" />
      <div className="ms-grid">{list.map((m) => <Chart key={m.label} m={m} />)}</div>
    </section>
  );
}
