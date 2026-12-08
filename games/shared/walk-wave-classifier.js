// VoiceStick 100 Hz Single-Device Walk vs Wave/Swing Real-Time Classifier
// Zero extra hardware: runs pure 6-axis BMI270 IMU DSP (< 0.4 ms/sample in browser).
//
// Key physical features separated at 100 Hz:
// 1. World-frame gravity decoupling via yaw-free Mahony tilt quaternion -> aVert (along gravity) & aHoriz
// 2. Gyro-to-Vertical-Accel Ratio (GVAR = RMS(|omega|) / (RMS(aVert) + 0.04))
// 3. 2:1 Gait-ArmSwing Harmonic Lock (f_step ~= 2 * f_gyro for natural arm-swing walking)
// 4. 8-28 Hz Heel-Strike vertical jerk spikes with low concurrent gyro (bone-conducted impact)
// 5. Fast causal L1 swing detector (< 50 ms) + 0.55 s walk holdover during simultaneous walk+swing
// 6. Split-step (light hop) detector for tennis footwork acceleration

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function normalizeQuat(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  q[0] /= n; q[1] /= n; q[2] /= n; q[3] /= n;
  return q;
}

function mulQuat(a, b, out = [0, 0, 0, 1]) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

function conjQuat(q, out = [0, 0, 0, 1]) {
  out[0] = -q[0]; out[1] = -q[1]; out[2] = -q[2]; out[3] = q[3];
  return out;
}

function rotateVecByQuat(v, q) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = v[0], vy = v[1], vz = v[2];
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

function quatFromUnitVectors(u, v) {
  let r = u[0] * v[0] + u[1] * v[1] + u[2] * v[2] + 1;
  let q;
  if (r < 1e-6) {
    r = 0;
    if (Math.abs(u[0]) > Math.abs(u[2])) {
      q = [-u[1], u[0], 0, 0];
    } else {
      q = [0, -u[2], u[1], 0];
    }
  } else {
    q = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
      r,
    ];
  }
  return normalizeQuat(q);
}

// StickS3 board frame -> Racket/Handheld standard frame (mirrors tennis/src/imu.js)
// Upright StickS3 (USB-C down, screen facing user) => accel = [0, +1, 0]
export function boardToHandheld(v) {
  return [v[1], -v[0], v[2]];
}

export class WalkWaveClassifier {
  constructor(options = {}) {
    this.swingThresholdDps = options.swingThresholdDps ?? 380;
    this.waveRmsThresholdDps = options.waveRmsThresholdDps ?? 165;
    this.minStepPeakG = options.minStepPeakG ?? 0.13;
    this.holdoverMs = options.holdoverMs ?? 550;
    this.windowSize = 110; // ~1.1 s at 100 Hz
    this.reset();
  }

  reset() {
    this.orientation = [0, 0, 0, 1];
    this.tiltQuat = [0, 0, 0, 1];
    this.gripQuat = [0, 0, 0, 1]; // Fallback 2-DoF quat
    this.gripMatrix = null;       // Optional full 3-DoF SO(3) TRIAD matrix [9 floats]
    this.lastRawGUnit = [0, 1, 0];
    this.gyroBias = [0, 0, 0];
    this.quietTime = 0;
    this.hasInitGravity = false;
    this.calibrated = false;
    this.prevDeviceMs = null;
    this._tryLoadSavedMatrix();

    this.ring = [];
    this.hpPrevX = 0;
    this.hpPrevY = 0;
    this.lpStepY = 0;
    this.prevAVert = 0;
    this.prevStepFilt = 0;
    this.prevStepSlope = 0;

    this.stepTimestamps = [];
    this.lastStepMs = -1e9;
    this.lastSplitStepMs = -1e9;
    this.splitPeakMs = -1e9;
    this.splitPeakVal = 0;

    // L1 swing tracking
    this.swingState = 'idle'; // 'idle' | 'peak' | 'cooldown'
    this.swingPeakMag = 0;
    this.swingPeakMs = 0;
    this.swingPeakGyro = [0, 0, 0];
    this.swingCooldownUntil = 0;

    // Walk holdover across simultaneous swing
    this.walkHoldoverUntil = 0;
    this.wasWalkingRecently = false;
    this.smoothIntensity = 0;
    this.smoothCadence = 0;
    this.totalSteps = 0;
    this.totalSwings = 0;
    this.totalWaves = 0;
    this.sampleCount = 0;
    this.lastAnalysis = null;
  }

