// App: state machine (menu -> calibrate -> countdown -> play <-> paused -> results) tying together
// the game rules, the WebXR session, visuals, audio and haptics.
import * as THREE from 'three';
import { createWorld, placeArena } from './world.js';
import { Views } from './views.js';
import { gripQuatFor, makeStudioEnv } from './gloves.js';
import { Hud, fmt } from './hud.js';
import { AudioEngine } from './audio.js';
import { GameClock } from './clock.js';
import { makeWorldInput, readXR, pulse } from './xr-input.js';
import { addHistory } from './storage.js';
import { Calibrator, ReachMeter } from '../core/calibration.js';
import { buildWorkout } from '../core/workout.js';
import { Game } from '../core/game.js';
import { makeProfile, makeFrame, worldToBody, bodyToWorld, DIFFICULTY, WORKOUTS } from '../core/config.js';
import { Boxer, SKILLS } from '../sim/boxer.js';
import { Recorder } from '../core/recording.js';

const WORKOUT_KEYS = Object.keys(WORKOUTS);
const LEVEL_KEYS = Object.keys(DIFFICULTY);
const TIPS = [
  'Breathe out on every punch.',
  'Cross: pivot your back foot, turn your hips.',
  'Hands back to your chin after each punch.',
  'Stay light on your feet, knees soft.',
  "Don't lock your elbows - snap and return.",
  'Shake out your arms and drink some water.',
];

/** localhost or a private network address (dev server on the Wi-Fi). */
export function isDevHost(h) {
  return h === 'localhost' || h === '[::1]' || /\.(local|localhost)$/.test(h)
    || /^(127|10)\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h)
    || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h);
}

export class App {
  constructor(canvas, settings, hooks = {}) {
    this.settings = settings;
    this.hooks = hooks;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setSize(window.innerWidth, window.innerHeight);
    r.xr.enabled = true;
    r.xr.setFoveation?.(0.5);
    this.world = createWorld();
    this.views = new Views(this.world.arena, this.world.scene);
    this.views.gloveSet.envMap = makeStudioEnv(r);       // glossy leather reflections
    this.views.gloveSet.setStyle(settings.gloveStyle);
    this.hud = new Hud(this.world.arena);
    this.audio = new AudioEngine();
    this.audio.setVolume(settings.volume);
    this.audio.offset = (settings.audioOffsetMs || 0) / 1000;
    this.clock = new GameClock(this.audio);
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 60);
    this.world.scene.add(this.camera);

    this.wi = makeWorldInput();
    const b = () => ({ x: 0, y: 0, z: 0, tracked: false });
    this.bi = { head: b(), left: b(), right: b() };
    this.profile = makeProfile({ height: 1.72 });
    this.frame = makeFrame(0, 0, 0, 0);
    placeArena(this.world.arena, this.frame);
    this.hud.layout(this.profile.eyeY);
    this.views.setFeet(this.profile);

    this.state = 'idle';
    this.mode = null;
    this.session = null;
    this.floorKnown = true;
    this.calibrator = new Calibrator(1.5);
    this.reachMeter = new ReachMeter();
    this.game = null;
    this.plan = null;
    this.bot = null;
    this.g = 0;
    this.lastNow = performance.now();
    this.stateT = 0;
    this.saved = false;
    this.perf = { frames: 0, ms: 0, worst: 0 };
    this.view = 'third';
    this._v = new THREE.Vector3();
    this._w = { x: 0, y: 0, z: 0 };

    // Session recording (real/emulated VR only): uploaded to the computer serving the game, if it
    // offers /api/recordings (tools/serve.py does; a plain web host doesn't).
    this.rec = null;
    this.recStatus = null;
    this.canUpload = false;
    // Session recording is a development feature: only asked for when the page comes from this
    // computer or the home network (the dev server); a public site never even checks.
    if (isDevHost(location.hostname)) {
      fetch('/api/ping', { cache: 'no-store' }).then((r) => r.ok && r.json()).then((j) => {
        this.canUpload = !!(j && j.recordings);
        this.hooks.onRecordingAvailable?.(this.canUpload);
      }).catch(() => {});
    }

