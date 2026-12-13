// Small saved settings shared by the dashboard and Eltra (e.g. links to each distributor's portal).
import { store } from './util.mjs';
export const DNSPS = ['Powercor', 'CitiPower', 'Jemena', 'AusNet Services', 'United Energy'];
// Stock lead times (days before the install to order), by brand; "Other" is used for any other kit
export const LEAD_KEYS = ['Sigenergy', 'Anker', 'AlphaESS', 'Other'];
const LEAD_DEFAULTS = { Sigenergy: 7, Anker: 7, AlphaESS: 7, Other: 7 };
// Service area: northern and western Melbourne, as postcode ranges ("3000-3099, 3335-3341"). Editable in Settings.
export const SERVICE_AREA_DEFAULT = '3000-3099, 3335-3341, 3427-3431, 3437-3438, 3750-3757';
export async function loadPrefs() {
  const p = (await store().get('prefs', { type: 'json' })) || {};
  const portals = {}; DNSPS.forEach((n) => { portals[n] = (p.portals && p.portals[n]) || ''; });
  const leadTimes = {}; LEAD_KEYS.forEach((n) => { const v = p.leadTimes && +p.leadTimes[n]; leadTimes[n] = v > 0 ? v : LEAD_DEFAULTS[n]; });
  return { portals, leadTimes, serviceArea: typeof p.serviceArea === 'string' && p.serviceArea.trim() ? p.serviceArea : SERVICE_AREA_DEFAULT };
}
export async function savePrefs(b) {
  const cur = await loadPrefs();
  if (b.portals) DNSPS.forEach((n) => { const v = String(b.portals[n] || '').trim(); cur.portals[n] = /^https:\/\/[^\s]+$/.test(v) ? v.slice(0, 300) : ''; });
  if (b.leadTimes) LEAD_KEYS.forEach((n) => { const v = Math.round(+b.leadTimes[n]); if (v > 0 && v <= 120) cur.leadTimes[n] = v; });
  if (typeof b.serviceArea === 'string') {
    const clean = b.serviceArea.split(/[,\s]+/).map((x) => x.trim()).filter((x) => /^\d{4}(-\d{4})?$/.test(x)).join(', ');
    cur.serviceArea = clean || SERVICE_AREA_DEFAULT;
  }
  await store().setJSON('prefs', cur); return cur;
}
export function portalFor(prefs, name) {
  const n = String(name || '').toLowerCase(); if (!n) return { name: '', url: '' };
  const hit = DNSPS.find((d) => n.includes(d.toLowerCase().split(' ')[0]));
  return hit ? { name: hit, url: prefs.portals[hit] || '' } : { name: name, url: '' };
}
// is a 4-digit postcode inside the service area ranges? → true / false
export function inServiceArea(postcode, area = SERVICE_AREA_DEFAULT) {
  const pc = +String(postcode || '').trim(); if (!pc) return false;
  return String(area).split(/[,\s]+/).some((r) => { const m = r.match(/^(\d{4})(?:-(\d{4}))?$/); return m && pc >= +m[1] && pc <= +(m[2] || m[1]); });
}
