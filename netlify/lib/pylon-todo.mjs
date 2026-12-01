// "Create in Pylon" button on the "Send Pylon proposal to …" to-dos (Will asked for this).
// The dashboard reads the customer's name, address, phone and email from the to-do and sends them here.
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
  if (!/\d+[a-z]?\s+[a-z']{2,}/i.test(d.street) || !d.suburb || !/^\d{4}$/.test(d.postcode)) throw new Error('Address needed: this to-do doesn’t have a full street address (street, suburb and postcode).');
  return d;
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