    this._precompile();
    r.setAnimationLoop((time, xrFrame) => this.loop(time, xrFrame));
    window.addEventListener('resize', () => this.resize());
    // keep the music scheduled even if frames stall (timers keep running during a VR session)
    setInterval(() => this.audio.pump(), 40);
  }

  /**
   * Compile every shader up front. Otherwise the GPU compiles them the first time a pad, wall or
   * particle appears - a 50-150 ms freeze right when the first target arrives (very noticeable in VR).
   */
  _precompile() {
    const hidden = [];
    this.world.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    this.hud.setButtons([{ id: 'x', label: 'X', x: 0, y: 1, z: 1 }]);
    this.renderer.compile(this.world.scene, this.camera);
    this.renderer.render(this.world.scene, this.camera);
    for (const o of hidden) o.visible = false;
    this.hud.hideButtons();
  }

  resize() {
    if (this.renderer.xr.isPresenting) return;
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  setState(s) {
    this.state = s;
    this.stateT = performance.now() / 1000;
    this.rec?.event('state', { state: s }, this.stateT);
    this.hooks.onState?.(s, this);
  }

  // ------------------------------------------------------------------ session / modes

  async enterXR() {
    this.audio.unlock();                       // inside the click handler: allowed to start audio
    const xr = navigator.xr;
    if (!xr) throw new Error('WebXR is not available in this browser');
    let mode = 'immersive-vr';
    if (this.settings.env === 'passthrough' && await xr.isSessionSupported('immersive-ar')) mode = 'immersive-ar';
    const session = await xr.requestSession(mode, { optionalFeatures: ['local-floor', 'hand-tracking'] });
    // Prefer a floor-level space (gives real height); fall back to 'local' (height then defaults).
    let type = 'local-floor';
    try { await session.requestReferenceSpace('local-floor'); } catch { type = 'local'; }
    this.floorKnown = type === 'local-floor';
    this.renderer.xr.setReferenceSpaceType(type);
    await this.renderer.xr.setSession(session);
    this.session = session;
    this.mode = 'xr';
    this.world.setPassthrough(mode === 'immersive-ar');
    if (session.supportedFrameRates && session.updateTargetFrameRate) {
      const rates = Array.from(session.supportedFrameRates);
      if (rates.includes(90)) session.updateTargetFrameRate(90).catch(() => {});
    }
    session.addEventListener('end', () => this._onSessionEnd());
    session.addEventListener('visibilitychange', () => {
      // headset taken off, system menu opened, guardian lost: pause immediately
      if (session.visibilityState !== 'visible') this.pause();
    });
    const ref = this.renderer.xr.getReferenceSpace();
    ref?.addEventListener?.('reset', () => this._onRecentre());   // user re-centred the view
    this.views.headMarker.visible = false;
    this.toMenu();
  }

  _onSessionEnd() {
    this.session = null;
    if (['play', 'countdown', 'calibrate', 'reach'].includes(this.state)) this.pause();
    // leaving VR mid-workout ends it (re-entering starts at the menu): keep it in the history
    if (this.game && !this.saved && this.mode === 'xr' && !this.settings.emulated) {
      const s = this.game.summary();
      if (s.activeTime > 60) { addHistory(s); this.saved = true; }
    }
    if (this.rec) this._finishRecording('left VR');
    this.world.setPassthrough(false);
    const st = this.state;
    this.mode = null;
    this.hooks.onExitXR?.(this, st);
  }

  /** Desktop preview: a simulated boxer plays (autoplay) or follows the keyboard. */
  startPreview(kind = 'bot') {
    this.audio.unlock();
    this.mode = 'preview';
    this.previewKind = kind;
    const H = this.settings.heightCm > 0 ? this.settings.heightCm / 100 : 1.75;
    this.botFrame = makeFrame(0.3, 0, -0.2, 0.35);
    this.botProfile = makeProfile({ height: H, stance: this.settings.stance });
    this.views.headMarker.visible = true;
    this.newBot();
    this.startWorkout();
  }

  newBot() {
    const tb = { x: 0, y: 0, z: 0 }, tw = { x: 0, y: 0, z: 0 };
    this.bot = new Boxer({
      profile: this.botProfile,
      skill: this.previewKind === 'keys' ? { ...botSkill('perfect'), skip: 1, dodge: 0 } : botSkill(this.settings.botSkill || 'good'),
      difficulty: this.settings.difficulty,
      seed: (Math.random() * 1e6) | 0,
      targetSource: (tg, t, out) => {
        this.game.targetPos(tg, t, tb);
        bodyToWorld(this.frame, tb, tw);
        return worldToBody(this.botFrame, tw, out);
      },
    });
  }

  stopPreview() {
    this.clock.stop();
    this.audio.suspend();
    this.mode = null;
    this.bot = null;
    this.game = null;
    this.views.clearTargets();
    this.hud.hideButtons();
    this.hud.message(null);
    this.hud.showScore(false);
    this.setState('idle');
  }

  // ------------------------------------------------------------------ flow

  toMenu() {
    this.game = null;
    this.views.clearTargets();
    this.hud.showScore(false);
    this.clock.stop();
    this.needProvisional = true;
    this.setState('menu');
  }

  /** Where punchable buttons go: a little below the eyes, within reach (they tilt to face you). */
  _buttonSpot() { return { y: this.profile.eyeY - 0.26, z: 0.46 }; }

  _menuButtons() {
    const { y, z } = this._buttonSpot();
    const S = this.settings;
    this.hud.setButtons([
      { id: 'workout', label: `WORKOUT\n${S.workout}`, x: -0.32, y, z },
      { id: 'start', label: 'START', x: 0, y, z, accent: true },
      { id: 'level', label: `LEVEL\n${S.difficulty}`, x: 0.32, y, z },
    ]);
    const W = WORKOUTS[S.workout], D = DIFFICULTY[S.difficulty];
    this.hud.message([
      { text: 'VR BOXING', size: 72, color: '#7fd4ff' },
      { text: `${W.label} · ${D.label} · ${S.stance}`, size: 40, bold: false },
      { text: 'Punch a button (or press A / X to start)', size: 34, bold: false, color: '#9fb3d9' },
      { text: 'Blue = left hand · Red = right hand', size: 34, bold: false, color: '#9fb3d9' },
      { text: 'Clear space around you · wrist straps on', size: 30, bold: false, color: '#ffe066' },
    ]);
  }

  /** Begin a new workout (fresh) - calibrate first. */
  startWorkout() {
    const S = this.settings;
    this.planParams = {
      workout: S.workout, difficulty: S.difficulty, stance: S.stance,
      seed: (Date.now() % 100000) + 1, limitSeconds: S.limitSeconds,
    };
    this.plan = buildWorkout(this.planParams);
    if (this.rec) this._finishRecording('restarted');
    this.recStatus = null;
    // Session recording is a development feature: only when the page is served by the dev server
    // (tools/serve.py answers /api/ping). In production nothing is recorded, not even in memory.
    if (this.mode === 'xr' && this.canUpload) {
      const { limitSeconds, botSkill, ...keep } = S;
      this.rec = new Recorder({
        mode: S.emulated ? 'emulated' : 'xr', settings: keep, planParams: this.planParams,
        userAgent: navigator.userAgent, floorKnown: this.floorKnown,
        frameRate: this.session?.frameRate ?? null, env: S.env,
      });
      this.recStatus = null;
    }
    this.game = null;
    this.g = 0;
    this.saved = false;
    this.fresh = true;
    this.views.clearTargets();
    this.hud.hideButtons();
    this._startCalibration();
  }

  _startCalibration() {
    this.calibrator.reset();
    this.calibrator.duration = this.fresh ? 1.5 : 1.0;
    this.hud.showScore(false);
    this.setState('calibrate');
  }

  _calResult(jabReach = 0) {
    const S = this.settings;
    return this.calibrator.result({
      heightOverride: S.heightCm > 0 ? S.heightCm / 100 : 0,
      stance: S.stance, distanceAdjust: (S.distanceCm || 0) / 100, floorKnown: this.floorKnown, jabReach,
    });
  }

  _finishCalibration() {
    const res = this._calResult();
    if (this.fresh) {
      // next: the reach check (a held jab), then the game starts
      this.profile = res.profile;
      this.frame = res.frame;
      placeArena(this.world.arena, this.frame);
      this.hud.layout(this.profile.eyeY);
      this.views.setFeet(this.profile);
      this.reachMeter.reset();
      this.setState('reach');
      return;
    }
    // resuming: keep the body size the targets were built for, just re-anchor position/heading
    const F0 = res.frame;
    this.frame = makeFrame(F0.ox, F0.oy + res.profile.eyeY - this.profile.eyeY, F0.oz, F0.yaw);
    this.game.reanchor();
    this._toCountdown();
  }

  _reach(now) {
    const lead = this.settings.stance === 'southpaw' ? 'right' : 'left';
    const f = this.bi[lead], h = this.bi.head;
    const p = this.reachMeter.add(now, f, h, f.tracked && h.tracked);
    const secs = now - this.stateT;
    this.hud.message([
      { text: 'REACH CHECK', size: 56, color: '#7fd4ff' },
      { text: `Throw a jab with your ${lead.toUpperCase()} hand and hold it out`, size: 40, bold: false },
      { text: 'Arm straight but relaxed - don\'t lock the elbow', size: 34, bold: false, color: '#9fb3d9' },
      { text: secs > 4 ? 'Press A / X to skip' : ' ', size: 30, bold: false, color: '#9fb3d9' },
    ], p);
    if (this.bot && this._botJab !== this.stateT) { this._botJab = this.stateT; this.bot.holdJab(this.botProfile.lead, now); }
    const skip = this.wi.pressed.a || secs > 15;
    if (this.reachMeter.done || skip) this._startGame(this.reachMeter.done ? this.reachMeter.value : 0);
  }

  _startGame(jabReach) {
    const S = this.settings;
    const res = this._calResult(jabReach);
    this.profile = res.profile;
    this.heightSource = res.heightSource;
    this.frame = res.frame;
    const options = { anyHand: S.anyHand, guardCoach: S.guardCoach, weightKg: S.weightKg };
    this.game = new Game({ plan: this.plan, profile: this.profile, options });
    this.rec?.event('game', { planParams: this.planParams, profile: this.profile, options, heightSource: res.heightSource, measuredHeight: res.measuredHeight, reachBest: this.reachMeter.best });
    if (this.bot) this.newBot();
    this._toCountdown();
  }

  _toCountdown() {
    const F = this.frame;
    this.rec?.event('frame', { frame: { ox: F.ox, oy: F.oy, oz: F.oz, yaw: F.yaw }, fresh: !!this.fresh });
    placeArena(this.world.arena, this.frame);
    this.hud.layout(this.profile.eyeY);
    this.views.setFeet(this.profile);
    this.setState('countdown');
    this._lastTick = 4;
  }

  pause() {
    if (!['play', 'countdown', 'calibrate', 'reach'].includes(this.state) || !this.game) {
      if ((this.state === 'calibrate' || this.state === 'reach') && !this.game && this.mode === 'xr') this.toMenu();
      return;
    }
    if (this.state === 'play') this.clock.pause();
    this.wasFresh = this.fresh && this.state !== 'play';
    this.setState('paused');
  }

  /** The player re-centred the view (Meta button hold): put whatever is on screen back in front. */
  _onRecentre() {
    if (this.state === 'menu') this.needProvisional = true;
    else if (this.state === 'paused' || this.state === 'results') this._recentred = true;
    else this.pause();
  }

  /** Re-place the arena in front of the player, keeping their profile (menus only, never mid-play). */
  _placeInFront() {
    const h = this.wi.head;
    if (!this._recentred || !h.tracked) return;
    this._recentred = false;
    this.frame = makeFrame(h.x, h.y - this.profile.eyeY, h.z, h.yaw);
    placeArena(this.world.arena, this.frame);
  }

  resume() {
    if (this.state !== 'paused') return;
    this.fresh = !!this.wasFresh && this.g === 0;
    this._startCalibration();
  }

  endWorkout() {
    if (this.game && !this.game.finished) this.game.finished = true;
    this.clock.stop();
    this._showResults();
  }

  _showResults() {
    const s = this.game.summary();
    this.lastSummary = s;
    if (!this.saved && this.mode === 'xr' && !this.settings.emulated && s.activeTime > 60) {
      addHistory(s);
      this.saved = true;
    }
    this.audio.sfxNow('bell', { times: 3 });
    this.hud.showScore(false);
    const pct = (x) => `${Math.round(x * 100)}%`;
    if (this.rec) this._finishRecording('results', s);
    this._resultLines = [
      { text: this.game.finished && this.g >= this.plan.duration - 0.5 ? 'WORKOUT COMPLETE' : 'WORKOUT ENDED', size: 56, color: '#7fd4ff' },
      { text: `Score ${s.score}   ·   Best combo ${s.maxCombo}`, size: 42 },
      { text: `Accuracy ${pct(s.accuracy)}  (${s.hits}/${s.hits + s.misses})   ·   Dodges ${s.dodged}/${s.dodged + s.bumped}`, size: 34, bold: false },
      { text: `Punches thrown ${s.thrown.total}  ·  avg speed ${s.avgSpeed.toFixed(1)} m/s  ·  max ${s.maxSpeed.toFixed(1)}`, size: 34, bold: false },
      { text: missLine(s), size: 30, bold: false, color: '#9fb3d9' },
      { text: `Guard ${pct(s.guardPct)}   ·   ~${Math.round(s.kcal)} kcal (estimate)   ·   ${fmt(s.activeTime)} active`, size: 34, bold: false },
    ];
    this._showResultLines();
    if (this.mode === 'xr') {
      const { y, z } = this._buttonSpot();
      this.hud.setButtons([
        { id: 'again', label: 'AGAIN', x: -0.18, y, z, accent: true },
        { id: 'menu', label: 'MENU', x: 0.18, y, z },
      ]);
    }
    this.setState('results');
    this.hooks.onResults?.(s, this);
  }

  // ------------------------------------------------------------------ per-frame

  loop(time, xrFrame) {
    const t0 = performance.now();
    const now = t0 / 1000;
    const dt = Math.min(0.1, (t0 - this.lastNow) / 1000);
    this.lastNow = t0;
    this.audio.pump();

    try {
      this._frame(now, dt, xrFrame, time);
    } catch (e) {
      // Never let one error freeze the VR view (a frozen frame in a headset is awful): keep
      // rendering, pause the workout and tell the player.
      if (!this._errShown) { console.error(e); this._errShown = true; }
      if (this.state === 'play') this.clock.pause();
      this.state = 'error';
      this.hud.message([
        { text: 'SOMETHING WENT WRONG', size: 52, color: '#ff6b6b' },
        { text: String(e.message || e).slice(0, 60), size: 30, bold: false },
        { text: 'Exit VR (Meta button) and reload the page', size: 34, bold: false },
      ]);
    }
    if (!this.renderer.xr.isPresenting) this._desktopCamera();
    this.renderer.render(this.world.scene, this.camera);

    const ms = performance.now() - t0;
    const p = this.perf;
    p.frames++; p.ms += ms; if (ms > p.worst) p.worst = ms;
    // frame-to-frame gaps over 30 ms while playing = visible stutter
    if (this.state === 'play' && dt > 0.03) p.hitches = (p.hitches || 0) + 1;
  }

  _frame(now, dt, xrFrame, time) {
    this._gUpdated = null;
    this.hooks.beforeFrame?.(this, now);
    if (xrFrame) readXR(xrFrame, this.renderer.xr.getReferenceSpace(), this.wi, !!this.settings.emulated);
    else if (this.mode === 'preview' && this.bot) this._botInput(now);

    const wi = this.wi, bi = this.bi;
    for (const k of ['head', 'left', 'right']) {
      worldToBody(this.frame, wi[k], bi[k]);
      bi[k].tracked = wi[k].tracked;
    }

    // B / Y: out of calibration, the reach check or the countdown (pause, or back to the menu)
    if (this.wi.pressed.b && ['calibrate', 'reach', 'countdown'].includes(this.state)) this.pause();
    if (this.state === 'paused' || this.state === 'results') this._placeInFront();

    switch (this.state) {
      case 'menu': this._menu(now, dt); break;
      case 'calibrate': this._calibrate(now); break;
      case 'reach': this._reach(now); break;
      case 'countdown': this._countdown(now); break;
      case 'play': this._play(now); break;
      case 'paused': this._paused(now, dt); break;
      case 'results': this._results(now, dt); break;
      default: break;
    }

    if (this.rec) {
      this.rec.frame({
        now, xt: time / 1000, dt, g: this._gUpdated, aud: this.audio.ok && this.audio.ctx.state === 'running' ? this.audio.now() : null,
        state: this.state, wi, trust: !!this.settings.emulated,
      });
    }

    this.views.updateGloves(wi, this.game && this.state === 'play' ? this.game : null);
    this.views.updateEffects(dt);
    if (this.game) this.views.updateTargets(this.game, this.g);
  }

  _botInput(now) {
    const bt = this.state === 'play' || this.state === 'paused' ? this.g : now;
    if (this.state === 'play') this.bot.observe(this.g, this.game.targets);
    const p = this.bot.pose(bt);
    for (const k of ['head', 'left', 'right']) {
      bodyToWorld(this.botFrame, p[k], this.wi[k]);
      this.wi[k].tracked = p[k].tracked;
    }
    this.wi.head.yaw = this.botFrame.yaw;
    this.wi.head.tracked = true;
    this.views.headMarker.position.set(this.wi.head.x, this.wi.head.y + 0.05, this.wi.head.z);
    // gloves face forward: give the grip orientation a forward-facing glove would have
    const q = this._q || (this._q = new THREE.Quaternion()), gq = this._gq || (this._gq = new THREE.Quaternion());
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.botFrame.yaw);
    for (const h of ['left', 'right']) {
      gripQuatFor(h, q, gq);
      Object.assign(this.wi[h].q, { x: gq.x, y: gq.y, z: gq.z, w: gq.w });
    }
  }

  _desktopCamera() {
    const P = this.profile;
    const arena = this.world.arena;
    if (this.view === 'first' && this.mode === 'preview') {
      const h = this.wi.head;
      this.camera.position.set(h.x, h.y, h.z);
      this._v.set(0, P.eyeY - 0.1, -3);
    } else {
      this._v.set(0.55, P.eyeY + 0.5, 1.6);
      arena.localToWorld(this._v);
      this.camera.position.copy(this._v);
      this._v.set(0, P.eyeY - 0.2, -1.6);
    }
    arena.localToWorld(this._v);
    this.camera.lookAt(this._v);
  }

  _menu(now, dt) {
    const h = this.wi.head;
    if (this.needProvisional) {
      // wait for a few stable head frames (the very first pose can be a default/placeholder)
      this._menuHeadFrames = h.tracked ? (this._menuHeadFrames || 0) + 1 : 0;
      if (!h.tracked) {
        this.hud.message([
          { text: 'LOOKING FOR TRACKING', size: 56, color: '#7fd4ff' },
          { text: 'Turn on the lights and look around the room', size: 36, bold: false },
        ]);
      }
      if (this._menuHeadFrames < 10) return;
      this._menuHeadFrames = 0;
      // provisional placement in front of wherever the player is looking
      const measured = h.y / 0.936;
      const H = this.settings.heightCm > 0 ? this.settings.heightCm / 100
        : this.floorKnown && measured > 1.3 && measured < 2.2 ? measured : 1.72;
      this.profile = makeProfile({ height: H, stance: this.settings.stance });
      this.frame = makeFrame(h.x, h.y - this.profile.eyeY, h.z, h.yaw);
      placeArena(this.world.arena, this.frame);
      this.hud.layout(this.profile.eyeY);
      this.views.setFeet(this.profile);
      this.needProvisional = false;
      this._menuButtons();
      return;
    }
    let id = this.hud.updateButtons(this.bi, dt, now);
    if (this.wi.pressed.a) id = 'start';
    if (!id) return;
    this.audio.sfxNow('button');
    this._haptic('both', 0.4, 30);
    const S = this.settings;
    if (id === 'workout') S.workout = WORKOUT_KEYS[(WORKOUT_KEYS.indexOf(S.workout) + 1) % WORKOUT_KEYS.length];
    if (id === 'level') S.difficulty = LEVEL_KEYS[(LEVEL_KEYS.indexOf(S.difficulty) + 1) % LEVEL_KEYS.length];
    if (id === 'workout' || id === 'level') { this.hooks.onSettings?.(S); this._menuButtons(); }
    if (id === 'start') this.startWorkout();
  }

  _calibrate(now) {
    const h = this.wi.head;
    const p = h.tracked ? this.calibrator.add(now, h, h.yaw) : 0;
    this.hud.message([
      { text: this.fresh ? 'GET IN POSITION' : 'RESUMING', size: 56, color: '#7fd4ff' },
      { text: 'Stand tall and look straight ahead', size: 40, bold: false },
      { text: 'Hands up in your guard', size: 40, bold: false },
      { text: this.calibrator.restarts ? 'Hold still...' : ' ', size: 34, bold: false, color: '#ffe066' },
    ], p);
    if (this.calibrator.done(now)) this._finishCalibration();
  }

  _countdown(now) {
    const left = 3 - (now - this.stateT);
    const n = Math.ceil(left);
    if (n !== this._lastTick && n > 0) { this._lastTick = n; this.audio.sfxNow('tick'); }
    const D = DIFFICULTY[this.plan.difficulty];
    this.hud.message([
      { text: String(Math.max(1, n)), size: 160, color: '#ffe066' },
      { text: this.fresh ? `${WORKOUTS[this.plan.workout].label} · ${D.label}` : 'Get ready', size: 40, bold: false },
      { text: this.fresh ? 'Get in your stance' : ' ', size: 34, bold: false },
      { text: this.heightSource && this.fresh ? `Body ${this.profile.height.toFixed(2)} m (${this.heightSource})  ·  reach ${Math.round(this.profile.jabReach * 100)} cm (${this.profile.jabReachSource})` : ' ', size: 30, bold: false, color: '#9fb3d9' },
    ]);
    if (left <= 0) {
      this.audio.sfxNow('go');
      this.hud.message(null);
      this.hud.showScore(true);
      if (this.fresh) { this.clock.start(0, this.plan); this.g = 0; this.fresh = false; }
      else { this.game.forgive(this.g); this.clock.resume(); }
      this.setState('play');
    }
  }

  _play(now) {
    const game = this.game;
    this.g = this.clock.tick();
    game.update(this.g, this.bi);
    this._gUpdated = this.g;
    for (const ev of game.drainEvents()) this._onEvent(ev);
    if (this.state !== 'play') return;     // finished inside the event handler
    const seg = game.segment;
    if (seg) {
      this.hud.setScore({
        score: game.score, combo: game.combo, mult: game.multiplier,
        label: seg.label, time: fmt(game.timeLeft(this.g)),
      });
      if (seg.kind === 'rest') {
        const left = game.timeLeft(this.g);
        const next = game.plan.segments[seg.index + 1];
        this.hud.message([
          { text: seg.label.toUpperCase(), size: 60, color: '#7fd4ff' },
          { text: fmt(left), size: 120 },
          { text: TIPS[seg.index % TIPS.length], size: 36, bold: false },
          { text: next ? `Next: ${next.label}` : ' ', size: 32, bold: false, color: '#9fb3d9' },
        ]);
      } else if (this.g - seg.start < 1.6) {
        this.hud.message([{ text: seg.label.toUpperCase(), size: 80, color: '#ffe066' }]);
      } else this.hud.message(null);
    }
    if (this.wi.pressed.b) this.pause();
  }

  _onEvent(ev) {
    const tg = ev.target;
    const at = this._w;
    if (this.rec && ev.type !== 'spawn') {
      this.rec.event('game:' + ev.type, {
        t: ev.t, id: tg?.id, num: tg?.num, kind: tg?.kind, hand: ev.hand, reason: ev.reason,
        speed: ev.speed, quality: ev.quality, power: ev.power, offset: ev.offset,
      });
    }
    if (tg) this.game.targetPos(tg, this.g, at);
    switch (ev.type) {
      case 'hit':
        this.views.burst(at, ev.hand, ev.power);
        this.views.flashGlove(ev.hand, ev.power);
        this.views.word(ev.power ? 'power' : ev.quality, at);
        this.audio.sfxNow('hit', { power: ev.power, perfect: ev.quality === 'perfect' });
        this._haptic(ev.hand, ev.power ? 1.0 : 0.6, ev.power ? 60 : 35);
        break;
      case 'miss':
        this.views.word(ev.reason === 'wrongType' ? 'want_' + tg.type : ev.reason || 'miss', at);
        this.audio.sfxNow(ev.reason ? 'wrong' : 'miss');
        break;
      case 'dodge':
        this.views.word('dodge', { x: 0, y: this.profile.eyeY + 0.15, z: 1.0 });
        this.audio.sfxNow('dodge');
        break;
      case 'bump':
        this.views.word('bump', { x: 0, y: this.profile.eyeY + 0.15, z: 1.0 });
        this.audio.sfxNow('bump');
        this._haptic('both', 0.8, 150);
        break;
      case 'handsUp':
        this.views.word('handsUp', { x: 0, y: this.profile.eyeY - 0.05, z: 0.9 });
        this.audio.sfxNow('nudge');
        this._haptic('both', 0.3, 60);
        break;
      case 'segment':
        if (ev.segment.kind === 'round' || ev.segment.kind === 'warmup') this.audio.sfxNow('bell');
        else if (ev.segment.index > 0) this.audio.sfxNow('bell', { times: ev.segment.kind === 'rest' ? 3 : 1 });
        break;
      case 'finished':
        this.clock.stop();
        this._showResults();
        break;
      default: break;
    }
  }

  _paused(now, dt) {
    if (!this._pauseShown || this._pauseShown !== this.stateT) {
      this._pauseShown = this.stateT;
      this.hud.message([
        { text: 'PAUSED', size: 72, color: '#ffe066' },
        { text: 'Punch RESUME or press A / X', size: 38, bold: false },
        { text: 'Check your space is clear before you continue', size: 32, bold: false, color: '#9fb3d9' },
      ]);
      if (this.mode === 'xr') {
        const { y, z } = this._buttonSpot();
        this.hud.setButtons([
          { id: 'resume', label: 'RESUME', x: -0.18, y, z, accent: true },
          { id: 'end', label: 'END', x: 0.18, y, z },
        ]);
      }
    }
    if (this.session && this.session.visibilityState !== 'visible') return;
    let id = this.hud.updateButtons(this.bi, dt, now);
    if (this.wi.pressed.a) id = 'resume';
    if (!id) return;
    this.audio.sfxNow('button');
    this.hud.hideButtons();
    if (id === 'resume') this.resume();
    if (id === 'end') this.endWorkout();
  }

  _results(now, dt) {
    if (this.mode !== 'xr') return;
    const id = this.hud.updateButtons(this.bi, dt, now);
    if (!id) return;
    this.audio.sfxNow('button');
    this.hud.hideButtons();
    if (id === 'again') this.startWorkout();
    if (id === 'menu') this.toMenu();
  }

  _showResultLines() {
    if (!this._resultLines) return;
    const st = this.recStatus;
    const line = !st ? ' ' : st === 'sending' ? 'Saving session recording to your computer...'
      : st.startsWith('saved') ? `Session recording saved: ${st.slice(6)}` : `Session recording not saved (${st})`;
    this.hud.message([...this._resultLines, { text: line, size: 28, bold: false, color: '#9fb3d9' }]);
  }

  /** Stop recording and send it to the computer serving the game. */
  _finishRecording(reason, summary) {
    const rec = this.rec;
    this.rec = null;
    if (!rec || rec.n < 30) return;
    rec.event('end', { reason, summary: summary || this.game?.summary?.() || null, perf: { ...this.perf } }, performance.now() / 1000);
    if (!this.canUpload) { this.recStatus = 'no recording server'; this._showResultLinesIfResults(); return; }
    this.recStatus = 'sending';
    this._showResultLinesIfResults();
    uploadRecording(rec.encode({ endReason: reason }), rec.meta.mode)
      .then((name) => { this.recStatus = 'saved ' + name; })
      .catch((e) => { this.recStatus = String(e.message || e).slice(0, 40); console.error(e); })
      .finally(() => { this._showResultLinesIfResults(); this.hooks.onRecordingSaved?.(this.recStatus); });
  }

  _showResultLinesIfResults() { if (this.state === 'results') this._showResultLines(); }

  _haptic(hand, intensity, ms) {
    if (this.session) pulse(this.session, hand, intensity, ms);
  }

  // ---------- keyboard control for the desktop preview ----------
  keyPunch(num) {
    if (this.state !== 'play' || !this.bot) return;
    const hand = num % 2 === 1 ? this.botProfile.lead : (this.botProfile.lead === 'left' ? 'right' : 'left');
    const type = num <= 2 ? 'straight' : num <= 4 ? 'hook' : 'uppercut';
    // aim at the nearest matching target if one is close in time, else at a default pad spot
    let best = null;
    for (const tg of this.game.active) {
      if (tg.state !== 'active' || tg.isObstacle || tg.hand !== hand) continue;
      const dtt = tg.hitTime - this.g;
      if (dtt > -0.2 && dtt < 0.6 && (!best || Math.abs(dtt) < Math.abs(best.hitTime - this.g))) best = tg;
    }
    const tc = this.g + 0.12;
    const aim = { x: 0, y: 0, z: 0 };
    if (best) this.bot.targetSource(best, tc, aim);
    else {
      const side = hand === 'left' ? -1 : 1;
      Object.assign(aim, { x: side * 0.12, y: this.botProfile.chinY, z: 0.45 });
    }
    this.bot.punchAt(hand, type, aim, tc, this.g);
  }

  keyDodge(kind) {
    if (this.state === 'play' && this.bot) this.bot.dodgeNow(kind, this.g);
  }
}

function botSkill(name) { return SKILLS[name] || SKILLS.good; }

/** Why pads were missed, as a coaching line for the results screen. */
function missLine(s) {
  const parts = [[s.early, 'too early'], [s.short, 'too short'], [s.wrongType, 'wrong punch'], [s.wrongHand, 'wrong hand'], [s.weak, 'too slow']]
    .filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  return parts.length ? `Misses: ${parts.join('  ·  ')}` : ' ';
}

async function uploadRecording(bytes, mode) {
  let body = bytes, gz = 0;
  if (typeof CompressionStream !== 'undefined') {
    body = await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    gz = 1;
  }
  const r = await fetch(`/api/recordings?mode=${encodeURIComponent(mode)}&gz=${gz}`, {
    method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' },
  });
  if (!r.ok) throw new Error('upload failed: HTTP ' + r.status);
  return (await r.json()).name;
}
