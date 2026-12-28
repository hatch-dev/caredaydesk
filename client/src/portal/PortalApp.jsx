// The patient portal: /book (booking steps), /my (home, bookings, bills & records, profile & family), /pay/test (development checkout).
import { Link, Outlet, Route, Routes } from 'react-router';
import { PatientProvider, PortalPage } from './kit.jsx';
import { BookStart, ChoosePractitioner, ChooseService, PickTime } from './Browse.jsx';
import { Done, HoldPage, TestGateway } from './Checkout.jsx';
import { MyBookings, MyProfile, MyResetPassword, MySignIn } from './My.jsx';
import { UrgentStatus } from './Urgent.jsx';
import PayLink from './PayLink.jsx';
import { FillForm } from './FillForm.jsx';
import { MyHome } from './Home.jsx';
import { SelfRegister } from './Register.jsx';
import { MyBills, MyDepositReceipt, MyFormRecord, MyLabResult, MyLetter, MyPlan, MyReceipt, MyVisitRecord } from './Bills.jsx';
import { MyMessages } from './Messages.jsx';
import { MyNotifications } from './Notifications.jsx';

function PortalShell() {
  return (
    <PatientProvider>
      <Outlet />
    </PatientProvider>
  );
}

export default function PortalApp() {
  return (
    <Routes>
      <Route element={<PortalShell />}>
        <Route path="/book" element={<BookStart />} />
        <Route path="/book/hold/:id" element={<HoldPage />} />
        <Route path="/book/done/:id" element={<Done />} />
        <Route path="/book/urgent/:token" element={<UrgentStatus />} />
        <Route path="/book/:slug" element={<ChooseService />} />
        <Route path="/book/:slug/:serviceId" element={<ChoosePractitioner />} />
        <Route path="/book/:slug/:serviceId/time" element={<PickTime />} />
        <Route path="/my" element={<MyBookings />} />
        <Route path="/my/home" element={<MyHome />} />
        <Route path="/my/profile" element={<MyProfile />} />
        <Route path="/my/bills" element={<MyBills />} />
        <Route path="/my/plans/:id" element={<MyPlan />} />
        <Route path="/my/receipts/:id" element={<MyReceipt />} />
        <Route path="/my/deposit-receipts/:id" element={<MyDepositReceipt />} />
        <Route path="/my/records/forms/:id" element={<MyFormRecord />} />
        <Route path="/my/records/visits/:id" element={<MyVisitRecord />} />
        <Route path="/my/records/lab/:id" element={<MyLabResult />} />
        <Route path="/my/records/letters/:id" element={<MyLetter />} />
        <Route path="/my/messages" element={<MyMessages />} />
        <Route path="/my/notifications" element={<MyNotifications />} />
        <Route path="/my/bookings/:bookingId/forms/:formId" element={<FillForm />} />
        <Route path="/my/sign-in" element={<MySignIn />} />
        <Route path="/my/reset-password" element={<MyResetPassword />} />
        <Route path="/register/:token" element={<SelfRegister />} />
        <Route path="/pay/test/:id" element={<TestGateway />} />
        <Route path="/pay/:token" element={<PayLink />} />
        <Route path="*" element={<PortalPage title="Page not found"><p className="pt-card">That address doesn’t exist. <Link to="/my">Go to my bookings</Link> or <Link to="/book">book an appointment</Link>.</p></PortalPage>} />
      </Route>
    </Routes>
  );
}
