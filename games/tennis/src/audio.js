// Synthesized stadium metronome & phase audio cues via Web Audio API.

export class StudioAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  tone(freq, duration = 0.09, type = 'sine', gainPeak = 0.16, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  countdown(n) {
    this.tone(n === 1 ? 740 : 520, 0.09, 'triangle', 0.18);
  }

  go() {
    this.tone(880, 0.14, 'triangle', 0.22);
  }

  phaseCue(kind) {
    if (kind === 'tick') this.tone(480, 0.06, 'sine', 0.11);
    else if (kind === 'step') this.tone(620, 0.08, 'triangle', 0.15);
    else if (kind === 'swing') {
      this.tone(980, 0.12, 'triangle', 0.24);
      this.tone(1320, 0.1, 'sine', 0.14, 0.03);
    }
  }

  repComplete(ok = true) {
    if (ok) {
      this.tone(660, 0.09, 'sine', 0.16, 0);
      this.tone(990, 0.15, 'sine', 0.18, 0.08);
    } else {
      this.tone(310, 0.14, 'sawtooth', 0.14, 0);
      this.tone(240, 0.18, 'sawtooth', 0.14, 0.12);
    }
  }

  bound() {
    this.tone(587, 0.08, 'sine', 0.16, 0);
    this.tone(880, 0.12, 'sine', 0.18, 0.07);
    this.tone(1174, 0.16, 'sine', 0.16, 0.14);
  }
}
