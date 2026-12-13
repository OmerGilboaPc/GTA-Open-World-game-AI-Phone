// Procedural audio (no sample files): engine, tyres, wind, horn, sirens,
// impacts, rain, thunder and the ambient bed of the city and the ocean.

export class GameAudio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private engine: { o1: OscillatorNode; o2: OscillatorNode; f: BiquadFilterNode; g: GainNode } | null = null;
  private tyre!: { g: GainNode; f: BiquadFilterNode };
  private wind!: GainNode;
  private city!: GainNode;
  private ocean!: GainNode;
  private rain!: GainNode;
  private siren!: { o: OscillatorNode; g: GainNode };
  private oceanPhase = 0;
  volume = 0.8;
  muted = false;

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(comp);
    // shared noise buffer
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let b0 = 0,
      b1 = 0,
      b2 = 0;
    for (let i = 0; i < len; i++) {
      // gently pinked noise
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099;
      b1 = 0.963 * b1 + w * 0.2965;
      b2 = 0.57 * b2 + w * 1.0527;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    }
    const noiseSrc = (type: BiquadFilterType, freq: number, q = 0.7) => {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = 0.8 + Math.random() * 0.4;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      s.connect(f).connect(g).connect(this.master);
      s.start(0, Math.random() * 2);
      return { g, f };
    };
    this.tyre = noiseSrc('bandpass', 1500, 2.5);
    this.wind = noiseSrc('lowpass', 700).g;
    this.city = noiseSrc('lowpass', 420).g;
    this.ocean = noiseSrc('lowpass', 520).g;
    this.rain = noiseSrc('highpass', 2600).g;
    // engine
    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    const o2 = ctx.createOscillator();
    o2.type = 'square';
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 600;
    f.Q.value = 3;
    const g = ctx.createGain();
    g.gain.value = 0;
    const g2 = ctx.createGain();
    g2.gain.value = 0.5;
    o1.connect(f);
    o2.connect(g2).connect(f);
    f.connect(g).connect(this.master);
    o1.start();
    o2.start();
    this.engine = { o1, o2, f, g };
    // siren
    const so = ctx.createOscillator();
    so.type = 'triangle';
    const sg = ctx.createGain();
    sg.gain.value = 0;
    so.connect(sg).connect(this.master);
    so.start();
    this.siren = { o: so, g: sg };
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.master) this.master.gain.value = this.muted ? 0 : v;
  }

  private set(p: AudioParam, v: number, t = 0.08) {
    if (!this.ctx) return;
    p.setTargetAtTime(v, this.ctx.currentTime, t);
  }

  update(
    dt: number,
    s: {
      driving: boolean;
      speed: number;
      throttle: number;
      slip: number;
      sirenDist: number;
      shoreDist: number;
      rain: number;
      night: number;
      paused: boolean;
    },
  ) {
    if (!this.ctx || !this.engine) return;
    const k = s.paused ? 0 : 1;
    // engine with a simple gearbox
    if (s.driving) {
      const sp = s.speed;
      const gear = Math.min(5, Math.floor(sp / 11));
      const span = 11 + gear * 2;
      const frac = (sp - gear * 11) / span;
      const rpm = 0.25 + Math.min(1, frac) * 0.65 + s.throttle * 0.1;
      const fq = 38 + rpm * 120;
      this.set(this.engine.o1.frequency, fq, 0.05);
      this.set(this.engine.o2.frequency, fq * 0.5, 0.05);
      this.set(this.engine.f.frequency, 300 + rpm * 900 + s.throttle * 700, 0.05);
      this.set(this.engine.g.gain, k * (0.05 + s.throttle * 0.07 + rpm * 0.03), 0.06);
    } else this.set(this.engine.g.gain, 0, 0.2);
    this.set(this.tyre.g.gain, k * Math.min(0.22, s.slip * Math.min(1, s.speed / 8) * 0.25));
    this.set(this.tyre.f.frequency, 1200 + s.speed * 20);
    this.set(this.wind.gain, k * Math.min(0.25, (s.speed * s.speed) / 4000) * (s.driving ? 1 : 0));
    this.set(this.city.gain, k * (0.05 + (1 - s.night) * 0.04), 0.5);
    // waves: slow swell
    this.oceanPhase += dt;
    const swell = 0.5 + 0.5 * Math.sin(this.oceanPhase * 0.9) * Math.sin(this.oceanPhase * 0.37 + 1);
    const near = Math.max(0, 1 - s.shoreDist / 140);
    this.set(this.ocean.gain, k * near * (0.06 + swell * 0.12), 0.3);
    this.set(this.rain.gain, k * s.rain * 0.16, 0.5);
    // siren wail
    if (s.sirenDist < 220) {
      const ph = (this.ctx.currentTime % 4) / 4;
      const wail = 650 + 650 * (ph < 0.5 ? ph * 2 : 2 - ph * 2);
      this.set(this.siren.o.frequency, wail, 0.05);
      this.set(this.siren.g.gain, k * 0.09 * Math.max(0, 1 - s.sirenDist / 220), 0.1);
    } else this.set(this.siren.g.gain, 0, 0.3);
  }

  horn(dist = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const g = ctx.createGain();
    const vol = 0.14 * Math.max(0, 1 - dist / 80);
    if (vol <= 0.002) return;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.setValueAtTime(vol, t + 0.38);
    g.gain.linearRampToValueAtTime(0, t + 0.45);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1800;
    f.connect(g).connect(this.master);
    for (const fq of [415, 495]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = fq;
      o.connect(f);
      o.start(t);
      o.stop(t + 0.5);
    }
  }

  impact(strength: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 900 + strength * 80;
    const g = ctx.createGain();
    const v = Math.min(0.6, 0.08 + strength * 0.03);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35 + strength * 0.02);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random());
    s.stop(t + 0.8);
    // low thump
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(35, t + 0.25);
    const og = ctx.createGain();
    og.gain.setValueAtTime(v, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(og).connect(this.master);
    o.start(t);
    o.stop(t + 0.32);
  }

  thunder(distance: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.min(3, distance / 340);
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.playbackRate.value = 0.35;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 220;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, t + 4);
    s.connect(f).connect(g).connect(this.master);
    s.start(t);
    s.stop(t + 4.2);
  }
}
