// Unit tests for the pure game logic. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFrame, worldToBody, bodyToWorld, yawFromQuat, makeProfile, targetSpot, C, DIFFICULTY, WORKOUTS, handFor } from '../src/core/config.js';
import { segmentHitsSphere } from '../src/core/vec.js';
import { FistTracker } from '../src/core/fist.js';
import { buildWorkout } from '../src/core/workout.js';
import { Game } from '../src/core/game.js';
import { Calibrator, ReachMeter } from '../src/core/calibration.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('body frame <-> world round trip for any heading', () => {
  for (const yaw of [0, 0.5, -1.2, Math.PI, 2.9]) {
    const F = makeFrame(1.3, -0.2, -2.1, yaw);
    const b = { x: 0.3, y: 1.5, z: 0.45 };
    const w = bodyToWorld(F, b, {});
    const b2 = worldToBody(F, w, {});
    assert.ok(near(b.x, b2.x) && near(b.y, b2.y) && near(b.z, b2.z));
  }
  // yaw 0: body forward (+z) is world -z, body right is world +x
  const F0 = makeFrame(0, 0, 0, 0);
  const w = bodyToWorld(F0, { x: 1, y: 0, z: 2 }, {});
  assert.ok(near(w.x, 1) && near(w.z, -2));
});

test('heading from a headset quaternion', () => {
  const q = (yaw) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
  for (const yaw of [0, 0.7, -2.0, 3.0]) assert.ok(near(yawFromQuat(q(yaw)), yaw, 1e-9));
  // looking 30 degrees down must not change the heading
  const pitch = -0.5, yaw = 1.1;
  const qy = q(yaw), qx = { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) };
  const m = { // qy * qx
    w: qy.w * qx.w - qy.y * qx.y * 0, x: qy.w * qx.x, y: qy.y * qx.w, z: -qy.y * qx.x,
  };
  assert.ok(near(yawFromQuat(m), yaw, 1e-6));
});

test('swept hit test catches a fast fist that skips over the target between frames', () => {
  // fist moves 30 cm in one frame straight through a 19 cm sphere: both endpoints outside
  assert.equal(segmentHitsSphere(0, 0, -0.25, 0, 0, 0.25, 0.19), true);
  assert.equal(segmentHitsSphere(0.25, 0, -0.25, 0.25, 0, 0.25, 0.19), false);
});

test('fist tracker: no hits right after tracking returns, glitches and gaps reset it', () => {
  const tr = new FistTracker('left');
  const p = { x: 0, y: 1.4, z: 0.2 };
  tr.update(0, p, true);
  assert.equal(tr.canHit, false);
  tr.update(0.011, { ...p, z: 0.21 }, true);
  assert.equal(tr.canHit, false);
  tr.update(0.016, { ...p, z: 0.215 }, true);
  assert.equal(tr.canHit, true);
  tr.update(0.022, p, false);                  // tracking lost
  assert.equal(tr.canHit, false);
  tr.update(0.033, { ...p, z: 0.9 }, true);    // re-acquired somewhere else
  assert.equal(tr.canHit, false);
  tr.update(0.044, { ...p, z: 0.91 }, true);
  tr.update(0.050, { ...p, z: 0.915 }, true);
  assert.equal(tr.canHit, true);
  tr.update(0.055, { ...p, z: 1.5 }, true);    // 0.6 m in 11 ms = 54 m/s: glitch, not a punch
  assert.equal(tr.canHit, false);
  assert.equal(tr.glitches, 1);
  tr.update(0.066, { ...p, z: 1.51 }, true);
  tr.update(0.077, { ...p, z: 1.52 }, true);
  tr.update(0.088, { ...p, z: 1.53 }, true);
  assert.equal(tr.canHit, true);
  tr.update(0.6, { ...p, z: 1.0 }, true);      // half-second hitch: restart, no swept segment
  assert.equal(tr.canHit, false);
});

