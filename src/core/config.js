// Game tuning, body proportions, punch definitions and coordinate frames.
import { clamp } from './vec.js';

export const DIFFICULTY = {
  easy: {
    label: 'Easy', bpm: 108, approach: 2.4, minSpeed: 1.2, powerSpeed: 3.0,
    obstacleEvery: 6, gapBeats: 3, duckDepth: 0.14, slipDist: 0.10, pools: ['easy'],
  },
  normal: {
    label: 'Normal', bpm: 122, approach: 2.0, minSpeed: 1.5, powerSpeed: 3.5,
    obstacleEvery: 4, gapBeats: 2, duckDepth: 0.17, slipDist: 0.12, pools: ['easy', 'normal', 'normal'],
  },
  hard: {
    label: 'Hard', bpm: 136, approach: 1.7, minSpeed: 1.8, powerSpeed: 4.0,
    obstacleEvery: 3, gapBeats: 2, duckDepth: 0.20, slipDist: 0.14, pools: ['normal', 'hard', 'hard'],
  },
};

// Seconds. Rounds are separated by rest periods; warm-up is followed by a short "get ready" rest.
export const WORKOUTS = {
  quick: { label: 'Quick (~6 min)', warmup: 60, rounds: 2, round: 120, rest: 30, cooldown: 45 },
  standard: { label: 'Standard (~12 min)', warmup: 90, rounds: 3, round: 150, rest: 40, cooldown: 60 },
  long: { label: 'Long (~22 min)', warmup: 120, rounds: 5, round: 180, rest: 45, cooldown: 90 },
};

// Boxing numbering: 1 jab, 2 cross, 3 lead hook, 4 rear hook, 5 lead uppercut, 6 rear uppercut.
export const PUNCHES = {
  1: { lead: true, type: 'straight', name: 'Jab' },
  2: { lead: false, type: 'straight', name: 'Cross' },
  3: { lead: true, type: 'hook', name: 'Lead hook' },
  4: { lead: false, type: 'hook', name: 'Rear hook' },
  5: { lead: true, type: 'uppercut', name: 'Lead uppercut' },
  6: { lead: false, type: 'uppercut', name: 'Rear uppercut' },
};

export function handFor(num, stance) {
  const lead = stance === 'southpaw' ? 'right' : 'left';
  const rear = lead === 'left' ? 'right' : 'left';
  return PUNCHES[num].lead ? lead : rear;
}

export const C = {
  TARGET_RADIUS: 0.13,       // pad radius (m)
  FIST_RADIUS: 0.06,         // glove radius (m)
  // Every pad and obstacle flies at ONE constant speed from where it appears to the beat. Eyes judge
  // arrival time assuming the speed stays the same: pads that slow down near you look like they
  // arrive early (players punched 80-190 ms early) and slow pads pile up in front of you. Pads
  // appear PAD_SPEED x the difficulty's approach time away (4-6 m) and fade in.
  PAD_SPEED: 2.5,            // m/s
  SETTLE_DIST: 0.12,         // m; after the beat a pad not yet hit stops within this distance
  HIT_LEAD: 0.05,            // s; a glove also hits where the pad will be this much later (~12 cm):
                             // the pad closes that gap faster than the eye can tell
  EARLY_LOOK: 0.35,          // s before the beat a punch that would have hit the pad's beat spot counts as TOO EARLY
  LATE_WINDOW: 0.3,          // s after the beat before a target counts as missed
  PERFECT_WINDOW: 0.09,
  GOOD_WINDOW: 0.18,
  FEEDBACK_MIN_SPEED: 0.8,   // below this a contact is treated as accidental (resting hand) - no feedback
  HAND_MIN_GAP: 0.4,         // never ask the same hand to punch twice within this many seconds
  MAX_STEP: 0.25,            // a frame gap longer than this is a discontinuity (hitch / pause)
  TELEPORT_SPEED: 25,        // m/s; faster than any human hand -> tracking glitch
  SPEED_WINDOW: 0.08,        // s; hit speed = peak speed in this window (punches decelerate at contact)
  HEAD_RADIUS: 0.10,
  MIN_TRAVEL: 0.05,          // m the fist must have moved toward the pad in TRAVEL_WINDOW (real punch, not jitter)
  TRAVEL_WINDOW: 0.12,
  // Pads are placed relative to where the player is NOW (a boxing stance is ~20 cm further forward
  // and lower than the "stand tall" calibration; players also drift around the room). The anchor
  // follows the head slowly, so leaning into a punch doesn't drag the pad, and each pad locks its
  // position shortly before its beat.
  ANCHOR_TAU: 1.0,           // s, how slowly the anchor follows the head
  ANCHOR_LOCK: 0.5,          // s before the beat a pad stops following
  ANCHOR_MAX_XZ: 0.8,        // m, furthest the anchor may move from the calibration spot
  ANCHOR_MIN_Y: -0.15,       // m, follows a lowered stance, but not a squat or a duck
  ANCHOR_MAX_Y: 0.05,
  OBSTACLE_FREEZE: 0.8,      // s around an obstacle the anchor doesn't move (a dodge is not a stance change)
  NEAR_MISS: 0.15,           // m beyond contact distance a punch at the beat counts as TOO SHORT
  EARLY_REACH: 0.35,         // m beyond contact distance a punch well before the beat counts as TOO EARLY
};

/**
 * Body proportions from standing height (anthropometric ratios). All values in the
 * calibrated body frame where y=0 is the floor and the eyes are at (0, eyeY, 0).
 */
