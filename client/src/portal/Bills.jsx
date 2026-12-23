// P09 Bills & records: what is owed (paid online through the same hosted checkout as deposits), every bill with its
// receipts, treatment plans waiting for an answer, and what the clinic shared: signed forms, documents, visit summaries.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { BASE } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { FieldErr, PortalPage, dateLabel, money, portal, usePortal } from './kit.jsx';
import { SignedIn } from './My.jsx';

const shortDate = (iso) => (iso ? dateLabel(iso, { day: 'numeric', month: 'short' }) : '');
const longDate = (iso) => (iso ? dateLabel(iso, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const BADGE = { paid: 'ok', partially_paid: 'warn', unpaid: 'danger', refunded: 'muted', part_refunded: 'muted' };
const RECORD_ICON = { visit: ['stethoscope', 'teal'], form: ['clipboard', 'violet'], document: ['file', 'blue'] };

export function MyBills() {
  return (
    <SignedIn title="Bills & records">
      <Bills />
    </SignedIn>
  );
}

function Bills() {
  const [patient, setPatient] = useState('');
  const { data, error, reload } = usePortal(`/bills${patient ? `?patient=${patient}` : ''}`);
  const location = useLocation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(location.state?.notice ?? null);
  const [payError, setPayError] = useState(null);
  const [paying, setPaying] = useState(null);
  useEffect(() => {
    if (location.state?.notice) navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);

  const pay = async (b) => {
    setPaying(b.slug);
    setPayError(null);
    try {
      const r = await portal('/bills/pay', { method: 'POST', body: { clinic: b.slug, patient: patient || undefined } });
      navigate(r.url);
    } catch (err) {
      setPayError(err);
      setPaying(null);
      reload();
    }
  };

  return (
    <PortalPage title="Bills & records" subtitle="What you owe, your receipts, and what your clinic shares with you" tabs wide>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <div className="pt-stack">
          {data.people.length > 0 && (
            <div className="pt-bill-people" role="group" aria-label="Showing for">
              <span className="pt-bill-people-label"><Icon name="users" size={15} />Showing for</span>
              {[{ id: '', name: 'Everyone' }, ...data.people].map((p) => (
                <button key={p.id || 'all'} type="button" className={`pt-bill-people-chip ${patient === p.id ? 'on' : ''}`} aria-pressed={patient === p.id} onClick={() => setPatient(p.id)}>
                  {p.self ? `${p.name} (me)` : p.name}
                </button>
              ))}
            </div>
          )}
          {notice && <p className="alert success" role="status">{notice}</p>}
          <ErrorBox error={payError} />
          <div className="pt-bills-grid">
          <div className="pt-stack">
          {data.balances.length === 0 && data.bills.length > 0 && (
            <section className="pt-card pt-paid-up" aria-label="Balance">
              <span className="pt-ic green" aria-hidden="true"><Icon name="check" size={18} /></span>
              <div><b>You’re all paid up</b><p className="muted small">Nothing is due{patient ? ' for this person' : ''}.</p></div>
            </section>
          )}

          {data.balances.map((b) => (
            <section key={b.slug} className="pt-card pt-balance" aria-label={`Balance due at ${b.clinic}`}>
              <div className="pt-balance-top">
                <span className="pt-ic rose" aria-hidden="true"><Icon name="receipt" size={16} /></span>
                <div>
                  <p className="pt-balance-label">Balance due{data.balances.length > 1 ? ` · ${b.clinic}` : ''}</p>
                  <p className="muted small">{b.count} {b.count === 1 ? 'bill' : 'bills'} · oldest from {shortDate(b.oldest)}</p>
                </div>
                <p className="pt-amount">{money(b.due, b.currency)}</p>
              </div>
              {b.pending ? (
                <p className="alert info mt-12">Your bank is confirming a payment for {b.clinic}.</p>
              ) : b.canPayOnline ? (
                <button type="button" className="btn primary block mt-12 pt-pay" disabled={paying === b.slug} onClick={() => pay(b)}>
                  <Icon name="lock" size={16} />Pay {money(b.due, b.currency)} online
                </button>
              ) : (
                <p className="muted small mt-12">{b.clinic} doesn’t take payments online. Pay at the clinic{b.phone ? ` or call ${b.phone}` : ''}.</p>
              )}
            </section>
          ))}

          <section>
            <h2 className="pt-card-h pt-section-h"><span className="pt-ic blue"><Icon name="receipt" size={16} /></span>Bills{data.bills.length > 0 && <span className="pt-tab-count">{data.bills.length}</span>}</h2>
            {data.bills.length ? (
              <div className="pt-rows pt-rows-ic">
                {data.bills.map((b) => {
                  const last = b.receipts.at(-1);
                  return (
                    <div key={b.id} className="pt-row">
                      <span className={`pt-row-ic ${b.due > 0 ? 'due' : BADGE[b.state] ?? 'muted'}`} aria-hidden="true"><Icon name={b.due > 0 ? 'receipt' : 'check'} size={16} /></span>
                      <div className="pt-row-main">
                        <b>{b.number} · {shortDate(b.date)}</b>
                        <span className="muted small">{[b.items, b.patient].filter(Boolean).join(' · ')}</span>
                      </div>
                      <div className="pt-row-side pt-bill-side">
                        <span className="pt-bill-amt">
                          {b.due > 0 ? <b className="pt-due-text">{money(b.due, b.currency)} due</b> : <b>{money(b.total, b.currency)}</b>}
                          {b.due > 0 && b.due < b.total && <span className="muted small">of {money(b.total, b.currency)}</span>}
                        </span>
                        <span className={`badge ${BADGE[b.state] ?? 'muted'}`}>{b.paying ? 'Confirming' : b.stateLabel}</span>
                        {last && <Link className="pt-pill-link" to={`/my/receipts/${last.id}`} aria-label={`Receipt for ${b.number}`}><Icon name="download" size={14} />Receipt</Link>}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="pt-card pt-empty-card sm"><span className="pt-ic blue" aria-hidden="true"><Icon name="receipt" size={16} /></span><p className="muted">No bills yet.</p></div>
            )}
          </section>

          </div>
          <div className="pt-stack">
          {data.plans.length > 0 && (
            <section>
              <h2 className="pt-card-h pt-section-h"><span className="pt-ic violet"><Icon name="clipboard" size={16} /></span>Waiting for you</h2>
              <div className="pt-list">
                {data.plans.map((p) => (
                  <div key={p.id} className="pt-booking plan">
                    <div className="pt-booking-main">
                      <div className="card-title-row">
                        <b>Treatment plan: {p.title}</b>
                        <span className="badge info">Proposed</span>
                      </div>
                      <span className="muted small">
                        {p.stages} {p.stages === 1 ? 'stage' : 'stages'} · estimated {money(p.estimate, p.currency)} · {p.clinic}{data.people.length ? ` · for ${p.patient}` : ''}
                      </span>
                    </div>
                    <div className="pt-actions">
                      <Link className="btn primary sm" to={`/my/plans/${p.id}`}>Review &amp; accept</Link>
                      {p.phone && <a className="btn sm" href={`tel:${p.phone.replace(/\s/g, '')}`}>Ask clinic</a>}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="pt-card-h pt-section-h"><span className="pt-ic teal"><Icon name="file" size={16} /></span>Shared by the clinic{data.records.length > 0 && <span className="pt-tab-count">{data.records.length}</span>}</h2>
            {data.records.length ? (
              <div className="pt-rows pt-rows-ic">
                {data.records.map((r) => (
                  <div key={`${r.type}-${r.id}`} className="pt-row">
                    <span className={`pt-row-ic ${(RECORD_ICON[r.type] ?? RECORD_ICON.document)[1]}`} aria-hidden="true"><Icon name={(RECORD_ICON[r.type] ?? RECORD_ICON.document)[0]} size={16} /></span>
                    <div className="pt-row-main">
                      <b>{r.title}</b>
                      <span className="muted small">{[shortDate(r.date), r.clinic, data.people.length ? r.patient : null].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="pt-row-side">
                      {r.type === 'document'
                        ? <a className="pt-pill-link" href={`${BASE}/api/portal/records/documents/${r.id}`} target="_blank" rel="noopener" aria-label={`Open ${r.title}`}>Open</a>
                        : <Link className="pt-pill-link" to={`/my/records/${r.type === 'visit' ? 'visits' : 'forms'}/${r.id}`} aria-label={`View ${r.title}`}>View</Link>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="pt-card pt-empty-card sm"><span className="pt-ic teal" aria-hidden="true"><Icon name="file" size={16} /></span><p className="muted">Nothing shared yet.</p></div>
            )}
            <p className="muted small mt-12 pt-note-line"><Icon name="shield" size={14} />You see only what your clinic chooses to share. Ask the clinic for anything else in your record.</p>
          </section>
          </div>
          </div>
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- treatment plan
export function MyPlan() {
  return (
    <SignedIn title="Treatment plan">
      <Plan />
    </SignedIn>
  );
}

function Plan() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/plans/${id}`);
  const navigate = useNavigate();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(null);
  const p = data?.plan;

  const decide = async (decision) => {
    setBusy(true);
    setErrors({});
    setFail(null);
    try {
      await portal(`/plans/${id}`, { method: 'POST', body: { decision, reason } });
      navigate('/my/bills', {
        state: { notice: decision === 'accept' ? `You accepted “${p.title}”. ${p.clinic} will book the next steps with you.` : `You declined “${p.title}”. ${p.clinic} has been told.` },
      });
    } catch (err) {
      if (err.fields) setErrors(err.fields);
      else setFail(err);
      setBusy(false);
    }
  };

  return (
    <PortalPage title="Treatment plan" back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {p && (
        <div className="pt-stack">
          <section className="pt-card">
            <h2 className="pt-h2 mt-0">{p.title}</h2>
            <p className="muted small">{p.clinic} · for {p.patient} · version {p.version}</p>
          </section>
          {p.stages.map((s) => (
            <section key={s.no} className="pt-card" aria-label={`Stage ${s.no}`}>
              <b>Stage {s.no}{s.title && s.title !== `Stage ${s.no}` ? ` · ${s.title}` : ''}</b>
              {s.target && <p className="muted small">{s.target}</p>}
              <div className="pt-rows mt-8 flat">
                {s.items.map((it, i) => (
                  <div key={i} className="pt-row">
                    <div className="pt-row-main">
                      <span>{it.name}</span>
                      {(it.area || it.practitioner) && <span className="muted small">{[it.area, it.practitioner].filter(Boolean).join(' · ')}</span>}
                    </div>
                    <div className="pt-row-side"><span>{money(it.price, p.currency)}</span></div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <section className="pt-card">
            <div className="pt-row flat-row">
              <b>Estimated total</b>
              <b>{money(p.estimate, p.currency)}</b>
            </div>
            <p className="muted small mt-8">An estimate: each visit is billed for what is done.</p>
          </section>
          <ErrorBox error={fail} />
          {p.status === 'proposed' ? (
            declining ? (
              <section className="pt-card pt-form">
                <div className="field">
                  <label htmlFor="decline-reason">Why are you declining?</label>
                  <textarea id="decline-reason" className="input" rows={3} placeholder="e.g. I'd like to discuss the cost first" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} aria-invalid={!!errors.reason} aria-describedby="reason-err" />
                  <FieldErr id="reason-err" msg={errors.reason} />
                </div>
                <div className="pt-actions">
                  <button type="button" className="btn danger" disabled={busy} onClick={() => decide('decline')}>Decline plan</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDeclining(false)}>Back</button>
                </div>
              </section>
            ) : (
              <div className="pt-stack">
                <p className="muted small">Accepting records your name and the time on the plan. It doesn’t book or charge anything.</p>
                <button type="button" className="btn primary block" disabled={busy} onClick={() => decide('accept')}>Accept plan</button>
                <button type="button" className="btn block" disabled={busy} onClick={() => setDeclining(true)}>Decline</button>
                {p.phone && <a className="btn block" href={`tel:${p.phone.replace(/\s/g, '')}`}>Ask clinic · {p.phone}</a>}
              </div>
            )
          ) : (
            <p className="alert info">
              {p.status === 'accepted' ? `Accepted by ${p.acceptedName}.` : p.status === 'declined' ? `Declined: ${p.declinedReason}` : 'This plan isn’t waiting for an answer.'}
            </p>
          )}
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- deposit receipt (PP-23)
export function MyDepositReceipt() {
  return (
    <SignedIn title="Receipt">
      <DepositReceipt />
    </SignedIn>
  );
}

function DepositReceipt() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/payments/${id}/receipt?format=json`);
  const [title, clinic, ...rest] = data?.lines ?? [];
  return (
    <PortalPage title="Receipt" back="/my">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <section className="pt-card pt-receipt">
            <b>{clinic}</b>
            <h2 className="pt-h2">{title}</h2>
            {rest.filter(Boolean).map((line, i) => <p key={i} className="small">{line}</p>)}
          </section>
          <button type="button" className="btn block mt-16 no-print" onClick={() => window.print()}>Download PDF</button>
        </>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- receipt
export function MyReceipt() {
  return (
    <SignedIn title="Receipt">
      <Receipt />
    </SignedIn>
  );
}

function Receipt() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/receipts/${id}`);
  const r = data?.receipt;
  const METHOD = { cash: 'Cash', card: 'Card', upi: 'UPI', bank: 'Bank transfer', online: 'Online', deposit: 'Deposit (online)', credit: 'Advance' };
  return (
    <PortalPage title="Receipt" back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {r && (
        <>
          <section className="pt-card pt-receipt">
            <b>{r.clinic.name}</b>
            {r.clinic.address && <p className="muted small">{r.clinic.address}</p>}
            {r.clinic.taxId && <p className="muted small">Tax ID {r.clinic.taxId}</p>}
            <h2 className="pt-h2">Receipt {r.number}</h2>
            <dl className="pt-facts">
              <div><dt>Date</dt><dd>{longDate(r.date)}, {r.time}</dd></div>
              <div><dt>Patient</dt><dd>{r.patient}</dd></div>
              <div><dt>Invoice</dt><dd>{r.invoice} · {money(r.invoiceTotal, r.currency)}</dd></div>
              {r.payments.map((x, i) => (
                <div key={i}><dt>{METHOD[x.method] ?? x.method}</dt><dd>{money(x.amount, r.currency)}{x.reference ? ` · ${x.reference}` : ''}</dd></div>
              ))}
              <div><dt>Paid</dt><dd><b>{money(r.amount, r.currency)}</b></dd></div>
              <div><dt>Balance due</dt><dd>{r.balance > 0 ? money(r.balance, r.currency) : 'Paid in full'}</dd></div>
            </dl>
            {r.footer && <p className="muted small mt-12">{r.footer}</p>}
          </section>
          <button type="button" className="btn block mt-16 no-print" onClick={() => window.print()}>Download PDF</button>
        </>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- signed form
export function MyFormRecord() {
  return (
    <SignedIn title="Signed form">
      <FormRecord />
    </SignedIn>
  );
}

function FormRecord() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/forms/${id}`);
  const f = data?.form;
  return (
    <PortalPage title={f?.title ?? 'Signed form'} subtitle={f ? `${f.clinic} · ${f.patient}` : undefined} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {f && (
        <section className="pt-card pt-stack pt-record">
          {f.body && <p className="pt-consent">{f.body}</p>}
          {f.answers.length > 0 && (
            <dl className="pt-facts">
              {f.answers.map((a, i) => (
                <div key={i}><dt>{a.label}</dt><dd>{{ yes: 'Yes', no: 'No' }[a.answer] ?? (String(a.answer ?? '') || '—')}</dd></div>
              ))}
            </dl>
          )}
          <div className="pt-record-sign">
            <span className="pt-ic teal" aria-hidden="true"><Icon name="check" size={16} /></span>
            <div><b aria-hidden="true">{f.signedName ?? f.patient}</b><small>Signed by {f.signedName ?? f.patient} on {longDate(f.date)}, {f.time} · version {f.version}</small></div>
          </div>
        </section>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- visit summary
export function MyVisitRecord() {
  return (
    <SignedIn title="Visit summary">
      <VisitRecord />
    </SignedIn>
  );
}

function VisitRecord() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/visits/${id}`);
  const v = data?.summary;
  return (
    <PortalPage title={v ? `Visit summary: ${v.service}` : 'Visit summary'} subtitle={v ? `${v.clinic} · ${v.patient}` : undefined} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {v && (
        <section className="pt-card pt-stack">
          <dl className="pt-facts">
            <div><dt>Date</dt><dd>{longDate(v.date)}, {v.time}</dd></div>
            <div><dt>Seen by</dt><dd>{v.practitioner}</dd></div>
            {v.diagnoses.length > 0 && <div><dt>Diagnosis</dt><dd>{v.diagnoses.join('; ')}</dd></div>}
            {v.procedures.length > 0 && <div><dt>Done today</dt><dd>{v.procedures.join('; ')}</dd></div>}
          </dl>
          {v.prescription.length > 0 && (
            <div>
              <h2 className="pt-h2 mt-0">Prescription</h2>
              <ul className="pt-rx">
                {v.prescription.map((r, i) => (
                  <li key={i}><b>{r.medicine}</b>{[r.dose, r.frequency, r.duration].some(Boolean) && <span className="muted"> · {[r.dose, r.frequency, r.duration].filter(Boolean).join(' · ')}</span>}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="muted small">Questions about this visit? Call {v.clinic}{v.phone ? ` on ${v.phone}` : ''}.</p>
        </section>
      )}
    </PortalPage>
  );
}
