// Visuals for targets, obstacles, gloves, hit particles and floating feedback words.
// Everything is pooled and created up front: allocating meshes or canvas textures during play causes
// garbage-collection stutters, which in VR are felt as judder.
import * as THREE from 'three';
import { canvasTexture, bodyToLocal } from './world.js';
import { PUNCHES } from '../core/config.js';
import { Gloves } from './gloves.js';

export const HAND_COLOR = { left: 0x2b8cff, right: 0xff4d3d };
const HAND_CSS = { left: '#2b8cff', right: '#ff4d3d' };
const tmp = new THREE.Vector3();
const pos = { x: 0, y: 0, z: 0 };

function labelTexture(num) {
  return canvasTexture(256, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#ffffff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = 'bold 150px system-ui, sans-serif';
    c.fillText(String(num), w / 2, h / 2 - 22);
    c.font = 'bold 40px system-ui, sans-serif';
    c.fillText(PUNCHES[num].name.toUpperCase(), w / 2, h / 2 + 78);
  });
}

function wordTexture(text, color) {
  return canvasTexture(512, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.font = 'bold 84px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = 10;
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.strokeText(text, w / 2, h / 2);
    c.fillStyle = color;
    c.fillText(text, w / 2, h / 2);
  });
}

const WORDS = {
  perfect: ['PERFECT', '#ffe066'], great: ['GREAT', '#9cff9c'], good: ['GOOD', '#ffffff'],
  power: ['POWER!', '#ff9a3c'], miss: ['MISS', '#9aa4b8'], weak: ['TOO SLOW', '#ffb3b3'],
  wrongHand: ['WRONG HAND', '#ffb3b3'], wrongType: ['WRONG PUNCH', '#ffb3b3'],
  early: ['TOO EARLY', '#ffb3b3'], short: ['TOO SHORT', '#ffb3b3'],
  want_straight: ['GO STRAIGHT', '#ffb3b3'], want_hook: ['HOOK IT!', '#ffb3b3'], want_uppercut: ['UPPERCUT!', '#ffb3b3'],
  dodge: ['DODGED', '#7fd4ff'], bump: ['OUCH!', '#ff6b6b'], handsUp: ['HANDS UP!', '#ffe066'],
};

/**
 * A footprint seen from above (a RIGHT foot: big toe on the left), toes up. `ball`: standing on the
 * ball of the foot, heel drawn faint.
 */
function footTexture(ball) {
  return canvasTexture(128, 320, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#ffffff';
    const blob = (x, y, rx, ry, a, rot = 0) => { c.globalAlpha = a; c.beginPath(); c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); c.fill(); };
    blob(64, 140, 46, 78, 0.85, -0.12);                     // ball and arch
    blob(70, 250, 34, 50, ball ? 0.25 : 0.85, -0.05);       // heel
    c.globalAlpha = ball ? 0.25 : 0.85; c.fillRect(46, 190, 44, 50);   // narrow midfoot joining them
    const toes = [[36, 48, 17], [62, 42, 12], [82, 47, 10], [98, 56, 9], [111, 68, 8]];
    for (const [x, y, r] of toes) blob(x, y, r, r * 1.2, 0.85);
  });
}

/**
 * A dome (spherical cap) of base radius r and height h facing +z, its base at z = z0, with UVs
 * projected straight on: a texture maps onto it like onto a flat square `span` metres wide.
 */
function domeGeometry(r, h, z0, span = 2 * r) {
  const R = (r * r + h * h) / (2 * h);
  const g = new THREE.SphereGeometry(R, 40, 10, 0, Math.PI * 2, 0, Math.asin(r / R));
  g.rotateX(Math.PI / 2);                          // pole -> +z
  g.translate(0, 0, z0 - (R - h));
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / span + 0.5, p.getY(i) / span + 0.5);
  return g;
}

