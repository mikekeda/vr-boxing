// Simulated boxer: produces head + fist positions over time, like a real player would.
// Used by the automated tests, the desktop preview ("bot plays") and the emulated-Quest dry run.
// Motion model: minimum-jerk trajectories (how human reaching/punching actually accelerates),
// limited by arm reach from the shoulder, with configurable timing/aim errors and tracking glitches.
import { minJerk, clamp } from '../core/vec.js';
import { DIFFICULTY, REQUIRED_DIR } from '../core/config.js';
import { makeRng } from '../core/rng.js';

export const SKILLS = {
  perfect: { timingSigma: 0.015, aimSigma: 0.012, speed: 1.0, wrongHand: 0, wrongType: 0, skip: 0, dodge: 1, guard: true, glitchRate: 0, noise: 0.0005 },
  good: { timingSigma: 0.04, aimSigma: 0.03, speed: 0.9, wrongHand: 0.03, wrongType: 0.03, skip: 0.02, dodge: 0.92, guard: true, glitchRate: 0, noise: 0.001 },
  beginner: { timingSigma: 0.09, aimSigma: 0.06, speed: 0.7, wrongHand: 0.1, wrongType: 0.12, skip: 0.08, dodge: 0.6, guard: false, glitchRate: 0, noise: 0.001 },
  lazy: { timingSigma: 0.03, aimSigma: 0.02, speed: 0.17, wrongHand: 0, wrongType: 0, skip: 0, dodge: 1, guard: true, glitchRate: 0, noise: 0.0005 },
  wrongHands: { timingSigma: 0.015, aimSigma: 0.012, speed: 1.0, wrongHand: 1, wrongType: 0, skip: 0, dodge: 1, guard: true, glitchRate: 0, noise: 0.0005 },
  wrongTypes: { timingSigma: 0.015, aimSigma: 0.012, speed: 1.0, wrongHand: 0, wrongType: 1, skip: 0, dodge: 1, guard: true, glitchRate: 0, noise: 0.0005 },
  idle: { timingSigma: 0, aimSigma: 0, speed: 1, wrongHand: 0, wrongType: 0, skip: 1, dodge: 0, guard: true, glitchRate: 0, noise: 0.0005 },
  glitchy: { timingSigma: 0.015, aimSigma: 0.012, speed: 1.0, wrongHand: 0, wrongType: 0, skip: 0, dodge: 1, guard: true, glitchRate: 0.5, noise: 0.002 },
  // Real players judge distance, not the beat: they throw so the punch ends when the pad is at that
  // punch's natural reach ('type').
  human: { timingSigma: 0.03, aimSigma: 0.03, speed: 0.9, wrongHand: 0, wrongType: 0, skip: 0, dodge: 0.95, guard: true, glitchRate: 0, noise: 0.001, reachTiming: 'type' },
  // The habit measured in a real Quest session: every punch is thrown when the pad is at arm's
  // length (~0.6 m from the head), even hooks and uppercuts, which can't reach that far.
  // Timing from the beat, but early and loose, like a real Quest session: hits ~45 ms before the
  // beat, and a quarter of punches 80-190 ms early.
  beatEarly: { timingSigma: 0.06, timingBias: -0.04, aimSigma: 0.03, speed: 0.9, wrongHand: 0, wrongType: 0, skip: 0, dodge: 0.95, guard: true, glitchRate: 0, noise: 0.001 },
  armsLength: { timingSigma: 0.03, aimSigma: 0.03, speed: 0.9, wrongHand: 0, wrongType: 0, skip: 0, dodge: 0.95, guard: true, glitchRate: 0, noise: 0.001, reachTiming: 'arm' },
};

// How far from the eyes a real player's fist ends each punch type, as a fraction of height
// (recorded Quest session, 1.70 m: jab/cross ~63 cm, hooks 34-44 cm, uppercuts 27-30 cm).
export const NATURAL_REACH = { straight: 0.37, hook: 0.235, uppercut: 0.175 };
const ARMS_LENGTH = 0.355;

/**
 * How a player stands and moves after calibration (body frame offsets, m). Calibration is done
 * standing tall; in a boxing stance the head is typically 15-25 cm further forward and 5-8 cm lower,
 * players drift around the room, and lean into straight punches.
 */
export const STANCES = {
  still: { fwd: 0, down: 0, side: 0, wanderX: 0, wanderZ: 0, lean: 0 },
  boxer: { fwd: 0.2, down: 0.07, side: 0.02, wanderX: 0.08, wanderZ: 0.06, lean: 0.05 },
};

