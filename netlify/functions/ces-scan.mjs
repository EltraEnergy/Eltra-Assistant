// CES scan of Will's inbox (read-only): a new Certificate of Electrical Safety → a "Lodge the STCs" to-do for Will.
// Same times as the invoice scan (Netlify schedules are in UTC: 18:00–22:00 UTC is early morning in Melbourne).
// Each run looks at the emails since the last full run, so a run that's cut short carries on next time.
import { runCesScan } from '../lib/ces.mjs';
export default async () => {
  try { const r = await runCesScan(); console.log('CES scan', JSON.stringify(r)); } catch (e) { console.log('CES scan failed', e.message); }
  return new Response('ok');
};
export const config = { schedule: '0 18-22 * * *' };
