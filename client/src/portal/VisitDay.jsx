// What a booking card offers on the day ("I'm here", "Running late", the queue number) and after it (how was it?).
import { useState } from 'react';
import { BASE } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Modal } from '../components/ui.jsx';
import { FieldErr, portal } from './kit.jsx';
import '../styles/portal-extras.css';

const LATE = [5, 10, 15, 20, 30];

export function DayStatus({ b, onChange }) {
  const [late, setLate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const say = async (body) => {
    setBusy(true);
    setError(null);
    try {
      await portal(`/bookings/${b.id}/arrival`, { method: 'POST', body });
      setLate(false);
      onChange();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (b.token != null) {
    return (
      <div className="vd-token">
        <b>{b.token}</b>
        <span role="status"><strong>Your number</strong>{b.status === 'in_treatment' ? 'You’re being seen now' : b.ahead === 0 ? 'You’re next' : b.ahead != null ? `${b.ahead} ${b.ahead === 1 ? 'person' : 'people'} before you` : 'Listen for your number'}</span>
        {b.queue && <a className="btn sm" href={`${BASE}${b.queue}`} target="_blank" rel="noopener"><Icon name="screen" size={14} />Live queue</a>}
      </div>
    );
  }
  if (!b.canSayArrival) return null;
  return (
    <div className="vd-day">
      {b.arrival && <p role="status"><Icon name="check" size={15} />{b.arrival.status === 'here' ? 'The clinic knows you’re here. They’ll check you in at the desk.' : `The clinic knows you’ll be about ${b.arrival.minutes} minutes late.`}</p>}
      {late ? (
        <div className="vd-late" role="group" aria-label="How late will you be?">
          <span>How late?</span>
          {LATE.map((m) => <button key={m} type="button" className="btn sm" disabled={busy} onClick={() => say({ status: 'late', minutes: m })}>{m} min</button>)}
          <button type="button" className="linklike small" onClick={() => setLate(false)}>Back</button>
        </div>
      ) : (
        <div className="vd-late">
          {b.arrival?.status !== 'here' && <button type="button" className="btn sm primary" disabled={busy} onClick={() => say({ status: 'here' })}><Icon name="mapPin" size={14} />I’m here</button>}
          {b.arrival?.status !== 'here' && <button type="button" className="btn sm" disabled={busy} onClick={() => setLate(true)}><Icon name="clock" size={14} />Running late</button>}
        </div>
      )}
      {error && <ErrorBox error={error} />}
    </div>
  );
}

const WORDS = ['', 'Poor', 'Not great', 'Okay', 'Good', 'Excellent'];

export function RateDialog({ b, onClose, onDone }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await portal(`/bookings/${b.id}/feedback`, { method: 'POST', body: { rating, comment } });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title="How was your visit?" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Not now</button>
        <button type="button" className="btn primary" disabled={busy || !rating} onClick={send}>{busy ? 'Sending…' : 'Send'}</button>
      </>
    )}>
      <p className="muted">{b.service} with {b.practitioner} at {b.clinic.name}. Only the clinic sees your answer.</p>
      <fieldset className="vd-stars">
        <legend className="sr-only">Stars</legend>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={n <= rating ? 'on' : ''} title={WORDS[n]}>
            <input type="radio" name="rating" value={n} checked={rating === n} onChange={() => setRating(n)} />
            <span aria-hidden="true">★</span><span className="sr-only">{n} {n === 1 ? 'star' : 'stars'}: {WORDS[n]}</span>
          </label>
        ))}
        <b aria-hidden="true">{WORDS[rating]}</b>
      </fieldset>
      <FieldErr id="vd-rating-err" msg={error?.fields?.rating} />
      <div className="field mt-12">
        <label htmlFor="vd-comment">Anything to add? (optional)</label>
        <textarea id="vd-comment" className="textarea" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        <FieldErr id="vd-comment-err" msg={error?.fields?.comment} />
      </div>
      {error && !error.fields && <ErrorBox error={error} />}
    </Modal>
  );
}
