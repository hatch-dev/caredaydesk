// The top bar holds the live connection; the Notifications page, when open, refreshes with it.
const listeners = new Set();
export const notesChanged = () => { for (const fn of listeners) fn(); };
export function onNotesChanged(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
