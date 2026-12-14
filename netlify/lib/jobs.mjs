// Eltra's record of each signed job: customer, Pylon project, kit and install date. The install date can come from
// Ethan ticking "Book the install date" (dashboard asks for it), from anyone telling Eltra, or from an "Install – name"
// event in Will's or Ethan's calendar. The after-sale reminders (stock, CES, commissioning) run from this record.
import { store, melbToday } from './util.mjs';
import { loadTodos, updateTodo, addTodo } from './todos.mjs';
import crypto from 'node:crypto';

const KEY = 'jobs';
export const normName = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// d.removed: ids of jobs deleted or merged away (the Bob Smith test job, Day 2 duplicates). Kept in the record so a
// copy loaded before the clean-up (a long background run, the dashboard, a tool) can't bring them back when it saves.
export async function loadJobs() {
  const d = (await store().get(KEY, { type: 'json' })) || {};
  return { list: Array.isArray(d.list) ? d.list : [], removed: new Set(Array.isArray(d.removed) ? d.removed : []) };
}
export async function saveJobs(d) {
  const cur = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
  const removed = [...new Set([...(Array.isArray(cur.removed) ? cur.removed : []), ...(d.removed || [])])].slice(-300);
  const gone = new Set(removed);
  d.list = d.list.filter((j) => !gone.has(j.id));
  d.removed = gone;
  return store().setJSON(KEY, { list: d.list.slice(-300), removed });
}

// find a job by customer name (loose match either way) or Pylon project id
export function findJob(d, who, projectId) {
  if (projectId) { const j = d.list.find((x) => x.projectId === projectId); if (j) return j; }
  const w = normName(who); if (!w) return null;
  const open = d.list.filter((x) => !x.closed);
  return open.find((x) => normName(x.name) === w) || open.find((x) => { const n = normName(x.name); return n && (w.includes(n) || n.includes(w)); }) || null;
}
export function upsertJob(d, { name, projectId, kit }) {
  let j = findJob(d, name, projectId);
  if (!j) { j = { id: crypto.randomBytes(5).toString('hex'), name, signedAt: new Date().toISOString(), flags: {} }; d.list.push(j); }
  if (projectId) j.projectId = projectId; if (kit) j.kit = kit; if (name && !j.name) j.name = name;
  return j;
}
// accepts 2026-11-25, 25/11, 25/11/2026, 25-11-26
export function parseDay(v) {
  const s = String(v || '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  if ((m = s.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/))) {
    const now = new Date(), y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : String(now.getFullYear());
    let out = y + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    if (!m[3] && Date.parse(out) < Date.now() - 60 * 864e5) out = (+y + 1) + out.slice(4);   // "25/1" in December means next year
    return isFinite(Date.parse(out)) ? out : null;
  }
  return null;
}
// set or move the install date. Dates someone gives always win; a calendar only fills a gap or updates its own date.
export function setInstall(d, who, day, source, projectId) {
  let j = findJob(d, who, projectId);
  if (!j) { j = upsertJob(d, { name: who, projectId }); j.unsigned = true; }
  if (source === 'calendar' && j.installDate && j.installSource && j.installSource !== 'calendar') return j;
  if (j.installDate !== day) { if (j.installDate) j.previousDate = j.installDate; j.installDate = day; j.installSource = source; j.installSetAt = new Date().toISOString(); j.flags = { ...j.flags, ces: false, comm: false }; }
  return j;
}

