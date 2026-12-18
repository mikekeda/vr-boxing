// Boxing gloves, modelled in code (no model files to download), in several styles.
//
// Shape: one smooth padded body, like a real glove - a big rounded striking face, a domed back of
// the hand, a flatter palm with the fingers' fold tucked under, and the THUMB moulded into the inner
// side as a padded ridge running from the wrist to the front-top (not a separate tube), outlined by a
// seam with a few creases radiating from the thumb tip. A long cuff flows out of the fist and ends in
// a stitched band. Glossy leather comes from a small studio environment map (reflections).
// A glow shell lights up with punch speed (dim = too slow to count, bright = fast enough,
// white-hot = POWER) and flashes on hits.
//
// Orientation: the controller's grip space (WebXR spec) has -Z along the closed fist towards the
// thumb, +Y roughly towards the forearm (see below), and the back of the hand towards +X (right hand) /
// -X (left hand).
// The glove model faces -Z (knuckles), top (back of hand) +Y, thumb on the inner side, wrist +Z, and
// is rotated into grip space by GRIP_TO_GLOVE.
// A controller handle sits diagonally in the fist, so the forearm is not exactly along +Y: in recorded
// Quest 3 sessions a straight arm points ~16 deg from -Y towards the thumb (-Z), the same for both hands
// (12-20 deg for any plausible shoulder position). GRIP_TILT turns the glove by 15 deg so the glove and
// its sleeve line up with the real forearm. With hand tracking there is no handle, so the tilt is undone;
// a hand-joint pose (fallback when there is no grip space) already uses the glove model's own axes.
import * as THREE from 'three';

export const HAND_COLORS = { left: 0x2470ff, right: 0xf2302a };

const SHAPE = { e: 0.8, ez: 0.78, w: 0.06, hTop: 0.064, hBot: 0.05, lFront: 0.092, lBack: 0.078, thumb: 0.017 };

export const GLOVE_STYLES = {
  classic: {
    label: 'Classic', note: 'one-colour glossy leather, stitched cuff band',
    rough: 0.2, palmShade: 0.8, cuff: 'hand', band: 'shade', thread: 'light', strap: null, knuckle: null, glow: 1,
  },
  pro: {
    label: 'Pro velcro', note: 'black velcro strap with a white stripe',
    rough: 0.22, palmShade: 0.8, cuff: 'hand', band: 'shade', thread: 0xf2f2f2, strap: 0x15171d, stripe: 0xf2f2f2, knuckle: null, glow: 1,
  },
  sparring: {
    label: 'Two-tone sparring', note: 'white striking face, black palm and cuff band',
    rough: 0.26, palmShade: 0, cuff: 'hand', band: 0x15171d, thread: 0xf2f2f2, strap: null, knuckle: 0xf3f3f3, glow: 1,
  },
  neon: {
    label: 'Neon', note: 'dark leather with glowing stitching',
    rough: 0.18, palmShade: 1, cuff: 'base', band: 'glow', thread: 'glow', strap: null, knuckle: null, glow: 1.6, base: 0x1b1e28,
  },
};
export const DEFAULT_GLOVE_STYLE = 'classic';

// ---------------------------------------------------------------- orientation helpers

const GRIP_TILT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(15));
const GRIP_TO_GLOVE = {
  right: GRIP_TILT.clone().multiply(quatFromBasis([0, 0, 1], [1, 0, 0], [0, 1, 0])),
  left: GRIP_TILT.clone().multiply(quatFromBasis([0, 0, -1], [-1, 0, 0], [0, 1, 0])),
};
const GLOVE_TO_GRIP = { right: GRIP_TO_GLOVE.right.clone().invert(), left: GRIP_TO_GLOVE.left.clone().invert() };
const GRIP_UNTILT = GRIP_TILT.clone().invert();

