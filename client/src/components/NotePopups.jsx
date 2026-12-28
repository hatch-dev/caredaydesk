// Notifications that just came in and are important or urgent: shown for a few seconds in the corner (urgent ones stay
// until closed), and read out by screen readers. Used by the clinic app and the patient portal.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import Icon from './Icon.jsx';
import '../styles/notifications.css';

const SHOW_MS = 8000;

/** Given each fresh list, returns the pop-ups to show: what is new since the list before, unread and not "normal". */
export function usePopups(items, on) {
  const seen = useRef(null);
  const [popups, setPopups] = useState([]);
  useEffect(() => {
    if (!items) return;
    const fresh = seen.current ? items.filter((n) => !seen.current.has(n.id) && !n.read && n.priority !== 'normal') : [];
    seen.current = new Set([...(seen.current ?? []), ...items.map((n) => n.id)]);
    // A tab in the background doesn't pile them up: they are in the list.
    if (on && fresh.length && document.visibilityState === 'visible') setPopups((p) => [...fresh, ...p].slice(0, 3));
    // Read somewhere else meanwhile: gone here too.
    else setPopups((p) => (p.some((x) => items.find((n) => n.id === x.id)?.read) ? p.filter((x) => !items.find((n) => n.id === x.id)?.read) : p));
  }, [items, on]);
  const close = useCallback((id) => setPopups((p) => p.filter((x) => x.id !== id)), []);
  return [popups, close];
}

function Popup({ n, to, onOpen, onClose }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (n.priority === 'urgent' || held) return undefined;
    const t = setTimeout(() => onClose(n.id), SHOW_MS);
    return () => clearTimeout(t);
  }, [n.id, n.priority, held, onClose]);
  return (
    <div className={`note-popup ${n.priority}`} onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Icon name={n.priority === 'urgent' ? 'alert' : 'bell'} size={18} />
      <Link to={to(n)} onClick={() => { onClose(n.id); onOpen(n); }}>
        <b>{n.priority === 'urgent' && <span className="sr-only">Urgent: </span>}{n.title}</b>
        {n.body && <span>{n.body}</span>}
      </Link>
      <button type="button" className="note-popup-x" aria-label={`Close: ${n.title}`} onClick={() => onClose(n.id)}><Icon name="close" size={16} /></button>
    </div>
  );
}

// No role="status": it is on every page, and that role belongs to the page's own message ("Saved."). aria-live reads it out.
export default function NotePopups({ popups, to, onOpen, onClose }) {
  return createPortal(
    <div className="note-popups" aria-live="polite">
      {popups.map((n) => <Popup key={n.id} n={n} to={to} onOpen={onOpen} onClose={onClose} />)}
    </div>,
    document.body,
  );
}

/** "Urgent" or "Important" beside a notification; nothing for a normal one. */
export const Priority = ({ of }) => (of === 'urgent' ? <span className="badge danger">Urgent</span> : of === 'high' ? <span className="badge warn">Important</span> : null);