const SIDE = { left: -1, right: 1 };
const DUR = { straight: 0.17, hook: 0.22, uppercut: 0.2 };

export class Boxer {
  /**
   * @param {object} o
   * @param {object} o.profile  the bot's TRUE body (makeProfile)
   * @param {object|string} o.skill
   * @param {string} o.difficulty  for obstacle depth
   * @param {function} o.targetSource (target, t, out) -> target position in the bot's body frame
   */
  constructor({ profile, skill = 'perfect', difficulty = 'normal', seed = 7, targetSource, body = null, bodyFrom = 0 }) {
    this.P = profile;
    this.body = typeof body === 'string' ? STANCES[body] : body || STANCES.still;
    this.bodyFrom = bodyFrom;            // the stance blends in over 1 s from this time (after calibration)
    this.S = typeof skill === 'string' ? SKILLS[skill] : skill;
    this.D = DIFFICULTY[difficulty] || DIFFICULTY.normal;
    this.rng = makeRng(seed);
    this.targetSource = targetSource;
    this.moves = { left: [], right: [] };
    this.dodges = [];
    this.ptr = 0;
    this.out = {
      head: { x: 0, y: 0, z: 0, tracked: true },
      left: { x: 0, y: 0, z: 0, tracked: true },
      right: { x: 0, y: 0, z: 0, tracked: true },
    };
    this.glitch = { left: { until: -1, nextAt: 0, jump: false }, right: { until: -1, nextAt: 0, jump: false } };
    this.planned = 0;
    this._tmp = { x: 0, y: 0, z: 0 };
  }

  // ---------- planning ----------

  /** Look at upcoming targets (sorted by hitTime) and plan movements ~0.8 s ahead. */
  observe(t, targets) {
    while (this.ptr < targets.length && targets[this.ptr].hitTime <= t + 0.8) {
      const tg = targets[this.ptr++];
      if (tg.hitTime < t + 0.12) continue;              // too late to react
      if (tg.isObstacle) this._planDodge(tg); else this._planPunch(tg, t);
    }
  }

  _planDodge(tg) {
    if (!this.rng.chance(this.S.dodge)) return;
    const kind = tg.kind;
    const amp = kind === 'duck' ? this.D.duckDepth + 0.06 : this.D.slipDist + 0.05;
    this.dodges.push({ kind, tA: tg.hitTime - 0.5, tB: tg.hitTime + 0.15, amp });
  }

  _planPunch(tg, now) {
    const S = this.S, rng = this.rng;
    if (rng.chance(S.skip)) return;
    let hand = tg.hand;
    if (rng.chance(S.wrongHand)) hand = hand === 'left' ? 'right' : 'left';
    let type = tg.type;
    if (rng.chance(S.wrongType)) type = type === 'straight' ? 'hook' : 'straight';
    let tc = tg.hitTime;
    if (S.reachTiming) tc = this._reachTime(tg, type);
    tc += rng.gauss() * S.timingSigma + (S.timingBias || 0);
    if (tc < now + 0.1) tc = now + 0.1;
    const aim = this.targetSource(tg, tc, { x: 0, y: 0, z: 0 });
    aim.x += rng.gauss() * S.aimSigma; aim.y += rng.gauss() * S.aimSigma; aim.z += rng.gauss() * S.aimSigma * 0.5;
    this.punchAt(hand, type, aim, tc, now);
    this.planned++;
  }

  /**
   * Plan a punch of `type` with `hand` whose path reaches `aim` (body frame) at time tc.
   * Paths are smooth curves through key points:
   *   straight: guard -> aim -> follow-through
   *   hook:     guard -> wide point outside -> aim -> across the body
   *   uppercut: guard -> dip below the pad -> aim -> up
   */
  /** When the pad is at this punch's natural reach (a player's eye judges distance, not the beat). */
  _reachTime(tg, type) {
    const reach = (this.S.reachTiming === 'arm' ? ARMS_LENGTH : NATURAL_REACH[type]) * this.P.height;
    const p = { x: 0, y: 0, z: 0 }, b = { x: 0, y: 0, z: 0 };
    for (let t = tg.hitTime - 0.6; t <= tg.hitTime + 0.25; t += 0.01) {
      this.targetSource(tg, t, p);
      this.bodyOffset(t, b);
      if (Math.hypot(p.x - b.x, p.y - b.y - this.P.eyeY, p.z - b.z) <= reach) return t;
    }
    return tg.hitTime + 0.25;
  }

