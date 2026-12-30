// The patient's notifications (/my/notifications): what the clinic changed, shared or answered, newest first.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { Checkbox, ErrorBox } from '../components/ui.jsx';
import { Priority } from '../components/NotePopups.jsx';
import { portal, PortalPage, Skeleton, usePatient, usePortal } from './kit.jsx';
import { SignedIn } from './My.jsx';

const TITLE = 'Notifications';
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function MyNotifications() {
  return <SignedIn title={TITLE} tabs><List /></SignedIn>;
}

function List() {
  const { notes, readNote } = usePatient();
  const [page, setPage] = useState(1);
  const { data, error, reload } = usePortal(`/notifications?page=${page}`);
  const [failure, setFailure] = useState(null);
  const [chosen, setChosen] = useState(null); // the groups as just ticked, before the server has answered
  const groups = chosen ?? data?.groups;
  // The bell heard of something new, or of one being read.
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => { if (notes) latest.current(); }, [notes]);
  const setGroup = async (key, on) => {
    setFailure(null);
    const next = groups.map((g) => (g.key === key ? { ...g, on } : g));
    setChosen(next);
    try { await portal('/notifications/settings', { method: 'PUT', body: { off: next.filter((g) => !g.on).map((g) => g.key) } }); } catch (err) { setChosen(groups); setFailure(err); }
  };
  return (
    <PortalPage title={TITLE} tabs>
      <ErrorBox error={error ?? failure} onRetry={error ? reload : undefined} />
      {!data && !error && <Skeleton kind="list" />}
      {data && (
        <div className="pt-cols">
          {data.items.length === 0 ? (
            <div className="pt-card pt-empty-card">
              <span className="pt-ic blue lg" aria-hidden="true"><Icon name="bell" size={22} /></span>
              <p className="muted">Nothing yet. Changes to your appointments, results and bills show here.</p>
            </div>
          ) : (
            <section className="pt-card" aria-label={TITLE}>
              {data.unread > 0 && <button type="button" className="linklike small" onClick={() => readNote({ all: true })}>Mark all read</button>}
              <ul className="pt-notes">
                {data.items.map((n) => (
                  <li key={n.id} className={n.read ? '' : 'unread'}>
                    <Link to={n.path ?? '/my'} onClick={() => { if (!n.read) readNote({ ids: [n.id] }); }}>
                      <b className="note-title">{n.title}<Priority of={n.priority} /></b>
                      {n.body && <span>{n.body}</span>}
                      <span>{when(n.at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {(page > 1 || data.more) && (
                <div className="row mt-16">
                  {page > 1 && <button type="button" className="btn sm" onClick={() => setPage(page - 1)}>Newer</button>}
                  {data.more && <button type="button" className="btn sm" onClick={() => setPage(page + 1)}>Older</button>}
                </div>
              )}
            </section>
          )}
          <section className="pt-card pt-note-groups pt-side" aria-label="Tell me about">
            <h2>Tell me about</h2>
            {groups.map((g) => <Checkbox key={g.key} checked={g.on} onChange={(v) => setGroup(g.key, v)} title={g.label} />)}
            <p className="muted small">Changes to a booking made by the clinic always show.</p>
          </section>
        </div>
      )}
    </PortalPage>
  );
}
