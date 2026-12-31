// The clinic app, at /clinic/<clinic slug>/... (each clinic's own subdomain in production).
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { BASE } from '../api.js';
import { AuthHeader, AuthPage } from '../components/AuthKit.jsx';
import { ErrorBox, Loading, MessagePage } from '../components/ui.jsx';
import { ClinicProvider, useClinic } from './session.jsx';
import { ClinicSignIn, ClinicTwoStepSetup, ClinicVerify } from './ClinicSignIn.jsx';
import { ClinicForgotPassword, ClinicResetPassword } from './ClinicPassword.jsx';
import ClinicLayout, { useClinicMeta } from './ClinicLayout.jsx';
import ClinicHome, { ClinicLanding, Dashboard } from './ClinicHome.jsx';
import SetupProfile from './SetupProfile.jsx';
import SetupRooms from './SetupRooms.jsx';
import SetupServices from './SetupServices.jsx';
import SetupServiceEdit from './SetupServiceEdit.jsx';
import SetupHours from './SetupHours.jsx';
import SetupOverview from './SetupOverview.jsx';
import SetupBooking from './SetupBooking.jsx';
import SetupTax from './SetupTax.jsx';
import SetupPayments from './SetupPayments.jsx';
import SetupForms from './SetupForms.jsx';
import SetupFormEdit from './SetupFormEdit.jsx';
import SetupModules from './SetupModules.jsx';
import { SetupShell } from './SetupKit.jsx';
import StaffList from './staff/StaffList.jsx';
import { CreateRole, RoleEditor, RolesList } from './staff/StaffRoles.jsx';
import StaffChangeRole from './staff/StaffChangeRole.jsx';
import StaffInviteSent from './staff/StaffInviteSent.jsx';
import StaffDeactivate from './staff/StaffDeactivate.jsx';
import StaffInvite from './staff/StaffInvite.jsx';
import StaffDetail from './staff/StaffDetail.jsx';
import StaffEdit from './staff/StaffEdit.jsx';
import StaffHours from './staff/StaffHours.jsx';
import StaffTransfer from './staff/StaffTransfer.jsx';
import PatientsList from './desk/PatientsList.jsx';
import PatientRegister from './desk/PatientRegister.jsx';
import PatientRecord from './desk/PatientRecord.jsx';
import DeskFill from './desk/DeskFill.jsx';
import BookAppointment from './desk/BookAppointment.jsx';
import Calendar from './desk/Calendar.jsx';
import Appointments from './desk/Appointments.jsx';
import UrgentVisit from './desk/UrgentVisit.jsx';
import Visit, { VisitMap } from './visit/Visit.jsx';
import MyVisits from './clinical/MyVisits.jsx';
import TreatmentPlans from './clinical/TreatmentPlans.jsx';
import Invoices from './billing/Invoices.jsx';
import InvoiceNew from './billing/InvoiceNew.jsx';
import InvoiceView from './billing/InvoiceView.jsx';
import Refunds from './billing/Refunds.jsx';
import Collections from './billing/Collections.jsx';
import Messages from './Messages.jsx';
import Questions from './desk/Questions.jsx';
import Feedback from './Feedback.jsx';
import Reports from './Reports.jsx';
import AuditData from './AuditData.jsx';
import MyProfile from './MyProfile.jsx';
import Notifications, { NotificationSettings } from './Notifications.jsx';
import LabOrders from './ops/LabOrders.jsx';
import LabOrder from './ops/LabOrder.jsx';
import LabFinance from './ops/LabFinance.jsx';
import LabTests from './ops/LabTests.jsx';
import Prescriptions from './ops/Prescriptions.jsx';
import Prescription from './ops/Prescription.jsx';
import Stock from './ops/Stock.jsx';
import Medicine from './ops/Medicine.jsx';
import Suppliers from './ops/Suppliers.jsx';
import PurchaseOrders, { PurchaseOrder, PurchaseOrderEdit } from './ops/PurchaseOrders.jsx';
import Expenses from './ops/Expenses.jsx';
import Approvals from './ops/Approvals.jsx';
import Finance from './ops/Finance.jsx';
import Referrals from './ops/Referrals.jsx';
import Tasks from './Tasks.jsx';
import Attendance from './Attendance.jsx';
import MyHr from './hr/MyHr.jsx';
import HrOverview from './hr/HrOverview.jsx';
import HrPeople, { HrPerson } from './hr/People.jsx';
import HrLeave from './hr/Leave.jsx';
import HrShifts from './hr/Shifts.jsx';
import HrPayroll, { HrPayRun, Payslip } from './hr/Payroll.jsx';
import HrPerformance from './hr/Performance.jsx';
import HrRecruitment from './hr/Recruitment.jsx';
import HrNotices from './hr/Notices.jsx';
import HrReports from './hr/HrReports.jsx';

