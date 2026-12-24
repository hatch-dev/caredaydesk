// Turning on 2-step sign-in later (chart 4): for someone whose role leaves it optional. Their password, the code from the
// app, then the backup codes.
import { useEffect, useState } from 'react';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { AuthenticatorSetup, BackupCodes } from '../pages/TwoStep.jsx';
import { useClinic } from './session.jsx';

export default function TwoStepOn({ onClose }) {
  const { api, refresh } = useClinic();
  const [mfa, setMfa] = useState(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState(null);
  useEffect(() => {
    api('/auth/two-step', { method: 'POST' }).then((r) => setMfa(r.mfa), setFailure);
  }, [api]);
  const turnOn = async () => {
    setBusy(true);
    setErrors({});
    setFailure(null);
    try {
      setCodes((await api('/auth/two-step/confirm', { method: 'POST', body: { password, code } })).backupCodes);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err);
      if (!err.fields?.password) setCode('');
    }
    setBusy(false);
  };
  if (codes) {
    const done = async () => { await refresh(); onClose(); };
    return <Modal title="Backup codes" onClose={done}><BackupCodes codes={codes} doneLabel="Done" onDone={done} /></Modal>;
  }
  return (
    <Modal
      title="Turn on 2-step sign-in" onClose={onClose}
      actions={<><button type="button" className="btn" onClick={onClose}>Close</button><button type="button" className="btn primary" disabled={busy || !mfa || !password || code.length !== 6} onClick={turnOn}>{busy ? 'Turning on…' : 'Turn on'}</button></>}
    >
      <ErrorBox error={failure} />
      {!mfa ? !failure && <Loading /> : (
        <div className="two-step-on">
          <AuthenticatorSetup setup={mfa} code={code} onCode={setCode} codeError={errors.code} />
          <Field label="Your password" htmlFor="ts-password" error={errors.password}>
            <input id="ts-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </div>
      )}
    </Modal>
  );
}
