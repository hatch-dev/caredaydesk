// What the entries that both the clinic's audit log (auditData.js) and the platform admin's panel show are called, and
// what they say changed: the workspace, its staff and roles, sign-ins and support access. One list, so both read the same.
export const SHARED_LABELS = {
  'clinic_auth.device_trusted': 'Device trusted for sign-in',
  'clinic_auth.sign_in': 'Signed in', 'clinic_auth.password_ok': 'Password accepted', 'clinic_auth.failed': 'Sign-in failed', 'clinic_auth.locked': 'Locked out',
  'clinic_auth.sign_out': 'Signed out', 'clinic_auth.mfa_too_many_attempts': 'Too many wrong codes', 'clinic_auth.two_step_set_up': '2-step sign-in set up',
  'clinic_auth.password_reset_requested': 'Password reset requested', 'clinic_auth.password_reset': 'Password reset',
  'clinic_auth.password_changed': 'Password changed', 'clinic_auth.signed_out_others': 'Signed out on other devices',
  'clinic_auth.two_step_reset': '2-step sign-in reset by CareDayDesk',
  'staff.invited': 'Staff invited', 'staff.role_changed': 'Role changed', 'staff.updated': 'Staff details changed', 'staff.own_mobile': 'Own mobile number changed', 'staff.team_details': 'Department or job title changed',
  'staff.leave': 'Leave or hours changed', 'staff.leave_added': 'Leave or date change added', 'staff.leave_changed': 'Leave or date change edited', 'staff.leave_removed': 'Leave or date change removed', 'staff.deactivated': 'Staff deactivated',
  'staff.reactivated': 'Staff reactivated', 'staff.invite_cancelled': 'Invite cancelled', 'staff.signed_out': 'Signed out by a manager', 'staff.ownership_transferred': 'Ownership transferred',
  'role.created': 'Role created', 'role.updated': 'Role permissions changed', 'role.reset': 'Role reset to default', 'role.deleted': 'Role deleted',
  'clinic.updated': 'Settings changed', 'clinic.created': 'Workspace created', 'clinic.invite_sent': 'Owner invited', 'clinic.invite_accepted': 'Invite accepted',
  'clinic.modules_changed': 'Specialties or limits changed', 'clinic.activity_viewed': 'Workspace activity viewed by CareDayDesk',
  'clinic.plan_changed': 'Plan changed', 'clinic.trial_extended': 'Trial extended', 'clinic.suspended': 'Workspace suspended', 'clinic.reactivated': 'Workspace reactivated',
  'support_access.requested': 'Support access requested', 'support_access.allowed': 'Support access allowed', 'support_access.declined': 'Support access declined',
  'support_access.ended': 'Support access ended', 'support_access.opened': 'Workspace opened by CareDayDesk support',
};

/** An entry's name. A clinic's details changed by CareDayDesk are told apart from its own staff changing a setting. */
export const sharedLabel = (action, actorType) => (action === 'clinic.updated' && actorType === 'admin' ? 'Clinic details changed' : SHARED_LABELS[action]);

const day = (iso) => new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const capital = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;
const forHours = (h) => (h ? `for ${h} hour${Number(h) === 1 ? '' : 's'}` : null);
const join = (...parts) => parts.filter(Boolean).join(' · ');

/** What changed, for the workspace's own entries; null when this list doesn't know the action. */
export function sharedChange(action, m = {}) {
  switch (action) {
    case 'clinic.updated': return [m.section, Array.isArray(m.changed) ? m.changed.join('; ') : m.changed].filter(Boolean).join(': ');
    case 'clinic.created': return m.plan ? `Plan: ${capital(m.plan)}` : '';
    case 'clinic.invite_sent': return join(m.role && `Role: ${capital(m.role)}`, m.email === 'failed' && 'email not delivered', m.sms === 'failed' && 'SMS not delivered');
    case 'clinic.invite_accepted': return m.role ? `Role: ${capital(m.role)}` : '';
    case 'clinic.plan_changed': return join(m.planCode && `Plan: ${capital(m.planCode)}`, m.seats && `${m.seats} practitioner seat${Number(m.seats) === 1 ? '' : 's'}`, m.billingCycle && `billed ${m.billingCycle}`);
    case 'clinic.trial_extended': return join(m.days && `${m.days} more day${Number(m.days) === 1 ? '' : 's'}`, m.trialEndsAt && `ends ${day(m.trialEndsAt)}`);
    case 'clinic.modules_changed': return m.limits ? m.limits.join('; ') : null;
    case 'clinic.suspended': return m.reason ? `Reason: ${m.reason}` : '';
    case 'support_access.requested': case 'support_access.allowed': return join(m.reason, forHours(m.hours));
    case 'support_access.declined': case 'support_access.ended': case 'support_access.opened': return m.reason ?? '';
    default: return null;
  }
}
