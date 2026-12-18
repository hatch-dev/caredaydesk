import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';

const normalize = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * A dropdown with a search box: click to open, type to filter, arrow keys and Enter to choose.
 * `options` is [{ value, label, start?, end?, keywords? }]: `start` is shown before the label (e.g. a flag),
 * `end` after it in grey (e.g. a dialling code), `keywords` are extra search terms.
 * With `allowCustom`, a typed value that isn't in the list can be used as it is (onChange gets it as the value).
 * With `compact`, the button shows only the chosen option's `start` and `end` (e.g. a flag and dialling code).
 */
export default function SearchSelect({
  id, options, value, onChange, placeholder = 'Choose…', searchLabel = 'Search', listLabel, emptyText = 'No matches',
  disabled = false, loading = false, allowCustom = false, maxShown = 300, matcher, compact = false, ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const listId = `${useId()}-list`;
  const selected = options.find((o) => o.value === value);

  const { shown, total } = useMemo(() => {
    const q = normalize(search.trim());
    const all = !q
      ? options
      : options.filter((o) => (matcher ? matcher(o, q) : [o.label, ...(o.keywords ?? [])].some((t) => normalize(t).includes(q))));
    // Names that start with the search come first: "pune" finds Pune before Kalyani Nagar (Pune).
    if (q) all.sort((a, b) => Number(!normalize(a.label).startsWith(q)) - Number(!normalize(b.label).startsWith(q)));
    return { shown: all.slice(0, maxShown), total: all.length };
  }, [options, search, maxShown, matcher]);

  const typed = search.trim();
  const custom = allowCustom && typed && !options.some((o) => normalize(o.label) === normalize(typed)) ? typed : null;
  const items = custom ? [...shown, { value: custom, label: `Use “${custom}”`, custom: true }] : shown;

  const openList = () => {
    if (disabled) return;
    setSearch('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = (focusButton) => {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  };
  const choose = (o) => {
    onChange(o.value, o);
    close(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => !rootRef.current?.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  useEffect(() => {
    if (open) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active, items.length]);

  const onSearchKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) choose(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') setOpen(false);
  };

  // A custom value (typed, not from the list) is still shown on the button.
  const buttonLabel = selected?.label ?? (value || null);

  return (
    <div className={`search-select${open ? ' open' : ''}${compact ? ' compact' : ''}`} ref={rootRef}>
      <button
        type="button"
        id={id}
        ref={buttonRef}
        className="select search-select-button"
        data-value={value || ''}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => (open ? close(false) : openList())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); openList(); }
        }}
      >
        {selected?.start}
        {compact ? (
          <span className="search-select-label">{selected?.end ?? placeholder}</span>
        ) : (
          <span className={`search-select-label${buttonLabel ? '' : ' placeholder'}`}>{loading ? 'Loading…' : buttonLabel ?? placeholder}</span>
        )}
      </button>
      {open && (
        <div className="search-select-panel">
          <div className="search-select-search">
            <Icon name="search" size={16} />
            <input
              autoFocus
              value={search}
              onChange={(e) => { setSearch(e.target.value); setActive(0); }}
              onKeyDown={onSearchKey}
              placeholder={searchLabel}
              aria-label={searchLabel}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
              autoComplete="off"
            />
          </div>
          <ul className="search-select-list" role="listbox" id={listId} ref={listRef} aria-label={listLabel ?? searchLabel}>
            {items.map((o, i) => (
              <li
                key={o.custom ? '\u0000custom' : o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                className={`${i === active ? 'active' : ''}${o.value === value ? ' chosen' : ''}${o.custom ? ' custom' : ''}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
              >
                {o.custom ? <Icon name="plus" size={16} /> : o.start}
                <span className="search-select-label">{o.label}</span>
                {o.end && <span className="search-select-end">{o.end}</span>}
              </li>
            ))}
            {!items.length && <li className="search-select-empty" role="presentation">{typed ? `${emptyText} “${typed}”` : emptyText}</li>}
          </ul>
          {total > shown.length && <p className="search-select-more">Showing {shown.length} of {total}. Type to narrow the list.</p>}
        </div>
      )}
    </div>
  );
}
