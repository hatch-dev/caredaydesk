// The calendar for every date field in the app (clinic, portal and admin). It is mounted once, in main.jsx, and opens
// for any <input type="date"> in place of the browser's own popup, so a page only needs the plain input: typing the
// date, min, max, required and onChange all work as usual. It takes its colours and font from the field it opens for.
// data-picker="birth" on a field starts an empty one at the year, then the month, then the day.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDaysIso, toDate, todayIso } from '../format.js';
import Icon from './Icon.jsx';
import '../styles/date-picker.css';

const WEEKDAYS = [['Mo', 'Monday'], ['Tu', 'Tuesday'], ['We', 'Wednesday'], ['Th', 'Thursday'], ['Fr', 'Friday'], ['Sa', 'Saturday'], ['Su', 'Sunday']];
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2024, i, 1).toLocaleDateString('en-GB', { month: 'long' }));
const COLUMNS = { days: 7, months: 3, years: 4 };
const THEME = ['--primary', '--primary-hover', '--primary-soft', '--text', '--text-muted', '--border'];

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y, m) => new Date(y, m, 0).getDate();
const yearOf = (iso) => Number(iso.slice(0, 4));
const monthOf = (iso) => Number(iso.slice(5, 7));
const clamp = (iso, min, max) => (min && iso < min ? min : max && iso > max ? max : iso);
/** The same day `n` months away, or that month's last day when it is shorter. */
const addMonths = (iso, n) => {
  const at = yearOf(iso) * 12 + monthOf(iso) - 1 + n;
  const y = Math.floor(at / 12);
  const m = (at % 12) + 1;
  return isoOf(y, m, Math.min(Number(iso.slice(8)), daysIn(y, m)));
};
const isDateField = (el) => el instanceof HTMLInputElement && el.type === 'date' && !el.disabled && !el.readOnly;

