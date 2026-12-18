// A02.9 Forms & consent: the intake and consent forms patients fill in. Each opens in its editor (SetupFormEdit).
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ReadOnlyNote } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

export default function SetupForms() {
  const { user, to } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/forms');
  const [notice] = useState(location.state?.notice ?? null);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const can = user.canManageSetup;

  return (
    <>
      {!can && <ReadOnlyNote />}
      <section className="card rooms-card" aria-labelledby="forms-title">
        <div className="rooms-head">
          <h2 id="forms-title">Forms</h2>
          {notice && <p className="rooms-message" role="status"><Icon name="check" size={14} /> {notice}</p>}
          {can && <Link className="btn sm" to={to('setup/forms/new')}>+ New form</Link>}
        </div>
        {data.forms.length === 0 ? (
          <p className="rooms-empty muted">No forms yet. Add an intake form or a consent form.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Form</th><th scope="col">Specialty</th><th scope="col">When</th><th scope="col">Status</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.forms.map((f) => (
                  <tr key={f.id}>
                    <td className="name">{f.title}</td>
                    <td>{f.specialtyLabel}</td>
                    <td>{f.timingLabel}</td>
                    <td><span className={`badge ${f.status === 'ready' ? 'ok' : 'warn'}`}>{f.status === 'ready' ? 'Ready' : 'Draft'}</span></td>
                    <td style={{ textAlign: 'right' }}>
                      <Link className="btn sm" to={to(`setup/forms/${f.id}`)} aria-label={`${can ? 'Edit' : 'View'} ${f.title}`}>{can ? 'Edit' : 'View'}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className="card setup-form-card mt-16">
        Patients fill these in the portal after booking or on a tablet at check-in. Signed consents are saved to the patient record with date and version.
      </p>
    </>
  );
}
