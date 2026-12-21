// A02.6 Booking rules: how much notice, how far ahead, how long a time is held at checkout, the clinic-wide deposit,
// the free-cancellation cutoff, what happens on a late cancel or no-show, how often patients may reschedule, and the
// waiting list. Stored in clinics.settings.booking_rules; the slot engine, the deposit step and cancellations read
// them through rulesOf(). Changes apply to new bookings: an existing booking keeps its deposit.
import { z } from 'zod';
import { tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { rulesOf } from './availability.js';

export const RULE_OPTIONS = {
  minNoticeHours: [0, 1, 2, 4, 12, 24, 48],
  maxDaysAhead: [7, 14, 30, 60, 90, 180],
  checkoutHoldMinutes: [5, 10, 15, 20],
  freeCancellationHours: [0, 2, 4, 12, 24, 48],
  lateCancel: ['keep', 'refund', 'charge'],
  rescheduleLimit: [0, 1, 2, 3],
  depositRefunds: ['queue', 'auto'],
  noShowGraceMinutes: [0, 10, 15, 30, 60],
  waitlistOfferMinutes: [15, 30, 60, 120],
};
const DEPOSIT_MODES = ['none', 'fixed', 'percent'];

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hoursLabel = (h) => (h % 24 === 0 && h >= 24 ? plural(h / 24, 'day') : plural(h, 'hour'));

/** What patients read before they pay, and on the cancel sheet. */
export function policyText(rules) {
  const free = rules.freeCancellationHours;
  const n = rules.rescheduleLimit;
  const moves = !n ? 'To move a booking, call the clinic.'
    : `You can move a booking online ${n === 1 ? 'once' : `up to ${n} times`}${free ? ', until then' : ''}.`;
  const missed = rules.lateCancel === 'refund' ? 'If you miss the visit, any deposit is still refunded.'
    : rules.lateCancel === 'charge' ? 'If you miss the visit, the full price is charged (any deposit counts towards it).'
      : 'If you miss the visit, any deposit is kept.';
  if (!free) return `Free cancellation any time before the visit. ${moves} ${missed}`;
  const after = rules.lateCancel === 'refund' ? 'After that, any deposit is still refunded.'
    : rules.lateCancel === 'charge' ? 'After that, or if you miss the visit, the full price is charged (any deposit counts towards it).'
      : 'After that, or if you miss the visit, any deposit is kept.';
  return `Free cancellation up to ${hoursLabel(free)} before. ${after} ${moves}`;
}

export const rulesJson = (clinic) => {
  const r = rulesOf(clinic);
  return { ...r, policy: policyText(r) };
};

/** One line for the setup overview: "2 h notice · free cancel until 24 h before". */
export function rulesSummary(clinic) {
  const r = rulesOf(clinic);
  const deposit = r.depositMode === 'fixed' ? ` · ${r.depositValue} deposit` : r.depositMode === 'percent' ? ` · ${r.depositValue}% deposit` : '';
  return `${r.minNoticeHours} h notice · free cancel until ${r.freeCancellationHours} h before${deposit}`;
}

const oneOf = (list, message) => z.number({ error: message }).refine((v) => list.includes(v), message);
const schema = z.object({
  minNoticeHours: oneOf(RULE_OPTIONS.minNoticeHours, 'Choose the minimum notice'),
  maxDaysAhead: oneOf(RULE_OPTIONS.maxDaysAhead, 'Choose how far ahead patients can book'),
  checkoutHoldMinutes: oneOf(RULE_OPTIONS.checkoutHoldMinutes, 'Choose how long a time is held'),
  depositMode: z.enum(DEPOSIT_MODES, { error: 'Choose a deposit rule' }),
  depositValue: z.number({ error: 'Enter the amount' }).positive('Enter an amount above 0').max(1_000_000, 'That amount is too large').nullable().default(null),
  freeCancellationHours: oneOf(RULE_OPTIONS.freeCancellationHours, 'Choose the free-cancellation cutoff'),
  lateCancel: z.enum(RULE_OPTIONS.lateCancel, { error: 'Choose what happens on a late cancel or no-show' }),
  rescheduleLimit: oneOf(RULE_OPTIONS.rescheduleLimit, 'Choose how often patients can reschedule'),
  waitlist: z.boolean().default(true),
  depositRefunds: z.enum(RULE_OPTIONS.depositRefunds, { error: 'Choose how deposits are refunded' }).default('queue'),
  noShowGraceMinutes: oneOf(RULE_OPTIONS.noShowGraceMinutes, 'Choose when a no-show can be marked').default(15),
  waitlistOfferMinutes: oneOf(RULE_OPTIONS.waitlistOfferMinutes, 'Choose how long an offer is held').default(30),
});

const LABELS = {
  minNoticeHours: 'Minimum notice', maxDaysAhead: 'Book up to', checkoutHoldMinutes: 'Slot hold', depositMode: 'Deposit', depositValue: 'Deposit',
  freeCancellationHours: 'Free cancel until', lateCancel: 'Late cancel or no-show', rescheduleLimit: 'Patient reschedules', waitlist: 'Waiting list',
  depositRefunds: 'Deposit refunds', noShowGraceMinutes: 'No-show after', waitlistOfferMinutes: 'Offer held for',
};

export async function saveBookingRules({ clinic, user, ip }, body) {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const fields = {};
    for (const i of r.error.issues) fields[i.path[0]] ??= i.message;
    throw validationError(fields);
  }
  const v = r.data;
  if (v.depositMode === 'none') v.depositValue = null;
  else if (v.depositValue == null) throw validationError({ depositValue: v.depositMode === 'percent' ? 'Enter the percentage' : 'Enter the amount' });
  else if (v.depositMode === 'percent' && v.depositValue > 100) throw validationError({ depositValue: 'Use a percentage up to 100' });
  if (!clinic) throw new HttpError(404, 'NOT_FOUND', 'Clinic not found.');

  const before = rulesOf(clinic);
  const changed = [...new Set(Object.keys(v).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(v[k])).map((k) => LABELS[k]))];
  if (!clinic.settings?.booking_rules && !changed.length) changed.push('Booking rules');
  if (!changed.length) return { changed: [], rules: rulesJson(clinic) };
  await tx(async (t) => {
    await t.query(`UPDATE clinics SET settings = jsonb_set(coalesce(settings, '{}'), '{booking_rules}', $2::jsonb) WHERE id = $1`, [clinic.id, JSON.stringify(v)]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Booking rules', changed } }, t);
  });
  const next = { ...clinic, settings: { ...(clinic.settings ?? {}), booking_rules: v } };
  return { changed, rules: rulesJson(next) };
}
