// Pylon webhook destination (Will asked for this). Paste this URL into Pylon (Settings › Webhooks) and tick every event type:
//   https://<site>/.netlify/functions/pylon-webhook?key=<PYLON_WEBHOOK_SECRET>
// The secret can also come in an x-pylon-secret / x-webhook-secret header or as "Authorization: Bearer <secret>".
// Anything without the right secret is turned away. Everything with it gets a quick 200, whatever the event type,
// so Pylon never sees errors, retries or switches the destination off (see lib/pylon-events.mjs for what's used).
import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '../lib/util.mjs';
import { handlePylonEvent, loadPylonEvents } from '../lib/pylon-events.mjs';

const MAX = 256 * 1024;
const same = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
function secretOk(req) {
  const real = String(process.env.PYLON_WEBHOOK_SECRET || '');
  if (real.length < 16) return false;   // not set up yet: turn everything away
  const url = new URL(req.url), auth = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const given = [url.searchParams.get('key'), url.searchParams.get('secret'), req.headers.get('x-pylon-secret'), req.headers.get('x-webhook-secret'), auth].filter(Boolean);
  return given.some((g) => same(g, real));
}

export default async (req) => {
  if (!secretOk(req)) return json(401, { error: 'Not allowed' });
  // with the secret, a plain visit shows whether Pylon's test event has arrived
  if (req.method !== 'POST') { const ev = await loadPylonEvents().catch(() => ({})); return json(200, { ok: true, test_received: ev.test ? ev.test.at : null }); }
  let body = {};
  try {
    const raw = await req.text();
    body = raw.length > MAX ? {} : JSON.parse(raw || '{}');
  } catch { console.log('pylon webhook: body wasn’t JSON'); }
  for (const one of (Array.isArray(body) ? body : [body]).slice(0, 20)) await handlePylonEvent(one);   // never throws
  return json(200, { ok: true });
};
