// "Ask the clinic" (/my/messages): one conversation per person and clinic. The clinic answers from its app; the patient
// is told by message or email that there is an answer, and reads it here.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { FieldErr, portal, PortalPage, Skeleton, usePortal } from './kit.jsx';
import { SignedIn } from './My.jsx';
import '../styles/portal-extras.css';

const TITLE = 'Ask the clinic';
const SUB = 'Questions about your visits, bills or treatment';
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const keyOf = (t) => `${t.slug}:${t.patientId}`;

export function MyMessages() {
  return <SignedIn title={TITLE} subtitle={SUB} tabs wide><Conversations /></SignedIn>;
}

function Conversations() {
  const { data, error, reload } = usePortal('/messages');
  const [params, setParams] = useSearchParams();
  const threads = data?.threads ?? [];
  const several = threads.length > 1;
  const people = new Set(threads.map((t) => t.patientId)).size > 1;
  const open = threads.find((t) => keyOf(t) === params.get('with')) ?? threads.find((t) => t.slug === params.get('clinic')) ?? threads[0];
  return (
    <PortalPage title={TITLE} subtitle={SUB} tabs wide>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="list" />}
      {data && !threads.length && (
        <div className="pt-card pt-empty-card">
          <span className="pt-ic blue lg" aria-hidden="true"><Icon name="message" size={22} /></span>
          <p className="muted">You can write to a clinic here once you have booked with it.</p>
        </div>
      )}
      {open && (
        <div className={several ? 'pm-split' : ''}>
          {several && (
            <nav className="pm-list" aria-label="Conversations">
              {threads.map((t) => (
                <button key={keyOf(t)} type="button" className={t === open ? 'on' : ''} aria-current={t === open || undefined} onClick={() => setParams({ with: keyOf(t) }, { replace: true })}>
                  <b>{t.clinic}</b>
                  {people && <small>{t.self ? 'For you' : `For ${t.patient}`}</small>}
                  {t.unread > 0 && <span className="pt-tab-count">{t.unread} new</span>}
                </button>
              ))}
            </nav>
          )}
          <Conversation key={keyOf(open)} t={open} people={people} onChange={reload} />
        </div>
      )}
    </PortalPage>
  );
}

function Conversation({ t, people, onChange }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  const count = t.messages.length;
  useEffect(() => {
    if (t.unread) portal('/messages/read', { method: 'POST', body: { clinic: t.slug, patientId: t.patientId } }).catch(() => {});
  }, [t.slug, t.patientId, t.unread]);
  useEffect(() => { if (count) end.current?.scrollIntoView({ block: 'nearest' }); }, [count]);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await portal('/messages', { method: 'POST', body: { clinic: t.slug, patientId: t.patientId, text } });
      setText('');
      onChange();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="pt-card pm-thread" aria-label={`Messages with ${t.clinic}`}>
      <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="message" size={16} /></span>{t.clinic}{people && <small className="muted">{t.self ? 'for you' : `for ${t.patient}`}</small>}</h2>
      <p className="pm-warn"><Icon name="info" size={15} /><span>Not for emergencies. If it can’t wait, call {t.phone ? <a href={`tel:${t.phone.replace(/\s+/g, '')}`}>{t.phone}</a> : 'the clinic'} or your local emergency number.</span></p>
      {count > 0 && (
        <ol className="pm-messages">
          {t.messages.map((m) => (
            <li key={m.id} className={m.mine ? 'mine' : ''}>
              <p>{m.text}</p>
              <small>{m.mine ? 'You' : m.by ?? t.clinic} · {when(m.at)}</small>
            </li>
          ))}
          <li ref={end} className="pm-end" aria-hidden="true" />
        </ol>
      )}
      {t.open ? (
        <form onSubmit={send} noValidate>
          <div className={`field${error?.fields?.text ? ' invalid' : ''}`}>
            <label htmlFor="pm-text">{count ? 'Your message' : 'Your question'}</label>
            <textarea id="pm-text" className="textarea" rows={3} maxLength={2000} value={text} placeholder={count ? '' : 'e.g. Can I eat before my visit on Monday?'} onChange={(e) => setText(e.target.value)} />
            <FieldErr id="pm-text-err" msg={error?.fields?.text} />
          </div>
          {error && !error.fields?.text && <ErrorBox error={error} />}
          <div className="pm-send">
            <small className="muted">The clinic’s team can read this. You’ll be told when they answer.</small>
            <button className="btn primary pt-icon-btn" disabled={busy || !text.trim()}><Icon name="send" size={15} />{busy ? 'Sending…' : 'Send'}</button>
          </div>
        </form>
      ) : <p className="muted small">{t.clinic} doesn’t take questions here at the moment.{t.phone ? ` Call ${t.phone}.` : ''}</p>}
    </section>
  );
}
