// Unified Production Motion Control v2 Engine (shared/motion-v2.js)
// - Powered by the trained 34-dim 3-Seed Residual-MLP Ensemble (../motion-test/model.json)
// - Multi-player ready: instantiate one MotionV2Channel per StickS3 role (p1 / p2 / leftHand / rightHand)
// - Includes TimedAngleChallenge: "rotate to target angle within time limit and hold to lock!"

import { extractWindowFeatures, predictModel, CLASS_ZH } from '../motion-test/features.js';

export const CONTROL_MODE_KEY = 'voicestick_control_mode_v1'; // 'v2' | 'legacy'
export const PLAYER_MODE_KEY = 'voicestick_player_mode_v1';   // '1p' | '2p'

export function loadControlMode() {
  try {
    const v = localStorage.getItem(CONTROL_MODE_KEY);
    if (v === 'v2' || v === 'legacy') return v;
  } catch {}
  return 'v2';
}

export function saveControlMode(mode) {
  try { localStorage.setItem(CONTROL_MODE_KEY, mode === 'legacy' ? 'legacy' : 'v2'); } catch {}
}

let _sharedModelPromise = null;
let _sharedModel = null;

export function ensureMotionV2Model() {
  if (_sharedModel) return Promise.resolve(_sharedModel);
  if (!_sharedModelPromise) {
    const url = new URL('../motion-test/model.json', import.meta.url).href;
    _sharedModelPromise = fetch(url, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (m && (m.W1 || m.members)) _sharedModel = m;
        return _sharedModel;
      })
      .catch(() => null);
  }
  return _sharedModelPromise;
}

/**
 * Per-Stick 100Hz MotionV2 processor (Layer A continuous gravity + Layer B v8.1-ResMLP-Ens3 discrete & continuous actions).
 */
export class MotionV2Channel {
  constructor(role = 'racket') {
    this.role = role;
    ensureMotionV2Model();
    this.reset();
  }

  reset() {
    this.prevALin = 0;
    this.rollDeg = 0;
    this.pitchDeg = 0;
    this.flipInverted = false;
    this.flipDebounce = 0;
    this.flipCount = 0;
    this.stillSec = 0;
    this.isStill = false;

    // Continuous twist / crank / shake / freefall
    this.twistDeg = 0;
    this.twistRate = 0;
    this.twistActiveMs = 0;
    this.crankEnv = 0;
    this.crankSustainedMs = 0;
    this.crankAngleDeg = 0;
    this.crankRpm = 0;
    this.crankDir = 0;
    this.cohBuf = [];

    this.hpDom = 0;
    this.shakeSign = 0;
    this.shakeCrossings = [];
    this.gyroSign = 0;
    this.gyroCrossings = [];
    this.shakeRms = 0;
    this.shakeHoldUntil = 0;
    this.shakePct = 0;

    this.fallMs = 0;
    this.fallArmed = true;
    this.minAMag = 1.0;

    // Discrete peak-tracking MLP window
    this.winActive = false;
    this.winArmed = true;
    this.winCalmMs = 0;
    this.winStartMs = 0;
    this.winCooldown = 0;
    this.winPeakScore = 0;
    this.winPeakIdx = 0;
    this.winPeakTimeMs = 0;
    this.winFrames = [];

    this.lastTapMs = 0;
    this.beatTimes = [];
    this.bpm = 0;

    this.lastEvent = null;
    this.lastEventAt = 0;
    this.omegaHoriz = 0;
    this.omegaVert = 0;
    this.aLin = 0;
    this.jerk = 0;
    this.hz = 100;
    this._hzCount = 0;
    this._hzTimer = performance.now();
  }

  zeroTwist() {
    this.twistDeg = 0;
  }

