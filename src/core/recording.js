// Session recording: everything needed to re-run a real headset session through the game rules
// offline, frame by frame, and see exactly why each pad did or did not count.
//
// Per frame we store the RAW headset and controller poses (also the ones the Quest marks as
// "estimated", which the game currently ignores), the tracking flags, the clocks and the app state.
// Events (calibration, game start, hits/misses, pauses) go in a JSON header.
// Pure module: no DOM, no WebXR. Used by the app (recording), the replay tool and the tests.
import { buildWorkout } from './workout.js';
import { Game, RULES_VERSION } from './game.js';
import { makeFrame, worldToBody } from './config.js';

export const REC_VERSION = 1;
const MAGIC = 'BXREC1\n';

export const FIELDS = [
  'rt',   // real time, s since recording start (performance.now)
  'xt',   // XR frame time, s since recording start (rAF time from the browser)
  'dt',   // frame-to-frame time used by the app, s
  'g',    // game time given to game.update this frame (NaN when the game was not updated)
  'aud',  // audio output clock (s, AudioContext time; NaN when audio is off)
  'state',
  'flags',
  'hx', 'hy', 'hz', 'hqx', 'hqy', 'hqz', 'hqw',
  'lx', 'ly', 'lz', 'lqx', 'lqy', 'lqz', 'lqw',
  'rx', 'ry', 'rz', 'rqx', 'rqy', 'rqz', 'rqw',
];
export const NF = FIELDS.length;
export const IX = Object.fromEntries(FIELDS.map((k, i) => [k, i]));
export const STATES = ['idle', 'menu', 'calibrate', 'countdown', 'play', 'paused', 'results', 'error', 'reach'];
export const FLAG = {
  HEAD_POSE: 1, HEAD_EMU: 2,
  L_POSE: 4, L_EMU: 8, L_HAND: 16,
  R_POSE: 32, R_EMU: 64, R_HAND: 128,
  A: 256, B: 512, TRIGGER: 1024,
  TRUST_EMU: 2048,   // the app was told to trust estimated poses (emulator)
};
const HAND_BITS = { left: [FLAG.L_POSE, FLAG.L_EMU, FLAG.L_HAND], right: [FLAG.R_POSE, FLAG.R_EMU, FLAG.R_HAND] };
const MAX_FRAMES = 90 * 60 * 45;   // 45 minutes at 90 Hz (~28 MB): stop recording frames after that

export class Recorder {
  /** @param {object} meta  anything useful: settings, device, mode, plan parameters */
  constructor(meta = {}) {
    this.meta = { version: REC_VERSION, rules: RULES_VERSION, fields: FIELDS, states: STATES, created: new Date().toISOString(), ...meta };
    this.events = [];
    this.n = 0;
    this.buf = new Float64Array(NF * 90 * 120);
    this.t0 = null;
    this.truncated = false;
  }

  _rel(now) { if (this.t0 === null) this.t0 = now; return now - this.t0; }

  /**
   * @param {object} o { now, xt, dt, g, aud, state, wi, trust }  wi = world input with raw poses
   */
  frame(o) {
    if (this.n >= MAX_FRAMES) { this.truncated = true; return; }
    if ((this.n + 1) * NF > this.buf.length) {
      const nb = new Float64Array(this.buf.length * 2);
      nb.set(this.buf);
      this.buf = nb;
    }
    const b = this.buf, i = this.n * NF, wi = o.wi;
    b[i] = this._rel(o.now);
    b[i + 1] = o.xt == null ? NaN : o.xt - this.t0;
    b[i + 2] = o.dt;
    b[i + 3] = o.g == null ? NaN : o.g;
    b[i + 4] = o.aud == null ? NaN : o.aud;
    b[i + 5] = Math.max(0, STATES.indexOf(o.state));
    let fl = 0;
    const h = wi.head;
    if (h.hasPose) fl |= FLAG.HEAD_POSE;
    if (h.emulated) fl |= FLAG.HEAD_EMU;
    putPose(b, i + 7, h.raw);
    let k = i + 14;
    for (const hand of ['left', 'right']) {
      const f = wi[hand], [P, E, H] = HAND_BITS[hand];
      if (f.hasPose) fl |= P;
      if (f.emulated) fl |= E;
      if (f.isHand) fl |= H;
      putPose(b, k, f.raw);
      k += 7;
    }
    if (wi.buttons.a) fl |= FLAG.A;
    if (wi.buttons.b) fl |= FLAG.B;
    if (wi.buttons.trigger) fl |= FLAG.TRIGGER;
    if (o.trust) fl |= FLAG.TRUST_EMU;
    b[i + 6] = fl;
    this.n++;
  }

  /** Something happened: stored with the index of the NEXT frame and the real time. */
  event(type, data = {}, now) {
    this.events.push({ type, i: this.n, rt: now == null || this.t0 === null ? null : now - this.t0, ...data });
  }

