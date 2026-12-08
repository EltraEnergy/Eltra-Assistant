// Pylon webhook events (Will asked for this): proposals sent from Pylon's Send button never show in Gmail Sent, so
// Pylon tells Eltra itself. Every event type is accepted (Will ticks them all in Pylon); only these are used:
//  • proposals.shared     → the first time it was shared is the proposal's sent date (follow-ups count from it)
//  • proposals.viewed     → the first time the customer opened it is kept; every view (once a day) is noted on their
//                           follow-up or "Send Pylon proposal" to-do ("Viewed by customer 8 Dec, 3:33 pm")
//  • web_proposals.signed → no more follow-ups for that customer
//  • events.test_sent     → logged, so the setup can be checked
// Anything else is logged (event type and project id) and otherwise ignored.
// Saved per Pylon project id in one blob ('pylon-events'); the follow-up automation reads it (see automations.mjs).
// Each event's outcome (did) is written to the webhook log by functions/pylon-webhook.mjs (see pylon-log.mjs).
import { store, runAs } from './util.mjs';
import { loadTodos, updateTodo, customerOf } from './todos.mjs';
import { normName } from './jobs.mjs';
import { melbWhen } from './pylon-log.mjs';

const KEY = 'pylon-events';
const USED = { 'proposals.shared': 'sharedAt', 'proposals.viewed': 'viewedAt', 'web_proposals.signed': 'signedAt' };
const okId = (v) => (typeof v === 'string' || typeof v === 'number') && /^[\w-]{1,80}$/.test(String(v)) ? String(v) : '';

export async function loadPylonEvents() {
  const d = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
  return { projects: d.projects || {}, test: d.test || null };
}
// what Pylon knows about one project: { sharedAt, viewedAt, signedAt } (any may be missing)
export const pylonEventsFor = (ev, id) => (ev && ev.projects && ev.projects[id]) || {};

// the event name, wherever this payload keeps it
export function typeOf(b) {
  for (const v of [b.event_type, b.event, b.type, b.topic, b.name, b.data && b.data.event_type, b.data && b.data.event]) {
    if (typeof v === 'string' && /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(v.trim())) return v.trim().toLowerCase();
    if (v && typeof v === 'object' && typeof v.type === 'string') return v.type.trim().toLowerCase();
  }
  return '';
}
// the Pylon project id: a project_id / project / solar_project field (or relationship), or a solar_projects resource
export function projectOf(b) {
  let found = '';
  (function walk(o, depth) {
    if (found || !o || typeof o !== 'object' || depth > 6) return;
    if (o.type === 'solar_projects' && okId(o.id)) { found = okId(o.id); return; }
    for (const [k, v] of Object.entries(o)) {
      if (/^(solar_)?project(_id)?$/i.test(k)) {
        const id = okId(v) || (v && (okId(v.id) || (v.data && okId(v.data.id))));
        if (id) { found = id; return; }
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  })(b, 0);
  return found;
}
// the customer's name and site address, if the payload has them (customer_details / site_address, as in Pylon's API)
function detailsOf(b) {
  let name = '', address = '';
  (function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 6 || (name && address)) return;
    for (const [k, v] of Object.entries(o)) {
      if (!name && /^customer(_details)?$/i.test(k) && v && typeof v.name === 'string') name = v.name;
      if (!name && /^customer_name$/i.test(k) && typeof v === 'string') name = v;
      if (!address && /^site_address$/i.test(k) && v && typeof v === 'object') address = [v.line1, v.line2, v.city, v.state, v.zip].filter((x) => typeof x === 'string' && x).join(', ');
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  })(b, 0);
  return { customer: name.trim().slice(0, 80), address: address.trim().slice(0, 160) };
}
// not in the payload: ask Pylon (quickly; nothing is lost if it doesn't answer)
async function lookUp(id) {
  if (!id || !process.env.PYLON_API_TOKEN) return {};
  try {
    const { pylon, pylonProject } = await import('./tools.mjs');
    const p = pylonProject((await Promise.race([pylon('/solar_projects/' + encodeURIComponent(id)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 4000))])).data);
    return { customer: (p.customer && p.customer.name) || '', address: p.address || '' };
  } catch { return {}; }
}

// when it happened (else now)
function whenOf(b) {
  const a = (b.data && b.data.attributes) || {};
  for (const v of [b.occurred_at, b.created_at, b.timestamp, b.sent_at, b.data && b.data.occurred_at, b.data && b.data.created_at, a.occurred_at, a.shared_at, a.viewed_at, a.signed_at]) {
    const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v || '');
    if (isFinite(t) && t > Date.parse('2020-01-01') && t < Date.now() + 5 * 60000) return new Date(Math.min(t, Date.now())).toISOString();
  }
  return new Date().toISOString();
}