// ---- DNSP pre-approval to-do (Will) ----
// Added as soon as a job is signed ("Lodge the DNSP pre-approval for <customer>"), with no due date until the install
// date is known. Its due date is 7 days before the install (today if that has already passed) and follows the install
// date when it moves. job.dnspFor remembers which install date the to-do was last set for.
export const PRE_APPROVAL_SECTION = 'Grid & Compliance - Pre approval';
export const preApprovalText = (name) => 'Lodge the DNSP pre-approval for ' + name;
const PRE_RE = /dnsp pre.?approval/i;
const refName = (ref) => normName(String(ref || '').replace(/\s*·\s*auto\s*$/i, ''));
// the pre-approval to-do for a customer (open first, then a ticked one), or null
export function findPreApproval(items, name) {
  const low = normName(name); if (!low) return null;
  const pre = (items || []).filter((t) => PRE_RE.test(t.text || ''));
  // the customer as ref first, then their whole name in the text
  let hits = pre.filter((t) => refName(t.ref) === low);
  if (!hits.length) hits = pre.filter((t) => (' ' + normName(t.text) + ' ').includes(' ' + low + ' '));
  return hits.find((t) => !t.done) || hits[0] || null;
}
// the due date for an install day: 7 days before, never earlier than today
export function preApprovalDue(day, today = melbToday(0)) {
  const d = new Date(Date.parse(day + 'T12:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
  return d < today ? today : d;
}
// set or move the due date of each job's open pre-approval to-do to match its install date. Marks job.dnspFor;
// the caller saves the jobs afterwards. Returns how many to-dos were changed.
export async function syncPreApprovals(d, todos) {
  const pending = d.list.filter((j) => j.installDate && !j.closed && j.dnspFor !== j.installDate);
  if (!pending.length) return 0;
  const items = (todos || (await loadTodos())).items, today = melbToday(0);
  let changed = 0;
  for (const j of pending) {
    const t = findPreApproval(items, j.name);
    if (!t) continue;                                     // none for this customer: nothing to move (try again next time)
    if (!t.done) {
      const exact = preApprovalDue(j.installDate, '0000-00-00'), due = preApprovalDue(j.installDate, today);
      // a week-before day that has already passed: leave a to-do that is already due or overdue as it is
      const keep = exact < today && t.due && t.due <= today;
      if (!keep && t.due !== due) { await updateTodo(t.id, { due }); t.due = due; changed++; }
    }
    j.dnspFor = j.installDate;
  }
  return changed;
}

// ---- Cash and compliance dates (process audit, Will asked for this) ----
// Each job keeps the day each money and compliance step happened (YYYY-MM-DD, '' when not yet):
//   depositReceived, invoiceSent, invoicePaid, stcsLodged, commissioned
// Set from the Signed jobs panel, the job_update tool, or by Eltra when the matching to-do is ticked off.
// rebateNeeded / financeNeeded are the two checkboxes set at signing (each adds a to-do for Will).
export const JOB_DATES = { deposit_received: 'depositReceived', invoice_sent: 'invoiceSent', invoice_paid: 'invoicePaid', stcs_lodged: 'stcsLodged', commissioned: 'commissioned' };
export const JOB_TICKS = { rebate_needed: 'rebateNeeded', finance_needed: 'financeNeeded' };
// Steps that otherwise only fill in automatically, ticked by hand (Will asked for this): the day each was done. A date
// set here wins over the automatic state (the Pylon signing, the ticked pre-approval to-do, the install date passing,
// the CES scan); "no" marks the step not done even when the automatic state says it is (j.stepOff). Clearing ('') goes
// back to the automatic state. Nothing in the automations writes these, so they can't undo a hand-set value.
export const JOB_STEPS = { signed: 'signedOn', preapproval_granted: 'preapprovalGranted', installed: 'installedOn', signed_off_ces: 'signedOffCes' };
// apply { deposit_received: '25/11' | '' | 'today', …, rebate_needed: true } to a job. → list of what changed (for the reply)
export function updateJobFields(j, patch) {
  const changed = [];
  for (const [k, f] of Object.entries(JOB_DATES)) {
    if (patch[k] === undefined || patch[k] === null) continue;
    const raw = String(patch[k]).trim();
    const v = !raw || /^(none|clear|no|not yet|-)$/i.test(raw) ? '' : /^(today|now|yes|done)$/i.test(raw) ? melbToday(0) : parseDay(raw);
    if (v === null) throw new Error('I couldn’t read the ' + k.replace(/_/g, ' ') + ' date. Try 25/11 or 2026-11-25.');
    if ((j[f] || '') !== v) { if (v) j[f] = v; else delete j[f]; changed.push(k); }
  }
  for (const [k, f] of Object.entries(JOB_STEPS)) {
    if (patch[k] === undefined || patch[k] === null) continue;
    const raw = String(patch[k]).trim(), off = /^(no|not done|not yet|false|untick)$/i.test(raw);
    const v = off || !raw || /^(none|clear|-)$/i.test(raw) ? ''
      : k === 'installed' && /^(yes|done|true)$/i.test(raw) ? (j.installDate && j.installDate <= melbToday(0) ? j.installDate : melbToday(0))   // ticked: the install day
      : /^(today|now|yes|done|true)$/i.test(raw) ? melbToday(0) : parseDay(raw);
    if (v === null) throw new Error('I couldn’t read the ' + k.replace(/_/g, ' ') + ' date. Try 25/11 or 2026-11-25.');
    const wasOff = !!(j.stepOff && j.stepOff[f]);
    if ((j[f] || '') !== v || wasOff !== off) {
      if (v) j[f] = v; else delete j[f];
      const so = { ...(j.stepOff || {}) }; if (off) so[f] = true; else delete so[f];
      if (Object.keys(so).length) j.stepOff = so; else delete j.stepOff;
      changed.push(k);
    }
  }
  for (const [k, f] of Object.entries(JOB_TICKS)) {
    if (patch[k] === undefined || patch[k] === null) continue;
    const v = patch[k] === true || /^(1|true|yes|on)$/i.test(String(patch[k]));
    if (!!j[f] !== v) { j[f] = v; changed.push(k); }
  }
  if (changed.length) j.editedAt = new Date().toISOString();
  return changed;
}
// A job is finished (its folder can move to Completed Jobs) only once the invoice is paid, the STCs are lodged and the
// DNSP commissioning is done.
export const jobComplete = (j) => !!(j.invoicePaid && j.stcsLodged && j.commissioned);
// what is still missing before a job is complete, in plain words
export const jobMissing = (j) => [!j.invoicePaid && 'invoice paid', !j.stcsLodged && 'STCs lodged', !j.commissioned && 'commissioning done'].filter(Boolean);

// ---- Stock lead times per brand (Settings) ----
// days before the install that stock should be ordered, by battery/inverter brand found in the job's kit
export const LEAD_BRANDS = ['Sigenergy', 'Anker', 'AlphaESS'];
export const DEFAULT_LEAD = 7;
export function leadDaysFor(kit, leads) {
  const k = String(kit || '').toLowerCase().replace(/\s+/g, '');
  let best = 0;
  for (const b of LEAD_BRANDS) if (k.includes(b.toLowerCase().replace(/\s+/g, '')) || (b === 'AlphaESS' && k.includes('alpha'))) best = Math.max(best, +((leads || {})[b]) || 0);
  return best || +((leads || {}).Other) || DEFAULT_LEAD;
}

// ---- One job per customer (Day 1 / Day 2 installs, calendar-only installs) ----
// the customer's name without "Install", "(Day 2)", kit words etc. ("Kirk Donaldson Install (Day 2)" → "Kirk Donaldson")
// the crew after the customer: "- Will & Ethan", "– Ethan", ": Will and Ethan", or a bare "Will & Ethan" at the end
const CREW_TAIL = /(\s*[-–—:|,]\s*(will|ethan|team|crew|eltra)(\s*(&|and|\+|,|\/)\s*(will|ethan|team|crew))*|\s+(will\s*(&|and|\+|\/)\s*ethan|ethan\s*(&|and|\+|\/)\s*will))\s*$/i;
export function cleanJobName(n) {
  const t = String(n || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim().replace(CREW_TAIL, ' ').replace(/\bday\s*\d+(\s*(of|\/)\s*\d+)?\b/gi, ' ').replace(/\binstall(ation)?s?\b/gi, ' ')
    .replace(/^\s*hold\b/i, ' ').replace(/[-–—:|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t || String(n || '').trim();
}
// Merge open jobs that are the same customer once "Install", "(Day 1)" etc. are taken off. The job with a Pylon project
// (else the oldest) is kept: it takes the last install day as installDate (first day as installStart), any dates and
// folder the others had, and the others are dropped. Also drops the "Bob Smith" test job. → list of what was merged.
const NAME_JUNK = /\binstall(ation)?s?\b|\bday\s*\d|\(|\bwill\s*(&|and)\s*ethan\b/i;
export function mergeDuplicateJobs(d) {
  const out = [];
  const isTest = (j) => /\bbob smith\b/.test(normName(j.name));
  const before = d.list.length, removedTest = d.list.filter(isTest).map((j) => j.id);
  d.list = d.list.filter((j) => !isTest(j));
  if (d.list.length !== before) out.push('removed the Bob Smith test job');
  const groups = new Map();
  for (const j of d.list) {
    if (j.closed) continue;
    const k = normName(cleanJobName(j.name)); if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(j);
  }
  const drop = new Set();
  for (const [, list] of groups) {
    // two different Pylon projects (e.g. a customer back a year later for a battery) are two jobs: never merged
    if (new Set(list.map((j) => j.projectId).filter(Boolean)).size > 1) continue;
    if (list.length < 2) {
      const j = list[0], clean = cleanJobName(j.name);
      // a calendar-style name ("Pat Cao Install", "George … - Will & Ethan"); a clean Pylon name is never touched
      if (clean !== j.name && (!j.projectId || j.unsigned || NAME_JUNK.test(j.name))) { out.push('renamed "' + j.name + '" to ' + clean); j.name = clean; }
      continue;
    }
    const keep = list.find((j) => j.projectId && !j.unsigned) || list.find((j) => j.projectId) || list.slice().sort((a, b) => String(a.signedAt || '').localeCompare(String(b.signedAt || '')))[0];
    const days = list.map((j) => j.installDate).filter(Boolean).sort();
    for (const j of list) {
      if (j === keep) continue;
      for (const f of [...Object.values(JOB_DATES), ...Object.values(JOB_STEPS), 'kit', 'projectId', 'folderId', 'folderUrl', 'folderFrom', 'folderDone', 'commTodoId', 'cesAt', 'cesNumber']) if (!keep[f] && j[f]) keep[f] = j[f];
      for (const f of Object.values(JOB_TICKS)) if (j[f]) keep[f] = true;
      keep.flags = { ...(j.flags || {}), ...(keep.flags || {}) };
      drop.add(j);
    }
    if (days.length) {
      const last = days[days.length - 1];
      if (keep.installDate !== last) { if (keep.installDate) keep.previousDate = keep.installDate; keep.installDate = last; }
      if (days[0] !== last) keep.installStart = days[0];
    }
    if (!keep.projectId || keep.unsigned || NAME_JUNK.test(keep.name)) keep.name = cleanJobName(keep.name);
    out.push('merged ' + list.length + ' jobs into ' + keep.name);
  }
  if (drop.size) d.list = d.list.filter((j) => !drop.has(j));
  d.removed = new Set([...(d.removed || []), ...[...drop].map((j) => j.id), ...removedTest]);
  return out;
}

// Before a long background run saves the jobs, pick up what changed meanwhile: dates or ticks edited in the dashboard
// or by a tool (newer editedAt), and a CES noted by the CES scan. Jobs added meanwhile are kept too.
export async function mergeFreshJobs(d) {
  const fresh = await loadJobs().catch(() => null); if (!fresh) return;
  for (const f of fresh.list) {
    const j = d.list.find((x) => x.id === f.id);
    if (!j) { if (!d.removed || !d.removed.has(f.id)) d.list.push(f); continue; }
    if (f.editedAt && (!j.editedAt || f.editedAt > j.editedAt)) {
      for (const k of [...Object.values(JOB_DATES), ...Object.values(JOB_TICKS), ...Object.values(JOB_STEPS), 'stepOff']) { if (f[k]) j[k] = f[k]; else delete j[k]; }
      j.editedAt = f.editedAt;
    }
    if (f.cesAt && !j.cesAt) { j.cesAt = f.cesAt; if (f.cesNumber) j.cesNumber = f.cesNumber; }
  }
}

// The two signing ticks (Will asked for this): ticking "Solar Victoria rebate needed" or "Finance needed" on a job adds a
// to-do for Will, once per customer (an existing one, open or ticked, is kept). → the to-dos added
export async function jobTickTodos(j, changed) {
  const want = [];
  if (changed.includes('rebate_needed') && j.rebateNeeded) want.push({ re: /solar\s*vic/i, section: 'Grid & Compliance - Solar Vic', text: 'Lodge the Solar Victoria rebate application for ' + j.name, kind: 'rebate' });
  if (changed.includes('finance_needed') && j.financeNeeded) want.push({ re: /\bfinance\b/i, section: 'Admin', text: 'Set up finance for ' + j.name, kind: 'finance' });
  if (!want.length) return [];
  const items = (await loadTodos()).items, low = normName(j.name), out = [];
  const about = (t) => normName(String(t.ref || (t.meta && t.meta.customer) || '').replace(/\s*·\s*auto\s*$/i, '')) === low || (' ' + normName(t.text) + ' ').includes(' ' + low + ' ');
  for (const w of want) {
    if (items.some((t) => ((t.meta && t.meta.kind === w.kind) || w.re.test(t.text || '')) && about(t))) continue;
    out.push(await addTodo({ owner: 'will', section: w.section, text: w.text, due: melbToday(1), ref: j.name + ' · auto', meta: { kind: w.kind, customer: j.name } }));
  }
  return out;
}
