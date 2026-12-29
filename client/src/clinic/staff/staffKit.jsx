// Pieces shared by the Staff & roles pages: status badges, "last sign-in" times, breadcrumbs, and the practitioner
// profile form (used when inviting and when editing).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { Badge, Field } from '../../components/ui.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { fmtDate } from '../../format.js';
import { useClinic } from '../session.jsx';
import MultiPick from '../../components/MultiPick.jsx';
import { LANGUAGE_GROUPS, qualificationGroups } from './profileOptions.js';

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const hhmm = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "Today 08:55", "Yesterday 18:02", "2 Nov" or "2 Nov 2025". */
export function fmtSeen(iso, now = new Date()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (sameDay(d, now)) return `Today ${hhmm(d)}`;
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return `Yesterday ${hhmm(d)}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

export function StatusBadge({ s }) {
  if (s.status === 'active') return <Badge tone="ok">Active</Badge>;
  if (s.status === 'disabled') return <Badge tone="muted">Deactivated</Badge>;
  if (s.invite?.expired) return <Badge tone="error">Invite expired</Badge>;
  return <Badge tone="warn">Invited</Badge>;
}

export function Crumbs({ items: given }) {
  const { to, user } = useClinic();
  // HR reaches these pages from its own list of employees.
  const items = user.canManageStaff ? given : given.map((x) => (x[1] === 'staff' ? ['Employees', 'hr/people'] : x));
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      {items.map(([label, path], i) => (
        <span key={label} className="crumb">
          {i > 0 && <span aria-hidden="true">/</span>}
          {path != null ? <Link to={to(path)}>{label}</Link> : <span aria-current="page">{label}</span>}
        </span>
      ))}
    </nav>
  );
}

export function Avatar({ name, photoUrl, size = 'md' }) {
  return (
    <span className={`staff-avatar ${size}`} aria-hidden="true">
      {photoUrl ? <img src={photoUrl} alt="" /> : initials(name)}
    </span>
  );
}

/** Sent, written to the dev outbox, or failed: what happened to an invite email (and SMS), in words. */
export function inviteSentText(email, invite, mobile = null) {
  if (invite?.status === 'failed') return `The invite to ${email} couldn't be sent. Try Resend invite in a few minutes.`;
  const until = invite?.expiresAt ? ` The link works until ${fmtDate(invite.expiresAt)}.` : '';
  const sms = mobile && invite?.sms && invite.sms !== 'failed' ? ` and ${mobile}` : '';
  if (invite?.status === 'logged') return `Invite written to the dev outbox for ${email}${sms} (no email or SMS server here).${until}`;
  return `Invite sent to ${email}${sms}.${until}`;
}

/** Splits "BDS, MDS (Orthodontics)" into a list. */
const splitList = (text) => [...new Set((text ?? '').split(',').map((s) => s.trim()).filter(Boolean))];

/** A practitioner profile as the form holds it. */
export const profileForm = (p, { name = '', specialties = [] } = {}) => {
  const theirs = (p?.specialties ?? (p?.specialty ? [p.specialty] : [])).filter((k) => specialties.some((s) => s.key === k));
  const chosen = theirs.length ? theirs : specialties[0] ? [specialties[0].key] : [];
  return {
    displayName: p?.displayName ?? name,
    specialties: chosen,
    qualifications: splitList(p?.qualifications),
    registrationNo: p?.registrationNo ?? '',
    languages: p?.languages ?? [],
    serviceIds: p?.serviceIds ?? specialties.filter((s) => chosen.includes(s.key)).flatMap((s) => s.services.map((x) => x.id)),
    showOnline: p?.showOnline ?? true,
  };
};

// Patients can always choose a practitioner on the booking page by name.
export const profileBody = (v) => ({ ...v, qualifications: v.qualifications.join(', '), choosableByName: true });

