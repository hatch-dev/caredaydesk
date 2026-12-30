/** A web address as people read it: no https://, no trailing slash ("localhost:5173/clinic/smile-dental"). */
export const shortUrl = (url) => String(url ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '');

/** A clinic's workspace address from its name, as the server writes it ("smile.caredaydesk.app" or "localhost:5173/clinic/smile"). */
export const workspaceAddress = (meta, slug) => `${meta.workspaceAddress?.before ?? ''}${slug}${meta.workspaceAddress?.after ?? ''}`;

/**
 * Keeps a phone number within the digits its country takes (country.phoneDigits from the server): extra digits typed
 * or pasted are dropped. A number starting with the trunk prefix (India's 0) may take one more; a number with its own
 * + code is left to the server's check (at most 15 digits, as everywhere).
 */
export function limitPhoneDigits(text, country, { mobile = false } = {}) {
  const rule = country?.phoneDigits;
  const international = text.trimStart().startsWith('+');
  if (!rule && !international) return text;
  const firstDigit = text.match(/[0-9]/)?.[0];
  const max = international ? 15 : (mobile ? rule.mobileMax : rule.max) + (rule.trunk && firstDigit === rule.trunk ? 1 : 0);
  let digits = 0;
  let out = '';
  for (const ch of text) {
    if (/[0-9]/.test(ch)) {
      // Cut here, without the spaces or dashes left dangling before the dropped digits.
      if (digits === max) return out.replace(/[^0-9]+$/, '');
      digits += 1;
    }
    out += ch;
  }
  return out;
}

/** A tax rate as people read it: "GST 18%". The percentage is added only when the name doesn't already say it. */
export function taxLabel(name, rate) {
  if (!rate) return name;
  const said = (name.match(/[0-9]+(\.[0-9]+)?(?=\s*%)/g) ?? []).some((n) => Number(n) === rate);
  return said ? name : `${name} ${rate}%`;
}

// Date-only strings ('YYYY-MM-DD') are parsed as local dates so they never shift a day.
export function toDate(v) {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(v);
}

export const fmtDate = (v) => (v ? toDate(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const fmtShortDate = (v) => (v ? toDate(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
export const fmtTime = (v) => (v ? toDate(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
export const fmtDateTime = (v) => (v ? `${fmtDate(v)}, ${fmtTime(v)}` : '');
export const fmtNumber = (n) => (n == null ? '' : Number(n).toLocaleString('en-IN'));

/** A file size as people read it. 1 GB is 1024 MB, as the storage limit counts it. */
export function fmtBytes(n) {
  if (n == null) return '';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(n / 1024)} KB`;
}

/** How long ago, in days: "Today", "Yesterday", "12 days ago", then the date. */
export function fmtAgo(v) {
  if (!v) return 'Never';
  const d = -daysUntil(v);
  return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 60 ? `${d} days ago` : fmtDate(v);
}

export function daysUntil(v) {
  if (!v) return null;
  const d = toDate(v);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.round((d - today) / 86_400_000);
}

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function addDaysIso(iso, days) {
  const d = toDate(iso);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const STATUS_LABEL = { trial: 'Trial', active: 'Active', past_due: 'Past due', suspended: 'Suspended' };

export function statusLabel(clinic) {
  if (clinic.status === 'trial' && clinic.trialEndsAt) {
    const d = daysUntil(clinic.trialEndsAt);
    return d < 0 ? 'Trial ended' : `Trial · ${d} day${d === 1 ? '' : 's'} left`;
  }
  return STATUS_LABEL[clinic.status] ?? clinic.status;
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const slugify = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** One CSV cell. Text that a spreadsheet would run as a formula ("=…", "+…", "-…", "@…") is made plain with a leading quote. */
export function csvCell(v) {
  const s = String(v ?? '');
  const risky = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s);
  return `"${(risky ? `'${s}` : s).replace(/"/g, '""')}"`;
}