  /** Where the body is relative to where it stood at calibration (stance, drifting around). */
  bodyOffset(t, out) {
    const B = this.body;
    const k = minJerk((t - this.bodyFrom) / 1.0);
    out.x = (B.side + B.wanderX * Math.sin(t * 0.27)) * k;
    out.y = -B.down * k;
    out.z = (B.fwd + B.wanderZ * Math.sin(t * 0.37 + 1)) * k;
    return out;
  }

  /** Throw a jab and hold it out (the reach measurement at setup). */
  holdJab(hand, t, hold = 1.5) {
    const o = this.bodyOffset(t + 0.3, { x: 0, y: 0, z: 0 });
    const aim = { x: o.x + SIDE[hand] * 0.1, y: this.P.eyeY + o.y - 0.08, z: o.z + 1.2 };
    const m = this.punchAt(hand, 'straight', aim, t + 0.3, t);
    m.hold = hold;
    return m;
  }

  punchAt(hand, type, aim, tc, now = -Infinity) {
    const side = SIDE[hand];
    const dur = DUR[type] / this.S.speed;
    const retract = Math.min(0.6, 0.22 / this.S.speed);
    const bo = this.bodyOffset(tc, { x: 0, y: 0, z: 0 });
    const sh = { x: side * this.P.shoulderX + bo.x, y: this.P.shoulderY + bo.y, z: this.P.shoulderZ + bo.z };
    const A = clampReach({ ...aim }, sh, this.P.reach);
    const dir = REQUIRED_DIR[type][hand];
    const ft = type === 'straight' ? 0.1 : type === 'hook' ? 0.16 : 0.12;
    const E = clampReach({ x: A.x + dir.x * ft, y: A.y + dir.y * ft, z: A.z + dir.z * ft }, sh, this.P.reach);
    if (type !== 'straight') {
      // a bent-arm punch can't reach as far as a straight one: limit it to its natural reach
      const head = { x: bo.x, y: this.P.eyeY + bo.y, z: bo.z }, lim = NATURAL_REACH[type] * this.P.height;
      clampReach(A, head, lim); clampReach(E, head, lim);
    }
    let W = null;
    if (type === 'hook') W = { x: A.x + side * 0.2, y: A.y + 0.02, z: A.z - 0.08 };
    if (type === 'uppercut') W = { x: A.x, y: A.y - 0.18, z: A.z - 0.08 };

    const list = this.moves[hand];
    const prev = list[list.length - 1];
    let tStart = tc - 0.6 * dur;
    let m = null;
    for (let iter = 0; iter < 3; iter++) {
      if (prev && tStart < prev.tStart + prev.dur + 0.02) tStart = prev.tStart + prev.dur + 0.02;
      const P0 = this.handPos(hand, tStart, { x: 0, y: 0, z: 0 });
      m = makePath(W ? [P0, W, A, E] : [P0, A, E], W ? 2 : 1);
      tStart = tc - invMinJerk(m.sAim) * dur;
    }
    if (prev && tStart < prev.tStart + prev.dur + 0.02) tStart = prev.tStart + prev.dur + 0.02;
    if (tStart < now) tStart = now;   // a slow puncher can't start a punch in the past
    // The path must start exactly where the hand is at the final start time, or the bot "teleports".
    const P0 = this.handPos(hand, tStart, { x: 0, y: 0, z: 0 });
    m = makePath(W ? [P0, W, A, E] : [P0, A, E], W ? 2 : 1);
    Object.assign(m, { type, tStart, dur, retract, E });
    while (list.length && list[list.length - 1].tStart >= tStart) list.pop();
    list.push(m);
    return m;
  }

  /** Dodge immediately (keyboard / manual control). */
  dodgeNow(kind, t) {
    const amp = kind === 'duck' ? this.D.duckDepth + 0.06 : this.D.slipDist + 0.05;
    this.dodges.push({ kind, tA: t, tB: t + 0.7, amp });
  }

  // ---------- evaluation ----------

  headPos(t, out) {
    const P = this.P;
    const b = this.bodyOffset(t, this._bo || (this._bo = { x: 0, y: 0, z: 0 }));
    out.x = b.x + 0.008 * Math.sin(t * 1.7);
    out.y = b.y + P.eyeY + 0.006 * Math.sin(t * 2.3);
    out.z = b.z + 0.006 * Math.sin(t * 1.1);
    // leaning into straight punches
    if (this.body.lean) {
      for (const h of ['left', 'right']) {
        const l = this.moves[h], m = l[l.length - 1];
        if (!m || m.type !== 'straight' || m.hold) continue;
        const u = (t - m.tStart) / (m.dur + m.retract);
        if (u > 0 && u < 1) out.z += this.body.lean * Math.sin(Math.PI * u);
      }
    }
    for (const d of this.dodges) {
      if (t < d.tA || t > d.tB + 0.35) continue;
      const k = minJerk((t - d.tA) / 0.3) - minJerk((t - d.tB) / 0.3);
      if (d.kind === 'duck') { out.y -= d.amp * k; out.z += 0.04 * k; }
      else out.x += (d.kind === 'slipL' ? -1 : 1) * d.amp * k;
    }
    return out;
  }

