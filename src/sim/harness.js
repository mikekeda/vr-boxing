// Headless simulation: a simulated boxer plays a whole workout against the real game rules.
// Mirrors what the app does each frame: calibrate -> convert poses to the body frame -> game.update.
import { makeProfile, makeFrame, worldToBody, bodyToWorld } from '../core/config.js';
import { Calibrator } from '../core/calibration.js';
import { buildWorkout } from '../core/workout.js';
import { Game } from '../core/game.js';
import { Boxer } from './boxer.js';
import { makeRng } from '../core/rng.js';

export function runSimulation(o = {}) {
  const {
    height = 1.75, stance = 'orthodox', difficulty = 'normal', workout = 'quick', seed = 1,
    skill = 'perfect', fps = 90, frameJitter = 0, hitchEvery = 0, hitchLen = 0.3,
    yaw = 0.6, origin = { x: 0.4, z: -0.3 }, anyHand = false, limitSeconds,
    heightOverride = 0, floorKnown = true, weightKg = 75, guardCoach = true,
    botStance = stance, collect = false, onFrame, body = null,
  } = o;
  const rng = makeRng(seed * 31 + 5);
  // The bot's real body, standing somewhere in the room, facing some direction.
  const trueFrame = makeFrame(origin.x, floorKnown ? 0 : -1.6, origin.z, yaw);
  const botProfile = makeProfile({ height, stance: botStance });

  // 1) calibration: bot stands still, app measures head
  const bot = new Boxer({ profile: botProfile, skill, difficulty, seed: seed * 7 + 1, targetSource: null, body, bodyFrom: 0 });
  const cal = new Calibrator(1.5);
  const w = { x: 0, y: 0, z: 0 };
  let t = -2.5;
  while (!cal.done(t)) {
    const p = bot.pose(t);
    bodyToWorld(trueFrame, p.head, w);
    cal.add(t, w, yaw);
    t += 1 / fps;
    if (t > 10) throw new Error('calibration never finished');
  }
  const calib = cal.result({ heightOverride, stance, floorKnown });
  const { frame, profile } = calib;

  // 2) the workout
  const plan = buildWorkout({ workout, difficulty, stance, seed, limitSeconds });
  const game = new Game({ plan, profile, options: { anyHand, weightKg, guardCoach } });

  // The bot sees targets where the game draws them (game body frame -> world -> bot body frame).
  const tb = { x: 0, y: 0, z: 0 }, tw = { x: 0, y: 0, z: 0 };
  bot.targetSource = (tg, tt, out) => {
    game.targetPos(tg, tt, tb);
    bodyToWorld(frame, tb, tw);
    return worldToBody(trueFrame, tw, out);
  };

  const counts = {};
  const log = [];
  const input = {
    head: { x: 0, y: 0, z: 0, tracked: true },
    left: { x: 0, y: 0, z: 0, tracked: true },
    right: { x: 0, y: 0, z: 0, tracked: true },
  };
  t = 0;
  let frames = 0;
  let nextHitch = hitchEvery ? hitchEvery : Infinity;
  const end = plan.duration + 0.5;
  while (t <= end && !game.finished) {
    bot.observe(t, game.targets);
    const p = bot.pose(t);
    for (const k of ['head', 'left', 'right']) {
      bodyToWorld(trueFrame, p[k], w);   // what the headset would report
      worldToBody(frame, w, input[k]);   // what the app gives the game
      input[k].tracked = p[k].tracked;
    }
    game.update(t, input);
    for (const ev of game.drainEvents()) {
      counts[ev.type] = (counts[ev.type] || 0) + 1;
      if (collect) log.push({ type: ev.type, t: ev.t, id: ev.target?.id, kind: ev.target?.kind, num: ev.target?.num, hand: ev.hand, speed: ev.speed, quality: ev.quality });
    }
    if (onFrame) onFrame({ t, game, bot, input, frame, trueFrame });
    frames++;
    let dt = (1 / fps) * (1 + frameJitter * rng.gauss());
    if (dt < 0.002) dt = 0.002;
    if (t + dt >= nextHitch) { dt += hitchLen; nextHitch += hitchEvery; }
    t += dt;
  }
  return { summary: game.summary(), counts, log, game, plan, calib, bot, frames };
}
