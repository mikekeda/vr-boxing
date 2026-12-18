// Tiny allocation-free vector helpers. Vectors are plain {x, y, z} objects.
// Body-frame convention used by all game logic: x = right, y = up, z = forward (away from the player).

export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const set = (o, x, y, z) => { o.x = x; o.y = y; o.z = z; return o; };
export const copy = (o, a) => { o.x = a.x; o.y = a.y; o.z = a.z; return o; };
export const sub = (o, a, b) => { o.x = a.x - b.x; o.y = a.y - b.y; o.z = a.z - b.z; return o; };
export const add = (o, a, b) => { o.x = a.x + b.x; o.y = a.y + b.y; o.z = a.z + b.z; return o; };
export const scale = (o, a, s) => { o.x = a.x * s; o.y = a.y * s; o.z = a.z * s; return o; };
export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const len = (a) => Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const lerp = (o, a, b, t) => {
  o.x = a.x + (b.x - a.x) * t; o.y = a.y + (b.y - a.y) * t; o.z = a.z + (b.z - a.z) * t; return o;
};
export const normalize = (o, a) => {
  const l = len(a);
  if (l < 1e-9) return set(o, 0, 0, 0);
  return scale(o, a, 1 / l);
};
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Does the segment a->b pass within radius r of the origin?
 * (a and b are already relative to the sphere centre.) Includes the case where a is inside.
 * Sweeping the segment instead of testing only the current point prevents "tunnelling":
 * a 6 m/s punch moves ~8 cm per frame at 72 Hz, enough to skip over a target edge.
 */
export function segmentHitsSphere(ax, ay, az, bx, by, bz, r) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const dd = dx * dx + dy * dy + dz * dz;
  let t = 0;
  if (dd > 1e-12) {
    t = -(ax * dx + ay * dy + az * dz) / dd;
    if (t < 0) t = 0; else if (t > 1) t = 1;
  }
  const px = ax + dx * t, py = ay + dy * t, pz = az + dz * t;
  return px * px + py * py + pz * pz <= r * r;
}

/** Minimum-jerk easing 0..1 -> 0..1 (a good model of human reaching/punching motion). */
export const minJerk = (u) => {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * u * (10 - 15 * u + 6 * u * u);
};
