// Unified VoiceStick Game Shell (shared/game-shell.js):
// - Connects 1 or 2 StickS3 devices via ws://127.0.0.1:47892
// - Automatic html[data-input] mode ('stick' | 'mouse' | 'touch') for Stick-Safe adaptive scaling
// - FULL 3-DoF SO(3) Arbitrary-Grip TRIAD Calibration Wizard (Fullscreen 3-Step Living-Room Flow)
// - Living-Room Gyro Air-Mouse auto-enabled on menus/overlays & hidden automatically during gameplay
// - Procedural WebAudio SoundFX synthesizer
// - Strictly ZERO emojis anywhere in UI strings

import { VoiceStickMotionClient, DEFAULT_WS_URL } from './motion-sdk.js';
import { AirMouseController } from './air-mouse.js';

export function boardToHandheld(v) {
  return [v[1], -v[0], v[2]];
}

export { DEFAULT_WS_URL, AirMouseController };

export const GRIP_STORAGE_KEY = 'voicestick_so3_grip_v2';

// ============================================================
// Global Input Mode Detection: html[data-input] = mouse | touch | stick
// ============================================================
let _inputModeInitialized = false;
let _lastStickInputMs = 0;
let _forceStickInput = false;

export function setInputMode(mode) {
  if (typeof document === 'undefined') return;
  if (_forceStickInput && mode !== 'stick') return;
  if (document.documentElement.dataset.input !== mode) {
    document.documentElement.dataset.input = mode;
  }
}

export function markStickInput() {
  _lastStickInputMs = performance.now();
  setInputMode('stick');
}

