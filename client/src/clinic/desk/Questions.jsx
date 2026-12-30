// Patient questions: what patients ask from the portal ("Ask the clinic"), longest waiting first, and the conversation
// to answer in. Marking it done is for a thank-you, or when it was sorted out by phone.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { Empty, Seg, Toolbar } from '../pageKit.jsx';
import { whenIn } from './deskKit.jsx';
import '../../styles/questions.css';

const waited = (since) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 60_000));
  return min < 1 ? 'Just now' : min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
};

export default function Questions() {
  const { patientId } = useParams();
  const { api, to } = useClinic();
  const [show, setShow] = useState('waiting');
  const { data, error, reload } = useClinicData(`/questions?show=${show}`);
  const [failure, setFailure] = useState(null);
  useEffect(() => {
    const t = setInterval(() => reload({ background: true }), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const toggle = async () => {
    setFailure(null);
    try {
      await api('/questions/settings', { method: 'PUT', body: { on: !data.on } });
      await reload({ background: true });
    } catch (err) {
      setFailure(err);
    }
  };
  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>Patient questions</h1>
          <p className="sub">{data.waiting ? `${data.waiting} waiting for an answer` : 'Nobody is waiting for an answer'}</p>
        </div>
        {data.canSwitch && <label className="check qn-switch"><input type="checkbox" checked={data.on} onChange={toggle} /><span className="title">Patients can write from the portal</span></label>}
      </div>
      {failure && <ErrorBox error={failure} />}
      <Toolbar>
        <Seg label="Show" value={show} onChange={setShow} options={[['waiting', 'Waiting', data.waiting], ['all', 'All', data.total]]} />
      </Toolbar>
      <div className={`qn-split${patientId ? ' open' : ''}`}>
        <section className="card qn-list" aria-label="Conversations">
          {data.threads.length === 0 ? <Empty icon="message">{show === 'waiting' ? 'All answered. New questions show here.' : 'No questions yet. Patients write from “Ask the clinic” in the portal.'}</Empty> : (
            <ul>
              {data.threads.map((t) => (
                <li key={t.patientId}>
                  <Link to={to(`questions/${t.patientId}`)} className={t.patientId === patientId ? 'on' : ''} aria-current={t.patientId === patientId || undefined}>
                    <span className="qn-top"><b>{t.name}</b>{t.waiting > 0 ? <span className="badge warn">{waited(t.since)}</span> : <span className="badge muted">Answered</span>}</span>
                    <span className="muted small">{t.fromPatient ? '' : 'Clinic: '}{t.last}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        {patientId ? <Thread key={patientId} patientId={patientId} onChange={() => reload({ background: true })} />
          : data.threads.length > 0 && <section className="card qn-none"><Empty icon="message">Choose a question to read and answer it.</Empty></section>}
      </div>
    </div>
  );
}

function Thread({ patientId, onChange }) {
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const { data, error, reload, setData } = useClinicData(`/questions/${patientId}`);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const end = useRef(null);
  const count = data?.messages.length ?? 0;
  useEffect(() => { if (count) end.current?.scrollIntoView({ block: 'nearest' }); }, [count]);
  if (error) return <section className="card"><ErrorBox error={error} onRetry={reload} /></section>;
  if (!data) return <section className="card"><Loading inline /></section>;
  const run = async (key, path, body, done) => {
    setBusy(key);
    setFailure(null);
    setNotice(null);
    try {
      const r = await api(`/questions/${patientId}${path}`, { method: 'POST', body });
      setData(r);
      setNotice(done(r));
      if (key === 'reply') setText('');
      onChange();
    } catch (err) {
      setFailure(err.fields?.text ? { message: err.fields.text } : err);
    } finally {
      setBusy(null);
    }
  };
  const waiting = data.messages.some((m) => m.waiting);
  return (
    <section className="card qn-thread" aria-labelledby="qn-name">
      <div className="qn-head">
        <button type="button" className="btn sm qn-back" onClick={() => navigate(to('questions'))}><Icon name="arrowLeft" size={14} /> All questions</button>
        <h2 id="qn-name"><Link to={to(`patients/${data.patient.id}`)}>{data.patient.name}</Link> <span className="muted small nowrap">{data.patient.patientNo}</span></h2>
        {waiting && <button type="button" className="btn sm" disabled={!!busy} onClick={() => run('done', '/done', {}, () => 'Marked done, without a reply.')}>{busy === 'done' ? 'Saving…' : 'No reply needed'}</button>}
      </div>
      <ol className="qn-messages">
        {data.messages.map((m) => (
          <li key={m.id} className={m.fromPatient ? '' : 'clinic'}>
            <p>{m.text}</p>
            <small>{m.fromPatient ? data.patient.name : m.by ?? 'Clinic'} · {whenIn(meta.timezone, m.at)}{!m.fromPatient && (m.read ? ' · Read' : ' · Not read yet')}</small>
          </li>
        ))}
        <li ref={end} className="qn-end" aria-hidden="true" />
      </ol>
      {notice && <p className="alert success" role="status">{notice}</p>}
      {failure && <ErrorBox error={failure} />}
      {data.canReply ? (
        <form onSubmit={(e) => { e.preventDefault(); run('reply', '', { text }, (r) => (r.told ? `Sent. ${data.patient.name} was told by ${r.told}.` : 'Sent. It waits in the portal; we couldn’t message them about it.')); }}>
          <div className="field">
            <label htmlFor="qn-text">Your answer</label>
            <textarea id="qn-text" className="textarea" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
            <span className="hint">They read it in the portal. The notice they get doesn’t show what you wrote.</span>
          </div>
          <div className="row-actions mt-8"><button className="btn primary" disabled={!!busy || !text.trim()}>{busy === 'reply' ? 'Sending…' : 'Send answer'}</button></div>
        </form>
      ) : <p className="alert info">This patient no longer has a portal account. Call them instead.</p>}
    </section>
  );
}
