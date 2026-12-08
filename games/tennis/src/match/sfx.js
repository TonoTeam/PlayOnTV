// Rich procedural Web Audio SFX engine for stadium tennis match (zero external audio files).

export class TennisSFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
  }

  ensure() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.ctx && !this.noiseBuffer) {
      const len = this.ctx.sampleRate * 1.2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }
    return this.ctx;
  }

  // Crisp hollow tennis-string THWACK scaled by actual swing power & spin!
  racketHit({ power = 0.7, spin = 'flat', isSmash = false } = {}) {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const p = Math.max(0.25, Math.min(1.2, power));

    // 1. Hollow string-bed resonance (pitched body)
    const osc = ctx.createOscillator();
    const gOsc = ctx.createGain();
    osc.type = isSmash ? 'sawtooth' : 'triangle';
    const baseFreq = isSmash ? 245 : spin === 'slice' ? 290 : spin === 'topspin' ? 225 : 205;
    osc.frequency.setValueAtTime(baseFreq * (0.92 + p * 0.2), now);
    osc.frequency.exponentialRampToValueAtTime(78, now + 0.085);
    gOsc.gain.setValueAtTime(0.001, now);
    gOsc.gain.exponentialRampToValueAtTime(0.32 * p, now + 0.006);
    gOsc.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    osc.connect(gOsc).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);

    // 2. Crisp string snap (bandpass noise burst)
    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(spin === 'slice' ? 2600 : isSmash ? 1500 : 1950, now);
      bp.Q.setValueAtTime(spin === 'slice' ? 2.4 : 1.5, now);
      const gN = ctx.createGain();
      gN.gain.setValueAtTime(0.001, now);
      gN.gain.exponentialRampToValueAtTime(0.36 * p, now + 0.004);
      gN.gain.exponentialRampToValueAtTime(0.0001, now + (spin === 'slice' ? 0.11 : 0.065));
      src.connect(bp).connect(gN).connect(ctx.destination);
      src.start(now);
      src.stop(now + 0.13);
    }
  }

  // Hard-court bounce pop
  courtBounce(intensity = 0.7) {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const v = Math.max(0.2, Math.min(1, intensity));
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.055);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(0.2 * v, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  // Serve toss soft upward whoosh
  serveToss() {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.16);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(0.09, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  // Net cord rattle
  netCord() {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.25, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    src.connect(lp).connect(g).connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.18);
  }

  // Point won chime + subtle stadium crowd applause swell
  pointWon(isWinner = false) {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = isWinner ? [587.3, 880, 1174.7] : [523.3, 784.0];
    notes.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.08);
      g.gain.setValueAtTime(0.001, now + idx * 0.08);
      g.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.08 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.28);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.3);
    });
    if (isWinner) this.crowdCheer(0.85);
    else this.crowdCheer(0.35);
  }

  pointLost() {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    [330, 260].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.11);
      g.gain.setValueAtTime(0.001, now + idx * 0.11);
      g.gain.exponentialRampToValueAtTime(0.13, now + idx * 0.11 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
  }

  crowdCheer(intensity = 0.6) {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1150, now);
    bp.Q.setValueAtTime(0.9, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.09 * intensity, now + 0.18);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(now);
    src.stop(now + 1.0);
  }
}
