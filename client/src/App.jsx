// Three panels in one app, each downloaded only when opened: the clinic app (/clinic/<slug>), the patient portal
// (/book, /my, /register, /pay) and the platform admin (everything else).
import { lazy, Suspense } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import CrashScreen from './components/CrashScreen.jsx';
import { Loading } from './components/ui.jsx';

const AdminApp = lazy(() => import('./AdminApp.jsx'));
const ClinicApp = lazy(() => import('./clinic/ClinicApp.jsx'));
const PortalApp = lazy(() => import('./portal/PortalApp.jsx'));
const QueueScreen = lazy(() => import('./pages/QueueScreen.jsx'));
const AcceptInvite = lazy(() => import('./pages/AcceptInvite.jsx'));

const PORTAL = /^\/(book|my|register|pay)(\/|$)/i;

export default function App() {
  const { pathname } = useLocation();
  return (
    <CrashScreen at={pathname}>
      <Suspense fallback={<Loading />}>
      {PORTAL.test(pathname) ? <PortalApp /> : (
        <Routes>
          <Route path="/clinic/:slug/*" element={<ClinicApp />} />
          {/* Clinic-facing page (served from the clinic app domain in production). */}
          <Route path="/invite/:token" element={<AcceptInvite />} />
          {/* The waiting-room TV: queue numbers only, by a secret link. */}
          <Route path="/queue/:slug/:key/:practitionerId?" element={<QueueScreen />} />
          <Route path="*" element={<AdminApp />} />
        </Routes>
      )}
      </Suspense>
    </CrashScreen>
  );
}
