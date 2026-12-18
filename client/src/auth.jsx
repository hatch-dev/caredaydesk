import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onUnauthorized } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // stage: loading | none | mfa_pending | active
  const [state, setState] = useState({ stage: 'loading' });
  const [notice, setNotice] = useState(null);

  const refresh = useCallback(async () => {
    try {
      const s = await api('/auth/session');
      if (s.expired) setNotice('Your session ended after 15 minutes idle. Sign in again.');
      setState(s);
      return s;
    } catch {
      setState({ stage: 'none' });
      return { stage: 'none' };
    }
  }, []);

  useEffect(() => {
    refresh();
    onUnauthorized((err) => {
      // Several requests can fail together: the first gets SESSION_EXPIRED (and the server deletes the session),
      // the rest get UNAUTHENTICATED. Keep the more specific idle message whichever response arrives last.
      setNotice((prev) => (err.code === 'SESSION_EXPIRED' ? err.message : prev || 'Sign in to continue.'));
      setState({ stage: 'none' });
    });
  }, [refresh]);

  const signOut = useCallback(async (message) => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setNotice(message ?? null);
    setState({ stage: 'none' });
  }, []);

  const value = useMemo(
    () => ({ ...state, notice, setNotice, refresh, signOut, setSignedIn: (admin) => setState({ stage: 'active', admin }) }),
    [state, notice, refresh, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
