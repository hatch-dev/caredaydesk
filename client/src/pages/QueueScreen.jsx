// The waiting-room screen, for a TV: who is being seen and who is next, by queue number. Nobody is signed in on it, so
// it shows numbers only. Opened by a secret link from Today in the clinic app, for every practitioner or for one with a
// waiting room of their own; refreshes by itself.
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.js';
import '../styles/queue-screen.css';

const EVERY = 8000;

export default function QueueScreen() {
  const { slug, key, practitionerId } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [time, setTime] = useState(() => new Date());
  const seen = useRef(null);
  const [called, setCalled] = useState([]);
  useEffect(() => {
    let stop = false;
    let timer;
    const load = async () => {
      try {
        const d = await api(`/portal/queue/${slug}/${key}${practitionerId ? `/${practitionerId}` : ''}`);
        if (stop) return;
        // Numbers that weren't being seen a moment ago light up until the next change.
        const now = d.practitioners.flatMap((p) => p.now);
        if (seen.current && now.some((n) => !seen.current.includes(n))) setCalled(now.filter((n) => !seen.current.includes(n)));
        seen.current = now;
        setData(d);
        setError(null);
      } catch (err) {
        if (stop) return;
        // A dropped connection keeps the last numbers on the screen; a link that no longer works says so.
        setError(err);
        if (err.status === 404) setData(null);
      }
      if (!stop) timer = setTimeout(load, EVERY);
    };
    load();
    const clock = setInterval(() => setTime(new Date()), 10_000);
    return () => { stop = true; clearTimeout(timer); clearInterval(clock); };
  }, [slug, key, practitionerId]);
  useEffect(() => { document.title = data ? `Waiting room: ${data.single ? data.practitioners[0].practitioner : data.clinic}` : 'Waiting room'; }, [data]);

  const dense = data?.practitioners.length > 4; // two rows: fewer of the next numbers
  const shown = dense ? 3 : data?.single ? 8 : 6;
  if (!data) return <main className="qs"><p className="qs-empty">{error ? error.message : 'Loading…'}</p></main>;
  return (
    <main className="qs">
      <header className="qs-head">
        <h1>{data.logo && <img src={data.logo} alt="" />}{data.clinic}</h1>
        <time>{time.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: data.timezone })}</time>
      </header>
      {data.practitioners.length === 0 ? <p className="qs-empty">Nobody is waiting right now.</p> : (
        <div className={`qs-grid${dense ? ' dense' : ''}${data.single ? ' one' : ''}`} aria-live="polite">
          {data.practitioners.map((p) => (
            <section key={p.practitioner} className="qs-card" aria-label={p.practitioner}>
              <div className="qs-who"><h2>{p.practitioner}</h2>{p.room && <p>{p.room}</p>}</div>
              <div className={`qs-seeing${p.now.length ? '' : ' free'}`}>
                <p className="qs-label">Now seeing</p>
                <p className={`qs-now${p.now.length > 1 ? ' many' : ''}`}>{p.now.length ? p.now.map((n) => <b key={n} className={called.includes(n) ? 'called' : ''}>{n}</b>) : <span>No one right now</span>}</p>
              </div>
              <div className="qs-up">
                <p className="qs-label">Next</p>
                <p className="qs-next">{p.next.length ? p.next.slice(0, shown).map((n) => <b key={n}>{n}</b>) : <span>Nobody waiting</span>}{p.next.length > shown && <span>+{p.next.length - shown} more</span>}</p>
              </div>
            </section>
          ))}
        </div>
      )}
      <footer className="qs-foot">Your number is given at check-in. Urgent patients may be seen first.{error && ' · Reconnecting…'}</footer>
    </main>
  );
}