  /**
   * Push one SixAxisTracker frame. Returns a discrete event object if one settled on this frame, else null.
   */
  update(tr, now = performance.now()) {
    const dt = Math.max(0.002, Math.min(0.05, tr.lastDt || 0.01));
    this._hzCount++;
    if (now - this._hzTimer >= 500) {
      this.hz = Math.round((this._hzCount * 1000) / (now - this._hzTimer));
      this._hzCount = 0;
      this._hzTimer = now;
    }

    const [gx, gy, gz] = tr.gyro || [0, 0, 0];
    const gMag = tr.gyroMag || Math.hypot(gx, gy, gz);
    const [ax, ay, az] = tr.accel || [0, 1, 0];
    const aMag = tr.accelMag || Math.hypot(ax, ay, az);
    const [gex, gey, gez] = tr.gEst || [0, 1, 0];
    const lax = ax - gex, lay = ay - gey, laz = az - gez;
    const aLin = Math.hypot(lax, lay, laz);
    const dtHw = this.hz > 40 ? Math.max(0.006, Math.min(0.02, 1 / this.hz)) : 0.01;
    const jerk = (aLin - this.prevALin) / dtHw;
    this.prevALin = aLin;
    this.aLin = aLin;
    this.jerk = jerk;

    // Layer A: zero-drift continuous gravity angles
    const roll = Math.atan2(gex, Math.hypot(gey, gez)) * (180 / Math.PI);
    const pitch = Math.atan2(gez, Math.hypot(gex, gey)) * (180 / Math.PI);
    this.rollDeg += (roll - this.rollDeg) * Math.min(1, dt * 14);
    this.pitchDeg += (pitch - this.pitchDeg) * Math.min(1, dt * 14);

    const invNow = gey < -0.52 || gez < -0.78;
    if (invNow !== this.flipInverted && now > this.flipDebounce) {
      this.flipInverted = invNow;
      this.flipDebounce = now + 450;
      this.flipCount++;
    }

    const stillNow = gMag < 12 && Math.abs(aMag - 1) < 0.08;
    this.isStill = stillNow;
    this.stillSec = stillNow ? this.stillSec + dt : 0;

    // World-gravity orthogonal angular velocities
    const omegaHoriz = gx * gex + gy * gey + gz * gez + 0.45 * Math.max(0, Math.min(1, gey)) * gz;
    let rx = 1 - gex * gex, ry = -gex * gey, rz = -gex * gez;
    let rLen = Math.hypot(rx, ry, rz);
    if (rLen < 0.25) { rx = -gey; ry = gex; rz = 0; rLen = Math.hypot(rx, ry, rz) || 1; }
    const omegaVert = (gx * rx + gy * ry + gz * rz) / rLen;
    this.omegaHoriz = omegaHoriz;
    this.omegaVert = omegaVert;

    // Sustained twist / shake / crank tracking
    const domLin = Math.abs(lay) >= Math.abs(laz) ? lay : laz;
    this.hpDom = this.hpDom * 0.65 + domLin * 0.35;
    if (this.hpDom > 0.38 && this.shakeSign <= 0) { this.shakeSign = 1; this.shakeCrossings.push(now); }
    else if (this.hpDom < -0.38 && this.shakeSign >= 0) { this.shakeSign = -1; this.shakeCrossings.push(now); }
    while (this.shakeCrossings.length && now - this.shakeCrossings[0] > 480) this.shakeCrossings.shift();
    this.shakeRms += (aLin - this.shakeRms) * (1 - Math.exp(-dt / 0.14));

    const domOmega = Math.abs(omegaVert) >= Math.abs(omegaHoriz) ? omegaVert : omegaHoriz;
    if (domOmega > 150 && this.gyroSign <= 0) { this.gyroSign = 1; this.gyroCrossings.push(now); }
    else if (domOmega < -150 && this.gyroSign >= 0) { this.gyroSign = -1; this.gyroCrossings.push(now); }
    while (this.gyroCrossings.length && now - this.gyroCrossings[0] > 520) this.gyroCrossings.shift();

    this.crankEnv += (gMag - this.crankEnv) * (1 - Math.exp(-dt / 0.06));
    const latGyro = Math.hypot(gx, gz);
    const isPureTwist = Math.abs(gy) > 75 && Math.abs(gy) > latGyro * 1.40 && aLin < 0.52;
    if (isPureTwist) {
      this.twistDeg = Math.max(-270, Math.min(270, this.twistDeg - gy * dt));
      this.twistRate = -gy;
      this.twistActiveMs += dt * 1000;
    } else {
      this.twistRate = 0;
      this.twistActiveMs = 0;
    }

    this.cohBuf.push([gx, gy, gz, gMag]);
    if (this.cohBuf.length > 32) this.cohBuf.shift();
    let sx = 0, sy = 0, sz = 0, sm = 0;
    for (let i = 0; i < this.cohBuf.length; i++) {
      sx += this.cohBuf[i][0]; sy += this.cohBuf[i][1]; sz += this.cohBuf[i][2]; sm += this.cohBuf[i][3];
    }
    const coherence = sm > 300 ? Math.hypot(sx, sy, sz) / sm : 0;

    if (gMag < 75 || coherence < 0.46) {
      this.crankSustainedMs = 0;
      this.crankRpm = 0;
    } else if (this.crankEnv > 130 && !isPureTwist && this.gyroCrossings.length < 3) {
      this.crankSustainedMs = Math.min(600, this.crankSustainedMs + dt * 1000);
    } else {
      this.crankSustainedMs = Math.max(0, this.crankSustainedMs - dt * 2400);
    }

    const shakeCond = (this.shakeCrossings.length >= 3 || this.gyroCrossings.length >= 3) && this.shakeRms > 0.56 && coherence < 0.48;
    if (shakeCond) this.shakeHoldUntil = now + 350;
    const isShaking = shakeCond || (now < this.shakeHoldUntil && this.shakeRms > 0.35);
    this.shakePct = isShaking ? Math.min(100, Math.round((this.shakeRms / 1.4) * 100)) : 0;

    if (this.crankSustainedMs >= 400 && coherence >= 0.50 && !isShaking) {
      this.crankAngleDeg += this.crankEnv * dt;
      this.crankRpm = Math.round((this.crankEnv / 360) * 60);
      const omegaG = gx * gex + gy * gey + gz * gez;
      if (Math.abs(omegaG) > 35) this.crankDir = omegaG > 0 ? -1 : 1;
    } else {
      this.crankRpm = 0;
    }

    // Valley re-arm
    if (gMag < 165) {
      this.winCalmMs += dt * 1000;
      if (this.winCalmMs >= 35) this.winArmed = true;
    } else {
      this.winCalmMs = 0;
    }

    // Attach snapshot onto tracker for easy consumption by ANY game
    tr.v2 = {
      rollDeg: this.rollDeg,
      pitchDeg: this.pitchDeg,
      twistDeg: this.twistDeg,
      twistRate: this.twistRate,
      flipInverted: this.flipInverted,
      isStill: this.isStill,
      stillSec: this.stillSec,
      omegaHoriz,
      omegaVert,
      aLin,
      jerk,
      crankRpm: this.crankRpm,
      crankDir: this.crankDir,
      crankTurns: this.crankAngleDeg / 360,
      shakePct: this.shakePct,
      isShaking,
      bpm: this.bpm,
      lastEvent: this.lastEvent,
      lastEventAt: this.lastEventAt,
    };

    // Priority 1: Freefall
    if (aMag < 0.28) {
      this.fallMs += dt * 1000;
      if (aMag < this.minAMag) this.minAMag = aMag;
      if (this.fallMs >= 100 && this.fallArmed) {
        this.fallArmed = false;
        this.winActive = false;
        this.winCooldown = now + 260;
        const evt = { type: 'freefall', zh: '失重抛接', confidence: 0.99, peakG: gMag, aLin, role: this.role, at: now };
        this.lastEvent = evt; this.lastEventAt = now;
        return evt;
      }
    } else {
      this.fallMs = 0;
      if (aMag > 0.78) { this.fallArmed = true; this.minAMag = aMag; }
    }

    if (isShaking || this.crankRpm > 0) {
      this.winActive = false;
      this.winArmed = false;
      this.winCooldown = Math.max(this.winCooldown, now + 220);
      return null;
    }

    // Priority 2: Peak-tracking v8.1-ResMLP-Ens3 discrete gesture window
    const triggerGesture = (gMag > 215) || (Math.abs(laz) > 0.50 && aLin > 0.50) || (aLin > 0.52 && jerk > 10) || (jerk > 20 && aLin > 0.25);
    if (!this.winActive && this.winArmed && now > this.winCooldown && triggerGesture && _sharedModel) {
      this.winActive = true;
      this.winArmed = false;
      this.winStartMs = now;
      this.winPeakScore = gMag + aLin * 220;
      this.winPeakIdx = 0;
      this.winPeakTimeMs = now;
      this.winFrames = [{ gx, gy, gz, gMag, lax, lay, laz, aLin, aMag, jerk, oh: omegaHoriz, ov: omegaVert, dt: dtHw }];
      return null;
    }

    if (this.winActive) {
      const idx = this.winFrames.length;
      this.winFrames.push({ gx, gy, gz, gMag, lax, lay, laz, aLin, aMag, jerk, oh: omegaHoriz, ov: omegaVert, dt: dtHw });
      const score = gMag + aLin * 220;
      if (score >= this.winPeakScore * 0.94) {
        if (score > this.winPeakScore) {
          this.winPeakScore = score;
          this.winPeakIdx = idx;
        }
        this.winPeakTimeMs = now;
      }

      const sincePeak = now - this.winPeakTimeMs;
      const totalDur = now - this.winStartMs;
      if ((sincePeak >= 50 && this.winFrames.length >= 6) || totalDur >= 240 || this.winFrames.length >= 26) {
        this.winActive = false;
        this.winCooldown = now + 185;
        const start = Math.max(0, Math.min(Math.max(0, this.winFrames.length - 12), this.winPeakIdx - 6));
        const core = this.winFrames.slice(start, start + 12);
        const feat = extractWindowFeatures(core);
        const pred = predictModel(_sharedModel, feat);

        if (pred.label === 'idle_noise' || pred.confidence < 0.50) return null;

        let type = pred.label;
        let zh = CLASS_ZH[type] || type;
        if (type === 'tap') {
          const isDouble = now - this.lastTapMs >= 130 && now - this.lastTapMs <= 480;
          this.lastTapMs = now;
          this.winCooldown = now + 90;
          this.winArmed = true;
          if (isDouble) { type = 'double_tap'; zh = '双击敲击'; }
        } else if (type === 'beat') {
          this.beatTimes.push(now);
          if (this.beatTimes.length > 6) this.beatTimes.shift();
          const ivs = [];
          for (let i = 1; i < this.beatTimes.length; i++) {
            const d = this.beatTimes[i] - this.beatTimes[i - 1];
            if (d >= 230 && d <= 1350) ivs.push(d);
          }
          if (ivs.length >= 2) {
            const last2 = ivs.slice(-2);
            const mean = (last2[0] + last2[1]) * 0.5;
            if (Math.abs(last2[0] - last2[1]) / mean < 0.34) this.bpm = Math.round(60000 / mean);
          }
        }

        const evt = {
          type,
          zh,
          confidence: pred.confidence,
          peakG: feat[0],
          sumH: feat[4],
          sumV: feat[5],
          peakALin: feat[9],
          peakLaz: feat[11],
          peakJerk: feat[14],
          role: this.role,
          at: now,
        };
        this.lastEvent = evt;
        this.lastEventAt = now;
        tr.v2.lastEvent = evt;
        tr.v2.lastEventAt = now;
        return evt;
      }
    }
    return null;
  }
}

