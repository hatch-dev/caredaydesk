// Every notification of the person, newest first: what the Alerts menu shows, and the older ones.
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Checkbox, ErrorBox, Loading } from '../components/ui.jsx';
import { Priority } from '../components/NotePopups.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { Empty, Seg, Toolbar } from './pageKit.jsx';
import { PageHead, useWhen } from './ops/opsKit.jsx';
import { onNotesChanged } from './notesSignal.js';

export default function Notifications() {
  const { api, to } = useClinic();
  const when = useWhen();
  const [params, setParams] = useSearchParams();
  const show = params.get('show') === 'unread' ? 'unread' : '';
  const category = params.get('category') ?? '';
  const page = params.get('page') ?? '1';
  const go = (next) => setParams(Object.fromEntries(Object.entries({ show, category, ...next }).filter(([, v]) => v)));
  const { data, error, reload } = useClinicData(`/notifications/all?show=${show}&category=${encodeURIComponent(category)}&page=${encodeURIComponent(page)}`);
  // Something new came, or was read from the bell: the list follows.
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => onNotesChanged(() => latest.current({ background: true })), []);
  const [failure, setFailure] = useState(null);
  const read = async (body) => {
    setFailure(null);
    try { await api('/notifications/read', { method: 'POST', body }); await reload(); } catch (err) { setFailure(err); }
  };
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Notifications">
        <Link className="btn" to={to('notifications/settings')}>Settings</Link>
        {data?.counts.unread > 0 && !category && <button type="button" className="btn" onClick={() => read({ all: true })}>Mark all read</button>}
      </PageHead>
      <Toolbar>
        <Seg label="Show" options={[['', 'All', data?.counts.all], ['unread', 'Unread', data?.counts.unread]]} value={show} onChange={(v) => go({ show: v })} />
        {data?.categories.length > 1 && (
          <select className="input note-about" aria-label="About" value={category} onChange={(e) => go({ category: e.target.value })}>
            <option value="">Everything</option>
            {data.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        )}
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
                    <span className="op-notes-main"><b className="note-title">{n.title}<Priority of={n.priority} /></b>{n.body && <span>{n.body}</span>}</span>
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

const LEVELS = [['all', 'All'], ['important', 'Important only'], ['off', 'Urgent only']];

/** What the person is told about. Each change is saved at once. */
export function NotificationSettings() {
  const { api } = useClinic();
  const { data, error, reload, setData } = useClinicData('/notifications/settings');
  const [failure, setFailure] = useState(null);
  /** `shown`: how it looks at once, before the server has answered. */
  const save = async (body, shown) => {
    setFailure(null);
    setData({ ...data, ...shown });
    try { setData(await api('/notifications/settings', { method: 'PUT', body })); } catch (err) { setData(data); setFailure(err); }
  };
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Notification settings" back={['Notifications', 'notifications']} />
      <ErrorBox error={error ?? failure} onRetry={error ? reload : undefined} />
      {!data && !error && <Loading />}
      {data && (
        <section className="card pad note-settings" aria-label="Notification settings">
          <ul>
            {data.categories.map((c) => (
              <li key={c.key}>
                <span><b id={`note-${c.key}`}>{c.label}</b><span className="muted small">{c.hint}</span></span>
                <select className="input" aria-labelledby={`note-${c.key}`} value={c.level} onChange={(e) => save({ categories: { [c.key]: e.target.value } }, { categories: data.categories.map((x) => (x.key === c.key ? { ...x, level: e.target.value } : x)) })}>
                  {LEVELS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </li>
            ))}
          </ul>
          {data.department && <Checkbox checked={data.onlyDepartment} onChange={(v) => save({ onlyDepartment: v }, { onlyDepartment: v })} title={`Only patients of ${data.department}`} desc="Urgent ones and those meant for you still arrive" />}
          <Checkbox checked={data.popups} onChange={(v) => save({ popups: v }, { popups: v })} title="Show important ones on screen as they come" />
        </section>
      )}
    </div>
  );
}
