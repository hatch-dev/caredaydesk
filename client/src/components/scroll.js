// Small scrolling helpers shared by the panels.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/** A newly opened page starts at its top. Back and forward keep the position the browser restores. */
export function useScrollTopOnOpen() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const last = useRef(pathname);
  useLayoutEffect(() => {
    if (last.current === pathname) return;
    last.current = pathname;
    if (type !== 'POP') window.scrollTo({ top: 0, behavior: 'instant' });
  }, [pathname, type]);
}

/**
 * For a menu or tab row that can scroll: marks the edges with more behind them (data-more="start end", which the
 * stylesheet fades) and keeps the active item (`selector`) in view when `dep` changes.
 */
export function useScrollCue(selector, dep) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      const across = el.scrollWidth > el.clientWidth + 1;
      const [pos, size, view] = across ? [el.scrollLeft, el.scrollWidth, el.clientWidth] : [el.scrollTop, el.scrollHeight, el.clientHeight];
      el.dataset.more = [pos > 2 && 'start', pos + view < size - 2 && 'end'].filter(Boolean).join(' ');
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    [...el.children].forEach((c) => ro.observe(c));
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);
  useEffect(() => {
    const el = ref.current;
    const item = selector && el?.querySelector(selector);
    if (!item) return;
    // Moves only this menu, never the page.
    const box = el.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.top < box.top + 24 || at.bottom > box.bottom - 24) el.scrollTop += at.top - box.top - (box.height - at.height) / 2;
    if (at.left < box.left || at.right > box.right) el.scrollLeft += at.left - box.left - (box.width - at.width) / 2;
  }, [selector, dep]);
  return ref;
}