/**
 * Reusable "Timed Target-Angle Lock" Mechanic (限时转到指定角度并稳住锁定):
 * Supports axis = 'roll' (左右倾角) | 'pitch' (前后俯仰) | 'twist' (纵轴拧旋钮).
 */
export class TimedAngleChallenge {
  constructor({
    axis = 'roll',
    targetDeg = 45,
    toleranceDeg = 12,
    timeLimitSec = 3.5,
    holdSec = 0.40,
  } = {}) {
    this.axis = axis;
    this.targetDeg = targetDeg;
    this.toleranceDeg = toleranceDeg;
    this.timeLimitSec = timeLimitSec;
    this.holdSec = holdSec;
    this.elapsedSec = 0;
    this.holdElapsed = 0;
    this.currentDeg = 0;
    this.status = 'active'; // 'active' | 'locked' | 'timeout'
  }

  static randomRound(difficulty = 1) {
    const axes = ['roll', 'pitch', 'twist'];
    const axis = axes[Math.floor(Math.random() * axes.length)];
    let targetDeg = 40;
    if (axis === 'roll') {
      const choices = [-55, -40, -28, 28, 40, 55];
      targetDeg = choices[Math.floor(Math.random() * choices.length)];
    } else if (axis === 'pitch') {
      const choices = [-42, -28, 25, 40];
      targetDeg = choices[Math.floor(Math.random() * choices.length)];
    } else {
      const choices = [-110, -75, -45, 45, 75, 110];
      targetDeg = choices[Math.floor(Math.random() * choices.length)];
    }
    const tol = Math.max(8, Math.round(14 - difficulty * 1.1));
    const timeLim = Math.max(1.8, +(4.0 - difficulty * 0.25).toFixed(2));
    const hold = Math.max(0.28, +(0.45 - difficulty * 0.02).toFixed(2));
    return new TimedAngleChallenge({ axis, targetDeg, toleranceDeg: tol, timeLimitSec: timeLim, holdSec: hold });
  }

