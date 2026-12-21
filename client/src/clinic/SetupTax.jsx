// A02.7 Tax & invoices: the tax number and whether prices include tax, the clinic's tax rates (each service uses one),
// and how invoice and receipt numbers look. Issued invoices never change; new settings apply to the next invoice.
import { useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { ReadOnlyNote, SaveRow, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

// Same rules as the server (taxInvoices.js): {YYYY}, {YY}, {MM} and one running number like {0001}.
const TOKEN = /\{(YYYY|YY|MM|0*1)\}/g;
function preview(format, today, next) {
  const s = String(format ?? '').trim();
  if ((s.match(/\{0*1\}/g) ?? []).length !== 1 || !/^[A-Za-z0-9\-/_.#]*$/.test(s.replace(TOKEN, ''))) return null;
  const yearly = /\{(YYYY|YY)\}/.test(s);
  const n = yearly ? (/\{MM\}/.test(s) ? next.monthly : next.yearly) : next.running;
  const [y, m] = today.split('-');
  return s.replace(TOKEN, (_, k) => (k === 'YYYY' ? y : k === 'YY' ? y.slice(2) : k === 'MM' ? m : String(n).padStart(k.length, '0')));
}

const formOf = (d) => ({ taxId: d.taxId, pricesIncludeTax: d.pricesIncludeTax, invoiceFormat: d.invoiceFormat, receiptFormat: d.receiptFormat, footer: d.footer });
const runningOf = (format, next) => (/\{(YYYY|YY)\}/.test(format) ? (/\{MM\}/.test(format) ? next.monthly : next.yearly) : next.running);

/** "Next: INV-2026-0005 · Change": the running number can be moved forward, e.g. to carry on from an earlier system. */
function NextNumber({ id, format, today, next, value, onChange, can, error }) {
  const shown = preview(format, today, value ? { running: value, yearly: value, monthly: value } : next);
  if (!shown) return 'Use {YYYY}, {MM} and a number like {0001}';
  if (value == null) {
    return <>Next: {shown}{can && <> · <button type="button" className="linklike" onClick={() => onChange(String(runningOf(format, next)))}>Change</button></>}</>;
  }
  return (
    <span className="next-number">
      <label htmlFor={id}>Next number</label>
      <input id={id} className="input tiny" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 8))} />
      <span>{shown}</span>
      <button type="button" className="linklike" onClick={() => onChange(null)}>Keep</button>
      {error && <span className="error-text next-number-error" role="alert">{error}</span>}
    </span>
  );
}

export default function SetupTax() {
  const { user, api } = useClinic();
  const { data, error, reload } = useClinicData('/tax');
  const [d, setD] = useState(null);
  const [v, setV] = useState(null);
  const [errors, setErrors] = useState({});
  const [rate, setRate] = useState(null); // the rate being added ({}) or edited
  const [rateMessage, setRateMessage] = useState(null);
  const saver = useSaver();
  useEffect(() => {
    if (data) {
      setD(data);
      setV(formOf(data));
    }
  }, [data]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!d || !v) return <Loading />;
  const can = user.canManageSetup;
  const set = (k) => (value) => {
    saver.clear();
    setErrors((e) => ({ ...e, [k]: undefined }));
    setV((x) => ({ ...x, [k]: value }));
  };
  const submit = async (e) => {
    e.preventDefault();
    const body = { ...v };
    for (const k of ['invoiceNext', 'receiptNext']) if (v[k] == null || v[k] === '') delete body[k];
    const r = await saver.run(() => api('/tax', { method: 'PUT', body }), setErrors);
    if (r) {
      setD(r);
      setV(formOf(r));
    }
  };
  const ratesSaved = (rates, message) => {
    setD((x) => ({ ...x, rates }));
    setRate(null);
    setRateMessage(message);
  };

  return (
    <>
      <form onSubmit={submit} noValidate>
        {!can && <ReadOnlyNote />}
        <section className="card setup-form-card" aria-labelledby="reg-title">
          <h2 id="reg-title">Tax registration</h2>
          {d.tax.none ? (
            <p className="muted">There is no sales tax in this country, so invoices show no tax.</p>
          ) : (
            <>
              <div className="form-grid">
                <Field label="Tax type" htmlFor="taxType" hint="Set from the country.">
                  <input id="taxType" className="input" value={d.tax.type} readOnly disabled />
                </Field>
                <Field label={d.tax.idLabel} htmlFor="taxId" error={errors.taxId} hint="Shown on invoices. Leave blank if not registered.">
                  <input id="taxId" className="input" value={v.taxId} maxLength={30} disabled={!can} placeholder={d.tax.example ? `e.g. ${d.tax.example}` : ''}
                    onChange={(e) => set('taxId')(e.target.value.toUpperCase())} aria-invalid={!!errors.taxId} />
                </Field>
              </div>
              <label className="check mt-12">
                <input type="checkbox" checked={v.pricesIncludeTax} disabled={!can} onChange={(e) => set('pricesIncludeTax')(e.target.checked)} />
                <span>
                  <span className="title">Prices include tax</span>
                  <span className="desc" style={{ display: 'block' }}>Off = tax is added on top of the price.</span>
                </span>
              </label>
            </>
          )}
        </section>

        {!d.tax.none && (
          <section className="card rooms-card mt-16" aria-labelledby="rates-title">
            <div className="rooms-head">
              <h2 id="rates-title">Tax rates</h2>
              {rateMessage && <p className="rooms-message" role="status"><Icon name="check" size={14} /> {rateMessage}</p>}
              {can && <button type="button" className="btn sm" onClick={() => { setRateMessage(null); setRate({}); }}>+ Add rate</button>}
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Name</th><th scope="col">Rate</th><th scope="col">Typically for</th>
                    {can && <th scope="col"><span className="sr-only">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {d.rates.map((r) => (
                    <tr key={r.id}>
                      <td className="name">{r.name}</td>
                      <td>{r.rate}%</td>
                      <td className="meta">{r.note}</td>
                      {can && (
                        <td style={{ textAlign: 'right' }}>
                          <button type="button" className="btn sm" onClick={() => { setRateMessage(null); setRate(r); }} aria-label={`Edit ${r.name}`}>Edit</button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="card setup-form-card mt-16" aria-labelledby="inv-title">
          <h2 id="inv-title">Invoices and receipts</h2>
          <div className="form-grid three">
            <Field label="Invoice number" htmlFor="invoiceFormat" error={errors.invoiceFormat}
              hint={<NextNumber id="invoiceNext" format={v.invoiceFormat} today={d.today} next={d.next.invoice} value={v.invoiceNext} onChange={set('invoiceNext')} can={can} error={errors.invoiceNext} />}>
              <input id="invoiceFormat" className="input" value={v.invoiceFormat} maxLength={40} disabled={!can} onChange={(e) => set('invoiceFormat')(e.target.value)} aria-invalid={!!errors.invoiceFormat} />
            </Field>
            <Field label="Receipt number" htmlFor="receiptFormat" error={errors.receiptFormat}
              hint={<NextNumber id="receiptNext" format={v.receiptFormat} today={d.today} next={d.next.receipt} value={v.receiptNext} onChange={set('receiptNext')} can={can} error={errors.receiptNext} />}>
              <input id="receiptFormat" className="input" value={v.receiptFormat} maxLength={40} disabled={!can} onChange={(e) => set('receiptFormat')(e.target.value)} aria-invalid={!!errors.receiptFormat} />
            </Field>
            <Field label="Footer note" htmlFor="footer" error={errors.footer}>
              <input id="footer" className="input" value={v.footer} maxLength={120} disabled={!can} onChange={(e) => set('footer')(e.target.value)} />
            </Field>
          </div>
        </section>

        {can && (
          <div className="card setup-form-card mt-16">
            <p className="muted small">Issued invoices never change. New settings apply to the next invoice.</p>
            <SaveRow saver={saver} />
          </div>
        )}
      </form>
      {rate && <RateDialog rate={rate} onClose={() => setRate(null)} onSaved={ratesSaved} />}
    </>
  );
}

/** Add or edit a rate. A rate no service uses can be removed. */
function RateDialog({ rate, onClose, onSaved }) {
  const { api } = useClinic();
  const editing = !!rate.id;
  const [v, setV] = useState({ name: rate.name ?? '', rate: rate.rate == null ? '' : String(rate.rate), note: rate.note ?? '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    setErrors((x) => ({ ...x, [k]: undefined }));
  };
  const call = async (fn, message) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      onSaved(r.rates, message);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setError(err.message);
      setBusy(false);
    }
  };
  const body = () => ({ name: v.name, rate: v.rate.trim() === '' ? null : Number(v.rate), note: v.note });
  const save = (e) => {
    e.preventDefault();
    call(() => api(editing ? `/tax-rates/${rate.id}` : '/tax-rates', { method: editing ? 'PUT' : 'POST', body: body() }), `${v.name.trim()} saved.`);
  };
  const remove = () => call(() => api(`/tax-rates/${rate.id}`, { method: 'DELETE' }), `${rate.name} removed.`);
  return (
    <Modal title={editing ? `Edit ${rate.name}` : 'Add tax rate'} onClose={onClose}>
      <form className="grid" onSubmit={save} noValidate>
        <div className="form-grid">
          <Field label="Name *" htmlFor="rate-name" error={errors.name}>
            <input id="rate-name" className="input" value={v.name} maxLength={40} onChange={set('name')} autoFocus placeholder="e.g. GST 12%" />
          </Field>
          <Field label="Rate *" htmlFor="rate-rate" error={errors.rate}>
            <div className={`input-suffix ${errors.rate ? 'bad' : ''}`}>
              <input id="rate-rate" inputMode="decimal" value={v.rate} onChange={(e) => set('rate')({ target: { value: e.target.value.replace(/[^0-9.]/g, '') } })} />
              <span>%</span>
            </div>
          </Field>
        </div>
        <Field label="Typically for" htmlFor="rate-note" error={errors.note}>
          <input id="rate-note" className="input" value={v.note} maxLength={80} onChange={set('note')} placeholder="e.g. Some medicines" />
        </Field>
        {editing && rate.services > 0 && <p className="muted small">{rate.services === 1 ? '1 service uses' : `${rate.services} services use`} this rate. Changes apply to the next invoice.</p>}
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="actions">
          {editing && rate.services === 0 && (
            <button type="button" className="btn danger" style={{ marginRight: 'auto' }} onClick={remove} disabled={busy}>Remove</button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