function quatFromBasis(x, y, z) {
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...z));
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/** The grip orientation that makes a glove face `facing` (for the desktop preview / emulator). */
export function gripQuatFor(hand, facing, out = new THREE.Quaternion()) {
  return out.copy(facing).multiply(GLOVE_TO_GRIP[hand]);
}

// ---------------------------------------------------------------- the padded body

const OFF = { y: 0.004, z: -0.02 };     // fist centre relative to the grip point (curled fingers)
const spow = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Sample a curve through unit directions, as unit directions. */
function dirCurve(ctrl, n) {
  const c = new THREE.CatmullRomCurve3(ctrl.map((p) => new THREE.Vector3(...p).normalize()));
  return Array.from({ length: n }, (_, i) => c.getPoint(i / (n - 1)).normalize());
}

/** Distance from unit vector d to a sampled polyline; returns [distance, position 0..1]. */
function polyDist(d, pts) {
  let best = Infinity, bu = 0;
  const v = new THREE.Vector3(), w = new THREE.Vector3();
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    w.subVectors(b, a);
    const t = Math.min(1, Math.max(0, v.subVectors(d, a).dot(w) / w.lengthSq()));
    const dist = v.copy(a).addScaledVector(w, t).distanceTo(d);
    if (dist < best) { best = dist; bu = (i + t) / (pts.length - 1); }
  }
  return [best, bu];
}

/**
 * The glove body as a function of direction: returns the surface point and how much of a crease
 * (seam / wrinkle) is there, for shading.
 */
function makeBody(inner) {
  const S = SHAPE;
  // thumb ridge: from the wrist end of the inner side, along the side, to its tip at the front-top
  const ridge = dirCurve([[inner, -0.2, 0.6], [inner, 0.05, 0.2], [inner * 0.9, 0.32, -0.2], [inner * 0.5, 0.58, -0.6]], 40);
  const tip = ridge[ridge.length - 1];
  // creases radiating from the thumb tip over the top and the striking face
  const wr = [[-inner * 0.2, 1, -0.2], [-inner * 0.5, 0.7, -0.6], [-inner * 0.2, 0.35, -1], [inner * 0.25, 0.05, -1], [-inner * 0.7, 0.85, 0.1]]
    .map((dir) => {
      const e = new THREE.Vector3(...dir).normalize();
      return dirCurve([[tip.x, tip.y, tip.z], [tip.x + e.x * 0.25, tip.y + e.y * 0.25, tip.z + e.z * 0.25], [tip.x + e.x * 0.5, tip.y + e.y * 0.5, tip.z + e.z * 0.5]], 8);
    });
  const sigma = 0.27;

  return function body(d, out) {
    const sx = spow(d.x, S.e), sy = spow(d.y, S.e);
    const sz = d.z < 0 ? spow(d.z, S.ez) : spow(d.z, 0.85);
    const front = Math.max(0, -d.z), back = Math.max(0, d.z);
    const rx = S.w * (1 + 0.06 * front) * (1 - 0.1 * back);
    const ry = sy > 0 ? S.hTop * (1 + 0.05 * front) * (1 - 0.2 * back) : S.hBot * (1 - 0.06 * back);
    let x = sx * rx, y = sy * ry, z = sz * (sz < 0 ? S.lFront : S.lBack);
    if (sy < 0 && sz < 0) z *= 1 - 0.1 * -sy * front;            // fingers' fold tucked under

    // thumb: a padded ridge moulded into the side, strongest along its middle and rounded at the tip
    const [dd, u] = polyDist(d, ridge);
    const amp = S.thumb * smooth(0.0, 0.4, u) * (1 - 0.25 * smooth(0.8, 1, u));
    const bump = amp * Math.exp(-((dd / sigma) ** 2));
    // seam around the thumb and creases from its tip (small grooves, darker)
    const seam = Math.exp(-(((dd - 1.2 * sigma) / 0.022) ** 2)) * smooth(0.12, 0.35, u);
    let wrinkle = 0;
    if (dd > 0.8 * sigma) {
      for (const w of wr) {
        const [dw, v] = polyDist(d, w);
        wrinkle = Math.max(wrinkle, Math.exp(-((dw / 0.012) ** 2)) * (1 - v) ** 1.5 * smooth(0.0, 0.12, v));
      }
    }
    const disp = bump - 0.0005 * seam - 0.0007 * wrinkle;
    out.p.set(x + d.x * disp, y + d.y * disp + OFF.y, z + d.z * disp + OFF.z);
    out.crease = Math.max(seam * 0.45, wrinkle * 0.5);
    return out;
  };
}

