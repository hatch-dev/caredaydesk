// "Send payment link" for an issued invoice (BL-11), on the invoice page and at the visit's payment step.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { useClinic } from '../session.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** "Link sent 24 Dec, 10:20 by SMS · not paid yet". */
export function linkLine(link) {
  if (!link) return null;
  const now = { open: 'not paid yet', pending: 'the bank is confirming the payment', paid: 'paid', refunded: 'the payment was refunded', expired: 'expired' }[link.status];
  return `Payment link sent ${when(link.sentAt)}${link.via ? ` by ${link.via}` : ''}${now ? ` · ${now}` : ''}.`;
}

export default function PayLinkButton({ invoiceId, link, className = 'btn', onSent }) {
  const { api } = useClinic();
  const [sent, setSent] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/invoices/${invoiceId}/pay-link`, { method: 'POST' });
      setSent(`Payment link sent by ${r.sent}.`);
      onSent?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const line = sent ?? linkLine(link);
  return (
    <>
      <button type="button" className={className} disabled={busy || link?.status === 'pending'} onClick={send}><Icon name="message" size={16} />{busy ? 'Sending…' : link ? 'Send a new payment link' : 'Send payment link'}</button>
      {line && <p className="muted small mt-8" role={sent ? 'status' : undefined}>{line}</p>}
      {error && <p className="error-text mt-8" role="alert">{error}</p>}
    </>
  );
}
