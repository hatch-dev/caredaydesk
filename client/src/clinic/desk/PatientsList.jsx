// Patients: the clinic's patients, newest first, or those matching a search; Register patient (R04) from here.
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, usePatientSearch } from './deskKit.jsx';

export default function PatientsList() {
  const { user, to } = useClinic();
  const recent = useClinicData('/patients');
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  const searching = q.trim().length >= 2;
  const list = searching ? found.patients : recent.data?.patients;
  const error = searching ? found.error : recent.error;
  const canEdit = user.permissions?.['patients.edit'] === true;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Patients</h1>
          <p className="sub">{searching ? 'Matching your search' : 'Newest first'}</p>
        </div>
        {canEdit && <Link to={to('patients/new')} className="btn primary">Register patient</Link>}
      </div>
      <section className="card">
        <div className="card-toolbar">
          <input
            type="search" className="input" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))}
            placeholder="Name, mobile or patient ID" aria-label="Find a patient"
          />
        </div>
        {error ? <ErrorBox error={error} onRetry={recent.reload} /> : !list ? <Loading /> : list.length === 0 ? (
          <p className="rooms-empty muted">{searching ? 'No patients match.' : 'No patients yet. Register the first one, or they appear when they book online.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Patient</th><th scope="col">Patient ID</th><th scope="col">Mobile</th><th scope="col">Age</th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td className="name"><Link to={to(`patients/${p.id}`)}>{p.name}</Link> <AlertChips alerts={p.alerts} /></td>
                    <td>{p.patientNo}</td>
                    <td>{p.mobile || '—'}</td>
                    <td>{p.age ?? '—'}{p.gender ? ` ${p.gender[0]}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
