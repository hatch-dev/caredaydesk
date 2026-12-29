// Lab orders: the lab's worklist by step, and for practitioners the orders of their patients with what is released and
// still to review. Nurses who only collect see what to collect.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { onNotesChanged } from '../notesSignal.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import { Flag, LabStatus, PageHead, useFilter, useWhen } from './opsKit.jsx';

const LAB_TABS = [['open', 'All open'], ['new', 'New'], ['collect', 'To collect'], ['results', 'To enter'], ['check', 'To check'], ['released', 'Released'], ['closed', 'Closed']];
const REVIEW = ['review', 'To review'];
const CARE_TABS = [REVIEW, ['open', 'In progress'], ['released', 'Released'], ['closed', 'Closed']];
const COLLECT_TABS = [['collect', 'To collect'], ['open', 'In progress'], ['released', 'Released'], ['closed', 'Closed']];
const NOTHING = {
  open: 'No orders in progress.', new: 'No new orders.', collect: 'No samples to collect.', results: 'No results to enter.', check: 'No results to check.', review: 'No results to review.',
  released: 'No released results yet.', closed: 'No rejected or cancelled orders.',
};

/** Search as you type, without a request per letter. */
export function useSearch() {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  return { text, setText, q };
}

export default function LabOrders() {
  const { user, to } = useClinic();
  const when = useWhen();
  const p = user.permissions ?? {};
  const lab = p['lab.orders'] === 'full' || p['lab.verify'] === true;
  const writes = p['clinical.write'] === true;
  // An owner who also sees patients runs the lab and reviews results.
  const tabs = lab ? (writes ? [...LAB_TABS.slice(0, 5), REVIEW, ...LAB_TABS.slice(5)] : LAB_TABS) : writes ? CARE_TABS : COLLECT_TABS;
  const [tab, setTab] = useFilter('tab', tabs[0][0]);
  const { text, setText, q } = useSearch();
  const { data, error, reload } = useClinicData(`/lab/orders?tab=${tab}&q=${encodeURIComponent(q)}`);
  useEffect(() => onNotesChanged(() => reload({ background: true })), [reload]);
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Lab orders" sub={lab ? 'Accept, collect, enter and release, urgent ones first.' : 'Tests ordered for your patients. Results show here once the lab releases them.'} />
      <Toolbar>
        <Seg label="Show" options={tabs.map(([k, l]) => [k, l, data?.counts[k]])} value={tab} onChange={setTab} />
        <SearchBox label="Search lab orders" placeholder="Order, sample, patient or test" value={text} onChange={setText} />
      </Toolbar>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <section className="card pk-list" aria-label="Lab orders">
          {data.orders.length === 0 ? <Empty icon="activity">{q ? 'No orders match.' : NOTHING[tab] ?? 'No orders.'}</Empty> : (
            <ListTable>
              <thead><tr><th scope="col">Order</th><th scope="col">Patient</th><th scope="col">Tests</th><th scope="col">Ordered</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {data.orders.map((o) => (
                  <tr key={o.id} className={o.priority === 'urgent' && !o.releasedAt ? 'op-urgent' : ''}>
                    <td className="pk-doc"><Link to={to(`lab/orders/${o.id}`)}>{o.number}</Link>{o.priority === 'urgent' && <> <span className="badge error">Urgent</span></>}</td>
                    <td><Person name={o.patient.name} sub={o.patient.patientNo} /></td>
                    <td>{o.tests.join(', ')}</td>
                    <td><span className="nowrap">{when(o.orderedAt)}</span><span className="muted small block">{o.practitioner}</span></td>
                    <td>
                      <span className="op-badges"><LabStatus o={o} />{o.flags && <Flag flag={o.flags.flag} label={o.flags.label} />}</span>
                      {o.reason && <span className="muted small block">{o.reason}</span>}
                      {o.status === 'released' && <span className="muted small block">{o.reviewedAt ? 'Reviewed' : 'Not reviewed yet'}</span>}
                    </td>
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
