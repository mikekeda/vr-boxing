// Analysis of a recorded session: re-runs it through the game rules and explains, pad by pad, why a
// punch did or did not count. Pure logic (no files), used by tools/replay.mjs and the tests.
import { replayRecording, FLAG } from '../core/recording.js';
import { C, DIFFICULTY, REQUIRED_DIR, worldToBody, yawFromQuat } from '../core/config.js';

const HANDS = ['left', 'right'];
const R_HIT = C.TARGET_RADIUS + C.FIST_RADIUS;
const WIN_BEFORE = 0.45;   // s before the beat to look for the punch
const CONTACT = 0.15;      // s around the closest approach that counts as "the contact moment"

export function analyzeRecording(rec) {
  const H = rec.header;
  const recorded = recordedResults(H.events);

  // ---- baseline replay with full per-frame inspection
  const st = newStats();
  const pads = new Map();          // target id -> diagnosis
  const raw = { left: ring(), right: ring() };
  let lastSeg = null, segAcc = null;
  const segs = [];
  const base = replayRecording(rec, {}, {
    onFrame: ({ data, r, ix, fl, frame, game, g }) => {
      const xt = data[r + ix.xt], dt = data[r + ix.dt];
      const playing = game && Number.isFinite(g);
      // raw fist positions in the game's body frame - including "estimated" poses
      const bodies = {};
      for (const h of HANDS) {
        const o = h === 'left' ? ix.lx : ix.rx;
        const P = h === 'left' ? FLAG.L_POSE : FLAG.R_POSE, E = h === 'left' ? FLAG.L_EMU : FLAG.R_EMU;
        // in the desktop emulator every pose is flagged estimated but is exact: treat as tracked
        const has = !!(fl & P), emu = !!(fl & E) && !(fl & FLAG.TRUST_EMU);
        const b = { x: 0, y: 0, z: 0 };
        if (has) worldToBody(frame, { x: data[r + o], y: data[r + o + 1], z: data[r + o + 2] }, b);
        bodies[h] = { b, has, emu };
        if (has) push(raw[h], xt, b); else raw[h].n = 0;
        if (playing) {
          const T = st.track[h];
          T.frames++;
          if (!has) T.noPose++;
          else if (emu) T.emu++;
          const sp = has ? speedOf(raw[h]) : 0;
          if (sp > 2) { T.fast++; if (emu || !has) T.fastLost++; }
          // estimated-pose episodes
          const lost = !has || emu;
          if (lost && !T.inEp) { T.inEp = true; T.epStart = xt; }
          if (!lost && T.inEp) { T.inEp = false; T.episodes.push(xt - T.epStart); }
        }
      }
      if (!playing) { st.lastXt = null; st.lastG = null; return; }

      // ---- frame timing and clock
      st.dts.push(dt);
      if (st.lastXt != null) {
        const dx = xt - st.lastXt, dg = g - st.lastG;
        if (Math.abs(dg - dx) > 0.015) st.clockJumps.push({ g, by: dg - dx });
      }
      st.lastXt = xt; st.lastG = g;

      // ---- where the player stands relative to where the pads were placed
      const seg = game.segment;
      if (seg && seg !== lastSeg) {
        lastSeg = seg;
        segAcc = { label: seg.label, kind: seg.kind, n: 0, x: 0, z: 0, yaw: 0, maxZ: -9, minZ: 9 };
        segs.push(segAcc);
      }
      if (segAcc && fl & FLAG.HEAD_POSE) {
        const hb = { x: 0, y: 0, z: 0 };
        worldToBody(frame, { x: data[r + ix.hx], y: data[r + ix.hy], z: data[r + ix.hz] }, hb);
        const q = { x: data[r + ix.hqx], y: data[r + ix.hqy], z: data[r + ix.hqz], w: data[r + ix.hqw] };
        segAcc.n++; segAcc.x += hb.x; segAcc.z += hb.z;
        segAcc.yaw += wrap(yawFromQuat(q) - frame.yaw);
        segAcc.maxZ = Math.max(segAcc.maxZ, hb.z); segAcc.minZ = Math.min(segAcc.minZ, hb.z);
      }

      // ---- every punch pad near its beat: closest approach of each fist (raw, incl. estimated)
      const tp = { x: 0, y: 0, z: 0 };
      for (const tg of game.targets) {
        if (tg.isObstacle) continue;
        if (g < tg.hitTime - WIN_BEFORE || g > tg.hitTime + C.LATE_WINDOW) continue;
        let d = pads.get(tg.id);
        if (!d) { d = newPad(tg); pads.set(tg.id, d); }
        game.targetPos(tg, g, tp);
        for (const h of HANDS) {
          const f = bodies[h];
          if (!f.has) { d.hands[h].lostFrames.push(g); continue; }
          if (f.emu) d.hands[h].lostFrames.push(g);
          const dist = Math.hypot(f.b.x - tp.x, f.b.y - tp.y, f.b.z - tp.z);
          const H2 = d.hands[h];
          const v = velOf(raw[h]);
          const sp = Math.hypot(v.x, v.y, v.z);
          if (dist < H2.minDistAny) H2.minDistAny = dist;
          // the closest approach WHILE PUNCHING (a pad settling onto a resting fist says nothing)
          if (sp >= C.FEEDBACK_MIN_SPEED && sp < C.TELEPORT_SPEED && dist < H2.minDist) {
            const dir = REQUIRED_DIR[tg.type][h];
            H2.minDist = dist; H2.atG = g; H2.speed = sp;
            H2.cos = sp > 0.3 ? (v.x * dir.x + v.y * dir.y + v.z * dir.z) / sp : null;
            H2.emuAtMin = f.emu;
            H2.fistZ = f.b.z; H2.padZ = tp.z;
          }
          const sp2 = speedOf(raw[h]);
          if (sp2 < C.TELEPORT_SPEED) H2.peak = Math.max(H2.peak, sp2);   // ignore tracking jumps
        }
      }
    },
  });

  const game = base.games[base.games.length - 1]?.game;
  if (!game) return { header: H, error: 'the recording has no workout in it (it ended before the countdown)' };
  const D = DIFFICULTY[game.plan.difficulty];

  // ---- per pad verdicts
  const rows = [];
  for (const tg of game.targets) {
    if (tg.isObstacle || !pads.has(tg.id)) continue;
    const d = pads.get(tg.id);
    const h = tg.hand, H2 = d.hands[h];
    const lostNear = H2.lostFrames.filter((x) => Math.abs(x - H2.atG) <= CONTACT).length;
    const row = {
      id: tg.id, num: tg.num, type: tg.type, hand: h, hitTime: round(tg.hitTime, 2),
      result: tg.state, reason: tg.state === 'miss' ? tg.missReason : null,
      recorded: recorded.get(tg.id) || null,
      closestCm: Number.isFinite(H2.minDist) ? Math.round(H2.minDist * 100) : null,
      atOffsetMs: H2.atG != null ? Math.round((H2.atG - tg.hitTime) * 1000) : null,
      speedAtClosest: round(H2.speed, 2), peakSpeed: round(H2.peak, 2),
      dirCos: H2.cos == null ? null : round(H2.cos, 2), dirNeeded: REQUIRED_DIR[tg.type].cos,
      lostFramesNearContact: lostNear, estimatedAtClosest: !!H2.emuAtMin,
      padBeyondFistCm: H2.padZ != null ? Math.round((H2.padZ - H2.fistZ) * 100) : null,
    };
    row.verdict = tg.state === 'hit' ? 'hit' : tg.state === 'skipped' ? 'skipped (pause)' : tg.state === 'active' ? 'not finished' : verdict(row, D);
    rows.push(row);
  }

  // ---- what if the game used the Quest's estimated poses?
  const trust = replayRecording(rec, { trustEmulated: true }).games.at(-1)?.game;

  const track = {};
  for (const h of HANDS) {
    const T = st.track[h];
    if (T.inEp) T.episodes.push(0);
    const eps = T.episodes.sort((a, b) => a - b);
    track[h] = {
      noPosePct: pct(T.noPose, T.frames), estimatedPct: pct(T.emu, T.frames),
      lostWhenFastPct: pct(T.fastLost, T.fast), lostEpisodes: eps.length,
      medianLostMs: eps.length ? Math.round(eps[eps.length >> 1] * 1000) : 0,
      longestLostMs: eps.length ? Math.round(eps[eps.length - 1] * 1000) : 0,
    };
  }
  const dts = st.dts.slice().sort((a, b) => a - b);
  const med = dts.length ? dts[dts.length >> 1] : 0;
  const verdicts = {};
  for (const r of rows) verdicts[r.verdict] = (verdicts[r.verdict] || 0) + 1;
  const matched = rows.filter((r) => r.recorded).length;
  const same = rows.filter((r) => r.recorded && r.recorded === r.result).length;

  return {
    header: { mode: H.mode, created: H.created, userAgent: H.userAgent, settings: H.settings, planParams: H.planParams, frames: H.frames, endReason: H.endReason },
    replayMatchesRecording: { compared: matched, identical: same },
    totals: { pads: rows.length, hits: rows.filter((r) => r.result === 'hit').length, verdicts },
    whatIf: { trustEstimatedPoses: trust ? { hits: trust.stats.hits, misses: trust.stats.misses } : null },
    frames: {
      medianFps: med ? Math.round(1 / med) : 0,
      over30ms: dts.filter((x) => x > 0.03).length, worstMs: dts.length ? Math.round(dts[dts.length - 1] * 1000) : 0,
      clockJumps: st.clockJumps.length, biggestClockJumpMs: st.clockJumps.length ? Math.round(Math.max(...st.clockJumps.map((c) => Math.abs(c.by))) * 1000) : 0,
    },
    tracking: track,
    position: segs.filter((s) => s.n).map((s) => ({
      segment: s.label, kind: s.kind,
      forwardCm: Math.round((s.z / s.n) * 100), sideCm: Math.round((s.x / s.n) * 100),
      turnDeg: Math.round(((s.yaw / s.n) * 180) / Math.PI),
      mostForwardCm: Math.round(s.maxZ * 100), mostBackCm: Math.round(s.minZ * 100),
    })),
    pads: rows,
  };
}

