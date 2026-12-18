// Tracks one fist: recent positions, velocity and recent peak speed.
// Handles the tracking problems that cause phantom hits in VR boxing games:
//  - controller tracking lost (pose missing or "emulated") -> no hits until it is stable again
//  - re-acquired controller appears somewhere else -> the jump must not count as a punch
//  - frame hitches / pauses -> no giant swept segment across the gap
//  - sensor jitter: velocity from a single frame difference is noisy (3 mm of jitter at 90 Hz
//    is ~0.5 m/s of fake speed), so speed is measured over >= 20 ms and a hit also needs real
//    travel (see travelAlong), which noise cannot produce.
import { C } from './config.js';

const RING = 24;
const VEL_BASELINE = 0.02;   // s

export class FistTracker {
  constructor(hand) {
    this.hand = hand;
    this.prev = { x: 0, y: 0, z: 0 };
    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };     // velocity over the last >= 20 ms
    this.speed = 0;
    this.prevT = 0;
    this.t = 0;
    this.validFrames = 0;                  // consecutive good frames
    this.tracked = false;
    this.rt = new Float64Array(RING).fill(-1);
    this.rx = new Float64Array(RING);
    this.ry = new Float64Array(RING);
    this.rz = new Float64Array(RING);
    this.rs = new Float64Array(RING);
    this.ri = 0;                           // next write index
    this.glitches = 0;
  }

  reset() {
    this.validFrames = 0;
    this.speed = 0;
    this.vel.x = this.vel.y = this.vel.z = 0;
    this.rt.fill(-1);
  }

  /** A swept segment prev->pos is usable for hit tests only after 3 good frames in a row. */
  get canHit() { return this.validFrames >= 3; }

  update(t, p, tracked) {
    this.tracked = !!tracked;
    if (!tracked) { this.reset(); return; }
    if (this.validFrames === 0) {
      this._push(t, p, 0);
      this.prev.x = p.x; this.prev.y = p.y; this.prev.z = p.z;
      this.prevT = t;
      this.validFrames = 1;
      return;
    }
    const dt = t - this.t;
    if (dt <= 0) return;                           // duplicate frame
    if (dt > C.MAX_STEP) {                         // discontinuity: restart from here
      this.reset();
      this.update(t, p, tracked);
      return;
    }
    const raw = Math.hypot(p.x - this.pos.x, p.y - this.pos.y, p.z - this.pos.z) / dt;
    if (raw > C.TELEPORT_SPEED) {                  // tracking glitch, not a punch
      this.glitches++;
      this.reset();
      this.update(t, p, tracked);
      return;
    }
    this.prev.x = this.pos.x; this.prev.y = this.pos.y; this.prev.z = this.pos.z;
    this.prevT = this.t;
    // velocity over a baseline of >= 20 ms (at least one frame)
    let j = -1;
    for (let k = 1; k < RING; k++) {
      const i = (this.ri - k + RING) % RING;
      if (this.rt[i] < 0) break;
      j = i;
      if (t - this.rt[i] >= VEL_BASELINE) break;
    }
    const bt = t - this.rt[j];
    this.vel.x = (p.x - this.rx[j]) / bt;
    this.vel.y = (p.y - this.ry[j]) / bt;
    this.vel.z = (p.z - this.rz[j]) / bt;
    this.speed = Math.hypot(this.vel.x, this.vel.y, this.vel.z);
    this._push(t, p, this.speed);
    this.validFrames++;
  }

  _push(t, p, s) {
    const i = this.ri;
    this.rt[i] = t; this.rx[i] = p.x; this.ry[i] = p.y; this.rz[i] = p.z; this.rs[i] = s;
    this.ri = (i + 1) % RING;
    this.pos.x = p.x; this.pos.y = p.y; this.pos.z = p.z; this.t = t;
  }

  /** Peak speed in the last SPEED_WINDOW seconds (a punch is usually decelerating at contact). */
  peakSpeed() {
    let m = this.speed;
    const from = this.t - C.SPEED_WINDOW;
    for (let i = 0; i < RING; i++) if (this.rt[i] >= from && this.rs[i] > m) m = this.rs[i];
    return m;
  }

  /** How far the fist travelled along unit vector d during the last `window` seconds. */
  travelAlong(d, window) {
    let j = -1;
    for (let k = 1; k < RING; k++) {
      const i = (this.ri - 1 - k + RING) % RING;
      if (this.rt[i] < 0) break;
      j = i;
      if (this.t - this.rt[i] >= window) break;
    }
    if (j < 0) return 0;
    return (this.pos.x - this.rx[j]) * d.x + (this.pos.y - this.ry[j]) * d.y + (this.pos.z - this.rz[j]) * d.z;
  }
}
