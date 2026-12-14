// To-do lists by section (Grid & Compliance, Quoting, Order stock, …), shared by the dashboard and Eltra.
import { store, currentUser, USERS } from './util.mjs';
import crypto from 'node:crypto';

const KEY = 'todos';
const DEFAULT_SECTIONS = ['DNSP', 'Quoting', 'Order stock', 'Install dates', 'Accounts', 'Socials', 'Admin'];
const ETHAN_SECTIONS = ['Install dates', 'Accounts', 'Socials'];
// DNSP was split into these sub-sections (Will asked for this); only used by the old one-off split below
const DNSP_SUBS = ['DNSP - Pre approval', 'DNSP - Grid connection', 'DNSP - Solar Vic', 'DNSP - Retailer request'];
// The DNSP sections are now "Grid & Compliance" (Will asked for this: STCs and CES aren't strictly DNSP jobs).
// Its sub-sections are always shown together in this order, the order the jobs happen.
export const GC = 'Grid & Compliance';
export const STC_SECTION = GC + ' - STCs';
const GC_ORDER = [GC + ' - Solar Vic', GC + ' - Pre approval', GC + ' - CES', STC_SECTION, GC + ' - Grid connection', GC + ' - Retailer request'];
const GC_RE = /^grid\s*&\s*compliance\b/i;
// old names still work: "DNSP" → "Grid & Compliance", "DNSP - CES" → "Grid & Compliance - CES" (any case or dash)
export function sectionAlias(name) {
  const n = String(name ?? '').trim(), m = n.match(/^dnsp\s*(?:[-–—:]\s*(.+))?$/i);
  return m ? GC + (m[1] ? ' - ' + m[1].trim() : '') : n;
}
// Will asked for this: every proposal follow-up sits in its own sub-section under Quoting
export const FOLLOW_SECTION = 'Quoting - Follow ups';
const FOLLOW_TEXT = /^\s*(first check-?in|second follow-?up|last follow-?up|follow[\s-]?up\b)/i;
const isFollowUp = (text, meta) => FOLLOW_TEXT.test(text || '') || !!(meta && meta.kind === 'followup');
// "Follow ups" (any case or dash) is another name for it; so is plain "Quoting" when the to-do is a follow-up
function followSection(section, text, meta) {
  const k = keyOf(sectionAlias(section));
  return /^followups?$/.test(k) || (k === 'quoting' && isFollowUp(text, meta)) ? FOLLOW_SECTION : section;
}
// make sure the Follow ups sub-section exists, straight after Quoting and its other sub-sections
function ensureFollowSection(sections) {
  if (sections.some((s) => keyOf(s) === keyOf(FOLLOW_SECTION))) return;
  let at = -1; sections.forEach((s, i) => { if (keyOf(s.split(/\s+-\s+/)[0]) === 'quoting') at = i; });
  if (at < 0) sections.push(FOLLOW_SECTION); else sections.splice(at + 1, 0, FOLLOW_SECTION);
}
// one-off (Will asked for this): open follow-up to-dos filed in plain "Quoting" or "Follow ups" move into Quoting - Follow ups;
// an old top-level "Follow ups" section is dropped once nothing is left in it
function moveFollowUps(sections, items) {
  const from = (s) => { const k = keyOf(s); return k === 'quoting' || k === 'followups' || k === 'followup'; };
  const moving = items.filter((x) => !x.done && from(x.section) && isFollowUp(x.text, x.meta));
  if (moving.length) ensureFollowSection(sections);
  const to = sections.find((s) => keyOf(s) === keyOf(FOLLOW_SECTION)) || FOLLOW_SECTION;
  moving.forEach((x) => { x.section = to; });
  const old = sections.findIndex((s) => keyOf(s) === 'followups' || keyOf(s) === 'followup');
  if (old >= 0 && !items.some((x) => x.section === sections[old])) sections.splice(old, 1);
}
// Ethan looks after stock, socials, install dates and accounts/invoicing
const ETHAN_WORK = /(stock|install date|booking|account|invoic|social)/i;
// who a to-do is for: 'will', 'ethan' or 'both'
export const ownerOf = (v) => { const x = String(v || '').toLowerCase(); return x === 'both' || x === 'everyone' || x === 'team' ? 'both' : USERS[x] ? x : x === 'me' ? currentUser() : currentUser(); };
const str = (v, n) => String(v ?? '').trim().slice(0, n);
// a free-text note on a to-do (what a customer said, what it's waiting on, …)
const NOTE_MAX = 1000;
const noteOf = (v) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX);
// urgency (Will asked for this): 'red' (urgent), 'yellow' (soon), 'green' (can wait), or '' for no rating
export const URGENCY = ['red', 'yellow', 'green'];
const urgencyOf = (v) => { const x = String(v ?? '').trim().toLowerCase(); return URGENCY.includes(x) ? x : ''; };
// what the dashboard shows: the set urgency, else from the due date (overdue/today red, within 3 days yellow, later green)
export function urgencyFor(x, today) {
  if (urgencyOf(x.urgency)) return urgencyOf(x.urgency);
  if (!x.due) return '';
  const t = today || new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());
  const days = Math.round((Date.parse(x.due + 'T00:00:00Z') - Date.parse(t + 'T00:00:00Z')) / 864e5);
  return days <= 0 ? 'red' : days <= 3 ? 'yellow' : 'green';
}