  recenterYaw() {
    this.orientation = [...this.tiltQuat];
  }

  _tryLoadSavedMatrix() {
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem('voicestick_so3_grip_v2');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.matrix) && parsed.matrix.length === 9) {
        this.gripMatrix = parsed.matrix;
        this.calibrated = true;
      }
    } catch {}
  }

  setGripMatrix(matrix) {
    if (!Array.isArray(matrix) || matrix.length !== 9) return;
    this.gripMatrix = [...matrix];
    this.orientation = [0, 0, 0, 1];
    this.tiltQuat = [0, 0, 0, 1];
    this.calibrated = true;
  }

  /**
   * Calibrate arbitrary comfortable grip orientation -> logical neutral (roll=0, pitch=0, upright=1).
   * World vertical linear acceleration aVert still tracks true physical gravity cleanly!
   */
  calibrateGrip() {
    const g = this.lastRawGUnit;
    const len = Math.hypot(g[0], g[1], g[2]) || 1;
    const u = [g[0] / len, g[1] / len, g[2] / len];
    this.gripMatrix = null;
    this.gripQuat = quatFromUnitVectors(u, [0, 1, 0]);
    this.orientation = [0, 0, 0, 1];
    this.tiltQuat = [0, 0, 0, 1];
    this.calibrated = true;
    return this.gripQuat;
  }

  clearGripCalibration() {
    this.gripMatrix = null;
    this.gripQuat = [0, 0, 0, 1];
    this.calibrated = false;
  }

  /**
   * Feed one 100 Hz sample: { accel: [ax,ay,az], gyro: [gx,gy,gz], deviceMs, hostMs }
   * Returns a rich real-time classification snapshot.
   */
  push(sample) {
    const now = sample.hostMs ?? performance.now();
    const rawAcc = boardToHandheld(sample.accel);
    const rawGyro = boardToHandheld(sample.gyro);
    const rawLen = Math.hypot(rawAcc[0], rawAcc[1], rawAcc[2]) || 1;
    if (Math.abs(rawLen - 1) < 0.35) {
      const k = 0.25;
      this.lastRawGUnit[0] = this.lastRawGUnit[0] * (1 - k) + (rawAcc[0] / rawLen) * k;
      this.lastRawGUnit[1] = this.lastRawGUnit[1] * (1 - k) + (rawAcc[1] / rawLen) * k;
      this.lastRawGUnit[2] = this.lastRawGUnit[2] * (1 - k) + (rawAcc[2] / rawLen) * k;
    }
    const applyM = (R, v) => [
      R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
      R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
      R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
    ];
    const acc = !this.calibrated ? rawAcc : this.gripMatrix ? applyM(this.gripMatrix, rawAcc) : rotateVecByQuat(rawAcc, this.gripQuat);
    const gyroRaw = !this.calibrated ? rawGyro : this.gripMatrix ? applyM(this.gripMatrix, rawGyro) : rotateVecByQuat(rawGyro, this.gripQuat);

    let dt = 0.01;
    if (this.prevDeviceMs !== null && sample.deviceMs != null) {
      const elapsed = (sample.deviceMs - this.prevDeviceMs) >>> 0;
      if (elapsed > 0 && elapsed < 180) {
        dt = elapsed / 1000;
      } else if (elapsed === 0 || elapsed >= 0x80000000) {
        return this.lastAnalysis;
      }
    }
    this.prevDeviceMs = sample.deviceMs ?? Math.round(now);

    const gLen = Math.hypot(acc[0], acc[1], acc[2]) || 1;
    const gRawMag = Math.hypot(gyroRaw[0], gyroRaw[1], gyroRaw[2]);
    const atRest = Math.abs(gLen - 1) < 0.055 && gRawMag < 2.5;
    const clipped = Math.abs(acc[0]) > 3.85 || Math.abs(acc[1]) > 3.85 || Math.abs(acc[2]) > 3.85;

    // Initial gravity snap
    if (!this.hasInitGravity && gLen > 0.6) {
      const m = [acc[0] / gLen, acc[1] / gLen, acc[2] / gLen];
      this.orientation = quatFromUnitVectors(m, [0, 1, 0]);
      this.tiltQuat = [...this.orientation];
      this.hasInitGravity = true;
    }

    // ZUPT bias adaptation
    this.quietTime = atRest ? this.quietTime + dt : 0;
    if (this.quietTime > 0.25) {
      const alpha = Math.min(1, dt * 1.2);
      this.gyroBias[0] += (gyroRaw[0] - this.gyroBias[0]) * alpha;
      this.gyroBias[1] += (gyroRaw[1] - this.gyroBias[1]) * alpha;
      this.gyroBias[2] += (gyroRaw[2] - this.gyroBias[2]) * alpha;
    }

    let gx = gyroRaw[0] - this.gyroBias[0];
    let gy = gyroRaw[1] - this.gyroBias[1];
    let gz = gyroRaw[2] - this.gyroBias[2];
    const gMag = Math.hypot(gx, gy, gz);
    if (atRest && gMag < 1.2) {
      gx = gy = gz = 0;
    }

    // Mahony 6-axis gravity fusion (anchors Roll/Pitch without fighting Yaw)
    let ox = gx * DEG2RAD;
    let oy = gy * DEG2RAD;
    let oz = gz * DEG2RAD;
    if (Math.abs(gLen - 1) < 0.22 && gMag < 160) {
      const invQ = conjQuat(this.orientation);
      const expected = rotateVecByQuat([0, 1, 0], invQ);
      const mx = acc[0] / gLen, my = acc[1] / gLen, mz = acc[2] / gLen;
      const gain = gMag < 25 ? 2.6 : 1.3;
      ox += (my * expected[2] - mz * expected[1]) * gain;
      oy += (mz * expected[0] - mx * expected[2]) * gain;
      oz += (mx * expected[1] - my * expected[0]) * gain;
    }
    const oSpeed = Math.hypot(ox, oy, oz);
    if (oSpeed > 1e-5) {
      const half = oSpeed * dt * 0.5;
      const s = Math.sin(half) / oSpeed;
      const stepQ = [ox * s, oy * s, oz * s, Math.cos(half)];
      this.orientation = normalizeQuat(mulQuat(this.orientation, stepQ));
    }

    // Extract yaw-free tilt quaternion + body-frame gravity vector
    const invQ = conjQuat(this.orientation);
    const gBody = rotateVecByQuat([0, 1, 0], invQ);
    const gbLen = Math.hypot(gBody[0], gBody[1], gBody[2]) || 1;
    gBody[0] /= gbLen; gBody[1] /= gbLen; gBody[2] /= gbLen;
    this.tiltQuat = quatFromUnitVectors(gBody, [0, 1, 0]);

    // World-frame linear acceleration (gravity removed, grip-orientation invariant!)
    const worldAcc = rotateVecByQuat(acc, this.tiltQuat);
    const aVert = worldAcc[1] - 1.0; // vertical g (+up, -down)
    const aHoriz = Math.hypot(worldAcc[0], worldAcc[2]);
    const aLinMag = Math.hypot(worldAcc[0], aVert, worldAcc[2]);

    // Tilt angles (100% yaw-drift-free!)
    // Upright: gBody = (0, +1, 0). Tilt top right -> gBody.x < 0 -> roll > 0
    const roll = Math.max(-1, Math.min(1, -gBody[0]));
    const pitch = Math.max(-1, Math.min(1, gBody[2]));
    const upright = gBody[1];

    // 1.2 - 3.8 Hz Bandpass filter on aVert for step rhythm extraction
    const hpAlpha = 0.95; // ~0.8 Hz HPF at 100 Hz
    const hpY = hpAlpha * (this.hpPrevY + aVert - this.hpPrevX);
    this.hpPrevX = aVert;
    this.hpPrevY = hpY;
    const lpAlpha = 0.20; // ~3.8 Hz LPF at 100 Hz
    this.lpStepY += lpAlpha * (hpY - this.lpStepY);
    const aVertStep = this.lpStepY;

    // 8-28 Hz Bone-conducted heel-strike vertical jerk (g/s)
    const rawJerkV = Math.abs((aVert - this.prevAVert) / Math.max(0.005, dt));
    this.prevAVert = aVert;
    // Isolated heel jerk: strong vertical shock while wrist gyro is moderate
    const isolatedHeelJerk = gMag < 290 ? rawJerkV : rawJerkV * Math.max(0, 1 - (gMag - 290) / 300);

    // Push to sliding 1.1s ring buffer
    this.ring.push({
      t: now, dt, aVert, aVertStep, aHoriz, aLinMag,
      gx, gy, gz, gMag, rawJerkV, isolatedHeelJerk,
      roll, pitch, upright, clipped,
    });
    if (this.ring.length > this.windowSize) this.ring.shift();
    this.sampleCount++;

    // ---------- L1 FAST CAUSAL SWING DETECTOR (< 50 ms) ----------
    let swingEvent = null;
    if (this.swingState === 'cooldown') {
      if (now >= this.swingCooldownUntil && gMag < 240) {
        this.swingState = 'idle';
      }
    } else if (this.swingState === 'idle') {
      if (gMag >= this.swingThresholdDps) {
        this.swingState = 'peak';
        this.swingPeakMag = gMag;
        this.swingPeakMs = now;
        this.swingPeakGyro = [gx, gy, gz];
      }
    } else if (this.swingState === 'peak') {
      if (gMag > this.swingPeakMag) {
        this.swingPeakMag = gMag;
        this.swingPeakMs = now;
        this.swingPeakGyro = [gx, gy, gz];
      }
      if (now - this.swingPeakMs >= 50 || (now - this.swingPeakMs >= 35 && gMag < this.swingPeakMag * 0.55)) {
        // Compute angular displacement over the last 160 ms to reject brief floor-impact spikes
        const angDispDeg = this._recentAngularDisplacement(now, 160);
        if (angDispDeg >= 34 && this.swingPeakMag >= this.swingThresholdDps) {
          this.totalSwings++;
          const [pgx, pgy, pgz] = this.swingPeakGyro;
          swingEvent = {
            peakGyro: Math.round(this.swingPeakMag),
            angDispDeg: Math.round(angDispDeg),
            power: Math.max(0.2, Math.min(1, (this.swingPeakMag - 300) / 950)),
            direction: Math.abs(pgx) >= Math.abs(pgy)
              ? (pgx >= 0 ? 'forehand' : 'backhand')
              : (pgy >= 0 ? 'up_slash' : 'down_slash'),
            gyro: [pgx, pgy, pgz],
            timestamp: this.swingPeakMs,
          };
          if (this.wasWalkingRecently) {
            this.walkHoldoverUntil = now + this.holdoverMs;
          }
          this.swingState = 'cooldown';
          this.swingCooldownUntil = now + 240;
        } else {
          this.swingState = 'idle';
        }
        this.swingPeakMag = 0;
      }
    }

    // ---------- STEP PEAK & SPLIT-STEP DETECTION ----------
    const stepSlope = aVertStep - this.prevStepFilt;
    let stepEvent = false;
    // Detect local positive crest on bandpass-filtered vertical acceleration
    if (
      this.prevStepSlope > 0 &&
      stepSlope <= 0 &&
      this.prevStepFilt >= this.minStepPeakG &&
      now - this.lastStepMs >= 260 &&
      gMag < 390 &&
      !clipped
    ) {
      stepEvent = true;
      this.lastStepMs = now;
      this.stepTimestamps.push(now);
      while (this.stepTimestamps.length && now - this.stepTimestamps[0] > 1800) {
        this.stepTimestamps.shift();
      }
    }
    this.prevStepFilt = aVertStep;
    this.prevStepSlope = stepSlope;

    // Split-step (light athletic two-foot hop before ball contact):
    // crisp vertical impulse > 0.38g followed by landing trough < -0.22g while wrist stays steady
    let splitStepEvent = false;
    if (aVert > 0.36 && gMag < 240 && upright > 0.35 && now - this.lastSplitStepMs > 850) {
      this.splitPeakMs = now;
      this.splitPeakVal = Math.max(this.splitPeakVal, aVert);
    }
    if (
      this.splitPeakVal > 0.36 &&
      now - this.splitPeakMs > 40 &&
      now - this.splitPeakMs < 240 &&
      aVert < -0.20 &&
      gMag < 250
    ) {
      splitStepEvent = true;
      this.lastSplitStepMs = now;
      this.splitPeakVal = 0;
    } else if (now - this.splitPeakMs >= 260) {
      this.splitPeakVal = 0;
    }

    // ---------- L2 WINDOW FEATURES (every 2 samples = 50 Hz cadence) ----------
    if (!this.lastAnalysis || this.sampleCount % 2 === 0 || swingEvent || stepEvent || splitStepEvent) {
      this.lastAnalysis = this._analyzeWindow(now, {
        aVert, aVertStep, aHoriz, gMag, rawJerkV, isolatedHeelJerk,
        roll, pitch, upright, clipped, swingEvent, stepEvent, splitStepEvent,
      });
    } else {
      // Carry forward instantaneous live signals cleanly
      this.lastAnalysis = {
        ...this.lastAnalysis,
        aVert, aVertStep, aHoriz, gMag, rawJerkV, isolatedHeelJerk,
        roll, pitch, upright, clipped,
        swingEvent: null, stepEvent: false, splitStepEvent: false,
      };
    }

    return this.lastAnalysis;
  }

  _recentAngularDisplacement(now, spanMs) {
    let deg = 0;
    for (let i = this.ring.length - 1; i >= 0; i--) {
      const s = this.ring[i];
      if (now - s.t > spanMs) break;
      deg += s.gMag * s.dt;
    }
    return deg;
  }

  _autocorrelationPeak(arr, minLag, maxLag) {
    const n = arr.length;
    if (n < maxLag + 10) return { corr: 0, lag: 50, freqHz: 0 };
    let mean = 0;
    for (let i = 0; i < n; i++) mean += arr[i];
    mean /= n;
    let denom = 0;
    for (let i = 0; i < n; i++) {
      const d = arr[i] - mean;
      denom += d * d;
    }
    if (denom < 1e-6) return { corr: 0, lag: 50, freqHz: 0 };

    let bestCorr = -1;
    let bestLag = minLag;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      const limit = n - lag;
      for (let i = 0; i < limit; i++) {
        num += (arr[i] - mean) * (arr[i + lag] - mean);
      }
      // Normalize accounting for overlap count
      const c = (num / denom) * (n / limit);
      if (c > bestCorr) {
        bestCorr = c;
        bestLag = lag;
      }
    }
    return {
      corr: Math.max(0, Math.min(1, bestCorr)),
      lag: bestLag,
      freqHz: bestCorr > 0.15 ? 100 / bestLag : 0,
    };
  }

  _analyzeWindow(now, live) {
    const n = this.ring.length;
    if (n < 20) {
      return {
        state: 'idle',
        stateZh: '静立待命',
        isWalking: false,
        isWaving: false,
        isSwinging: Boolean(live.swingEvent),
        walkIntensity: 0,
        walkCadenceSpm: 0,
        stepAutocorr: 0,
        fStepHz: 0,
        fGyroHz: 0,
        harmonicLock2to1: false,
        gvar: 0,
        gRms: 0,
        avRms: 0,
        heelJerkPeak: 0,
        confidence: 0.9,
        totalSteps: this.totalSteps,
        totalSwings: this.totalSwings,
        ...live,
      };
    }

    // Gather window arrays & RMS stats
    let gSq = 0, avSq = 0, ahSq = 0;
    let gxSq = 0, gySq = 0, gzSq = 0;
    let gPeakRecent = 0;
    let heelJerkPeak = 0;
    let clipCount = 0;
    const avArr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = this.ring[i];
      gSq += s.gMag * s.gMag;
      avSq += s.aVertStep * s.aVertStep;
      ahSq += s.aHoriz * s.aHoriz;
      gxSq += s.gx * s.gx;
      gySq += s.gy * s.gy;
      gzSq += s.gz * s.gz;
      avArr[i] = s.aVertStep;
      if (now - s.t <= 420 && s.gMag > gPeakRecent) gPeakRecent = s.gMag;
      if (now - s.t <= 700 && s.isolatedHeelJerk > heelJerkPeak) heelJerkPeak = s.isolatedHeelJerk;
      if (s.clipped) clipCount++;
    }
    const gRms = Math.sqrt(gSq / n);
    const avRms = Math.sqrt(avSq / n);
    const ahRms = Math.sqrt(ahSq / n);
    const gvar = gRms / (avRms + 0.04);

    // Dominant gyro axis for harmonic autocorrelation (arm-swing walking vs hand waving)
    const domAxis = gxSq >= gySq && gxSq >= gzSq ? 'gx' : gySq >= gzSq ? 'gy' : 'gz';
    const gArr = new Float32Array(n);
    for (let i = 0; i < n; i++) gArr[i] = this.ring[i][domAxis];

    // Step frequency search: 0.30 s .. 0.78 s => 1.28 Hz .. 3.33 Hz (77..200 SPM)
    const stepAC = this._autocorrelationPeak(avArr, 30, Math.min(78, Math.max(32, n - 12)));
    // Gyro periodic search: 0.18 s .. 1.05 s => 0.95 Hz .. 5.5 Hz (covers 0.9 Hz arm-swing & 2-5 Hz waving)
    const gyroAC = this._autocorrelationPeak(gArr, 18, Math.min(92, Math.max(22, n - 12)));

    // 2:1 Gait-ArmSwing Harmonic Coupling check!
    // Natural arm-swing walking: f_step (1.5-2.6 Hz) ~= 2 * f_gyro (0.75-1.35 Hz)
    const freqRatio = gyroAC.freqHz > 0.35 ? stepAC.freqHz / gyroAC.freqHz : 0;
    const harmonicLock2to1 =
      stepAC.corr >= 0.34 &&
      gyroAC.corr >= 0.32 &&
      stepAC.freqHz >= 1.35 &&
      stepAC.freqHz <= 3.1 &&
      freqRatio >= 1.62 &&
      freqRatio <= 2.38 &&
      gPeakRecent < 360 &&
      avRms >= 0.08;

    // Recent step count in 1.45s
    const recentSteps = this.stepTimestamps.filter((t) => now - t <= 1450);

    // Evaluate WALKING vs WAVING vs SWING vs IDLE
    const isSwingNow = Boolean(live.swingEvent) || this.swingState === 'peak' || (this.swingState === 'cooldown' && now < this.swingCooldownUntil - 100);

    // Waving (sustained wrist/hand wave): high gyro RMS + high GVAR + higher gyro freq or strong rotation without 2:1 lock
    const isWaving =
      !harmonicLock2to1 &&
      gRms >= this.waveRmsThresholdDps &&
      (gvar >= 820 || (gyroAC.corr >= 0.38 && gyroAC.freqHz >= 1.75 && gPeakRecent >= 230) || clipCount >= 2);

    // Walking / Running detection:
    // - Steady hold walk: avRms >= 0.095, gRms < 210, periodic steps (recentSteps >= 2 OR stepAC >= 0.42)
    // - Natural arm-swing walk: harmonicLock2to1 with heel-strike jerk
    const lowGyroWalk =
      avRms >= 0.095 &&
      gRms < 215 &&
      gvar < 920 &&
      (recentSteps.length >= 2 || (stepAC.corr >= 0.44 && heelJerkPeak >= 5.5));

    const armSwingWalk =
      harmonicLock2to1 &&
      avRms >= 0.085 &&
      (recentSteps.length >= 2 || heelJerkPeak >= 5.0);

    let isWalking = (lowGyroWalk || armSwingWalk) && !isWaving;

    // Holdover walk momentum cleanly across a brief swing!
    const inHoldover = now < this.walkHoldoverUntil;
    if (isWalking) {
      this.wasWalkingRecently = true;
      if (live.stepEvent) this.totalSteps++;
    } else if (inHoldover) {
      isWalking = true;
    } else if (now - this.lastStepMs > 850) {
      this.wasWalkingRecently = false;
    }

    // Cadence & walk intensity (0..1)
    let rawCadence = 0;
    if (isWalking) {
      if (stepAC.corr >= 0.34 && stepAC.freqHz >= 1.25) {
        rawCadence = stepAC.freqHz * 60;
      } else if (recentSteps.length >= 2) {
        const avgGap = (recentSteps[recentSteps.length - 1] - recentSteps[0]) / (recentSteps.length - 1);
        rawCadence = Math.max(70, Math.min(210, 60000 / Math.max(260, avgGap)));
      } else {
        rawCadence = this.smoothCadence || 110;
      }
    }
    const targetIntensity = isWalking
      ? Math.max(0.28, Math.min(1.0, (avRms - 0.05) / 0.38 + (rawCadence > 145 ? 0.2 : 0)))
      : 0;
    this.smoothIntensity += (targetIntensity - this.smoothIntensity) * (isWalking ? 0.25 : 0.16);
    this.smoothCadence += (rawCadence - this.smoothCadence) * 0.22;

    let state = 'idle';
    let stateZh = '静立待命';
    let confidence = 0.86;

    if (isSwingNow && isWalking) {
      state = 'walk_and_swing';
      stateZh = '边跑边挥拍';
      confidence = 0.92;
    } else if (isSwingNow) {
      state = 'swing';
      stateZh = '主动挥拍/挥击';
      confidence = Math.min(0.99, 0.78 + Math.min(0.21, (gPeakRecent - 300) / 1400));
    } else if (isWaving) {
      state = 'waving';
      stateZh = '原地挥手';
      confidence = Math.min(0.98, 0.72 + Math.min(0.26, gvar / 3200));
      if (this.lastAnalysis?.state !== 'waving') this.totalWaves++;
    } else if (isWalking) {
      const running = this.smoothCadence >= 145 || avRms >= 0.28;
      state = running ? 'running' : 'walking';
      stateZh = harmonicLock2to1
        ? (running ? '摆臂快跑 (2:1锁相)' : '自然摆臂走动 (2:1锁相)')
        : (running ? '原地快跑/冲刺' : '走动/原地踏步');
      confidence = Math.min(0.98, 0.70 + stepAC.corr * 0.22 + (harmonicLock2to1 ? 0.08 : 0));
    } else if (gRms < 22 && avRms < 0.06) {
      state = 'idle';
      stateZh = '静立待命';
      confidence = 0.96;
    } else {
      state = 'idle';
      stateZh = '微动/调整握姿';
      confidence = 0.78;
    }

    return {
      state,
      stateZh,
      isWalking,
      isWaving,
      isSwinging: isSwingNow,
      walkIntensity: Number(this.smoothIntensity.toFixed(3)),
      walkCadenceSpm: Math.round(this.smoothCadence),
      stepAutocorr: Number(stepAC.corr.toFixed(2)),
      fStepHz: Number(stepAC.freqHz.toFixed(2)),
      fGyroHz: Number(gyroAC.freqHz.toFixed(2)),
      harmonicLock2to1,
      gvar: Math.round(gvar),
      gRms: Math.round(gRms),
      avRms: Number(avRms.toFixed(3)),
      ahRms: Number(ahRms.toFixed(3)),
      heelJerkPeak: Number(heelJerkPeak.toFixed(1)),
      confidence: Number(confidence.toFixed(2)),
      totalSteps: this.totalSteps,
      totalSwings: this.totalSwings,
      ...live,
    };
  }
}

