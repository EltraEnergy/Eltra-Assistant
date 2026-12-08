// "Pylon webhook log" panel on the dashboard (Will asked for this): the latest 20 requests Pylon's webhook sent Eltra,
// newest first (see lib/pylon-log.mjs). GET only, logged-in people only.
import { json, guard } from '../lib/util.mjs';
import { pylonLogSearch } from '../lib/pylon-log.mjs';
export default async (req) => {
  const bad = guard(req); if (bad) return bad;
  try {
    const r = await pylonLogSearch({ limit: 20 });
    return json(200, { entries: r.entries, total: r.in_log });
  } catch (e) { return json(400, { error: e.message }); }
};