export async function loadTodos() {
  const d = (await store().get(KEY, { type: 'json' })) || {};
  let sections = Array.isArray(d.sections) && d.sections.length ? d.sections.slice() : DEFAULT_SECTIONS.slice();
  // "Bookings" became "Install dates": fold it in
  const bi = sections.findIndex((x) => /^bookings?$/i.test(x)), ii = sections.findIndex((x) => /^install dates?$/i.test(x));
  if (bi >= 0) { if (ii >= 0) sections.splice(bi, 1); else sections[bi] = 'Install dates'; }
  (d.items || []).forEach((x) => { if (/^bookings?$/i.test(x.section || '')) x.section = 'Install dates'; });
  if (!d.teamSections) ETHAN_SECTIONS.forEach((x) => { if (!sections.some((y) => y.toLowerCase() === x.toLowerCase())) sections.splice(Math.max(0, sections.length - 1), 0, x); });   // one-off: add Ethan's sections
  // one-off: split "DNSP" into its sub-sections and move the existing DNSP to-dos into the right one
  if (!d.dnspSplit) splitDnsp(sections, d.items || []);
  // one-off (Will asked for this): the install-day "Create the CES" to-dos used to be added under Grid connection; move the open ones to DNSP - CES
  if (!d.cesMoved) (d.items || []).forEach((x) => { if (!x.done && /^create the ces\b/i.test(x.text || '') && keyOf(x.section) === keyOf('DNSP - Grid connection')) x.section = 'DNSP - CES'; });
  if (!d.followMoved) moveFollowUps(sections, d.items || []);
  // DNSP → Grid & Compliance: every section and to-do (open or done) under an old DNSP name moves to the matching new one
  sections = [...new Set(sections.map(sectionAlias))];
  (d.items || []).forEach((x) => { x.section = sectionAlias(x.section); });
  sections = orderGc(sections, d.items || []);
  // to-dos from before Ethan joined have no owner: give his kind of work to him, the rest to Will
  const guessOwner = (x) => ETHAN_WORK.test(x.section || '') || /(book the install|install date|order stock|invoice|xero|myob|instagram|facebook)/i.test(x.text || '') ? 'ethan' : 'will';
  // (older to-dos have no 'by' field; ones you've deliberately reassigned are marked ownerSet)
  const items = (Array.isArray(d.items) ? d.items : []).map((x) => (x.by || x.ownerSet ? x : { ...x, owner: guessOwner(x) }));
  return { sections, items, teamSections: true, dnspSplit: true, cesMoved: true, followMoved: true };
}
// which DNSP sub-section an old "DNSP" to-do belongs in (by what it says, then by the customers Will listed)
function dnspSubFor(x) {
  const t = ((x.text || '') + ' ' + (x.ref || '')).toLowerCase();
  if (/solar ?vic/.test(t)) return DNSP_SUBS[2];
  if (/retailer/.test(t)) return DNSP_SUBS[3];
  if (/(grid|connection|commission|\bces\b)/.test(t) || /(aryan|ameris|mathew bock|\bbock\b|natalie|thuy)/.test(t)) return DNSP_SUBS[1];
  if (/pre.?approv/.test(t) || /(alex wong|kirk|donaldson|brendan|boulus|george|mashalidis)/.test(t)) return DNSP_SUBS[0];
  return '';
}
function splitDnsp(sections, items) {
  const at = sections.findIndex((s) => /^dnsp$/i.test(s));
  const missing = DNSP_SUBS.filter((n) => !sections.some((s) => s.toLowerCase() === n.toLowerCase()));
  if (at < 0) return;   // no plain DNSP section (already split, or removed on purpose)
  sections.splice(at + 1, 0, ...missing);
  items.forEach((x) => { if (/^dnsp$/i.test(x.section || '')) { const to = dnspSubFor(x); if (to) x.section = sections.find((s) => s.toLowerCase() === to.toLowerCase()); } });
  // keep plain "DNSP" only while something is still in it
  if (!items.some((x) => /^dnsp$/i.test(x.section || ''))) sections.splice(sections.findIndex((s) => /^dnsp$/i.test(s)), 1);
}
// Will asked for this: the Grid & Compliance sub-sections always sit together in GC_ORDER, even when empty.
// Any other "Grid & Compliance - …" sub-sections follow them; every other section keeps its place.
function orderGc(sections, items) {
  const k = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const isGc = (s) => /^grid\s*&\s*compliance\s*([-–—:].*)?$/i.test(s);
  const isPlain = (s) => /^grid\s*&\s*compliance$/i.test(s);
  // a stored name that's the same as a fixed one bar case/spacing ("Grid & Compliance - Ces") becomes the fixed one, with its to-dos
  const fixed = (s) => GC_ORDER.find((n) => k(n) === k(s));
  items.forEach((x) => { const f = fixed(x.section); if (f) x.section = f; });
  const at = sections.findIndex(isGc), start = at < 0 ? 0 : at;
  const plain = sections.filter(isPlain);
  const extra = sections.filter((s) => isGc(s) && !isPlain(s) && !fixed(s));
  const others = sections.filter((s) => !isGc(s));
  const before = sections.slice(0, start).filter((s) => !isGc(s));
  return [...before, ...plain, ...GC_ORDER, ...extra, ...others.slice(before.length)];
}
const save = (d) => store().setJSON(KEY, d);
// One write at a time: each change loads, edits and saves the list before the next starts,
// so two changes made together can't overwrite each other.
let queue = Promise.resolve();
const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

