// The clinic app's state: which clinic (from /clinic/:slug), who is signed in, and an API helper for that clinic.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';

const ClinicContext = createContext(null);

export function ClinicProvider({ slug, children }) {
  const [info, setInfo] = useState({ state: 'loading' }); // loading | ready | missing | error
  const [session, setSession] = useState({ stage: 'loading' }); // loading | none | mfa_pending | mfa_setup | active
  const [notice, setNotice] = useState(null);

  const signedOut = useCallback((message) => {
    setNotice(message ?? null);
    // `was`: whose page is left open, so the next person to sign in here isn't sent to it.
    setSession((s) => ({ stage: 'none', was: s.user?.id ?? s.was }));
  }, []);

  /** API calls for this clinic. A 401 outside sign-in means the session ended: back to the sign-in page. */
  const capi = useCallback(
    async (path, opts) => {
      try {
        return await api(`/clinic/${slug}${path}`, opts);
      } catch (err) {
        if (err.status === 401 && !path.startsWith('/auth/')) {
          signedOut(err.code === 'SESSION_EXPIRED' ? err.message : 'Sign in to continue.');
        }
        throw err;
      }
    },
    [slug, signedOut],
  );

  const refresh = useCallback(async () => {
    try {
      const s = await api(`/clinic/${slug}/auth/session`);
      if (s.expired) setNotice(`You were signed out after ${s.idleMinutes ?? 30} minutes idle. Sign in again.`);
      setSession(s);
      return s;
    } catch {
      setSession({ stage: 'none' });
      return { stage: 'none' };
    }
  }, [slug]);

  useEffect(() => {
    let live = true;
    setInfo({ state: 'loading' });
    api(`/clinic/${slug}/info`).then(
      (r) => live && setInfo({ state: 'ready', clinic: r.clinic }),
      (err) => live && setInfo({ state: err.status === 404 ? 'missing' : 'error', error: err }),
    );
    refresh();
    return () => {
      live = false;
    };
  }, [slug, refresh]);

  const signOut = useCallback(
    async (message) => {
      await api(`/clinic/${slug}/auth/logout`, { method: 'POST' }).catch(() => {});
      signedOut(message);
    },
    [slug, signedOut],
  );

  const value = useMemo(
    () => ({
      slug,
      info,
      ...session,
      notice,
      setNotice,
      api: capi,
      refresh,
      signOut,
      setSignedIn: (user) => setSession({ stage: 'active', user }),
      /** After the clinic profile is saved: the new name or logo in the sidebar and sign-in pages. */
      updateInfo: (changes) => setInfo((i) => (i.clinic ? { ...i, clinic: { ...i.clinic, ...changes } } : i)),
      /** An address inside this clinic's app: to('setup/rooms') → /clinic/<slug>/setup/rooms */
      to: (path = '') => `/clinic/${slug}${path ? `/${path}` : ''}`,
      /** Where someone goes after signing in: the page they had open or asked for, but not one another person left. */
      after: (state, user) => (state?.from && (!state.by || state.by === user?.id) ? state.from : `/clinic/${slug}`),
    }),
    [slug, info, session, notice, capi, refresh, signOut],
  );
  return <ClinicContext.Provider value={value}>{children}</ClinicContext.Provider>;
}

export const useClinic = () => useContext(ClinicContext);

/** Loads data from this clinic's API; reload() fetches it again. */
/** GET `path` with loading and error state; a null path loads nothing. */
export function useClinicData(path) {
  const { api: capi } = useClinic();
  const [state, setState] = useState({ data: null, error: null });
  // Only the latest request counts: an older one (e.g. the previous day, clicked past quickly) answering last is ignored.
  const seq = useRef(0);
  const load = useCallback((opts) => {
    if (!path) return Promise.resolve(); // nothing to load (yet)
    const n = ++seq.current;
    setState((s) => ({ ...s, error: null }));
    return capi(path, { background: opts?.background === true }).then(
      (data) => n === seq.current && setState({ data, error: null }),
      (error) => n === seq.current && setState({ data: null, error }),
    );
  }, [capi, path]);
  useEffect(() => {
    load();
  }, [load]);
  return { ...state, reload: load, setData: (data) => setState({ data, error: null }) };
}
