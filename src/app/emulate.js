// Dry run on a computer: Meta's Immersive Web Emulation Runtime (IWER) pretends to be a Quest 3, so
// the REAL WebXR code path runs (session, reference space, controllers, poses, buttons, haptics).
// A simulated boxer drives the emulated headset and controllers, including punching the menu button.
import { XRDevice, metaQuest3 } from '../../vendor/iwer/iwer.module.js';
import { Boxer } from '../sim/boxer.js';
import * as THREE from 'three';
import { makeProfile, makeFrame, worldToBody, bodyToWorld } from '../core/config.js';
import { gripQuatFor } from './gloves.js';

export function installEmulator() {
  const dev = new XRDevice(metaQuest3);
  dev.installRuntime({ forceInstall: true });   // desktop Chrome exposes navigator.xr with no headset
  dev.stereoEnabled = false;
  return dev;
}

export function makeDriver(dev, { skill = 'good', height = 1.75, yaw = 0.5, origin = { x: 0.4, z: -0.6 }, stance = 'orthodox' } = {}) {
  const botFrame = makeFrame(origin.x, 0, origin.z, yaw);
  const profile = makeProfile({ height, stance });
  const tb = { x: 0, y: 0, z: 0 }, tw = { x: 0, y: 0, z: 0 }, w = { x: 0, y: 0, z: 0 };
  const offset = { left: { x: 0, y: 0, z: 0, n: 0 }, right: { x: 0, y: 0, z: 0, n: 0 } };
  const commanded = { left: { x: 0, y: 0, z: 0 }, right: { x: 0, y: 0, z: 0 } };
  const qy = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
  // controller orientation: the emulator's grip pose = commanded rotation * a fixed offset. Learn the
  // offset, then command the rotation that makes the grip pose hold a forward-facing glove.
  const facing = new THREE.Quaternion(qy.x, qy.y, qy.z, qy.w);
  const qCmd = { left: facing.clone(), right: facing.clone() };
  const qOff = { left: null, right: null };
  const tq = new THREE.Quaternion();
  let bot = null, botGame = undefined, pressedFor = -1, jabFor = -1;
  const stats = { menuPresses: 0, frames: 0 };

  const makeBot = (app) => new Boxer({
    profile, skill, difficulty: app.settings.difficulty, seed: 3,
    targetSource: (tg, t, out) => {
      app.game.targetPos(tg, t, tb);
      bodyToWorld(app.frame, tb, tw);
      return worldToBody(botFrame, tw, out);
    },
  });

  function beforeFrame(app, now) {
    if (!dev.activeSession) return;
    stats.frames++;
    if (app.game !== botGame) { botGame = app.game; bot = makeBot(app); }
    const playing = app.state === 'play' || app.state === 'paused';
    const bt = playing ? app.g : now;
    if (app.state === 'play' && app.game) bot.observe(app.g, app.game.targets);

    // learn the controller grip offset (where the app sees the fist vs where we put the controller)
    for (const h of ['left', 'right']) {
      const f = app.wi[h], o = offset[h];
      if (f.tracked && o.n < 30 && app.state === 'menu') {
        o.x += (f.x - commanded[h].x - o.x) / (o.n + 1);
        o.y += (f.y - commanded[h].y - o.y) / (o.n + 1);
        o.z += (f.z - commanded[h].z - o.z) / (o.n + 1);
        o.n++;
      }
      if (f.tracked && !qOff[h] && o.n >= 10) {
        qOff[h] = qCmd[h].clone().invert().multiply(tq.set(f.q.x, f.q.y, f.q.z, f.q.w));
        qCmd[h] = gripQuatFor(h, facing, new THREE.Quaternion()).multiply(qOff[h].clone().invert());
      }
    }

    // punch the START button once the menu has settled
    if (app.state === 'menu' && !app.needProvisional && offset.right.n >= 30 && pressedFor !== app.stateT && now - app.stateT > 1.5) {
      const btn = app.hud.buttons.find((b) => b.group.visible && b.spec.id === 'start');
      if (btn) {
        bodyToWorld(app.frame, btn.spec, tw);
        const aim = worldToBody(botFrame, tw, { x: 0, y: 0, z: 0 });
        aim.z += 0.04;
        bot.punchAt('right', 'straight', aim, now + 0.3, now);
        pressedFor = app.stateT;
        stats.menuPresses++;
      }
    }

    // the reach check: throw a jab and hold it
    if (app.state === 'reach' && jabFor !== app.stateT) { jabFor = app.stateT; bot.holdJab(profile.lead, now); }

    const p = bot.pose(bt);
    bodyToWorld(botFrame, p.head, w);
    dev.position.set(w.x, w.y, w.z);
    if (look) {
      // testing aid: tilt the view (look < 0: down at the floor) without moving the bot's hands
      const q = facing.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), look));
      dev.quaternion.set(q.x, q.y, q.z, q.w);
    } else dev.quaternion.set(qy.x, qy.y, qy.z, qy.w);
    for (const h of ['left', 'right']) {
      const c = dev.controllers[h];
      if (!c) continue;
      bodyToWorld(botFrame, p[h], w);
      const o = offset[h];
      commanded[h].x = w.x - o.x; commanded[h].y = w.y - o.y; commanded[h].z = w.z - o.z;
      c.position.set(commanded[h].x, commanded[h].y, commanded[h].z);
      c.quaternion.set(qCmd[h].x, qCmd[h].y, qCmd[h].z, qCmd[h].w);
    }
  }

  let look = 0;     // head pitch in radians, for checking the floor (driver.look = -1 from the console)
  return { beforeFrame, stats, get bot() { return bot; }, offset, get look() { return look; }, set look(v) { look = v; } };
}
