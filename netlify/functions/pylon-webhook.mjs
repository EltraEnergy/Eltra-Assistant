// Pylon webhook destination (Will asked for this). Paste this URL into Pylon (Settings › Webhooks) and tick every event type:
//   https://<site>/.netlify/functions/pylon-webhook?key=<PYLON_WEBHOOK_SECRET>
// The secret can also come in an x-pylon-secret / x-webhook-secret header or as "Authorization: Bearer <secret>".
// Anything without the right secret is turned away. Everything with it gets a quick 200, whatever the event type,
// so Pylon never sees errors, retries or switches the destination off (see lib/pylon-events.mjs for what's used).
// Every request, turned away or not, goes in the webhook log (lib/pylon-log.mjs; never the secret itself).
import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '../lib/util.mjs';
import { handlePylonEvent, loadPylonEvents, typeOf, projectOf, KNOWN_TYPES } from '../lib/pylon-events.mjs';
import { logEntry, addPylonLog, shapeOf } from '../lib/pylon-log.mjs';

const MAX = 256 * 1024;
const same = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
// '' when the secret is right, else why it was turned away (for the log)
function secretProblem(req) {
  const real = String(process.env.PYLON_WEBHOOK_SECRET || '');
  if (real.length < 16) return 'PYLON_WEBHOOK_SECRET isn’t set up in Netlify';   // not set up yet: turn everything away
  const url = new URL(req.url), auth = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const given = [url.searchParams.get('key'), url.searchParams.get('secret'), req.headers.get('x-pylon-secret'), req.headers.get('x-webhook-secret'), auth].filter(Boolean);
  if (!given.length) return 'no secret in the request (check the URL in Pylon ends with ?key=…)';
  return given.some((g) => same(g, real)) ? '' : 'wrong secret (check the URL in Pylon)';
}
async function readBody(req) {
  let raw = '';
  try {
    raw = await req.text();
    if (raw.length > MAX) return { body: {}, raw: raw.slice(0, 1000), bad: 'body too big' };
    return { body: JSON.parse(raw || '{}'), raw };
  } catch { return { body: {}, raw, bad: 'body wasn’t JSON' }; }
}
// no event type Eltra knows: keep the request's shape in the log (key and header names, a short sample; never the secret)
const shapeIf = (type, raw, body, req) => (KNOWN_TYPES.includes(type) ? undefined : shapeOf(raw, body, req.headers, process.env.PYLON_WEBHOOK_SECRET));

export default async (req) => {
  const at = new Date().toISOString(), why = secretProblem(req);
  if (why) {
    // turned away: logged with the event type and project id only (so a wrong URL in Pylon shows up)
    const r = req.method === 'POST' ? await readBody(req) : { body: {} }, first = [].concat(r.body)[0] || {};
    const type = req.method === 'POST' ? typeOf(first, req.headers) : '(' + req.method + ' visit)';
    await addPylonLog([logEntry({ at, type, projectId: req.method === 'POST' ? projectOf(first) : '', secretOk: false, status: 401, did: 'rejected: ' + why, shape: req.method === 'POST' ? shapeIf(type, r.raw, r.body, req) : undefined })]);
    return json(401, { error: 'Not allowed' });
  }
  // with the secret, a plain visit shows whether Pylon's test event has arrived
  if (req.method !== 'POST') {
    const ev = await loadPylonEvents().catch(() => ({}));
    await addPylonLog([logEntry({ at, type: '(' + req.method + ' visit)', secretOk: true, status: 200, did: 'status check: ' + (ev.test ? 'test event received ' + ev.test.at : 'no test event yet') })]);
    return json(200, { ok: true, test_received: ev.test ? ev.test.at : null });
  }
  const { body, raw, bad } = await readBody(req);
  if (bad) {
    console.log('pylon webhook:', bad);
    await addPylonLog([logEntry({ at, type: typeOf({}, req.headers), secretOk: true, status: 200, did: 'error: ' + bad, shape: shapeOf(raw, body, req.headers, process.env.PYLON_WEBHOOK_SECRET) })]);
    return json(200, { ok: true });
  }
  const log = [];
  for (const one of (Array.isArray(body) ? body : [body]).slice(0, 20)) {
    const r = await handlePylonEvent(one, req.headers);   // never throws
    log.push(logEntry({ at, type: r.type, projectId: r.projectId, reference: r.reference, customer: r.customer, address: r.address, secretOk: true, status: 200, did: r.did, shape: shapeIf(r.type, Array.isArray(body) ? JSON.stringify(one) : raw, one, req) }));
  }
  await addPylonLog(log);
  return json(200, { ok: true });
};