  /** Binary file: magic, uint32 header length, JSON header, padding to 8 bytes, Float64 frames. */
  encode(extra = {}) {
    const header = JSON.stringify({ ...this.meta, ...extra, frames: this.n, truncated: this.truncated, events: this.events });
    const hb = new TextEncoder().encode(header);
    const pre = MAGIC.length + 4 + hb.length;
    const pad = (8 - (pre % 8)) % 8;
    const out = new Uint8Array(pre + pad + this.n * NF * 8);
    out.set(new TextEncoder().encode(MAGIC), 0);
    new DataView(out.buffer).setUint32(MAGIC.length, hb.length, true);
    out.set(hb, MAGIC.length + 4);
    out.set(new Uint8Array(this.buf.buffer, 0, this.n * NF * 8), pre + pad);
    return out;
  }
}

function putPose(b, i, p) {
  b[i] = p.x; b[i + 1] = p.y; b[i + 2] = p.z;
  b[i + 3] = p.qx; b[i + 4] = p.qy; b[i + 5] = p.qz; b[i + 6] = p.qw;
}

export function decodeRecording(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const magic = new TextDecoder().decode(u8.subarray(0, MAGIC.length));
  if (magic !== MAGIC) throw new Error('not a boxing session recording');
  const len = new DataView(u8.buffer, u8.byteOffset).getUint32(MAGIC.length, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(MAGIC.length + 4, MAGIC.length + 4 + len)));
  const pre = MAGIC.length + 4 + len;
  const start = pre + ((8 - (pre % 8)) % 8);
  // a real copy (Node's Buffer.slice would return a view into a shared pool) so it is 8-byte aligned
  const copy = Uint8Array.prototype.slice.call(u8, start, start + header.frames * header.fields.length * 8);
  return { header, data: new Float64Array(copy.buffer), nf: header.fields.length };
}

/**
 * Re-run a recorded session through the game rules.
 * policy: { trustEmulated } - lets us try "what if" input rules against real data.
 * Returns the replayed game, its events, and per-frame body-frame samples for analysis.
 */
export function replayRecording(rec, policy = {}, { onFrame } = {}) {
  const { header, data, nf } = rec;
  const ix = Object.fromEntries(header.fields.map((k, i) => [k, i]));
  const evByFrame = new Map();
  for (const e of header.events) {
    if (!evByFrame.has(e.i)) evByFrame.set(e.i, []);
    evByFrame.get(e.i).push(e);
  }
  let game = null, frame = makeFrame(0, 0, 0, 0);
  const games = [];
  const wi = { head: pose(), left: pose(), right: pose() };
  const bi = { head: pose(), left: pose(), right: pose() };
  const out = [];
  for (let n = 0; n < header.frames; n++) {
    for (const e of evByFrame.get(n) || []) {
      if (e.type === 'frame') {
        frame = makeFrame(e.frame.ox, e.frame.oy, e.frame.oz, e.frame.yaw);
        if (game && !e.fresh) game.reanchor();    // resumed after a pause: the app re-centres too
      }
      if (e.type === 'game') {
        game = new Game({ plan: buildWorkout(e.planParams), profile: e.profile, options: e.options });
        games.push({ game, events: [], startFrame: n });
      }
    }
    const r = n * nf;
    const fl = data[r + ix.flags];
    const trust = !!policy.trustEmulated || !!(fl & FLAG.TRUST_EMU);
    // reproduce readXR: a pose only updates the position when it counts as tracked
    readPose(data, r + ix.hx, wi.head, true, !!(fl & FLAG.HEAD_POSE) && (!(fl & FLAG.HEAD_EMU) || trust), !!(fl & FLAG.HEAD_POSE));
    readPose(data, r + ix.lx, wi.left, false, !!(fl & FLAG.L_POSE) && (!(fl & FLAG.L_EMU) || trust));
    readPose(data, r + ix.rx, wi.right, false, !!(fl & FLAG.R_POSE) && (!(fl & FLAG.R_EMU) || trust));
    for (const k of ['head', 'left', 'right']) {
      worldToBody(frame, wi[k], bi[k]);
      bi[k].tracked = wi[k].tracked;
    }
    const g = data[r + ix.g];
    if (game && Number.isFinite(g) && !game.finished) {
      game.update(g, bi);
      const cur = games[games.length - 1];
      for (const ev of game.drainEvents()) cur.events.push(ev);
    }
    if (onFrame) onFrame({ n, r, data, ix, fl, frame, wi, bi, game, g });
  }
  return { games, out };
}

function pose() { return { x: 0, y: 0, z: 0, tracked: false }; }

function readPose(d, i, o, isHead, tracked, hasPose) {
  // head: position always follows the pose when there is one (as in readXR); hands: only when tracked
  if ((isHead && hasPose) || (!isHead && tracked)) { o.x = d[i]; o.y = d[i + 1]; o.z = d[i + 2]; }
  o.tracked = tracked;
}
