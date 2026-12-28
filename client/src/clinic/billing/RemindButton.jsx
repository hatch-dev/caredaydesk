// "Send reminder" for an issued invoice with money due: on the invoice's page and on its row in the Invoices list.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { useClinic } from '../session.jsx';

const DAY = 86_400_000;
const remindedLately = (at) => !!at && Date.now() - new Date(at).getTime() < DAY;

/** "3 Dec", in the clinic's time zone. */
export const remindedOn = (at, timeZone) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: timeZone || 'UTC' });

/** onSent(message) and onError(error): the page says what happened. */
export default function RemindButton({ invoiceId, number, remindedAt, className = 'btn', onSent, onError }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const lately = remindedLately(remindedAt);
  const send = async () => {
    setBusy(true);
    try {
      const r = await api(`/invoices/${invoiceId}/reminder`, { method: 'POST' });
      await onSent(`Reminder for ${number} sent by ${r.sent}.`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={busy || lately} title={lately ? 'A reminder was sent in the last 24 hours' : undefined} aria-label={`Send reminder: ${number}`} onClick={send}>
      <Icon name="bell" size={14} /> {busy ? 'Sending…' : 'Send reminder'}
    </button>
  );
}