/**
 * High-fidelity 100 Hz synthetic BMI270 IMU generator for hardware-free testing
 * of Idle, Steady-Hold Walking, Natural Arm-Swing Walking (2:1 lock), Jogging,
 * Split-Step, Hand Waving, Tennis Forehand/Backhand Swings, and Walk+Swing.
 */
export class SyntheticWalkWaveIMU {
  constructor(onSample) {
    this.onSample = onSample;
    this.mode = 'idle'; // 'idle'|'walk_hold'|'walk_arm_swing'|'jog'|'wave'|'walk_and_swing'
    this.tiltRoll = 0; // -0.8..+0.8 simulated wrist roll (left/right steer)
    this.tiltPitch = 0; // -0.6..+0.6 simulated wrist pitch (forward/back)
    this.timer = null;
    this.seq = 0;
    this.startMs = 0;
    this.oneShot = null; // { kind, startedAt, duration }
  }

  setMode(mode) {
    this.mode = mode;
  }

  setTilt(roll, pitch = 0) {
    this.tiltRoll = Math.max(-0.85, Math.min(0.85, roll));
    this.tiltPitch = Math.max(-0.7, Math.min(0.7, pitch));
  }

  triggerOneShot(kind = 'forehand') {
    const dur = kind === 'split_step' ? 280 : 340;
    this.oneShot = { kind, startedAt: performance.now(), duration: dur };
  }

