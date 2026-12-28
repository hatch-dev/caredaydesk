// Finds a medicine on the clinic's list as you type. With `value` it is the text field of a prescription row: free text
// stays allowed, and picking a suggestion links the row to the list.
import { useEffect, useId, useRef, useState } from 'react';
import { useClinic } from '../session.jsx';

export default function MedicineSearch({ label, onPick, value, onText, placeholder = 'Type a name', inputProps = {} }) {
  const { api } = useClinic();
  const id = useId();
  const [own, setOwn] = useState('');
  const text = value ?? own;
  const [found, setFound] = useState([]);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const typed = useRef(false); // only what is typed searches, not what was picked or loaded
  useEffect(() => {
    if (!typed.current || text.trim().length < 2) { setFound([]); return undefined; }
    let live = true;
    const t = setTimeout(() => api(`/medicines/search?q=${encodeURIComponent(text.trim())}`).then((r) => { if (live) { setFound(r.medicines); setAt(-1); } }, () => live && setFound([])), 200);
    return () => { live = false; clearTimeout(t); };
  }, [text, api]);
  const change = (v) => { typed.current = true; setOpen(true); if (value == null) setOwn(v); else onText(v); };
  const pick = (m) => { typed.current = false; setOpen(false); setFound([]); if (value == null) setOwn(''); onPick(m); };
  const show = open && found.length > 0;
  return (
    <div className="op-ms">
      {label && <label className="small" htmlFor={id}>{label}</label>}
      <input
        id={id} className="input" role="combobox" aria-expanded={show} aria-controls={`${id}-list`} aria-autocomplete="list" autoComplete="off" placeholder={placeholder} {...inputProps}
        aria-activedescendant={show && at >= 0 ? `${id}-${at}` : undefined} value={text} onChange={(e) => change(e.target.value)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!show) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length); }
          else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); pick(found[at]); }
          else if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
        }}
      />
      {show && (
        <ul className="op-ms-list" id={`${id}-list`} role="listbox" aria-label="Medicines">
          {found.map((m, i) => (
            <li key={m.id} id={`${id}-${i}`} role="option" aria-selected={i === at} className={i === at ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); pick(m); }}>
              <b>{m.name}</b><span className="muted small">{[m.genericName, m.onHand > 0 ? `${m.onHand} in stock` : 'none in stock'].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
