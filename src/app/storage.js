// Settings and workout history, saved in the browser (localStorage) on the headset.
// Note: clearing the Quest browser's site data deletes them - use "Export history" to keep a copy.
const SKEY = 'vrboxing.settings.v1';
const HKEY = 'vrboxing.history.v1';

export const DEFAULTS = {
  workout: 'standard',
  difficulty: 'normal',
  stance: 'orthodox',
  heightCm: 0,          // 0 = measure automatically
  weightKg: 75,
  guardCoach: true,
  anyHand: false,
  env: 'arena',         // arena | passthrough
  gloveStyle: 'classic', // classic | pro | sparring | neon
  volume: 0.8,
  audioOffsetMs: 0,
  distanceCm: 0,        // move targets closer (-) or farther (+)
};

function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}

const CHOICES = {
  workout: ['quick', 'standard', 'long'],
  difficulty: ['easy', 'normal', 'hard'],
  stance: ['orthodox', 'southpaw'],
  env: ['arena', 'passthrough'],
  gloveStyle: ['classic', 'pro', 'sparring', 'neon'],
};
const RANGES = { weightKg: [30, 200], distanceCm: [-12, 12], volume: [0, 1], audioOffsetMs: [-300, 300] };

/**
 * Settings as the game can use them: unknown choices fall back to the default and numbers are
 * clamped (saved data can be stale or edited; a bad value must not break the VR menu).
 */
export function cleanSettings(raw) {
  const s = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  for (const [k, ok] of Object.entries(CHOICES)) if (!ok.includes(s[k])) s[k] = DEFAULTS[k];
  for (const [k, [lo, hi]] of Object.entries(RANGES)) {
    const v = Number(s[k]);
    s[k] = Number.isFinite(v) && (v !== 0 || k !== 'weightKg') ? Math.min(hi, Math.max(lo, v)) : DEFAULTS[k];
  }
  const h = Number(s.heightCm);
  s.heightCm = Number.isFinite(h) && h >= 130 && h <= 220 ? h : 0;     // 0 = measure automatically
  s.guardCoach = !!s.guardCoach;
  s.anyHand = !!s.anyHand;
  return s;
}

export function loadSettings() { return cleanSettings(read(SKEY, {})); }
export function saveSettings(s) { try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch { /* private mode */ } }

export function loadHistory() { const h = read(HKEY, []); return Array.isArray(h) ? h : []; }
export function addHistory(entry) {
  const h = loadHistory();
  h.push(entry);
  while (h.length > 500) h.shift();
  try { localStorage.setItem(HKEY, JSON.stringify(h)); } catch { /* full */ }
  return h;
}
export function clearHistory() { try { localStorage.removeItem(HKEY); } catch { /* */ } }