test('peak speed covers the last 80 ms (punches slow down at contact)', () => {
  const tr = new FistTracker('right');
  let z = 0;
  const speeds = [1, 4, 5, 3, 1.2];
  speeds.forEach((s, i) => { z += s * 0.011; tr.update(i * 0.011, { x: 0, y: 1, z }, true); });
  assert.ok(tr.speed < 2.2, `speed ${tr.speed}`);
  assert.ok(tr.peakSpeed() > 4.4, `peak ${tr.peakSpeed()}`);
  assert.ok(Math.abs(tr.travelAlong({ x: 0, y: 0, z: 1 }, 0.03) - (5 + 3 + 1.2) * 0.011) < 1e-9);
});

for (const workout of Object.keys(WORKOUTS)) {
  for (const difficulty of Object.keys(DIFFICULTY)) {
    test(`workout plan is valid: ${workout}/${difficulty}`, () => {
      for (const stance of ['orthodox', 'southpaw']) {
        for (let seed = 1; seed <= 4; seed++) {
          const plan = buildWorkout({ workout, difficulty, stance, seed });
          const D = DIFFICULTY[difficulty];
          assert.ok(plan.events.length > 20);
          const lastHand = { left: -99, right: -99 };
          let prev = -99;
          for (const e of plan.events) {
            const seg = plan.segments[e.segment];
            assert.notEqual(seg.kind, 'rest', 'no targets during rest');
            assert.ok(e.time - D.approach >= seg.start - 1e-9, 'target must spawn inside its segment');
            assert.ok(e.time <= seg.end, 'target inside its segment');
            assert.ok(e.time >= prev, 'sorted');
            prev = e.time;
            if (e.kind === 'punch') {
              assert.equal(e.hand, handFor(e.num, stance));
              assert.ok(e.time - lastHand[e.hand] >= C.HAND_MIN_GAP - 1e-9, `same hand twice too fast at ${e.time}`);
              lastHand[e.hand] = e.time;
            }
          }
          // obstacles keep clear of punches (no "punch while ducking" collisions)
          const beatOf = (e) => 60 / plan.segments[e.segment].bpm;
          for (const o of plan.events.filter((e) => e.kind !== 'punch')) {
            for (const p of plan.events.filter((e) => e.kind === 'punch' && e.segment === o.segment)) {
              assert.ok(Math.abs(p.time - o.time) >= 1.4 * beatOf(o), `obstacle too close to punch at ${o.time}`);
            }
          }
          const again = buildWorkout({ workout, difficulty, stance, seed });
          assert.deepEqual(again.events, plan.events, 'deterministic for a seed');
        }
      }
    });
  }
}

test('workout durations match their labels', () => {
  const mins = Object.fromEntries(Object.keys(WORKOUTS).map((k) => [k, buildWorkout({ workout: k }).duration / 60]));
  assert.ok(mins.quick > 5 && mins.quick < 7.5, `quick ${mins.quick}`);
  assert.ok(mins.standard > 10 && mins.standard < 13, `standard ${mins.standard}`);
  assert.ok(mins.long > 19 && mins.long < 24, `long ${mins.long}`);
});

