// Builds a workout: segments (warm-up, rounds, rests, cool-down) and beat-aligned events
// (punch targets and dodge obstacles). Pure and deterministic for a given seed.
import { DIFFICULTY, WORKOUTS, PUNCHES, C, handFor } from './config.js';
import { makeRng } from './rng.js';

export const COMBOS = {
  easy: [[1], [2], [1, 2], [1, 1], [2, 1], [1, 2, 1], [1, 1, 2]],
  normal: [[1, 2], [1, 2, 3], [1, 1, 2], [3, 2], [1, 6], [5, 2], [2, 3, 2], [1, 2, 3, 2], [1, 2, 5, 2], [6, 3, 2]],
  hard: [[1, 2, 3, 4], [1, 6, 3, 2], [5, 6, 3, 4], [3, 4, 3, 4], [1, 2, 5, 2], [2, 3, 6, 3, 2], [1, 1, 2, 3, 2], [1, 2, 3, 4, 5, 6]],
};
const OBSTACLES = ['duck', 'slipL', 'slipR'];

export function buildSegments(workoutKey, difficultyKey) {
  const W = WORKOUTS[workoutKey] || WORKOUTS.standard;
  const D = DIFFICULTY[difficultyKey] || DIFFICULTY.normal;
  const segs = [];
  let t = 0;
  const push = (kind, len, bpm, label) => {
    segs.push({ index: segs.length, kind, start: t, end: t + len, bpm, label });
    t += len;
  };
  push('warmup', W.warmup, D.bpm - 16, 'Warm-up');
  push('rest', 15, D.bpm - 40, 'Get ready');
  for (let r = 1; r <= W.rounds; r++) {
    push('round', W.round, D.bpm + 3 * (r - 1), r === W.rounds ? `Final round` : `Round ${r}/${W.rounds}`);
    segs[segs.length - 1].round = r;
    if (r < W.rounds) push('rest', W.rest, D.bpm - 40, 'Rest');
  }
  push('cooldown', W.cooldown, D.bpm - 30, 'Cool-down');
  return { segments: segs, duration: t, rounds: W.rounds };
}

/**
 * @param {object} o
 * @param {string} o.workout  quick | standard | long
 * @param {string} o.difficulty easy | normal | hard
 * @param {string} o.stance orthodox | southpaw
 * @param {number} o.seed
 * @param {number} [o.limitSeconds] truncate (for quick tests)
 */
export function buildWorkout({ workout = 'standard', difficulty = 'normal', stance = 'orthodox', seed = 1, limitSeconds } = {}) {
  const D = DIFFICULTY[difficulty] || DIFFICULTY.normal;
  const rng = makeRng(seed);
  let { segments, duration, rounds } = buildSegments(workout, difficulty);
  if (limitSeconds && limitSeconds < duration) {
    segments = segments.filter((s) => s.start < limitSeconds);
    const last = segments[segments.length - 1];
    last.end = Math.min(last.end, limitSeconds);
    duration = last.end;
  }
  const events = [];
  let id = 0;

  for (const seg of segments) {
    if (seg.kind === 'rest') continue;
    const beat = 60 / seg.bpm;
    const isWarm = seg.kind === 'warmup';
    const isCool = seg.kind === 'cooldown';
    const pools = isWarm || isCool ? ['easy'] : D.pools;
    const obstacleEvery = isCool ? Infinity : isWarm ? D.obstacleEvery + 2 : D.obstacleEvery;
    const gapBeats = D.gapBeats + (isCool ? 2 : isWarm ? 1 : 0);

    // First event must be far enough in that its target can spawn inside this segment.
    let t = seg.start + Math.ceil((D.approach + 0.5) / beat) * beat;
    const tEnd = seg.end - 0.6;
    let sinceObstacle = 0;
    let lastCombo = null;
    const lastHandTime = { left: -99, right: -99 };
    let lastEventTime = -99;

    while (t < tEnd) {
      // Obstacles: never in the first 20 s of the warm-up, always with clear space around them.
      if (sinceObstacle >= obstacleEvery && !(isWarm && t - seg.start < 20)) {
        if (t - lastEventTime < 1.5 * beat) t += beat;
        if (t >= tEnd) break;
        events.push({ id: id++, kind: rng.pick(OBSTACLES), time: t, segment: seg.index });
        lastEventTime = t;
        sinceObstacle = 0;
        t += 3 * beat;
        continue;
      }
      let combo = rng.pick(COMBOS[rng.pick(pools)]);
      if (combo === lastCombo) combo = rng.pick(COMBOS[rng.pick(pools)]);
      lastCombo = combo;
      // Does the whole combo fit? If not, try a single jab-cross-sized ending or stop.
      if (t + (combo.length - 1) * beat > tEnd) {
        combo = [rng.pick([1, 2])];
        if (t > tEnd) break;
      }
      for (const num of combo) {
        const hand = handFor(num, stance);
        // Same hand too soon (e.g. 1-1 at a fast tempo): wait one more beat.
        while (t - lastHandTime[hand] < C.HAND_MIN_GAP) t += beat;
        if (t > tEnd) break;
        events.push({
          id: id++, kind: 'punch', num, hand, type: PUNCHES[num].type, time: t, segment: seg.index,
          jx: rng.range(-1, 1), jy: rng.range(-1, 1),
        });
        lastHandTime[hand] = t;
        lastEventTime = t;
        t += beat;
      }
      sinceObstacle++;
      t += (gapBeats - 1 + rng.int(0, 1)) * beat;
    }
  }
  events.sort((a, b) => a.time - b.time);
  return { workout, difficulty, stance, seed, segments, events, duration, rounds, approach: D.approach };
}