/** Body mesh geometry with smooth analytic normals (no seam or pole artefacts) and vertex colours. */
function bodyGeometry(body, seg, colorFn) {
  const g = new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7));
  const p = g.attributes.position;
  const nrm = g.attributes.normal;
  const colors = colorFn ? new Float32Array(p.count * 3) : null;
  const d = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), q = new THREE.Vector3();
  const s0 = { p: new THREE.Vector3(), crease: 0 }, s1 = { p: new THREE.Vector3(), crease: 0 }, s2 = { p: new THREE.Vector3(), crease: 0 };
  const c = new THREE.Color(), n = new THREE.Vector3();
  const eps = 0.004;
  for (let i = 0; i < p.count; i++) {
    d.set(p.getX(i), p.getY(i), p.getZ(i)).normalize();
    body(d, s0);
    t1.set(Math.abs(d.y) < 0.9 ? 0 : 1, Math.abs(d.y) < 0.9 ? 1 : 0, 0).cross(d).normalize();
    t2.crossVectors(d, t1);
    body(q.copy(d).addScaledVector(t1, eps).normalize(), s1);
    body(q.copy(d).addScaledVector(t2, eps).normalize(), s2);
    n.crossVectors(t1.subVectors(s1.p, s0.p), t2.subVectors(s2.p, s0.p)).normalize();
    if (n.dot(d) < 0) n.negate();
    p.setXYZ(i, s0.p.x, s0.p.y, s0.p.z);
    nrm.setXYZ(i, n.x, n.y, n.z);
    if (colors) {
      colorFn(d, s0.crease, c);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
  }
  if (colors) g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

// ---------------------------------------------------------------- textures and materials

let grainTex = null;
function grain() {
  if (grainTex) return grainTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 60;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  g.globalAlpha = 0.5; g.filter = 'blur(1px)'; g.drawImage(c, 0, 0);
  grainTex = new THREE.CanvasTexture(c);
  grainTex.wrapS = grainTex.wrapT = THREE.RepeatWrapping;
  grainTex.repeat.set(3, 3);
  return grainTex;
}

// alpha along a sleeve: opaque at the cuff, fading out up the forearm (canvas top = far end)
let fadeTex = null;
function sleeveFade() {
  if (fadeTex) return fadeTex;
  const c = document.createElement('canvas');
  c.width = 4; c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, '#000'); grad.addColorStop(0.55, '#666'); grad.addColorStop(1, '#fff');
  g.fillStyle = grad; g.fillRect(0, 0, 4, 64);
  fadeTex = new THREE.CanvasTexture(c);
  return fadeTex;
}

let stitchTex = null;
function stitches() {
  if (stitchTex) return stitchTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 8;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(6, 1, 36, 6);              // one dash per repeat
  stitchTex = new THREE.CanvasTexture(c);
  stitchTex.wrapS = THREE.RepeatWrapping;
  stitchTex.repeat.set(46, 1);
  return stitchTex;
}