// match a section loosely: "grid", "stock", "order" → the right one; unknown names become a new section.
// "Parent - Sub" names (e.g. "Grid & Compliance - Pre approval") are their own section, never folded into the parent.
// Old DNSP names ("DNSP - Pre approval", "DNSP") are aliases for the Grid & Compliance ones.
const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// Grid & Compliance words go to the matching sub-section if there is one
function gcSub(d, low) {
  const gc = (re) => d.sections.find((s) => GC_RE.test(s) && re.test(s.replace(GC_RE, '')));
  return (/pre.?approv/.test(low) && gc(/pre.?approv/i)) || (/(\bstcs?\b|small.?scale)/.test(low) && gc(/\bstcs?\b/i)) || (/(grid|connection)/.test(low) && gc(/grid/i))
    || (/solar ?vic/.test(low) && gc(/solar ?vic/i)) || (/retailer/.test(low) && gc(/retailer/i))
    || (/(\bces\b|electrical safety)/.test(low) && gc(/\bces\b/i)) || null;
}
function pickSection(d, name, create) {
  const n = str(sectionAlias(name), 40); if (!n) return d.sections[0];
  const low = n.toLowerCase(), key = keyOf(n);
  const exact = d.sections.find((s) => s.toLowerCase() === low) || (key && d.sections.find((s) => keyOf(s) === key));
  if (exact) return exact;
  const sub = n.match(/^(.+?)\s*[-–—:]\s*(.+)$/);
  if (sub) {
    const pk = keyOf(sub[1]), parent = d.sections.find((s) => keyOf(s) === pk || keyOf(s.split(/\s+-\s+/)[0]) === pk);
    if (parent) {
      const near = GC_RE.test(parent) && gcSub(d, sub[2].toLowerCase());   // "Grid & Compliance - STC" → the STCs one
      if (near) return near;
      const name2 = parent.split(/\s+-\s+/)[0] + ' - ' + sub[2].trim();
      if (!create) return parent;
      let at = -1; d.sections.forEach((s, i) => { if (keyOf(s.split(/\s+-\s+/)[0]) === pk) at = i; });   // after the parent and its other sub-sections
      d.sections.splice(at + 1, 0, name2); return name2;
    }
  }
  const dnspSub = gcSub(d, GC_RE.test(n) ? low.replace(GC_RE, '') : low);
  const hit = dnspSub || d.sections.find((s) => s.toLowerCase().includes(low) || low.includes(s.toLowerCase()))
    || (/(stock|order|buy|supplier)/.test(low) && d.sections.find((s) => /stock/i.test(s))) || (/(quote|proposal|pylon)/.test(low) && d.sections.find((s) => /quot/i.test(s)))
    || (/(dnsp|pre.?approval|grid|compliance|powercor|citipower|jemena|ausnet|united)/.test(low) && d.sections.find((s) => GC_RE.test(s)))
    || (/(book|schedul|install date|calendar)/.test(low) && d.sections.find((s) => /install date|book/i.test(s)))
    || (/(account|invoice|xero|myob|bill|payment|bas|gst)/.test(low) && d.sections.find((s) => /account/i.test(s)))
    || (/(social|facebook|instagram|post|insta|fb)/.test(low) && d.sections.find((s) => /social/i.test(s)));
  if (hit) return hit;
  if (create) { d.sections.push(n); return n; }
  return d.sections[0];
}

