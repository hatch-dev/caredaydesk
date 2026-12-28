// The platform admin: sign-in, clinics, plans, system health, the support access log and the audit log.
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { AuthProvider, useAuth } from './auth.jsx';
import { Loading, MessagePage } from './components/ui.jsx';
import AdminLayout from './components/AdminLayout.jsx';
import SignIn from './pages/SignIn.jsx';
import TwoStep from './pages/TwoStep.jsx';
import ForgotPassword from './pages/ForgotPassword.jsx';
import ResetPassword from './pages/ResetPassword.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Clinics from './pages/Clinics.jsx';
import ClinicDetail from './pages/ClinicDetail.jsx';
import ClinicReady from './pages/ClinicReady.jsx';
import Plans from './pages/Plans.jsx';
import SystemHealth from './pages/SystemHealth.jsx';
import SupportAccess from './pages/SupportAccess.jsx';
import AuditLog from './pages/AuditLog.jsx';
import Wizard from './pages/wizard/Wizard.jsx';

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

export default function AdminApp() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/sign-in" element={<GuestOnly><SignIn /></GuestOnly>} />
        <Route path="/sign-in/verify" element={<TwoStep />} />
        <Route path="/forgot-password" element={<GuestOnly><ForgotPassword /></GuestOnly>} />
        <Route path="/reset-password/:token" element={<ResetPassword />} />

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
          <Route path="audit-log" element={<AuditLog />} />
          <Route path="*" element={(
            <MessagePage icon="search" title="Page not found" action={<Link to="/" className="btn primary">Go to the dashboard</Link>}>
              That address doesn’t exist in the admin panel.
            </MessagePage>
          )} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
