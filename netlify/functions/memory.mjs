// The Memory page. GET: facts, recent summaries and today's messages; ?q=&customer=&from=&to= searches;
// ?timeline=<customer> is one customer's full timeline; ?export=1 downloads everything this person may see.
// POST { action: 'edit' | 'pin' | 'important' | 'share' | 'supersede' | 'delete' | 'add', id, … }: change the facts list
// (the transcript itself is never changed or deleted).
import { json, guard, currentUser } from '../lib/util.mjs';
import { memoryOverview, memorySearch, customerTimeline, memoryExport, changeFact, addFacts } from '../lib/memory.mjs';
import { parseDay } from '../lib/jobs.mjs';

export default async (req) => {
  const bad = guard(req); if (bad) return bad;
  try {
    if (req.method === 'GET') {
      const u = new URL(req.url), p = (k) => (u.searchParams.get(k) || '').trim().slice(0, 200);
      if (p('export')) {
        const d = await memoryExport();
        return new Response(JSON.stringify(d, null, 2), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="eltra-memory-' + new Date().toISOString().slice(0, 10) + '.json"' } });
      }
      if (p('timeline')) return json(200, await customerTimeline(p('timeline')));
      if (p('q') || p('customer') || p('from') || p('to')) {
        return json(200, await memorySearch({ query: p('q'), customer: p('customer'), from: parseDay(p('from')) || '', to: parseDay(p('to')) || '', limit: 100 }, { budgetMs: 7000 }));
      }
      return json(200, await memoryOverview());
    }
    if (req.method !== 'POST') return json(405, { error: 'Not allowed' });
    const b = await req.json().catch(() => ({}));
    if (b.action === 'add') {
      if (!String(b.text || '').trim()) return json(400, { error: 'Write the fact first.' });
      const [f] = await addFacts([{ text: b.text, customer: b.customer, topic: b.topic, important: !!b.important, pinned: !!b.pinned }], currentUser(), { user: currentUser(), what: 'added on the Memory page' });
      return json(200, { fact: f });
    }
    const id = String(b.id || '');
    if (!id) return json(400, { error: 'Which fact?' });
    const patch = b.action === 'delete' ? { delete: true }
      : b.action === 'pin' ? { pinned: !!b.value }
      : b.action === 'important' ? { important: !!b.value }
      : b.action === 'share' ? { private: !b.value }
      : b.action === 'supersede' ? { superseded: !!b.value }
      : b.action === 'edit' ? { text: b.text, customer: b.customer, topic: b.topic }
      : null;
    if (!patch) return json(400, { error: 'Unknown action' });
    return json(200, { fact: await changeFact(id, patch) });
  } catch (e) { return json(400, { error: e.message }); }
};
