// A04 Messages: the automatic messages to patients (on or off, and on which channels), their wording, the consent
// and quiet-hours rules, and the delivery log where a failed message can be sent again. Managers change the
// settings; staff who reply to patient messages see the log.
import { useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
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
const CH_ICON = { whatsapp: 'message', sms: 'phone', email: 'mail' };
const MSG_ICON = { booking_confirmed: 'calendarCheck', reminder_24h: 'bell', reminder_2h: 'clock', booking_moved: 'calendar', booking_cancelled: 'close',
  intake_form: 'clipboard', receipt: 'receipt', payment_due: 'bell', estimate: 'file', followup_due: 'calendar', waitlist_offer: 'users' };
const RESULT_TONE = (r) => (r.status === 'failed' ? 'danger' : /deliver|read/i.test(r.result ?? '') ? 'ok' : 'info');
const nameOf = (m) => (m.key.startsWith('reminder') ? `${m.label} ${m.when}` : m.label);

function Wording({ message, template, sample, onSaved, onClose }) {
  const { api } = useClinic();
  const [form, setForm] = useState(template);
  const [tab, setTab] = useState('whatsapp');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const insert = (v) => {
    const el = box.current;
    const text = form[tab] ?? '';
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    setForm((f) => ({ ...f, [tab]: text.slice(0, at) + `{${v}}` + text.slice(end) }));
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + v.length + 2; } });
  };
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
    <section className="card mt-16 msg-wording" aria-labelledby="wording-title">
      <div className="card-title-row">
        <h2 id="wording-title"><span className="msg-ic" aria-hidden="true"><Icon name={MSG_ICON[message.key] ?? 'message'} size={16} /></span>Wording: {nameOf(message)}</h2>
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
        <textarea id="tpl-text" ref={box} className="textarea" rows={4} value={form[tab]} onChange={set(tab)} placeholder="e.g. Hi {patient_first_name}, see you {date} at {time}." />
        {errors[tab] && <span className="error">{errors[tab]}</span>}
        <div className="msg-vars"><span className="muted small">Tap to add:</span>
          {message.vars.map((v) => <button key={v} type="button" className="msg-var" onClick={() => insert(v)}>{`{${v}}`}</button>)}
        </div>
      </div>
      <div className="msg-preview">
        <span className="msg-preview-label"><Icon name={CH_ICON[tab]} size={14} /> How the patient sees it</span>
        <p className={`msg-bubble ${tab}`} aria-label="Preview">
          {tab === 'email' && <b className="block">{fill(form.subject, sample)}</b>}
          {fill(form[tab], sample) || <span className="muted">Nothing written yet.</span>}
        </p>
      </div>
      <p className="msg-warn"><Icon name="shield" size={14} /> Never put clinical details (diagnoses, results, medicines) in messages.</p>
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
        <h2 id="log-title"><span className="msg-ic teal" aria-hidden="true"><Icon name="send" size={16} /></span>Delivery log</h2>
        <label className={`msg-switch${failedOnly ? ' on' : ''}`}><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /><span className="msg-switch-ui" aria-hidden="true" /> Failed only</label>
      </div>
      <p className="muted small">Every message sent to a patient. A failed one can be sent again, or by another channel.</p>
      {notice && <div className="alert success mt-8" role="status">{notice}</div>}
      {failure && <div className="mt-8"><ErrorBox error={failure} /></div>}
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading inline /> : data.rows.length === 0 ? (
        <p className="rooms-empty muted">{failedOnly ? 'No failed messages. Everything got through.' : 'No messages sent yet.'}</p>
      ) : (
        <div className="table-wrap">
          <table className="table msg-log">
            <thead><tr><th scope="col">Sent</th><th scope="col">Patient</th><th scope="col">Message</th><th scope="col">Channel</th><th scope="col">Result</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.rows.map((r) => {
                const other = OTHER[r.channel];
                const open = r.status === 'failed' && !r.resent && !!r.patient;
                return (
                  <tr key={r.id} className={r.status === 'failed' && !r.resent ? 'msg-failed' : undefined}>
                    <td className="nowrap muted">{whenIn(meta.timezone, r.at)}</td>
                    <td>{r.patient ? <Link to={to(`patients/${r.patient.id}`)}>{r.patient.name}</Link> : r.to ? <>{r.to}<span className="muted small block">Not a patient yet</span></> : '—'}</td>
                    <td><b>{r.message}</b>{r.retry && <span className="muted small block">Sent again{r.by ? ` by ${r.by}` : ''}</span>}</td>
                    <td><span className="msg-ch"><Icon name={CH_ICON[r.channel] ?? 'message'} size={14} /> {CHANNELS.find(([k]) => k === r.channel)?.[1] ?? r.channelLabel}</span></td>
                    <td>
                      <span className={`badge ${RESULT_TONE(r)}`}>{r.status === 'failed' ? 'Failed' : r.result}</span>
                      {r.error && <span className="msg-err">{r.error}</span>}
                      {r.status === 'failed' && r.resent && <span className="muted small block">Sent again</span>}
                    </td>
                    <td className="num">
                      {open && (
                        <span className="row-actions">
                          {connected.includes(r.channel) && <button type="button" className="btn sm" disabled={busy === r.id} onClick={() => resend(r, r.channel)}>Retry</button>}
                          {connected.includes(other) && <button type="button" className="btn sm primary" disabled={busy === r.id} onClick={() => resend(r, other)}>Send by {label(other)}</button>}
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
    <div className="page desk-page msg-page">
      <div className="page-head">
        <div>
          <h1>Messages</h1>
          <p className="sub">What patients are sent automatically, on which channels, and what was delivered.</p>
        </div>
      </div>
      <div className="msg-channels" role="group" aria-label="Channels">
        {CHANNELS.map(([k, l]) => {
          const [tone, text] = STATUS[data.channels[k]];
          return (
            <div key={k} className={`msg-channel is-${tone}`}>
              <span className={`msg-ic ${tone === 'ok' ? 'teal' : tone === 'info' ? 'blue' : 'grey'}`} aria-hidden="true"><Icon name={CH_ICON[k]} size={17} /></span>
              <span className="msg-channel-text"><b>{l}</b><span className="sr-only">: </span><span className={`msg-dot ${tone}`}>{text}</span></span>
            </div>
          );
        })}
      </div>
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}

      <section className="card" aria-labelledby="auto-title">
        <div className="card-title-row">
          <h2 id="auto-title"><span className="msg-ic blue" aria-hidden="true"><Icon name="message" size={16} /></span>Automatic messages</h2>
        </div>
        <p className="muted small">Each message goes on the first ticked channel the patient can get; if it fails, the next one is tried.</p>
        <ul className="msg-list">
          {data.messages.map((m) => {
            const a = s.auto[m.key];
            const err = errors[`auto.${m.key}`];
            const on = m.always || m.manual || a.on;
            return (
              <li key={m.key} className={`msg-item${on ? '' : ' is-off'}`}>
                <span className="msg-ic" aria-hidden="true"><Icon name={MSG_ICON[m.key] ?? 'message'} size={17} /></span>
                <div className="msg-main">
                  <b className="msg-name">{m.timing ? m.label : nameOf(m)}</b>
                  {m.timing ? (
                    <span className="msg-when">
                      <select className="input sm" aria-label={`${nameOf(m)}: when`} value={a.timing} disabled={!can} onChange={(e) => change((d) => { d.auto[m.key].timing = Number(e.target.value); return d; })}>
                        {m.timing.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      {m.timing.after && <span className="muted small"> {m.timing.after}</span>}
                    </span>
                  ) : <span className="muted small block">{m.when}</span>}
                  {err && <span className="error small block">{err}</span>}
                </div>
                <div className="msg-chans">
                  {m.manual ? <span className="muted small">Channel chosen at the desk</span> : CHANNELS.map(([k, l]) => (
                    <label key={k} className={`msg-chip${a.channels.includes(k) ? ' on' : ''}${can ? '' : ' ro'}`}>
                      <input type="checkbox" aria-label={`${nameOf(m)} by ${l}`} checked={a.channels.includes(k)} disabled={!can} onChange={() => toggleChannel(m.key, k)} />
                      <Icon name={a.channels.includes(k) ? 'check' : CH_ICON[k]} size={13} /> {l}
                    </label>
                  ))}
                </div>
                <div className="msg-side">
                  {m.always || m.manual ? <span className="msg-always">Always on</span> : (
                    <label className={`msg-switch${a.on ? ' on' : ''}`}>
                      <input type="checkbox" aria-label={`${nameOf(m)} on`} checked={a.on} disabled={!can} onChange={(e) => change((d) => { d.auto[m.key].on = e.target.checked; return d; })} />
                      <span className="msg-switch-ui" aria-hidden="true" /> <span aria-hidden="true">{a.on ? 'On' : 'Off'}</span>
                    </label>
                  )}
                  {can && <button type="button" className="btn sm" aria-label={`Edit wording: ${nameOf(m)}`} onClick={() => setEditing(m.key)}><Icon name="edit" size={13} /> Wording</button>}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card mt-16" aria-labelledby="rules-title">
        <div className="card-title-row">
          <h2 id="rules-title"><span className="msg-ic violet" aria-hidden="true"><Icon name="shieldCheck" size={16} /></span>Consent and timing</h2>
        </div>
        <div className="msg-rule">
          <label className={`msg-switch${s.optedOnly ? ' on' : ''}`}>
            <input type="checkbox" checked={s.optedOnly} disabled={!can} onChange={(e) => change((d) => { d.optedOnly = e.target.checked; return d; })} />
            <span className="msg-switch-ui" aria-hidden="true" />
            <span><b>Only use the channels each patient opted into</b><span className="muted small block">Booking confirmations are always sent.</span></span>
          </label>
        </div>
        <div className="msg-rule">
          <label className={`msg-switch${s.quiet.on ? ' on' : ''}`}>
            <input type="checkbox" checked={s.quiet.on} disabled={!can} onChange={(e) => change((d) => { d.quiet.on = e.target.checked; return d; })} />
            <span className="msg-switch-ui" aria-hidden="true" />
            <span><b>No reminders or follow-ups between</b><span className="muted small block">Quiet hours: messages wait until the end of them.</span></span>
          </label>
          <div className="quiet-row msg-quiet">
            <div className={`field${errors['quiet.from'] ? ' invalid' : ''}`}>
              <input type="time" className="input" aria-label="Quiet from" value={s.quiet.from} disabled={!can || !s.quiet.on} onChange={(e) => change((d) => { d.quiet.from = e.target.value; return d; })} />
              {errors['quiet.from'] && <span className="error">{errors['quiet.from']}</span>}
            </div>
            <span className="muted">and</span>
            <div className={`field${errors['quiet.to'] ? ' invalid' : ''}`}>
              <input type="time" className="input" aria-label="Quiet until" value={s.quiet.to} disabled={!can || !s.quiet.on} onChange={(e) => change((d) => { d.quiet.to = e.target.value; return d; })} />
              {errors['quiet.to'] && <span className="error">{errors['quiet.to']}</span>}
            </div>
          </div>
        </div>
        {!can && <p className="muted small mt-12">Only the owner or a manager can change these.</p>}
      </section>
      {can && (
        <div className={`msg-savebar${dirty ? ' dirty' : ''}`}>
          <span>{dirty ? 'You have unsaved changes' : 'All changes saved'}</span>
          {dirty && <button type="button" className="btn" onClick={() => { setDraft(null); setErrors({}); }}>Undo changes</button>}
          <button type="button" className="btn primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}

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