/** Soft studio reflections for glossy materials. Build once per renderer. */
export function makeStudioEnv(renderer) {
  const scene = new THREE.Scene();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vP; void main(){ float h = normalize(vP).y;
      vec3 c = mix(vec3(0.05,0.06,0.1), vec3(0.32,0.38,0.55), smoothstep(-0.3, 0.9, h));
      gl_FragColor = vec4(c, 1.0); }`,
  }));
  scene.add(sky);
  const panel = (w, h, x, y, z, k) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k * 1.05), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); scene.add(m);
  };
  panel(6, 3, 0, 6, 2, 3.0);      // overhead softbox
  panel(3, 5, -6, 2, -2, 1.6);    // key
  panel(3, 5, 6, 1, 3, 1.0);      // fill
  panel(8, 1.2, 0, 1, -7, 0.8);   // strip behind
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(scene, 0.02).texture;
  pm.dispose();
  return tex;
}

function glowMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uIntensity: { value: 0 } },
    vertexShader: `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uIntensity;
      varying vec3 vN; varying vec3 vV;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        float a = pow(rim, 2.4) * uIntensity;
        gl_FragColor = vec4(uColor * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

function ringGeo(r, len, z, sy = 0.9, open = true) {
  const g = new THREE.CylinderGeometry(r, r, len, 48, 1, open);
  g.rotateX(Math.PI / 2); g.scale(1, sy, 1); g.translate(0, CUFF_Y, z);
  return g;
}
function torusGeo(r, tube, z, sy = 0.9) {
  const g = new THREE.TorusGeometry(r, tube, 8, 64);
  g.scale(1, sy, 1); g.translate(0, CUFF_Y, z);
  return g;
}
const CUFF_Y = -0.006;

/**
 * Build one glove model (model space). Returns the group plus the materials the glow/flash logic
 * animates.
 */
export function buildGlove(styleName, hand, envMap = null) {
  const st = GLOVE_STYLES[styleName] || GLOVE_STYLES[DEFAULT_GLOVE_STYLE];
  const inner = hand === 'left' ? 1 : -1;            // thumb side (towards the body's centre)
  const handCol = new THREE.Color(HAND_COLORS[hand]);
  const base = st.base != null ? new THREE.Color(st.base) : handCol.clone();
  const glowCol = handCol.clone().lerp(new THREE.Color(0xffffff), 0.3);
  const shade = base.clone().multiplyScalar(0.72);
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.45);
  const pick = (v) => (v === 'hand' ? handCol.clone() : v === 'base' ? base.clone() : v === 'shade' ? shade.clone()
    : v === 'light' ? light.clone() : v === 'glow' ? glowCol.clone() : new THREE.Color(v));
  const isGlow = (v) => v === 'glow';

  const emissiveBase = st.base != null ? 0 : 0.05;
  const leather = new THREE.MeshStandardMaterial({
    color: 0xffffff, vertexColors: true, roughness: st.rough, metalness: 0,
    envMap, envMapIntensity: 1.15, bumpMap: grain(), bumpScale: 0.12,
    emissive: handCol, emissiveIntensity: emissiveBase,
  });
  const solid = (col, rough = st.rough + 0.06, extra = {}) => new THREE.MeshStandardMaterial({
    color: col, roughness: rough, metalness: 0, envMap, envMapIntensity: 1, ...extra,
  });

  // body colours: palm shading, optional white striking face, darker creases
  const palm = st.palmShade === 0 ? new THREE.Color(0x15171d) : base.clone().multiplyScalar(st.palmShade);
  const knuckle = st.knuckle != null ? new THREE.Color(st.knuckle) : null;
  const colorFn = (d, crease, c) => {
    c.copy(base);
    if (d.y < -0.3) c.lerp(palm, smooth(-0.3, -0.55, d.y));
    if (knuckle) c.lerp(knuckle, smooth(-0.35, -0.6, d.z) * smooth(-0.45, -0.2, d.y));
    c.multiplyScalar(1 - 0.5 * crease);
  };
  const body = makeBody(inner);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(bodyGeometry(body, 88, colorFn), leather));

  // cuff: flows out of the fist, ends in a stitched band and a rolled opening
  const len = 0.1, z0 = 0.03, z1 = z0 + len;
  const cuffCol = pick(st.cuff);
  const cuffMat = solid(cuffCol, st.rough + 0.04, { bumpMap: grain(), bumpScale: 0.1, emissive: handCol, emissiveIntensity: emissiveBase });
  const cuffGeo = new THREE.CylinderGeometry(0.0445, 0.046, len, 48, 1, true);
  cuffGeo.rotateX(Math.PI / 2); cuffGeo.scale(1, 0.9, 1); cuffGeo.translate(0, CUFF_Y, (z0 + z1) / 2);
  group.add(new THREE.Mesh(cuffGeo, cuffMat));

  const bandLen = 0.02, bz = z1 - bandLen / 2 - 0.004;
  const bandMat = isGlow(st.band) ? new THREE.MeshBasicMaterial({ color: glowCol }) : solid(pick(st.band), st.rough + 0.1);
  group.add(new THREE.Mesh(ringGeo(0.0457, bandLen, bz), bandMat));
  const threadCol = pick(st.thread);
  const threadMat = isGlow(st.thread)
    ? new THREE.MeshBasicMaterial({ color: glowCol.clone().lerp(new THREE.Color(0xffffff), 0.4), map: stitches(), alphaTest: 0.5 })
    : solid(threadCol, 0.6, { map: stitches(), alphaTest: 0.5 });
  for (const zz of [bz - bandLen / 2 + 0.003, bz + bandLen / 2 - 0.003]) group.add(new THREE.Mesh(torusGeo(0.0461, 0.0011, zz), threadMat));
  group.add(new THREE.Mesh(torusGeo(0.045, 0.0032, z1), bandMat));                 // rolled edge
  const lining = new THREE.Mesh(new THREE.CircleGeometry(0.0435, 40), new THREE.MeshStandardMaterial({ color: 0x3a3f4c, roughness: 0.95 }));
  lining.scale.set(1, 0.9, 1); lining.position.set(0, CUFF_Y, z1 - 0.006);
  group.add(lining);
  // a short dark sleeve (the forearm) coming out of the cuff and fading away, so the glove looks
  // worn rather than an empty shell when seen from behind or end-on
  const sleeveLen = 0.13;
  const sleeveGeo = new THREE.CylinderGeometry(0.035, 0.041, sleeveLen, 32, 1, true);
  sleeveGeo.rotateX(Math.PI / 2); sleeveGeo.scale(1, 0.9, 1);
  sleeveGeo.translate(0, CUFF_Y, z1 - 0.012 + sleeveLen / 2);
  const sleeve = new THREE.Mesh(sleeveGeo, new THREE.MeshStandardMaterial({
    color: 0x22252d, roughness: 0.9, metalness: 0, alphaMap: sleeveFade(), transparent: true,
    depthWrite: false, side: THREE.DoubleSide,
  }));
  sleeve.renderOrder = 1;
  group.add(sleeve);

  if (st.strap != null) {
    const sz = z0 + len * 0.5;
    group.add(new THREE.Mesh(ringGeo(0.048, 0.042, sz, 0.92), solid(pick(st.strap), 0.65, { side: THREE.DoubleSide })));
    if (st.stripe != null) group.add(new THREE.Mesh(ringGeo(0.0484, 0.007, sz + 0.011, 0.92), solid(pick(st.stripe), 0.4, { side: THREE.DoubleSide })));
  }

  // glow shell (speed / hit feedback): a lower-res copy of the body, a little bigger
  const shell = bodyGeometry(body, 40, null);
  shell.scale(1.12, 1.14, 1.08);
  const glow = glowMaterial(glowCol);
  const shellMesh = new THREE.Mesh(shell, glow);
  shellMesh.renderOrder = 2;
  group.add(shellMesh);

  return { group, leather, extraMats: [cuffMat], glow, shellMesh, glowGain: st.glow, emissiveBase };
}