test('pads are reachable, not in your face, and hit before elbow lock-out, for all heights and reaches', () => {
  const R = C.TARGET_RADIUS + C.FIST_RADIUS;    // the hit registers when the glove reaches the pad's surface
  for (let H = 1.4; H <= 2.11; H += 0.05) {
    for (const reachFrac of [0, 0.26, 0.34, 0.42]) {          // estimated, and measured short / typical / long
      for (const stance of ['orthodox', 'southpaw']) {
        const P = makeProfile({ height: H, stance, jabReach: reachFrac * H });
        for (const type of ['straight', 'hook', 'uppercut']) {
          for (const hand of ['left', 'right']) {
            for (const j of [-1, 0, 1]) {
              const s = targetSpot(P, type, hand, j, j);
              const side = hand === 'left' ? -1 : 1;
              const sh = { x: side * P.shoulderX, y: P.shoulderY, z: P.shoulderZ };
              const d = Math.hypot(s.x - sh.x, s.y - sh.y, s.z - sh.z);
              const tag = `${type} ${hand} H=${H.toFixed(2)} reach=${P.jabReach.toFixed(2)}`;
              if (type === 'straight') {
                // on the beat the glove meets the pad well before the jab's full extension (aim through
                // the target), a punch a "perfect" 90 ms early still reaches the pad (it's further out
                // then; the hit lead covers the last 50 ms of it) before lock-out, and the pad is never
                // so close the arm is jammed; the jab reach is the player's own when measured
                const contact = s.z - R;
                const early = contact + C.PAD_SPEED * (C.PERFECT_WINDOW - C.HIT_LEAD);
                assert.ok(contact <= P.jabReach - 0.16, `${tag}: contact ${contact.toFixed(2)} m, full jab ${P.jabReach.toFixed(2)} m`);
                assert.ok(early <= P.jabReach - 0.05, `${tag}: 90 ms early the pad is at ${early.toFixed(2)} m, full jab ${P.jabReach.toFixed(2)} m`);
                assert.ok(contact >= 0.4 * P.jabReach, `${tag}: contact ${contact.toFixed(2)} m is jammed`);
                if (reachFrac === 0) assert.ok(d - R <= 0.92 * P.reach, `${tag}: contact at ${((d - R) / P.reach).toFixed(2)} of arm reach`);
              } else {
                // bent-arm punches land well inside the jab's reach
                assert.ok(s.z <= 0.75 * P.jabReach + 0.03, `${tag}: ${(s.z / P.jabReach).toFixed(2)} of jab reach for a bent-arm punch`);
                if (reachFrac === 0) assert.ok(d <= 0.85 * P.reach, `${tag}: ${(d / P.reach).toFixed(2)} of arm reach for a bent-arm punch`);
              }
              const toEyes = Math.hypot(s.x, s.y - P.eyeY, s.z);
              assert.ok(toEyes >= 0.17 * H, `${tag}: ${toEyes.toFixed(2)} m from the eyes`);
              assert.ok(s.z > 0.2, 'in front of the player');
            }
          }
        }
      }
    }
  }
});

test('jab reach: measured value is used (within sane limits), else estimated from height', () => {
  assert.ok(near(makeProfile({ height: 1.7 }).jabReach, 0.34 * 1.7, 1e-9));
  assert.equal(makeProfile({ height: 1.7 }).jabReachSource, 'estimated');
  const m = makeProfile({ height: 1.7, jabReach: 0.61 });
  assert.equal(m.jabReach, 0.61);
  assert.equal(m.jabReachSource, 'measured');
  assert.ok(near(makeProfile({ height: 1.7, jabReach: 1.5 }).jabReach, 0.42 * 1.7, 1e-9), 'clamped');
  // a longer reach puts straight pads further away
  assert.ok(targetSpot(m, 'straight', 'left').z > targetSpot(makeProfile({ height: 1.7, jabReach: 0.5 }), 'straight', 'left').z);
});

test('reach check: a held jab is measured, a moving or lost fist is not', () => {
  const head = { x: 0, y: 1.6, z: 0 };
  const m = new ReachMeter();
  let t = 0;
  for (; t < 0.15; t += 0.011) m.add(t, { x: -0.1, y: 1.5, z: 0.6 * t / 0.15 }, head, true);   // the jab
  assert.ok(!m.done);
  for (; t < 0.4; t += 0.011) m.add(t, { x: -0.1, y: 1.5, z: 0.4 + t * 0.4 }, head, true);     // still drifting
  assert.ok(!m.done, 'not while the arm is still moving');
  m.add(t, { x: -0.1, y: 1.5, z: 0.58 }, head, false);                                           // tracking lost
  for (let k = 0; k < 60; k++, t += 0.011) m.add(t, { x: -0.1, y: 1.5, z: 0.58 + 0.005 * Math.sin(k) }, head, true);
  assert.ok(m.done);
  assert.ok(Math.abs(m.value - 0.58) < 0.01, `measured ${m.value}`);
  // a fist that never gets out far enough is not a jab
  const m2 = new ReachMeter();
  for (let s = 0; s < 2; s += 0.011) m2.add(s, { x: -0.1, y: 1.4, z: 0.2 }, head, true);
  assert.ok(!m2.done);
});

