// My HR: everyone's own leave, shifts, payslips, reviews, announcements and details.
import { useClinicData } from '../session.jsx';
import { Seg } from '../pageKit.jsx';
import { PageHead } from '../ops/opsKit.jsx';
import { useSearchParams } from 'react-router';
import { HrGate } from './hrKit.jsx';
import { MyLeave } from './Leave.jsx';
import { MyShifts } from './Shifts.jsx';
import { MyPay } from './Payroll.jsx';
import { MyPerformance } from './Performance.jsx';
import { MyNotices } from './Notices.jsx';
import { MyDetails } from './People.jsx';
import { MyInterviews } from './Recruitment.jsx';

const TABS = { leave: ['Leave', MyLeave], shifts: ['Shifts', MyShifts], pay: ['Payslips', MyPay], performance: ['Performance', MyPerformance], notices: ['Announcements', MyNotices], details: ['My details', MyDetails], interviews: ['Interviews', MyInterviews] };

function Mine() {
  const [params, setParams] = useSearchParams();
  const tab = TABS[params.get('tab')] ? params.get('tab') : 'leave';
  // Counts of what waits for this person, again after each change of tab.
  const { data } = useClinicData(`/my-hr?tab=${tab}`);
  const Tab = TABS[tab][1];
  const shown = Object.entries(TABS).filter(([k]) => k !== 'interviews' || data?.hasInterviews || tab === 'interviews');
  return (
    <div className="page desk-page pk-page">
      <PageHead title="My HR" />
      <div className="mb-16"><Seg label="My HR" options={shown.map(([k, [l]]) => [k, l, data?.[k] || null])} value={tab} onChange={(k) => setParams(k === 'leave' ? {} : { tab: k })} /></div>
      <Tab key={tab} />
    </div>
  );
}
export default function MyHr() {
  return <HrGate><Mine /></HrGate>;
}
