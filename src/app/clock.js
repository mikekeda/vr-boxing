// Game clock. Smooth (advances with the display) but locked to the audio clock, and it stops dead
// while paused. AudioContext time alone is too coarse on Android-based headsets (it moves in
// 10-20 ms steps), which makes targets judder; frame time alone drifts from the music.
export class GameClock {
  constructor(audio) {
    this.audio = audio;
    this.g = 0;
    this.running = false;
    this.last = 0;
    this.plan = null;
  }

  start(g0, plan) {
    this.g = g0;
    this.plan = plan;
    this.running = true;
    this.last = performance.now();
    this.audio.resume();
    if (this.audio.running) this.audio.startMusic(plan, g0);   // else tick() starts it once audio runs
  }

  pause() {
    this.running = false;
    this.audio.suspend();
  }

  resume() {
    this.running = true;
    this.last = performance.now();
    this.audio.resume();
  }

  /** End of a workout: music off, but sound stays on (a pause suspends it) for menus and the next one. */
  stop() {
    this.running = false;
    this.plan = null;
    this.audio.stopMusic();
    this.audio.resume();
  }

  /** Advance and return game time (s). */
  tick() {
    const p = performance.now();
    if (!this.running) { this.last = p; return this.g; }
    const dt = (p - this.last) / 1000;
    this.last = p;
    const a = this.audio;
    if (a.running && !a.plan && this.plan) a.startMusic(this.plan, this.g);   // audio woke up late
    if (a.running && a.plan) {
      const target = a.now() - a.base;
      const err = target - this.g;
      if (Math.abs(err) > 0.12) this.g = Math.max(this.g, target);   // snap, but never backwards
      else this.g += Math.max(0, dt + err * 0.1);
    } else {
      this.g += Math.min(dt, 0.25);
    }
    return this.g;
  }
}
