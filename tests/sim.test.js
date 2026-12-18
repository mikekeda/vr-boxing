// End-to-end simulations: a simulated boxer plays whole workouts against the real game rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runSimulation } from '../src/sim/harness.js';
import { SKILLS } from '../src/sim/boxer.js';

const hitRate = (r) => r.summary.hits / r.summary.targets;

/** Every target must be resolved exactly once: hit, miss, dodge or bump. */
function assertResolvedOnce(r) {
  const c = r.counts;
  const resolved = (c.hit || 0) + (c.miss || 0) + (c.dodge || 0) + (c.bump || 0) + (r.game.stats.skipped || 0);
  assert.equal(resolved, r.plan.events.length, `resolved ${resolved} of ${r.plan.events.length}`);
  for (const tg of r.game.targets) assert.ok(['hit', 'miss', 'dodged', 'bumped', 'skipped'].includes(tg.state), `target ${tg.id} left ${tg.state}`);
}

test('a perfect boxer hits (almost) everything at 72, 90 and 120 Hz, with uneven frame times', () => {
  for (const fps of [72, 90, 120]) {
    for (const frameJitter of [0, 0.15]) {
      const r = runSimulation({ skill: 'perfect', fps, frameJitter, seed: fps });
      assertResolvedOnce(r);
      assert.ok(hitRate(r) >= 0.98, `${fps} Hz jitter ${frameJitter}: ${(hitRate(r) * 100).toFixed(1)}%`);
      assert.equal(r.summary.bumped, 0);
      assert.equal(r.summary.wrongType + r.summary.wrongHand + r.summary.weak, 0, 'no false feedback');
    }
  }
});

test('works for short and tall players, both stances, all difficulties', () => {
  for (const height of [1.45, 1.6, 1.75, 1.9, 2.05]) {
    for (const stance of ['orthodox', 'southpaw']) {
      for (const difficulty of ['easy', 'normal', 'hard']) {
        const r = runSimulation({ skill: 'perfect', height, stance, difficulty, seed: Math.round(height * 100) });
        assertResolvedOnce(r);
        assert.ok(hitRate(r) >= 0.97, `H=${height} ${stance} ${difficulty}: ${(hitRate(r) * 100).toFixed(1)}%`);
        assert.equal(r.summary.bumped, 0, `H=${height} ${stance} ${difficulty}: bumped`);
      }
    }
  }
});

test('calibration: any standing spot and heading in the room', () => {
  for (const [yaw, origin] of [[0, { x: 0, z: 0 }], [Math.PI, { x: -1.2, z: 1.5 }], [-2.2, { x: 2, z: -2 }], [1.57, { x: 0.5, z: 0.5 }]]) {
    const r = runSimulation({ skill: 'perfect', yaw, origin, seed: 11 });
    assert.ok(hitRate(r) >= 0.98, `yaw ${yaw}: ${(hitRate(r) * 100).toFixed(1)}%`);
  }
});

test('no floor height (local reference space): falls back to a default body size and is still playable', () => {
  for (const height of [1.6, 1.85]) {
    const r = runSimulation({ skill: 'perfect', height, floorKnown: false, seed: 5 });
    assert.equal(r.calib.heightSource, 'default');
    assert.ok(hitRate(r) >= 0.95, `H=${height}: ${(hitRate(r) * 100).toFixed(1)}%`);
  }
});

test('standing still scores nothing and every obstacle hits you', () => {
  const r = runSimulation({ skill: 'idle' });
  assertResolvedOnce(r);
  assert.equal(r.summary.hits, 0);
  assert.equal(r.summary.misses, r.summary.targets);
  assert.equal(r.summary.bumped, r.summary.obstacles);
  assert.equal(r.game.maxCombo, 0);
});

test('slow "tapping" does not count, and the player is told to punch faster', () => {
  const r = runSimulation({ skill: 'lazy', collect: true });
  assertResolvedOnce(r);
  for (const e of r.log) if (e.type === 'hit') assert.ok(e.speed >= 1.5, `hit at ${e.speed.toFixed(2)} m/s`);
  assert.ok(r.summary.hits < r.summary.targets * 0.08, `lazy hits ${r.summary.hits}`);
  assert.ok(r.summary.weak > r.summary.targets * 0.5, `"too slow" feedback ${r.summary.weak}`);
  let maxSpeed = 0;
  runSimulation({ skill: 'lazy', onFrame: ({ game }) => { for (const h of ['left', 'right']) maxSpeed = Math.max(maxSpeed, game.trackers[h].speed); } });
  assert.ok(maxSpeed < 2.0, `lazy bot never moves fast (max ${maxSpeed.toFixed(2)} m/s)`);
});

