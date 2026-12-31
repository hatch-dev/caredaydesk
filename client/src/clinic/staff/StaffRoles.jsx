// Roles & permissions (A03.8–A03.10): the clinic's roles with how many people have each, the permission editor for one
// role, and creating a custom role from a copy of another. The server decides who may change what (see
// server/src/services/roles.js); the page only shows it.
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { Badge, ErrorBox, Field, Loading, Modal, noLeadingSpace } from '../../components/ui.jsx';
import { plural } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs } from './staffKit.jsx';
import { StaffHead, StaffTabs, rowClick } from './StaffList.jsx';
import { useScrollCue } from '../../components/scroll.js';
import { ListTable } from '../pageKit.jsx';

function Notice({ notice, onDismiss }) {
  if (!notice) return null;
  return (
    <div className={`alert ${notice.ok ? 'success' : 'error'} row mb-16`} role="status">
      <span>{notice.text}</span>
      <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

// ---------------------------------------------------------------- A03.8 the roles list
export function RolesList() {
  const { to, user } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/staff/roles');
  const [notice, setNotice] = useState(location.state?.notice ? { ok: true, text: location.state.notice } : null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page staff-page">
      <StaffHead sub="Roles decide what each person can see and do" action={<Link to={to('staff/roles/new')} className="btn primary"><Icon name="plus" size={16} /> Create role</Link>} />
      <StaffTabs />
      <Notice notice={notice} onDismiss={() => { setNotice(null); navigate('.', { replace: true, state: null }); }} />
      <div className="card flush">
        <ListTable className="compact roles-list">
          <thead>
            <tr><th>Role</th><th>People</th>{user.asksForCode && <th>2-step sign-in</th>}<th><span className="sr-only">Action</span></th></tr>
          </thead>
          <tbody>
            {data.roles.map((r) => (
              <tr key={r.key} className={r.key === 'owner' ? '' : 'row-link'} onClick={r.key === 'owner' ? undefined : rowClick(() => navigate(to(`staff/roles/${r.key}`)))}>
                <td>
                  <div className="role-name">
                    {r.key === 'owner' ? <b>{r.name}</b> : <Link to={to(`staff/roles/${r.key}`)} className="staff-name">{r.name}</Link>}
                    {r.custom && <Badge tone="info">Custom</Badge>}
                    {r.bookable && <Badge tone="muted">Bookable</Badge>}
                  </div>
                  {r.description && <div className="meta">{r.description}</div>}
                </td>
                <td>{r.people}</td>
                {user.asksForCode && <td>{r.require2fa ? 'Required' : 'Optional'}</td>}
                <td className="staff-action act">
                  {r.key === 'owner' ? (
                    <span className="muted small">Can’t edit</span>
                  ) : (
                    <Link to={to(`staff/roles/${r.key}`)} className="btn sm" aria-label={`${r.editProblem ? 'View' : 'Edit'} ${r.name}`}>{r.editProblem ? 'View' : 'Edit'}</Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </ListTable>
      </div>
      <p className="muted small mt-12">The menu each person sees follows their role. Changes apply at their next action.</p>
    </div>
  );
}

/** The roles beside the editor (a scrolling row on phones, with the open one in view). */
function RoleMenu({ roles, current }) {
  const { to } = useClinic();
  const ref = useScrollCue('a.on', current);
  return (
    <nav className="card role-side" aria-label="Roles" ref={ref}>
      {roles.map((r) => (
        <Link key={r.key} to={to(`staff/roles/${r.key}`)} className={r.key === current ? 'on' : ''} aria-current={r.key === current ? 'page' : undefined}>
          <span>{r.name}</span>
          <span className="role-side-n" aria-label={plural(r.people, 'person', 'people')}>{r.people}</span>
        </Link>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------- A03.9 the permission editor
/** How much a value gives (higher gives more), to know what someone with `limits` may choose. */
function rank(item, v) {
  if (item.kind === 'bool') return v ? 1 : 0;
  if (item.kind === 'percent') return Number(v) || 0;
  return item.options.findIndex((o) => o.value === v);
}

const YES_NO = [{ value: false, label: 'Not allowed' }, { value: true, label: 'Allowed' }];

function PermissionControl({ item, value, saved, limit, disabled, onChange }) {
  const id = `perm-${item.key}`;
  // Non-owners can keep what a role has, and give up to what they have themselves.
  const allowed = (v) => limit === undefined || rank(item, v) <= Math.max(rank(item, limit), rank(item, saved));
  if (item.kind !== 'percent') {
    // Every choice in view: one click to change, nothing hidden in a dropdown.
    const options = item.kind === 'bool' ? YES_NO : item.options;
    return (
      <div className="seg" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}>
        {options.map((o, i) => {
          const on = item.kind === 'bool' ? !!value === o.value : value === o.value;
          const off = disabled || (!on && !allowed(o.value));
          return (
            <label key={String(o.value)} className={`seg-opt${on ? ' on' : ''}${on && i > 0 ? ' yes' : ''}${off ? ' off' : ''}`}>
              <input type="radio" name={id} checked={on} disabled={off} onChange={() => onChange(o.value)} />
              <span>{o.label}</span>
            </label>
          );
        })}
      </div>
    );
  }
  if (item.kind === 'percent') {
    const max = limit === undefined ? 100 : Math.max(Number(limit) || 0, Number(saved) || 0);
    return (
      <span className="perm-percent">
        <input
          id={id}
          aria-labelledby={`${id}-label`}
          className="input"
          inputMode="numeric"
          value={value}
          disabled={disabled}
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
            onChange(digits === '' ? '' : Math.min(Number(digits), max));
          }}
        />
        <span aria-hidden="true">%</span>
      </span>
    );
  }
}

function RoleSettings({ role, values, set, errors, disabled }) {
  const { user } = useClinic();
  if (!role.custom && !user.asksForCode) return null;
  return (
    <section className="card role-card" aria-labelledby="role-about">
      <h2 id="role-about">About this role</h2>
      {role.custom && (
        <div className="grid two mt-12">
          <Field label="Role name *" htmlFor="role-name" error={errors.name}>
            <input id="role-name" className="input" value={values.name} disabled={disabled} maxLength={40} onChange={(e) => set('name', noLeadingSpace(e.target.value))} />
          </Field>
          <Field label="Description" htmlFor="role-desc" error={errors.description}>
            <input id="role-desc" className="input" value={values.description} disabled={disabled} maxLength={120} onChange={(e) => set('description', noLeadingSpace(e.target.value))} />
          </Field>
        </div>
      )}
      <div className="staff-checks">
        {user.asksForCode && <label className={`check${disabled || role.require2faLocked ? ' disabled' : ''}`}>
          <input type="checkbox" checked={values.require2fa} disabled={disabled || role.require2faLocked} onChange={(e) => set('require2fa', e.target.checked)} />
          <span>
            <span className="title">Require 2-step sign-in</span>
            <span className="desc">{role.require2faLocked ? 'Always on for roles that run the clinic.' : 'Off lets each person choose when they set up their account.'}</span>
          </span>
        </label>}
        {role.custom && (
          <label className={`check${disabled ? ' disabled' : ''}`}>
            <input type="checkbox" checked={values.bookable} disabled={disabled} onChange={(e) => set('bookable', e.target.checked)} />
            <span>
              <span className="title">People with this role can be booked by patients</span>
              <span className="desc">They get a practitioner profile and working hours, and use a practitioner seat. Applies to people given this role from now on.</span>
            </span>
          </label>
        )}
      </div>
    </section>
  );
}

const formOf = (role) => ({
  settings: { ...role.settings },
  require2fa: role.require2fa,
  name: role.name,
  description: role.description ?? '',
  bookable: role.bookable,
});

function countChanges(role, v) {
  let n = Object.keys(v.settings).filter((k) => v.settings[k] !== role.settings[k]).length;
  if (v.require2fa !== role.require2fa) n++;
  if (role.custom) n += ['name', 'description', 'bookable'].filter((k) => v[k] !== (role[k] ?? '')).length;
  return n;
}

export function RoleEditor() {
  const { key } = useParams();
  const { api, to } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload, setData } = useClinicData(`/staff/roles/${key}`);
  const [values, setValues] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(location.state?.notice ? { ok: true, text: location.state.notice } : null);
  const [confirm, setConfirm] = useState(null);

  useEffect(() => {
    if (data) setValues(formOf(data.role));
  }, [data]);

  const changes = useMemo(() => (data && values ? countChanges(data.role, values) : 0), [data, values]);

  if (error) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], ['Roles', 'staff/roles'], ['Not found']]} />
        <ErrorBox error={error} onRetry={error.status === 404 ? undefined : reload} />
      </div>
    );
  }
  if (!data || !values) return <Loading />;
  const { role } = data;
  const readOnly = !!role.editProblem;
  const set = (k, v) => { setValues((x) => ({ ...x, [k]: v })); setMessage(null); };
  const setPerm = (k, v) => { setValues((x) => ({ ...x, settings: { ...x.settings, [k]: v } })); setMessage(null); };

  const run = async (what, fn) => {
    setBusy(what);
    setErrors({});
    setMessage(null);
    try {
      return await fn();
    } catch (err) {
      setErrors(err.fields ?? {});
      setMessage({ ok: false, text: err.message });
      return null;
    } finally {
      setBusy(null);
    }
  };
  const after = (r, none) => {
    setData({ role: r.role, roles: r.roles, groups: r.groups, limits: r.limits });
    setMessage({ ok: true, text: r.changed.length ? `Saved: ${plural(r.changed.length, 'change')}. Everyone with this role has them from their next action.` : none });
  };

  const save = async (e) => {
    e.preventDefault();
    const settings = { ...values.settings };
    if (settings['billing.discount'] === '') settings['billing.discount'] = 0;
    const body = { settings, require2fa: values.require2fa, ...(role.custom ? { name: values.name, description: values.description, bookable: values.bookable } : {}) };
    const r = await run('save', () => api(`/staff/roles/${role.key}`, { method: 'PUT', body }));
    if (r) after(r, 'Nothing to save.');
  };
  const reset = async () => {
    setConfirm(null);
    const r = await run('reset', () => api(`/staff/roles/${role.key}/reset`, { method: 'POST' }));
    if (r) after(r, 'This role already has its default permissions.');
  };
  const remove = async () => {
    setConfirm(null);
    const r = await run('delete', () => api(`/staff/roles/${role.key}`, { method: 'DELETE' }));
    if (r) navigate(to('staff/roles'), { state: { notice: `The ${role.name} role was deleted.` } });
  };
  const limits = data.limits ?? null;

  return (
    <div className="page staff-page">
      <Crumbs items={[['Staff & roles', 'staff'], ['Roles', 'staff/roles'], [role.name]]} />
      <div className="page-head">
        <div>
          <h1>{role.name}</h1>
          <p className="sub">{role.custom ? 'Custom role' : 'System role'} · {plural(role.people, 'person', 'people')}</p>
        </div>
        {!readOnly && (
          <div className="staff-actions">
            {!role.custom && role.changed.length > 0 && <button type="button" className="btn" disabled={!!busy} onClick={() => setConfirm('reset')}>Reset to default</button>}
            {role.custom && <button type="button" className="btn danger" disabled={!!busy || role.people > 0} title={role.people ? 'Give its people another role first' : undefined} onClick={() => setConfirm('delete')}>Delete role</button>}
          </div>
        )}
      </div>

      <div className="role-layout">
        <RoleMenu roles={data.roles} current={role.key} />

        <form id="role-form" className="role-main" onSubmit={save} noValidate>
          {readOnly && <div className="alert info" role="note">{role.editProblem}</div>}
          {role.key === 'owner' ? null : <RoleSettings role={role} values={values} set={set} errors={errors} disabled={readOnly} />}
          <section className="card role-card" aria-labelledby="perm-title">
            <h2 id="perm-title">Permissions</h2>
          {data.groups.map((g) => (
            <div key={g.group} className="perm-group" role="group" aria-labelledby={`grp-${g.group}`}>
              <h3 id={`grp-${g.group}`}>{g.group}</h3>
              <ul className="perm-rows">
                {g.items.map((item) => {
                  const changedFromDefault = role.defaults && role.defaults[item.key] !== values.settings[item.key];
                  const err = errors[`settings.${item.key}`];
                  return (
                    <li key={item.key} className="perm-row">
                      <div className="perm-text">
                        <span className="perm-label">
                          <span id={`perm-${item.key}-label`}>{item.label}</span>
                          {item.sensitive && <span className="tag sensitive">Sensitive</span>}
                          {changedFromDefault && <span className="tag changed">Changed</span>}
                        </span>
                        <span id={`perm-${item.key}-hint`} className="meta">{item.hint}</span>
                        {err && <span className="error">{err}</span>}
                      </div>
                      <div className="perm-control">
                        <PermissionControl
                          item={item}
                          value={values.settings[item.key]}
                          saved={role.settings[item.key]}
                          limit={limits ? limits[item.key] : undefined}
                          disabled={readOnly}
                          onChange={(v) => setPerm(item.key, v)}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          </section>

          {!readOnly && (
            <div className="card staff-bar sticky">
              <p aria-live="polite" className={message && !message.ok ? 'error-text' : undefined}>
                {message ? message.text : changes ? `${plural(changes, 'unsaved change')}. Applies to everyone with this role and is logged in the audit trail.` : 'Applies to everyone with this role and is logged in the audit trail.'}
              </p>
              <button type="button" className="btn" disabled={!changes || !!busy} onClick={() => { setValues(formOf(role)); setErrors({}); setMessage(null); }}>Discard</button>
              <button type="submit" className="btn primary" disabled={!!busy || !changes}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
            </div>
          )}
        </form>
      </div>

      {confirm === 'reset' && (
        <Modal
          title={`Reset ${role.name} to default?`}
          onClose={() => setConfirm(null)}
          actions={<><button type="button" className="btn" onClick={() => setConfirm(null)}>Keep as is</button><button type="button" className="btn primary" onClick={reset}>Reset to default</button></>}
        >
          <p className="muted">{plural(role.changed.length, 'permission')} go back to what CareDayDesk sets for this role. Everyone with the role gets them at their next action.</p>
        </Modal>
      )}
      {confirm === 'delete' && (
        <Modal
          title={`Delete the ${role.name} role?`}
          onClose={() => setConfirm(null)}
          actions={<><button type="button" className="btn" onClick={() => setConfirm(null)}>Keep it</button><button type="button" className="btn danger-solid" onClick={remove}>Delete role</button></>}
        >
          <p className="muted">Nobody has this role. Deleting it can’t be undone.</p>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- A03.10 create a custom role
export function CreateRole() {
  const { api, to, user } = useClinic();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/staff/roles');
  const [v, setV] = useState({ name: '', description: '', copyFrom: 'reception', require2fa: true, bookable: false });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const sources = data.roles.filter((r) => r.key !== 'owner');
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }));

  const submit = async (e) => {
    e.preventDefault();
    setErrors({});
    setFailure(null);
    if (!v.name.trim()) return setErrors({ name: 'Enter a name for the role' });
    setBusy(true);
    try {
      const r = await api('/staff/roles', { method: 'POST', body: { ...v, name: v.name.trim(), description: v.description.trim() } });
      navigate(to(`staff/roles/${r.key}`), { state: { notice: `${v.name.trim()} was created with the permissions of ${sources.find((s) => s.key === v.copyFrom)?.name}. Change them below.` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="page staff-page">
      <Crumbs items={[['Staff & roles', 'staff'], ['Roles', 'staff/roles'], ['Create role']]} />
      <div className="page-head">
        <div>
          <h1>Create role</h1>
          <p className="sub">For jobs the default roles don’t fit</p>
        </div>
      </div>
      <form className="staff-form" onSubmit={submit} noValidate>
        <section className="card role-card">
          <div className="grid two">
            <Field label="Role name *" htmlFor="new-role-name" error={errors.name}>
              <input id="new-role-name" className="input" value={v.name} maxLength={40} onChange={(e) => set('name', noLeadingSpace(e.target.value))} placeholder="e.g. Billing desk" />
            </Field>
            <Field label="Copy permissions from *" htmlFor="new-role-copy" error={errors.copyFrom}>
              <select id="new-role-copy" className="select" value={v.copyFrom} onChange={(e) => set('copyFrom', e.target.value)}>
                {sources.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Description" htmlFor="new-role-desc" error={errors.description} className="mt-12">
            <input id="new-role-desc" className="input" value={v.description} maxLength={120} onChange={(e) => set('description', noLeadingSpace(e.target.value))} placeholder="e.g. Invoices, payments and collections" />
          </Field>
          <div className="staff-checks">
            {user.asksForCode && <label className="check">
              <input type="checkbox" checked={v.require2fa} onChange={(e) => set('require2fa', e.target.checked)} />
              <span className="title">Require 2-step sign-in</span>
            </label>}
            <label className="check">
              <input type="checkbox" checked={v.bookable} onChange={(e) => set('bookable', e.target.checked)} />
              <span><span className="title">People with this role can be booked by patients</span><span className="desc">They get a practitioner profile and use a practitioner seat.</span></span>
            </label>
          </div>
        </section>
        {failure && <div className="alert error mt-12" role="alert">{failure}</div>}
        <div className="card staff-bar">
          <p>Custom roles can’t include ownership.</p>
          <Link to={to('staff/roles')} className="btn">Cancel</Link>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create and set permissions'}</button>
        </div>
      </form>
    </div>
  );
}
