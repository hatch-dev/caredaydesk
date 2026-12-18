// Shared pieces of the front desk pages: finding a patient as you type, status badges, dates and money.
import { useEffect, useRef, useState } from 'react';
import { useClinic } from '../session.jsx';

/** Patients matching what is typed (name, mobile or patient ID), fetched as you type. */
export function usePatientSearch(q) {
  const { api } = useClinic();
  const [state, setState] = useState({ q: '', patients: [], busy: false, error: null });
  const seq = useRef(0);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) {
      setState({ q: text, patients: [], busy: false, error: null });
      return undefined;
    }
    const n = ++seq.current;
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(() => {
      api(`/patients/search?q=${encodeURIComponent(text)}`).then(
        (r) => n === seq.current && setState({ q: text, patients: r.patients, busy: false, error: null }),
        (error) => n === seq.current && setState({ q: text, patients: [], busy: false, error }),
      );
    }, 200);
    return () => clearTimeout(t);
  }, [q, api]);
  return state;
}

/** "Priya Sharma · CDD-P-00231 · +91 98xxx · 36 F" */
export const patientLine = (p) => [p.patientNo, p.mobile, p.age != null ? `${p.age}${p.gender ? ` ${p.gender[0]}` : ''}` : null].filter(Boolean).join(' · ');

const STATUS_TONE = { confirmed: 'muted', arrived: 'warn', in_treatment: 'info', completed: 'ok', no_show: 'dark', cancelled: 'danger', held: 'outline' };
export function StatusBadge({ status, label }) {
  return <span className={`badge appt-${STATUS_TONE[status] ?? 'muted'}`}>{label}</span>;
}

export function AlertChips({ alerts = [] }) {
  if (!alerts.length) return null;
  return (
    <span className="alert-chips">
      {alerts.map((a) => <span key={a} className="badge danger">{a}</span>)}
    </span>
  );
}

export const formatMoney = (n, currency = 'INR') =>
  n == null ? '' : new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(n);

/** "Thu 17 Dec 2026" from 2026-12-17. */
export const longDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** "Thu 17 Dec, 10:30" in the clinic's time zone. */
export function whenIn(timeZone, instant) {
  const d = new Date(instant);
  try {
    const date = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone }).format(d).replace(',', '');
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d);
    return `${date}, ${time}`;
  } catch {
    return d.toLocaleString();
  }
}
