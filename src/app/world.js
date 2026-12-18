// The environment. Deliberately simple: few draw calls, no shadows, no post-processing.
// Dropped frames in VR are uncomfortable, so the budget goes to a steady 90 Hz, not to looks.
import * as THREE from 'three';

export function createWorld() {
  const scene = new THREE.Scene();
  const bg = new THREE.Color(0x0b1020);
  scene.background = bg;
  scene.fog = new THREE.Fog(0x0b1020, 7, 18);

  scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x1a1530, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(1, 3, 2);
  scene.add(sun);

  // Everything game-related lives in `arena`, which is placed at the calibrated player position and
  // heading. Arena-local coordinates = body frame with z flipped (body +z forward = local -z).
  const arena = new THREE.Group();
  scene.add(arena);

  const env = new THREE.Group();
  arena.add(env);

  // floor with a soft grid
  const grid = document.createElement('canvas');
  grid.width = grid.height = 256;
  const g = grid.getContext('2d');
  g.fillStyle = '#111830'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(120,160,255,0.35)'; g.lineWidth = 2;
  g.strokeRect(1, 1, 254, 254);
  const gridTex = new THREE.CanvasTexture(grid);
  gridTex.colorSpace = THREE.SRGBColorSpace;
  gridTex.wrapS = gridTex.wrapT = THREE.RepeatWrapping;
  gridTex.repeat.set(30, 30);
  gridTex.anisotropy = 4;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(15, 48), new THREE.MeshBasicMaterial({ map: gridTex }));
  floor.rotation.x = -Math.PI / 2;
  env.add(floor);

  // lane the targets travel along
  const laneMat = new THREE.MeshBasicMaterial({ color: 0x3a7bff, transparent: true, opacity: 0.55 });
  for (const x of [-0.55, 0.55]) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.03, 12), laneMat);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(x, 0.005, -6.5);
    env.add(strip);
  }

  // distant pillars with glowing bands (cheap depth cues)
  const pillarGeo = new THREE.BoxGeometry(0.4, 5, 0.4);
  const pillarMat = new THREE.MeshLambertMaterial({ color: 0x1c2444 });
  const bandGeo = new THREE.BoxGeometry(0.42, 0.06, 0.42);
  const bandMat = new THREE.MeshBasicMaterial({ color: 0xff5a8a });
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.3;
    const r = 9 + (i % 3);
    const p = new THREE.Mesh(pillarGeo, pillarMat);
    p.position.set(Math.cos(a) * r, 2.5, Math.sin(a) * r);
    env.add(p);
    const b = new THREE.Mesh(bandGeo, i % 2 ? bandMat : laneMat);
    b.position.set(p.position.x, 2.2 + (i % 3) * 0.6, p.position.z);
    env.add(b);
  }

  // where to stand: stays visible in passthrough too (helps you stay in your cleared space)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.46, 48),
    new THREE.MeshBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.01;
  arena.add(ring);

  function setPassthrough(on) {
    env.visible = !on;
    scene.background = on ? null : bg;
    scene.fog = on ? null : new THREE.Fog(0x0b1020, 7, 18);
  }

  return { scene, arena, env, ring, setPassthrough };
}

/** Place the arena group at a body frame ({ox,oy,oz,yaw}). */
export function placeArena(arena, F) {
  arena.position.set(F.ox, F.oy, F.oz);
  arena.rotation.set(0, F.yaw, 0);
  arena.updateMatrixWorld(true);
}

/** Body-frame point -> arena-local Vector3. */
export const bodyToLocal = (b, v) => v.set(b.x, b.y, -b.z);

/** Draw onto a canvas and return a texture. */
export function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.userData = { canvas: c, ctx };
  return tex;
}