test('wrong hand never counts (colour discipline); "any hand" mode accepts it', () => {
  const r = runSimulation({ skill: 'wrongHands' });
  assert.equal(r.summary.hits, 0);
  assert.ok(r.summary.wrongHand > r.summary.targets * 0.9);
  const any = runSimulation({ skill: 'wrongHands', anyHand: true });
  assert.ok(hitRate(any) >= 0.9, `any hand: ${(hitRate(any) * 100).toFixed(1)}%`);
});

test('a straight punch cannot hit hook or uppercut pads', () => {
  const r = runSimulation({ skill: 'wrongTypes', collect: true });
  const hitIds = new Set(r.log.filter((e) => e.type === 'hit').map((e) => e.id));
  const curved = r.game.targets.filter((t) => t.type === 'hook' || t.type === 'uppercut');
  assert.ok(curved.length > 20);
  const curvedHits = curved.filter((t) => hitIds.has(t.id)).length;
  assert.equal(curvedHits, 0, `${curvedHits} hook/uppercut pads hit by straight punches`);
});

test('tracking glitches never create phantom hits', () => {
  const idleGlitchy = { ...SKILLS.idle, glitchRate: 3, noise: 0.003 };
  const r = runSimulation({ skill: idleGlitchy, seed: 9 });
  assert.equal(r.summary.hits, 0);
  assert.ok(r.summary.glitches > 100, 'glitches were injected and detected');
  const g = runSimulation({ skill: 'glitchy', seed: 9 });
  assertResolvedOnce(g);
  assert.ok(hitRate(g) >= 0.9, `glitchy but real punches: ${(hitRate(g) * 100).toFixed(1)}%`);
});

test('frame hitches (300 ms stalls) do not double count or skip resolution', () => {
  const r = runSimulation({ skill: 'perfect', hitchEvery: 7, hitchLen: 0.3, seed: 4 });
  assertResolvedOnce(r);
  assert.ok(hitRate(r) >= 0.9, `${(hitRate(r) * 100).toFixed(1)}%`);
  const big = runSimulation({ skill: 'perfect', hitchEvery: 40, hitchLen: 5, seed: 4 });
  assertResolvedOnce(big);
});

test('guard coaching: tracks hands-up time and nudges a player who drops their hands', () => {
  const good = runSimulation({ skill: 'perfect' });
  assert.ok(good.summary.guardPct > 0.9, `perfect guard ${good.summary.guardPct}`);
  assert.equal(good.game.stats.handsUpNudges, 0);
  const bad = runSimulation({ skill: 'beginner' });
  assert.ok(bad.summary.guardPct < 0.3, `beginner guard ${bad.summary.guardPct}`);
  assert.ok(bad.game.stats.handsUpNudges >= 3);
  assert.ok(bad.game.stats.handsUpNudges <= 30, 'nudges are rate limited');
  const off = runSimulation({ skill: 'beginner', guardCoach: false });
  assert.equal(off.game.stats.handsUpNudges, 0);
});

test('punch counter classifies what was thrown', () => {
  const r = runSimulation({ skill: 'perfect', workout: 'standard', seed: 2 });
  const want = { straight: 0, hook: 0, uppercut: 0 };
  for (const e of r.plan.events) if (e.kind === 'punch') want[e.type]++;
  const th = r.summary.thrown;
  for (const k of Object.keys(want)) {
    assert.ok(Math.abs(th[k] - want[k]) <= Math.max(3, want[k] * 0.15), `${k}: thrown ${th[k]} vs planned ${want[k]}`);
  }
});