/** Sets the field as if the person had typed it, so React's onChange runs. */
function setValue(input, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

export default function DatePickerHost() {
  const [open, setOpen] = useState(null);
  const openRef = useRef(null);
  const touch = useRef(false);

  const show = useCallback((input, byKey = false) => {
    const active = document.activeElement;
    // Typing goes on in the field when it was clicked; from the keyboard or another button, focus moves to the calendar.
    const inCalendar = byKey || (!touch.current && active !== input);
    // On a phone the keyboard goes away, so the calendar has the room.
    if (touch.current) active?.blur?.();
    openRef.current = { input, inCalendar, opener: active && active !== document.body ? active : input };
    setOpen(openRef.current);
  }, []);
  const close = useCallback((refocus) => {
    const was = openRef.current;
    openRef.current = null;
    setOpen(null);
    if (refocus && !touch.current && was?.opener.isConnected) was.opener.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointerDown = (e) => { touch.current = e.pointerType !== 'mouse'; };
    // A touch on a date field would focus it and bring up the phone's own date wheel.
    const onMouseDown = (e) => { if (touch.current && isDateField(e.target)) e.preventDefault(); };
    const onClick = (e) => {
      let input = e.target;
      if (!isDateField(input) && touch.current) input = e.target.closest?.('label')?.control;
      if (!isDateField(input)) return;
      e.preventDefault(); // the browser's own popup
      if (openRef.current?.input !== input) show(input);
      else if (!e.isTrusted) close(true); // the calendar page's date button, pressed again
    };
    const onKeyDown = (e) => {
      if (!isDateField(e.target)) return;
      if (e.key === ' ' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); show(e.target, true); }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [show, close]);

  return open && createPortal(<Calendar key={`${open.input.id}${open.inCalendar}`} {...open} onClose={close} />, document.body);
}

function Calendar({ input, inCalendar, opener, onClose }) {
  const { min } = input;
  const today = todayIso();
  const birth = input.dataset.picker === 'birth';
  const max = input.max || (birth ? today : '');
  const panel = useRef(null);
  const [value, setShown] = useState(input.value);
  // The day the arrow keys are on; the month shown is always its month.
  const [day, setDay] = useState(() => input.value || clamp(birth ? `${yearOf(max || today) - 30}-01-01` : today, min, max));
  const [mode, setMode] = useState(birth && !input.value ? 'years' : 'days');
  const [guided, setGuided] = useState(birth && !input.value);
  const [place, setPlace] = useState(null);
  const focusNext = useRef(inCalendar);
  const y = yearOf(day);
  const m = monthOf(day);

  const allowed = (iso) => !(min && iso < min) && !(max && iso > max);
  const monthAllowed = (yy, mm) => !(min && isoOf(yy, mm, daysIn(yy, mm)) < min) && !(max && isoOf(yy, mm, 1) > max);
  const go = (iso) => setDay(clamp(iso, min, max));
  const pick = (iso) => { if (allowed(iso)) { setValue(input, iso); onClose(true); } };
  const pickYear = (yy) => { go(addMonths(day, (yy - y) * 12)); setMode(guided ? 'months' : 'days'); };
  const pickMonth = (mm) => { go(addMonths(day, mm - m)); setMode('days'); setGuided(false); };
  const switchTo = (next) => { setGuided(false); setMode(mode === next ? 'days' : next); };

  const lastYear = Math.max(y, max ? yearOf(max) : yearOf(today) + 20);
  const firstYear = Math.min(y, min ? yearOf(min) : Math.min(lastYear, yearOf(today)) - 120);

  // Under the field, or above it when there is no room below; always inside the window.
  useLayoutEffect(() => {
    const css = getComputedStyle(input);
    panel.current.style.fontFamily = css.fontFamily;
    for (const name of THEME) panel.current.style.setProperty(name, css.getPropertyValue(name));
    const move = () => {
      if (!input.isConnected) { onClose(false); return; }
      const at = input.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = panel.current;
      const below = at.bottom + 6;
      const top = below + h + 8 <= window.innerHeight ? below : at.top - 6 - h >= 8 ? at.top - 6 - h : Math.max(8, window.innerHeight - h - 8);
      setPlace({ top, left: Math.max(8, Math.min(at.left, document.documentElement.clientWidth - w - 8)) });
    };
    move();
    window.addEventListener('scroll', move, true);
    window.addEventListener('resize', move);
    return () => { window.removeEventListener('scroll', move, true); window.removeEventListener('resize', move); };
  }, [input, onClose]);

  // The chosen year in the middle of the list.
  useLayoutEffect(() => {
    if (mode !== 'years') return;
    const on = panel.current.querySelector('[data-at]');
    on.parentElement.scrollTop = on.offsetTop - on.parentElement.clientHeight / 2 + on.offsetHeight / 2;
  }, [mode]);

  useEffect(() => {
    if (!place || !(focusNext.current || panel.current.contains(document.activeElement))) return;
    // A header button that was just used keeps the focus, except when it opened another list.
    if (!focusNext.current && document.activeElement !== panel.current && document.activeElement.isConnected) return;
    focusNext.current = false;
    panel.current.querySelector('[data-at]')?.focus({ preventScroll: mode !== 'years' });
  }, [place, day, mode]);

  // A date typed in the field while the calendar is open shows in it.
  useEffect(() => {
    const typed = () => {
      setShown(input.value);
      if (input.value && yearOf(input.value) >= 1900) { setDay(input.value); setMode('days'); setGuided(false); }
    };
    input.addEventListener('input', typed);
    return () => input.removeEventListener('input', typed);
  }, [input]);

  // A press or focus outside closes it. Inside, neither reaches the page: another open menu or dialog stays as it is.
  useEffect(() => {
    const el = panel.current;
    const outside = (e) => { if (!el.contains(e.target) && e.target !== input && !opener.contains(e.target)) onClose(false); };
    const inside = (e) => {
      e.stopPropagation();
      if (e.type === 'mousedown' && e.target.closest('button')) e.preventDefault(); // the field keeps the focus
    };
    const left = () => onClose(false);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('popstate', left);
    el.addEventListener('mousedown', inside);
    el.addEventListener('focusin', inside);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('popstate', left);
      el.removeEventListener('mousedown', inside);
      el.removeEventListener('focusin', inside);
    };
  }, [input, opener, onClose]);

  const step = (n, unit) => {
    if (mode === 'days') go(unit === 'day' ? addDaysIso(day, n) : addMonths(day, n));
    else if (mode === 'months') { const mm = m + n; if (mm >= 1 && mm <= 12 && monthAllowed(y, mm)) go(addMonths(day, n)); }
    else if (y + n >= firstYear && y + n <= lastYear) go(addMonths(day, n * 12));
    focusNext.current = true;
  };
  // Keys are taken before the page sees them, so Escape closes the calendar and not the dialog behind it.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); return; }
      if (!panel.current.contains(e.target)) { if (e.key === 'Enter') onClose(false); return; }
      e.stopPropagation();
      if (e.key === 'Tab') {
        const items = [...panel.current.querySelectorAll('button:not(:disabled):not([tabindex="-1"])')];
        const next = items[(items.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + items.length) % items.length];
        e.preventDefault();
        next?.focus();
        return;
      }
      if (!e.target.closest('.dp-grid')) return;
      const cols = COLUMNS[mode];
      const col = (toDate(day).getDay() + 6) % 7;
      const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, ...(mode === 'days' && { Home: -col, End: 6 - col }) };
      if (e.key in moves) { e.preventDefault(); step(moves[e.key], 'day'); }
      else if (mode === 'days' && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); step((e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1)); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  const first = isoOf(y, m, 1);
  const start = addDaysIso(first, -((toDate(first).getDay() + 6) % 7));
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (__, d) => addDaysIso(start, w * 7 + d)));
  const canGo = (n) => { const to = addMonths(first, n); return monthAllowed(yearOf(to), monthOf(to)); };
  const enter = () => { focusNext.current = panel.current.contains(document.activeElement); };

  return (
    <div ref={panel} className="dp" role="dialog" aria-label="Choose a date" style={{ ...place, visibility: place ? undefined : 'hidden' }}>
      <div className="dp-head">
        <button type="button" className={`dp-title${mode === 'months' ? ' on' : ''}`} aria-expanded={mode === 'months'} aria-label={`Month: ${MONTHS[m - 1]}`} onClick={() => { enter(); switchTo('months'); }}>{MONTHS[m - 1]}<Icon name="chevron" size={13} /></button>
        <button type="button" className={`dp-title${mode === 'years' ? ' on' : ''}`} aria-expanded={mode === 'years'} aria-label={`Year: ${y}`} onClick={() => { enter(); switchTo('years'); }}>{y}<Icon name="chevron" size={13} /></button>
        {mode === 'days' && (
          <span className="dp-steps">
            <button type="button" className="dp-step prev" aria-label="Previous month" disabled={!canGo(-1)} onClick={() => go(addMonths(day, -1))}><Icon name="chevron" size={16} /></button>
            <button type="button" className="dp-step" aria-label="Next month" disabled={!canGo(1)} onClick={() => go(addMonths(day, 1))}><Icon name="chevron" size={16} /></button>
          </span>
        )}
      </div>
      {mode === 'days' && (
        <div className="dp-grid dp-days" role="grid" aria-label={`${MONTHS[m - 1]} ${y}`}>
          <div role="row">{WEEKDAYS.map(([s, l]) => <span key={s} role="columnheader" aria-label={l}>{s}</span>)}</div>
          {weeks.map((w) => (
            <div role="row" key={w[0]}>
              {w.map((iso) => (
                <span role="gridcell" key={iso} aria-selected={iso === value}>
                  <button
                    type="button" className={`${iso.slice(0, 7) === day.slice(0, 7) ? '' : 'other'}${iso === today ? ' today' : ''}${iso === value ? ' on' : ''}`}
                    disabled={!allowed(iso)} data-at={iso === day ? '' : undefined} tabIndex={iso === day ? 0 : -1}
                    aria-current={iso === today ? 'date' : undefined}
                    aria-label={toDate(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '')}
                    onClick={() => pick(iso)}
                  >{Number(iso.slice(8))}</button>
                </span>
              ))}
            </div>
          ))}
        </div>
      )}
      {mode === 'months' && (
        <div className="dp-grid dp-months" role="group" aria-label="Choose a month">
          {MONTHS.map((name, i) => (
            <button key={name} type="button" className={i + 1 === m && !guided ? 'on' : ''} disabled={!monthAllowed(y, i + 1)} data-at={i + 1 === m ? '' : undefined} tabIndex={i + 1 === m ? 0 : -1} aria-label={name} onClick={() => { enter(); pickMonth(i + 1); }}>{name.slice(0, 3)}</button>
          ))}
        </div>
      )}
      {mode === 'years' && (
        <div className="dp-grid dp-years" role="group" aria-label="Choose a year">
          {Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i).map((yy) => (
            <button key={yy} type="button" className={yy === y && !guided ? 'on' : ''} data-at={yy === y ? '' : undefined} tabIndex={yy === y ? 0 : -1} onClick={() => { enter(); pickYear(yy); }}>{yy}</button>
          ))}
        </div>
      )}
      <div className="dp-foot">
        {!input.required && value && <button type="button" onClick={() => { setValue(input, ''); onClose(true); }}>Clear</button>}
        {!birth && allowed(today) && <button type="button" className="dp-today" onClick={() => pick(today)}>Today</button>}
        {birth && <span>{mode === 'years' ? 'Choose the year of birth' : mode === 'months' ? 'Choose the month' : 'Choose the day'}</span>}
      </div>
    </div>
  );
}
