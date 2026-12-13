// Pylon signed → GoHighLevel opportunity (Will asked for this, so the GoHighLevel welcome email can go out by itself).
// When a proposal is signed in Pylon (web_proposals.signed, see pylon-events.mjs), after the other signed steps:
//  • find the customer's GoHighLevel contact by email, then phone; else create it (first and last name from Pylon)
//  • if they already have an open opportunity in the Installations pipeline, update that one; else create one in the
//    "New Customer" stage (the pipeline's first stage if there's no stage by that name)
//  • Value = the signed design's price incl GST; Address = the Pylon site address in one line (street, suburb, state,
//    postcode); Features = a short system description ("6.6 kW solar + 10 kWh battery (Sigenergy)"). The welcome email
//    uses {{opportunity.features}} and {{opportunity.address}}; it says 10% deposit itself, so there's no Deposit field.
// A second signed event finds the open opportunity and only fills it in again, so there's never a duplicate.
// If GoHighLevel fails, or the address, price or system is missing, Will gets a to-do to check it (one per project).
// → a short line for the webhook log. Never throws.
import { runAs } from './util.mjs';
import { loadTodos, addTodo, updateTodo } from './todos.mjs';
import {
  ghlReady, ghlMissing, ghl, ghlPipelines, ghlPick, ghlFindContact, ghlOpps, ghlMoney, ghlAud, ghlOppFieldsBody, ghlUpdateOpp,
  pylonReady, pylon, pylonProject, pylonDesign, DESIGN_FIELDS
} from './tools.mjs';
import { auMobile } from './sms.mjs';

