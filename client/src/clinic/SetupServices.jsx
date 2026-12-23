// A02.4 Services & prices: what patients can book. One table; each service opens in its editor (A02.5). "Add prices"
// puts every missing price in the table to fill in at once, e.g. right after the clinic is created.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { fmtLength } from './SetupServiceEdit.jsx';
import { ReadOnlyNote, SaveMessage, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

export const money = (n, currency) =>
  `${currency.symbol}${Number(n).toLocaleString(currency.code === 'INR' ? 'en-IN' : undefined, { maximumFractionDigits: 2 })}`;

// Price edits are text; the API takes numbers, and null for "no price yet".
const num = (v) => (String(v).trim() === '' ? null : Number(v));
const priceText = (p) => (p == null ? '' : String(p));
const toBody = (s, price) => ({ id: s.id, name: s.name, durationMin: s.durationMin, bufferMin: s.bufferMin, price: num(price), isActive: s.isActive });
const SEARCH_FROM = 10; // services before a search box helps

function Booking({ s }) {
  if (s.offered === false) return <span className="svc-tag">Can’t be booked</span>;
  if (!s.isActive) return <span className="svc-tag">Not offered</span>;
  return s.onlineBooking ? <span className="svc-tag ok">Online</span> : <span className="svc-tag">Staff only</span>;
}

export default function SetupServices() {
  const { user, api, to } = useClinic();
  const meta = useClinicMeta();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/services');
  const [notice, setNotice] = useState(location.state?.notice ?? null);
  const [search, setSearch] = useState('');
  // "Add prices": unsaved prices by service id, or null when the table is read-only.
  const [prices, setPrices] = useState(null);
  const [errors, setErrors] = useState({});
  const saver = useSaver();

  // The editor's "Saved" message shows once; a reload doesn't bring it back.
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const canManage = user.canManageSetup;
  const services = data.services;
  const unpriced = services.filter((s) => s.isActive && s.offered !== false && s.price == null);
  const dirty = prices ? services.filter((s) => (prices[s.id] ?? priceText(s.price)) !== priceText(s.price)) : [];
  const term = search.trim().toLowerCase();
  const shown = term ? services.filter((s) => s.name.toLowerCase().includes(term)) : services;
  // More than one specialty: a heading row before each one's services.
  const bySpecialty = meta.specialties.length > 1;
  const known = meta.specialties.map((s) => s.key);
  // Services of a specialty the clinic no longer offers stay saved but can't be booked: listed last, under a note.
  const live = shown.filter((r) => r.offered !== false);
  const gone = shown.filter((r) => r.offered === false);
  const groups = (bySpecialty
    ? meta.specialties.map((s) => ({ key: s.key, label: s.label, rows: live.filter((r) => r.specialty === s.key) }))
      .concat([{ key: '_other', label: 'Other', rows: live.filter((r) => !known.includes(r.specialty)) }])
      .filter((g) => g.rows.length)
    : [{ key: 'all', rows: live }])
    .concat(gone.length ? [{
      key: '_gone', label: 'No longer offered',
      note: 'Their specialty was removed in Clinic profile, so patients and the desk can’t book them. Add the specialty back to offer them again.',
      rows: gone,
    }] : []);

  const startPrices = () => {
    saver.clear();
    setNotice(null);
    setErrors({});
    setPrices({});
  };
  const savePrices = async (e) => {
    e.preventDefault();
    const r = await saver.run(() => api('/services', { method: 'PUT', body: { services: dirty.map((s) => toBody(s, prices[s.id])) } }), setErrors);
    if (r) {
      setPrices(null);
      reload();
    }
  };

  const priceCell = (s) => {
    if (prices) {
      const error = errors[`${s.id}.price`];
      const value = prices[s.id] ?? priceText(s.price);
      return (
        <>
          <div className={`input-prefix svc-price-input${error ? ' invalid' : ''}`}>
            <span>{meta.currency.symbol}</span>
            <input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="No price"
              value={value}
              aria-label={`${s.name} price`}
              onChange={(e) => {
                saver.clear();
                setPrices((p) => ({ ...p, [s.id]: e.target.value }));
              }}
            />
          </div>
          {error && <span className="error">{error}</span>}
        </>
      );
    }
    return s.price != null ? money(s.price, meta.currency) : <span className="muted">No price</span>;
  };

  return (
    <>
      {!canManage && <ReadOnlyNote />}
      <form className="card svc-list-card" onSubmit={savePrices} noValidate aria-labelledby="svc-title">
        <div className="svc-list-head">
          <div>
            <h2 id="svc-title">Services</h2>
            {services.length > 0 && (
              <p className="muted small">
                {unpriced.length
                  ? `${services.length} services, ${unpriced.length} without a price`
                  : `${services.length} services, all priced`}
                {canManage && unpriced.length > 0 && !prices && <> · <button type="button" className="linklike" onClick={startPrices}>Add prices</button></>}
              </p>
            )}
            {(notice || saver.message) && !prices && (
              <p className="svc-saved" role="status">{notice ? <><Icon name="check" size={14} /> {notice}</> : <SaveMessage saver={saver} />}</p>
            )}
          </div>
          <div className="svc-list-tools">
            {services.length >= SEARCH_FROM && (
              <label className="svc-search">
                <Icon name="search" size={16} />
                <input className="input" type="search" placeholder="Search" aria-label="Search services" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
            )}
            {canManage && !prices && (
              <Link to={to('setup/services/new')} className="btn primary"><Icon name="plus" size={16} /> Add service</Link>
            )}
          </div>
        </div>

        {!services.length ? (
          <p className="svc-empty muted">No services yet. Add the consultations and treatments patients can book.</p>
        ) : !shown.length ? (
          <p className="svc-empty muted">No services match “{search}”.</p>
        ) : (
          <div className="table-wrap">
            <table className="table svc-table">
              <thead>
                <tr>
                  <th scope="col">Service</th><th scope="col">Length</th><th scope="col">Price</th><th scope="col">Booking</th>
                  {!prices && <th scope="col"><span className="sr-only">Edit</span></th>}
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.key}>
                  {(bySpecialty || g.note) && (
                    <tr className={`svc-group${g.note ? ' gone' : ''}`}>
                      <th scope="rowgroup" colSpan={prices ? 4 : 5}>{g.label}{g.note && <span className="svc-group-note">{g.note}</span>}</th>
                    </tr>
                  )}
                  {g.rows.map((s) => (
                    <tr key={s.id} className={s.isActive && s.offered !== false ? '' : 'inactive'}>
                      <td className="name">{prices ? s.name : <Link to={to(`setup/services/${s.id}`)}>{s.name}</Link>}</td>
                      <td>{fmtLength(s.durationMin)}</td>
                      <td>{priceCell(s)}</td>
                      <td><Booking s={s} /></td>
                      {!prices && (
                        <td className="right">
                          <Link to={to(`setup/services/${s.id}`)} className="btn sm" aria-label={`Edit ${s.name}`}>{canManage ? 'Edit' : 'View'}</Link>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}

        {prices && (
          <div className="svc-prices-bar">
            <span className="small" aria-live="polite">
              {saver.error ? <SaveMessage saver={saver} /> : dirty.length ? <b>{dirty.length} unsaved {dirty.length === 1 ? 'change' : 'changes'}</b> : <span className="muted">Type the prices, then save.</span>}
            </span>
            <button type="button" className="btn" onClick={() => { setPrices(null); setErrors({}); saver.clear(); }} disabled={saver.busy}>Cancel</button>
            <button type="submit" className="btn primary" disabled={saver.busy || !dirty.length}>{saver.busy ? 'Saving…' : 'Save prices'}</button>
          </div>
        )}
      </form>
    </>
  );
}
