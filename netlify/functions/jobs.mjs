// Signed jobs and their install dates. GET: the list (?all=1: every open job, for the Signed jobs panel).
// POST { name, date }: set or move a job's install date.
// POST { action: 'update', id, deposit_received, invoice_sent, invoice_paid, stcs_lodged, commissioned, signed, preapproval_granted, installed, signed_off_ces, rebate_needed, finance_needed }:
// the job's money and compliance dates and signing ticks (Signed jobs panel).
// POST { action: 'check' } (Will only): "Tidy & check jobs now": the job checks straight away, with a report (see
// runJobChecks in lib/automations.mjs).
import { json, guard, melbToday, currentUser } from '../lib/util.mjs';
import { runJobChecks } from '../lib/automations.mjs';
import { loadJobs, saveJobs, setInstall, parseDay, syncPreApprovals, updateJobFields, jobTickTodos, jobMissing } from '../lib/jobs.mjs';
const out = (j) => ({ ...j, missing: jobMissing(j) });
export default async (req) => {
  const bad = guard(req); if (bad) return bad;
  try {
    const d = await loadJobs();
    if (req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (b.action === 'check') {
        if (currentUser() !== 'will') return json(403, { error: 'Only Will can run the job check.' });
        return json(200, await runJobChecks());
      }
      if (b.action === 'update') {
        const j = d.list.find((x) => x.id === b.id && !x.closed);
        if (!j) return json(400, { error: 'That job is no longer on the list.' });
        const changed = updateJobFields(j, b);
        await saveJobs(d);
        const added = await jobTickTodos(j, changed).catch((e) => { console.log('job tick to-dos', e.message); return []; });
        return json(200, { job: out(j), added: added.map((t) => t.text) });
      }
      const day = parseDay(b.date);
      if (!day) return json(400, { error: 'I couldn’t read that date. Try 25/11 or 2026-11-25.' });
      const j = setInstall(d, b.name, day, 'dashboard');
      await syncPreApprovals(d).catch((e) => console.log('DNSP pre-approval due date', e.message));   // due 7 days before the install
      await saveJobs(d);
      return json(200, { job: j });
    }
    const url = new URL(req.url);
    if (url.searchParams.get('all')) return json(200, { jobs: d.list.filter((x) => !x.closed).map(out).sort((a, b) => (a.installDate || '9').localeCompare(b.installDate || '9')) });
    const today = melbToday(-14);
    return json(200, { jobs: d.list.filter((x) => !x.closed && (!x.installDate || x.installDate >= today)).sort((a, b) => (a.installDate || '9').localeCompare(b.installDate || '9')) });
  } catch (e) { return json(400, { error: e.message }); }
};