function RedirectTo({ path }) {
  const { to } = useClinic();
  return <Navigate to={to(path)} replace />;
}

function RequireClinicUser({ children }) {
  const { stage, was, to } = useClinic();
  const location = useLocation();
  if (stage === 'loading') return <Loading />;
  if (stage === 'mfa_pending') return <Navigate to={to('sign-in/verify')} replace />;
  if (stage === 'mfa_setup') return <Navigate to={to('sign-in/setup-2fa')} replace />;
  if (stage !== 'active') return <Navigate to={to('sign-in')} replace state={{ from: location.pathname, by: was }} />;
  return children;
}

/**
 * Staff & roles is for roles with "Clinic setup, staff and roles"; others get a plain explanation. `hr`: also for whoever
 * looks after employees ("people") or plans their hours ("shifts") in the HR portal.
 */
function RequireStaffRole({ hr = null, children }) {
  const { user, to } = useClinic();
  const { modules } = useClinicMeta();
  if (user.canManageStaff) return children;
  if (modules?.hr && (hr === 'shifts' ? user.permissions?.['hr.shifts'] === true : hr && user.permissions?.['hr.people'] === 'manage')) return hr === 'list' ? <Navigate to={to('hr/people')} replace /> : children;
  return (
    <MessagePage icon="lock" title="Staff & roles" action={<Link to={to()} className="btn">Go to your start page</Link>}>
      Your role doesn’t include Staff &amp; roles. Ask the owner or a manager.
    </MessagePage>
  );
}

function NotFound() {
  const { to } = useClinic();
  return (
    <MessagePage icon="search" title="Page not found" action={<Link to={to()} className="btn primary">Go to your start page</Link>}>
      That address doesn’t exist in your clinic workspace.
    </MessagePage>
  );
}

/** The clinic's booking page address: the patient booking flow for this clinic. */
function BookingPage() {
  const { slug } = useParams();
  return <Navigate to={`/book/${slug}`} replace />;
}

/** An address like this clinic's, for the "doesn't exist" page: "localhost:5173/clinic/clinic-name" here. */
const exampleAddress = () => `${window.location.host}${BASE}/clinic/clinic-name`;

