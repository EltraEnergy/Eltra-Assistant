// Pylon webhook log (Will asked for this): every request the pylon-webhook function gets, turned away or not, so Eltra
// (pylon_webhook_log tool) and the dashboard ("Pylon webhook log" panel) can show whether Pylon's events arrive and
// what Eltra did with them. The last 200 are kept in one blob ('pylon-webhook-log'). The secret is never stored.
import { randomBytes } from 'node:crypto';
import { store } from './util.mjs';

const KEY = 'pylon-webhook-log', KEEP = 200;
const s = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// "Tue, 8 Dec, 3:33 pm" in Melbourne time
export const melbWhen = (iso, weekday = true) => {
  const d = new Date(iso);
  return d.toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', ...(weekday ? { weekday: 'short' } : {}), day: 'numeric', month: 'short' }) + ', ' +
    d.toLocaleTimeString('en-AU', { timeZone: 'Australia/Melbourne', hour: 'numeric', minute: '2-digit', hour12: true });
};

// one log line: { at, when, type, projectId, customer, address, secretOk, status, did }
export function logEntry(e) {
  const at = e.at || new Date().toISOString();
  return {
    id: randomBytes(6).toString('hex'), at, when: melbWhen(at),
    type: s(e.type, 80) || '(no event type)', projectId: s(e.projectId, 80), customer: s(e.customer, 80), address: s(e.address, 160),
    secretOk: !!e.secretOk, status: +e.status || 0, did: s(e.did, 300)
  };
}

export async function loadPylonLog() {
  const d = (await store().get(KEY, { type: 'json' }).catch(() => null)) || {};
  return Array.isArray(d.list) ? d.list : [];
}

// add entries (re-checked after writing, in case two requests landed together). Never throws.
export async function addPylonLog(entries) {
  if (!entries || !entries.length) return;
  try {
    for (let i = 0; i < 3; i++) {
      const list = (await loadPylonLog()).filter((x) => !entries.some((e) => e.id === x.id)).concat(entries).slice(-KEEP);
      await store().setJSON(KEY, { list });
      const back = await loadPylonLog();
      if (entries.every((e) => back.some((x) => x.id === e.id))) return;
    }
  } catch (e) { console.log('pylon webhook log: couldn’t save', e.message); }
}

// newest first, with optional filters: customer (name, address or project id), project_id, event_type, hours, limit
export async function pylonLogSearch({ customer, project_id, event_type, hours, limit } = {}) {
  const words = s(customer, 80).toLowerCase().split(/\s+/).filter(Boolean), type = s(event_type, 80).toLowerCase();
  const since = +hours > 0 ? Date.now() - Math.min(+hours, 24 * 400) * 3600e3 : 0;
  const all = await loadPylonLog();
  // a customer's name only comes with some events: their other events with the same project id count too
  const named = (e) => { const hay = [e.customer, e.address, e.projectId].join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); };
  const ids = new Set(words.length ? all.filter((e) => e.projectId && named(e)).map((e) => e.projectId) : []);
  const list = all.filter((e) => {
    if (since && Date.parse(e.at) < since) return false;
    if (project_id && String(e.projectId) !== String(project_id).trim()) return false;
    if (type && !String(e.type).toLowerCase().includes(type)) return false;
    if (words.length && !named(e) && !ids.has(e.projectId)) return false;
    return true;
  }).reverse();
  return { entries: list.slice(0, Math.max(1, Math.min(+limit || 30, KEEP))), matched: list.length, in_log: all.length, oldest: all.length ? all[0].when : null };
}
