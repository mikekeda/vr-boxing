// Calibration: the player stands still looking ahead; we measure eye height, position and heading.
// Everything (targets, obstacles, menus) is then placed relative to the player, so it works for any
// height, any spot in the room and any direction - instead of assuming the player faces world -Z.
import { makeProfile, makeFrame } from './config.js';

export class Calibrator {
  constructor(duration = 1.5) {
    this.duration = duration;
    this.reset();
  }

  reset() {
    this.samples = [];
    this.start = null;
    this.restarts = 0;
  }

  /** Feed one head sample (world position + yaw). Returns progress 0..1. */
  add(t, pos, yaw) {
    if (this.start === null) this.start = t;
    const first = this.samples[0];
    if (first) {
      const moved = Math.hypot(pos.x - first.x, pos.y - first.y, pos.z - first.z);
      let dyaw = Math.abs(yaw - first.yaw);
      if (dyaw > Math.PI) dyaw = 2 * Math.PI - dyaw;
      if (moved > 0.08 || dyaw > 0.26) {          // moved > 8 cm or turned > 15 degrees: start over
        this.samples.length = 0;
        this.start = t;
        this.restarts++;
      }
    }
    this.samples.push({ t, x: pos.x, y: pos.y, z: pos.z, yaw });
    return this.progress(t);
  }

  progress(t) { return this.start === null ? 0 : Math.min(1, (t - this.start) / this.duration); }
  done(t) { return this.progress(t) >= 1 && this.samples.length >= 3; }

  /**
   * @param {object} opts { heightOverride (m or 0 = auto), stance, distanceAdjust, floorKnown }
   * @returns {{frame, profile, measuredHeight, heightSource}}
   */
  result({ heightOverride = 0, stance = 'orthodox', distanceAdjust = 0, floorKnown = true, jabReach = 0 } = {}) {
    const n = this.samples.length;
    let x = 0, y = 0, z = 0, sx = 0, cx = 0;
    for (const s of this.samples) { x += s.x; y += s.y; z += s.z; sx += Math.sin(s.yaw); cx += Math.cos(s.yaw); }
    x /= n; y /= n; z /= n;
    const yaw = Math.atan2(sx, cx);
    const measuredHeight = y / 0.936;
    let height, heightSource;
    if (heightOverride > 0) { height = heightOverride; heightSource = 'settings'; }
    else if (floorKnown && measuredHeight >= 1.3 && measuredHeight <= 2.2) { height = measuredHeight; heightSource = 'measured'; }
    else { height = 1.72; heightSource = 'default'; }
    const profile = makeProfile({ height, stance, distanceAdjust, jabReach });
    // Anchor the body frame on the real eyes: the virtual floor sits profile.eyeY below them.
    const frame = makeFrame(x, y - profile.eyeY, z, yaw);
    return { frame, profile, measuredHeight, heightSource };
  }
}

/**
 * Reach check: the player throws a jab and holds it out; we measure how far in front of the eyes
 * the fist gets (body frame, so it works in any spot and heading). Pad distances scale with it.
 * Feed the lead fist and head every frame; done when the fist has been held still and far enough
 * out for `hold` seconds.
 */
export class ReachMeter {
  constructor({ hold = 0.4, minReach = 0.3, still = 0.03 } = {}) {
    Object.assign(this, { hold, minReach, still });
    this.reset();
  }

  reset() { this.samples = []; this.value = null; this.best = 0; }

  /** @returns progress 0..1 */
  add(t, fist, head, tracked) {
    if (this.value !== null) return 1;
    if (!tracked) { this.samples.length = 0; return 0; }
    const ext = fist.z - head.z;
    if (ext > this.best) this.best = ext;
    this.samples.push({ t, ext });
    while (this.samples.length && this.samples[0].t < t - this.hold) this.samples.shift();
    const s = this.samples;
    if (ext < this.minReach) return Math.max(0, ext / this.minReach) * 0.5;
    let lo = Infinity, hi = -Infinity, sum = 0;
    for (const x of s) { lo = Math.min(lo, x.ext); hi = Math.max(hi, x.ext); sum += x.ext; }
    if (hi - lo > this.still || lo < this.minReach) return 0.5;
    const held = t - s[0].t;
    if (held >= this.hold * 0.95) this.value = sum / s.length;
    return 0.5 + 0.5 * Math.min(1, held / this.hold);
  }

  get done() { return this.value !== null; }
}