/** Choosing a photo: shows it at once; the caller uploads it (or refuses it by returning false). */
function PhotoPicker({ name, url, onPick, onRemove, error }) {
  const input = useRef(null);
  const [preview, setPreview] = useState(null);
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  const shown = preview ?? url;
  return (
    <div className="photo-picker">
      <Avatar name={name} photoUrl={shown} size="lg" />
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label="Photo file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file || onPick(file) === false) return;
          setPreview(URL.createObjectURL(file));
        }}
      />
      <button type="button" className="btn sm" onClick={() => input.current.click()}>
        <Icon name="upload" size={14} /> {shown ? 'Change photo' : 'Upload photo'}
      </button>
      {shown && onRemove && (
        <button type="button" className="btn sm ghost" onClick={() => { setPreview(null); onRemove(); }}>Remove</button>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/**
 * The practitioner profile: what patients see, the services they can be booked for, online booking.
 * `form` is { specialties: [{ key, label, practitioner, services }] } from /staff/invite-form.
 */
export function PractitionerFields({ values, set, errors, form, photo, note }) {
  const { to } = useClinic();
  const chosen = values.specialties.map((k) => form.specialties.find((s) => s.key === k)).filter(Boolean);
  const services = chosen.flatMap((s) => s.services.map((x) => ({ ...x, specialtyLabel: s.label })));
  const toggleService = (id, on) => set('serviceIds', on ? [...values.serviceIds, id] : values.serviceIds.filter((x) => x !== id));
  const labelOf = (key) => form.specialties.find((s) => s.key === key)?.label ?? key;
  const keyOf = (label) => form.specialties.find((s) => s.label === label)?.key;
  // A specialty added brings all its services ticked; one removed takes its services away.
  const changeSpecialties = (labels) => {
    const keys = labels.map(keyOf).filter(Boolean);
    const added = form.specialties.filter((s) => keys.includes(s.key) && !values.specialties.includes(s.key));
    const kept = form.specialties.filter((s) => keys.includes(s.key)).flatMap((s) => s.services.map((x) => x.id));
    set('specialties', keys);
    set('serviceIds', [...new Set([...values.serviceIds.filter((id) => kept.includes(id)), ...added.flatMap((s) => s.services.map((x) => x.id))])]);
  };
  const allTicked = services.length > 0 && services.every((s) => values.serviceIds.includes(s.id));
  return (
    <>
      <section className="card staff-card">
        <h2>Professional details</h2>
        <p className="staff-card-sub">Shown to patients when they choose a practitioner.</p>
        <div className="form-grid">
          <Field label="Display name *" htmlFor="displayName" error={errors.displayName}>
            <input id="displayName" className="input" value={values.displayName} onChange={(e) => set('displayName', e.target.value)} maxLength={100} placeholder="e.g. Dr. Neha Kulkarni" />
          </Field>
          <Field label="Specialty *" htmlFor="specialty" error={errors.specialties ?? errors.specialty}>
            <MultiPick
              id="specialty"
              values={values.specialties.map(labelOf)}
              onChange={changeSpecialties}
              groups={[{ label: 'The clinic’s specialties', options: form.specialties.map((s) => s.label) }]}
              placeholder="Choose their specialties"
              max={5}
              allowCustom={false}
              invalid={!!(errors.specialties ?? errors.specialty)}
            />
          </Field>
          <Field label="Qualifications" htmlFor="qualifications" error={errors.qualifications}>
            <MultiPick
              id="qualifications"
              values={values.qualifications}
              onChange={(list) => set('qualifications', list)}
              groups={qualificationGroups(chosen)}
              placeholder={`Choose or type, e.g. ${qualificationGroups(chosen)[0].options[0]}`}
              max={6}
              invalid={!!errors.qualifications}
            />
          </Field>
          <Field label="Registration no. *" htmlFor="registrationNo" error={errors.registrationNo}>
            <input id="registrationNo" className="input" value={values.registrationNo} onChange={(e) => set('registrationNo', e.target.value)} maxLength={60} placeholder="Council registration number" />
          </Field>
          <Field label="Languages" htmlFor="languages" error={errors.languages}>
            <MultiPick
              id="languages"
              values={values.languages}
              onChange={(list) => set('languages', list)}
              groups={LANGUAGE_GROUPS}
              placeholder="Choose languages they speak"
              max={10}
              invalid={!!errors.languages}
            />
          </Field>
          {photo && (
            <Field label="Photo" hint="JPG, PNG or WebP, up to 2 MB.">
              <PhotoPicker name={values.displayName.replace(/^dr\.?\s+/i, '') || '?'} url={photo.url} onPick={photo.onPick} onRemove={photo.onRemove} error={photo.error} />
            </Field>
          )}
        </div>
      </section>

      <section className="card staff-card" aria-labelledby="services-title">
        <div className="staff-card-head">
          <h2 id="services-title">Services · {chosen.map((s) => s.label).join(', ') || 'none'}</h2>
          {services.length > 6 && (
            <button type="button" className="btn sm ghost" onClick={() => set('serviceIds', allTicked ? [] : services.map((s) => s.id))}>
              {allTicked ? 'Clear all' : 'Tick all'}
            </button>
          )}
        </div>
        <p className="staff-card-sub">Only services under their specialty are listed. Patients can book them for the ticked ones.</p>
        {services.length ? (
          <ul className="service-ticks" role="group" aria-label="Services">
            {services.map((s) => (
              <li key={s.id}>
                <label>
                  <input type="checkbox" checked={values.serviceIds.includes(s.id)} onChange={(e) => toggleService(s.id, e.target.checked)} />
                  <span>{s.name}</span>
                  <span className="service-mins">{chosen.length > 1 ? `${s.specialtyLabel} · ` : ''}{s.durationMin} min</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">
            {chosen.length ? `The clinic has no ${chosen.map((s) => s.label).join(' or ')} services yet. ` : 'Choose a specialty to see its services. '}
            {chosen.length > 0 && <Link to={to('setup/services')}>Add them in Clinic setup</Link>}
          </p>
        )}
        {errors.serviceIds && <p className="error-text mt-8" role="alert">{errors.serviceIds}</p>}
      </section>

      <section className="card staff-card">
        <h2>Online booking</h2>
        <div className="staff-checks">
          <label className="check">
            <input type="checkbox" checked={values.showOnline} onChange={(e) => set('showOnline', e.target.checked)} />
            <span className="title">Show on the patient booking page</span>
          </label>
        </div>
        {note && <p className="staff-card-note">{note}</p>}
      </section>
    </>
  );
}