export function makeProfile({ height = 1.72, stance = 'orthodox', distanceAdjust = 0, jabReach = 0 } = {}) {
  const H = clamp(height, 1.3, 2.2);
  const est = JAB_REACH * H;
  return {
    height: H,
    stance,
    lead: stance === 'southpaw' ? 'right' : 'left',
    eyeY: 0.936 * H,
    chinY: 0.87 * H,
    shoulderY: 0.818 * H,
    chestY: 0.72 * H,
    shoulderX: 0.129 * H,
    shoulderZ: -0.07,
    // shoulder -> centre of a closed fist at full extension
    reach: 0.37 * H,
    // how far in front of the eyes the fist gets in a jab (measured at setup, else estimated)
    jabReach: jabReach > 0 ? clamp(jabReach, 0.26 * H, 0.42 * H) : est,
    jabReachSource: jabReach > 0 ? 'measured' : 'estimated',
    distanceAdjust: clamp(distanceAdjust, -0.12, 0.12),
  };
}

/** Jab reach in front of the eyes as a fraction of height (measured in a Quest session: 58 cm at 1.70 m). */
export const JAB_REACH = 0.34;

/**
 * Where a pad is at its beat, relative to the player's head (x right, y up from the eyes, z forward).
 * The game adds where the head currently is (see Game anchor), so this holds in any stance.
 *
 * Depths are where each punch naturally lands, as a fraction of the player's jab reach (measured from
 * a real session: jab/cross end ~58 cm in front of the eyes, hooks ~36-41 cm, uppercuts ~30 cm, at
 * 1.70 m). A pad is struck on its near surface: the hit registers when the glove reaches it, which is
 * ~17 cm before the pad's centre - so a straight pad's centre sits a little BEYOND full reach and the
 * hit lands at ~85% of extension, before the elbow locks out (the classic VR-boxing elbow injury).
 */
// Spots are where a pad is ON the beat. A straight's spot is a little inside the jab's natural end
// point (aim through the target: an on-time punch lands with the arm still extending). Hooks and
// uppercuts sit where they naturally land: closer spots made players hit them 120-150 ms early.
const SPOT_RULES = {
  straight: { x: 0.12, y: -0.07, depth: (R) => R - 0.01, jx: 0.04, jy: 0.05 },
  // Hook pads sit OUTSIDE the guard line so they're met by a looping hook travelling inward - a
  // straight push from the guard moves outward to them and fails the direction check.
  hook: { x: 0.18, y: -0.10, depth: (R, H) => Math.max(0.65 * R, 0.19 * H), jx: 0.03, jy: 0.04 },
  // uppercut pads sit low and close: the fist rises into them from below
  // (bent-arm pads never come closer than ~1/5 of height, even with a short measured reach)
  uppercut: { x: 0.08, y: -0.15, depth: (R, H) => Math.max(0.55 * R, 0.17 * H), jx: 0.03, jy: 0.04 },
};

export function targetSpot(P, type, hand, jx = 0, jy = 0, out = { x: 0, y: 0, z: 0 }) {
  const r = SPOT_RULES[type];
  const side = hand === 'left' ? -1 : 1;
  const R = P.jabReach ?? JAB_REACH * P.height;     // profiles from older recordings have no jabReach
  out.x = side * r.x + jx * r.jx;
  out.y = P.eyeY + r.y + jy * r.jy;
  out.z = r.depth(R, P.height) + (P.distanceAdjust || 0);
  return out;
}

/** Direction the fist must be travelling to count, per punch type and hand, plus min cosine. */
const INV = 1 / Math.hypot(1, 0.45);
const UP = 1 / Math.hypot(1, 0.4);
export const REQUIRED_DIR = {
  straight: { left: { x: 0, y: 0, z: 1 }, right: { x: 0, y: 0, z: 1 }, cos: 0.7 },
  // hooks travel across the body (left hand moves +x / right hand moves -x), usually a bit forward
  hook: { left: { x: INV, y: 0, z: 0.45 * INV }, right: { x: -INV, y: 0, z: 0.45 * INV }, cos: 0.6 },
  uppercut: { left: { x: 0, y: UP, z: 0.4 * UP }, right: { x: 0, y: UP, z: 0.4 * UP }, cos: 0.55 },
};

/**
 * Body frame <-> world (WebXR / three.js: +x right, +y up, -z forward).
 * frame = { ox, oy, oz, yaw }: origin is under the calibrated head position; oy is the virtual floor.
 */
export function makeFrame(ox = 0, oy = 0, oz = 0, yaw = 0) {
  return { ox, oy, oz, yaw, c: Math.cos(yaw), s: Math.sin(yaw) };
}

export function worldToBody(F, w, out) {
  const dx = w.x - F.ox, dy = w.y - F.oy, dz = w.z - F.oz;
  out.x = dx * F.c - dz * F.s;
  out.y = dy;
  out.z = -dx * F.s - dz * F.c;
  return out;
}

export function bodyToWorld(F, b, out) {
  out.x = F.ox + b.x * F.c - b.z * F.s;
  out.y = F.oy + b.y;
  out.z = F.oz - b.x * F.s - b.z * F.c;
  return out;
}

/** Heading (yaw) from a quaternion: the horizontal direction the -z axis points to. */
export function yawFromQuat(q) {
  // forward = q * (0,0,-1)
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.atan2(-fx, -fz);
}