function verdict(r, D) {
  const R = R_HIT * 100;
  if (r.peakSpeed < C.FEEDBACK_MIN_SPEED) return 'no punch thrown';
  if (r.closestCm == null || r.closestCm > 40) return 'no punch at this pad';
  if (r.lostFramesNearContact > 0 && r.closestCm <= R + 5) return 'tracking lost at contact';
  if (r.closestCm > R) {
    return r.padBeyondFistCm > 0 ? 'fist stopped short of the pad' : 'fist passed beside the pad';
  }
  if (r.reason === 'wrongHand') return 'wrong hand';
  if (r.dirCos != null && r.dirCos < r.dirNeeded) return 'direction rejected';
  if (r.peakSpeed < D.minSpeed) return 'too slow';
  return 'other (check travel / timing)';
}

function recordedResults(events) {
  const m = new Map();
  for (const e of events) {
    if (e.type === 'game:hit') m.set(e.id, 'hit');
    if (e.type === 'game:miss') m.set(e.id, 'miss');
    if (e.type === 'game:skipped') m.set(e.id, 'skipped');
  }
  return m;
}

function newStats() {
  const t = () => ({ frames: 0, noPose: 0, emu: 0, fast: 0, fastLost: 0, inEp: false, epStart: 0, episodes: [] });
  return { dts: [], clockJumps: [], lastXt: null, lastG: null, track: { left: t(), right: t() } };
}
function newPad(tg) {
  const h = () => ({ minDist: Infinity, minDistAny: Infinity, atG: null, speed: 0, peak: 0, cos: null, emuAtMin: false, lostFrames: [], fistZ: null, padZ: null });
  return { tg, hands: { left: h(), right: h() } };
}

