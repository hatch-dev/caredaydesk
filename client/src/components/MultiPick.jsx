// Pick several from a list, as chips: type to filter, click or Enter to add, × or Backspace to remove. Something not
// in the list can be added too ("Add “…”"). The list is grouped: [{ label, options: [string] }].
import { useId, useRef, useState } from 'react';

export default function MultiPick({ id, values, onChange, groups, placeholder = 'Search or type', max = Infinity, invalid = false, describedBy, allowCustom = true }) {
  const input = useRef(null);
  const listId = `${useId()}-list`;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const q = query.trim().toLowerCase();
  const taken = new Set(values.map((v) => v.toLowerCase()));
  const shown = groups
    .map((g) => ({ ...g, options: g.options.filter((o) => !taken.has(o.toLowerCase()) && (!q || o.toLowerCase().includes(q))) }))
    .filter((g) => g.options.length);
  const flat = shown.flatMap((g) => g.options);
  const custom = allowCustom && q && !taken.has(q) && !flat.some((o) => o.toLowerCase() === q) ? query.trim().replace(/,/g, '') : null;
  const items = custom ? [...flat, custom] : flat;
  const full = values.length >= max;

  const add = (v) => {
    if (!v || full) return;
    onChange([...values, v]);
    setQuery('');
    setActive(0);
  };
  const remove = (v) => onChange(values.filter((x) => x !== v));
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' || (e.key === ',' && q)) {
      if (open && items.length) {
        e.preventDefault();
        add(items[Math.min(active, items.length - 1)]);
      } else if (e.key === 'Enter' && custom) {
        e.preventDefault();
        add(custom);
      }
    } else if (e.key === 'Backspace' && !query && values.length) {
      remove(values[values.length - 1]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  let n = -1; // index of each option across the groups, for the keyboard
  return (
    <div className={`multipick${invalid ? ' invalid' : ''}${open ? ' open' : ''}`} onClick={() => input.current?.focus()}>
      {values.map((v) => (
        <span key={v} className="multipick-chip">
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={(e) => { e.stopPropagation(); remove(v); }}>×</button>
        </span>
      ))}
      <input
        ref={input}
        id={id}
        className="multipick-input"
        role="combobox"
        aria-expanded={open && items.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && items.length ? `${listId}-${Math.min(active, items.length - 1)}` : undefined}
        aria-describedby={describedBy}
        value={query}
        placeholder={full ? '' : values.length ? 'Add more' : placeholder}
        disabled={full && !values.length}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        autoComplete="off"
      />
      {open && items.length > 0 && !full && (
        <ul id={listId} role="listbox" className="multipick-list" aria-label="Choices">
          {shown.map((g) => (
            <li key={g.label} role="presentation">
              <span className="multipick-group" aria-hidden="true">{g.label}</span>
              <ul role="presentation">
                {g.options.map((o) => {
                  n += 1;
                  const i = n;
                  return (
                    <li
                      key={o}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={i === active ? 'on' : ''}
                      onMouseDown={(e) => { e.preventDefault(); add(o); setOpen(false); }}
                      onMouseEnter={() => setActive(i)}
                    >
                      {o}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
          {custom && (
            <li
              id={`${listId}-${items.length - 1}`}
              role="option"
              aria-selected={active === items.length - 1}
              className={`multipick-custom${active === items.length - 1 ? ' on' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); add(custom); setOpen(false); }}
              onMouseEnter={() => setActive(items.length - 1)}
            >
              Add “{custom}”
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
