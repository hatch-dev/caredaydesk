// The patient portal: /book (booking steps), /my (home, bookings, bills & records, profile & family), /pay/test (development checkout).
import { Outlet, Route } from 'react-router';
import { PatientProvider } from './kit.jsx';
import { ChoosePractitioner, ChooseService, FindClinic, PickTime } from './Browse.jsx';
import { Done, HoldPage, TestGateway } from './Checkout.jsx';
import { MyBookings, MyProfile, MyResetPassword, MySignIn } from './My.jsx';
import { FillForm } from './FillForm.jsx';
import { MyHome } from './Home.jsx';
import { SelfRegister } from './Register.jsx';
import { MyBills, MyDepositReceipt, MyFormRecord, MyPlan, MyReceipt, MyVisitRecord } from './Bills.jsx';

function PortalShell() {
  return (
    <PatientProvider>
      <Outlet />
    </PatientProvider>
  );
}

/** Routes to place inside the app's <Routes>. */
export const portalRoutes = (
  <Route element={<PortalShell />}>
    <Route path="/book" element={<FindClinic />} />
    <Route path="/book/hold/:id" element={<HoldPage />} />
    <Route path="/book/done/:id" element={<Done />} />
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
    <Route path="/my/bookings/:bookingId/forms/:formId" element={<FillForm />} />
    <Route path="/my/sign-in" element={<MySignIn />} />
    <Route path="/my/reset-password" element={<MyResetPassword />} />
    <Route path="/register/:token" element={<SelfRegister />} />
    <Route path="/pay/test/:id" element={<TestGateway />} />
  </Route>
);