  getLabel() {
    const sign = this.targetDeg > 0 ? '+' : '';
    if (this.axis === 'roll') return `${this.targetDeg > 0 ? '右倾' : '左倾'} ${sign}${this.targetDeg}°`;
    if (this.axis === 'pitch') return `${this.targetDeg > 0 ? '后仰' : '前俯'} ${sign}${this.targetDeg}°`;
    return `${this.targetDeg > 0 ? '顺时针拧' : '逆时针拧'} ${sign}${this.targetDeg}°`;
  }

  /**
   * Advance challenge with current angle (from MotionV2Channel or fallback keyboard angle).
   */
  step(currentDeg, dt) {
    if (this.status !== 'active') return this.status;
    this.currentDeg = currentDeg;
    this.elapsedSec += dt;

    const err = Math.abs(currentDeg - this.targetDeg);
    const inZone = err <= this.toleranceDeg;
    if (inZone) {
      this.holdElapsed += dt;
      if (this.holdElapsed >= this.holdSec) {
        this.status = 'locked';
        return this.status;
      }
    } else {
      this.holdElapsed = Math.max(0, this.holdElapsed - dt * 1.8);
    }

    if (this.elapsedSec >= this.timeLimitSec) {
      this.status = 'timeout';
    }
    return this.status;
  }

  get progress() {
    return Math.max(0, Math.min(1, this.holdElapsed / this.holdSec));
  }

  get timeRemaining() {
    return Math.max(0, this.timeLimitSec - this.elapsedSec);
  }
}
