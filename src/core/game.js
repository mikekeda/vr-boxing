// The game rules. Pure logic: no rendering, no WebXR, no audio. Feed it body-frame poses and a
// game time each frame; read back events (hit, miss, dodge, ...) and stats.
import { C, DIFFICULTY, REQUIRED_DIR, targetSpot } from './config.js';
import { FistTracker } from './fist.js';
import { segmentHitsSphere } from './vec.js';

// 1: pads placed from the calibration spot. 2: pads follow the player's stance, placed by jab reach.
// 3: slow steady final approach, TOO EARLY detection. 4: one constant pad speed, 50 ms hit lead.
export const RULES_VERSION = 4;

const HANDS = ['left', 'right'];
const SIDE = { left: -1, right: 1 };
const c0 = { x: 0, y: 0, z: 0 };
const c1 = { x: 0, y: 0, z: 0 };

export class Game {
  /**
   * @param {object} o
   * @param {object} o.plan     from buildWorkout()
   * @param {object} o.profile  from makeProfile() / Calibrator.result()
   * @param {object} [o.options] { anyHand, guardCoach, weightKg }
   */
  constructor({ plan, profile, options = {} }) {
    this.plan = plan;
    this.P = profile;
    this.D = DIFFICULTY[plan.difficulty] || DIFFICULTY.normal;
    this.opt = { anyHand: false, guardCoach: true, weightKg: 75, ...options };
    this.targets = plan.events.map((ev) => this._makeTarget(ev));
    this.next = 0;
    this.active = [];
    this.events = [];
    this._spare = [];
    this.trackers = { left: new FistTracker('left'), right: new FistTracker('right') };
    this.head = { x: 0, y: profile.eyeY, z: 0 };
    this.headTracked = true;
    // where the player is now, relative to the calibration spot (see C.ANCHOR_*)
    this.anchor = { x: 0, y: 0, z: 0 };
    this._snapAnchor = true;
    this.lastT = null;
    this.segIndex = -1;
    this.segment = null;
    this.finished = false;
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.stats = {
      targets: 0, hits: 0, misses: 0, perfect: 0, great: 0, good: 0, power: 0,
      weak: 0, wrongHand: 0, wrongType: 0, early: 0, short: 0,
      obstacles: 0, dodged: 0, bumped: 0,
      landed: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 },
      thrown: { total: 0, straight: 0, hook: 0, uppercut: 0, other: 0 },
      speedSum: 0, maxSpeed: 0,
      guardTime: 0, guardGood: 0, handsUpNudges: 0,
      activeTime: 0, kcal: 0, glitches: 0,
    };
    for (const ev of plan.events) if (ev.kind === 'punch') this.stats.targets++; else this.stats.obstacles++;
    this.pd = {
      left: { active: false, start: 0, endT: -9, peak: 0, vx: 0, vy: 0, vz: 0 },
      right: { active: false, start: 0, endT: -9, peak: 0, vx: 0, vy: 0, vz: 0 },
    };
    this.punchTimes = [];
    this.badGuardSince = null;
    this.lastNudge = -99;
  }

  _makeTarget(ev) {
    const P = this.P, D = this.D;
    const A = this.plan.approach;
    const t = {
      id: ev.id, ev, kind: ev.kind, isObstacle: ev.kind !== 'punch',
      num: ev.num, hand: ev.hand, type: ev.type,
      hitTime: ev.time, spawnTime: ev.time - A,
      spot: { x: 0, y: 0, z: 0 },
      state: 'pending', resolvedAt: null,
      inside: { left: false, right: false },
      pending: { left: null, right: null },
      lock: null,          // anchor this target was locked to (null: follows the live anchor)
      near: null,          // closest approach of the right hand's punch: { d, t }
      earlyAt: null,       // when a punch before the beat would have hit the pad at its beat spot
      missReason: null,
    };
    if (ev.kind === 'punch') {
      targetSpot(P, ev.type, ev.hand, ev.jx || 0, ev.jy || 0, t.spot);
    } else if (ev.kind === 'duck') {
      // head top is ~12 cm above the eyes; the bar's underside is just low enough to require the duck
      t.spot.y = P.eyeY - D.duckDepth + 0.12 + 0.05;
      t.barBottom = t.spot.y - 0.05;
    } else {
      const s = ev.kind === 'slipL' ? 1 : -1;   // slipL: wall on the right, move head left
      const inner = s * (-D.slipDist + C.HEAD_RADIUS);
      t.wallInner = inner;
      t.spot.x = inner + s * 0.4;
      t.spot.y = P.eyeY - 0.05;
    }
    return t;
  }

  /**
   * How far a target still is beyond its strike point at time t. Everything flies at one constant
   * speed; after the beat obstacles fly on past you, pads ease to a stop within SETTLE_DIST.
   */
  _approach(tg, t) {
    const tau = tg.hitTime - t;
    if (tau >= 0 || tg.isObstacle) return C.PAD_SPEED * tau;
    return C.SETTLE_DIST * (Math.exp(tau * C.PAD_SPEED / C.SETTLE_DIST) - 1);
  }

  /** Position of a target at time t (body frame), placed relative to where the player is. */
  targetPos(tg, t, out) {
    const a = tg.lock || this.anchor;
    out.x = tg.spot.x + a.x;
    out.y = tg.spot.y + (tg.kind === 'duck' ? 0 : a.y);   // duck depth is measured from standing height
    out.z = tg.spot.z + a.z + this._approach(tg, t);
    return out;
  }

  /** The play area moved (resumed after a pause and re-calibrated): re-centre on the player. */
  reanchor() { this._snapAnchor = true; }

  _followHead(t, dt) {
    if (!this.headTracked) return;
    const P = this.P, h = this.head, a = this.anchor;
    const tx = h.x, ty = h.y - P.eyeY, tz = h.z;
    if (this._snapAnchor) {
      this._snapAnchor = false;
      a.x = tx; a.y = ty; a.z = tz;
    } else {
      // a dodge is not a stance change: hold still around obstacles
      for (const tg of this.active) {
        if (tg.isObstacle && Math.abs(t - tg.hitTime) < C.OBSTACLE_FREEZE) return;
      }
      const k = 1 - Math.exp(-Math.min(dt, 0.1) / C.ANCHOR_TAU);
      a.x += (tx - a.x) * k; a.y += (ty - a.y) * k; a.z += (tz - a.z) * k;
    }
    const M = C.ANCHOR_MAX_XZ;
    a.x = a.x < -M ? -M : a.x > M ? M : a.x;
    a.z = a.z < -M ? -M : a.z > M ? M : a.z;
    a.y = a.y < C.ANCHOR_MIN_Y ? C.ANCHOR_MIN_Y : a.y > C.ANCHOR_MAX_Y ? C.ANCHOR_MAX_Y : a.y;
  }

  /**
   * After a pause, targets that are already close would arrive right after the countdown with no
   * time to react. Clear those (no miss, combo kept). Call just before resuming at time t.
   */
  forgive(t, window = 1.2) {
    let n = 0;
    for (const tg of this.active) {
      if (tg.state === 'active' && tg.hitTime < t + window) {
        tg.state = 'skipped';
        tg.resolvedAt = t;
        n++;
      }
    }
    this.stats.skipped = (this.stats.skipped || 0) + n;
    if (n) this._emit({ type: 'skipped', count: n, t });
    return n;
  }

  get multiplier() { return Math.min(4, 1 + Math.floor(this.combo / 10)); }

  /** Swap out the pending events (no per-frame allocation). */
  drainEvents() {
    const e = this.events;
    this.events = this._spare;   // the array returned last time; the caller is done with it
    this.events.length = 0;
    this._spare = e;
    return e;
  }

  _emit(ev) { this.events.push(ev); }

  /**
   * @param {number} t game time (s), must be paused/frozen by the caller while the game is paused
   * @param {object} input { head:{x,y,z,tracked}, left:{x,y,z,tracked}, right:{x,y,z,tracked} } body frame
   */
  update(t, input) {
    if (this.finished) return;
    if (this.lastT !== null && t <= this.lastT) return;
    const t0 = this.lastT === null ? t : this.lastT;
    const dt = t - t0;
    const gap = dt > C.MAX_STEP;
    this.lastT = t;

    if (input.head && input.head.tracked !== false) {
      this.head.x = input.head.x; this.head.y = input.head.y; this.head.z = input.head.z;
      this.headTracked = true;
    } else this.headTracked = false;
    if (!gap) this._followHead(t, dt);
    for (const h of HANDS) {
      const f = input[h];
      const tr = this.trackers[h];
      const g0 = tr.glitches;
      tr.update(t, f || c0, f && f.tracked !== false);
      this.stats.glitches += tr.glitches - g0;
    }

    this._updateSegment(t);

    while (this.next < this.targets.length && this.targets[this.next].spawnTime <= t) {
      const tg = this.targets[this.next++];
      tg.state = 'active';
      this.active.push(tg);
      this._emit({ type: 'spawn', target: tg, t });
    }

    // A punch is an attempt at the pad whose beat is nearest in time, not at one it passes on its
    // way (e.g. a wrong-hand punch at the other hand's pad passing the next pad's spot).
    let current = null;
    for (const tg of this.active) {
      if (tg.state === 'active' && !tg.isObstacle && (!current || Math.abs(tg.hitTime - t) < Math.abs(current.hitTime - t))) current = tg;
    }
    for (let i = 0; i < this.active.length; i++) {
      const tg = this.active[i];
      if (tg.state !== 'active') continue;
      if (!tg.lock && t >= tg.hitTime - C.ANCHOR_LOCK) tg.lock = { ...this.anchor };
      if (tg.isObstacle) {
        // it passes the player when it crosses the anchor plane
        if (this._approach(tg, t0) + tg.spot.z > 0 && this._approach(tg, t) + tg.spot.z <= 0) this._resolveObstacle(tg, t);
        continue;
      }
      for (const h of HANDS) {
        const tr = this.trackers[h];
        if (!tr.canHit || gap) { tg.inside[h] = false; continue; }
        this._testPunch(tg, h, tr, t);
        if (tg.state !== 'active') break;
      }
      if (tg.state === 'active' && !gap && tg === current) { this._trackNear(tg, t); this._trackEarly(tg, t); }
      if (tg.state === 'active' && t > tg.hitTime + C.LATE_WINDOW) this._miss(tg, t);
    }

    // drop resolved targets once their exit animation (0.6 s) is over
    let w = 0;
    for (let i = 0; i < this.active.length; i++) {
      const tg = this.active[i];
      if (tg.state === 'active' || t - tg.resolvedAt < 0.6) this.active[w++] = tg;
    }
    this.active.length = w;

    if (!gap) this._updateStats(t, dt);

    if (t >= this.plan.duration) {
      for (const tg of this.active) if (tg.state === 'active') {
        if (tg.isObstacle) this._resolveObstacle(tg, t); else this._miss(tg, t);
      }
      this.finished = true;
      this._emit({ type: 'finished', t, summary: this.summary() });
    }
  }

  _updateSegment(t) {
    const segs = this.plan.segments;
    let i = this.segIndex < 0 ? 0 : this.segIndex;
    while (i < segs.length - 1 && t >= segs[i].end) i++;
    if (i !== this.segIndex) {
      this.segIndex = i;
      this.segment = segs[i];
      this._emit({ type: 'segment', segment: segs[i], t });
    }
  }

  timeLeft(t) { return this.segment ? Math.max(0, this.segment.end - t) : 0; }

  _testPunch(tg, h, tr, t) {
    if (!this._touches(tg, tr, 0) && !this._touches(tg, tr, C.HIT_LEAD)) { tg.inside[h] = false; return; }
    tg.inside[h] = true;

    const req = REQUIRED_DIR[tg.type];
    const dir = req[h];
    const v = tr.vel, vs = tr.speed;
    const cos = vs > 0.3 ? (v.x * dir.x + v.y * dir.y + v.z * dir.z) / vs : -1;
    const handOk = this.opt.anyHand || h === tg.hand;
    const dirOk = cos >= req.cos;
    const peak = tr.peakSpeed();
    const travelled = tr.travelAlong(dir, C.TRAVEL_WINDOW) >= C.MIN_TRAVEL;
    if (handOk && dirOk && travelled && peak >= this.D.minSpeed) {
      this._hit(tg, h, peak, t);
    } else if (vs >= C.FEEDBACK_MIN_SPEED && !tg.pending[h]) {
      // Don't judge yet: a hook's wind-up often brushes the pad moving the "wrong" way before the
      // real hook lands, and a combo's other hand can pass close by. The reason is reported only
      // if the pad ends up missed (see _miss).
      if (!handOk) tg.pending[h] = 'wrongHand';
      else if (this._retracting(tr)) tg.pending[h] = 'retract';   // pad met a fist already coming back
      else tg.pending[h] = !dirOk ? 'wrongType' : 'weak';
    }
  }

  /** Did the fist's path this frame touch the pad (or where the pad will be `lead` s later)? */
  _touches(tg, tr, lead) {
    const R = C.TARGET_RADIUS + C.FIST_RADIUS;
    this.targetPos(tg, tr.prevT + lead, c0);
    this.targetPos(tg, tr.t + lead, c1);
    const ax = tr.prev.x - c0.x, ay = tr.prev.y - c0.y, az = tr.prev.z - c0.z;
    const bx = tr.pos.x - c1.x, by = tr.pos.y - c1.y, bz = tr.pos.z - c1.z;
    return segmentHitsSphere(ax, ay, az, bx, by, bz, R);
  }

  /** Is the fist moving back towards the player (the punch is over)? */
  _retracting(tr) {
    const h = this.head, p = tr.pos, v = tr.vel;
    const dx = h.x - p.x, dy = h.y - p.y, dz = h.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    return (v.x * dx + v.y * dy + v.z * dz) / d > 0.5 * tr.speed;
  }

  /** Closest a punch by the right hand came to this pad (for TOO EARLY / TOO SHORT). */
  _trackNear(tg, t) {
    if (t < tg.hitTime - 0.6) return;
    const tr = this.trackers[tg.hand];
    if (!tr.canHit || tr.speed < 1.2) return;
    const c = this.targetPos(tg, t, c1), p = tr.pos, v = tr.vel;
    const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    if ((v.x * dx + v.y * dy + v.z * dz) / d < 0.5 * tr.speed) return;   // not punching towards it
    if (!tg.near || d < tg.near.d) tg.near = { d, t };
  }

  /**
   * Would this punch, thrown before the beat, have hit the pad where it will be ON the beat (same
   * hand, right direction, real punch)? Then a miss is TOO EARLY: the pad was still on its way.
   */
  _trackEarly(tg, t) {
    if (tg.earlyAt !== null || t >= tg.hitTime || t < tg.hitTime - C.EARLY_LOOK) return;
    const tr = this.trackers[tg.hand];
    if (!tr.canHit || tr.speed < C.FEEDBACK_MIN_SPEED) return;
    const R = C.TARGET_RADIUS + C.FIST_RADIUS;
    const c = this.targetPos(tg, tg.hitTime, c1);
    if (!segmentHitsSphere(tr.prev.x - c.x, tr.prev.y - c.y, tr.prev.z - c.z, tr.pos.x - c.x, tr.pos.y - c.y, tr.pos.z - c.z, R)) return;
    const req = REQUIRED_DIR[tg.type], dir = req[tg.hand], v = tr.vel;
    if ((v.x * dir.x + v.y * dir.y + v.z * dir.z) / tr.speed < req.cos) return;
    if (tr.peakSpeed() < this.D.minSpeed) return;
    tg.earlyAt = t;
  }

  _hit(tg, h, speed, t) {
    tg.state = 'hit';
    tg.resolvedAt = t;
    tg.hitHand = h;
    const off = t - tg.hitTime;
    const a = Math.abs(off);
    const quality = a <= C.PERFECT_WINDOW ? 'perfect' : a <= C.GOOD_WINDOW ? 'great' : 'good';
    const power = speed >= this.D.powerSpeed;
    this.combo++;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    const mult = this.multiplier;
    const points = ((quality === 'perfect' ? 150 : quality === 'great' ? 120 : 100) + (power ? 50 : 0)) * mult;
    this.score += points;
    const s = this.stats;
    s.hits++; s[quality]++; if (power) s.power++;
    s.landed[tg.num]++;
    s.speedSum += speed;
    if (speed > s.maxSpeed) s.maxSpeed = speed;
    this._emit({ type: 'hit', target: tg, hand: h, speed, quality, power, points, combo: this.combo, mult, offset: off, t });
  }

  _miss(tg, t) {
    // If the player did try, say why instead of just "miss" - and say what would have worked.
    const other = tg.hand === 'left' ? 'right' : 'left';
    const own = tg.pending[tg.hand];
    const R = C.TARGET_RADIUS + C.FIST_RADIUS, near = tg.near;
    const before = near && near.t < tg.hitTime - C.GOOD_WINDOW;
    let reason = null;
    // a good punch that would have hit the pad at its beat spot, but before the pad got there
    if (tg.earlyAt !== null) reason = 'early';
    // thrown at this pad well before the beat: the pad wasn't there yet (it was still far away)
    else if (before && near.d < R + C.EARLY_REACH) reason = 'early';
    else if (own === 'wrongType' || own === 'weak') reason = own;
    // thrown around the beat but didn't get there
    else if (near && !before && near.d < R + C.NEAR_MISS) reason = 'short';
    else if (own === 'retract') reason = 'early';
    else if (tg.pending[other] === 'wrongHand') reason = 'wrongHand';
    tg.missReason = reason;
    if (reason) this.stats[reason]++;
    tg.state = 'miss';
    tg.resolvedAt = t;
    this.stats.misses++;
    const lost = this.combo;
    this.combo = 0;
    this._emit({ type: 'miss', target: tg, lostCombo: lost, reason, t });
  }

  _resolveObstacle(tg, t) {
    const h = this.head, D = this.D;
    let ok = true;
    if (this.headTracked) {
      const ax = (tg.lock || this.anchor).x;    // slip relative to where the player stands
      if (tg.kind === 'duck') ok = h.y <= this.P.eyeY - D.duckDepth;
      else if (tg.kind === 'slipL') ok = h.x - ax <= -D.slipDist;
      else ok = h.x - ax >= D.slipDist;
    }
    tg.resolvedAt = t;
    if (ok) {
      tg.state = 'dodged';
      this.stats.dodged++;
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      const points = 50 * this.multiplier;
      this.score += points;
      this._emit({ type: 'dodge', target: tg, points, t });
    } else {
      tg.state = 'bumped';
      this.stats.bumped++;
      const lost = this.combo;
      this.combo = 0;
      this._emit({ type: 'bump', target: tg, lostCombo: lost, t });
    }
  }

  _updateStats(t, dt) {
    const s = this.stats;
    const seg = this.segment;
    const working = seg && seg.kind !== 'rest';
    const sparring = seg && (seg.kind === 'round' || seg.kind === 'warmup');

    // punches thrown (whether or not they hit anything), classified by direction
    for (const h of HANDS) {
      const tr = this.trackers[h], pd = this.pd[h];
      if (!tr.canHit) { pd.active = false; continue; }
      const v = tr.vel;
      const inward = -SIDE[h] * v.x;
      if (!pd.active) {
        if (tr.speed >= 2.0 && t - pd.endT > 0.12 && (v.z > 1.0 || v.y > 1.2 || inward > 1.2)) {
          pd.active = true; pd.start = t; pd.peak = 0; pd.vx = 0; pd.vy = 0; pd.vz = 0;
        }
      }
      if (pd.active) {
        // strongest drive in each direction during the punch (an uppercut's peak speed can happen
        // in the dip before it rises, so the single peak-speed vector is not enough)
        if (tr.speed > pd.peak) pd.peak = tr.speed;
        if (inward > pd.vx) pd.vx = inward;
        if (v.y > pd.vy) pd.vy = v.y;
        if (v.z > pd.vz) pd.vz = v.z;
        if (tr.speed < 0.9 || t - pd.start > 0.5) {
          pd.active = false;
          pd.endT = t;
          const n = pd.peak || 1;
          const up = pd.vy / n, inw = pd.vx / n, fwd = pd.vz / n;
          const type = up >= 0.6 && up >= inw ? 'uppercut'
            : inw >= 0.6 && inw >= fwd * 0.8 ? 'hook'
              : fwd >= 0.55 ? 'straight' : 'other';
          s.thrown[type]++;
          s.thrown.total++;
          this.punchTimes.push(t);
        }
      }
    }
    while (this.punchTimes.length && this.punchTimes[0] < t - 30) this.punchTimes.shift();

    if (working) s.activeTime += dt;

    // guard: both hands near the chin when not punching (relative to the head, so ducking is fine)
    if (sparring && this.headTracked && this.trackers.left.tracked && this.trackers.right.tracked) {
      let ok = true;
      for (const h of HANDS) {
        const pd = this.pd[h];
        if (pd.active || t - pd.endT < 0.45) continue;
        const p = this.trackers[h].pos, hd = this.head;
        const gx = hd.x + SIDE[h] * 0.13, gy = hd.y - 0.13, gz = hd.z + 0.18;
        if (Math.hypot(p.x - gx, p.y - gy, p.z - gz) > 0.24) ok = false;
      }
      s.guardTime += dt;
      if (ok) { s.guardGood += dt; this.badGuardSince = null; }
      else {
        if (this.badGuardSince === null) this.badGuardSince = t;
        if (this.opt.guardCoach && t - this.badGuardSince > 2.5 && t - this.lastNudge > 15) {
          this.lastNudge = t;
          s.handsUpNudges++;
          this._emit({ type: 'handsUp', t });
        }
      }
    } else this.badGuardSince = null;

    // calorie ESTIMATE from activity (MET model). Without a heart-rate sensor this is approximate.
    const ppm = this.punchTimes.length * 2;
    const met = Math.min(9, 2.5 + 0.05 * ppm);
    s.kcal += (met * 3.5 * this.opt.weightKg) / 200 * (dt / 60);
  }

  summary() {
    const s = this.stats;
    const tries = s.hits + s.misses;
    return {
      date: new Date().toISOString(),
      workout: this.plan.workout, difficulty: this.plan.difficulty, stance: this.plan.stance,
      duration: Math.round(this.plan.duration),
      score: this.score, maxCombo: this.maxCombo,
      targets: s.targets, hits: s.hits, misses: s.misses,
      accuracy: tries ? s.hits / tries : 0,
      perfect: s.perfect, power: s.power, weak: s.weak, wrongHand: s.wrongHand, wrongType: s.wrongType,
      early: s.early, short: s.short,
      obstacles: s.obstacles, dodged: s.dodged, bumped: s.bumped,
      thrown: { ...s.thrown }, landed: { ...s.landed },
      avgSpeed: s.hits ? s.speedSum / s.hits : 0, maxSpeed: s.maxSpeed,
      guardPct: s.guardTime > 0 ? s.guardGood / s.guardTime : 0,
      kcal: s.kcal, activeTime: s.activeTime, glitches: s.glitches,
    };
  }
}