test('skill ordering makes sense and calories are plausible', () => {
  const rates = ['perfect', 'good', 'beginner'].map((skill) => hitRate(runSimulation({ skill, seed: 21 })));
  assert.ok(rates[0] >= rates[1] && rates[1] > rates[2], rates.join(' '));
  const std = runSimulation({ skill: 'good', workout: 'standard', weightKg: 75 });
  const k = std.summary.kcal;
  assert.ok(k > 50 && k < 180, `standard workout kcal ${k.toFixed(0)}`);
  const heavy = runSimulation({ skill: 'good', workout: 'standard', weightKg: 100 });
  assert.ok(heavy.summary.kcal > k);
});

test('performance: a 22-minute workout simulates in well under the frame budget', () => {
  const t0 = performance.now();
  const r = runSimulation({ skill: 'good', workout: 'long', difficulty: 'hard', fps: 90 });
  const ms = performance.now() - t0;
  const perFrame = ms / r.frames;
  assert.ok(perFrame < 0.2, `${perFrame.toFixed(3)} ms per frame (bot + game)`);
});

test('a player boxing in a stance and moving around: pads come to them, hits land on the beat', () => {
  for (const height of [1.6, 1.75, 1.9]) {
    for (const difficulty of ['normal', 'hard']) {
      const per = { straight: [0, 0], hook: [0, 0], uppercut: [0, 0] };
      const offs = [];
      const r = runSimulation({ skill: 'human', body: 'boxer', height, difficulty, seed: Math.round(height * 10), collect: true });
      assertResolvedOnce(r);
      const byId = new Map(r.game.targets.map((t) => [t.id, t]));
      for (const tg of r.game.targets) if (!tg.isObstacle && (tg.state === 'hit' || tg.state === 'miss')) { per[tg.type][1]++; if (tg.state === 'hit') per[tg.type][0]++; }
      for (const e of r.log) if (e.type === 'hit') offs.push(e.t - byId.get(e.id).hitTime);
      for (const [type, [h, n]] of Object.entries(per)) assert.ok(h / n >= 0.93, `${height} m ${difficulty} ${type}: ${h}/${n}`);
      const mean = offs.reduce((a, b) => a + b, 0) / offs.length;
      assert.ok(Math.abs(mean) < 0.09, `${height} m ${difficulty}: hits land ${(mean * 1000).toFixed(0)} ms off the beat`);
    }
  }
});

test('punching a bit early (by the beat, not the pad) still lands; very early misses say TOO EARLY', () => {
  for (const difficulty of ['normal', 'hard']) {
    for (const height of [1.6, 1.75, 1.9]) {
      const r = runSimulation({ skill: 'beatEarly', body: 'boxer', height, difficulty, seed: Math.round(height * 10) + 7 });
      const pads = r.game.targets.filter((t) => !t.isObstacle && (t.state === 'hit' || t.state === 'miss'));
      const hits = pads.filter((t) => t.state === 'hit').length;
      // straights land up to ~130 ms early (at full extension); this player throws ~7% even earlier
      assert.ok(hits / pads.length >= 0.9, `${height} m ${difficulty}: ${hits}/${pads.length}`);
      for (const type of ['straight', 'hook', 'uppercut']) {
        const a = pads.filter((t) => t.type === type), h = a.filter((t) => t.state === 'hit').length;
        assert.ok(h / a.length >= 0.85, `${height} m ${difficulty} ${type}: ${h}/${a.length}`);
      }
      // the punch was right, only early: never "GO STRAIGHT" / "HOOK IT!" / "UPPERCUT!"
      for (const t of pads) if (t.state === 'miss') assert.equal(t.missReason, 'early', `${t.type} miss`);
    }
  }
});

test('throwing every punch at arm\'s length (a habit seen in a real session) mostly lands; misses say TOO EARLY', () => {
  // at a constant 2.5 m/s a pad at arm's length is only ~80 ms from a hook or uppercut's spot
  for (const difficulty of ['normal', 'hard']) {
    const r = runSimulation({ skill: 'armsLength', body: 'boxer', height: 1.7, difficulty, seed: 3 });
    const pads = r.game.targets.filter((t) => !t.isObstacle);
    const misses = pads.filter((t) => t.state === 'miss');
    assert.ok(1 - misses.length / pads.length >= 0.95, `${difficulty}: ${misses.length}/${pads.length} missed`);
    for (const t of misses) assert.equal(t.missReason, 'early', `${t.type} miss`);
    assert.equal(r.summary.early, misses.length);
  }
});