export class Views {
  constructor(arena, scene) {
    this.arena = arena;
    this.scene = scene;
    this.byId = new Map();

    // ---- where your feet go: a boxing stance on the floor, inside the "stand here" ring
    const footGeo = new THREE.PlaneGeometry(1, 1);
    footGeo.rotateX(-Math.PI / 2);                   // flat on the floor, toes forward (-z local)
    this.feet = {};
    for (const [hand, ball] of [['left', false], ['right', true]]) {
      const m = new THREE.Mesh(footGeo, new THREE.MeshBasicMaterial({
        color: new THREE.Color(HAND_COLOR[hand]).lerp(new THREE.Color(0xffffff), 0.25), transparent: true, opacity: 0.9,
        depthWrite: false, side: THREE.DoubleSide,
      }));
      m.userData.tex = { flat: footTexture(false), ball: footTexture(true) };
      m.position.y = 0.012;
      m.renderOrder = 1;
      arena.add(m);
      this.feet[hand] = m;
    }

    // ---- pads: a padded mitt - a body, a domed face and a rim - the same for every punch, turned to
    // face the punch (a face-on disc read as flat; a dome is shaded, so it looks solid from any side)
    const padGeo = new THREE.CylinderGeometry(0.13, 0.12, 0.06, 32);
    padGeo.rotateX(Math.PI / 2);                     // face the player (+z local)
    padGeo.translate(0, 0, -0.005);                  // front face at z 0.025
    const faceGeo = domeGeometry(0.13, 0.05, 0.025);
    const labelGeo = domeGeometry(0.13, 0.05, 0.028, 0.2);
    // cushion shading: lighter in the middle, darker towards the rim - also for the timing glow, so
    // the face never turns into a flat disc of colour
    const cushion = canvasTexture(128, 128, (c, w, h) => {
      const gr = c.createRadialGradient(w * 0.45, h * 0.55, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.55, '#e4e4e4'); gr.addColorStop(1, '#7a7a7a');
      c.fillStyle = gr; c.fillRect(0, 0, w, h);
    });   // the same dome just in front: the number sits on it
    const rimGeo = new THREE.TorusGeometry(0.13, 0.012, 8, 40);
    const arrowGeo = new THREE.ConeGeometry(0.035, 0.08, 12);
    this.labelTex = {};
    for (let n = 1; n <= 6; n++) this.labelTex[n] = labelTexture(n);
    this.padPool = [];
    for (let i = 0; i < 24; i++) {
      const g = new THREE.Group();
      const mat = new THREE.MeshPhongMaterial({
        color: 0xffffff, emissive: 0x000000, map: cushion, emissiveMap: cushion,
        specular: 0x666666, shininess: 45, transparent: true,
      });
      const face = new THREE.Mesh(faceGeo, mat);
      const bodyMat = new THREE.MeshLambertMaterial({ color: 0x333333, transparent: true });
      const pad = new THREE.Mesh(padGeo, bodyMat);
      const rimMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true });
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.z = 0.026;
      const lblMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
      const lbl = new THREE.Mesh(labelGeo, lblMat);
      const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true });
      const arrow = new THREE.Mesh(arrowGeo, arrowMat);
      g.add(pad, face, rim, lbl, arrow);
      g.visible = false;
      g.userData = { pad, rim, lbl, arrow, mats: [mat, rimMat, lblMat, arrowMat, bodyMat] };
      arena.add(g);
      this.padPool.push(g);
    }

    // ---- obstacles
    const stripes = canvasTexture(256, 32, (c, w, h) => {
      for (let i = 0; i < 16; i++) { c.fillStyle = i % 2 ? '#ffcc33' : '#1a1a1a'; c.fillRect(i * 16, 0, 16, h); }
    });
    stripes.wrapS = THREE.RepeatWrapping;
    stripes.repeat.set(4, 1);
    const barGeo = new THREE.BoxGeometry(2.4, 0.1, 0.12);
    const wallGeo = new THREE.BoxGeometry(0.8, 0.8, 0.05);
    const arrowL = canvasTexture(256, 256, (c, w, h) => {
      c.fillStyle = 'rgba(255,255,255,0.95)';
      c.beginPath(); c.moveTo(40, 128); c.lineTo(150, 40); c.lineTo(150, 95); c.lineTo(220, 95);
      c.lineTo(220, 161); c.lineTo(150, 161); c.lineTo(150, 216); c.closePath(); c.fill();
    });
    this.obsPool = [];
    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const barMat = new THREE.MeshBasicMaterial({ map: stripes, transparent: true });
      const bar = new THREE.Mesh(barGeo, barMat);
      const wallMat = new THREE.MeshBasicMaterial({ color: 0xb04dff, transparent: true, opacity: 0.55 });
      const wall = new THREE.Mesh(wallGeo, wallMat);
      const signMat = new THREE.MeshBasicMaterial({ map: arrowL, transparent: true, depthWrite: false });
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), signMat);
      sign.position.z = 0.03;
      wall.add(sign);
      g.add(bar, wall);
      g.visible = false;
      g.userData = { bar, wall, sign, mats: [barMat, wallMat, signMat] };
      arena.add(g);
      this.obsPool.push(g);
    }

    // ---- gloves (in world space, positioned from tracking)
    this.gloveSet = new Gloves(scene);

    // ---- head marker (desktop preview only)
    this.headMarker = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), new THREE.MeshLambertMaterial({ color: 0xffd7a8 }));
    this.headMarker.visible = false;
    scene.add(this.headMarker);

    // ---- particles
    this.pN = 360;
    const pg = new THREE.BufferGeometry();
    this.pPos = new Float32Array(this.pN * 3);
    this.pCol = new Float32Array(this.pN * 3);
    this.pVel = new Float32Array(this.pN * 3);
    this.pLife = new Float32Array(this.pN);
    pg.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    pg.setAttribute('color', new THREE.BufferAttribute(this.pCol, 3));
    const dot = canvasTexture(64, 64, (c) => {
      const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.4, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(0, 0, 64, 64);
    });
    this.points = new THREE.Points(pg, new THREE.PointsMaterial({
      size: 0.035, map: dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.points.frustumCulled = false;
    arena.add(this.points);
    this.pNext = 0;
    for (let i = 0; i < this.pN; i++) this.pPos[i * 3 + 1] = -100;

    // ---- floating words
    this.wordTex = {};
    for (const [k, [txt, col]] of Object.entries(WORDS)) this.wordTex[k] = wordTexture(txt, col);
    this.words = [];
    const wordGeo = new THREE.PlaneGeometry(0.4, 0.1);
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(wordGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false }));
      m.renderOrder = 10;
      m.visible = false;
      m.userData = { life: 0 };
      arena.add(m);
      this.words.push(m);
    }
    this.wordNext = 0;
    this._col = new THREE.Color();
  }

  /**
   * Show the stance for this player (body frame: x right, z forward; arena local z is flipped): lead
   * foot forward, toes turned slightly in; rear foot back and out to the side, turned out, heel up.
   * The head sits over the middle of the stance, so the feet are centred on the setup spot.
   */
  setFeet(P) {
    const H = P.height, leadSide = P.stance === 'southpaw' ? 1 : -1;   // lead foot: left (orthodox)
    const len = 0.155 * H, wid = 0.066 * H;
    for (const hand of ['left', 'right']) {
      const m = this.feet[hand];
      const side = hand === 'left' ? -1 : 1, lead = side === leadSide;
      m.scale.set(wid, 1, len);
      m.scale.x *= side;                              // the texture is a right foot: mirror the left one
      m.position.x = side * 0.075 * H;
      m.position.z = -(lead ? 0.1 : -0.1) * H;
      // toes turned towards the rear foot's side: a little for the lead foot, ~45 deg for the rear one
      m.rotation.y = leadSide * (lead ? 0.3 : 0.75);
      const tex = m.userData.tex[lead ? 'flat' : 'ball'];
      if (m.material.map !== tex) { m.material.map = tex; m.material.needsUpdate = true; }
    }
  }

  _acquire(pool) {
    for (const o of pool) if (!o.visible) return o;
    return null;
  }

  /** Sync target meshes with the game's active targets. */
  updateTargets(game, t) {
    const seen = this._seen || (this._seen = new Set());
    seen.clear();
    for (const tg of game.active) {
      seen.add(tg.id);
      let v = this.byId.get(tg.id);
      if (!v) {
        v = this._acquire(tg.isObstacle ? this.obsPool : this.padPool);
        if (!v) continue;
        this._setup(v, tg);
        this.byId.set(tg.id, v);
      }
      game.targetPos(tg, t, pos);
      bodyToLocal(pos, v.position);
      const age = t - tg.spawnTime;
      let alpha = Math.min(1, age / 0.35);            // fade in from the distance
      let s = 1;
      if (tg.state === 'hit') { const k = (t - tg.resolvedAt) / 0.15; s = 1 + k * 0.6; alpha = Math.max(0, 1 - k); }
      else if (tg.state === 'miss' || tg.state === 'skipped') { const k = (t - tg.resolvedAt) / 0.3; s = 1 - k * 0.5; alpha = Math.max(0, 0.6 - k); v.position.y -= k * 0.15; }
      else if (tg.isObstacle && tg.state !== 'active') { const k = (t - tg.resolvedAt) / 0.4; alpha = Math.max(0, 1 - k); }
      else if (!tg.isObstacle) {
        // glow brighter in the last 0.5 s before the beat: a timing cue
        const near = 1 - Math.min(1, Math.abs(tg.hitTime - t) / 0.5);
        v.userData.mats[0].emissiveIntensity = 0.25 + 0.75 * near;
      }
      v.scale.setScalar(Math.max(0.01, s));
      for (const m of v.userData.mats) m.opacity = alpha * (m.userData.baseOpacity ?? 1);
      v.visible = alpha > 0.01;
    }
    for (const [id, v] of this.byId) {
      if (!seen.has(id)) { v.visible = false; this.byId.delete(id); }
    }
  }

  _setup(v, tg) {
    const u = v.userData;
    v.rotation.set(0, 0, 0);
    v.scale.setScalar(1);
    if (!tg.isObstacle) {
      const col = HAND_COLOR[tg.hand];
      u.mats[0].color.setHex(col);
      u.mats[0].emissive.setHex(col);
      u.mats[0].emissiveIntensity = 0.25;
      u.mats[4].color.setHex(col).multiplyScalar(0.45);       // the mitt's body: a darker shade
      u.mats[2].map = this.labelTex[tg.num];
      u.mats[2].needsUpdate = true;
      const side = tg.hand === 'left' ? -1 : 1;
      u.arrow.visible = tg.type !== 'straight';
      // The arrow shows which way the fist travels, in the player's frame (not the pad's): it is
      // counter-rotated against the pad's tilt, so it's seen side-on as an arrow, never end-on as a dot.
      if (tg.type === 'hook') {
        v.rotation.y = side * 1.0;                       // left hook pad turns to face the left
        u.arrow.position.set(0, 0.2, 0.0);               // above the pad
        u.arrow.rotation.set(0, -side * 1.0, side * Math.PI / 2);   // points across, the way the hook travels
      } else if (tg.type === 'uppercut') {
        v.rotation.x = 1.0;                              // face down/toward the player
        u.arrow.position.set(0, 0.0, 0.2);               // below the pad
        u.arrow.rotation.set(-1.0, 0, 0);                // points straight up into it
      }
    } else {
      const isDuck = tg.kind === 'duck';
      u.bar.visible = isDuck;
      u.wall.visible = !isDuck;
      u.mats[1].userData.baseOpacity = 0.55;
      if (!isDuck) u.sign.rotation.z = tg.kind === 'slipL' ? 0 : Math.PI;   // arrow points to where to move
    }
  }

  /** Gloves follow tracked fists (world positions); `game` (or null) drives the speed glow. */
  updateGloves(worldInput, game) { this.gloveSet.update(worldInput, game); }

  flashGlove(hand, power) { this.gloveSet.flash(hand, power); }

  burst(bodyPos, hand, power) {
    const c = this._col.setHex(HAND_COLOR[hand] || 0xffffff);
    const n = power ? 36 : 22;
    for (let k = 0; k < n; k++) {
      const i = this.pNext; this.pNext = (this.pNext + 1) % this.pN;
      this.pPos[i * 3] = bodyPos.x; this.pPos[i * 3 + 1] = bodyPos.y; this.pPos[i * 3 + 2] = -bodyPos.z;
      const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI - Math.PI / 2;
      const sp = (power ? 2.2 : 1.4) * (0.4 + Math.random());
      this.pVel[i * 3] = Math.cos(a) * Math.cos(b) * sp;
      this.pVel[i * 3 + 1] = Math.sin(b) * sp + 0.6;
      this.pVel[i * 3 + 2] = Math.sin(a) * Math.cos(b) * sp;
      this.pLife[i] = 0.5 + Math.random() * 0.3;
      const w = Math.random() < 0.3 ? 1 : 0;
      this.pCol[i * 3] = w || c.r; this.pCol[i * 3 + 1] = w || c.g; this.pCol[i * 3 + 2] = w || c.b;
    }
  }

  word(kind, bodyPos) {
    const m = this.words[this.wordNext];
    this.wordNext = (this.wordNext + 1) % this.words.length;
    m.material.map = this.wordTex[kind];
    m.material.needsUpdate = true;
    bodyToLocal(bodyPos, m.position);
    m.position.y += 0.18;
    m.userData.life = 0.8;
    m.material.opacity = 1;
    m.visible = true;
  }

  updateEffects(dt) {
    let any = false;
    for (let i = 0; i < this.pN; i++) {
      if (this.pLife[i] <= 0) continue;
      any = true;
      this.pLife[i] -= dt;
      if (this.pLife[i] <= 0) { this.pPos[i * 3 + 1] = -100; continue; }
      this.pVel[i * 3 + 1] -= 4 * dt;
      this.pPos[i * 3] += this.pVel[i * 3] * dt;
      this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
      this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
    }
    if (any || this._pDirty) { this.points.geometry.attributes.position.needsUpdate = true; this.points.geometry.attributes.color.needsUpdate = true; }
    this._pDirty = any;
    for (const m of this.words) {
      if (!m.visible) continue;
      m.userData.life -= dt;
      m.position.y += 0.25 * dt;
      m.material.opacity = Math.min(1, m.userData.life / 0.3);
      if (m.userData.life <= 0) m.visible = false;
    }
  }

  clearTargets() {
    for (const v of this.byId.values()) v.visible = false;
    this.byId.clear();
  }
}

export { HAND_CSS };
