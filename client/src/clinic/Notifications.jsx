// Every notification of the person, newest first: what the Alerts menu shows, and the older ones.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { Empty, Seg, Toolbar } from './pageKit.jsx';
import { PageHead, useWhen } from './ops/opsKit.jsx';

export default function Notifications() {
  const { api, to } = useClinic();
  const when = useWhen();
  const [params, setParams] = useSearchParams();
  const show = params.get('show') === 'unread' ? 'unread' : '';
  const page = params.get('page') ?? '1';
  const go = (next) => setParams(Object.fromEntries(Object.entries({ show, ...next }).filter(([, v]) => v)));
  const { data, error, reload } = useClinicData(`/notifications/all?show=${show}&page=${encodeURIComponent(page)}`);
  const [failure, setFailure] = useState(null);
  const read = async (body) => {
    setFailure(null);
    try { await api('/notifications/read', { method: 'POST', body }); await reload(); } catch (err) { setFailure(err); }
  };
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Notifications">
        {data?.counts.unread > 0 && <button type="button" className="btn" onClick={() => read({ all: true })}>Mark all read</button>}
      </PageHead>
      <Toolbar>
        <Seg label="Show" options={[['', 'All', data?.counts.all], ['unread', 'Unread', data?.counts.unread]]} value={show} onChange={(v) => go({ show: v })} />
      </Toolbar>
      <ErrorBox error={error ?? failure} onRetry={error ? reload : undefined} />
      {!data && !error && <Loading />}
      {data && (
        <section className="card pk-list" aria-label="Notifications">
          {data.items.length === 0 ? <Empty icon="bell">{show ? 'Nothing unread.' : 'No notifications yet.'}</Empty> : (
            <ul className="op-notes">
              {data.items.map((n) => (
                <li key={n.id} className={n.read ? '' : 'unread'}>
                  <Link to={to(n.path ?? 'tasks')} onClick={() => { if (!n.read) read({ ids: [n.id] }); }}>
                    <span className="op-notes-main"><b>{n.title}</b>{n.body && <span>{n.body}</span>}</span>
                    <span className="muted small nowrap">{when(n.at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {data && (data.page > 1 || data.more) && (
        <div className="row mt-16">
          {data.page > 1 && <button type="button" className="btn" onClick={() => go({ page: data.page > 2 ? String(data.page - 1) : '' })}>Newer</button>}
          {data.more && <button type="button" className="btn" onClick={() => go({ page: String(data.page + 1) })}>Older</button>}
        </div>
      )}
    </div>
  );
}
