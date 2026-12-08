// Real-time 100 Hz streaming stroke classifier powered by the user's personal
// cleaned IMU templates (`assets/realtime_model.json`).
// Zero auto-swing: only fires when gyro genuinely crosses the personal swing threshold
// (safely above idle/pivot noise) and classifies in < 1.5 ms via banded 6-axis DTW.

export const STROKE_META = {
  FH_CROSS:   { side: 'forehand', style: 'flat',    aim: -0.74, spin: 'flat',    label: 'FOREHAND · CROSS',   zh: '正手斜线', color: '#38e8ff' },
  FH_DTL:     { side: 'forehand', style: 'flat',    aim:  0.68, spin: 'flat',    label: 'FOREHAND · LINE',    zh: '正手直线', color: '#ffb74d' },
  FH_TOPSPIN: { side: 'forehand', style: 'topspin', aim: -0.45, spin: 'topspin', label: 'FOREHAND · TOPSPIN', zh: '正手上旋', color: '#34f5a8' },
  BH_CROSS:   { side: 'backhand', style: 'flat',    aim:  0.74, spin: 'flat',    label: 'BACKHAND · CROSS',   zh: '反手斜线', color: '#38e8ff' },
  BH_DTL:     { side: 'backhand', style: 'flat',    aim: -0.68, spin: 'flat',    label: 'BACKHAND · LINE',    zh: '反手直线', color: '#ffb74d' },
  BH_SLICE:   { side: 'backhand', style: 'slice',   aim: -0.32, spin: 'slice',   label: 'BACKHAND · SLICE',   zh: '反手切削', color: '#a78bfa' },
  SMASH:      { side: 'forehand', style: 'smash',   aim: -0.35, spin: 'smash',   label: 'OVERHEAD · SMASH',   zh: '高压扣杀', color: '#ff6b4a' },
  VOLLEY:     { side: 'forehand', style: 'volley',  aim: -0.58, spin: 'flat',    label: 'NET · VOLLEY',       zh: '网前截击', color: '#34f5a8' },
};

