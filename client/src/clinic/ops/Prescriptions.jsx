// Prescriptions: the pharmacy's list of what to hand out, oldest first; practitioners see those of their patients.
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import { PageHead, RxStatus, useFilter, useWhen } from './opsKit.jsx';
import { useSearch } from './LabOrders.jsx';

const NOTHING = { waiting: 'Nothing to dispense.', done: 'Nothing dispensed yet.', all: 'No prescriptions yet.' };

export default function Prescriptions() {
  const { to } = useClinic();
  const when = useWhen();
  const [tab, setTab] = useFilter('tab', 'waiting');
  const { text, setText, q } = useSearch();
  const { data, error, reload } = useClinicData(`/prescriptions?tab=${tab}&q=${encodeURIComponent(q)}`);
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Prescriptions" sub="Signed by a practitioner. Open one to dispense or to see what was handed out." />
      <Toolbar>
        <Seg label="Show" options={[['waiting', 'To dispense', data?.counts.waiting], ['done', 'Done', data?.counts.done], ['all', 'All', data?.counts.all]]} value={tab} onChange={setTab} />
        <SearchBox label="Search prescriptions" placeholder="Prescription or patient" value={text} onChange={setText} />
      </Toolbar>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <section className="card pk-list" aria-label="Prescriptions">
          {data.prescriptions.length === 0 ? <Empty icon="file">{q ? 'No prescriptions match.' : NOTHING[tab]}</Empty> : (
            <ListTable>
              <thead><tr><th scope="col">Prescription</th><th scope="col">Patient</th><th scope="col">Medicines</th><th scope="col">Signed</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {data.prescriptions.map((x) => (
                  <tr key={x.id}>
                    <td className="pk-doc"><Link to={to(`prescriptions/${x.id}`)}>{x.number}</Link></td>
                    <td><Person name={x.patient.name} sub={x.patient.patientNo} /></td>
                    <td>{x.items.map((i) => i.medicine).join(', ')}</td>
                    <td><span className="nowrap">{when(x.signedAt)}</span><span className="muted small block">{x.practitioner}</span></td>
                    <td><RxStatus x={x} />{x.closeReason && <span className="muted small block">{x.closeReason}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          )}
        </section>
      )}
    </div>
  );
}
