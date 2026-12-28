// Live updates to open screens (Server-Sent Events). PostgreSQL signals whose list changed when a notification is
// saved or read (migration 056); every server process listens and tells that person's open screens, which then load
// their list the normal way. The stream itself never carries what a notification says.
import pg from 'pg';
import { config } from '../config.js';

const BEAT = config.liveBeatMs; // under the 60 seconds after which a proxy closes a silent connection
const MAX_PER_PERSON = 8;
const streams = new Map(); // 'staff:<id>' | 'patient:<id>' → Set of open streams

const tellAll = () => { for (const set of streams.values()) for (const s of set) s.send('change'); };

/**
 * Keeps the request open as a stream for `key`. `stillIn` is asked at every beat whether the session is still valid
 * (it must not count as activity); when it isn't, the stream ends.
 */
export function openStream(req, res, key, stillIn) {
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const set = streams.get(key) ?? streams.set(key, new Set()).get(key);
  const stream = {
    send: (event) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: 1\n\n`); },
    end: () => { clearInterval(timer); set.delete(stream); if (!set.size && streams.get(key) === set) streams.delete(key); if (!res.writableEnded) res.end(); },
  };
  const timer = setInterval(async () => {
    try {
      if (await stillIn()) { if (!res.writableEnded) res.write(': beat\n\n'); return; }
      stream.send('ended');
    } catch (err) {
      console.error('[live] session check failed:', err.message);
    }
    stream.end();
  }, BEAT);
  timer.unref();
  set.add(stream);
  // More screens than anyone uses: the oldest makes room.
  if (set.size > MAX_PER_PERSON) set.values().next().value.end();
  req.on('close', stream.end);
  res.on('error', stream.end);
  stream.send('ready');
}

let listener = null;
let stopped = false;
async function listen(wait = 1000) {
  if (stopped) return;
  const client = new pg.Client({ connectionString: config.databaseUrl, keepAlive: true });
  let over = false;
  const again = (err) => {
    if (over) return;
    over = true;
    listener = null;
    client.removeAllListeners('notification');
    client.end().catch(() => {});
    if (stopped) return;
    console.error(`[live] database listener lost (${err?.message ?? 'closed'}); trying again`);
    setTimeout(() => listen(Math.min(wait * 2, 30_000)), wait).unref();
  };
  client.on('error', again);
  client.on('end', () => again());
  client.on('notification', (m) => { for (const s of streams.get(m.payload) ?? []) s.send('change'); });
  try {
    await client.connect();
    await client.query('LISTEN caredaydesk_live');
    listener = client;
    wait = 1000;
    tellAll(); // whatever was signalled while nobody listened
  } catch (err) {
    again(err);
  }
}
export const startLive = () => { stopped = false; return listen(); };
export function stopLive() {
  stopped = true;
  for (const set of [...streams.values()]) for (const s of [...set]) s.end();
  return listener?.end().catch(() => {});
}
