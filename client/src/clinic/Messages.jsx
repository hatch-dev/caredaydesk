// A04 Messages: the automatic messages to patients (on or off, and on which channels), their wording, the consent
// and quiet-hours rules, and the delivery log where a failed message can be sent again. Managers change the
// settings; staff who reply to patient messages see the log.
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { whenIn } from './desk/deskKit.jsx';

const CHANNELS = [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']];
const STATUS = { connected: ['ok', 'Connected'], test: ['info', 'Test mode'], off: ['muted', 'Not connected'] };
// A failed message can go by the next channel instead: WhatsApp → SMS, SMS → email, email → SMS.
const OTHER = { whatsapp: 'sms', sms: 'email', email: 'sms' };
const fill = (text, vars) => String(text ?? '').replace(/\{([a-z_]+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
const nameOf = (m) => (m.key.startsWith('reminder') ? `${m.label} ${m.when}` : m.label);

function Wording({ message, template, sample, onSaved, onClose }) {
  const { api } = useClinic();
  const [form, setForm] = useState(template);
  const [tab, setTab] = useState('whatsapp');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErrors({});
    setFailure(null);
    try {
      await api(`/messages/templates/${message.key}`, { method: 'PUT', body: form });
      await onSaved(`${nameOf(message)}: wording saved.`);
    } catch (err) {
      if (err.fields) {
        setErrors(err.fields);
        const first = CHANNELS.find(([k]) => err.fields[k] || (k === 'email' && err.fields.subject));
        if (first) setTab(first[0]);
      } else setFailure(err);
      setBusy(false);
    }
  };
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setErrors((x) => ({ ...x, [k]: undefined }));
  };
  return (
    <section className="card mt-16" aria-labelledby="wording-title">
      <div className="card-title-row">
        <h2 id="wording-title">Wording: {nameOf(message)}</h2>
        <div className="seg" role="group" aria-label="Channel">
          {CHANNELS.map(([k, l]) => (
            <button key={k} type="button" className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {l}{(errors[k] || (k === 'email' && errors.subject)) ? ' !' : ''}
            </button>
          ))}
        </div>
      </div>
      {tab === 'email' && (
        <div className={`field mt-12${errors.subject ? ' invalid' : ''}`}>
          <label htmlFor="tpl-subject">Subject</label>
          <input id="tpl-subject" className="input" value={form.subject} onChange={set('subject')} />
          {errors.subject && <span className="error">{errors.subject}</span>}
        </div>
      )}
      <div className={`field mt-12${errors[tab] ? ' invalid' : ''}`}>
        <label htmlFor="tpl-text">Message</label>
        <textarea id="tpl-text" className="textarea" rows={4} value={form[tab]} onChange={set(tab)} />
        {errors[tab] && <span className="error">{errors[tab]}</span>}
        <span className="hint">You can use: {message.vars.map((v) => `{${v}}`).join(' ')}</span>
      </div>
      <p className="muted small mt-8" aria-label="Preview"><strong>Preview:</strong> {tab === 'email' ? `${fill(form.subject, sample)} — ` : ''}{fill(form[tab], sample)}</p>
      <p className="muted small">Never put clinical details (diagnoses, results, medicines) in messages.</p>
      {failure && <div className="mt-8"><ErrorBox error={failure} /></div>}
      <div className="row-actions mt-12">
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save wording'}</button>
      </div>
    </section>
  );
}

function DeliveryLog({ connected }) {
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const [failedOnly, setFailedOnly] = useState(false);
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(null);
  const { data, error, reload } = useClinicData(`/messages/log${failedOnly ? '?failed=1' : ''}`);
  const resend = async (row, channel) => {
    setBusy(row.id);
    setNotice(null);
    setFailure(null);
    try {
      const r = await api(`/messages/log/${row.id}/resend`, { method: 'POST', body: { channel } });
      setNotice(`${row.message} sent to ${row.patient.name} by ${r.channel}.`);
      await reload();
    } catch (err) {
      setFailure(err.fields?.channel ? { message: err.fields.channel } : err);
    }
    setBusy(null);
  };
  const label = (c) => CHANNELS.find(([k]) => k === c)[1];
  return (
    <section className="card mt-16" aria-labelledby="log-title">
      <div className="card-title-row">
        <h2 id="log-title">Delivery log</h2>
        <label className="check"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> Failed only</label>
      </div>
      {notice && <div className="alert success mt-8" role="status">{notice}</div>}
      {failure && <div className="mt-8"><ErrorBox error={failure} /></div>}
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : data.rows.length === 0 ? (
        <p className="rooms-empty muted">{failedOnly ? 'No failed messages.' : 'No messages sent yet.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Sent</th><th scope="col">Patient</th><th scope="col">Message</th><th scope="col">Channel</th><th scope="col">Result</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.rows.map((r) => {
                const other = OTHER[r.channel];
                const open = r.status === 'failed' && !r.resent;
                return (
                  <tr key={r.id}>
                    <td>{whenIn(meta.timezone, r.at)}</td>
                    <td>{r.patient ? <Link to={to(`patients/${r.patient.id}`)}>{r.patient.name}</Link> : '—'}</td>
                    <td>{r.message}{r.retry && <span className="muted small"> · sent again{r.by ? ` by ${r.by}` : ''}</span>}</td>
                    <td>{r.channelLabel}</td>
                    <td>
                      {r.status === 'failed' ? <span className="badge danger">Failed</span> : r.result}
                      {r.error && <span className="muted small"> {r.error}</span>}
                      {r.status === 'failed' && r.resent && <span className="muted small"> · sent again</span>}
                    </td>
                    <td className="num">
                      {open && (
                        <span className="row-actions">
                          {connected.includes(r.channel) && <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => resend(r, r.channel)}>Retry</button>}
                          {connected.includes(other) && <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => resend(r, other)}>Send by {label(other)}</button>}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Messages() {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData('/messages');
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(null);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;

  const s = draft ?? { auto: data.auto, optedOnly: data.optedOnly, quiet: data.quiet };
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify({ auto: data.auto, optedOnly: data.optedOnly, quiet: data.quiet });
  const can = data.canManage;
  const change = (fn) => setDraft((d) => fn(structuredClone(d ?? s)));
  const toggleChannel = (key, c) => change((d) => {
    const has = d.auto[key].channels.includes(c);
    d.auto[key].channels = has ? d.auto[key].channels.filter((x) => x !== c) : [...d.auto[key].channels, c];
    return d;
  });
  const connected = Object.entries(data.channels).filter(([, v]) => v !== 'off').map(([k]) => k);
  const save = async () => {
    setBusy(true);
    setErrors({});
    setFailure(null);
    setNotice(null);
    try {
      const r = await api('/messages/settings', { method: 'PUT', body: s });
      setNotice(r.changed.length ? 'Messages saved.' : 'Nothing changed.');
      setDraft(null);
      await reload();
    } catch (err) {
      if (err.fields) setErrors(err.fields);
      else setFailure(err);
    }
    setBusy(false);
  };
  const editingMessage = data.messages.find((m) => m.key === editing);

  return (
    <div className="page desk-page">
      <div className="page-head">
        <div>
          <h1>Messages</h1>
          <p className="sub">What patients are sent automatically, on which channels, and what was delivered.</p>
        </div>
        <div className="chips" aria-label="Channels">
          {CHANNELS.map(([k, l]) => {
            const [tone, text] = STATUS[data.channels[k]];
            return <span key={k} className={`badge ${tone}`}>{l}: {text}</span>;
          })}
        </div>
      </div>
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}

      <section className="card" aria-labelledby="auto-title">
        <h2 id="auto-title">Automatic messages</h2>
        <p className="muted small">Each message goes on the first ticked channel the patient can get; if it fails, the next one is tried.</p>
        <div className="table-wrap">
          <table className="table messages-table">
            <thead>
              <tr>
                <th scope="col">Message</th><th scope="col">When</th>
                {CHANNELS.map(([k, l]) => <th key={k} scope="col" className="center">{l}</th>)}
                <th scope="col" className="center">On</th>
                {can && <th scope="col"><span className="sr-only">Wording</span></th>}
              </tr>
            </thead>
            <tbody>
              {data.messages.map((m) => {
                const a = s.auto[m.key];
                const err = errors[`auto.${m.key}`];
                return (
                  <tr key={m.key}>
                    <td className="msg-name">{m.label}{err && <span className="error small"> {err}</span>}</td>
                    <td>
                      {m.timing ? (
                        <>
                          <select className="input sm" aria-label={`${nameOf(m)}: when`} value={a.timing} disabled={!can} onChange={(e) => change((d) => { d.auto[m.key].timing = Number(e.target.value); return d; })}>
                            {m.timing.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </select>
                          {m.timing.after && <span className="muted small"> {m.timing.after}</span>}
                        </>
                      ) : m.when}
                    </td>
                    {m.manual ? <td colSpan={3} className="muted center">Chosen at the desk</td> : CHANNELS.map(([k, l]) => (
                      <td key={k} className="center">
                        <input type="checkbox" aria-label={`${nameOf(m)} by ${l}`} checked={a.channels.includes(k)} disabled={!can} onChange={() => toggleChannel(m.key, k)} />
                      </td>
                    ))}
                    <td className="center">
                      {m.always || m.manual ? <span className="muted small">Always</span> : (
                        <input type="checkbox" aria-label={`${nameOf(m)} on`} checked={a.on} disabled={!can} onChange={(e) => change((d) => { d.auto[m.key].on = e.target.checked; return d; })} />
                      )}
                    </td>
                    {can && <td className="num"><button type="button" className="btn sm" aria-label={`Edit wording: ${nameOf(m)}`} onClick={() => setEditing(m.key)}>Edit wording</button></td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <h3 className="mt-16">Consent and timing</h3>
        <label className="check mt-8">
          <input type="checkbox" checked={s.optedOnly} disabled={!can} onChange={(e) => change((d) => { d.optedOnly = e.target.checked; return d; })} />
          Only use the channels each patient opted into (booking confirmations are always sent)
        </label>
        <div className="quiet-row mt-8">
          <label className="check">
            <input type="checkbox" checked={s.quiet.on} disabled={!can} onChange={(e) => change((d) => { d.quiet.on = e.target.checked; return d; })} />
            No reminders or follow-ups between
          </label>
          <div className={`field${errors['quiet.from'] ? ' invalid' : ''}`}>
            <input type="time" className="input" aria-label="Quiet from" value={s.quiet.from} disabled={!can || !s.quiet.on} onChange={(e) => change((d) => { d.quiet.from = e.target.value; return d; })} />
            {errors['quiet.from'] && <span className="error">{errors['quiet.from']}</span>}
          </div>
          <span>and</span>
          <div className={`field${errors['quiet.to'] ? ' invalid' : ''}`}>
            <input type="time" className="input" aria-label="Quiet until" value={s.quiet.to} disabled={!can || !s.quiet.on} onChange={(e) => change((d) => { d.quiet.to = e.target.value; return d; })} />
            {errors['quiet.to'] && <span className="error">{errors['quiet.to']}</span>}
          </div>
        </div>
        {can && (
          <div className="row-actions mt-16">
            {dirty && <button type="button" className="btn" onClick={() => { setDraft(null); setErrors({}); }}>Undo changes</button>}
            <button type="button" className="btn primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        )}
        {!can && <p className="muted small mt-12">Only the owner or a manager can change these.</p>}
      </section>

      {editingMessage && (
        <Wording
          key={editing}
          message={editingMessage}
          template={data.templates[editing]}
          sample={data.sample}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => { setEditing(null); setNotice(msg); await reload(); }}
        />
      )}

      <DeliveryLog connected={connected} />
    </div>
  );
}