  guard(hand, t, out = { x: 0, y: 0, z: 0 }) {
    this.headPos(t, out);
    const side = SIDE[hand];
    if (this.S.guard) {
      out.x += side * 0.13 + 0.01 * Math.sin(t * 3 + side);
      out.y += -0.13 + 0.01 * Math.sin(t * 2.6 + side);
      out.z += 0.18;
    } else {
      out.x += side * 0.22; out.y += -0.45; out.z += 0.12;
    }
    return out;
  }

  handPos(hand, t, out) {
    const list = this.moves[hand];
    let m = null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].tStart <= t) { m = list[i]; break; }
    if (!m) return this.guard(hand, t, out);
    const u = (t - m.tStart) / m.dur;
    if (u <= 1) return evalPath(m, minJerk(u), out);
    if (m.hold && t - m.tStart - m.dur < m.hold) { out.x = m.E.x; out.y = m.E.y; out.z = m.E.z; return out; }
    const r = (t - m.tStart - m.dur - (m.hold || 0)) / m.retract;
    const g = this.guard(hand, t, this._tmp);
    if (r >= 1) { out.x = g.x; out.y = g.y; out.z = g.z; return out; }
    const k = minJerk(r);
    out.x = m.E.x + (g.x - m.E.x) * k;
    out.y = m.E.y + (g.y - m.E.y) * k;
    out.z = m.E.z + (g.z - m.E.z) * k;
    return out;
  }

  /** Full pose at time t (body frame of the bot), including sensor noise and tracking glitches. */
  pose(t) {
    const o = this.out, S = this.S, rng = this.rng;
    this.headPos(t, o.head);
    for (const h of ['left', 'right']) {
      const f = o[h];
      this.handPos(h, t, f);
      f.x += rng.gauss() * S.noise; f.y += rng.gauss() * S.noise; f.z += rng.gauss() * S.noise;
      f.tracked = true;
      const g = this.glitch[h];
      if (S.glitchRate > 0) {
        if (t >= g.nextAt && t > g.until) {
          // lose tracking for 50-300 ms, then re-acquire with a jump on the first frame
          g.until = t + rng.range(0.05, 0.3);
          g.jump = true;
          g.nextAt = g.until + -Math.log(1 - rng.next()) / S.glitchRate;
        }
        if (t <= g.until) f.tracked = false;
        else if (g.jump) { g.jump = false; f.z += 0.6; f.x += 0.2; } // bad first sample after re-acquire
      }
    }
    // prune old moves
    for (const h of ['left', 'right']) {
      const l = this.moves[h];
      while (l.length > 2 && l[1].tStart + l[1].dur + l[1].retract < t - 1) l.shift();
    }
    while (this.dodges.length && this.dodges[0].tB + 1 < t) this.dodges.shift();
    return o;
  }
}

function segLen(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }

/** Catmull-Rom curve through pts, parameterised 0..1 by chord length. */
function makePath(pts, aimIndex) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + segLen(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1] || 1;
  for (let i = 0; i < cum.length; i++) cum[i] /= total;
  return { pts, cum, sAim: cum[aimIndex] };
}

function evalPath(m, s, out) {
  const { pts, cum } = m;
  const n = pts.length;
  let i = 0;
  while (i < n - 2 && s > cum[i + 1]) i++;
  const span = cum[i + 1] - cum[i] || 1;
  const u = Math.min(1, Math.max(0, (s - cum[i]) / span));
  const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
  const u2 = u * u, u3 = u2 * u;
  for (const k of ['x', 'y', 'z']) {
    out[k] = 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3);
  }
  return out;
}

function clampReach(p, sh, reach) {
  const dx = p.x - sh.x, dy = p.y - sh.y, dz = p.z - sh.z;
  const d = Math.hypot(dx, dy, dz);
  if (d > reach) { const k = reach / d; p.x = sh.x + dx * k; p.y = sh.y + dy * k; p.z = sh.z + dz * k; }
  return p;
}

function invMinJerk(s) {
  s = clamp(s, 0, 1);
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (minJerk(m) < s) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
