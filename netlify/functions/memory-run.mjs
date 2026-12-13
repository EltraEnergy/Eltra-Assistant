// Eltra's memory housekeeping every 10 minutes (Netlify scheduled function): summarises chats that have been quiet for
// 30 minutes and pulls lasting facts out of them, and writes each person's daily summary once a night (see lib/memory.mjs).
import { runAs } from '../lib/util.mjs';
import { runMemory } from '../lib/memory.mjs';
export default async () => {
  try { const r = await runAs('will', () => runMemory()); console.log('memory', JSON.stringify(r)); } catch (e) { console.log('memory failed', e.message); }
  return new Response('ok');
};
export const config = { schedule: '*/10 * * * *' };