function bandedDTW(a, b, band = 5) {
  const n = a.length;
  const m = b.length;
  const inf = 1e9;
  // Reusable flat DP rows for zero GC pressure
  let prev = new Float32Array(m + 1).fill(inf);
  let cur = new Float32Array(m + 1).fill(inf);
  prev[0] = 0;

  for (let i = 1; i <= n; i++) {
    cur.fill(inf);
    const j0 = Math.max(1, i - band);
    const j1 = Math.min(m, i + band);
    const ai = a[i - 1];
    for (let j = j0; j <= j1; j++) {
      const bj = b[j - 1];
      let sq = 0;
      for (let c = 0; c < 6; c++) {
        const d = ai[c] - bj[c];
        sq += d * d;
      }
      let best = prev[j];
      if (cur[j - 1] < best) best = cur[j - 1];
      if (prev[j - 1] < best) best = prev[j - 1];
      cur[j] = Math.sqrt(sq) + best;
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[m] / (n + m);
}

const SWING_THRESH_STORAGE_KEY = 'voicestick_tennis_swing_thresh_v1';
export const DEFAULT_SWING_THRESH_DPS = 380;

export class PersonalStrokeClassifier {
  constructor() {
    this.model = null;
    this.buffer = []; // rolling ~0.65 s buffer of racket-axis samples
    this.maxBuffer = 65;

    // User-adjustable swing trigger threshold (220..600 deg/s, persisted in localStorage)
    this.triggerThreshDps = this._loadSavedThreshold();

    // Swing trigger state machine (fast reversal-aware response ~40ms after peak!)
    this.state = 'idle'; // 'idle' | 'tracking_peak' | 'cooldown'
    this.peakMag = 0;
    this.peakTimeMs = 0;
    this.peakGx = 0;
    this.peakGz = 0;
    this.lastSwingGx = 0;
    this.lastSwingGz = 0;
    this.cooldownUntilMs = 0;

    // Live pre-swing preparation detector
    this.prepSide = 'ready'; // 'ready' | 'forehand' | 'backhand'
    this.prepHoldUntil = 0;

    // Optional diagnostic callback for logging sub-threshold / rejected swing attempts
    this.onDiagnostic = null;
    this.subPeakMag = 0;
    this.subPeakGx = 0;
  }

  _loadSavedThreshold() {
    try {
      const raw = Number(localStorage.getItem(SWING_THRESH_STORAGE_KEY));
      if (Number.isFinite(raw) && raw >= 220 && raw <= 600) return Math.round(raw);
    } catch {}
    return DEFAULT_SWING_THRESH_DPS;
  }

  getTriggerThreshold() {
    return this.triggerThreshDps;
  }

  setTriggerThreshold(dps) {
    const clamped = Math.round(Math.max(220, Math.min(600, Number(dps) || DEFAULT_SWING_THRESH_DPS)));
    this.triggerThreshDps = clamped;
    try {
      localStorage.setItem(SWING_THRESH_STORAGE_KEY, String(clamped));
    } catch {}
    return clamped;
  }

  async load(url = './assets/realtime_model.json') {
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      this.model = await resp.json();
      return true;
    } catch (err) {
      console.warn('Could not load personal realtime_model.json, using physics fallback:', err);
      return false;
    }
  }

  reset() {
    this.buffer = [];
    this.state = 'idle';
    this.peakMag = 0;
    this.prepSide = 'ready';
  }

  /**
   * Push one 100 Hz raw IMU sample.
   * Returns a classified stroke object ONLY when an intentional real swing occurs; otherwise null.
   */
  push(sample) {
    const now = sample.hostMs;
    // StickS3 board -> racket frame: (y, -x, z)
    const ax = sample.accel[1];
    const ay = -sample.accel[0];
    const az = sample.accel[2];
    const gx = sample.gyro[1];
    const gy = -sample.gyro[0];
    const gz = sample.gyro[2];
    const mag = Math.hypot(gx, gy, gz);

    this.buffer.push({ t: now, ax, ay, az, gx, gy, gz, mag });
    if (this.buffer.length > this.maxBuffer) this.buffer.shift();

    // Pre-swing takeback cue (early turn before full swing! Look at real pivot data:
    // turn_right_pivot has Gx ~ -288 deg/s -> forehand takeback!
    // turn_left_pivot has Gx ~ +226 deg/s -> backhand takeback!)
    if (this.state === 'idle' && mag > 135 && mag < 410) {
      if (gx < -120) {
        this.prepSide = 'forehand';
        this.prepHoldUntil = now + 750;
      } else if (gx > 120) {
        this.prepSide = 'backhand';
        this.prepHoldUntil = now + 750;
      }
    } else if (now > this.prepHoldUntil && mag < 70) {
      this.prepSide = 'ready';
    }

    const triggerThresh = this.triggerThreshDps;
    const minSwingPeak = triggerThresh + 20;
    const reverseSweepMin = Math.round(triggerThresh * 0.62);

    if (this.state === 'cooldown') {
      // CRITICAL BIOMECHANICS FIX: If the player reverses from a fast backswing
      // into a real forward swing (works for BOTH gx-dominant and gz-dominant grips/slices!),
      // IMMEDIATELY break cooldown so we NEVER swallow a real swing!
      const sweepMag = Math.hypot(gx, gz);
      const dotSweep = gx * this.lastSwingGx + gz * this.lastSwingGz;
      const reversedDirection =
        (this.lastSwingGx !== 0 || this.lastSwingGz !== 0) &&
        dotSweep < 0 &&
        sweepMag >= reverseSweepMin &&
        mag >= triggerThresh;
      if (reversedDirection) {
        this.state = 'tracking_peak';
        this.peakMag = mag;
        this.peakTimeMs = now;
        this.peakGx = gx;
        this.peakGz = gz;
        return null;
      }
      if (mag >= triggerThresh && now < this.cooldownUntilMs) {
        this.onDiagnostic?.({ event: 'swing_blocked_cooldown', mag: Math.round(mag), gx: Math.round(gx), gz: Math.round(gz), remainingMs: Math.round(this.cooldownUntilMs - now) });
      }
      if (now >= this.cooldownUntilMs && mag < 280) {
        this.state = 'idle';
      }
      return null;
    }

    if (this.state === 'idle') {
      if (mag >= triggerThresh) {
        this.state = 'tracking_peak';
        this.peakMag = mag;
        this.peakTimeMs = now;
        this.peakGx = gx;
        this.peakGz = gz;
        this.subPeakMag = 0;
      } else if (mag >= 220) {
        if (mag > this.subPeakMag) {
          this.subPeakMag = mag;
          this.subPeakGx = gx;
        }
      } else if (this.subPeakMag >= 240 && mag < 120) {
        this.onDiagnostic?.({
          event: 'sub_threshold_peak',
          peakMag: Math.round(this.subPeakMag),
          peakGx: Math.round(this.subPeakGx),
          threshold: triggerThresh,
        });
        this.subPeakMag = 0;
      }
      return null;
    }

    if (this.state === 'tracking_peak') {
      if (mag > this.peakMag) {
        this.peakMag = mag;
        this.peakTimeMs = now;
        this.peakGx = gx;
        this.peakGz = gz;
      }
      // Fast causal post-peak confirm (matches exported [-200ms, +60ms] causal templates!)
      const postWaitMs = (this.model?.postWindowSec ?? 0.06) * 1000;
      if (now - this.peakTimeMs >= postWaitMs || (now - this.peakTimeMs >= 40 && mag < this.peakMag * 0.5)) {
        // ARM-ROLL GUARD (Grip-Rotation & Slice Invariant!):
        // Sweeping the racket head across the ball lives in the (Gx, Gz) plane (Gx for standard grip,
        // Gz for BH_SLICE / continental / sideways-rotated grip), whereas pure handle-twist is Gy.
        // Checking hypot(Gx, Gz) instead of |Gx| alone fixes dropped BH_SLICE & rotated-grip swings!
        const sweepMag = Math.hypot(this.peakGx, this.peakGz);
        const minSweep = Math.round(triggerThresh * 0.52);
        const hasSweepComponent = sweepMag >= minSweep && sweepMag >= this.peakMag * 0.42;
        const result = (this.peakMag >= minSwingPeak && hasSweepComponent) ? this.classifyWindow() : null;
        if (!result) {
          this.onDiagnostic?.({
            event: hasSweepComponent ? 'peak_below_min' : 'lift_only_ignored',
            peakMag: Math.round(this.peakMag),
            peakGx: Math.round(this.peakGx),
            peakGz: Math.round(this.peakGz),
            minSwingPeak,
          });
          // Do NOT enter cooldown on a rejected/weak arm-lift or backswing peak!
          this.state = 'idle';
          this.peakMag = 0;
          return null;
        }
        this.lastSwingGx = this.peakGx;
        this.lastSwingGz = this.peakGz;
        this.state = 'cooldown';
        this.cooldownUntilMs = now + 220;
        this.peakMag = 0;
        this.prepSide = 'ready';
        return result;
      }
    }

    return null;
  }

  classifyWindow() {
    const winLen = this.model?.windowLen ?? 28;
    const preMs = (this.model?.preWindowSec ?? this.model?.halfWindowSec ?? 0.20) * 1000;
    const postMs = (this.model?.postWindowSec ?? this.model?.halfWindowSec ?? 0.06) * 1000;
    const t0 = this.peakTimeMs;

    // Extract causal window [-preMs, +postMs] around peak matching exported templates!
    const slice = this.buffer.filter((s) => s.t >= t0 - preMs && s.t <= t0 + postMs);
    const src = slice.length >= 10 ? slice : this.buffer.slice(-Math.min(30, this.buffer.length));
    const n = src.length;

    let meanAx = 0, meanAy = 0, meanAz = 0;
    for (let i = 0; i < n; i++) {
      meanAx += src[i].ax; meanAy += src[i].ay; meanAz += src[i].az;
    }
    meanAx /= n; meanAy /= n; meanAz /= n;

    // Resample to fixed 36 x 6 scaled trajectory matching export_realtime_model.py
    const seq = new Array(winLen);
    for (let k = 0; k < winLen; k++) {
      const f = (k / (winLen - 1)) * (n - 1);
      const i0 = Math.floor(f);
      const i1 = Math.min(n - 1, i0 + 1);
      const u = f - i0;
      const s0 = src[i0], s1 = src[i1];
      seq[k] = [
        ((s0.ax + (s1.ax - s0.ax) * u) - meanAx) * 1.4,
        ((s0.ay + (s1.ay - s0.ay) * u) - meanAy) * 1.4,
        ((s0.az + (s1.az - s0.az) * u) - meanAz) * 1.4,
        (s0.gx + (s1.gx - s0.gx) * u) / 250.0,
        (s0.gy + (s1.gy - s0.gy) * u) / 250.0,
        (s0.gz + (s1.gz - s0.gz) * u) / 250.0,
      ];
    }

    let bestLabel = this.peakGx >= 0 ? 'FH_CROSS' : 'BH_CROSS';
    let confidence = 0.85;

    if (this.model && this.model.templates?.length) {
      const band = this.model.dtwBand ?? 5;
      // Enforce FH/BH sign guard ONLY when Gx is a strong horizontal sweep component;
      // for Gz-dominant strokes (like BH_SLICE or rotated grips), let 6-axis DTW across all templates decide!
      const enforceSignGuard = Math.abs(this.peakGx) >= this.peakMag * 0.35;
      const isForehandSign = this.peakGx >= 0;
      const scored = [];
      for (const tpl of this.model.templates) {
        if (enforceSignGuard) {
          const tplFH = !tpl.label.startsWith('BH_');
          if (tplFH !== isForehandSign) continue;
        }
        const d = bandedDTW(seq, tpl.seq, band);
        scored.push({ label: tpl.label, d });
      }
      scored.sort((a, b) => a.d - b.d);
      const topK = scored.slice(0, 3);
      const votes = {};
      let totalW = 0;
      for (const item of topK) {
        const w = 1 / (item.d + 0.05);
        votes[item.label] = (votes[item.label] || 0) + w;
        totalW += w;
      }
      let topW = 0;
      for (const [lbl, w] of Object.entries(votes)) {
        if (w > topW) {
          topW = w;
          bestLabel = lbl;
        }
      }
      confidence = Math.min(0.99, topW / Math.max(1e-6, totalW));
    }

    const meta = STROKE_META[bestLabel] || STROKE_META.FH_CROSS;
    // Continuous physical power mapped smoothly from user's chosen threshold up to full-power swing
    const powerFloor = Math.max(180, this.triggerThreshDps - 60);
    const powerSpan = Math.max(520, 1430 - powerFloor);
    const power01 = Math.max(0.28, Math.min(1.0, (this.peakMag - powerFloor) / powerSpan));
    const speedKmh = Math.round(72 + power01 * 76 + (bestLabel === 'SMASH' ? 14 : 0));

    return {
      label: bestLabel,
      side: meta.side,
      style: meta.style,
      spin: meta.spin,
      baseAim: meta.aim,
      badge: meta.label,
      zh: meta.zh,
      color: meta.color,
      power: power01,
      speedKmh,
      peakGyro: Math.round(this.peakMag),
      confidence: Number(confidence.toFixed(2)),
      timestamp: this.peakTimeMs,
    };
  }
}
