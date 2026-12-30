// One look for the clinical, billing and review pages: a bar for filters, a search box with its icon, count tiles,
// a patient's name with their initials, card headings with an icon, and an empty state that says what is missing.
import { useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';

/** A list table. On phones each row becomes a card, every cell labelled with its column's heading. */
export function ListTable({ className = '', children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const t = ref.current;
    if (!t) return;
    const heads = [...t.querySelectorAll('thead th')].map((th) => (th.querySelector('.sr-only') ? '' : th.textContent.trim()));
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => {
      if (heads[i] && td.colSpan === 1) td.setAttribute('data-label', heads[i]);
      else td.removeAttribute('data-label');
    }));
  });
  return <div className="table-wrap"><table ref={ref} className={`table pk-table ${className}`}>{children}</table></div>;
}

export const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

/** Filters and search above a list, in one white bar. */
export function Toolbar({ children, className = '' }) {
  return <div className={`pk-toolbar no-print ${className}`}>{children}</div>;
}

export function SearchBox({ label, placeholder, value, onChange }) {
  return (
    <label className="pk-search">
      <Icon name="search" size={16} />
      <input className="input" type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** A segmented filter. Each option is [key, label, count?]. */
export function Seg({ label, options, value, onChange }) {
  return (
    <div className="seg pk-seg" role="group" aria-label={label}>
      {options.map(([k, l, n]) => (
        <button key={k} type="button" className={value === k ? 'on' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>
          {l}{n != null && <> <span className="seg-count">{n}</span></>}
        </button>
      ))}
    </div>
  );
}

/** Count tiles. Each is { label, value, sub, icon, tone, to? }; a tile is a labelled region so it can be found by name. With `to` the whole tile opens that page. */
export function Tiles({ items, className = '' }) {
  return (
    <div className={`pk-tiles ${className}`}>
      {items.map(({ label, value, sub, icon, tone = 'blue', to }) => (
        <section key={label} className={`pk-tile${to ? ' opens' : ''}`} aria-label={label}>
          <span className="pk-tile-top">
            {to ? <Link className="pk-tile-label" to={to}>{label}</Link> : <span className="pk-tile-label">{label}</span>}
            {icon && <span className={`side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={15} /></span>}
          </span>
          <strong className="pk-tile-value">{value}</strong>
          {sub && <span className="pk-tile-sub">{sub}</span>}
        </section>
      ))}
    </div>
  );
}

/** A card heading: icon tile, title, and anything on the right. */
export function CardHead({ id, icon, tone = 'blue', title, children, level = 2 }) {
  const H = `h${level}`;
  return (
    <div className="pk-card-head">
      {icon && <span className={`side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>}
      <H id={id}>{title}</H>
      {children}
    </div>
  );
}

/** A patient (or person) with their photo or initials; the name links when `to` is given. */
export const Avatar = ({ name, photo, className = '' }) => (photo
  ? <img className={`pk-avatar ${className}`} src={photo} alt="" />
  : <span className={`pk-avatar ${className}`} aria-hidden="true">{initialsOf(name)}</span>);
export function Person({ name, photo, to, sub, tone = '', children }) {
  return (
    <div className="pk-person">
      <Avatar name={name} photo={photo} className={tone} />
      <div className="pk-person-text">
        {to ? <Link className="pk-person-name" to={to}>{name}</Link> : <span className="pk-person-name">{name}</span>}
        {sub && <span className="pk-person-sub">{sub}</span>}
        {children}
      </div>
    </div>
  );
}

export function Empty({ icon = 'search', children }) {
  return (
    <div className="pk-empty">
      <span className="pk-empty-ic" aria-hidden="true"><Icon name={icon} size={22} /></span>
      <p>{children}</p>
    </div>
  );
}

/** Previous day · the day · next day · Today, as on the Calendar. */
export function DayStepper({ label, onPrev, onNext, onToday }) {
  return (
    <div className="pk-days">
      <button type="button" className="btn pk-step prev" aria-label="Previous day" onClick={onPrev}><Icon name="chevron" size={16} /></button>
      <b className="pk-day">{label}</b>
      <button type="button" className="btn pk-step" aria-label="Next day" onClick={onNext}><Icon name="chevron" size={16} /></button>
      {onToday && <button type="button" className="btn pk-today" onClick={onToday}>Today</button>}
    </div>
  );
}