// ---------------------------------------------------------------- the in-game pair

export class Gloves {
  constructor(scene, style = DEFAULT_GLOVE_STYLE) {
    this.scene = scene;
    this.g = {};
    this.state = {};
    this.envMap = null;
    for (const h of ['left', 'right']) {
      const grip = new THREE.Group();                // follows the controller's grip pose
      grip.visible = false;
      scene.add(grip);
      this.g[h] = grip;
    }
    this._white = new THREE.Color(0xffffff);
    this._lastT = null;
    this.setStyle(style);
  }

  setEnvMap(tex) { this.envMap = tex; this.setStyle(this.style); }

  setStyle(style) {
    this.style = GLOVE_STYLES[style] ? style : DEFAULT_GLOVE_STYLE;
    for (const h of ['left', 'right']) {
      const grip = this.g[h];
      for (const c of [...grip.children]) {
        grip.remove(c);
        // free geometry and materials (the shared grain / stitch / fade textures stay cached)
        c.traverse((o) => { o.geometry?.dispose(); for (const m of [].concat(o.material || [])) m.dispose(); });
      }
      const m = buildGlove(this.style, h, this.envMap);
      m.group.quaternion.copy(GRIP_TO_GLOVE[h]);
      grip.add(m.group);
      this.state[h] = { ...m, glowLevel: 0, flash: 0, hot: 0, baseColor: m.glow.uniforms.uColor.value.clone() };
    }
  }

