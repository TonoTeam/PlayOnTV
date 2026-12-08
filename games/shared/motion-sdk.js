// Open VoiceStick Local Motion WebSocket SDK (ws://127.0.0.1:47892)
// No URL token required; desktop app authorizes websites by Origin on first connect.

export const DEFAULT_WS_URL = 'ws://127.0.0.1:47892';

export function detectBrowserSupport() {
  const ua = navigator.userAgent || '';
  const isEdge = /Edg\//.test(ua);
  const isChrome = /Chrome\//.test(ua) && !isEdge && !/OPR\//.test(ua);
  const isFirefox = /Firefox\//.test(ua);
  const isSafari = /Safari\//.test(ua) && !/Chrome\//.test(ua) && !/Chromium\//.test(ua) && !isEdge;
  const isHttps = window.location.protocol === 'https:';
  // Safari blocks https:// pages from opening ws://127.0.0.1 (Mixed Content).
  const supported = !isSafari || !isHttps;
  const name = isEdge ? 'Edge' : isChrome ? 'Chrome' : isFirefox ? 'Firefox' : isSafari ? 'Safari' : 'Browser';
  return { supported, isSafari, isChrome, isEdge, isFirefox, isHttps, name };
}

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

export class VoiceStickMotionClient {
  constructor({
    wsUrl = DEFAULT_WS_URL,
    passive = true,
    roles = [],
    swingToJoin = false,
    onStatus,
    onAuthRequired,
    onAuthDenied,
    onWelcome,
    onRoster,
    onSample,
    onButton,
    onIdentify,
  } = {}) {
    this.wsUrl = wsUrl;
    this.passive = passive;
    this.desiredRoles = roles;
    this.swingToJoin = swingToJoin;
    this.onStatus = onStatus;
    this.onAuthRequired = onAuthRequired;
    this.onAuthDenied = onAuthDenied;
    this.onWelcome = onWelcome;
    this.onRoster = onRoster;
    this.onSample = onSample;
    this.onButton = onButton;
    this.onIdentify = onIdentify;

    this.ws = null;
    this.connected = false;
    this.authorized = false;
    this.superseded = false;
    this.authDenied = false;
    this.reconnectTimer = null;
    this.lastRoster = null;
  }

