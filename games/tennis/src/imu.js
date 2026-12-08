import * as THREE from 'three';

// Matches MotionWire 36-byte sample frame from VoiceStickApp (BMI270 100 Hz)
export function decodeMotionWireSample(arrayBuffer) {
  if (arrayBuffer.byteLength !== 36) return null;
  const view = new DataView(arrayBuffer);
  if (view.getUint8(0) !== 1 || view.getUint8(1) !== 0x11) return null;
  const seq = view.getUint16(2, true);
  const timeMs = view.getUint32(4, true);
  const ax = view.getInt16(8, true) / 8192;
  const ay = view.getInt16(10, true) / 8192;
  const az = view.getInt16(12, true) / 8192;
  const gx = view.getInt16(14, true) / 16.384;
  const gy = view.getInt16(16, true) / 16.384;
  const gz = view.getInt16(18, true) / 16.384;

  // Decode 16-byte UUID at offset 20..35
  const hex = [];
  for (let i = 20; i < 36; i++) {
    hex.push(view.getUint8(i).toString(16).padStart(2, '0').toUpperCase());
  }
  const deviceId =
    `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-` +
    `${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;

  return {
    deviceId,
    seq,
    deviceMs: timeMs,
    hostMs: performance.now(),
    accel: [ax, ay, az],
    gyro: [gx, gy, gz],
  };
}

// StickS3 board axes -> Racket local axes (mirrors RacketPose.swift)
function boardToRacket(v) {
  return new THREE.Vector3(v[1], -v[0], v[2]);
}

export class RacketPoseTracker {
  constructor() {
    this.gyroBias = new THREE.Vector3();
    this.neutralGravity = null;
    this.calibrated = false;
    this.reset();
  }

  reset() {
    this.orientation = new THREE.Quaternion();
    this.tiltOrientation = new THREE.Quaternion();
    this.prevTimeMs = null;
    this.hasInitializedGravity = false;
    // True world-up (+Y) in racket frame when StickS3 stands upright (USB-C down).
    this.refGravity = new THREE.Vector3(0, 1, 0);
    this.gyroBias.set(0, 0, 0);
    this.quietTime = 0;
    this.liftVel = 0;
    this.liftOffset = 0;
  }

  /**
   * Computes the pure Yaw-free Tilt quaternion (Roll + Pitch anchored strictly to gravity).
   * 100% immune to 6-axis Yaw drift: tilting right ALWAYS tilts right, tilting left ALWAYS tilts left!
   */
  updateTiltQuaternion() {
    const invQ = this.orientation.clone().invert();
    const gBody = this.refGravity.clone().applyQuaternion(invQ).normalize();
    this.tiltOrientation.setFromUnitVectors(gBody, this.refGravity).normalize();
  }

  /**
   * Returns visual racket orientation: exact Yaw-free gravity Roll/Pitch combined with
   * yaw clamped smoothly to [-maxYawRad, +maxYawRad] so the racket can NEVER twist 180° backwards.
   */
  getClampedOrientation(maxYawRad = 1.25) {
    // q = qYaw * qTilt  =>  qYaw = q * qTilt^{-1}
    const qYaw = this.orientation.clone().multiply(this.tiltOrientation.clone().invert()).normalize();
    const yawAngle = 2 * Math.atan2(qYaw.y, qYaw.w);
    const wrapped = Math.atan2(Math.sin(yawAngle), Math.cos(yawAngle));
    const clamped = Math.max(-maxYawRad, Math.min(maxYawRad, wrapped));
    const qYawSafe = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), clamped);
    return qYawSafe.multiply(this.tiltOrientation).normalize();
  }

  /**
   * Explicit user recenter (like Switch Sports / VR 3DoF recenter):
   * Snaps horizontal yaw cleanly to 0 while keeping true physical gravity Roll/Pitch intact!
   */
  recenter() {
    this.calibrated = true;
    this.orientation.copy(this.tiltOrientation);
    this.liftVel = 0;
    this.liftOffset = 0;
  }

  /**
   * Silently zeroes horizontal yaw to neutral (q = qTilt) without distorting Roll/Pitch.
   */
  recenterYaw() {
    this.orientation.copy(this.tiltOrientation);
    this.liftVel = 0;
    this.liftOffset = 0;
  }

  update(sample) {
    const accel = boardToRacket(sample.accel);
    const gyroRaw = boardToRacket(sample.gyro);

    const gLen = accel.length();
    const gSpeed = gyroRaw.length();
    const atRest = Math.abs(gLen - 1) < 0.05 && gSpeed < 2.0;

    // On very first quiet sample after boot, snap pitch/roll straight to real gravity immediately!
    if (!this.hasInitializedGravity && gLen > 0.6) {
      const measured = accel.clone().divideScalar(gLen);
      this.orientation.setFromUnitVectors(measured, this.refGravity);
      this.tiltOrientation.copy(this.orientation);
      this.hasInitializedGravity = true;
    }

    let elapsed = null;
    if (this.prevTimeMs !== null) {
      elapsed = (sample.deviceMs - this.prevTimeMs) >>> 0;
      if (elapsed === 0) return this.orientation;
      if (elapsed >= 0x80000000) {
        // Device swap or counter reset: resync clock cleanly instead of freezing forever!
        this.prevTimeMs = sample.deviceMs;
        this.quietTime = 0;
        return this.orientation;
      }
    }
    this.prevTimeMs = sample.deviceMs;

    if (elapsed === null || elapsed > 180) {
      this.quietTime = 0;
      return this.orientation;
    }

    const dt = elapsed / 1000;

    // Zero-velocity gyro bias calibration (ZUPT): keeps stationary yaw rock-steady with zero drift!
    this.quietTime = atRest ? this.quietTime + dt : 0;
    if (this.quietTime > 0.3) {
      const alpha = Math.min(1, dt / 1.0);
      this.gyroBias.lerp(gyroRaw, alpha);
    }

    // Deadzone micro-noise when completely stationary so yaw never creeps while resting
    const correctedGyro = gyroRaw.clone().sub(this.gyroBias);
    if (atRest && correctedGyro.length() < 1.2) {
      correctedGyro.set(0, 0, 0);
    }

    const omega = correctedGyro.multiplyScalar(Math.PI / 180);

    // Standard 6-axis Mahony/Complementary gravity fusion:
    // Constrains Roll & Pitch to true physical gravity (0, +1, 0), while NEVER pulling or fighting Yaw!
    if (Math.abs(gLen - 1) < 0.12 && gSpeed < 100) {
      const invQ = this.orientation.clone().invert();
      const expected = this.refGravity.clone().applyQuaternion(invQ);
      const measured = accel.clone().divideScalar(gLen);
      const gain = gSpeed < 20 ? 2.4 : 1.2;
      const corr = new THREE.Vector3().crossVectors(measured, expected).multiplyScalar(gain);
      omega.add(corr);
    }

    const speed = omega.length();
    if (speed > 0.0001) {
      const step = new THREE.Quaternion().setFromAxisAngle(omega.divideScalar(speed), speed * dt);
      this.orientation.multiply(step).normalize();
    }

    // Always keep pure Yaw-free tilt quaternion in sync!
    this.updateTiltQuaternion();

    // Short-term damped vertical lift estimate from world-frame linear vertical acceleration
    if (this.refGravity) {
      const worldAcc = accel.clone().applyQuaternion(this.tiltOrientation);
      const linY = (worldAcc.y - this.refGravity.y) * 9.81;
      const deadbandY = Math.abs(linY) < 0.4 ? 0 : linY;
      this.liftVel = (this.liftVel + deadbandY * dt) * Math.exp(-dt * 4.0);
      const relaxRate = this.liftOffset > 0.05 ? 0.7 : 1.2;
      this.liftOffset = (this.liftOffset + this.liftVel * dt * 2.0) * Math.exp(-dt * relaxRate);
      this.liftOffset = Math.max(-0.28, Math.min(0.65, this.liftOffset));
    }
    return this.orientation;
  }

  getCalibrationMetadata() {
    return {
      calibrated: this.calibrated,
      gripCalibQuat: [0, 0, 0, 1],
      neutralGravity: this.neutralGravity
        ? [this.neutralGravity.x, this.neutralGravity.y, this.neutralGravity.z]
        : null,
      gyroBias: [this.gyroBias.x, this.gyroBias.y, this.gyroBias.z],
    };
  }
}

// Quick gesture/swing trigger used for Step 2b calibration swing & Step 3 "Swing to Start"
export class QuickSwingDetector {
  constructor() {
    this.lastTriggerMs = 0;
    this.peak = 0;
  }

  push(sample) {
    const [gx, gy, gz] = sample.gyro;
    const speed = Math.hypot(gy, gz);
    const now = sample.hostMs;
    this.peak = Math.max(this.peak * 0.96, speed);
    if (speed > 210 && now - this.lastTriggerMs > 650) {
      this.lastTriggerMs = now;
      return {
        speed,
        side: gz >= 0 ? 'forehand' : 'backhand',
        gyro: [gx, gy, gz],
      };
    }
    return null;
  }
}

// WebSocket Bridge Client connecting to VoiceStickApp (ws://127.0.0.1:47892)
// Protocol-exact roles in VoiceStickApp MotionRole enum: 'racket' | 'leftHand' | 'rightHand'.
// Note: VoiceStickApp MotionBindings.roles is immutable per WebSocket connection, so switching
// between 1-stick (['racket']) and 2-stick (['leftHand', 'rightHand']) cleanly reconnects.
const VALID_MOTION_ROLES = new Set(['racket', 'leftHand', 'rightHand']);

function sameRoleList(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

export class MotionBridgeClient {
  constructor({ wsUrl, autoRequestOnWelcome = true, onStatus, onRoster, onSample, onIdentify, onButton }) {
    this.wsUrl = wsUrl;
    this.autoRequestOnWelcome = autoRequestOnWelcome;
    this.onStatus = onStatus;
    this.onRoster = onRoster;
    this.onSample = onSample;
    this.onIdentify = onIdentify;
    this.onButton = onButton;
    this.ws = null;
    this.connected = false;
    this.authorized = false;
    this.superseded = false;
    this.authDenied = false;
    this.reconnectTimer = null;
    this.desiredRoles = ['racket'];
    this.lockedRoles = null;
    this.pendingAssignments = null;
    this._roleSwitchInFlight = false;
  }

  connect() {
    clearTimeout(this.reconnectTimer);
    this.superseded = false;
    this.authDenied = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (!this._roleSwitchInFlight) {
      this.onStatus?.('connecting', '正在连接 VoiceStick…');
    }
    try {
      const ws = new WebSocket(this.wsUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        this.connected = true;
        if (!this._roleSwitchInFlight) {
          this.onStatus?.('handshaking', '等待授权确认…');
        }
      });

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws) return;
        if (ev.data instanceof ArrayBuffer) {
          const sample = decodeMotionWireSample(ev.data);
          if (sample) this.onSample?.(sample);
          return;
        }
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'auth_required') {
            this.authorized = false;
            this._roleSwitchInFlight = false;
            this.onStatus?.('auth_required', '请在电脑弹出的 VoiceStick 窗口中点击允许');
          } else if (msg.type === 'auth_denied') {
            this.authDenied = true;
            this.authorized = false;
            this._roleSwitchInFlight = false;
            this.onStatus?.('auth_denied', '已拒绝此网站访问 VoiceStick');
          } else if (msg.type === 'welcome') {
            this.authorized = true;
            this.lockedRoles = null;
            this._roleSwitchInFlight = false;
            this.onStatus?.('connected', '已连接 VoiceStick');
            if (
              this.pendingAssignments &&
              this.desiredRoles.length > 0 &&
              this.desiredRoles.every((r) => Boolean(this.pendingAssignments[r]))
            ) {
              const roles = [...this.desiredRoles];
              const assignments = { ...this.pendingAssignments };
              this.pendingAssignments = null;
              this.lockedRoles = roles;
              this.sendJSON({ roles, assignments });
            } else if (this.autoRequestOnWelcome) {
              this.requestSwingToJoin(this.desiredRoles);
            }
          } else if (msg.type === 'superseded') {
            this.superseded = true;
            this.connected = false;
            this.authorized = false;
            this._roleSwitchInFlight = false;
            this.onStatus?.('superseded', '已在另一个标签页接管');
          } else if (msg.type === 'roster' && msg.roster) {
            this.onRoster?.(msg.roster);
          } else if (msg.type === 'identify' && msg.deviceId) {
            this.onIdentify?.(msg.deviceId);
          } else if (msg.type === 'button' && msg.deviceId && msg.button) {
            this.onButton?.(msg);
          }
        } catch {
          // ignore malformed control frame
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.connected = false;
        this.authorized = false;
        this.lockedRoles = null;
        if (this._roleSwitchInFlight) return;
        if (this.superseded || this.authDenied) return;
        this.onStatus?.('disconnected', '与本机 VoiceStick 断开，重连中…');
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        if (this.ws !== ws) return;
        this.connected = false;
      });
    } catch {
      this._roleSwitchInFlight = false;
      this.scheduleReconnect();
    }
  }

  scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), 2200);
  }

  sendJSON(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  switchRoles(roles, assignments = null) {
    const cleanRoles = roles.filter((r) => VALID_MOTION_ROLES.has(r));
    if (!cleanRoles.length) return;
    this.desiredRoles = cleanRoles;
    this.pendingAssignments = assignments ? { ...assignments } : null;
    this._roleSwitchInFlight = true;
    this.lockedRoles = null;
    clearTimeout(this.reconnectTimer);

    const oldWs = this.ws;
    this.ws = null;
    this.connected = false;
    this.authorized = false;
    if (oldWs) {
      try {
        oldWs.close();
      } catch {
        // ignore
      }
    }
    this.reconnectTimer = setTimeout(() => this.connect(), 30);
  }

  requestSwingToJoin(roles = ['racket']) {
    const cleanRoles = roles.filter((r) => VALID_MOTION_ROLES.has(r));
    if (!cleanRoles.length) return;
    if (this.lockedRoles && !sameRoleList(this.lockedRoles, cleanRoles)) {
      this.switchRoles(cleanRoles, null);
      return;
    }
    this.desiredRoles = cleanRoles;
    this.lockedRoles = [...cleanRoles];
    this.sendJSON({ roles: cleanRoles, swingToJoin: true });
  }

  assignDevice(deviceId, role = 'racket') {
    this.assignDevices({ [role]: deviceId });
  }

  assignDevices(assignmentsMap) {
    const roles = Object.keys(assignmentsMap).filter(
      (k) => VALID_MOTION_ROLES.has(k) && Boolean(assignmentsMap[k])
    );
    if (!roles.length) return;
    const clean = {};
    for (const r of roles) clean[r] = assignmentsMap[r];

    if (this._roleSwitchInFlight) {
      this.desiredRoles = roles;
      this.pendingAssignments = clean;
      return;
    }
    if (this.lockedRoles && !sameRoleList(this.lockedRoles, roles)) {
      this.switchRoles(roles, clean);
      return;
    }
    this.desiredRoles = roles;
    this.lockedRoles = [...roles];
    this.sendJSON({ roles, assignments: clean });
  }

  releaseDevices() {
    this.sendJSON({ action: 'release' });
  }
}

// Built-in 100 Hz realistic synthetic IMU stream for hardware-free UI & pipeline verification
export class SimulatedIMU {
  constructor(onSample) {
    this.onSample = onSample;
    this.timer = null;
    this.seq = 0;
    this.startMs = 0;
    this.activePulse = null;
  }

  start() {
    if (this.timer) return;
    this.startMs = performance.now();
    this.timer = setInterval(() => this.tick(), 10);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  triggerSyntheticAction(drillId = 'fh_cross') {
    this.activePulse = { drillId, startedAt: performance.now(), duration: 680 };
  }

  tick() {
    const now = performance.now();
    const deviceMs = Math.floor(now - this.startMs);
    let ax = -0.98 + (Math.random() - 0.5) * 0.03;
    let ay = (Math.random() - 0.5) * 0.03;
    let az = 0.18 + (Math.random() - 0.5) * 0.03;
    let gx = (Math.random() - 0.5) * 3;
    let gy = (Math.random() - 0.5) * 3;
    let gz = (Math.random() - 0.5) * 3;

    if (this.activePulse) {
      const u = (now - this.activePulse.startedAt) / this.activePulse.duration;
      if (u >= 1) {
        this.activePulse = null;
      } else {
        const env = Math.sin(u * Math.PI);
        const isBH = this.activePulse.drillId.includes('bh');
        const isStep = this.activePulse.drillId.startsWith('step_');
        if (isStep) {
          const sign = this.activePulse.drillId.includes('left') ? -1 : 1;
          ay += sign * 0.45 * Math.sin(u * Math.PI * 2);
          az += 0.22 * env;
          gy += sign * 42 * env;
        } else {
          const sign = isBH ? -1 : 1;
          gz += sign * 580 * env;
          gy += sign * 240 * Math.sin(u * Math.PI * 1.4);
          gx += 160 * env;
          ax += -1.3 * env;
          az += sign * 1.1 * env;
        }
      }
    }

    this.onSample({
      deviceId: 'SIM-STICK-S3',
      seq: this.seq++,
      deviceMs,
      hostMs: now,
      accel: [ax, ay, az],
      gyro: [gx, gy, gz],
    });
  }
}