  /** A hit landed: flash the glove. */
  flash(hand, power) {
    const s = this.state[hand];
    if (s) s.flash = power ? 1 : 0.7;
  }

  /**
   * @param {object} wi    world input (positions + grip quaternions)
   * @param {object} game  the running Game (for fist speed and the level's speed thresholds) or null
   */
  update(wi, game) {
    const now = performance.now() / 1000;
    const dt = this._lastT == null ? 0 : Math.min(0.1, now - this._lastT);
    this._lastT = now;
    for (const h of ['left', 'right']) {
      const f = wi[h], g = this.g[h], s = this.state[h];
      g.visible = !!f.tracked;
      if (!f.tracked) continue;
      g.position.set(f.x, f.y, f.z);
      g.quaternion.set(f.q.x, f.q.y, f.q.z, f.q.w);
      if (f.jointPose) g.quaternion.multiply(GLOVE_TO_GRIP[h]);   // joint axes = the glove model's axes
      else if (f.isHand) g.quaternion.multiply(GRIP_UNTILT);     // an empty fist has no diagonal handle
      let target = 0.12, hot = 0;
      if (game) {
        const sp = game.trackers[h].peakSpeed();
        const lo = game.D.minSpeed * 0.6, hi = game.D.minSpeed;
        target = 0.08 + 0.92 * clamp01((sp - lo) / (hi - lo));
        hot = clamp01((sp - hi) / (game.D.powerSpeed - hi));
      }
      this.animate(s, target, hot, dt);
    }
  }

  /** Glow logic, shared with the preview page. */
  animate(s, target, hot, dt) {
    const k = target > s.glowLevel ? 1 - Math.exp(-dt * 30) : 1 - Math.exp(-dt * 6);
    s.glowLevel += (target - s.glowLevel) * k;
    s.hot += (hot - s.hot) * (1 - Math.exp(-dt * (hot > s.hot ? 30 : 5)));
    s.flash = Math.max(0, s.flash - dt * 4);
    const I = (s.glowLevel + s.flash * 1.4) * s.glowGain;
    s.glow.uniforms.uIntensity.value = I;
    s.glow.uniforms.uColor.value.copy(s.baseColor).lerp(this._white, Math.min(1, s.hot * 0.6 + s.flash * 0.5));
    s.shellMesh.visible = I > 0.02;
    const e = s.emissiveBase + 0.25 * s.glowLevel + 0.8 * s.flash;
    s.leather.emissiveIntensity = e;
    for (const m of s.extraMats) m.emissiveIntensity = e;
  }
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