  connect() {
    clearTimeout(this.reconnectTimer);
    this.superseded = false;
    this.authDenied = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.onStatus?.('connecting', '正在连接本机 VoiceStick…');
    try {
      const ws = new WebSocket(this.wsUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.connected = true;
        this.onStatus?.('handshaking', '等待授权确认…');
      });

      ws.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          const sample = decodeMotionWireSample(ev.data);
          if (sample) this.onSample?.(sample);
          return;
        }
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'auth_required') {
            this.authorized = false;
            this.onStatus?.('auth_required', '请在电脑弹出的 VoiceStick 窗口中点击「允许」');
            this.onAuthRequired?.(msg.origin || window.location.origin);
          } else if (msg.type === 'auth_denied') {
            this.authDenied = true;
            this.authorized = false;
            this.onStatus?.('auth_denied', '已拒绝此网站访问 VoiceStick');
            this.onAuthDenied?.(msg.origin || window.location.origin);
          } else if (msg.type === 'welcome') {
            this.authorized = true;
            this.onStatus?.('connected', '已连接 VoiceStick');
            this.onWelcome?.(msg);
            if (!this.passive && this.desiredRoles.length > 0) {
              this.requestRoles(this.desiredRoles, { swingToJoin: this.swingToJoin });
            }
          } else if (msg.type === 'superseded') {
            this.superseded = true;
            this.connected = false;
            this.authorized = false;
            this.onStatus?.('superseded', '已在另一个标签页接管');
          } else if (msg.type === 'roster' && msg.roster) {
            this.lastRoster = msg.roster;
            this.onRoster?.(msg.roster);
          } else if (msg.type === 'button' && msg.deviceId && msg.button) {
            this.onButton?.(msg);
          } else if (msg.type === 'identify' && msg.deviceId) {
            this.onIdentify?.(msg.deviceId);
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.addEventListener('close', () => {
        this.ws = null;
        this.connected = false;
        this.authorized = false;
        if (!this.superseded && !this.authDenied) {
          this.onStatus?.('disconnected', '未检测到本机 VoiceStick App');
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => this.connect(), 2500);
        }
      });

      ws.addEventListener('error', () => {
        // close event handles reconnect
      });
    } catch {
      this.onStatus?.('disconnected', '无法连接本机 VoiceStick');
    }
  }

  sendJSON(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authorized) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  requestRoles(roles, { swingToJoin = true } = {}) {
    this.passive = false;
    this.desiredRoles = roles;
    this.swingToJoin = swingToJoin;
    this.sendJSON({ roles, swingToJoin });
  }

  assignDevice(deviceId, role = 'racket') {
    this.passive = false;
    const roles = this.desiredRoles.length ? this.desiredRoles : [role];
    this.sendJSON({ roles, assignments: { [role]: deviceId } });
  }

  /**
   * Protocol-exact role binding matching VoiceStickApp MotionBindings.apply:
   * `roles` must only contain 'racket' | 'leftHand' | 'rightHand', and
   * `assignments` must include an entry for EVERY role in `roles` (or be empty `{}`).
   */
  assignRoles(roles, assignments) {
    this.passive = false;
    this.desiredRoles = [...roles];
    this.swingToJoin = false;
    this.sendJSON({ roles, assignments });
  }

  release() {
    this.passive = true;
    this.sendJSON({ action: 'release' });
  }

  disconnect() {
    clearTimeout(this.reconnectTimer);
    this.superseded = true;
    if (this.ws) {
      try {
        this.release();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

/**
 * Turns a 6-axis + 2-button VoiceStick into a living-room remote for menus.
 * - Wrist tilt / flick left-right or up-down -> onStep(-1 | +1)
 * - Primary button press -> onConfirm()
 * - Secondary button press -> onBack()
 */
export class RemoteMenuController {
  constructor({ onStep, onConfirm, onBack, cooldownMs = 360 } = {}) {
    this.onStep = onStep;
    this.onConfirm = onConfirm;
    this.onBack = onBack;
    this.cooldownMs = cooldownMs;
    this.enabled = false;
    this.lastStepMs = 0;
    this.lastButtonMs = 0;
    this.armedAxis = true;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    this.armedAxis = true;
  }

  pushSample(sample) {
    if (!this.enabled || !sample) return;
    const now = performance.now();
    // Board axes: accel[1] / gyro[2] respond intuitively to wrist tilt/turn left-right
    // and accel[0] / gyro[1] respond to pitch up-down.
    const [ax, ay] = sample.accel;
    const [, gy, gz] = sample.gyro;

    // Gentle flick via gyro OR sustained tilt via gravity
    const tiltVal = Math.abs(ay) > Math.abs(ax) ? ay : ax;
    const flickVal = Math.abs(gz) > Math.abs(gy) ? gz : gy;

    if (Math.abs(tiltVal) < 0.25 && Math.abs(flickVal) < 55) {
      this.armedAxis = true;
      return;
    }
    if (!this.armedAxis || now - this.lastStepMs < this.cooldownMs) return;

    if (flickVal > 115 || tiltVal > 0.56) {
      this.lastStepMs = now;
      this.armedAxis = false;
      this.onStep?.(1);
    } else if (flickVal < -115 || tiltVal < -0.56) {
      this.lastStepMs = now;
      this.armedAxis = false;
      this.onStep?.(-1);
    }
  }

  pushButton({ button, action }) {
    if (!this.enabled || action !== 'down') return false;
    const now = performance.now();
    if (now - this.lastButtonMs < 240) return true;
    this.lastButtonMs = now;
    if (button === 'primary') {
      this.onConfirm?.();
      return true;
    }
    if (button === 'secondary') {
      this.onBack?.();
      return true;
    }
    return false;
  }
}
