// Live updates: one open connection per browser to a stream of "your list changed" signals, shared between its tabs.
// The signal says nothing else; each tab then loads its list the normal way. If the connection can't be kept, the
// pages' own refresh every minute still brings the news.
import { BASE } from './api.js';

const wait = (ms, signal) => new Promise((done) => {
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
});

/** Reads the stream until it ends. Returns false when it is no use trying again (signed out). */
async function read(path, signal, onEvent) {
  const res = await fetch(`${BASE}/api${path}`, { headers: { Accept: 'text/event-stream', 'X-Requested-With': 'caredaydesk', 'X-Background': '1' }, credentials: 'same-origin', cache: 'no-store', signal });
  if ([401, 403, 404].includes(res.status)) return false;
  if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return true;
    text += value;
    const parts = text.split('\n\n');
    text = parts.pop();
    for (const p of parts) {
      const name = /^event: (\w+)/m.exec(p)?.[1];
      if (name) onEvent(name);
    }
  }
}

async function keepOpen(path, signal, onSignal) {
  let pause = 2000;
  while (!signal.aborted) {
    try {
      // 'ready' too: something may have come while there was no connection.
      const again = await read(path, signal, () => { pause = 2000; onSignal(); });
      if (!again) { onSignal(); return; }
    } catch {
      if (signal.aborted) return;
    }
    await wait(pause + Math.random() * 1000, signal);
    pause = Math.min(pause * 2, 60_000);
  }
}

/** Calls `onSignal` whenever the list at `path` changed. Returns a function that stops it. */
export function listen(path, onSignal) {
  const stop = new AbortController();
  // Several at once (a day closed, a list marked read) are one refresh.
  let soon = null;
  const tell = () => { soon ??= setTimeout(() => { soon = null; if (!stop.signal.aborted) onSignal(); }, 250); };
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(`cdd-live:${path}`) : null;
  if (channel) channel.onmessage = tell;
  const all = () => { if (stop.signal.aborted) return; channel?.postMessage(1); tell(); };
  if (channel && navigator.locks) {
    // One tab holds the connection; when it closes, the next one takes over.
    navigator.locks.request(`cdd-live:${path}`, { signal: stop.signal }, () => keepOpen(path, stop.signal, all)).catch(() => {});
  } else keepOpen(path, stop.signal, all);
  return () => { stop.abort(); channel?.close(); };
}