// small ring buffer of raw positions for speed (over >= 20 ms, as the game does)
function ring() { return { t: new Float64Array(16), x: new Float64Array(16), y: new Float64Array(16), z: new Float64Array(16), i: 0, n: 0 }; }
function push(R, t, p) { R.t[R.i] = t; R.x[R.i] = p.x; R.y[R.i] = p.y; R.z[R.i] = p.z; R.i = (R.i + 1) % 16; R.n = Math.min(16, R.n + 1); }
function velOf(R) {
  if (R.n < 2) return { x: 0, y: 0, z: 0 };
  const a = (R.i - 1 + 16) % 16;
  let b = a;
  for (let k = 1; k < R.n; k++) { b = (a - k + 16) % 16; if (R.t[a] - R.t[b] >= 0.02) break; }
  const dt = R.t[a] - R.t[b];
  if (dt <= 0) return { x: 0, y: 0, z: 0 };
  return { x: (R.x[a] - R.x[b]) / dt, y: (R.y[a] - R.y[b]) / dt, z: (R.z[a] - R.z[b]) / dt };
}
function speedOf(R) { const v = velOf(R); return Math.hypot(v.x, v.y, v.z); }
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const round = (x, n) => (x == null ? null : Math.round(x * 10 ** n) / 10 ** n);
