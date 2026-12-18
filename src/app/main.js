// Entry point: the 2D start page, settings, history, and launching VR / desktop preview.
// URL options for testing on a computer:
//   ?emulate=1          pretend to be a Quest 3 (Meta's IWER emulator) and run the real VR code path
//   &auto=1             ...and let a simulated boxer enter VR, punch START and play
//   &limit=60           cut the workout to N seconds
//   &skill=good         bot skill: perfect | good | beginner
import { App } from './app.js';
import { loadSettings, saveSettings, loadHistory, clearHistory, cleanSettings } from './storage.js';
import { fmt } from './hud.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const settings = loadSettings();
if (params.get('limit')) settings.limitSeconds = Number(params.get('limit'));
if (params.get('skill')) settings.botSkill = params.get('skill');

let driver = null;
let device = null;
if (params.get('emulate')) {
  const em = await import('./emulate.js');
  device = em.installEmulator();
  settings.emulated = true;
  driver = em.makeDriver(device, { skill: params.get('skill') || 'good', stance: settings.stance });
}

// ---------- settings form ----------
const FIELDS = ['workout', 'difficulty', 'stance', 'env', 'gloveStyle', 'heightCm', 'weightKg', 'distanceCm', 'volume', 'audioOffsetMs', 'guardCoach', 'anyHand'];
for (const k of FIELDS) {
  const el = $('s-' + k);
  if (!el) continue;
  if (el.type === 'checkbox') el.checked = !!settings[k]; else el.value = settings[k];
  el.addEventListener('change', () => {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.type === 'number' || el.type === 'range') v = Number(v) || 0;
    settings[k] = v;
    Object.assign(settings, cleanSettings(settings));
    v = settings[k];
    if (el.type !== 'checkbox') el.value = v;
    persist();
    if (k === 'volume') app.audio.setVolume(v);
    if (k === 'audioOffsetMs') app.audio.offset = v / 1000;
    if (k === 'gloveStyle') app.views.gloveSet.setStyle(v);
  });
}
function persist() {
  const { limitSeconds, botSkill, emulated, ...keep } = settings;
  saveSettings(keep);
}

// ---------- app ----------
const app = new App($('scene'), settings, {
  beforeFrame: driver ? (a, now) => driver.beforeFrame(a, now) : undefined,
  onSettings: () => { persist(); for (const k of ['workout', 'difficulty']) $('s-' + k).value = settings[k]; },
  onExitXR: () => { document.body.classList.remove('playing'); renderHistory(); },
  onRecordingAvailable: (ok) => {
    const el = $('rec-status');
    el.hidden = !ok;
    el.textContent = 'Session recording is on: each VR workout is saved to the computer running this page, for testing.';
  },
  onRecordingSaved: (st) => {
    const el = $('rec-status');
    el.hidden = false;
    el.textContent = st && st.startsWith('saved') ? `Last session recording saved: ${st.slice(6)}` : `Last session recording not saved (${st}).`;
  },
  onResults: (s) => {
    renderHistory();
    if (app.mode === 'preview') {
      const r = $('ov-results');
      r.hidden = false;
      r.innerHTML = `<b>${esc(s.workout)} · ${esc(s.difficulty)}</b> — score <b>${esc(s.score)}</b>, accuracy ${Math.round(s.accuracy * 100)}%,
        ${s.thrown.total} punches, guard ${Math.round(s.guardPct * 100)}%, ~${Math.round(s.kcal)} kcal (est.)`;
    }
  },
});
window.__boxing = { app, settings, driver, device };

// ---------- VR support ----------
const vrBtn = $('enter-vr');
async function checkXR() {
  if (!navigator.xr) {
    vrBtn.textContent = 'VR not available in this browser';
    $('vr-status').textContent = 'Open this page in the Meta Quest Browser (it must be served over https).';
    return;
  }
  let ok = false;
  try { ok = await navigator.xr.isSessionSupported('immersive-vr'); } catch { ok = false; }
  if (!ok) {
    vrBtn.textContent = 'VR headset not found';
    $('vr-status').textContent = window.isSecureContext ? 'Open this page in the Meta Quest Browser.' : 'This page must be opened over https:// for VR to work.';
    return;
  }
  vrBtn.disabled = false;
  vrBtn.textContent = device ? 'Enter VR (emulated Quest 3)' : 'Enter VR';
}
checkXR();

vrBtn.addEventListener('click', async () => {
  try {
    document.body.classList.add('playing');
    await app.enterXR();
  } catch (e) {
    document.body.classList.remove('playing');
    $('vr-status').textContent = 'Could not start VR: ' + (e.message || e);
    console.error(e);
  }
});

// ---------- desktop preview ----------
function startPreview(kind) {
  document.body.classList.add('playing');
  $('overlay').hidden = false;
  $('ov-results').hidden = true;
  $('ov-title').textContent = kind === 'bot' ? 'Desktop demo — a simulated boxer plays' : 'Desktop practice';
  $('ov-help').textContent = kind === 'bot' ? 'Watch the bot box the workout.'
    : `Lead: F jab · D hook · C uppercut   Rear: J cross · K hook · M uppercut   Space duck · Q/E slip`;
  app.startPreview(kind);
}
$('demo-bot').addEventListener('click', () => startPreview('bot'));
$('demo-keys').addEventListener('click', () => startPreview('keys'));
$('ov-stop').addEventListener('click', () => {
  app.stopPreview();
  $('overlay').hidden = true;
  document.body.classList.remove('playing');
});
$('ov-view').addEventListener('click', () => { app.view = app.view === 'first' ? 'third' : 'first'; });

const KEYS = { KeyF: 1, KeyJ: 2, KeyD: 3, KeyK: 4, KeyC: 5, KeyM: 6 };
window.addEventListener('keydown', (e) => {
  if (app.mode !== 'preview') return;
  if (e.code === 'KeyV') app.view = app.view === 'first' ? 'third' : 'first';
  if (KEYS[e.code]) app.keyPunch(KEYS[e.code]);
  if (e.code === 'Space') { e.preventDefault(); app.keyDodge('duck'); }
  if (e.code === 'KeyQ') app.keyDodge('slipL');
  if (e.code === 'KeyE') app.keyDodge('slipR');
  if (e.code === 'KeyP') app.state === 'paused' ? app.resume() : app.pause();
});

// ---------- history ----------
function renderHistory() {
  const h = loadHistory().slice(-12).reverse();
  if (!h.length) { $('history').innerHTML = '<p class="muted">No workouts yet.</p>'; return; }
  $('history').innerHTML = `<table><tr><th>Date</th><th>Workout</th><th>Score</th><th>Accuracy</th><th>Punches</th><th>Guard</th><th>kcal (est.)</th><th>Active</th></tr>
    ${h.map((s) => `<tr><td>${esc(new Date(s.date).toLocaleDateString())}</td><td>${esc(s.workout)} · ${esc(s.difficulty)}</td><td>${esc(s.score)}</td>
    <td>${Math.round(s.accuracy * 100)}%</td><td>${esc(s.thrown?.total ?? '-')}</td><td>${Math.round((s.guardPct || 0) * 100)}%</td>
    <td>${Math.round(s.kcal)}</td><td>${esc(fmt(s.activeTime))}</td></tr>`).join('')}</table>`;
}
renderHistory();
$('export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(loadHistory(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `boxing-history-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});
$('clear').addEventListener('click', () => {
  if (confirm('Delete all saved workouts from this browser?')) { clearHistory(); renderHistory(); }
});

// ---------- automatic dry run ----------
if (params.get('auto') && device) {
  setTimeout(() => vrBtn.click(), 500);
}