function addOne(d, { section, text, due, ref, owner, meta, note, urgency }) {
  section = followSection(section, text, meta);
  if (section === FOLLOW_SECTION) ensureFollowSection(d.sections);
  const item = { id: crypto.randomUUID().slice(0, 8), section: pickSection(d, section, true), text: str(text, 300), due: /^\d{4}-\d{2}-\d{2}$/.test(due || '') ? due : '', ref: str(ref, 200), owner: ownerOf(owner), by: currentUser(), done: false, createdAt: new Date().toISOString() };
  if (noteOf(note)) item.note = noteOf(note);
  if (urgencyOf(urgency)) item.urgency = urgencyOf(urgency);
  if (meta && typeof meta === 'object') item.meta = JSON.parse(JSON.stringify(meta, (k, v) => (typeof v === 'string' ? v.slice(0, 300) : v)));
  if (!item.text) throw new Error('A to-do needs some text');
  d.items.push(item); return item;
}
function updateOne(d, id, patch) {
  const it = d.items.find((x) => x.id === id);
  if (!it) throw new Error('That to-do no longer exists');
  if (patch.text !== undefined) it.text = str(patch.text, 300) || it.text;
  if (patch.section !== undefined) it.section = pickSection(d, patch.section, true);
  if (patch.due !== undefined) it.due = /^\d{4}-\d{2}-\d{2}$/.test(patch.due || '') ? patch.due : '';
  // note: replaces the note ('' clears it); append_note: adds a new line to the end of it
  if (patch.note !== undefined && patch.note !== null) { const n = noteOf(patch.note); if (n) it.note = n; else delete it.note; }
  if (patch.append_note) { const a = noteOf(patch.append_note); if (a) it.note = noteOf(it.note ? it.note + '\n' + a : a); }
  // urgency: red / yellow / green, or '' / 'none' to clear it
  if (patch.urgency !== undefined && patch.urgency !== null) { const u = urgencyOf(patch.urgency); if (u) it.urgency = u; else delete it.urgency; }
  if (patch.owner !== undefined) { it.owner = ownerOf(patch.owner); it.ownerSet = true; }
  if (patch.done !== undefined) {
    const was = !!it.done;
    it.done = !!patch.done; it.doneAt = it.done ? new Date().toISOString() : undefined;
    if (it.done && !was) dnspNextStep(d, it);
  }
  return it;
}
// Grid & Compliance pipeline (Will asked for this): ticking off a step leaves it in the done history and puts an open
// to-do for the same customer in the next step, so the job stays on the list until the retailer request is done.
// Ticking off Pre approval no longer adds a plain "Grid connection" to-do (Will asked for this): the one Grid connection
// to-do is "Lodge the DNSP commissioning notice", added when the signed-off CES arrives (see automations.mjs).
const DNSP_NEXT = [
  { from: GC + ' - Grid connection', to: GC + ' - Retailer request', text: 'Confirm meter reconfigured' }
];
// who a to-do is about: its ref without the " · auto" tag (else the customer saved on it)
export const customerOf = (x) => String(x.ref || (x.meta && x.meta.customer) || '').replace(/\s*·\s*auto\s*$/i, '').trim().toLowerCase();
function dnspNextStep(d, it) {
  const step = DNSP_NEXT.find((s) => keyOf(s.from) === keyOf(it.section));
  if (!step) return null;
  const who = customerOf(it), toKey = keyOf(step.to);
  // don't double up: an open to-do for this customer is already in the next step, or this one was moved on before
  const there = d.items.find((x) => x !== it && ((x.meta && x.meta.dnspFrom === it.id) || (!x.done && keyOf(x.section) === toKey && who && customerOf(x) === who)));
  if (there) return null;
  // no ref: keep what the old to-do said as the ref, so it's still clear which job it is
  return addOne(d, { section: step.to, text: step.text, ref: it.ref || it.text, owner: 'will', meta: { dnspFrom: it.id } });
}
export const addTodo = (input) => serial(async () => { const d = await loadTodos(), item = addOne(d, input); await save(d); return item; });
export const updateTodo = (id, patch) => serial(async () => { const d = await loadTodos(), it = updateOne(d, id, patch); await save(d); return it; });

