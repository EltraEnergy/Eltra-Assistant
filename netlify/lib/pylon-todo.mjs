// "Create in Pylon" button on the "Send Pylon proposal to …" to-dos (Will asked for this).
// The dashboard reads the customer's name, address, phone and email from the to-do and sends them here.
// step 'postcode': the to-do's address has no postcode, so look it up from the suburb (Will checks it before creating).
// step 'check': is there already a Pylon project for this customer? step 'create': set one up with the same logic as the
// pylon_create_project tool (uncommitted, so no credits are used; it waits in Pylon under "Awaiting activation"), after
// the person confirmed in the browser. Either way the project id is added to the to-do's note. The to-do is never ticked
// off here: it ticks itself once the proposal has actually gone out.
import { pylon, pylonReady, pylonProject, toolByName } from './tools.mjs';
import { loadTodos, updateTodo } from './todos.mjs';
import { normName } from './jobs.mjs';

// where a project opens in Pylon's web app
export const pylonLink = (id) => 'https://app.getpylon.com/projects/' + encodeURIComponent(id);
const STATES = { vic: 'Victoria', nsw: 'New South Wales', qld: 'Queensland', sa: 'South Australia', wa: 'Western Australia', tas: 'Tasmania', act: 'Australian Capital Territory', nt: 'Northern Territory' };
const s = (v, n) => String(v ?? '').trim().slice(0, n);

function detailsOf(i) {
  const d = {
    customer_name: s(i.customer_name, 80), street: s(i.street, 120), suburb: s(i.suburb, 60), postcode: s(i.postcode, 4),
    state: STATES[s(i.state, 40).toLowerCase()] || s(i.state, 40) || 'Victoria', phone: s(i.phone, 30), email: s(i.email, 120)
  };
  if (!d.customer_name) throw new Error('No customer name on this to-do.');
  if (!/\d+[a-z]?\s+[a-z']{2,}/i.test(d.street) || !d.suburb) throw new Error('Address needed: this to-do doesn’t have a street address with a suburb.');
  if (!/^\d{4}$/.test(d.postcode)) throw new Error('The postcode for ' + d.suburb + ' is missing. Try the button again and type it in.');
  return d;
}

// The postcode for a suburb when the to-do's address has none ("2/60 Mary St Essendon"). Only the suburb and state go out
// (OpenStreetMap's free place search, no key needed), never the customer's name or street. The dashboard shows the
// result for Will to check before anything is created. → '3040', or '' when it couldn't be found.
const PC_CACHE = new Map();
const osm = (path, q) => fetch('https://nominatim.openstreetmap.org/' + path + '?' + new URLSearchParams({ format: 'jsonv2', ...q }), {
  headers: { 'User-Agent': 'dashboard-postcode-lookup/1.0', 'Accept-Language': 'en-AU' }, signal: AbortSignal.timeout(5000)
}).then((r) => (r.ok ? r.json() : null)).catch(() => null);
export async function suburbPostcode(suburb, state) {
  const sub = s(suburb, 60), st = STATES[s(state, 40).toLowerCase()] || s(state, 40) || 'Victoria', key = (sub + '|' + st).toLowerCase();
  if (!/[a-z]{2}/i.test(sub)) return '';
  if (PC_CACHE.has(key)) return PC_CACHE.get(key);
  const same = (a) => a && [a.suburb, a.town, a.village, a.city, a.hamlet, a.locality].some((x) => normName(x || '') === normName(sub));
  const pc = (a) => ((a && /^\d{4}$/.test(String(a.postcode || '').trim())) ? String(a.postcode).trim() : '');
  let found = '';
  const hits = await osm('search', { city: sub, state: st, country: 'Australia', countrycodes: 'au', addressdetails: '1', limit: '3' });
  const hit = (hits || []).find((h) => same(h.address)) || (hits || [])[0];
  if (hit) found = pc(hit.address);
  // suburb boundaries often have no postcode of their own: ask what's at the middle of the suburb instead
  if (!found && hit && hit.lat && hit.lon) {
    const r = await osm('reverse', { lat: hit.lat, lon: hit.lon, zoom: '18', addressdetails: '1' });
    if (r && same(r.address)) found = pc(r.address);
  }
  if (found) PC_CACHE.set(key, found);
  return found;
}
// the same reference pylon_create_project makes, so its own duplicate check lines up with ours
const refOf = (d) => 'ELTRA-' + d.customer_name.replace(/[^A-Za-z]/g, '').slice(0, 10).toUpperCase() + '-' + d.postcode.replace(/\D/g, '');

// an existing Pylon project for this customer: the same reference (archived or awaiting activation included), else a
// project with exactly this customer name or at this street address
async function existing(d) {
  const dupe = await pylon('/solar_projects?filter[reference_number]=' + encodeURIComponent(refOf(d)) + '&filter[is_archived]=any&filter[is_committed]=any').catch(() => ({ data: [] }));
  if (dupe.data && dupe.data.length) return pylonProject(dupe.data[0]);
  const found = (await toolByName('pylon_find_projects').run({ search: d.customer_name })).projects || [];
  const name = normName(d.customer_name), street = normName(d.street);
  return found.find((p) => p.customer && normName(p.customer.name) === name) || found.find((p) => street.length >= 6 && normName(p.address).startsWith(street)) || null;
}
// remember the project on the to-do (once), so the dashboard shows "Open in Pylon" from now on
async function noteIt(todo, id, how) {
  if (new RegExp('Pylon project id:\\s*' + String(id).replace(/[^\w-]/g, '') + '\\b').test(todo.note || '')) return;
  await updateTodo(todo.id, { append_note: 'Pylon project id: ' + id + ' (' + how + ')' });
}

export async function pylonTodo(b) {
  // the address on the to-do has no postcode: look it up from the suburb for Will to check
  if (b.step === 'postcode') return { postcode: await suburbPostcode(b.suburb, b.state) };
  if (!pylonReady()) throw new Error('Pylon isn’t connected yet (PYLON_API_TOKEN isn’t set).');
  const todo = (await loadTodos()).items.find((x) => x.id === b.id);
  if (!todo) throw new Error('That to-do no longer exists');
  const d = detailsOf(b.details || {});
  const found = await existing(d);
  if (found) {
    await noteIt(todo, found.id, 'already in Pylon');
    return { exists: true, project: found, link: pylonLink(found.id) };
  }
  if (b.step !== 'create') return { exists: false, details: d };
  const r = await toolByName('pylon_create_project').run(d);
  const p = r.created ? r.project : r.already_exists;
  await noteIt(todo, p.id, r.created ? 'set up from the dashboard, waiting in Pylon under Awaiting activation' : 'already in Pylon');
  return { exists: !r.created, created: !!r.created, project: p, link: pylonLink(p.id), next_step: r.next_step };
}