// save the first time of a field for a project (re-checked after writing, in case two events landed together)
async function remember(id, field, at) {
  for (let i = 0; i < 3; i++) {
    const d = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
    d.projects = d.projects || {};
    const p = d.projects[id] = d.projects[id] || {};
    if (p[field] && Date.parse(p[field]) <= Date.parse(at)) return false;   // already have an earlier one
    const first = !p[field];
    p[field] = at;
    // keep it small: forget projects not heard of for 200 days
    for (const [k, v] of Object.entries(d.projects)) { const last = Math.max(...Object.values(v).map((x) => Date.parse(x) || 0)); if (Date.now() - last > 200 * 864e5) delete d.projects[k]; }
    await store().setJSON(KEY, d);
    const back = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
    if (back.projects && back.projects[id] && back.projects[id][field] === at) return first;
  }
  return false;
}
// a line on the customer's open follow-up to-do (to-dos are Will's: run as Will)
const noteFollowUp = (id, line) => runAs('will', async () => {
  const t = (await loadTodos()).items.find((x) => !x.done && x.meta && x.meta.kind === 'followup' && String(x.meta.projectId) === id);
  if (t) await updateTodo(t.id, { append_note: line });
  return !!t;
});
// "Viewed by customer 8 Dec, 3:33 pm" on the customer's follow-up to-do, else their "Send Pylon proposal" to-do
// (open ones first, then one ticked in the last 30 days); at most one line a day per to-do. → what was done
const viewedNote = (id, name, at) => runAs('will', async () => {
  const who = normName(name), idRe = new RegExp('Pylon project id:\\s*' + id.replace(/[^\w-]/g, '') + '\\b');
  const isFollow = (x) => !!(x.meta && x.meta.kind === 'followup'), isSend = (x) => /^send pylon proposal\b/i.test(x.text || '');
  const byId = (x) => String((x.meta && x.meta.projectId) || '') === id || idRe.test(x.note || '');
  const byName = (x) => who.length >= 3 && normName((x.meta && x.meta.customer) || customerOf(x)) === who;
  const score = (x) => (x.done ? 4 : 0) + (isFollow(x) ? 0 : 2) + (byId(x) ? 0 : 1);
  const t = (await loadTodos()).items
    .filter((x) => (isFollow(x) || isSend(x)) && (byId(x) || byName(x)) && (!x.done || Date.now() - (Date.parse(x.doneAt) || 0) < 30 * 864e5))
    .sort((a, b) => score(a) - score(b))[0];
  if (!t) return 'viewed noted (no follow-up or Send proposal to-do found for this customer)';
  const day = melbWhen(at, false).split(',')[0], txt = String(t.text || ''), label = '"' + (txt.length > 60 ? txt.slice(0, 59) + '…' : txt) + '"';
  if ((t.note || '').includes('Viewed by customer ' + day + ',')) return 'viewed noted (already noted today on ' + label + ')';
  await updateTodo(t.id, { append_note: 'Viewed by customer ' + melbWhen(at, false) + '.' });
  return 'viewed noted on the to-do ' + label;
});
const melbDay = (iso) => new Date(iso).toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short' });

// Handle one webhook payload. Never throws: whatever happens, Pylon gets a 200.
// → { ok, used, did, type, projectId, customer, address } (did is what Eltra did, for the webhook log)
export async function handlePylonEvent(b) {
  b = b && typeof b === 'object' ? b : {};
  const type = typeOf(b), id = projectOf(b), who = detailsOf(b);
  const out = (used, did) => ({ ok: true, used, did, type, projectId: id, ...who });
  try {
    if (type === 'events.test_sent') {
      const d = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
      d.test = { at: new Date().toISOString() };
      await store().setJSON(KEY, d);
      console.log('pylon webhook: test event received, setup works');
      return out('test', 'test event noted: the webhook works');
    }
    const field = USED[type];
    if (!field) { console.log('pylon webhook: ignored event', type || '(no type)', 'project', id || '(none)'); return out(false, 'ignored: event type not used'); }
    if (!id) { console.log('pylon webhook:', type, 'had no project id'); return out(false, 'ignored: no Pylon project id in the event'); }
    if (!who.customer) Object.assign(who, Object.fromEntries(Object.entries(await lookUp(id)).filter(([, v]) => v)));
    const at = whenOf(b), first = await remember(id, field, at);
    console.log('pylon webhook:', type, 'project', id, at, first ? '(first)' : '(already known)');
    if (field === 'sharedAt') return out(field, first ? 'proposal sent date recorded (' + melbWhen(at) + '): follow-up clock started' : 'proposal shared again: sent date already recorded, follow-up clock unchanged');
    if (field === 'viewedAt') return out(field, await viewedNote(id, who.customer, at));
    const noted = first && await noteFollowUp(id, 'Signed the proposal in Pylon on ' + melbDay(at) + ': no more follow-ups needed.');
    return out(field, first ? 'signed noted: no more follow-ups' + (noted ? ' (note added to the follow-up to-do)' : '') : 'signed again: already noted');
  } catch (e) {
    console.log('pylon webhook: failed on', type, 'project', id, e.message);
    return out(false, 'error: ' + e.message);
  }
}
