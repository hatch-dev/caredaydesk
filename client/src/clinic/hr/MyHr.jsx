// HR for everyone: their own leave, shifts, payslips, reviews, announcements and details.
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { useClinicData } from '../session.jsx';
import { PageHead } from '../ops/opsKit.jsx';
import { HrGate } from './hrKit.jsx';
import { MyLeave } from './Leave.jsx';
import { MyShifts } from './Shifts.jsx';
import { MyPay } from './Payroll.jsx';
import { MyPerformance } from './Performance.jsx';
import { MyNotices } from './Notices.jsx';
import { MyDetails } from './People.jsx';
import { MyInterviews } from './Recruitment.jsx';

const TABS = {
  leave: ['Leave', 'sunrise', MyLeave], shifts: ['Shifts', 'clock', MyShifts], pay: ['Payslips', 'cash', MyPay], performance: ['Performance', 'activity', MyPerformance],
  notices: ['Announcements', 'bell', MyNotices], details: ['My details', 'user', MyDetails], interviews: ['Interviews', 'badge', MyInterviews],
};

function Mine() {
  const [params, setParams] = useSearchParams();
  const tab = TABS[params.get('tab')] ? params.get('tab') : 'leave';
  // Counts of what waits for this person, again after each change of tab.
  const { data } = useClinicData(`/my-hr?tab=${tab}`);
  const Tab = TABS[tab][2];
  const shown = Object.entries(TABS).filter(([k]) => k !== 'interviews' || data?.hasInterviews || tab === 'interviews');
  // On a phone the tabs scroll sideways: the open one stays in view.
  const bar = useRef(null);
  useEffect(() => {
    const on = bar.current.querySelector('.on');
    bar.current.scrollLeft = on.offsetLeft - (bar.current.clientWidth - on.offsetWidth) / 2;
  }, [tab, shown.length]);
  return (
    <div className="page desk-page pk-page">
      <PageHead title="HR" />
      <div ref={bar} className="hr-tabs" role="group" aria-label="HR">
        {shown.map(([k, [label, icon]]) => (
          <button key={k} type="button" className={k === tab ? 'on' : ''} aria-pressed={k === tab} onClick={() => setParams(k === 'leave' ? {} : { tab: k })}>
            <Icon name={icon} size={16} />{label}{data?.[k] > 0 && <span className="seg-count">{data[k]}</span>}
          </button>
        ))}
      </div>
      <Tab key={tab} />
    </div>
  );
}
export default function MyHr() {
  return <HrGate><Mine /></HrGate>;
}
