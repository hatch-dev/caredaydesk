// The loading screen: a card in the middle of the window while a page loads. What is behind it can't be clicked or
// reached with the keyboard. One for the whole app, so loads that follow each other (sign-in, then the page) share it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import logoMark from '../assets/logo-mark.svg';

const SHOW_AFTER_MS = 250;
const STAY_MS = 600; // once shown, at least this long
const LINGER_MS = 120; // in case the next load starts right after
const FADE_MS = 280; // as in styles.css
const SLOW_MS = 10_000;

let open = 0; // how many parts of the page are loading
let back = null; // what had the focus before
let tell = () => {};

/** Blocks the page behind at once. The returned function lets go again, before the new content takes the focus. */
function hold() {
  if (document.activeElement && document.activeElement !== document.body) back = document.activeElement;
  open += 1;
  document.getElementById('root').inert = true;
  tell(open);
  return () => {
    open -= 1;
    if (!open) document.getElementById('root').inert = false;
    tell(open);
  };
}

/** In a page: shows the loading screen for as long as it is there. */
export function PageLoading() {
  useLayoutEffect(hold, []);
  return null;
}

/**
 * Once, beside the app (main.jsx). It never flashes: a quick load doesn't show it, once shown it stays for a moment, and
 * it fades out. A load that starts meanwhile keeps the same card, still moving.
 */
export default function LoadingScreenHost() {
  const [count, setCount] = useState(open);
  const [phase, setPhase] = useState('off'); // off, on, or leaving (fading out)
  const [slow, setSlow] = useState(false);
  const shownAt = useRef(0);
  const busy = count > 0;
  useLayoutEffect(() => {
    tell = setCount;
    setCount(open);
    return () => { tell = () => {}; };
  }, []);
  useEffect(() => {
    if (!busy) {
      // The focus goes back where it was, unless the new content has taken it.
      if (back?.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
      back = null;
      return undefined;
    }
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => { clearTimeout(t); setSlow(false); };
  }, [busy]);
  useEffect(() => {
    let t;
    if (busy && phase === 'off') t = setTimeout(() => { shownAt.current = Date.now(); setPhase('on'); }, SHOW_AFTER_MS);
    else if (busy && phase === 'leaving') setPhase('on');
    else if (!busy && phase === 'on') t = setTimeout(() => setPhase('leaving'), Math.max(LINGER_MS, shownAt.current + STAY_MS - Date.now()));
    else if (!busy && phase === 'leaving') t = setTimeout(() => setPhase('off'), FADE_MS);
    return () => clearTimeout(t);
  }, [busy, phase]);
  return phase !== 'off' && createPortal(
    <div className={`loading-screen ${phase}`}>
      <div className="loading-card" role="status">
        <span className="loading-mark" aria-hidden="true"><img src={logoMark} alt="" /></span>
        <b>Loading<span className="loading-dots" aria-hidden="true"><i /><i /><i /></span></b>
        {slow && <span className="loading-slow">Still loading. Your connection may be slow.</span>}
      </div>
    </div>,
    document.body,
  );
}