test('pads follow the player into a boxing stance, slowly, and lock before the beat', () => {
  const plan = buildWorkout({ workout: 'quick', seed: 4, difficulty: 'normal' });
  const g = new Game({ plan, profile: makeProfile({ height: 1.7 }) });
  const P = g.P;
  const hands = { left: { x: -0.1, y: 1.3, z: 0.1, tracked: true }, right: { x: 0.1, y: 1.3, z: 0.1, tracked: true } };
  const at = (head) => ({ head: { ...head, tracked: true }, ...hands });
  const tall = { x: 0, y: P.eyeY, z: 0 }, stance = { x: 0.05, y: P.eyeY - 0.07, z: 0.2 };
  let t = 0;
  for (; t < 1; t += 0.011) g.update(t, at(tall));
  assert.ok(Math.abs(g.anchor.z) < 1e-9);
  g.update(t, at(stance)); t += 0.011;
  assert.ok(g.anchor.z < 0.01, 'one frame of movement barely moves the pads');
  for (; t < 6; t += 0.011) g.update(t, at(stance));
  assert.ok(Math.abs(g.anchor.z - 0.2) < 0.01 && Math.abs(g.anchor.x - 0.05) < 0.01 && Math.abs(g.anchor.y + 0.07) < 0.01, JSON.stringify(g.anchor));
  // a pad at its beat is at its spot relative to where the player stands now
  const tg = g.targets.find((x) => !x.isObstacle && x.hitTime > t + 2);
  for (; t < tg.hitTime - 0.3; t += 0.011) g.update(t, at(stance));
  const before = g.targetPos(tg, tg.hitTime, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(before.z - (tg.spot.z + 0.2)) < 0.01);
  // leaning 15 cm into the punch in the last 0.3 s doesn't move the (locked) pad
  for (; t < tg.hitTime; t += 0.011) g.update(t, at({ ...stance, z: stance.z + 0.15 }));
  const after = g.targetPos(tg, tg.hitTime, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(after.z - before.z) < 1e-9 && Math.abs(after.x - before.x) < 1e-9);
  // the anchor follows a lowered stance but not a squat
  for (let k = 0; k < 600; k++, t += 0.011) g.update(t, at({ ...stance, y: P.eyeY - 0.5 }));
  assert.equal(g.anchor.y, C.ANCHOR_MIN_Y);
});