function ClinicRoutes() {
  const { info } = useClinic();
  if (info.state === 'loading') return <Loading />;
  if (info.state === 'missing') {
    return (
      <AuthPage variant="clinic">
        <AuthHeader icon="alert" tone="danger" title="This clinic workspace doesn't exist">
          Check the address you were given. It looks like <b>{exampleAddress()}</b>.
        </AuthHeader>
        <p className="invite-lead">
          Setting up a new clinic? Its address starts working once CareDayDesk finishes creating it (Review & create, the last step).
        </p>
      </AuthPage>
    );
  }
  if (info.state === 'error') return <div className="page"><ErrorBox error={info.error} onRetry={() => window.location.reload()} /></div>;
  return (
    <Routes>
      <Route path="sign-in" element={<ClinicSignIn />} />
      <Route path="sign-in/verify" element={<ClinicVerify />} />
      <Route path="sign-in/setup-2fa" element={<ClinicTwoStepSetup />} />
      <Route path="forgot-password" element={<ClinicForgotPassword />} />
      <Route path="reset-password/:token" element={<ClinicResetPassword />} />
      <Route path="book" element={<BookingPage />} />
      <Route element={<RequireClinicUser><ClinicLayout /></RequireClinicUser>}>
        <Route index element={<ClinicLanding />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="today" element={<ClinicHome />} />
        <Route path="profile" element={<MyProfile />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="notifications/settings" element={<NotificationSettings />} />
        <Route path="setup" element={<SetupShell />}>
          <Route index element={<SetupOverview />} />
          <Route path="profile" element={<SetupProfile />} />
          <Route path="hours" element={<SetupHours />} />
          <Route path="rooms" element={<SetupRooms />} />
          <Route path="services" element={<SetupServices />} />
          <Route path="services/new" element={<SetupServiceEdit />} />
          <Route path="services/:id" element={<SetupServiceEdit />} />
          <Route path="booking" element={<SetupBooking />} />
          <Route path="tax" element={<SetupTax />} />
          <Route path="payments" element={<SetupPayments />} />
          <Route path="forms" element={<SetupForms />} />
          <Route path="forms/new" element={<SetupFormEdit />} />
          <Route path="forms/:id" element={<SetupFormEdit />} />
          <Route path="modules" element={<SetupModules />} />
        </Route>
        {/* Practitioner working hours moved to each person in Staff & roles (A03.5a). */}
        <Route path="setup/schedules" element={<RedirectTo path="staff" />} />
        <Route path="staff" element={<RequireStaffRole hr="list"><StaffList /></RequireStaffRole>} />
        <Route path="staff/roles" element={<RequireStaffRole><RolesList /></RequireStaffRole>} />
        <Route path="staff/roles/new" element={<RequireStaffRole><CreateRole /></RequireStaffRole>} />
        <Route path="staff/roles/:key" element={<RequireStaffRole><RoleEditor /></RequireStaffRole>} />
        <Route path="staff/invite" element={<RequireStaffRole hr="people"><StaffInvite /></RequireStaffRole>} />
        <Route path="staff/transfer-ownership" element={<RequireStaffRole><StaffTransfer /></RequireStaffRole>} />
        <Route path="staff/:id" element={<RequireStaffRole hr="people"><StaffDetail /></RequireStaffRole>} />
        <Route path="staff/:id/role" element={<RequireStaffRole><StaffChangeRole /></RequireStaffRole>} />
        <Route path="staff/:id/invite-sent" element={<RequireStaffRole hr="people"><StaffInviteSent /></RequireStaffRole>} />
        <Route path="staff/:id/deactivate" element={<RequireStaffRole hr="people"><StaffDeactivate /></RequireStaffRole>} />
        <Route path="staff/:id/profile" element={<RequireStaffRole><StaffEdit /></RequireStaffRole>} />
        <Route path="staff/:id/hours" element={<RequireStaffRole hr="shifts"><StaffHours /></RequireStaffRole>} />
        <Route path="my-hours" element={<StaffHours own />} />
        <Route path="patients" element={<PatientsList />} />
        <Route path="patients/new" element={<PatientRegister />} />
        <Route path="patients/:id" element={<PatientRecord />} />
        <Route path="patients/:id/edit" element={<PatientRegister />} />
        <Route path="patients/:patientId/forms/:formId" element={<DeskFill />} />
        <Route path="appointments" element={<Appointments />} />
        <Route path="appointments/new" element={<BookAppointment />} />
        <Route path="urgent" element={<UrgentVisit />} />
        <Route path="calendar" element={<Calendar />} />
        <Route path="visits/:appointmentId/:step?" element={<Visit />} />
        <Route path="visit-steps" element={<VisitMap />} />
        <Route path="my-visits" element={<MyVisits />} />
        <Route path="treatment-plans" element={<TreatmentPlans />} />
        <Route path="invoices" element={<Invoices />} />
        <Route path="invoices/:invoiceId" element={<InvoiceView />} />
        <Route path="patients/:id/invoice" element={<InvoiceNew />} />
        <Route path="refund-approvals" element={<Refunds />} />
        <Route path="collections" element={<Collections />} />
        <Route path="messages" element={<Messages />} />
        <Route path="questions/:patientId?" element={<Questions />} />
        <Route path="feedback" element={<Feedback />} />
        <Route path="reports" element={<Reports />} />
        <Route path="audit" element={<AuditData />} />
        <Route path="lab/orders" element={<LabOrders />} />
        <Route path="lab/orders/:orderId" element={<LabOrder />} />
        <Route path="lab/tests" element={<LabTests />} />
        <Route path="lab/finance" element={<LabFinance />} />
        <Route path="prescriptions" element={<Prescriptions />} />
        <Route path="prescriptions/:rxId" element={<Prescription />} />
        <Route path="stock" element={<Stock />} />
        <Route path="stock/:medicineId" element={<Medicine />} />
        <Route path="suppliers" element={<Suppliers />} />
        <Route path="purchase-orders" element={<PurchaseOrders />} />
        <Route path="purchase-orders/new" element={<PurchaseOrderEdit />} />
        <Route path="purchase-orders/:poId" element={<PurchaseOrder />} />
        <Route path="purchase-orders/:poId/edit" element={<PurchaseOrderEdit />} />
        <Route path="expenses" element={<Expenses />} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="finance" element={<Finance />} />
        <Route path="referrals" element={<Referrals />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="attendance" element={<Attendance />} />
        <Route path="my-hr" element={<MyHr />} />
        <Route path="hr" element={<HrOverview />} />
        <Route path="hr/people" element={<HrPeople />} />
        <Route path="hr/people/:id" element={<HrPerson />} />
        <Route path="hr/leave" element={<HrLeave />} />
        <Route path="hr/shifts" element={<HrShifts />} />
        <Route path="hr/payroll" element={<HrPayroll />} />
        <Route path="hr/payroll/:id" element={<HrPayRun />} />
        <Route path="hr/payslips/:id" element={<Payslip />} />
        <Route path="hr/performance" element={<HrPerformance />} />
        <Route path="hr/recruitment" element={<HrRecruitment />} />
        <Route path="hr/announcements" element={<HrNotices />} />
        <Route path="hr/reports" element={<HrReports />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export default function ClinicApp() {
  const { slug } = useParams();
  return (
    <ClinicProvider slug={slug.toLowerCase()} key={slug.toLowerCase()}>
      <ClinicRoutes />
    </ClinicProvider>
  );
}
