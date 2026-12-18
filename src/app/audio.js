// Synthesised music + sound effects (no audio files, nothing to license).
// The music is scheduled on the AudioContext clock and the game clock follows the audio clock, so
// targets never drift out of sync with the beat - a classic rhythm-game bug when game time is
// accumulated from frame times instead.

const PROG = [45, 45, 41, 43]; // A, A, F, G (MIDI) - one note per bar for the bass
const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.ok = false;
    this.volume = 0.8;
    this.offset = 0;          // user audio/visual sync offset (s)
    this.plan = null;
    this.base = 0;            // audio time of game time 0
    this.cursor = null;       // next beat to schedule
    this._frozen = 0;
  }

  /** Must be called from a user gesture (button press): browsers block audio otherwise. */
  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AC({ latencyHint: 'interactive' });
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.ctx.destination);
        this.music = this.ctx.createGain();
        this.music.gain.value = 0.55;
        this.music.connect(this.master);
        this.sfx = this.ctx.createGain();
        this.sfx.gain.value = 0.9;
        this.sfx.connect(this.master);
        const len = this.ctx.sampleRate * 0.5;
        this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state !== 'running') this.ctx.resume();
      this.ok = true;
    } catch (e) {
      console.warn('Audio unavailable, using frame clock', e);
      this.ok = false;
    }
    return this.ok;
  }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.value = v; }

  get running() { return this.ok && this.ctx.state === 'running'; }

  /**
   * Time (s) of the sample currently coming out of the speakers. Uses getOutputTimestamp when the
   * browser provides it, which accounts for output latency (Bluetooth/headset audio can be 100+ ms).
   */
  now() {
    if (!this.ok) return 0;
    if (this.ctx.state !== 'running') return this._frozen;
    let t;
    const ts = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp() : null;
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    } else {
      t = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    }
    this._frozen = t;
    return t;
  }

  suspend() { if (this.ok && this.ctx.state === 'running') { this.now(); this.ctx.suspend(); } }
  resume() { if (this.ok && this.ctx.state !== 'running') this.ctx.resume(); }

  // ---------- music ----------

  startMusic(plan, gameTime) {
    if (!this.ok) return;
    this.plan = plan;
    this.base = this.now() - gameTime;
    this.cursor = { seg: 0, k: 0 };
    // skip beats already in the past
    while (this.cursor && this._beatTime(this.cursor) < gameTime) this._advance();
  }

  stopMusic() { this.plan = null; this.cursor = null; }

  _beatTime(c) {
    const s = this.plan.segments[c.seg];
    return s.start + (c.k * 60) / s.bpm;
  }

  _advance() {
    const c = this.cursor;
    const s = this.plan.segments[c.seg];
    c.k++;
    if (s.start + (c.k * 60) / s.bpm >= s.end - 1e-6) {
      c.seg++; c.k = 0;
      if (c.seg >= this.plan.segments.length) this.cursor = null;
    }
  }

  /** Call every frame (and from a timer): schedules the next ~0.25 s of music. */
  pump() {
    if (!this.running || !this.plan || !this.cursor) return;
    const horizon = this.ctx.currentTime + 0.25;
    while (this.cursor) {
      const gt = this._beatTime(this.cursor);
      // now() and base are in "heard" time (context time of the sample at the speaker): a sound
      // scheduled at context time X is heard when now() reaches X - no extra latency term
      const at = this.base + gt + this.offset;
      if (at > horizon) break;
      if (at > this.ctx.currentTime - 0.01) this._playBeat(this.cursor, Math.max(at, this.ctx.currentTime));
      this._advance();
    }
  }

  _playBeat(c, at) {
    const seg = this.plan.segments[c.seg];
    const beatLen = 60 / seg.bpm;
    const bar = Math.floor(c.k / 4), inBar = c.k % 4;
    const resting = seg.kind === 'rest';
    if (resting) {
      if (inBar === 0) this._pad(at, midiHz(PROG[bar % 4] + 12), beatLen * 4);
      this._hat(at, 0.05);
      return;
    }
    const soft = seg.kind === 'cooldown' ? 0.6 : 1;
    this._kick(at, 0.9 * soft);
    if (inBar === 1 || inBar === 3) this._snare(at, 0.5 * soft);
    this._hat(at, 0.12 * soft);
    this._hat(at + beatLen / 2, 0.2 * soft);
    this._bass(at, midiHz(PROG[bar % 4]), beatLen * 0.9, 0.35 * soft);
    if (inBar === 0 && bar % 2 === 0) this._pad(at, midiHz(PROG[bar % 4] + 24), beatLen * 8, 0.05);
  }

  _env(at, peak, dur, attack = 0.002) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    return g;
  }

  _kick(at, v) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(140, at);
    o.frequency.exponentialRampToValueAtTime(42, at + 0.12);
    const g = this._env(at, v, 0.3);
    o.connect(g).connect(this.music);
    o.start(at); o.stop(at + 0.32);
  }

  _noise(at, v, dur, type, freq, dest = this.music) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq;
    const g = this._env(at, v, dur);
    s.connect(f).connect(g).connect(dest);
    s.start(at, Math.random() * 0.3); s.stop(at + dur + 0.02);
  }

  _snare(at, v) { this._noise(at, v, 0.18, 'bandpass', 1800); this._tone(at, 190, v * 0.4, 0.1, 'triangle', this.music); }
  _hat(at, v) { this._noise(at, v, 0.05, 'highpass', 7000); }

  _bass(at, hz, dur, v) {
    const o = this.ctx.createOscillator();
    o.type = 'sawtooth'; o.frequency.value = hz;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 420;
    const g = this._env(at, v, dur, 0.01);
    o.connect(f).connect(g).connect(this.music);
    o.start(at); o.stop(at + dur + 0.02);
  }

  _pad(at, hz, dur, v = 0.06) {
    for (const det of [0, 7]) {
      const o = this.ctx.createOscillator();
      o.type = 'triangle'; o.frequency.value = hz * Math.pow(2, det / 1200);
      const g = this._env(at, v, dur, 0.4);
      o.connect(g).connect(this.music);
      o.start(at); o.stop(at + dur + 0.05);
    }
  }

  _tone(at, hz, v, dur, type = 'sine', dest = this.sfx) {
    const o = this.ctx.createOscillator();
    o.type = type; o.frequency.value = hz;
    const g = this._env(at, v, dur, 0.004);
    o.connect(g).connect(dest);
    o.start(at); o.stop(at + dur + 0.02);
  }

  // ---------- effects ----------

  sfxNow(kind, opt = {}) {
    if (!this.running) return;
    const at = this.ctx.currentTime + 0.005;
    switch (kind) {
      case 'hit':
        this._noise(at, opt.power ? 0.9 : 0.6, 0.09, 'lowpass', opt.power ? 2600 : 1800, this.sfx);
        this._tone(at, opt.perfect ? 880 : 660, 0.12, 0.08, 'square');
        break;
      case 'miss': this._tone(at, 140, 0.25, 0.15, 'triangle'); break;
      case 'wrong': this._tone(at, 220, 0.2, 0.12, 'square'); this._tone(at + 0.08, 180, 0.2, 0.12, 'square'); break;
      case 'bump': this._noise(at, 0.8, 0.25, 'lowpass', 500, this.sfx); this._tone(at, 90, 0.5, 0.25, 'sine'); break;
      case 'dodge': this._noise(at, 0.25, 0.25, 'bandpass', 900, this.sfx); break;
      case 'button': this._tone(at, 990, 0.2, 0.06, 'triangle'); break;
      case 'tick': this._tone(at, 880, 0.3, 0.12, 'sine'); break;
      case 'go': this._tone(at, 1320, 0.35, 0.25, 'sine'); break;
      case 'bell':
        for (let i = 0; i < (opt.times || 1); i++) {
          for (const [hz, v] of [[1240, 0.25], [2480, 0.08], [3720, 0.05]]) this._tone(at + i * 0.35, hz, v, 1.2, 'sine');
        }
        break;
      case 'nudge': this._tone(at, 520, 0.18, 0.1, 'sine'); this._tone(at + 0.12, 780, 0.18, 0.1, 'sine'); break;
      default: break;
    }
  }
}