test('pads fly at one constant speed through the beat, then stop short of the player', () => {
  for (const difficulty of ['easy', 'normal', 'hard']) {
    const plan = buildWorkout({ workout: 'quick', seed: 2, difficulty });
    const g = new Game({ plan, profile: makeProfile({ height: 1.75 }) });
    const tg = g.targets.find((x) => !x.isObstacle);
    const ob = g.targets.find((x) => x.isObstacle);
    const at = (t) => g._approach(tg, t);
    assert.ok(Math.abs(at(tg.spawnTime) - C.PAD_SPEED * plan.approach) < 1e-9, 'appears speed x approach time away');
    assert.ok(at(tg.spawnTime) >= 4 && at(tg.spawnTime) <= 6.5, `${difficulty}: appears ${at(tg.spawnTime).toFixed(1)} m away`);
    assert.ok(Math.abs(at(tg.hitTime)) < 1e-9, 'at its spot on the beat');
    const v = (f, t) => (f(t - 0.001) - f(t + 0.001)) / 0.002;
    for (let t = tg.spawnTime + 0.01; t < tg.hitTime - 0.002; t += 0.05) assert.ok(Math.abs(v(at, t) - C.PAD_SPEED) < 1e-6, `${difficulty}: constant speed`);
    assert.ok(Math.abs(v(at, tg.hitTime + 0.0011) - C.PAD_SPEED) < 0.1, 'no jolt at the beat');
    for (let t = tg.spawnTime + 0.01; t < tg.hitTime + 0.5; t += 0.01) assert.ok(at(t) < at(t - 0.01), 'always coming closer');
    assert.ok(at(tg.hitTime + 1) > -C.SETTLE_DIST - 1e-9 && at(tg.hitTime + 0.3) < -0.9 * C.SETTLE_DIST, 'stops within SETTLE_DIST');
    // obstacles: same speed, and they keep going past the player
    const ao = (t) => g._approach(ob, t);
    assert.ok(Math.abs(v(ao, ob.hitTime - 0.5) - C.PAD_SPEED) < 1e-6 && Math.abs(v(ao, ob.hitTime + 0.5) - C.PAD_SPEED) < 1e-6);
  }
});

test('the hit lead: a glove meeting the pad 50 ms before it arrives counts, 150 ms before does not', () => {
  const plan = buildWorkout({ workout: 'quick', seed: 5, difficulty: 'normal' });
  for (const [ahead, want] of [[0.04, 'hit'], [0.15, 'miss']]) {
    const g = new Game({ plan, profile: makeProfile({ height: 1.75 }) });
    const tg = g.targets.find((x) => !x.isObstacle && x.type === 'straight');
    const other = tg.hand === 'left' ? 'right' : 'left';
    const guard = (h) => ({ x: h === 'left' ? -0.15 : 0.15, y: g.P.eyeY - 0.25, z: 0.1, tracked: true });
    const head = { x: 0, y: g.P.eyeY, z: 0, tracked: true };
    const beat = { ...g.targetPos(tg, tg.hitTime, { x: 0, y: 0, z: 0 }) };
    // a straight punch that reaches the pad's beat spot (just touching its front) `ahead` s before
    // the beat, while the pad is still PAD_SPEED x ahead further out, and stays there
    const stop = beat.z - C.TARGET_RADIUS - C.FIST_RADIUS + 0.005;
    let t = tg.hitTime - 1.5;
    g.update(t, { head, left: guard('left'), right: guard('right') });
    for (; t < tg.hitTime + 0.4 && tg.state === 'active'; t += 1 / 90) {
      const k = Math.min(1, Math.max(0, 1 - (tg.hitTime - ahead - t) / 0.15));
      const g0 = guard(tg.hand);
      const fist = { x: g0.x + (beat.x - g0.x) * k, y: g0.y + (beat.y - g0.y) * k, z: g0.z + (stop - g0.z) * k, tracked: true };
      g.update(t, { head, [tg.hand]: fist, [other]: guard(other) });
    }
    assert.equal(tg.state, want, `${ahead * 1000} ms ahead of the pad`);
  }
});

