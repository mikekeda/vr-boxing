// Reads the headset and both fists from a WebXR frame (world coordinates of the reference space).
// - Uses gripSpace (origin = centre of the closed fist), NOT targetRaySpace (the pointer, which sits
//   in front of the controller and is angled down - using it makes hits register in the wrong place).
// - A pose flagged emulatedPosition means tracking was lost (controller out of camera view); the
//   position is a guess, so it is reported as untracked and can never score.
// - Works with hand tracking too (falls back to a hand joint), but controllers track fast punches
//   much better: hand tracking loses hands at punching speed.
import { yawFromQuat } from '../core/config.js';

export function makeWorldInput() {
  // raw = the pose exactly as the headset reported it (kept for session recordings, even when the
  // pose is only "estimated" and therefore not used by the game)
  const raw = () => ({ x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
  const f = () => ({ x: 0, y: 0, z: 0, tracked: false, q: { x: 0, y: 0, z: 0, w: 1 }, isHand: false, jointPose: false, hasPose: false, emulated: false, raw: raw() });
  return {
    head: { x: 0, y: 1.6, z: 0, tracked: false, yaw: 0, q: { x: 0, y: 0, z: 0, w: 1 }, hasPose: false, emulated: false, raw: raw() },
    left: f(), right: f(),
    buttons: { a: false, b: false, trigger: false },
    pressed: { a: false, b: false, trigger: false },  // rising edges this frame
  };
}

const prevButtons = { a: false, b: false, trigger: false };

/** trustEmulated: only for the desktop emulator, which flags every pose as emulated. */
export function readXR(frame, refSpace, out, trustEmulated = false) {
  const vp = frame.getViewerPose(refSpace);
  out.head.hasPose = !!vp;
  out.head.emulated = !!(vp && vp.emulatedPosition);
  if (vp) {
    const p = vp.transform.position, o = vp.transform.orientation;
    setRaw(out.head.raw, p, o);
    out.head.x = p.x; out.head.y = p.y; out.head.z = p.z;
    out.head.q.x = o.x; out.head.q.y = o.y; out.head.q.z = o.z; out.head.q.w = o.w;
    out.head.yaw = yawFromQuat(o);
    out.head.tracked = !vp.emulatedPosition || trustEmulated;
  } else out.head.tracked = false;

  out.left.tracked = false; out.left.hasPose = false; out.left.emulated = false;
  out.right.tracked = false; out.right.hasPose = false; out.right.emulated = false;
  let a = false, b = false, trig = false;
  for (const src of frame.session.inputSources) {
    const h = src.handedness;
    if (h !== 'left' && h !== 'right') continue;
    let pose = null, joint = false;
    if (src.gripSpace) pose = frame.getPose(src.gripSpace, refSpace);
    if (!pose && src.hand && frame.getJointPose) {
      const j = src.hand.get('middle-finger-metacarpal');
      if (j) { pose = frame.getJointPose(j, refSpace); joint = !!pose; }
    }
    const f = out[h];
    f.isHand = !!src.hand;
    f.jointPose = joint;   // a joint's axes differ from grip space's (the gloves account for it)
    f.hasPose = !!pose;
    f.emulated = !!(pose && pose.emulatedPosition);
    if (pose) setRaw(f.raw, pose.transform.position, pose.transform.orientation);
    if (pose && (!pose.emulatedPosition || trustEmulated)) {
      const p = pose.transform.position, o = pose.transform.orientation;
      f.x = p.x; f.y = p.y; f.z = p.z;
      f.q.x = o.x; f.q.y = o.y; f.q.z = o.z; f.q.w = o.w;
      f.tracked = true;
    }
    const gp = src.gamepad;
    if (gp && gp.buttons) {
      if (gp.buttons[4]?.pressed) a = true;      // A / X
      if (gp.buttons[5]?.pressed) b = true;      // B / Y
      if (gp.buttons[0]?.pressed) trig = true;   // trigger
    }
  }
  out.pressed.a = a && !prevButtons.a;
  out.pressed.b = b && !prevButtons.b;
  out.pressed.trigger = trig && !prevButtons.trigger;
  prevButtons.a = a; prevButtons.b = b; prevButtons.trigger = trig;
  out.buttons.a = a; out.buttons.b = b; out.buttons.trigger = trig;
  return out;
}

function setRaw(r, p, o) {
  r.x = p.x; r.y = p.y; r.z = p.z; r.qx = o.x; r.qy = o.y; r.qz = o.z; r.qw = o.w;
}

/** Controller vibration. Silently does nothing where unsupported (hands, some browsers). */
export function pulse(session, hand, intensity, ms) {
  if (!session) return;
  for (const src of session.inputSources) {
    if (hand !== 'both' && src.handedness !== hand) continue;
    const gp = src.gamepad;
    if (!gp) continue;
    try {
      const act = gp.hapticActuators && gp.hapticActuators[0];
      if (act && act.pulse) act.pulse(intensity, ms);
      else if (gp.vibrationActuator && gp.vibrationActuator.playEffect) {
        gp.vibrationActuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: intensity, weakMagnitude: intensity });
      }
    } catch (e) { /* ignore */ }
  }
}