  start() {
    if (this.timer) return;
    this.startMs = performance.now();
    this.timer = setInterval(() => this._tick(), 10);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  _tick() {
    const now = performance.now();
    const t = (now - this.startMs) / 1000;

    // Base upright gravity in handheld frame [rx, ry, rz] tilted by roll/pitch
    let rx = -this.tiltRoll;
    let rz = this.tiltPitch;
    let ry = Math.sqrt(Math.max(0.08, 1 - rx * rx - rz * rz));

    let gx = (Math.random() - 0.5) * 2.5;
    let gy = (Math.random() - 0.5) * 2.5;
    let gz = (Math.random() - 0.5) * 2.5;

    const addWalk = (fStep, ampG, armSwingDps) => {
      const phase = 2 * Math.PI * fStep * t;
      // Foot strike vertical wave + sharp 14Hz bone-conducted heel impact spike at each step crest
      const stepWave = ampG * Math.sin(phase);
      const stepFrac = (t * fStep) % 1;
      const heelSpike = stepFrac < 0.08 ? ampG * 0.72 * Math.sin((stepFrac / 0.08) * Math.PI) : 0;
      ry += stepWave + heelSpike;
      rx += ampG * 0.18 * Math.sin(phase * 0.5);
      // Natural arm swing is strictly 1/2 step frequency (2:1 harmonic lock!)
      if (armSwingDps > 0) {
        const armPhase = Math.PI * fStep * t;
        gx += armSwingDps * Math.cos(armPhase);
        gz += armSwingDps * 0.25 * Math.sin(armPhase);
      } else {
        gx += 28 * Math.sin(phase);
        gy += 18 * Math.cos(phase);
      }
    };

    if (this.mode === 'walk_hold') {
      addWalk(1.95, 0.26, 0);
    } else if (this.mode === 'walk_arm_swing') {
      addWalk(1.9, 0.28, 175);
    } else if (this.mode === 'jog') {
      addWalk(2.65, 0.44, 110);
    } else if (this.mode === 'wave') {
      // Standing still and waving hand rapidly (3.2 Hz, high gyro, centrifugal accel)
      const wPhase = 2 * Math.PI * 3.2 * t;
      gz += 520 * Math.cos(wPhase);
      gx += 240 * Math.sin(wPhase);
      gy += 150 * Math.cos(wPhase * 1.1);
      rx += 0.45 * Math.sin(wPhase);
      ry += 0.08 * Math.cos(2 * wPhase);
    } else if (this.mode === 'walk_and_swing') {
      addWalk(2.1, 0.30, 60);
      if ((t % 1.4) < 0.32 && !this.oneShot) {
        this.triggerOneShot((Math.floor(t / 1.4) % 2 === 0) ? 'forehand' : 'backhand');
      }
    }

    // Superimpose one-shot swing or split-step
    if (this.oneShot) {
      const u = (now - this.oneShot.startedAt) / this.oneShot.duration;
      if (u >= 1) {
        this.oneShot = null;
      } else if (this.oneShot.kind === 'split_step') {
        const hop = u < 0.45 ? 0.62 * Math.sin((u / 0.45) * Math.PI) : -0.42 * Math.sin(((u - 0.45) / 0.55) * Math.PI);
        ry += hop;
        gx += 35 * Math.sin(u * Math.PI);
      } else {
        const env = Math.sin(u * Math.PI);
        const sign = this.oneShot.kind === 'backhand' ? -1 : 1;
        gx += sign * 760 * env;
        gz += sign * 360 * Math.sin(u * Math.PI * 1.3);
        gy += 190 * env;
        rx += sign * 1.1 * env;
        rz += 0.85 * env;
      }
    }

    // Add realistic sensor noise & clamp to BMI270 ±4g / ±2000 dps
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    rx = clamp(rx + (Math.random() - 0.5) * 0.025, 3.98);
    ry = clamp(ry + (Math.random() - 0.5) * 0.025, 3.98);
    rz = clamp(rz + (Math.random() - 0.5) * 0.025, 3.98);
    gx = clamp(gx, 1995);
    gy = clamp(gy, 1995);
    gz = clamp(gz, 1995);

    // Convert handheld frame [rx, ry, rz] back to StickS3 board frame:
    // boardToHandheld([bx, by, bz]) = [by, -bx, bz] => bx = -ry, by = rx, bz = rz
    this.onSample?.({
      deviceId: 'SIM-STICK-S3',
      seq: this.seq++,
      deviceMs: Math.floor(now - this.startMs),
      hostMs: now,
      accel: [-ry, rx, rz],
      gyro: [-gy, gx, gz],
    });
  }
}