test('a good punch thrown before the pad arrives is TOO EARLY, not "wrong punch"', () => {
  const plan = buildWorkout({ workout: 'quick', seed: 5, difficulty: 'normal' });
  const g = new Game({ plan, profile: makeProfile({ height: 1.75 }) });
  const tg = g.targets.find((x) => !x.isObstacle && x.type === 'straight');
  const other = tg.hand === 'left' ? 'right' : 'left';
  const guard = (h) => ({ x: h === 'left' ? -0.15 : 0.15, y: g.P.eyeY - 0.25, z: 0.1, tracked: true });
  const head = { x: 0, y: g.P.eyeY, z: 0, tracked: true };
  const beat = { ...g.targetPos(tg, tg.hitTime, { x: 0, y: 0, z: 0 }) };
  let t = tg.hitTime - 1.5;
  g.update(t, { head, left: guard('left'), right: guard('right') });
  for (; t < tg.hitTime + 0.4; t += 1 / 90) {
    // a straight punch that reaches the pad's beat spot 250 ms before the beat (the pad is still
    // ~30 cm further out), then comes back
    const k = Math.max(0, 1 - Math.abs(t - (tg.hitTime - 0.25)) / 0.15);
    const g0 = guard(tg.hand);
    const fist = { x: g0.x + (beat.x - g0.x) * k, y: g0.y + (beat.y - g0.y) * k, z: g0.z + (beat.z - 0.03 - g0.z) * k, tracked: true };
    g.update(t, { head, [tg.hand]: fist, [other]: guard(other) });
  }
  assert.equal(tg.state, 'miss');
  assert.equal(tg.missReason, 'early');
});

test('combo multiplier grows every 10 hits and a miss resets it', () => {
  const plan = buildWorkout({ workout: 'quick', seed: 3 });
  const g = new Game({ plan, profile: makeProfile({ height: 1.75 }) });
  const tg = g.targets.filter((t) => !t.isObstacle);
  for (let i = 0; i < 25; i++) { tg[i].state = 'active'; g._hit(tg[i], tg[i].hand, 4, tg[i].hitTime); }
  assert.equal(g.combo, 25);
  assert.equal(g.multiplier, 3);
  g._miss(tg[25], 0);
  assert.equal(g.combo, 0);
  assert.equal(g.multiplier, 1);
  assert.equal(g.maxCombo, 25);
});

test('calibration restarts if the player moves, and handles missing floor height', () => {
  const cal = new Calibrator(1.0);
  let t = 0;
  for (; t < 0.5; t += 0.011) cal.add(t, { x: 0, y: 1.6, z: 0 }, 0.3);
  cal.add(t, { x: 0.3, y: 1.6, z: 0 }, 0.3);   // stepped 30 cm
  assert.equal(cal.restarts, 1);
  for (; t < 2.0; t += 0.011) cal.add(t, { x: 0.3, y: 1.6, z: 0 }, 0.3);
  assert.ok(cal.done(t));
  const r = cal.result();
  assert.equal(r.heightSource, 'measured');
  assert.ok(near(r.profile.height, 1.6 / 0.936, 1e-6));
  assert.ok(near(r.frame.yaw, 0.3, 1e-6));
  // 'local' reference space (eyes at y~0): fall back to a default height, anchor to the eyes
  const c2 = new Calibrator(0.5);
  for (let s = 0; s < 1; s += 0.011) c2.add(s, { x: 0, y: 0.02, z: 0 }, 0);
  const r2 = c2.result({ floorKnown: false });
  assert.equal(r2.heightSource, 'default');
  assert.ok(near(r2.frame.oy + r2.profile.eyeY, 0.02, 1e-6));
});

test('resuming after a pause clears targets that are too close to react to, without a miss', () => {
  const plan = buildWorkout({ workout: 'quick', seed: 5 });
  const g = new Game({ plan, profile: makeProfile({ height: 1.75 }) });
  const first = g.targets[0];
  const idle = { head: { x: 0, y: g.P.eyeY, z: 0 }, left: { x: -0.13, y: 1.5, z: 0.18 }, right: { x: 0.13, y: 1.5, z: 0.18 } };
  for (let t = 0; t <= first.hitTime - 0.5; t += 0.011) g.update(t, idle);   // paused 0.5 s before the first beat
  g.combo = 7;
  const n = g.forgive(g.lastT);
  assert.ok(n >= 1);
  assert.equal(first.state, 'skipped');
  assert.equal(g.combo, 7, 'combo kept');
  for (let t = g.lastT + 0.011; t < first.hitTime + 1; t += 0.011) g.update(t, idle);
  assert.equal(g.stats.misses, 0);
});
