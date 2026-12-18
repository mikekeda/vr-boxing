// In-VR text panels and punchable buttons. HTML is invisible inside a VR session, so every bit of UI
// has to be in the 3D scene. Canvas textures are redrawn only when their text changes (re-uploading a
// texture every frame is a common, silent frame-rate killer).
import * as THREE from 'three';
import { canvasTexture } from './world.js';

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

class Panel {
  constructor(parent, wPx, hPx, wM, draw) {
    this.tex = canvasTexture(wPx, hPx, () => {});
    this.draw = draw;
    this.key = null;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(wM, (wM * hPx) / wPx),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false }),
    );
    this.mesh.renderOrder = 5;
    parent.add(this.mesh);
  }
  set(data) {
    const key = JSON.stringify(data);
    if (key === this.key) return;
    this.key = key;
    const { canvas, ctx } = this.tex.userData;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.draw(ctx, canvas.width, canvas.height, data);
    this.tex.needsUpdate = true;
  }
  set visible(v) { this.mesh.visible = v; }
  get visible() { return this.mesh.visible; }
}

const fmt = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export { fmt };

export class Hud {
  constructor(arena) {
    this.arena = arena;
    this.score = new Panel(arena, 1024, 220, 1.7, (c, w, h, d) => {
      roundRect(c, 4, 4, w - 8, h - 8, 28);
      c.fillStyle = 'rgba(10,14,30,0.72)'; c.fill();
      c.textBaseline = 'middle';
      c.fillStyle = '#9fb3d9'; c.font = '600 34px system-ui, sans-serif';
      c.textAlign = 'left'; c.fillText('SCORE', 40, 52);
      c.textAlign = 'center'; c.fillText(d.label.toUpperCase(), w / 2, 52);
      c.textAlign = 'right'; c.fillText('COMBO', w - 40, 52);
      c.fillStyle = '#ffffff'; c.font = 'bold 86px system-ui, sans-serif';
      c.textAlign = 'left'; c.fillText(String(d.score), 40, 140);
      c.textAlign = 'center'; c.fillText(d.time, w / 2, 140);
      c.textAlign = 'right';
      c.fillStyle = d.mult > 1 ? '#ffe066' : '#ffffff';
      c.fillText(d.mult > 1 ? `${d.combo} ×${d.mult}` : String(d.combo), w - 40, 140);
    });
    this.msg = new Panel(arena, 1024, 640, 1.5, (c, w, h, d) => {
      roundRect(c, 4, 4, w - 8, h - 8, 36);
      c.fillStyle = 'rgba(10,14,30,0.8)'; c.fill();
      c.textAlign = 'center'; c.textBaseline = 'middle';
      const lines = d.lines || [];
      const total = lines.reduce((a, l) => a + (l.size || 48) * 1.35, 0);
      let y = h / 2 - total / 2;
      for (const l of lines) {
        const sz = l.size || 48;
        y += sz * 0.675;
        c.font = `${l.bold === false ? '500' : 'bold'} ${sz}px system-ui, sans-serif`;
        c.fillStyle = l.color || '#ffffff';
        c.fillText(l.text, w / 2, y);
        y += sz * 0.675;
      }
      if (d.progress != null) {
        roundRect(c, 160, h - 70, w - 320, 22, 11); c.fillStyle = 'rgba(255,255,255,0.15)'; c.fill();
        roundRect(c, 160, h - 70, Math.max(22, (w - 320) * d.progress), 22, 11); c.fillStyle = '#7fd4ff'; c.fill();
      }
    });
    this.score.visible = false;
    this.msg.visible = false;
    this.scoreOn = false;

    this.buttons = [];
    this.btnGeo = new THREE.BoxGeometry(0.26, 0.13, 0.05);
    this.btnLabelGeo = new THREE.PlaneGeometry(0.26, 0.13);
    this.cool = 0;
    this.prevD = { left: 9, right: 9 };
    this.layout(1.6);
  }

  /** Position panels for the player's eye height (body frame -> arena local). */
  layout(eyeY) {
    this.eyeY = eyeY;
    this.score.mesh.position.set(0, eyeY + 0.62, -2.8);
    this.msg.mesh.position.set(0, eyeY + 0.15, -1.8);
  }

  setScore(d) { this.score.set(d); }