// Several at once: apply each in turn to one copy of the list, save once, then read it back
// to check every change actually stuck. Returns one result per item, in order: { ok, item } or { ok: false, error }.
const same = (a, b) => ['text', 'section', 'due', 'done', 'note', 'urgency'].every((k) => (a[k] ?? '') === (b[k] ?? ''));
async function batch(list, apply) {
  return serial(async () => {
    const d = await loadTodos();
    const results = list.map((x) => { try { return { ok: true, item: apply(d, x) }; } catch (e) { return { ok: false, error: e.message || 'Failed' }; } });
    if (!results.some((r) => r.ok)) return results;
    try { await save(d); } catch (e) { return results.map((r) => (r.ok ? { ok: false, error: 'Not saved: ' + (e.message || 'storage error') } : r)); }
    const check = await loadTodos();
    return results.map((r) => {
      if (!r.ok) return r;
      const now = check.items.find((x) => x.id === r.item.id);
      return now && same(now, r.item) ? { ok: true, item: now } : { ok: false, error: 'Didn’t stick (something else changed the list at the same time). Please try this one again.' };
    });
  });
}
export const addTodos = (items) => batch(Array.isArray(items) ? items : [], addOne);
export const updateTodos = (updates) => batch(Array.isArray(updates) ? updates : [], (d, u) => updateOne(d, u && u.id, u || {}));
export const deleteTodo = (id) => serial(async () => { const d = await loadTodos(); d.items = d.items.filter((x) => x.id !== id); await save(d); });
export const setSections = (list) => serial(async () => {
  const d = await loadTodos(), clean = [...new Set((Array.isArray(list) ? list : []).map((s) => str(sectionAlias(s), 40)).filter(Boolean))].slice(0, 16);
  if (!clean.length) throw new Error('Keep at least one section');
  d.items.forEach((it) => { if (!clean.includes(it.section)) it.section = clean[0]; });
  d.sections = clean; await save(d); return d;
});
// tidy: drop finished items older than 30 days
export const pruneTodos = () => serial(async () => {
  const d = await loadTodos(), cut = Date.now() - 30 * 864e5, before = d.items.length;
  d.items = d.items.filter((x) => !x.done || !x.doneAt || Date.parse(x.doneAt) > cut);
  if (d.items.length !== before) await save(d);
  return d;
});
