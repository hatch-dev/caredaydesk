// The browser tab's title: the page, then whose it is ("Calendar · Sunrise Dental · CareDayDesk"). Never a patient's
// name: titles stay in the browser history of shared front-desk computers.
import { useEffect } from 'react';

export function useTitle(...parts) {
  const title = [...parts.filter((p) => typeof p === 'string' && p), 'CareDayDesk'].join(' · ');
  useEffect(() => {
    document.title = title;
  }, [title]);
}
