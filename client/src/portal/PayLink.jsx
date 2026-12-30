// /pay/:token — the page behind a payment link the clinic sent (a deposit or an invoice). No account needed.
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { api } from '../api.js';
import { money, PortalPage, Skeleton, usePortal } from './kit.jsx';

const STATE = {
  paid: ['check', 'teal', 'Paid', 'Thank you. There is nothing more to do.'],
  settled: ['check', 'teal', 'Nothing left to pay', 'This is already paid.'],
  pending: ['clock', 'amber', 'Your bank is confirming', 'This page updates by itself. Don’t pay again.'],
  refunded: ['info', 'blue', 'Refunded', 'The full amount is going back to you.'],
  expired: ['clock', 'amber', 'This link has expired', 'Ask the clinic for a new one.'],
  closed: ['info', 'blue', 'This link is no longer in use', 'The clinic may have sent you a newer one.'],
};

export default function PayLink() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { data, error, reload } = usePortal(`/pay/${token}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const l = data?.link;
  const pending = l?.status === 'pending';
  useEffect(() => {
    if (!pending) return undefined;
    const t = setInterval(reload, 15_000);
    return () => clearInterval(t);
  }, [pending, reload]);
  const pay = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const { url } = await api(`/portal/pay/${token}`, { method: 'POST' });
      if (/^https:/.test(url)) window.location.assign(url);
      else navigate(url);
    } catch (err) {
      setFailure(err);
      setBusy(false);
      reload();
    }
  };
  const [icon, tone, title, text] = STATE[l?.status] ?? [];
  const what = l && (l.kind === 'invoice' ? `Invoice ${l.invoice}` : `Deposit for your visit on ${l.visit}`);
  return (
    <PortalPage title="Payment" subtitle={l?.clinic.name ?? '\u00a0'}>
      <ErrorBox error={error} />
      {!l && !error && <Skeleton kind="detail" />}
      {l && (
        <div className="pt-cols">
        <section className="pt-card" aria-live="polite">
          {title && (
            <div className="pt-emer-head">
              <span className={`pt-tile ${tone}`} aria-hidden="true"><Icon name={icon} size={24} /></span>
              <div><h2 className="pt-emer-title">{title}</h2><p className="muted small">{text}</p></div>
            </div>
          )}
          <p className="muted small">{title ? 'Amount' : `${l.patient}, please pay`}</p>
          {l.amount > 0 && <p className="pt-amount">{money(l.amount, l.currency)}</p>}
          <p>{what}</p>
          {l.receiptNo && <p className="muted small mt-8">Receipt {l.receiptNo}</p>}
        </section>
        {(l.canPay || l.status === 'open' || l.clinic.phone) && (
        <section className="pt-card pt-stack pt-side" aria-label="What to do">
          <ErrorBox error={failure} />
          {l.canPay && <button type="button" className="btn primary lg block" disabled={busy} onClick={pay}><Icon name="lock" size={17} />{busy ? 'Opening…' : 'Pay securely'}</button>}
          {l.status === 'open' && !l.canPay && <p className="alert info">The clinic isn’t taking payments online right now. Call them to pay.</p>}
          {l.clinic.phone && <a className="btn block" href={`tel:${l.clinic.phone.replace(/[^+0-9]/g, '')}`}><Icon name="phone" size={17} />Call the clinic</a>}
        </section>
        )}
        </div>
      )}
    </PortalPage>
  );
}