  /** Show the scoreboard (while playing). It steps aside while a message is up: they overlap. */
  showScore(on) {
    this.scoreOn = on;
    this.score.visible = on && !this.msg.visible;
  }

  message(lines, progress = null) {
    if (!lines) { this.msg.visible = false; this.score.visible = this.scoreOn; return; }
    this.msg.set({ lines, progress: progress == null ? null : Math.round(progress * 50) / 50 });
    this.msg.visible = true;
    this.score.visible = false;
  }

  /**
   * Replace the punchable buttons. Each: { id, label, x, y, z } in body frame. Buttons are pooled
   * (hidden, not thrown away): rebuilding them leaked GPU textures and caused hitches.
   */
  setButtons(list) {
    const ids = list.map((b) => b.id).join();
    if (ids && ids !== this._ids) this._arm = true;     // a new screen: see updateButtons
    this._ids = ids;
    for (let i = list.length; i < this.buttons.length; i++) this.buttons[i].group.visible = false;
    list.forEach((spec, i) => {
      let b = this.buttons[i];
      if (!b) {
        const group = new THREE.Group();
        const mat = new THREE.MeshLambertMaterial({ color: 0x2a3560, emissive: 0x1a2550 });
        const box = new THREE.Mesh(this.btnGeo, mat);
        const tex = canvasTexture(512, 256, () => {});
        const lbl = new THREE.Mesh(this.btnLabelGeo, new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
        lbl.position.z = 0.026;
        group.add(box, lbl);
        this.arena.add(group);
        b = { group, mat, tex, label: null, spec: null, pressT: -9 };
        this.buttons[i] = b;
      }
      b.spec = spec;
      if (b.label !== spec.label + spec.accent) {
        b.label = spec.label + spec.accent;
        const { ctx: c, canvas } = b.tex.userData;
        c.clearRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = spec.accent ? '#ffe066' : '#ffffff';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        const lines = String(spec.label).split('\n');
        const sz = lines.length > 1 ? 64 : 84;
        lines.forEach((ln, k) => {
          c.font = `bold ${k === 0 ? sz : sz * 0.72}px system-ui, sans-serif`;
          c.fillText(ln, 256, 128 + (k - (lines.length - 1) / 2) * sz * 1.05);
        });
        b.tex.needsUpdate = true;
      }
      b.group.position.set(spec.x, spec.y, -spec.z);
      b.group.rotation.x = -Math.atan2(this.eyeY - spec.y, spec.z);   // tilted to face the eyes
      b.group.visible = true;
    });
  }

  hideButtons() { this.setButtons([]); }

  /**
   * Punch detection for buttons: the fist must move INTO the button at >= 0.5 m/s, with a cooldown,
   * so resting a hand on a button or brushing past it slowly does nothing.
   * @returns the pressed button id or null
   */
  updateButtons(fists, dt, now) {
    let pressed = null;
    // a screen's buttons can appear right where a punch is landing (results after the last pad):
    // ignore presses for a moment so nothing is chosen by accident
    if (this._arm) { this._arm = false; this.cool = Math.max(this.cool, now + 0.8); }
    for (const b of this.buttons) {
      if (!b.group.visible) continue;
      const s = b.spec;
      let near = 9;
      for (const h of ['left', 'right']) {
        const f = fists[h];
        if (!f.tracked) continue;
        const d = Math.hypot(f.x - s.x, f.y - s.y, f.z - s.z);
        near = Math.min(near, d);
        const key = h + b.spec.id;
        const prev = this.prevD[key] ?? 9;
        this.prevD[key] = d;
        if (d < 0.17 && prev >= 0.17 && (prev - d) / Math.max(dt, 1e-3) >= 0.5 && now > this.cool && !pressed) {
          pressed = s.id;
          b.pressT = now;
          this.cool = now + 0.6;
        }
      }
      const glow = near < 0.3 ? 1 - near / 0.3 : 0;
      const flash = Math.max(0, 1 - (now - b.pressT) / 0.25);
      b.mat.emissive.setRGB(0.1 + 0.25 * glow + flash, 0.14 + 0.25 * glow + flash, 0.3 + 0.3 * glow + flash * 0.5);
      b.group.scale.setScalar(1 + 0.08 * flash);
    }
    return pressed;
  }
}