export function initInputMode() {
  if (_inputModeInitialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  _inputModeInitialized = true;

  const params = new URLSearchParams(window.location.search);
  const inputParam = params.get('input');
  if (inputParam === 'stick') {
    _forceStickInput = true;
    document.documentElement.dataset.input = 'stick';
  } else if (params.get('remote') === '1') {
    _lastStickInputMs = performance.now();
    document.documentElement.dataset.input = 'stick';
  } else if (!document.documentElement.dataset.input) {
    document.documentElement.dataset.input = 'mouse';
  }

  window.addEventListener('pointermove', (e) => {
    if (_forceStickInput) return;
    if (e.pointerType === 'mouse' && (Math.abs(e.movementX) > 2 || Math.abs(e.movementY) > 2)) {
      if (performance.now() - _lastStickInputMs > 5000) {
        setInputMode('mouse');
      }
    }
  }, { passive: true });

  window.addEventListener('touchstart', () => {
    if (_forceStickInput) return;
    setInputMode('touch');
  }, { passive: true });
}

if (typeof window !== 'undefined') {
  initInputMode();
}

function norm3(v) {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

// Apply 3x3 row-major orthonormal matrix R = [ux; uy; uz] to vector v
export function applyMat3(R, v) {
  return [
    R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
    R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
    R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
  ];
}

// Compute 2-DoF fallback matrix aligning g0 -> +Y
export function gravityOnlyMatrix(g0) {
  const uy = norm3(g0);
  const refZ = Math.abs(uy[2]) < 0.85 ? [0, 0, 1] : [1, 0, 0];
  const ux = norm3(cross3(uy, refZ));
  const uz = norm3(cross3(ux, uy));
  return [...ux, ...uy, ...uz];
}

/**
 * Full 3-DoF SO(3) TRIAD Arbitrary-Grip Matrix from:
 * - gStill: unit gravity vector in raw handheld frame while held still in ANY arbitrary grip
 * - gNodForward: unit gravity vector after tilting/nodding ~25 deg FORWARD toward the screen
 * - gyroSum (optional): integrated gyro vector during the forward nod for cross-check
 *
 * Returns 9-element row-major orthonormal matrix R = [ux; uy; uz] where:
 *   +X = Player Right, +Y = World Up, +Z = Toward Player (-Z = Forward toward screen)
 */
export function computeTriadGripMatrix(gStill, gNodForward, gyroSum = null) {
  const uy = norm3(gStill);
  const g1 = norm3(gNodForward);

  const dg = [g1[0] - uy[0], g1[1] - uy[1], g1[2] - uy[2]];
  const projY = dot3(dg, uy);
  const zPerp = [dg[0] - projY * uy[0], dg[1] - projY * uy[1], dg[2] - projY * uy[2]];
  const zLen = Math.hypot(zPerp[0], zPerp[1], zPerp[2]);

  if (zLen >= 0.14) {
    const uz = [zPerp[0] / zLen, zPerp[1] / zLen, zPerp[2] / zLen];
    const ux = norm3(cross3(uy, uz));
    const uzClean = norm3(cross3(ux, uy));
    return [...ux, ...uy, ...uzClean];
  }

  if (gyroSum) {
    const gpY = dot3(gyroSum, uy);
    const xPerp = [-(gyroSum[0] - gpY * uy[0]), -(gyroSum[1] - gpY * uy[1]), -(gyroSum[2] - gpY * uy[2])];
    const xLen = Math.hypot(xPerp[0], xPerp[1], xPerp[2]);
    if (xLen >= 10) {
      const ux = [xPerp[0] / xLen, xPerp[1] / xLen, xPerp[2] / xLen];
      const uz = norm3(cross3(ux, uy));
      return [...ux, ...uy, ...uz];
    }
  }
  return gravityOnlyMatrix(uy);
}

export function loadSavedGripMatrix() {
  try {
    const raw = localStorage.getItem(GRIP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.matrix) && parsed.matrix.length === 9) {
      return parsed.matrix;
    }
  } catch {}
  return null;
}

export function saveGripMatrix(matrix, mode = 'triad') {
  try {
    localStorage.setItem(GRIP_STORAGE_KEY, JSON.stringify({
      matrix,
      mode,
      savedAt: Date.now(),
    }));
  } catch {}
}

export function clearSavedGripMatrix() {
  try { localStorage.removeItem(GRIP_STORAGE_KEY); } catch {}
}

/**
 * Compact 6-axis pose & linear acceleration tracker supporting FULL 3-DoF SO(3) arbitrary-grip calibration.
 */
export class SixAxisTracker {
  constructor() {
    this.reset();
    const saved = loadSavedGripMatrix();
    if (saved) {
      this.gripMatrix = saved;
      this.calibrated = true;
    }
  }

  reset() {
    this.roll = 0;
    this.pitch = 0;
    this.yaw = 0;
    this.worldYawRate = 0;
    this.upright = 1;
    this.quat = [1, 0, 0, 0];
    this._mahonyErrInt = [0, 0, 0];
    this.gyro = [0, 0, 0];
    this.accel = [0, 1, 0];
    this.linAccel = [0, 0, 0];
    this.gEst = [0, 1, 0];
    this.rawGEst = [0, 1, 0];
    this.rawGyroBias = [0, 0, 0];
    this.lastRawGyro = [0, 0, 0];
    this.gripMatrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    this.calibrated = false;
    this.gyroMag = 0;
    this.linMag = 0;
    this.prevMs = null;
    this.lastDt = 0.01;
    this.quietSec = 0;
    this._bootQuietSamples = 0;
    this.sampleCount = 0;
  }

  clearCalibration() {
    this.gripMatrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    this.calibrated = false;
    this.quat = [1, 0, 0, 0];
    this._mahonyErrInt = [0, 0, 0];
    this.yaw = 0;
    clearSavedGripMatrix();
  }

  setGripMatrix(matrix, persist = true) {
    if (!Array.isArray(matrix) || matrix.length !== 9) return;
    this.gripMatrix = [...matrix];
    this.calibrated = true;
    this.quat = [1, 0, 0, 0];
    this._mahonyErrInt = [0, 0, 0];
    this.gEst = [0, 1, 0];
    this.roll = 0;
    this.pitch = 0;
    this.yaw = 0;
    this.upright = 1;
    if (persist) saveGripMatrix(this.gripMatrix, 'triad');
  }

  calibrate() {
    const R = gravityOnlyMatrix(this.rawGEst);
    if (Math.hypot(this.lastRawGyro[0], this.lastRawGyro[1], this.lastRawGyro[2]) < 15) {
      this.rawGyroBias = [...this.lastRawGyro];
    }
    this.setGripMatrix(R, true);
    return R;
  }

  recenter() {
    this.yaw = 0;
  }

  _quatFromUpAccel(a) {
    const dot = Math.max(-1, Math.min(1, a[1]));
    if (dot > 0.99999) return [1, 0, 0, 0];
    if (dot < -0.99999) return [0, 1, 0, 0];
    const w = 1 + dot;
    const x = -a[2];
    const y = 0;
    const z = a[0];
    const inv = 1 / (Math.hypot(w, x, y, z) || 1);
    return [w * inv, x * inv, y * inv, z * inv];
  }

  update(sample) {
    const rawAcc = boardToHandheld(sample.accel);
    const rawGyr = boardToHandheld(sample.gyro);
    const devId = sample.deviceId || '';
    if (devId && this._lastDeviceId && this._lastDeviceId !== devId) {
      this.prevMs = null;
    }
    this._lastDeviceId = devId;

    const tMs = sample.deviceMs ?? performance.now();
    let dt = 0.01;
    if (this.prevMs !== null) {
      const signedDiff = tMs - this.prevMs;
      if (signedDiff === 0) return this;
      if (signedDiff > 0 && signedDiff < 180) {
        dt = signedDiff / 1000;
      } else if (signedDiff < 0 && signedDiff > -50) {
        // Out-of-order BLE packet within 50ms: ignore single stale sample without freezing
        return this;
      }
      // If signedDiff <= -50ms (device clock reset / swapped stick) or >= 180ms (gap), accept new tMs with dt = 0.01!
    }
    this.prevMs = tMs;
    this.lastDt = Math.max(0.002, Math.min(0.06, dt));

    const aMag = Math.hypot(rawAcc[0], rawAcc[1], rawAcc[2]) || 1;
    const rawGMag = Math.hypot(rawGyr[0], rawGyr[1], rawGyr[2]);
    this.lastRawGyro = rawGyr;

    const atRest = Math.abs(aMag - 1) < 0.06 && rawGMag < 3.5;
    this.quietSec = atRest ? this.quietSec + dt : 0;
    if (atRest && this._bootQuietSamples < 25) {
      this._bootQuietSamples++;
      const aBoot = 0.25;
      for (let i = 0; i < 3; i++) this.rawGyroBias[i] += (rawGyr[i] - this.rawGyroBias[i]) * aBoot;
    } else if (this.quietSec > 0.20) {
      const a = Math.min(1, dt * 1.6);
      for (let i = 0; i < 3; i++) this.rawGyroBias[i] += (rawGyr[i] - this.rawGyroBias[i]) * a;
    }

    const unbiasedGyro = [
      rawGyr[0] - this.rawGyroBias[0],
      rawGyr[1] - this.rawGyroBias[1],
      rawGyr[2] - this.rawGyroBias[2],
    ];

    if (this.sampleCount === 0) {
      this.rawGEst = [rawAcc[0] / aMag, rawAcc[1] / aMag, rawAcc[2] / aMag];
    } else {
      const rRad = Math.PI / 180;
      const rw = [unbiasedGyro[0] * rRad * dt, unbiasedGyro[1] * rRad * dt, unbiasedGyro[2] * rRad * dt];
      const rc = cross3(rw, this.rawGEst);
      let rx = this.rawGEst[0] - rc[0];
      let ry = this.rawGEst[1] - rc[1];
      let rz = this.rawGEst[2] - rc[2];
      if (Math.abs(aMag - 1) < 0.22) {
        const k = rawGMag < 30 ? 0.08 : 0.025;
        rx += ((rawAcc[0] / aMag) - rx) * k;
        ry += ((rawAcc[1] / aMag) - ry) * k;
        rz += ((rawAcc[2] / aMag) - rz) * k;
      }
      this.rawGEst = norm3([rx, ry, rz]);
    }

    const acc = this.calibrated ? applyMat3(this.gripMatrix, rawAcc) : rawAcc;
    const gyr = this.calibrated ? applyMat3(this.gripMatrix, unbiasedGyro) : unbiasedGyro;

    const [gx, gy, gz] = gyr;
    this.rawGyro = rawGyr;
    this.accelMag = aMag;
    this.gyro = [gx, gy, gz];
    this.gyroMag = Math.hypot(gx, gy, gz);
    this.accel = acc;

    // 3D Quaternion Mahony AHRS with Dynamic Centrifugal Accel Trust Gating
    const aNorm = [acc[0] / aMag, acc[1] / aMag, acc[2] / aMag];
    const deg2rad = Math.PI / 180;
    const useStrictGate = this.centrifugalGate !== false;
    const maxAErr = useStrictGate ? 0.14 : 0.30;
    const maxGyroForAcc = useStrictGate ? 120 : 280;
    this.accelTrustActive = false;

    if (this.sampleCount === 0) {
      this.quat = this._quatFromUpAccel(aNorm);
      this._mahonyErrInt = [0, 0, 0];
    } else {
      let [qw, qx, qy, qz] = this.quat;
      const gvx = 2 * (qx * qy + qw * qz);
      const gvy = qw * qw - qx * qx + qy * qy - qz * qz;
      const gvz = 2 * (qy * qz - qw * qx);

      let wx = gx * deg2rad;
      let wy = gy * deg2rad;
      let wz = gz * deg2rad;

      const aErr = Math.abs(aMag - 1);
      if (aErr < maxAErr && this.gyroMag < maxGyroForAcc) {
        this.accelTrustActive = true;
        const kp = (aErr < 0.06 && this.gyroMag < 32) ? 2.6 : 0.75;
        const ki = (aErr < 0.06 && this.gyroMag < 32) ? 0.08 : 0.012;
        const ex = aNorm[1] * gvz - aNorm[2] * gvy;
        const ey = aNorm[2] * gvx - aNorm[0] * gvz;
        const ez = aNorm[0] * gvy - aNorm[1] * gvx;
        this._mahonyErrInt[0] = Math.max(-0.25, Math.min(0.25, this._mahonyErrInt[0] + ex * ki * dt));
        this._mahonyErrInt[1] = Math.max(-0.25, Math.min(0.25, this._mahonyErrInt[1] + ey * ki * dt));
        this._mahonyErrInt[2] = Math.max(-0.25, Math.min(0.25, this._mahonyErrInt[2] + ez * ki * dt));
        wx += kp * ex + this._mahonyErrInt[0];
        wy += kp * ey + this._mahonyErrInt[1];
        wz += kp * ez + this._mahonyErrInt[2];
      }

      const hdt = 0.5 * dt;
      const dw = (-qx * wx - qy * wy - qz * wz) * hdt;
      const dx = (qw * wx + qy * wz - qz * wy) * hdt;
      const dy = (qw * wy - qx * wz + qz * wx) * hdt;
      const dz = (qw * wz + qx * wy - qy * wx) * hdt;
      qw += dw; qx += dx; qy += dy; qz += dz;
      const qInv = 1 / (Math.hypot(qw, qx, qy, qz) || 1);
      this.quat = [qw * qInv, qx * qInv, qy * qInv, qz * qInv];
    }

    const [qw, qx, qy, qz] = this.quat;
    this.gEst = [
      2 * (qx * qy + qw * qz),
      qw * qw - qx * qx + qy * qy - qz * qz,
      2 * (qy * qz - qw * qx),
    ];

    this.roll = Math.max(-1, Math.min(1, -this.gEst[0]));
    this.pitch = Math.max(-1, Math.min(1, this.gEst[2]));
    this.upright = this.gEst[1];

    this.linAccel = [acc[0] - this.gEst[0], acc[1] - this.gEst[1], acc[2] - this.gEst[2]];
    this.linMag = Math.hypot(this.linAccel[0], this.linAccel[1], this.linAccel[2]);

    const worldYawDps = gx * this.gEst[0] + gy * this.gEst[1] + gz * this.gEst[2];
    this.worldYawRate = worldYawDps;
    if (!atRest || Math.abs(worldYawDps) > 1.5) {
      this.yaw += (worldYawDps * deg2rad) * dt;
      this.yaw = Math.max(-Math.PI, Math.min(Math.PI, this.yaw));
    }

    this.sampleCount++;
    return this;
  }
}

/**
 * Fullscreen 3-Step Living-Room SO(3) Arbitrary-Grip TRIAD Calibration Wizard
 * Section 5 of Claude v1.0 Spec:
 * - Step 1: 拿稳 Stick (400u SVG level gauge + outer stability ring + 稳定度 XX%)
 * - Step 2: 朝屏幕前倾 (400u semicircular tilt arc with 20°-30° green zone + 0.8s hold bar)
 * - Step 3: 校准完成 (400u 4-way target pad self-test with 前/后/左/右 lights + 重新校准 / 完成)
 */
export class TriadCalibrationWizard {
  constructor({ onComplete, onClose, sfx } = {}) {
    this.onComplete = onComplete;
    this.onClose = onClose;
    this.sfx = sfx;

    this.open = false;
    this.step = 1; // 1 = hold steady, 2 = nod forward 25 deg, 3 = self-test & finish
    this.gStill = null;
    this.gForward = null;
    this.stillSamples = [];
    this.gyroSum = [0, 0, 0];
    this.tiltDeg = 0;
    this.prevMs = null;

    this.step1Progress = 0; // 0..1 over 1.2s steady
    this.step1Ready = false;
    this.step2Hold = 0;     // 0..1 over 0.8s inside 20..30 deg
    this.step2Ready = false;
    this.hasLiveData = false;
    this.pendingMatrix = null;
    this.pendingMode = 'triad';
    this._dirLit = { n: false, s: false, w: false, e: false };
    this._ringCirc = 2 * Math.PI * 186;

    this._mount();
  }

  _arcPath(cx, cy, r, degStart, degEnd) {
    // Map 0..45 deg tilt across semicircular 180..0 deg angles (left to right)
    const toRad = (tiltDeg) => {
      const clamped = Math.max(0, Math.min(45, tiltDeg));
      const aDeg = 180 - (clamped / 45) * 180;
      return (aDeg * Math.PI) / 180;
    };
    const a0 = toRad(degStart);
    const a1 = toRad(degEnd);
    const x0 = cx + r * Math.cos(a0);
    const y0 = cy - r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1);
    const y1 = cy - r * Math.sin(a1);
    const largeArc = Math.abs(degEnd - degStart) > 22.5 ? 1 : 0;
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }

  _mount() {
    if (document.getElementById('vs-calib-overlay')) {
      this.modal = document.getElementById('vs-calib-overlay');
      this._bindRefs();
      return;
    }
    const modal = document.createElement('div');
    modal.className = 'vs-calib-overlay vs-ui';
    modal.id = 'vs-calib-overlay';
    modal.hidden = true;

    const fullArc = this._arcPath(230, 220, 180, 0, 45);
    const greenArc = this._arcPath(230, 220, 180, 20, 30);
    // 25 deg bold center tick
    const a25 = ((180 - (25 / 45) * 180) * Math.PI) / 180;
    const t25x1 = (230 + 162 * Math.cos(a25)).toFixed(1);
    const t25y1 = (220 - 162 * Math.sin(a25)).toFixed(1);
    const t25x2 = (230 + 198 * Math.cos(a25)).toFixed(1);
    const t25y2 = (220 - 198 * Math.sin(a25)).toFixed(1);

    const tickMarks = [0, 15, 25, 30, 45].map((d) => {
      const a = ((180 - (d / 45) * 180) * Math.PI) / 180;
      const lx = (230 + 214 * Math.cos(a)).toFixed(1);
      const ly = (220 - 214 * Math.sin(a) + 6).toFixed(1);
      const cls = d === 25 ? 'fill="#2FD17A" font-weight="700"' : 'fill="#8390A3" font-weight="600"';
      return `<text x="${lx}" y="${ly}" text-anchor="middle" font-size="18" ${cls}>${d}°</text>`;
    }).join('');

    modal.innerHTML = `
      <button class="vs-calib-back" id="vs-calib-back" type="button">
        <span>返回</span>
        <span class="vs-key-badge">侧键</span>
      </button>

      <div class="vs-calib-col">
        <div class="vs-calib-progress">
          <div class="vs-calib-step-label" id="vs-calib-step-label">第 1 步 / 共 3 步</div>
          <div class="vs-calib-steps">
            <span class="vs-calib-seg" id="vs-cseg-1"><span class="vs-calib-seg-fill" id="vs-cseg-fill-1"></span></span>
            <span class="vs-calib-seg" id="vs-cseg-2"><span class="vs-calib-seg-fill" id="vs-cseg-fill-2"></span></span>
            <span class="vs-calib-seg" id="vs-cseg-3"><span class="vs-calib-seg-fill" id="vs-cseg-fill-3"></span></span>
          </div>
        </div>

        <h1 class="vs-calib-title" id="vs-calib-title">拿稳 Stick</h1>
        <p class="vs-calib-hint" id="vs-calib-hint" aria-live="polite">用习惯的握姿拿好，保持不动</p>

        <div class="vs-calib-stage">
          <!-- Step 1: 400u Level Gauge -->
          <div class="vs-calib-panel" id="vs-calib-panel-1">
            <svg class="vs-calib-svg" viewBox="0 0 400 400" aria-hidden="true">
              <circle cx="200" cy="200" r="186" fill="none" stroke="#252E40" stroke-width="14" />
              <circle id="vs-calib-ring" cx="200" cy="200" r="186" fill="none" stroke="#2F8CFF"
                stroke-width="14" stroke-linecap="round"
                stroke-dasharray="${this._ringCirc.toFixed(1)}"
                stroke-dashoffset="${this._ringCirc.toFixed(1)}"
                transform="rotate(-90 200 200)" />
              <circle cx="200" cy="200" r="168" fill="#0C1016" stroke="rgba(255,255,255,0.32)" stroke-width="6" />
              <circle cx="200" cy="200" r="96" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="2" />
              <line x1="36" y1="200" x2="364" y2="200" stroke="rgba(255,255,255,0.16)" stroke-width="2" />
              <line x1="200" y1="36" x2="200" y2="364" stroke="rgba(255,255,255,0.16)" stroke-width="2" />
              <circle id="vs-calib-bubble" cx="200" cy="200" r="28" fill="#F4F7FB" />
            </svg>
          </div>

          <!-- Step 2: 400u Semicircular Angle Arc + Hold Progress Bar -->
          <div class="vs-calib-panel" id="vs-calib-panel-2" hidden>
            <svg class="vs-calib-arc-svg" viewBox="0 0 460 250" aria-hidden="true">
              <path d="${fullArc}" fill="none" stroke="#252E40" stroke-width="20" stroke-linecap="round" />
              <path id="vs-calib-green-arc" d="${greenArc}" fill="none" stroke="#2FD17A" stroke-opacity="0.38" stroke-width="20" stroke-linecap="butt" />
              <line x1="${t25x1}" y1="${t25y1}" x2="${t25x2}" y2="${t25y2}" stroke="#2FD17A" stroke-width="4" stroke-linecap="round" />
              ${tickMarks}
              <line id="vs-calib-needle" x1="230" y1="220" x2="50" y2="220" stroke="#F4F7FB" stroke-width="8" stroke-linecap="round" />
              <circle cx="230" cy="220" r="12" fill="#252E40" stroke="#F4F7FB" stroke-width="4" />
              <circle id="vs-calib-needle-tip" cx="50" cy="220" r="12" fill="#F4F7FB" />
            </svg>
            <div class="vs-calib-hold-track">
              <div class="vs-calib-hold-fill" id="vs-calib-hold-fill"></div>
            </div>
          </div>

          <!-- Step 3: 400u 4-Way Target Pad Self-Test -->
          <div class="vs-calib-panel" id="vs-calib-panel-3" hidden>
            <div class="vs-calib-pad-wrap">
              <span class="vs-calib-dir vs-calib-dir-n" id="vs-cdir-n">前</span>
              <span class="vs-calib-dir vs-calib-dir-s" id="vs-cdir-s">后</span>
              <span class="vs-calib-dir vs-calib-dir-w" id="vs-cdir-w">左</span>
              <span class="vs-calib-dir vs-calib-dir-e" id="vs-cdir-e">右</span>
              <svg class="vs-calib-svg" viewBox="0 0 400 400" aria-hidden="true">
                <circle cx="200" cy="200" r="168" fill="#0C1016" stroke="rgba(255,255,255,0.32)" stroke-width="6" />
                <circle cx="200" cy="200" r="88" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="2" />
                <line x1="36" y1="200" x2="364" y2="200" stroke="rgba(255,255,255,0.16)" stroke-width="2" />
                <line x1="200" y1="36" x2="200" y2="364" stroke="rgba(255,255,255,0.16)" stroke-width="2" />
                <circle id="vs-calib-pad-dot" cx="200" cy="200" r="30" fill="#F4F7FB" />
              </svg>
            </div>
          </div>
        </div>

        <div class="vs-calib-read">
          <span class="vs-calib-read-sub" id="vs-calib-read-prefix">稳定度</span>
          <span class="vs-calib-read-num" id="vs-calib-read-num">0%</span>
          <span class="vs-calib-read-sub" id="vs-calib-read-suffix"></span>
        </div>

        <div class="vs-calib-actions">
          <button class="vs-calib-sec-btn" id="vs-calib-recalib" type="button" hidden>重新校准</button>
          <button class="vs-calib-cta" id="vs-calib-primary" type="button">
            <span id="vs-calib-cta-text">继续</span>
            <span class="vs-key-badge inv">语音键</span>
          </button>
        </div>

        <div class="vs-calib-sub-row" id="vs-calib-sub-row">
          <button class="vs-calib-ghost-btn" id="vs-calib-quick" type="button">快速归零水平</button>
          <button class="vs-calib-ghost-btn" id="vs-calib-skip" type="button">跳过</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    this.modal = modal;
    this._bindRefs();
  }

  _bindRefs() {
    const m = this.modal;
    this.backBtn = m.querySelector('#vs-calib-back');
    this.stepLabelEl = m.querySelector('#vs-calib-step-label');
    this.segs = [
      m.querySelector('#vs-cseg-1'),
      m.querySelector('#vs-cseg-2'),
      m.querySelector('#vs-cseg-3'),
    ];
    this.segFills = [
      m.querySelector('#vs-cseg-fill-1'),
      m.querySelector('#vs-cseg-fill-2'),
      m.querySelector('#vs-cseg-fill-3'),
    ];
    this.titleEl = m.querySelector('#vs-calib-title');
    this.hintEl = m.querySelector('#vs-calib-hint');
    this.panels = [
      m.querySelector('#vs-calib-panel-1'),
      m.querySelector('#vs-calib-panel-2'),
      m.querySelector('#vs-calib-panel-3'),
    ];
    this.ringEl = m.querySelector('#vs-calib-ring');
    this.bubbleEl = m.querySelector('#vs-calib-bubble');
    this.greenArcEl = m.querySelector('#vs-calib-green-arc');
    this.needleEl = m.querySelector('#vs-calib-needle');
    this.needleTipEl = m.querySelector('#vs-calib-needle-tip');
    this.holdFillEl = m.querySelector('#vs-calib-hold-fill');
    this.padDotEl = m.querySelector('#vs-calib-pad-dot');
    this.dirEls = {
      n: m.querySelector('#vs-cdir-n'),
      s: m.querySelector('#vs-cdir-s'),
      w: m.querySelector('#vs-cdir-w'),
      e: m.querySelector('#vs-cdir-e'),
    };
    this.readPrefixEl = m.querySelector('#vs-calib-read-prefix');
    this.readNumEl = m.querySelector('#vs-calib-read-num');
    this.readSuffixEl = m.querySelector('#vs-calib-read-suffix');
    this.recalibBtn = m.querySelector('#vs-calib-recalib');
    this.primaryBtn = m.querySelector('#vs-calib-primary');
    this.ctaTextEl = m.querySelector('#vs-calib-cta-text');
    this.subRowEl = m.querySelector('#vs-calib-sub-row');
    this.quickBtn = m.querySelector('#vs-calib-quick');
    this.skipBtn = m.querySelector('#vs-calib-skip');

    if (this._listenersBound) return;
    this._listenersBound = true;

    this.backBtn.addEventListener('click', () => this.goBack());
    this.primaryBtn.addEventListener('click', () => this.advanceStep());
    this.recalibBtn.addEventListener('click', () => this.show());
    this.quickBtn.addEventListener('click', () => this.finishQuickGravityOnly());
    this.skipBtn.addEventListener('click', () => this.hide());
  }

  show() {
    this.open = true;
    this.step = 1;
    this.gStill = null;
    this.gForward = null;
    this.stillSamples = [];
    this.gyroSum = [0, 0, 0];
    this.tiltDeg = 0;
    this.prevMs = null;
    this.step1Progress = 0;
    this.step1Ready = false;
    this.step2Hold = 0;
    this.step2Ready = false;
    this.hasLiveData = false;
    this.pendingMatrix = null;
    this.pendingMode = 'triad';
    this._dirLit = { n: false, s: false, w: false, e: false };
    Object.values(this.dirEls).forEach((el) => el?.classList.remove('lit'));
    this._renderStep();
    if (this.modal) this.modal.hidden = false;
  }

  hide() {
    this.open = false;
    if (this.modal) this.modal.hidden = true;
    this.onClose?.();
  }

  goBack() {
    if (!this.open) return;
    if (this.step === 3) {
      this.step = 2;
      this.step2Hold = 0;
      this.step2Ready = false;
      this._renderStep();
      this.sfx?.tone?.({ freq: 420, duration: 0.08, gain: 0.08 });
    } else if (this.step === 2) {
      this.step = 1;
      this.step1Progress = 0;
      this.step1Ready = false;
      this._renderStep();
      this.sfx?.tone?.({ freq: 420, duration: 0.08, gain: 0.08 });
    } else {
      this.hide();
    }
  }

  goToStep(n) {
    const target = Math.max(1, Math.min(3, n));
    if (target >= 2 && !this.gStill) {
      this.gStill = [0, 1, 0];
    }
    if (target === 3 && !this.pendingMatrix) {
      this.pendingMatrix = gravityOnlyMatrix(this.gStill || [0, 1, 0]);
      this.pendingMode = 'triad';
    }
    this.step = target;
    this._renderStep();
  }

  _shakeCta(hintText) {
    if (hintText && this.hintEl) this.hintEl.textContent = hintText;
    if (!this.primaryBtn) return;
    this.primaryBtn.classList.remove('is-shake');
    void this.primaryBtn.offsetWidth;
    this.primaryBtn.classList.add('is-shake');
    setTimeout(() => this.primaryBtn?.classList.remove('is-shake'), 180);
  }

  _updateCtaState(ready, label) {
    if (!this.primaryBtn) return;
    if (label && this.ctaTextEl) this.ctaTextEl.textContent = label;
    this.primaryBtn.setAttribute('aria-disabled', ready ? 'false' : 'true');
    this.primaryBtn.classList.toggle('is-ready', Boolean(ready));
  }

  _updateStepSegments(activeProgress = 0) {
    for (let i = 0; i < 3; i++) {
      const segIdx = i + 1;
      const done = segIdx < this.step;
      const active = segIdx === this.step;
      this.segs[i]?.classList.toggle('is-done', done);
      if (this.segFills[i]) {
        const pct = done ? 100 : (active ? Math.round(Math.max(0, Math.min(1, activeProgress)) * 100) : 0);
        this.segFills[i].style.setProperty('--p', `${pct}%`);
      }
    }
  }

  _updateNeedle(deg) {
    const clamped = Math.max(0, Math.min(45, deg));
    const a = ((180 - (clamped / 45) * 180) * Math.PI) / 180;
    const x2 = (230 + 180 * Math.cos(a)).toFixed(1);
    const y2 = (220 - 180 * Math.sin(a)).toFixed(1);
    if (this.needleEl) {
      this.needleEl.setAttribute('x2', x2);
      this.needleEl.setAttribute('y2', y2);
    }
    if (this.needleTipEl) {
      this.needleTipEl.setAttribute('cx', x2);
      this.needleTipEl.setAttribute('cy', y2);
    }
  }

  _renderStep() {
    if (!this.titleEl) return;
    if (this.stepLabelEl) this.stepLabelEl.textContent = `第 ${this.step} 步 / 共 3 步`;

    this.panels.forEach((p, idx) => {
      if (p) p.hidden = (idx + 1) !== this.step;
    });
    if (this.recalibBtn) this.recalibBtn.hidden = this.step !== 3;
    if (this.subRowEl) this.subRowEl.hidden = this.step !== 1;
    if (this.readNumEl) {
      this.readNumEl.classList.remove('is-ok', 'is-warn');
    }

    if (this.step === 1) {
      this.titleEl.textContent = '拿稳 Stick';
      this.hintEl.textContent = '用习惯的握姿拿好，保持不动';
      if (this.readPrefixEl) this.readPrefixEl.textContent = '稳定度';
      if (this.readNumEl) this.readNumEl.textContent = `${Math.round(this.step1Progress * 100)}%`;
      if (this.readSuffixEl) this.readSuffixEl.textContent = '';
      this._updateStepSegments(this.step1Progress);
      if (this.ringEl) {
        const offset = this._ringCirc * (1 - this.step1Progress);
        this.ringEl.setAttribute('stroke-dashoffset', offset.toFixed(1));
        this.ringEl.setAttribute('stroke', this.step1Ready ? '#2FD17A' : '#2F8CFF');
      }
      // If no live Stick connected yet, allow desktop/demo click; once live data arrives, gate on readiness
      this._updateCtaState(!this.hasLiveData || this.step1Ready, this.step1Ready ? '继续' : '继续');
    } else if (this.step === 2) {
      this.titleEl.textContent = '朝屏幕前倾';
      this.hintEl.textContent = '手腕向屏幕压低，直到进入绿色区';
      if (this.readPrefixEl) this.readPrefixEl.textContent = '';
      if (this.readNumEl) this.readNumEl.textContent = `${Math.round(this.tiltDeg)}°`;
      if (this.readSuffixEl) this.readSuffixEl.textContent = '目标 25°';
      this._updateNeedle(this.tiltDeg);
      if (this.holdFillEl) this.holdFillEl.style.width = `${Math.round(this.step2Hold * 100)}%`;
      this._updateStepSegments(this.step2Hold);
      this._updateCtaState(!this.hasLiveData || this.step2Ready, '继续');
    } else {
      this.titleEl.textContent = '校准完成';
      this.hintEl.textContent = '试着倾斜，圆点会跟着移动';
      if (this.readPrefixEl) this.readPrefixEl.textContent = '';
      const allLit = this._dirLit.n && this._dirLit.s && this._dirLit.w && this._dirLit.e;
      if (this.readNumEl) {
        this.readNumEl.textContent = allLit ? '方向正常' : '已校准';
        this.readNumEl.classList.add('is-ok');
      }
      if (this.readSuffixEl) this.readSuffixEl.textContent = '';
      this._updateStepSegments(1);
      this._updateCtaState(true, '完成');
    }
  }

  advanceStep(latestTracker = null) {
    if (!this.open) return;

    if (this.step === 1) {
      if (this.hasLiveData && !this.step1Ready && this.step1Progress < 0.85) {
        this._shakeCta('请保持静止 1 秒，待稳定度达到 100%');
        return;
      }
      if (this.stillSamples.length > 0) {
        let sx = 0, sy = 0, sz = 0;
        for (const v of this.stillSamples) { sx += v[0]; sy += v[1]; sz += v[2]; }
        this.gStill = norm3([sx, sy, sz]);
      } else if (latestTracker) {
        this.gStill = norm3(latestTracker.rawGEst);
      } else {
        this.gStill = [0, 1, 0];
      }
      this.gyroSum = [0, 0, 0];
      this.tiltDeg = 0;
      this.step2Hold = 0;
      this.step2Ready = false;
      this.gForward = null;
      this.step = 2;
      this.sfx?.chime?.(2);
      this._renderStep();
    } else if (this.step === 2) {
      if (this.hasLiveData && !this.step2Ready && this.tiltDeg < 14) {
        this._shakeCta('请将手腕朝屏幕压低约 25 度进入绿色区');
        return;
      }
      const gNow = this.gForward || (latestTracker ? norm3(latestTracker.rawGEst) : this.gStill);
      this.pendingMatrix = computeTriadGripMatrix(this.gStill || [0, 1, 0], gNow, this.gyroSum);
      this.pendingMode = 'triad';
      this._dirLit = { n: false, s: false, w: false, e: false };
      Object.values(this.dirEls).forEach((el) => el?.classList.remove('lit'));
      this.step = 3;
      this.sfx?.chime?.(5);
      this._renderStep();
    } else if (this.step === 3) {
      const mat = this.pendingMatrix || gravityOnlyMatrix(this.gStill || [0, 1, 0]);
      this._complete(mat, this.pendingMode || 'triad');
    }
  }

  finishQuickGravityOnly(latestTracker = null) {
    const g0 = this.stillSamples.length > 0
      ? norm3(this.stillSamples[this.stillSamples.length - 1])
      : latestTracker ? norm3(latestTracker.rawGEst) : [0, 1, 0];
    const R = gravityOnlyMatrix(g0);
    this._complete(R, 'gravity');
  }

  _complete(matrix, mode) {
    saveGripMatrix(matrix, mode);
    this.sfx?.fanfare?.();
    this.open = false;
    if (this.modal) this.modal.hidden = true;
    this.onComplete?.(matrix, mode);
  }

  pushTracker(tracker, nowMs = performance.now()) {
    if (!this.open || !tracker) return;
    this.hasLiveData = true;
    let dt = 0.01;
    if (this.prevMs !== null) {
      const d = (nowMs - this.prevMs) / 1000;
      if (d > 0 && d < 0.15) dt = d;
    }
    this.prevMs = nowMs;

    const rawG = norm3(tracker.rawGEst);

    if (this.step === 1) {
      this.stillSamples.push(rawG);
      if (this.stillSamples.length > 35) this.stillSamples.shift();

      const bx = 200 + Math.max(-120, Math.min(120, tracker.roll * 120));
      const by = 200 + Math.max(-120, Math.min(120, -tracker.pitch * 120));
      if (this.bubbleEl) {
        this.bubbleEl.setAttribute('cx', (this.step1Ready ? 200 : bx).toFixed(1));
        this.bubbleEl.setAttribute('cy', (this.step1Ready ? 200 : by).toFixed(1));
      }

      // Steady check: gyroMag < 10 dps fills over 1.2s, 3x decay on wobble
      const steady = tracker.gyroMag < 10;
      if (!this.step1Ready) {
        const delta = steady ? (dt / 1.2) : (-dt * 3 / 1.2);
        this.step1Progress = Math.max(0, Math.min(1, this.step1Progress + delta));
        if (this.step1Progress >= 1) {
          this.step1Ready = true;
          this.sfx?.chime?.(4);
        }
      }

      if (this.ringEl) {
        const offset = this._ringCirc * (1 - this.step1Progress);
        this.ringEl.setAttribute('stroke-dashoffset', offset.toFixed(1));
        this.ringEl.setAttribute('stroke', this.step1Ready ? '#2FD17A' : '#2F8CFF');
      }
      if (this.readNumEl) {
        this.readNumEl.textContent = `${Math.round(this.step1Progress * 100)}%`;
        this.readNumEl.classList.toggle('is-ok', this.step1Ready);
      }
      if (this.hintEl) {
        if (this.step1Ready) this.hintEl.textContent = '已记录，按语音键继续';
        else if (steady && this.step1Progress > 0.1) this.hintEl.textContent = '很好，保持住';
        else if (!steady && this.step1Progress > 0.05) this.hintEl.textContent = '有点晃，再稳一点';
        else this.hintEl.textContent = '用习惯的握姿拿好，保持不动';
      }
      this._updateStepSegments(this.step1Progress);
      this._updateCtaState(this.step1Ready, this.step1Ready ? '继续' : '请保持静止');
    } else if (this.step === 2 && this.gStill) {
      for (let i = 0; i < 3; i++) {
        this.gyroSum[i] += (tracker.lastRawGyro[i] - tracker.rawGyroBias[i]) * dt;
      }
      const cosAng = Math.max(-1, Math.min(1, dot3(this.gStill, rawG)));
      const deg = (Math.acos(cosAng) * 180) / Math.PI;
      this.tiltDeg = deg;

      const inZone = deg >= 20 && deg <= 30;
      const tooFar = deg > 30;
      if (!this.step2Ready) {
        if (deg < 8) {
          this.step2Hold = 0;
        } else {
          const delta = inZone ? (dt / 0.8) : (-dt * 2 / 0.8);
          this.step2Hold = Math.max(0, Math.min(1, this.step2Hold + delta));
          if (this.step2Hold >= 1) {
            this.step2Ready = true;
            this.gForward = [...rawG];
            this.sfx?.chime?.(6);
          }
        }
      }

      this._updateNeedle(this.step2Ready ? 25 : deg);
      if (this.greenArcEl) {
        this.greenArcEl.setAttribute('stroke-opacity', (inZone || this.step2Ready) ? '1' : '0.38');
      }
      if (this.holdFillEl) {
        this.holdFillEl.style.width = `${Math.round(this.step2Hold * 100)}%`;
      }
      if (this.readNumEl) {
        this.readNumEl.textContent = `${Math.round(deg)}°`;
        this.readNumEl.classList.toggle('is-ok', inZone || this.step2Ready);
        this.readNumEl.classList.toggle('is-warn', tooFar && !this.step2Ready);
      }
      if (this.hintEl) {
        if (this.step2Ready) this.hintEl.textContent = '已锁定前向，按语音键继续';
        else if (inZone) this.hintEl.textContent = '保持住';
        else if (tooFar) this.hintEl.textContent = '过头了，回一点';
        else this.hintEl.textContent = '再压低一点，进入绿色区';
      }
      this._updateStepSegments(this.step2Hold);
      this._updateCtaState(this.step2Ready, this.step2Ready ? '继续' : '等待前倾锁定');
    } else if (this.step === 3 && this.pendingMatrix) {
      // Preview live orientation using newly computed calibration matrix
      const gCal = applyMat3(this.pendingMatrix, rawG);
      const roll = Math.max(-1, Math.min(1, -gCal[0]));
      const pitch = Math.max(-1, Math.min(1, gCal[2]));
      const px = 200 + roll * 130;
      const py = 200 - pitch * 130;
      if (this.padDotEl) {
        this.padDotEl.setAttribute('cx', px.toFixed(1));
        this.padDotEl.setAttribute('cy', py.toFixed(1));
      }
      if (pitch > 0.22) { this._dirLit.n = true; this.dirEls.n?.classList.add('lit'); }
      if (pitch < -0.22) { this._dirLit.s = true; this.dirEls.s?.classList.add('lit'); }
      if (roll < -0.22) { this._dirLit.w = true; this.dirEls.w?.classList.add('lit'); }
      if (roll > 0.22) { this._dirLit.e = true; this.dirEls.e?.classList.add('lit'); }

      if (this._dirLit.n && this._dirLit.s && this._dirLit.w && this._dirLit.e && this.readNumEl) {
        this.readNumEl.textContent = '方向正常';
      }
    }
  }
}

/**
 * Procedural WebAudio SFX synthesizer for tactile feedback without audio files.
 */
export class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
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
    return this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  tone({ freq = 440, endFreq = null, duration = 0.14, type = 'sine', gain = 0.18, delay = 0 } = {}) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.015, duration * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  noise({ duration = 0.12, filterFreq = 1200, q = 1, gain = 0.2, delay = 0 } = {}) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, t0);
    filter.Q.setValueAtTime(q, t0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(ctx.destination);
    src.start(t0);
    src.stop(t0 + duration + 0.02);
  }

  whoosh(pitch = 1) {
    this.noise({ duration: 0.16, filterFreq: 850 * pitch, q: 1.6, gain: 0.22 });
    this.tone({ freq: 260 * pitch, endFreq: 95 * pitch, duration: 0.14, type: 'triangle', gain: 0.10 });
  }

  slash(combo = 1) {
    const p = 1 + Math.min(0.8, combo * 0.08);
    this.noise({ duration: 0.11, filterFreq: 1800 * p, q: 2.2, gain: 0.22 });
    this.tone({ freq: 520 * p, endFreq: 1180 * p, duration: 0.09, type: 'sawtooth', gain: 0.11 });
  }

  hit(power = 0.7) {
    this.tone({ freq: 180 + power * 140, endFreq: 55, duration: 0.12, type: 'triangle', gain: 0.28 * Math.max(0.4, power) });
    this.noise({ duration: 0.06, filterFreq: 1400, q: 1.2, gain: 0.16 * Math.max(0.4, power) });
  }

  clang() {
    this.tone({ freq: 980, endFreq: 720, duration: 0.22, type: 'square', gain: 0.12 });
    this.tone({ freq: 1480, endFreq: 1120, duration: 0.18, type: 'triangle', gain: 0.11 });
    this.noise({ duration: 0.07, filterFreq: 3200, q: 3, gain: 0.18 });
  }

  chime(step = 0) {
    const base = 523.25 * Math.pow(2, (step % 12) / 12);
    this.tone({ freq: base, duration: 0.18, type: 'sine', gain: 0.18 });
    this.tone({ freq: base * 1.5, duration: 0.22, type: 'triangle', gain: 0.09, delay: 0.03 });
  }

  boom() {
    this.tone({ freq: 120, endFreq: 28, duration: 0.45, type: 'sawtooth', gain: 0.3 });
    this.noise({ duration: 0.35, filterFreq: 320, q: 0.8, gain: 0.3 });
  }

  splash() {
    this.noise({ duration: 0.32, filterFreq: 1100, q: 0.7, gain: 0.24 });
    this.tone({ freq: 340, endFreq: 140, duration: 0.16, type: 'sine', gain: 0.12 });
  }

  fanfare() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      this.tone({ freq: f, duration: 0.26, type: 'triangle', gain: 0.16, delay: i * 0.09 });
    });
  }

  fail() {
    this.tone({ freq: 290, endFreq: 145, duration: 0.28, type: 'sawtooth', gain: 0.16 });
  }
}

/**
 * Unified VoiceStick GameShell:
 * - Connects 1 or 2 StickS3 devices via ws://127.0.0.1:47892
 * - Full 3-DoF SO(3) Arbitrary-Grip TRIAD Calibration (persisted across all games)
 * - Auto-activated Living-Room Gyro Air-Mouse whenever a menu/overlay is open
 */
export class VoiceStickGameShell {
  constructor({
    title = 'VoiceStick Game',
    subtitle = '',
    roles = ['racket'],
    accent = '#2F8CFF',
    controlsHint = '',
    autoPromptCalibration = true,
    enable2P = false,
    defaultPlayerMode = '1p',
    showControlToggle = true,
    onSample,
    onMotionEvent,
    onControlModeChange,
    onPlayerModeChange,
    onButton,
    onRecenter,
    onCalibrated,
    onStatusChange,
  } = {}) {
    initInputMode();
    document.body.classList.add('vs-ui');

    this.title = title;
    this.subtitle = subtitle;
    this.roles = [...roles];
    this.accent = accent;
    this.controlsHint = controlsHint;
    this.autoPromptCalibration = autoPromptCalibration;
    this.enable2P = enable2P;
    this.showControlToggle = false;
    this.controlMode = 'legacy';
    this.playerMode = (enable2P && defaultPlayerMode === '2p') ? '2p' : '1p';
    this.onSample = onSample;
    this.onMotionEvent = onMotionEvent;
    this.onControlModeChange = onControlModeChange;
    this.onPlayerModeChange = onPlayerModeChange;
    this.onButton = onButton;
    this.onRecenter = onRecenter;
    this.onCalibrated = onCalibrated;
    this.onStatusChange = onStatusChange;

    this.sfx = new SoundFX();
    this.trackers = {};
    this.roleToDevice = {};
    this.deviceToRole = {};
    this.devices = [];
    this.connected = false;
    this.wireRoles = null;
    this.hasReceivedSample = false;
    this.hasAutoPromptedCalib = false;
    this.sampleCount = 0;
    this.hz = 0;
    this._hzAt = performance.now();
    this._btnPulseTimer = null;

    this._exitConfirming = false;
    this._exitConfirmTimer = null;

    if (this.enable2P && this.roles.length < 2) {
      this.roles = ['leftHand', 'rightHand'];
    }
    for (const r of this.roles) {
      this.trackers[r] = new SixAxisTracker();
    }

    this._mountTopBar();
    this.calibWizard = new TriadCalibrationWizard({
      sfx: this.sfx,
      onComplete: (matrix, mode) => {
        for (const r of Object.keys(this.trackers)) {
          this.trackers[r].setGripMatrix(matrix, true);
        }
        this.showToast(
          mode === 'triad'
            ? '校准完成 · 全站游戏已同步生效'
            : '水平基准已快速归零'
        );
        this.onCalibrated?.(matrix);
        this.onRecenter?.();
      },
    });
    this.airMouse = new AirMouseController({
      autoScroll: false,
      onClick: () => { this.sfx.chime(6); return true; },
      onSecondary: () => {
        if (this.quickMenuOpen) {
          this.closeQuickMenu();
          return false;
        }
        this.airMouse.focusPrimaryOrCenter();
        return false;
      },
    });
    this.quickMenuOpen = false;
    this._secLastDownMs = 0;
    this._secHoldTimer = null;
    this._secIsDown = false;
    this._secDownAt = 0;
    this._mountQuickMenu();
    queueMicrotask(() => this._connectBridge());

    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.calibWizard.open) {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          this.calibWizard.advanceStep(this.trackers[this.roles[0]]);
        } else if (e.code === 'Escape') {
          e.preventDefault();
          this.calibWizard.goBack();
        }
        return;
      }
      if (e.code === 'KeyR') {
        this.recenter();
      } else if (e.code === 'KeyM') {
        this.toggleMute();
      } else if (e.code === 'Escape') {
        if (this.quickMenuOpen) this.closeQuickMenu();
        else this.openQuickMenu();
      }
    });
    window.addEventListener('beforeunload', () => {
      try { this.client?.release(); } catch {}
    });
  }

  _hasVisibleMenuOverlay() {
    if (this.calibWizard?.open) return false;
    if (this.quickMenuOpen) return true;
    const overlays = document.querySelectorAll('.vs-overlay, .modal-overlay, .menu-overlay');
    for (const el of overlays) {
      if (!el.hidden && getComputedStyle(el).display !== 'none') return true;
    }
    return false;
  }

  _resetExitConfirm() {
    this._exitConfirming = false;
    clearTimeout(this._exitConfirmTimer);
    this._exitConfirmTimer = null;
    if (this._lobbyExitBtn) {
      this._lobbyExitBtn.classList.remove('is-confirming');
      const lbl = this._lobbyExitBtn.querySelector('.vs-qm-lobby-label');
      if (lbl) lbl.textContent = '退出到大厅';
    }
  }

  _mountQuickMenu() {
    if (document.getElementById('vs-quick-menu')) return;
    const el = document.createElement('div');
    el.id = 'vs-quick-menu';
    el.className = 'vs-quick-overlay vs-ui';
    el.hidden = true;
    el.innerHTML = `
      <div class="vs-quick-card">
        <div class="vs-quick-kicker">快捷暂停菜单</div>
        <h2>${this.title}</h2>
        <p class="vs-quick-sub">
          <span>双击或长按</span>
          <span class="vs-key-badge">侧键</span>
          <span>随时呼出</span>
        </p>
        <div class="vs-quick-actions">
          <button class="vs-primary-btn" id="vs-qm-resume" type="button">继续游戏</button>
          <button class="vs-btn vs-qm-btn" id="vs-qm-reload" type="button">重新开始</button>
          <button class="vs-btn vs-qm-btn" id="vs-qm-ctrl" type="button">${this.controlMode === 'v2' ? '控制模式：新版 AI' : '控制模式：旧版经典'}</button>
          ${this.enable2P ? `<button class="vs-btn vs-qm-btn" id="vs-qm-players" type="button">${this.playerMode === '2p' ? '对战人数：2P 双人' : '对战人数：1P 单人'}</button>` : ''}
          <button class="vs-btn vs-qm-btn" id="vs-qm-recenter" type="button">立即回正中心</button>
          <button class="vs-btn vs-qm-btn" id="vs-qm-calib" type="button">校准握姿</button>
          <button class="vs-btn vs-qm-btn vs-qm-lobby" id="vs-qm-lobby" type="button">
            <span class="vs-qm-lobby-label">退出到大厅</span>
            <span class="vs-qm-confirm-bar"></span>
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.quickMenuEl = el;
    this._lobbyExitBtn = el.querySelector('#vs-qm-lobby');

    el.querySelector('#vs-qm-resume').addEventListener('click', () => this.closeQuickMenu());
    el.querySelector('#vs-qm-reload').addEventListener('click', () => window.location.reload());
    this._qmCtrlBtn = el.querySelector('#vs-qm-ctrl');
    this._qmCtrlBtn?.addEventListener('click', () => this.toggleControlMode());
    this._qmPlayersBtn = el.querySelector('#vs-qm-players');
    this._qmPlayersBtn?.addEventListener('click', () => this.togglePlayerMode());
    el.querySelector('#vs-qm-recenter').addEventListener('click', () => {
      this.recenter();
      this.closeQuickMenu();
    });
    el.querySelector('#vs-qm-calib').addEventListener('click', () => {
      this.closeQuickMenu();
      this.openCalibrationModal();
    });
    // In-place 2-step confirmation with 5s bar for destructive exit to lobby
    this._lobbyExitBtn.addEventListener('click', () => {
      if (!this._exitConfirming) {
        this._exitConfirming = true;
        this._lobbyExitBtn.classList.remove('is-confirming');
        void this._lobbyExitBtn.offsetWidth;
        this._lobbyExitBtn.classList.add('is-confirming');
        const lbl = this._lobbyExitBtn.querySelector('.vs-qm-lobby-label');
        if (lbl) lbl.textContent = '再次选择以确认退出';
        clearTimeout(this._exitConfirmTimer);
        this._exitConfirmTimer = setTimeout(() => this._resetExitConfirm(), 5000);
        return;
      }
      this._resetExitConfirm();
      try { this.client?.release(); } catch {}
      window.location.href = '../?remote=1';
    });
  }

  openQuickMenu() {
    this._resetExitConfirm();
    this.quickMenuOpen = true;
    if (this.quickMenuEl) this.quickMenuEl.hidden = false;
    this.airMouse.setEnabled(true);
    this.airMouse.focusPrimaryOrCenter();
    this.quickMenuEl?.querySelector('#vs-qm-resume')?.focus?.();
    this.sfx.tone({ freq: 520, duration: 0.08, gain: 0.1 });
  }

  closeQuickMenu() {
    this._resetExitConfirm();
    this.quickMenuOpen = false;
    clearTimeout(this._secHoldTimer);
    this._secHoldTimer = null;
    if (this.quickMenuEl) this.quickMenuEl.hidden = true;
    this.airMouse.setEnabled(this._hasVisibleMenuOverlay());
    this.sfx.tone({ freq: 420, duration: 0.07, gain: 0.08 });
  }

  _mountTopBar() {
    if (document.querySelector('.vs-topbar')) return;
    const bar = document.createElement('header');
    bar.className = 'vs-topbar vs-ui';
    bar.innerHTML = `
      <div class="vs-top-left">
        <a class="vs-btn vs-back-btn" href="../?remote=1" title="返回游戏大厅">返回大厅</a>
        <div class="vs-title-group">
          <strong class="vs-game-title">${this.title}</strong>
          ${this.subtitle ? `<span class="vs-game-sub">${this.subtitle}</span>` : ''}
        </div>
      </div>
      <div class="vs-top-right">
        <span class="vs-status-pill" id="vs-shell-status">
          <span class="vs-dot" id="vs-shell-dot"></span>
          <span id="vs-shell-label">未连接 Stick</span>
        </span>
        ${this.showControlToggle ? `<button class="vs-btn ${this.controlMode === 'v2' ? 'is-v2' : ''}" id="vs-shell-ctrl" type="button" title="切换新版 AI 神经网络控制 / 旧版经典控制">${this.controlMode === 'v2' ? '控制：新版 AI' : '控制：旧版经典'}</button>` : ''}
        ${this.enable2P ? `<button class="vs-btn ${this.playerMode === '2p' ? 'is-v2' : ''}" id="vs-shell-players" type="button" title="切换 1P 单人 / 2P 双人模式">${this.playerMode === '2p' ? '2P 双人' : '1P 单人'}</button>` : ''}
        <button class="vs-btn" id="vs-shell-calib" type="button" title="3D 任意握姿校准">握姿校准</button>
        <button class="vs-btn" id="vs-shell-mute" type="button" title="开关音效 (M)">音效：开</button>
      </div>
    `;
    document.body.prepend(bar);

    this.dotEl = bar.querySelector('#vs-shell-dot');
    this.labelEl = bar.querySelector('#vs-shell-label');
    this.ctrlBtn = bar.querySelector('#vs-shell-ctrl');
    this.playersBtn = bar.querySelector('#vs-shell-players');
    this.muteBtn = bar.querySelector('#vs-shell-mute');
    this.calibBtn = bar.querySelector('#vs-shell-calib');

    bar.querySelector('.vs-back-btn').addEventListener('click', () => {
      try { this.client?.release(); } catch {}
    });
    this.ctrlBtn?.addEventListener('click', () => this.toggleControlMode());
    this.playersBtn?.addEventListener('click', () => this.togglePlayerMode());
    this.calibBtn.addEventListener('click', () => this.openCalibrationModal());
    this.muteBtn.addEventListener('click', () => this.toggleMute());

    if (this.controlsHint) {
      const hint = document.createElement('div');
      hint.className = 'vs-controls-hint';
      hint.textContent = this.controlsHint;
      document.body.appendChild(hint);
    }

    const toast = document.createElement('div');
    toast.className = 'vs-toast';
    toast.id = 'vs-shell-toast';
    toast.hidden = true;
    document.body.appendChild(toast);
    this.toastEl = toast;
  }

  get calibOpen() {
    return Boolean(this.calibWizard?.open);
  }

  openCalibrationModal() {
    this.calibWizard.show();
  }

  closeCalibrationModal() {
    this.calibWizard.hide();
  }

  showToast(text, durationMs = 2400) {
    if (!this.toastEl) return;
    this.toastEl.textContent = text;
    this.toastEl.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      if (this.toastEl) this.toastEl.hidden = true;
    }, durationMs);
  }

  calibrateAll() {
    for (const r of Object.keys(this.trackers)) this.trackers[r].calibrate();
    this.sfx.chime(4);
    this.showToast('水平基准已快速归零');
    this.onCalibrated?.();
    this.onRecenter?.();
  }

  recenter() {
    for (const r of Object.keys(this.trackers)) this.trackers[r].recenter();
    this.sfx.tone({ freq: 660, duration: 0.08, gain: 0.1 });
    this.showToast('中心方向已回正');
    this.onRecenter?.();
  }

  _connectBridge() {
    const params = new URLSearchParams(window.location.search);
    const wsUrl = params.get('ws') || DEFAULT_WS_URL;
    this.client = new VoiceStickMotionClient({
      wsUrl,
      passive: true,
      roles: [],
      swingToJoin: false,
      onStatus: (state, label) => {
        this.connected = state === 'connected';
        if (state === 'disconnected' || state === 'auth_denied' || state === 'superseded') {
          this.wireRoles = null;
          this.roleToDevice = {};
          this.deviceToRole = {};
        }
        if (this.dotEl) {
          this.dotEl.className = 'vs-dot ' + (
            state === 'connected' ? 'live' :
            state === 'auth_required' ? 'warn' : ''
          );
        }
        if (this.labelEl) {
          this.labelEl.textContent = state === 'disconnected'
            ? '未连接 Stick'
            : label;
        }
        this._emitStatus();
      },
      onRoster: (roster) => {
        this.devices = Array.isArray(roster.devices) ? roster.devices : [];
        const rawAssign = roster.assignments || {};

        const mapWireToLogical = (wireRole) => {
          if (this.roles.includes(wireRole)) return wireRole;
          if (wireRole === 'racket') return this.roles[0];
          if (wireRole === 'leftHand') return this.roles[0];
          if (wireRole === 'rightHand') return this.roles[1] || this.roles[0];
          return this.roles[0];
        };

        this.roleToDevice = {};
        this.deviceToRole = {};
        for (const [wireRole, devId] of Object.entries(rawAssign)) {
          if (!devId) continue;
          const logical = mapWireToLogical(wireRole);
          this.roleToDevice[logical] = devId;
          this.deviceToRole[String(devId).toUpperCase()] = logical;
        }

        if (this.devices.length > 0 && Object.keys(rawAssign).length === 0) {
          const wantTwo = this.roles.length >= 2 && this.devices.length >= 2;
          if (wantTwo && (!this.wireRoles || this.wireRoles.length === 2)) {
            const wRoles = (this.roles[0] === 'rightHand' && this.roles[1] === 'leftHand')
              ? ['rightHand', 'leftHand']
              : ['leftHand', 'rightHand'];
            this.wireRoles = wRoles;
            const assignMap = {
              [wRoles[0]]: this.devices[0].id,
              [wRoles[1]]: this.devices[1].id,
            };
            this.client.assignRoles(wRoles, assignMap);
            this.roleToDevice[this.roles[0]] = this.devices[0].id;
            this.roleToDevice[this.roles[1]] = this.devices[1].id;
            this.deviceToRole[String(this.devices[0].id).toUpperCase()] = this.roles[0];
            this.deviceToRole[String(this.devices[1].id).toUpperCase()] = this.roles[1];
          } else if (!this.wireRoles || this.wireRoles.length === 1) {
            this.wireRoles = ['racket'];
            const dev0 = this.devices[0];
            this.client.assignRoles(['racket'], { racket: dev0.id });
            this.roleToDevice[this.roles[0]] = dev0.id;
            this.deviceToRole[String(dev0.id).toUpperCase()] = this.roles[0];
          }
        }

        this._updateConnectedLabel();
        this._emitStatus();
      },
      onSample: (sample) => {
        markStickInput();
        this.sampleCount++;
        const now = performance.now();
        if (now - this._hzAt >= 1000) {
          this.hz = Math.round((this.sampleCount * 1000) / (now - this._hzAt));
          this.sampleCount = 0;
          this._hzAt = now;
          this._updateConnectedLabel();
        }
        const devKey = String(sample.deviceId || '').toUpperCase();
        let role = this.deviceToRole[devKey];
        if (!role) {
          role = this.roles[0];
          this.deviceToRole[devKey] = role;
          this.roleToDevice[role] = sample.deviceId;
        }
        const tracker = this.trackers[role] || (this.trackers[role] = new SixAxisTracker());
        tracker.update(sample);

        if (!this.hasReceivedSample) {
          this.hasReceivedSample = true;
          if (this.autoPromptCalibration && !this.hasAutoPromptedCalib && !loadSavedGripMatrix()) {
            this.hasAutoPromptedCalib = true;
            this.openCalibrationModal();
          }
        }

        if (this.calibWizard.open) {
          if (role === this.roles[0]) this.calibWizard.pushTracker(tracker, now);
          return;
        }

        const menuOpen = this._hasVisibleMenuOverlay();
        this.airMouse.setEnabled(menuOpen);
        if (menuOpen && role === this.roles[0]) {
          this.airMouse.pushTracker(tracker, now);
        }

        this.onSample?.(sample, role, tracker);
      },
      onButton: (msg) => {
        markStickInput();
        this.sfx.ensure();
        const devKey = String(msg.deviceId || '').toUpperCase();
        const role = this.deviceToRole[devKey] || this.roles[0];
        const primaryTracker = this.trackers[this.roles[0]];

        if (msg.action === 'down' && this.labelEl) {
          const btnName = msg.button === 'primary' ? '语音键' : '侧键';
          this.labelEl.textContent = `已触发 ${btnName}`;
          clearTimeout(this._btnPulseTimer);
          this._btnPulseTimer = setTimeout(() => this._updateConnectedLabel(), 450);
        }

        if (this.calibWizard.open && msg.action === 'down') {
          if (msg.button === 'primary') {
            this.calibWizard.advanceStep(primaryTracker);
            return;
          }
          if (msg.button === 'secondary') {
            this.calibWizard.goBack();
            return;
          }
        }

        const menuOpen = this._hasVisibleMenuOverlay();
        this.airMouse.setEnabled(menuOpen);

        if (msg.button === 'secondary') {
          if (msg.action === 'down') {
            const now = performance.now();
            this._secIsDown = true;
            this._secDownAt = now;
            clearTimeout(this._secHoldTimer);
            if (now - this._secLastDownMs < 360) {
              this._secLastDownMs = 0;
              if (this.quickMenuOpen) this.closeQuickMenu();
              else this.openQuickMenu();
              return;
            }
            this._secLastDownMs = now;
            this._secHoldTimer = setTimeout(() => {
              this._secHoldTimer = null;
              if (!this._secIsDown || performance.now() - this._secDownAt < 580) return;
              if (!this.calibWizard.open) {
                if (this.quickMenuOpen) this.closeQuickMenu();
                else this.openQuickMenu();
              }
            }, 650);
          } else if (msg.action === 'up') {
            this._secIsDown = false;
            clearTimeout(this._secHoldTimer);
            this._secHoldTimer = null;
          }
        }

        if (menuOpen && msg.action === 'down' && this.airMouse.enabled && this.airMouse.pushButton(msg)) {
          return;
        }

        const handled = this.onButton?.({ ...msg, role });
        if (handled === false && msg.button === 'secondary' && msg.action === 'down') {
          this.recenter();
        }
      },
    });
    this.client.connect();
  }

  _updateConnectedLabel() {
    if (!this.labelEl || !this.connected) return;
    const boundCount = Object.keys(this.roleToDevice).length;
    if (boundCount > 0) {
      const hzTxt = this.hz > 0 ? ` · ${this.hz}Hz` : '';
      this.labelEl.textContent = `Stick 已连接 (${boundCount}/${this.roles.length}${hzTxt})`;
    } else if (this.devices.length > 0) {
      this.labelEl.textContent = `已发现 ${this.devices.length} 台 · 挥动加入`;
    } else {
      this.labelEl.textContent = '桌面端已连接';
    }
  }

  _emitStatus() {
    this.onStatusChange?.({
      connected: this.connected,
      deviceCount: this.devices.length,
      rolesBound: Object.keys(this.roleToDevice).length,
    });
  }

  setControlMode(mode) {
    const next = mode === 'legacy' ? 'legacy' : 'v2';
    this.controlMode = next;
    this.onControlModeChange?.(next);
  }

  toggleControlMode() {
    this.setControlMode(this.controlMode === 'v2' ? 'legacy' : 'v2');
  }

  setPlayerMode(mode) {
    if (!this.enable2P) return;
    const next = mode === '2p' ? '2p' : '1p';
    this.playerMode = next;
    if (next === '2p' && this.roles.length < 2) {
      this.roles = ['leftHand', 'rightHand'];
      for (const r of this.roles) {
        if (!this.trackers[r]) this.trackers[r] = new SixAxisTracker();
      }
    }
    this.onPlayerModeChange?.(next);
  }

  togglePlayerMode() {
    this.setPlayerMode(this.playerMode === '2p' ? '1p' : '2p');
  }

  toggleMute() {
    const m = this.sfx.toggleMute();
    if (this.muteBtn) this.muteBtn.textContent = m ? '音效：关' : '音效：开';
  }
}
