// Session recording: a simulated session is recorded exactly like the app records a headset session,
// then replayed and analysed. The replay must reproduce every pad result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { runSimulation } from '../src/sim/harness.js';
import { Recorder, decodeRecording, replayRecording } from '../src/core/recording.js';
import { analyzeRecording } from '../src/sim/analyze.js';
import { bodyToWorld } from '../src/core/config.js';

function recordSim(opts) {
  const rec = new Recorder({ mode: 'sim', planParams: null });
  const raw = () => ({ x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
  const wi = {
    head: { hasPose: true, emulated: false, raw: raw() },
    left: { hasPose: true, emulated: false, isHand: false, raw: raw() },
    right: { hasPose: true, emulated: false, isHand: false, raw: raw() },
    buttons: { a: false, b: false, trigger: false },
  };
  let first = true;
  const sim = runSimulation({
    ...opts,
    onFrame: ({ t, game, input, frame }) => {
      if (first) {
        first = false;
        const pp = { workout: game.plan.workout, difficulty: game.plan.difficulty, stance: game.plan.stance, seed: opts.seed ?? 1, limitSeconds: opts.limitSeconds };
        rec.meta.planParams = pp;
        rec.event('game', { planParams: pp, profile: game.P, options: game.opt });
        rec.event('frame', { frame: { ox: frame.ox, oy: frame.oy, oz: frame.oz, yaw: frame.yaw } });
      }
      for (const k of ['head', 'left', 'right']) {
        const w = bodyToWorld(frame, input[k], { x: 0, y: 0, z: 0 });
        Object.assign(wi[k].raw, { x: w.x, y: w.y, z: w.z });
        // a simulated tracking loss looks like the Quest's "estimated" pose
        wi[k].emulated = input[k].tracked === false;
      }
      rec.frame({ now: t, xt: t * 1000 / 1000, dt: 1 / 90, g: t, aud: t, state: 'play', wi, trust: false });
      for (const ev of game.events) {
        if (ev.type === 'hit' || ev.type === 'miss') rec.event('game:' + ev.type, { id: ev.target.id });
      }
    },
  });
  return { sim, rec };
}

test('recording round-trips through the file format (incl. gzip) and replays identically', () => {
  const { sim, rec } = recordSim({ workout: 'quick', difficulty: 'normal', skill: 'good', seed: 4, limitSeconds: 70 });
  const bytes = gunzipSync(gzipSync(rec.encode({ endReason: 'test' })));
  const back = decodeRecording(bytes);
  assert.equal(back.header.frames, rec.n);
  assert.equal(back.header.endReason, 'test');
  const { games } = replayRecording(back);
  assert.equal(games.length, 1);
  const g = games[0].game, live = sim.game;
  assert.ok(live.stats.hits > 10);
  const byId = new Map(g.targets.map((x) => [x.id, x]));
  for (const tg of live.targets) {
    if (tg.isObstacle || tg.spawnTime > live.lastT) continue;
    assert.equal(byId.get(tg.id).state, tg.state, `pad ${tg.id}`);
  }
  assert.equal(g.stats.hits, live.stats.hits);
  assert.equal(g.score, live.score);
});

test('analysis explains misses and the trust-estimated-poses what-if', () => {
  const { rec } = recordSim({ workout: 'quick', difficulty: 'normal', skill: 'glitchy', seed: 2, limitSeconds: 90 });
  const A = analyzeRecording(decodeRecording(rec.encode()));
  assert.equal(A.replayMatchesRecording.identical, A.replayMatchesRecording.compared);
  assert.ok(A.totals.pads > 20);
  assert.ok(A.tracking.left.estimatedPct > 0 || A.tracking.right.estimatedPct > 0, 'glitches show up as estimated poses');
  for (const p of A.pads) assert.ok(p.verdict, 'every pad gets a verdict');
  assert.ok(A.whatIf.trustEstimatedPoses.hits >= 0);
  assert.ok(A.position.length >= 1);
});

test('idle player: misses are explained as no punch', () => {
  const { rec } = recordSim({ workout: 'quick', difficulty: 'easy', skill: 'idle', seed: 1, limitSeconds: 60 });
  const A = analyzeRecording(decodeRecording(rec.encode()));
  assert.equal(A.totals.hits, 0);
  const v = A.totals.verdicts;
  assert.ok((v['no punch thrown'] || 0) + (v['no punch at this pad'] || 0) >= A.totals.pads * 0.8, JSON.stringify(v));
});
