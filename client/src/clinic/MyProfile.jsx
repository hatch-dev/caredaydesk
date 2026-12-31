// My profile: the person's own mobile, password, 2-step sign-in and where they are signed in. Name, email and role are
// changed in Staff & roles, by whoever manages it.
import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Field, Loading } from '../components/ui.jsx';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../components/PhoneInput.jsx';
import { PasswordRules } from '../pages/ResetPassword.jsx';
import { PASSWORD_RULES, passwordOk } from '../passwordRules.js';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { Avatar } from './pageKit.jsx';
import { CardTitle } from './visit/visitKit.jsx';
import { PageHead, Said, plural, useAct, useWhen } from './ops/opsKit.jsx';
import TwoStepOn from './TwoStepOn.jsx';

function Mobile({ me, act }) {
  const meta = useClinicMeta();
  const [code, setCode] = useState(() => countryOfNumber(me.mobile, meta.worldCountries, meta.country));
  const country = meta.worldCountries.find((c) => c.code === code);
  const [local, setLocal] = useState(() => localNumber(me.mobile, country));
  const number = fullNumber(local, country);
  const same = number.replace(/\D/g, '') === (me.mobile ?? '').replace(/\D/g, '');
  const save = (e) => {
    e.preventDefault();
    act.run('mobile', '/me/mobile', { mobile: number, mobileCountry: code }, { method: 'PUT', message: 'Mobile number saved.' });
  };
  return (
    <form className="op-me-mobile" onSubmit={save} noValidate>
      <Field label="Mobile" htmlFor="my-mobile" error={act.errors.mobile}>
        <PhoneInput id="my-mobile" mobile countries={meta.worldCountries} country={code} onCountryChange={setCode} value={local} onChange={(v) => { setLocal(v); act.clear('mobile'); }} />
      </Field>
      <button className="btn" disabled={!!act.busy || same}>{act.busy === 'mobile' ? 'Saving…' : 'Save mobile'}</button>
    </form>
  );
}

function Password({ email, act }) {
  const EMPTY = { current: '', password: '', confirm: '' };
  const [f, setF] = useState(EMPTY);
  const [shown, setShown] = useState({});
  const input = (k, label, autoComplete) => (
    <Field label={label} htmlFor={`my-${k}`} error={act.errors[k]}>
      <span className="op-pass">
        <input id={`my-${k}`} className="input" type={shown[k] ? 'text' : 'password'} autoComplete={autoComplete} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); act.clear(k); }} />
        <button type="button" aria-label={shown[k] ? 'Hide password' : 'Show password'} aria-pressed={!!shown[k]} onClick={() => setShown({ ...shown, [k]: !shown[k] })}><Icon name={shown[k] ? 'eyeOff' : 'eye'} size={18} /></button>
      </span>
    </Field>
  );
  const save = async (e) => {
    e.preventDefault();
    if (await act.run('password', '/me/password', { current: f.current, password: f.password }, { message: 'Password changed. Your other devices are signed out.' })) { setF(EMPTY); setShown({}); }
  };
  return (
    <form onSubmit={save} noValidate>
      <input type="text" hidden readOnly autoComplete="username" value={email} />
      {input('current', 'Current password', 'current-password')}
      {input('password', 'New password', 'new-password')}
      {input('confirm', 'New password again', 'new-password')}
      <PasswordRules password={f.password} confirm={f.confirm} />
      <button className="btn primary" disabled={!!act.busy || !f.current || !passwordOk(PASSWORD_RULES, f.password, f.confirm)}>{act.busy === 'password' ? 'Saving…' : 'Change password'}</button>
    </form>
  );
}

export default function MyProfile() {
  const { user } = useClinic();
  const when = useWhen();
  const { data: me, error, reload } = useClinicData('/me');
  const act = useAct(reload);
  const [twoStep, setTwoStep] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!me) return <Loading />;
  const others = me.devices.filter((d) => !d.here).length;
  const facts = [
    ['Email', me.email],
    ...(me.isPractitioner ? [['Shown to patients as', me.displayName !== me.name && me.displayName], ['Qualifications', me.qualifications], ['Registration', me.registrationNo]] : []),
  ].filter(([, v]) => v);
  return (
    <div className="page desk-page pk-page">
      <PageHead title="My profile" />
      <Said act={act} />
      <div className="op-me">
        <div className="op-me-side">
          <section className="card rec-card" aria-labelledby="me-title">
            <div className="op-me-who">
              <Avatar name={me.name} photo={me.photoUrl} />
              <div>
                <h2 id="me-title">{me.name}</h2>
                <span className="badge info">{me.roleLabel}</span>
              </div>
            </div>
            <dl className="op-me-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            <p className="muted small">{user.canManageStaff ? 'Name, email and role are changed in Staff & roles.' : 'Ask the clinic owner or manager to change your name, email or role.'}</p>
            <Mobile me={me} act={act} />
          </section>
          <section className="card rec-card" aria-labelledby="dev-title">
            <CardTitle id="dev-title" icon="shield" tone="teal" title="Signed in on" sub={me.twoStep.available ? `2-step sign-in is ${me.twoStep.on ? 'on' : 'off'}.` : null}>
              {me.twoStep.available && !me.twoStep.on && <button type="button" className="btn sm" onClick={() => setTwoStep(true)}>Turn on 2-step</button>}
              {others > 0 && <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => act.run('others', '/me/sign-out-others', {}, { message: 'Your other devices are signed out.' })}>{`Sign out ${plural(others, 'other device')}`}</button>}
            </CardTitle>
            <ul className="rec-rows">
              {me.devices.map((d) => <li key={d.id}><b>{d.device}</b>{d.here ? <span className="badge ok">This device</span> : <span className="small muted">Last used {when(d.lastSeenAt)}</span>}</li>)}
            </ul>
          </section>
        </div>
        <section className="card rec-card" aria-labelledby="pw-title">
          <CardTitle id="pw-title" icon="lock" tone="violet" title="Password" sub="Changing it signs you out on your other devices." />
          <Password email={me.email} act={act} />
        </section>
      </div>
      {twoStep && <TwoStepOn onClose={() => { setTwoStep(false); reload(); }} />}
    </div>
  );
}
