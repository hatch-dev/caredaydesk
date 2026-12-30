// The loading screen: a card in the middle of the window while a page loads. What is behind it can't be clicked or
// reached with the keyboard. One for the whole app, so loads that follow each other (sign-in, then the page) don't flicker.
import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import logoMark from '../assets/logo-mark.svg';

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

/** Once, beside the app (main.jsx). */
export default function LoadingScreenHost() {
  const [count, setCount] = useState(open);
  const [slow, setSlow] = useState(false);
  const on = count > 0;
  useLayoutEffect(() => {
    tell = setCount;
    setCount(open);
    return () => { tell = () => {}; };
  }, []);
  useEffect(() => {
    if (!on) {
      // The focus goes back where it was, unless the new content has taken it.
      if (back?.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
      back = null;
      return undefined;
    }
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => { clearTimeout(t); setSlow(false); };
  }, [on]);
  return on && createPortal(
    <div className="loading-screen">
      <div className="loading-card" role="status">
        <span className="loading-mark" aria-hidden="true"><img src={logoMark} alt="" /></span>
        <b>Loading…</b>
        {slow && <span>Still loading. Your connection may be slow.</span>}
      </div>
    </div>,
    document.body,
  );
}
