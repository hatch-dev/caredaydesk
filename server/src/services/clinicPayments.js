// A02.8 Payments: the online gateway (deposits and bills in the patient portal) and how patients pay at the clinic.
// Stored in clinics.settings.payments: { online: { provider, status, connectedAt } | null, methods: ['cash', ...] }.
// Until the real gateway is chosen, the only provider is the development "test" gateway, which moves no money and
// is not offered in production. Without a connected gateway, patients book without paying a deposit online.
import { z } from 'zod';
import { config } from '../config.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';

export const METHODS = [
  { key: 'cash', label: 'Cash' },
  { key: 'card', label: 'Card (POS machine)' },
  { key: 'upi', label: 'UPI', countries: ['IN'] },
  { key: 'bank', label: 'Bank transfer' },
];
const methodsFor = (country) => METHODS.filter((m) => !m.countries || m.countries.includes(country));
const defaultMethods = (country) => methodsFor(country).filter((m) => m.key !== 'bank').map((m) => m.key);

const GATEWAY = { provider: 'test', name: 'Test gateway', note: 'For development only. No real money moves.' };

export const onlinePaymentsOn = (clinic) => clinic.settings?.payments?.online?.status === 'connected';
export const paymentMethodsOf = (clinic) => clinic.settings?.payments?.methods ?? defaultMethods(clinic.country);

/** The ways the desk may record a payment: the ones ticked in Setup, or every way in the country until that is saved. */
export const deskMethodsOf = (clinic) => clinic.settings?.payments?.methods ?? methodsFor(clinic.country).map((m) => m.key);

export function paymentSettings(clinic) {
  const online = clinic.settings?.payments?.online ?? null;
  const on = new Set(paymentMethodsOf(clinic));
  return {
    gateway: {
      name: GATEWAY.name,
      note: GATEWAY.note,
      accepts: clinic.country === 'IN' ? 'cards, UPI, net banking' : 'cards and wallets',
      available: !config.isProd,
      connected: onlinePaymentsOn(clinic),
      connectedAt: online?.connectedAt ?? null,
    },
    methods: methodsFor(clinic.country).map((m) => ({ key: m.key, label: m.label, on: on.has(m.key) })),
    currency: clinic.currency,
    saved: !!clinic.settings?.payments?.methods,
  };
}

/** One line for the setup overview. */
export function paymentsSummary(clinic) {
  const labels = Object.fromEntries(METHODS.map((m) => [m.key, m.label.replace(/ \(.*\)$/, '')]));
  return `Online ${onlinePaymentsOn(clinic) ? 'connected' : 'not connected'} · ${paymentMethodsOf(clinic).map((k) => labels[k]).join(', ')}`;
}

const logChange = (t, { clinic, user, ip, changed }) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Payments', changed } }, t);

const writePayments = (t, clinicId, payments) =>
  t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{payments}', $2::jsonb) WHERE id = $1`, [clinicId, JSON.stringify(payments)]);

const reload = async (id) => (await query('SELECT * FROM clinics WHERE id = $1', [id])).rows[0];

/** The ways patients can pay at the clinic. At least one. */
export async function savePaymentMethods({ clinic, user, ip }, body) {
  const v = parse(z.object({ methods: z.array(z.string(), { error: 'Choose how patients pay' }) }), body);
  const allowed = methodsFor(clinic.country).map((m) => m.key);
  const methods = allowed.filter((k) => v.methods.includes(k)); // in list order, unknown ones dropped
  if (!methods.length) throw validationError({ methods: 'Choose at least one way to pay at the clinic' });
  const before = paymentMethodsOf(clinic);
  const label = (k) => METHODS.find((m) => m.key === k).label;
  const changed = [...methods.filter((k) => !before.includes(k)).map((k) => `${label(k)} on`), ...before.filter((k) => !methods.includes(k)).map((k) => `${label(k)} off`)];
  if (!clinic.settings?.payments?.methods && !changed.length) changed.push('Ways to pay at the clinic');
  if (changed.length) {
    await tx(async (t) => {
      await writePayments(t, clinic.id, { ...(clinic.settings?.payments ?? {}), methods });
      await logChange(t, { clinic, user, ip, changed: changed.join(', ') });
    });
  }
  return { changed, ...paymentSettings(await reload(clinic.id)) };
}

/** Connects or disconnects the online gateway. */
export async function setOnlinePayments({ clinic, user, ip }, connect) {
  if (connect && config.isProd) throw new HttpError(409, 'NO_GATEWAY', 'Online payments aren’t available yet. Patients pay at the clinic for now.');
  if (connect !== onlinePaymentsOn(clinic)) {
    const online = connect ? { provider: GATEWAY.provider, status: 'connected', connectedAt: new Date().toISOString() } : null;
    await tx(async (t) => {
      await writePayments(t, clinic.id, { ...(clinic.settings?.payments ?? {}), online });
      await logChange(t, { clinic, user, ip, changed: connect ? `${GATEWAY.name} connected` : `${GATEWAY.name} disconnected` });
    });
  }
  return paymentSettings(await reload(clinic.id));
}
