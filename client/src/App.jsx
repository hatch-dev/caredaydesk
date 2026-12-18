import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useAuth } from './auth.jsx';
import { Loading } from './components/ui.jsx';
import AdminLayout from './components/AdminLayout.jsx';
import SignIn from './pages/SignIn.jsx';
import TwoStep from './pages/TwoStep.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import AcceptInvite from './pages/AcceptInvite.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Clinics from './pages/Clinics.jsx';
import ClinicDetail from './pages/ClinicDetail.jsx';
import ClinicReady from './pages/ClinicReady.jsx';
import Plans from './pages/Plans.jsx';
import SystemHealth from './pages/SystemHealth.jsx';
import SupportAccess from './pages/SupportAccess.jsx';
import Wizard from './pages/wizard/Wizard.jsx';
import ClinicApp from './clinic/ClinicApp.jsx';
import { portalRoutes } from './portal/PortalApp.jsx';

function RequireAdmin({ children }) {
  const { stage } = useAuth();
  const location = useLocation();
  if (stage === 'loading') return <Loading />;
  if (stage === 'mfa_pending') return <Navigate to="/sign-in/verify" replace />;
  if (stage !== 'active') return <Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

function GuestOnly({ children }) {
  const { stage } = useAuth();
  if (stage === 'loading') return <Loading />;
  if (stage === 'active') return <Navigate to="/" replace />;
  return children;
}

function NotFound() {
  return (
    <div className="page">
      <h1>Page not found</h1>
      <p className="muted mt-8">That address doesn't exist in the admin panel.</p>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      {/* The clinic app (A01, A02): each clinic's own workspace, with its own staff sign-in. */}
      <Route path="/clinic/:slug/*" element={<ClinicApp />} />
      {/* The patient portal (P01–P10): booking, my bookings, profile & family. */}
      {portalRoutes}
      <Route path="/sign-in" element={<GuestOnly><SignIn /></GuestOnly>} />
      <Route path="/sign-in/verify" element={<TwoStep />} />
      <Route path="/forgot-password" element={<GuestOnly><ForgotPassword /></GuestOnly>} />
      <Route path="/reset-password/:token" element={<ResetPassword />} />
      {/* Clinic-facing page (served from the clinic app domain in production). */}
      <Route path="/invite/:token" element={<AcceptInvite />} />

      <Route element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
        <Route index element={<Dashboard />} />
        <Route path="clinics" element={<Clinics />} />
        <Route path="clinics/new" element={<Wizard />} />
        <Route path="clinics/new/:draftId/:step" element={<Wizard />} />
        <Route path="clinics/:id/ready" element={<ClinicReady />} />
        <Route path="clinics/:id" element={<ClinicDetail />} />
        <Route path="plans" element={<Plans />} />
        <Route path="system-health" element={<SystemHealth />} />
        <Route path="support-access" element={<SupportAccess />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
