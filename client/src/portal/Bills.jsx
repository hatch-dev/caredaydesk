// P09 Bills & records: what is owed (paid online through the same hosted checkout as deposits), every bill with its
// receipts, treatment plans waiting for an answer, and what the clinic shared: signed forms, documents, visit summaries.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { BASE } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { AskClinic, dateLabel, FieldErr, money, portal, PortalPage, Skeleton, usePortal } from './kit.jsx';
import LabReport from '../components/LabReport.jsx';
import PrintSheet, { Letterhead, RxTable, doctorWho, patientWho, printDay } from '../components/PrintSheet.jsx';
import { SignedIn } from './My.jsx';
import SendDocument from './SendDocument.jsx';
import '../styles/portal-extras.css';

const shortDate = (iso) => (iso ? dateLabel(iso, { day: 'numeric', month: 'short' }) : '');
const longDate = (iso) => (iso ? dateLabel(iso, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const BADGE = { paid: 'ok', partially_paid: 'warn', unpaid: 'danger', refunded: 'muted', part_refunded: 'muted' };
const RECORD_ICON = { letter: ['mail', 'amber'], visit: ['stethoscope', 'teal'], form: ['clipboard', 'violet'], document: ['file', 'blue'], lab: ['activity', 'rose'] };
const RECORD_PATH = { visit: 'visits', form: 'forms', lab: 'lab', letter: 'letters' };

export function MyBills() {
  return (
    <SignedIn title="Bills & records" subtitle="What you owe, your receipts, and what your clinic shares with you" tabs>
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
    <PortalPage title="Bills & records" subtitle="What you owe, your receipts, and what your clinic shares with you" tabs>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="list" />}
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
            <div className="pt-records-head">
              <h2 className="pt-card-h pt-section-h"><span className="pt-ic teal"><Icon name="file" size={16} /></span>Records{data.records.length > 0 && <span className="pt-tab-count">{data.records.length}</span>}</h2>
              <SendDocument places={data.sendTo} maxMb={data.maxMb} onSent={(msg) => { setNotice(msg); reload(); }} />
            </div>
            {data.records.length ? (
              <div className="pt-rows pt-rows-ic">
                {data.records.map((r) => (
                  <div key={`${r.type}-${r.id}`} className="pt-row">
                    <span className={`pt-row-ic ${(RECORD_ICON[r.type] ?? RECORD_ICON.document)[1]}`} aria-hidden="true"><Icon name={(RECORD_ICON[r.type] ?? RECORD_ICON.document)[0]} size={16} /></span>
                    <div className="pt-row-main">
                      <b>{r.title}</b>
                      <span className="muted small">{[r.mine ? `You sent it ${shortDate(r.date)}` : shortDate(r.date), r.clinic, data.people.length ? r.patient : null].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="pt-row-side">
                      {r.type === 'document'
                        ? <a className="pt-pill-link" href={`${BASE}/api/portal/records/documents/${r.id}`} target="_blank" rel="noopener" aria-label={`Open ${r.title}`}>Open</a>
                        : <Link className="pt-pill-link" to={`/my/records/${RECORD_PATH[r.type] ?? 'forms'}/${r.id}`} aria-label={`View ${r.title}`}>View</Link>}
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
    <SignedIn title="Treatment plan" back="/my/bills">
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
      {!data && !error && <Skeleton kind="detail" />}
      {p && (
        <div className="pt-cols">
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
          </div>
          <div className="pt-stack pt-side">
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
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- receipts: one layout for bill and deposit receipts
/** A receipt as a paper slip: the clinic, a Paid stamp, the amount, then label/value rows. `pdf`: where its PDF is, laid out like the clinic's own. */
function ReceiptSlip({ clinic, address, taxId, number, refunded = false, part = false, pdf, amount, when, rows, footer, back, backLabel }) {
  return (
    <div className="pt-cols">
      <section className="pt-card pt-receipt pt-slip" aria-labelledby="receipt-h">
        <div className="pt-slip-top">
          <div className="pt-slip-clinic">
            <span className="pt-ic teal" aria-hidden="true"><Icon name="hospital" size={18} /></span>
            <span>
              <b>{clinic}</b>
              {address && <small>{address}</small>}
              {taxId && <small>Tax ID {taxId}</small>}
            </span>
          </div>
          <span className={`pt-slip-stamp ${refunded ? 'refunded' : part ? 'part' : ''}`}><Icon name={refunded ? 'refund' : part ? 'clock' : 'check'} size={14} />{refunded ? 'Refunded' : part ? 'Part paid' : 'Paid'}</span>
        </div>
        <div className="pt-slip-amount">
          <h2 id="receipt-h" className="pt-slip-no">Receipt {number}</h2>
          {amount && <p className="pt-slip-total"><small>Amount paid</small><b>{amount}</b></p>}
          {when && <p className="muted small">{when}</p>}
        </div>
        <dl className="pt-slip-rows">
          {rows.filter(Boolean).map(([label, value, tone]) => (
            <div key={label} className={tone ?? ''}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        {footer && <p className="muted small pt-slip-foot">{footer}</p>}
      </section>
      <div className="pt-side no-print">
      <div className="pt-slip-actions">
        <a className="btn primary" href={`${BASE}/api/portal${pdf}`} download><Icon name="download" size={16} />Download PDF</a>
        <Link className="btn" to={back}>{backLabel}</Link>
      </div>
      </div>
    </div>
  );
}

export function MyDepositReceipt() {
  return (
    <SignedIn title="Receipt" subtitle="Your booking deposit" back="/my">
      <DepositReceipt />
    </SignedIn>
  );
}

function DepositReceipt() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/payments/${id}/receipt?format=json`);
  // The server sends the receipt as lines: "Receipt …", the clinic, its address and tax ID, a blank line, then
  // "Label: value" lines and the clinic's footer.
  const lines = data?.lines ?? [];
  const blank = lines.indexOf('');
  const head = blank < 0 ? lines : lines.slice(0, blank);
  const body = blank < 0 ? [] : lines.slice(blank + 1).filter(Boolean);
  const [title = '', clinic = '', ...more] = head;
  const pairs = body.map((l) => l.match(/^([A-Z][A-Za-z ]+): (.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]);
  const value = (k) => pairs.find(([l]) => l === k)?.[1];
  const footer = body.filter((l) => !/^([A-Z][A-Za-z ]+): /.test(l)).join(' ');
  // "INR 300.00 (deposit)" → ₹300; "23/12/2026, 10:15:02" → 23 Dec 2026, 10:15. Anything else is shown as sent.
  const amt = value('Amount')?.match(/^([A-Z]{3}) ([\d.]+)/);
  const paid = value('Paid')?.match(/^(\d{2})\/(\d{2})\/(\d{4}),? (\d{2}:\d{2})/);
  return (
    <PortalPage title="Receipt" subtitle="Your booking deposit" back="/my">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {data && (
        <ReceiptSlip
          clinic={clinic}
          address={more.find((l) => l && !l.startsWith('Tax ID'))}
          taxId={more.find((l) => l?.startsWith('Tax ID'))?.slice(7)}
          number={title.replace(/^Receipt /, '')}
          refunded={Boolean(value('Refunded'))}
          pdf={`/payments/${id}/receipt?format=pdf`}
          amount={amt ? money(Number(amt[2]), amt[1]) : value('Amount')}
          when={value('Paid') && `Paid on ${paid ? `${longDate(`${paid[3]}-${paid[2]}-${paid[1]}`)}, ${paid[4]}` : value('Paid')}`}
          rows={[['For', 'Booking deposit'], ...pairs.filter(([l]) => l !== 'Amount' && l !== 'Paid')]}
          footer={footer}
          back="/my"
          backLabel="Back to my bookings"
        />
      )}
    </PortalPage>
  );
}

export function MyReceipt() {
  return (
    <SignedIn title="Receipt" subtitle={'\u00a0'} back="/my/bills">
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
    <PortalPage title="Receipt" subtitle={r ? `For invoice ${r.invoice}` : '\u00a0'} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {r && (
        <ReceiptSlip
          clinic={r.clinic.name}
          address={r.clinic.address}
          taxId={r.clinic.taxId}
          number={r.number}
          part={r.balance > 0}
          pdf={`/receipts/${id}/pdf`}
          amount={money(r.amount, r.currency)}
          when={`Paid on ${longDate(r.date)}, ${r.time}`}
          rows={[
            ['Patient', r.patient],
            ['Invoice', `${r.invoice} · ${money(r.invoiceTotal, r.currency)}`],
            ...r.payments.map((x) => [`Paid by ${METHOD[x.method] ?? x.method}`, `${money(x.amount, r.currency)}${x.reference ? ` · ${x.reference}` : ''}`]),
            ['Balance due', r.balance > 0 ? money(r.balance, r.currency) : 'Paid in full', r.balance > 0 ? 'due' : 'ok'],
          ]}
          footer={r.footer}
          back="/my/bills"
          backLabel="Back to bills"
        />
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- signed form
export function MyFormRecord() {
  return (
    <SignedIn title="Signed form" subtitle={'\u00a0'} back="/my/bills">
      <FormRecord />
    </SignedIn>
  );
}

function FormRecord() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/forms/${id}`);
  const f = data?.form;
  return (
    <PortalPage title={f?.title ?? 'Signed form'} subtitle={f ? `${f.clinic} · ${f.patient}` : '\u00a0'} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {f && (
        <div className="pt-cols">
        <section className="pt-card pt-stack pt-record">
          {f.body && <p className="pt-consent">{f.body}</p>}
          {f.answers.length > 0 && (
            <dl className="pt-facts">
              {f.answers.map((a, i) => (
                <div key={i}><dt>{a.label}</dt><dd>{{ yes: 'Yes', no: 'No' }[a.answer] ?? (String(a.answer ?? '') || '—')}</dd></div>
              ))}
            </dl>
          )}
        </section>
        <section className="pt-card pt-record pt-side">
          <div className="pt-record-sign">
            <span className="pt-ic teal" aria-hidden="true"><Icon name="check" size={16} /></span>
            <div><b aria-hidden="true">{f.signedName ?? f.patient}</b><small>Signed by {f.signedName ?? f.patient} on {longDate(f.date)}, {f.time} · version {f.version}</small></div>
          </div>
        </section>
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- visit summary
export function MyVisitRecord() {
  return (
    <SignedIn title="Visit summary" subtitle={'\u00a0'} back="/my/bills">
      <VisitRecord />
    </SignedIn>
  );
}

function VisitRecord() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/visits/${id}`);
  const [printing, setPrinting] = useState(false);
  const v = data?.summary;
  return (
    <PortalPage title={v ? `Visit summary: ${v.service}` : 'Visit summary'} subtitle={v ? `${v.clinic} · ${v.patient}` : '\u00a0'} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {v && (
        <div className="pt-cols">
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
                  <li key={i}><b>{r.medicine}</b>{[r.dose, r.route, r.frequency, r.duration].some(Boolean) && <span className="muted"> · {[r.dose, r.route, r.frequency, r.duration].filter(Boolean).join(' · ')}</span>}{r.instructions && <span className="muted small block">{r.instructions}</span>}</li>
                ))}
              </ul>
              <button type="button" className="btn sm mt-12 pt-icon-btn" onClick={() => setPrinting(true)}><Icon name="download" size={14} />Print prescription</button>
              {printing && (
                <PrintSheet onDone={() => setPrinting(false)}>
                  <Letterhead head={data.letterhead} title="Prescription" lines={[v.prescriptionNo, printDay(v.date)]}
                    who={[patientWho({ name: v.patient, patientNo: v.patientNo, gender: v.gender, dateOfBirth: v.dateOfBirth }), doctorWho('Prescribed by', data.letterhead)]}>
                    <RxTable items={v.prescription} foot={[v.patient, v.patientNo, v.prescriptionNo].filter(Boolean).join(' · ')} />
                  </Letterhead>
                </PrintSheet>
              )}
            </div>
          )}
        </section>
        <div className="pt-side"><AskClinic title="Questions about this visit?" clinic={v.clinic} phone={v.phone} /></div>
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- lab results
export function MyLabResult() {
  return (
    <SignedIn title="Results" subtitle={'\u00a0'} back="/my/bills">
      <LabResult />
    </SignedIn>
  );
}

function LabResult() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/lab/${id}`);
  const [printing, setPrinting] = useState(false);
  const r = data?.result;
  return (
    <PortalPage title="Test results" subtitle={r ? `${r.clinic} · ${r.patient}` : '\u00a0'} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {r && (
        <div className="pt-cols">
        <section className="pt-card pt-stack">
          <dl className="pt-facts">
            <div><dt>Date</dt><dd>{longDate(r.date)}</dd></div>
            <div><dt>Order</dt><dd>{r.number}</dd></div>
            {r.correctedOn && <div><dt>Corrected on</dt><dd>{longDate(r.correctedOn)}</dd></div>}
          </dl>
          {r.tests.map((t, i) => (
            <div key={i}>
              <h2 className="pt-h2 mt-0">{t.name}</h2>
              {t.results.length > 0 && (
                <ul className="pt-lab">
                  {t.results.map((x) => (
                    <li key={x.name}>
                      <span>{x.name}{x.range && <small className="muted">Normal: {x.range} {x.unit}</small>}</span>
                      <b>{x.value} {x.unit}{x.flag && x.flag !== 'normal' && <span className={`badge ${x.flag === 'critical' ? 'danger' : 'warn'}`}>{x.flagLabel}</span>}</b>
                    </li>
                  ))}
                </ul>
              )}
              {t.comment && <p className="pt-lab-note">{t.comment}</p>}
            </div>
          ))}
          {r.files.map((f) => <a key={f.id} className="pt-pill-link" href={`${BASE}/api/portal/records/documents/${f.id}`} target="_blank" rel="noopener">Open {f.title}</a>)}
          <p className="muted small">Your practitioner can tell you what these results mean for you.</p>
        </section>
        <div className="pt-side">
          {data.report && (
            <div>
              <button type="button" className="btn primary block pt-icon-btn" disabled={printing} onClick={() => setPrinting(true)}><Icon name="download" size={15} />Download report</button>
              <p className="muted small pt-center pt-slip-tip">This opens your browser’s print window: choose “Save as PDF” to keep a copy.</p>
            </div>
          )}
          {printing && <PrintSheet onDone={() => setPrinting(false)}><LabReport data={data.report} timezone={data.report.timezone} /></PrintSheet>}
          <AskClinic title="Questions about these results?" clinic={r.clinic} phone={r.phone} />
        </div>
        </div>
      )}
    </PortalPage>
  );
}

// ---------------------------------------------------------------- a letter the clinic shared
export function MyLetter() {
  return (
    <SignedIn title="Letter" subtitle={'\u00a0'} back="/my/bills">
      <LetterRecord />
    </SignedIn>
  );
}

function LetterRecord() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/records/letters/${id}`);
  const [printing, setPrinting] = useState(false);
  const l = data?.letter;
  return (
    <PortalPage title={l?.title ?? 'Letter'} subtitle={l ? `${l.clinic} · ${l.patient}` : '\u00a0'} back="/my/bills">
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="detail" />}
      {l && (
        <div className="pt-cols">
        <section className="pt-card pt-stack">
          <dl className="pt-facts">
            <div><dt>Date</dt><dd>{longDate(l.date)}</dd></div>
            {l.to && <div><dt>To</dt><dd>{l.to}</dd></div>}
            <div><dt>From</dt><dd>{data.letterhead.practitioner}</dd></div>
          </dl>
          <p className="pt-letter">{l.body}</p>
        </section>
        <div className="pt-side">
          <button type="button" className="btn primary block pt-icon-btn" onClick={() => setPrinting(true)}><Icon name="download" size={15} />Print or save as PDF</button>
          {printing && (
            <PrintSheet onDone={() => setPrinting(false)}>
              <Letterhead head={data.letterhead} title={l.title} lines={[printDay(l.date)]} who={[patientWho({ name: l.patient }), { label: 'To', name: l.to, lines: [] }]}><p className="ps-body">{l.body}</p></Letterhead>
            </PrintSheet>
          )}
        </div>
        </div>
      )}
    </PortalPage>
  );
}