const STAGE = 'New Customer', TODO_SECTION = 'Admin', LIMIT = 6500;   // Pylon must get its 200 before the function times out
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const short = (v, n = 120) => { const t = String(v || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const num = (v) => { const n = +v; return isFinite(n) && n > 0 ? n : 0; };
const tidy = (n, dp) => String(Math.round(n * 10 ** dp) / 10 ** dp);

// "6.6 kW solar + 10 kWh battery (Sigenergy)": panel kW, battery kWh when there's one, and the inverter brand
export function featuresOf(d) {
  if (!d) return '';
  const kw = num(d.solar_kw), kwh = num(d.battery_kwh);
  const inv = String((d.inverters || [])[0] || '').replace(/^\d+\s*×\s*/, '').trim().split(/\s+/)[0] || '';
  const brand = /^[a-z][\w&-]{1,30}$/i.test(inv) ? inv : '';
  const parts = [kw ? tidy(kw, 2) + ' kW solar' : '', kwh ? tidy(kwh, 1) + ' kWh battery' : ''].filter(Boolean);
  return parts.length ? parts.join(' + ') + (brand ? ' (' + brand + ')' : '') : '';
}
// the site address in one line: street, suburb, state, postcode
const addressOf = (a) => (a ? [[a.line1, a.line2].map(str).filter(Boolean).join(' '), str(a.city), str(a.state), str(a.zip)].filter(Boolean).join(', ') : '');
const namesOf = (c) => {
  const first = str(c.first_name || c.firstName), last = str(c.last_name || c.lastName);
  const full = str(c.name) || [first, last].filter(Boolean).join(' ');
  const parts = full.split(/\s+/).filter(Boolean);
  return { full, first: first || parts[0] || '', last: last || parts.slice(1).join(' ') };
};

// Everything from Pylon: the customer, address, signed design price and system
async function fromPylon(id) {
  const raw = (await pylon('/solar_projects/' + encodeURIComponent(id))).data;
  const p = pylonProject(raw), a = raw.attributes || {}, c = a.customer_details || {};
  const designId = p.signed_design_id || p.primary_design_id;
  const d = designId ? pylonDesign((await pylon('/solar_designs/' + encodeURIComponent(designId) + '?fields[solar_designs]=' + DESIGN_FIELDS)).data) : null;
  return { names: namesOf(c), email: str(c.email), phone: str(c.phone), address: addressOf(a.site_address), value: d ? ghlMoney(d.total) : null, features: featuresOf(d), reference: p.reference || '' };
}

async function toGhl(x) {
  const pipe = ghlPick(await ghlPipelines(), 'Installation', 'pipeline');
  if (!pipe.stages.length) throw new Error('the "' + pipe.name + '" pipeline has no stages');
  let stage; try { stage = ghlPick(pipe.stages, STAGE, 'stage'); } catch { stage = pipe.stages[0]; }
  if (!x.email && !x.phone) throw new Error('no email or phone for the customer in Pylon, so their GoHighLevel contact couldn’t be found or made');
  let contact = await ghlFindContact({ email: x.email, phone: x.phone }), newContact = false;
  if (!contact) {
    const body = { locationId: process.env.GHL_LOCATION_ID, firstName: x.names.first || undefined, lastName: x.names.last || undefined, name: x.names.full || undefined,
      email: x.email || undefined, phone: x.phone ? (auMobile(x.phone) || x.phone) : undefined, source: 'Eltra (Pylon signed)' };
    const c = await ghl('/contacts/', { method: 'POST', body: JSON.stringify(body) });
    contact = c.contact || c; newContact = true;
    if (!contact || !contact.id) throw new Error('GoHighLevel didn’t return the new contact');
  }
  const open = (await ghlOpps({ contact_id: contact.id, pipeline_id: pipe.id, status: 'open', limit: 20 })).filter((o) => o.contact_id === contact.id && o.pipeline_id === pipe.id);
  if (open.length) {
    const r = await ghlUpdateOpp(open[0].id, { value: x.value, features: x.features, address: x.address });
    return { how: 'updated the open opportunity in ' + pipe.name + ' › ' + (open[0].stage || '?') + (open.length > 1 ? ' (contact has ' + open.length + ' open ones; updated the newest)' : ''), r };
  }
  const fields = await ghlOppFieldsBody({ features: x.features, address: x.address });
  const body = { locationId: process.env.GHL_LOCATION_ID, pipelineId: pipe.id, pipelineStageId: stage.id, name: x.names.full || x.email || x.phone, status: 'open', contactId: contact.id,
    ...(x.value ? { monetaryValue: x.value } : {}), ...(fields.customFields.length ? { customFields: fields.customFields } : {}) };
  const d = await ghl('/opportunities/', { method: 'POST', body: JSON.stringify(body) });
  const o = d && (d.opportunity || d);
  return { how: 'created the opportunity in ' + pipe.name + ' › ' + stage.name + (stage.name.toLowerCase() !== STAGE.toLowerCase() ? ' (no "' + STAGE + '" stage)' : '') + (newContact ? ', new contact' : ''),
    r: { opportunity_id: o && o.id, not_set: fields.missing.length ? fields.missing.join(' and ') + ': no such opportunity field in GoHighLevel yet' : '', note: fields.note } };
}

// a to-do for Will to check the opportunity: one open one per Pylon project (a later problem is added to its note)
const todoForWill = (id, who, problems) => runAs('will', async () => {
  const line = 'GoHighLevel (Pylon signed ' + new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short' }) + '): ' + problems.join('; ') + '.';
  const t = (await loadTodos()).items.find((x) => !x.done && x.meta && x.meta.kind === 'ghl-signed' && String(x.meta.projectId) === id);
  if (t) { await updateTodo(t.id, { append_note: line }); return 'noted on the open to-do for Will'; }
  await addTodo({ owner: 'will', section: TODO_SECTION, text: 'Check the GoHighLevel opportunity for ' + (who || 'Pylon project ' + id) + ' (welcome email may not go)', due: new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Melbourne' }),
    ref: (who || id) + ' · auto', meta: { kind: 'ghl-signed', projectId: id, customer: who || '' },
    note: line + '\nThe welcome email only goes when the opportunity has Value, Address and Features. Fill them in (ask Eltra to use ghl_update_opportunity), then send the welcome email by hand if it didn’t go.\nPylon project id: ' + id });
  return 'to-do added for Will';
});

export async function ghlOnSigned(id, who = {}) {
  const problems = [];
  let x = null, said = '';
  try {
    if (!ghlReady()) throw new Error(ghlMissing());
    if (!pylonReady()) throw new Error('Pylon isn’t connected (PYLON_API_TOKEN), so the signed price and system couldn’t be read');
    let timer;
    const run = (async () => {
      x = await fromPylon(id);
      if (!x.names.full) x.names = { ...x.names, ...namesOf({ name: who.customer }) };
      if (!x.address) x.address = str(who.address);
      return toGhl(x);
    })();
    run.catch(() => {});   // if it's too slow, a late failure mustn't crash the function
    const slow = new Promise((_, no) => { timer = setTimeout(() => no(new Error('GoHighLevel/Pylon took too long; it may or may not have gone through, so check GoHighLevel')), LIMIT); });
    const { how, r } = await Promise.race([run, slow]).finally(() => clearTimeout(timer));
    said = how + ': value ' + (x.value ? ghlAud(x.value) : 'missing') + ', address ' + (x.address ? '"' + short(x.address, 80) + '"' : 'missing') + ', features ' + (x.features ? '"' + x.features + '"' : 'missing');
    if (r.not_set) problems.push(r.not_set);
    if (r.note) said += ' (' + r.note + ')';
  } catch (e) {
    problems.push('the GoHighLevel step failed: ' + short(e.message, 200));
    said = 'GoHighLevel opportunity not done: ' + short(e.message, 160);
  }
  if (x) {
    const miss = [!x.address && 'address', !x.value && 'price', !x.features && 'system'].filter(Boolean);
    if (miss.length) problems.push('missing in Pylon: ' + miss.join(', '));
  }
  if (problems.length) said += '; ' + await todoForWill(id, (x && x.names.full) || who.customer, problems).catch((e) => 'to-do for Will not added (' + e.message + ')');
  return said;
}
