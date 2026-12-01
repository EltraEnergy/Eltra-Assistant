// Every hour: each sales visit in Will's calendar (today and the last 7 days) gets a "Send Pylon proposal to …" to-do
// in Quoting - Send proposal, ticked off once the proposal has gone out (see runSiteProposals in lib/automations.mjs).
// Netlify schedules are in UTC; hourly covers every Melbourne morning too. Minute 20 keeps clear of the 30-minute automations.
import { runSiteProposals } from '../lib/automations.mjs';
export default async () => {
  try { const r = await runSiteProposals(); console.log('proposal to-dos', JSON.stringify(r)); } catch (e) { console.log('proposal to-dos failed', e.message); }
  return new Response('ok');
};
export const config = { schedule: '20 * * * *' };
