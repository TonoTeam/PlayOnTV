// VoiceStick 6-Axis Gyro Air-Mouse (shared/air-mouse.js)
// Athletic Living-Room Motion Pointer (wide arm-sweep feel, kinetic trail, zero layout shift):
// 1. World-gravity orthogonal angular velocity projection + 1-Euro adaptive low-pass filter
// 2. Wide athletic physical sweep range (~64 deg full-screen default) + progressive sweep curve
// 3. Bold 44px living-room cursor with velocity-aligned stretch glow & 4-node GPU comet trail
// 4. Pure direct hit-box activation (`.vs-air-hover`) + 80ms click-lookback stabilization

const SETTINGS_KEY = 'voicestick_airmouse_cfg_v3';

export const AIR_MOUSE_PRESETS = {
  precise: { label: '全身大摆', pxPerDegX: 14, pxPerDegY: 11, accel: 0.22 },
  balanced: { label: '运动大摆', pxPerDegX: 20, pxPerDegY: 16, accel: 0.32 },
  agile: { label: '轻快灵动', pxPerDegX: 32, pxPerDegY: 24, accel: 0.48 },
};

const TRAIL_COUNT = 4;

const CLICKABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  '[role="button"]',
  '[data-vs-target]',
  '.cell__link',
  '.game-card.playable',
  'input[type="range"]',
  'input[type="checkbox"]',
].join(', ');

// Classic 1-Euro Filter (Casiez et al., CHI 2012)
class OneEuroFilter {
  constructor(minCutoff = 1.8, beta = 0.045, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
  }
  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
  }
  _alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(0.001, dt));
  }
  filter(x, dt) {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(0.002, dt);
    const ad = this._alpha(this.dCutoff, dt);
    const edx = this.dxPrev + ad * (dx - this.dxPrev);
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this._alpha(cutoff, dt);
    const out = this.xPrev + a * (x - this.xPrev);
    this.xPrev = out;
    this.dxPrev = edx;
    return out;
  }
}

export class AirMouseController {
  constructor({
    onClick,
    onSecondary,
    autoScroll = true,
    clickSelector = '',
  } = {}) {
    this.onClick = onClick;
    this.onSecondary = onSecondary;
    this.autoScroll = autoScroll;
    this.clickSelector = clickSelector ? `${CLICKABLE_SELECTOR}, ${clickSelector}` : CLICKABLE_SELECTOR;

    const saved = this._loadConfig();
    this.pxPerDegX = saved.pxPerDegX ?? AIR_MOUSE_PRESETS.balanced.pxPerDegX;
    this.pxPerDegY = saved.pxPerDegY ?? AIR_MOUSE_PRESETS.balanced.pxPerDegY;
    this.accelStrength = saved.accel ?? AIR_MOUSE_PRESETS.balanced.accel;
    this.invertX = Boolean(saved.invertX);
    this.invertY = Boolean(saved.invertY);
    this.deadzoneDps = 1.25;

    this.enabled = false;
    this.x = window.innerWidth * 0.5;
    this.y = window.innerHeight * 0.5;
    this.visX = this.x;
    this.visY = this.y;
    this.cursorState = 'free'; // 'free' | 'active' | 'press'
    this.hoveredEl = null;

    this.lastClickMs = 0;
    this.clickFreezeUntil = 0;
    this._enabledAt = 0;
    this._pxSpeed = 0;

    // Kinetic motion state for directional stretch & comet trail
    this._velX = 0;
    this._velY = 0;
    this._smoothSpeed = 0;
    this._motionAngle = 0;
    this._lastSampleMs = 0;
    this._lastRenderMs = 0;
    this._trail = Array.from({ length: TRAIL_COUNT }, () => ({ x: this.x, y: this.y }));
    this._trailEls = [];
    this._haloEl = null;

    // Dwell tracking for smart preloading (`vs:aim-dwell`)
    this._dwellTarget = null;
    this._dwellStartMs = 0;
    this._dwellDispatched = false;

    this.filterX = new OneEuroFilter(1.8, 0.045, 1.0);
    this.filterY = new OneEuroFilter(1.8, 0.045, 1.0);

    // 180 ms history ring buffer for click-press stabilization
    this.history = [];
    this.telemetry = { rawHoriz: 0, rawVert: 0, dtMs: 10, gripAngleDeg: 0 };

    this._rafScheduled = false;
    this._mountCursor();

    window.addEventListener('resize', () => {
      this.x = Math.max(12, Math.min(window.innerWidth - 12, this.x));
      this.y = Math.max(12, Math.min(window.innerHeight - 12, this.y));
      this._snapVisualToCurrent();
      this._scheduleRender();
    });

    window.addEventListener('blur', () => this._resetTransient());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this._resetTransient();
    });
  }

  _loadConfig() {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    } catch {
      return {};
    }
  }

  _saveConfig() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        pxPerDegX: this.pxPerDegX,
        pxPerDegY: this.pxPerDegY,
        accel: this.accelStrength,
        invertX: this.invertX,
        invertY: this.invertY,
      }));
    } catch {}
  }

  applyPreset(name) {
    const p = AIR_MOUSE_PRESETS[name];
    if (!p) return;
    this.pxPerDegX = p.pxPerDegX;
    this.pxPerDegY = p.pxPerDegY;
    this.accelStrength = p.accel;
    this._saveConfig();
  }

  setConfig({ pxPerDegX, pxPerDegY, accel, invertX, invertY } = {}) {
    if (typeof pxPerDegX === 'number') this.pxPerDegX = Math.max(8, Math.min(80, pxPerDegX));
    if (typeof pxPerDegY === 'number') this.pxPerDegY = Math.max(8, Math.min(70, pxPerDegY));
    if (typeof accel === 'number') this.accelStrength = Math.max(0, Math.min(1.2, accel));
    if (typeof invertX === 'boolean') this.invertX = invertX;
    if (typeof invertY === 'boolean') this.invertY = invertY;
    this._saveConfig();
  }

  _mountCursor() {
    const existing = document.getElementById('vs-air-cursor');
    if (existing) {
      this.cursorEl = existing;
      this._haloEl = existing.querySelector('.vs-air-cursor-halo');
      this._trailEls = Array.from(document.querySelectorAll('.vs-air-trail'));
      return;
    }
    const style = document.createElement('style');
    style.id = 'vs-air-cursor-style';
    style.textContent = `
      .vs-air-trail {
        position: fixed;
        left: 0;
        top: 0;
        z-index: 9998;
        width: 28px;
        height: 28px;
        margin: -14px 0 0 -14px;
        border-radius: 50%;
        pointer-events: none;
        will-change: transform, opacity;
        background: radial-gradient(circle, rgba(56, 232, 255, 0.58) 0%, rgba(56, 189, 248, 0.18) 55%, rgba(56, 189, 248, 0) 100%);
        opacity: 0;
      }
      .vs-air-trail[hidden] {
        display: none !important;
      }
      .vs-air-cursor {
        position: fixed;
        left: 0;
        top: 0;
        z-index: 9999;
        width: 44px;
        height: 44px;
        margin: -22px 0 0 -22px;
        border-radius: 50%;
        pointer-events: none;
        will-change: transform;
        opacity: 0.96;
      }
      .vs-air-cursor-halo {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        will-change: transform;
      }
      .vs-air-cursor-ring {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 3px solid #F4F7FB;
        background: radial-gradient(circle, rgba(56, 232, 255, 0.16) 0%, rgba(56, 189, 248, 0) 68%);
        box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.65), 0 0 18px rgba(56, 189, 248, 0.42);
        transition: border-color 110ms ease, transform 130ms cubic-bezier(0.22, 1.4, 0.36, 1), box-shadow 110ms ease, background 110ms ease;
      }
      .vs-air-cursor-dot {
        position: absolute;
        left: 50%;
        top: 50%;
        width: 9px;
        height: 9px;
        margin: -4.5px 0 0 -4.5px;
        border-radius: 50%;
        background: #F4F7FB;
        box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.68), 0 0 10px rgba(255, 255, 255, 0.65);
        transition: background-color 110ms ease, transform 120ms cubic-bezier(0.22, 1.4, 0.36, 1);
      }
      /* Crisp athletic spring pop on interactive cards & buttons */
      .vs-air-cursor[data-state="active"] .vs-air-cursor-ring {
        border-color: #38E8FF;
        transform: scale(1.18);
        background: radial-gradient(circle, rgba(52, 245, 168, 0.22) 0%, rgba(56, 232, 255, 0.04) 70%);
        box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.72), 0 0 24px rgba(56, 232, 255, 0.72);
      }
      .vs-air-cursor[data-state="active"] .vs-air-cursor-dot {
        background: #34F5A8;
        transform: scale(1.15);
      }
      .vs-air-cursor[data-state="press"] .vs-air-cursor-ring {
        transform: scale(0.80);
        border-color: #34F5A8;
      }
      .vs-air-cursor[data-state="press"] .vs-air-cursor-dot {
        transform: scale(0.78);
        background: #34F5A8;
      }
      .vs-air-cursor[hidden] {
        display: none !important;
      }
      /* Zero-layout-shift default highlight (outline never changes box geometry or reflows!) */
      :where(.vs-air-hover):not(.cell__link) {
        outline: 2.5px solid #38E8FF;
        outline-offset: 3px;
      }
      .vs-air-ripple {
        position: fixed;
        z-index: 9998;
        width: 22px;
        height: 22px;
        margin: -11px 0 0 -11px;
        border-radius: 50%;
        border: 3px solid #38E8FF;
        pointer-events: none;
        animation: vsAirRipple 0.34s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
      @keyframes vsAirRipple {
        from { transform: scale(1); opacity: 0.92; }
        to { transform: scale(3.4); opacity: 0; }
      }
    `;
    document.head.appendChild(style);

    this._trailEls = [];
    for (let i = 0; i < TRAIL_COUNT; i++) {
      const t = document.createElement('div');
      t.className = 'vs-air-trail';
      t.hidden = true;
      document.body.appendChild(t);
      this._trailEls.push(t);
    }

    const el = document.createElement('div');
    el.id = 'vs-air-cursor';
    el.className = 'vs-air-cursor';
    el.dataset.state = 'free';
    el.hidden = true;
    el.innerHTML = '<span class="vs-air-cursor-halo"><span class="vs-air-cursor-ring"></span></span><span class="vs-air-cursor-dot"></span>';
    document.body.appendChild(el);
    this.cursorEl = el;
    this._haloEl = el.querySelector('.vs-air-cursor-halo');
  }

  _snapVisualToCurrent() {
    this.visX = this.x;
    this.visY = this.y;
    this._velX = 0;
    this._velY = 0;
    this._smoothSpeed = 0;
    for (let i = 0; i < this._trail.length; i++) {
      this._trail[i].x = this.x;
      this._trail[i].y = this.y;
    }
  }

  _resetTransient() {
    this.filterX.reset();
    this.filterY.reset();
    this.history = [];
    this._pxSpeed = 0;
    this._velX = 0;
    this._velY = 0;
    this._smoothSpeed = 0;
    this._clearHover();
  }

  setEnabled(flag) {
    const next = Boolean(flag);
    if (this.enabled === next) return;
    this.enabled = next;
    this._resetTransient();
    if (this.cursorEl) this.cursorEl.hidden = !next;
    for (const el of this._trailEls) {
      el.hidden = !next;
      if (!next) el.style.opacity = '0';
    }
    if (next) {
      this._enabledAt = performance.now();
      this.focusPrimaryOrCenter();
    }
  }

  focusPrimaryOrCenter() {
    const primaryBtn = this._findVisibleOverlayPrimaryBtn();
    if (primaryBtn) {
      const r = primaryBtn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        this.x = Math.max(12, Math.min(window.innerWidth - 12, r.left + r.width * 0.5));
        this.y = Math.max(12, Math.min(window.innerHeight - 12, r.top + r.height * 0.5));
        this._snapVisualToCurrent();
        this.filterX.reset();
        this.filterY.reset();
        this.history = [];
        this._setHovered(primaryBtn, performance.now());
        this._scheduleRender();
        return;
      }
    }
    this.center();
  }

  center() {
    this.x = window.innerWidth * 0.5;
    this.y = window.innerHeight * 0.5;
    this._snapVisualToCurrent();
    this.filterX.reset();
    this.filterY.reset();
    this.history = [];
    this._scheduleRender();
  }

  pushTracker(tracker, nowMs = performance.now()) {
    if (!this.enabled || !tracker) return;

    const dt = Math.max(0.002, Math.min(0.05, tracker.lastDt || 0.01));
    const [gx, gy, gz] = tracker.gyro;
    const [gex, gey, gez] = tracker.gEst || [0, 1, 0];

    const yawWorld = gx * gex + gy * gey + gz * gez;
    const uprightFactor = Math.max(0, Math.min(1, gey));
    const rawHoriz = yawWorld + 0.58 * uprightFactor * gz;

    let rx = 1 - gex * gex;
    let ry = -gex * gey;
    let rz = -gex * gez;
    let rLen = Math.hypot(rx, ry, rz);
    if (rLen < 0.25) {
      rx = -gey; ry = gex; rz = 0;
      rLen = Math.hypot(rx, ry, rz) || 1;
    }
    const rawVert = (gx * rx + gy * ry + gz * rz) / rLen;

    this.telemetry.rawHoriz = rawHoriz;
    this.telemetry.rawVert = rawVert;
    this.telemetry.dtMs = Math.round(dt * 1000);
    this.telemetry.gripAngleDeg = Math.round(Math.acos(Math.max(-1, Math.min(1, gey))) * 180 / Math.PI);

    if (nowMs < this.clickFreezeUntil) return;

    const fHoriz = this.filterX.filter(rawHoriz, dt);
    const fVert = this.filterY.filter(rawVert, dt);

    const dz = this.deadzoneDps;
    const wx = Math.abs(fHoriz) < dz ? 0 : (Math.abs(fHoriz) - dz) * Math.sign(fHoriz);
    const wy = Math.abs(fVert) < dz ? 0 : (Math.abs(fVert) - dz) * Math.sign(fVert);

    const angSpeed = Math.hypot(wx, wy);
    const precisionScale = angSpeed < 18 ? (0.78 + 0.22 * (angSpeed / 18)) : 1.0;
    const sweepBoost = 1 + this.accelStrength * Math.min(1.15, Math.max(0, (angSpeed - 55) / 170));
    const curve = precisionScale * sweepBoost;

    const vwScale = Math.max(0.85, window.innerWidth / 1280);
    const vhScale = Math.max(0.85, window.innerHeight / 800);
    const signX = this.invertX ? 1 : -1;
    const signY = this.invertY ? 1 : -1;

    // Pure 1:1 free motion with wide athletic sweep arc — NO hover drag, NO magnetic lock!
    const dx = signX * wx * dt * this.pxPerDegX * vwScale * curve;
    const dy = signY * wy * dt * this.pxPerDegY * vhScale * curve;

    const nextX = Math.max(12, Math.min(window.innerWidth - 12, this.x + dx));
    const nextY = Math.max(12, Math.min(window.innerHeight - 12, this.y + dy));
    const stepX = nextX - this.x;
    const stepY = nextY - this.y;
    const vx = stepX / dt;
    const vy = stepY / dt;
    const speed = Math.hypot(vx, vy);
    this._pxSpeed = speed;
    this._velX = this._velX * 0.65 + vx * 0.35;
    this._velY = this._velY * 0.65 + vy * 0.35;
    this._smoothSpeed = this._smoothSpeed * 0.72 + speed * 0.28;
    if (speed > 45) {
      this._motionAngle = Math.atan2(this._velY, this._velX);
    }
    this._lastSampleMs = nowMs;
    this.x = nextX;
    this.y = nextY;

    this.history.push({ t: nowMs, x: this.x, y: this.y });
    while (this.history.length > 2 && nowMs - this.history[0].t > 190) {
      this.history.shift();
    }

    // Smooth edge auto-scroll on scrollable pages (Lobby)
    if (this.autoScroll && document.documentElement.scrollHeight > window.innerHeight + 20) {
      const edgePx = Math.min(84, window.innerHeight * 0.11);
      if (this.y < edgePx) {
        const strength = (edgePx - this.y) / edgePx;
        window.scrollBy(0, -strength * 520 * dt);
      } else if (this.y > window.innerHeight - edgePx) {
        const strength = (this.y - (window.innerHeight - edgePx)) / edgePx;
        window.scrollBy(0, strength * 520 * dt);
      }
    }

    this._scheduleRender();
  }

  _scheduleRender() {
    if (this._rafScheduled) return;
    this._rafScheduled = true;
    requestAnimationFrame((frameNow) => {
      this._rafScheduled = false;
      const now = frameNow || performance.now();
      const dtSec = this._lastRenderMs > 0 ? Math.max(0.004, Math.min(0.05, (now - this._lastRenderMs) / 1000)) : 0.016;
      this._lastRenderMs = now;

      this._updateHover(now);
      if (!this.cursorEl) return;

      // Decay kinetic speed smoothly when stationary so trail/stretch settle cleanly to rest
      if (now - this._lastSampleMs > 35) {
        const decay = Math.exp(-dtSec * 16);
        this._velX *= decay;
        this._velY *= decay;
        this._smoothSpeed *= decay;
      }

      // Exact 1:1 aiming position — NO magnetic center pull!
      this.visX = this.x;
      this.visY = this.y;
      this.cursorEl.dataset.state = this.cursorState;
      this.cursorEl.style.transform = `translate3d(${this.visX.toFixed(1)}px, ${this.visY.toFixed(1)}px, 0)`;

      // Velocity-aligned aerodynamic stretch on outer halo (center dot stays exact!)
      const energy = Math.min(1, Math.max(0, (this._smoothSpeed - 90) / 1500));
      if (this._haloEl) {
        if (energy > 0.015) {
          const sx = 1 + energy * 0.34;
          const sy = 1 - energy * 0.12;
          this._haloEl.style.transform = `rotate(${this._motionAngle.toFixed(3)}rad) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
        } else {
          this._haloEl.style.transform = 'none';
        }
      }

      // 4-node GPU comet trail following sweep trajectory
      let trailDistMax = 0;
      const followRate = 1 - Math.exp(-dtSec * 28);
      let leadX = this.visX;
      let leadY = this.visY;
      for (let i = 0; i < this._trail.length; i++) {
        const pt = this._trail[i];
        const stepFollow = followRate * (1 - i * 0.14);
        pt.x += (leadX - pt.x) * stepFollow;
        pt.y += (leadY - pt.y) * stepFollow;
        const d = Math.hypot(this.visX - pt.x, this.visY - pt.y);
        if (d > trailDistMax) trailDistMax = d;

        const el = this._trailEls[i];
        if (el) {
          const visAlpha = energy * (0.58 - i * 0.12) * Math.min(1, d / 8);
          if (visAlpha > 0.015 && this.enabled) {
            const scale = Math.max(0.32, (0.92 - i * 0.16) * (0.85 + energy * 0.35));
            el.style.opacity = visAlpha.toFixed(3);
            el.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
          } else {
            el.style.opacity = '0';
          }
        }
        leadX = pt.x;
        leadY = pt.y;
      }

      // Keep animating only while comet trail / velocity stretch are still settling
      if (this.enabled && (this._smoothSpeed > 18 || trailDistMax > 1.2)) {
        this._scheduleRender();
      }
    });
  }

  _clearHover() {
    if (this.hoveredEl) {
      this.hoveredEl.classList.remove('vs-air-hover');
      this.hoveredEl = null;
    }
    this._dwellTarget = null;
    this._dwellDispatched = false;
    if (this.cursorState !== 'press') this.cursorState = 'free';
  }

  _setHovered(el, nowMs = performance.now()) {
    if (this.hoveredEl === el) return;
    if (this.hoveredEl) this.hoveredEl.classList.remove('vs-air-hover');
    this.hoveredEl = el;
    if (el) {
      el.classList.add('vs-air-hover');
      this._dwellTarget = el;
      this._dwellStartMs = nowMs;
      this._dwellDispatched = false;
      if (this.cursorState !== 'press') this.cursorState = 'active';
    } else if (this.cursorState !== 'press') {
      this.cursorState = 'free';
    }
  }

  _findDirectClickableAt(x, y) {
    const stack = document.elementsFromPoint(x, y);
    for (const el of stack) {
      if (el.id === 'vs-air-cursor' || el.classList?.contains('vs-air-ripple') || el.classList?.contains('vs-air-trail')) continue;
      const target = el.closest(this.clickSelector);
      if (target && !target.disabled && !target.hidden) {
        const s = getComputedStyle(target);
        if (s.display !== 'none' && s.visibility !== 'hidden' && s.pointerEvents !== 'none') {
          return target;
        }
      }
    }
    return null;
  }

  _updateHover(nowMs = performance.now()) {
    // Pure slot hit-test: over slot -> active; off slot -> free (zero magnetic snap!)
    const direct = this._findDirectClickableAt(this.x, this.y);
    if (direct) {
      this._setHovered(direct, nowMs);
      if (!this._dwellDispatched && this._dwellTarget === direct && nowMs - this._dwellStartMs >= 280) {
        this._dwellDispatched = true;
        direct.dispatchEvent(new CustomEvent('vs:aim-dwell', {
          bubbles: true,
          detail: { target: direct, x: this.x, y: this.y },
        }));
      }
    } else {
      this._clearHover();
    }
  }

  _spawnRipple(x, y) {
    const r = document.createElement('div');
    r.className = 'vs-air-ripple';
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    document.body.appendChild(r);
    setTimeout(() => r.remove(), 320);
  }

  _getStabilizedClickPoint(nowMs) {
    if (this.history.length < 2) return { x: this.x, y: this.y };
    let best = null;
    let bestDiff = Infinity;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const h = this.history[i];
      const age = nowMs - h.t;
      if (age >= 50 && age <= 120) {
        const diff = Math.abs(age - 80);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = h;
        }
      }
    }
    if (best && Math.hypot(best.x - this.x, best.y - this.y) < 90) {
      return { x: best.x, y: best.y };
    }
    return { x: this.x, y: this.y };
  }

  _findVisibleOverlayPrimaryBtn() {
    const selectors = [
      '.vs-quick-overlay:not([hidden]) .vs-primary-btn',
      '.vs-overlay:not([hidden]) .vs-primary-btn',
      '.vs-overlay:not([hidden]) button[id*="start"]',
      '.vs-overlay:not([hidden]) button[id*="replay"]',
      '.vs-overlay:not([hidden]) button[id*="continue"]',
      '.vs-overlay:not([hidden]) button[id*="close"]',
    ];
    for (const sel of selectors) {
      const list = document.querySelectorAll(sel);
      for (let i = list.length - 1; i >= 0; i--) {
        const btn = list[i];
        if (!btn.hidden && !btn.disabled && getComputedStyle(btn).display !== 'none') {
          const parentOverlay = btn.closest('.vs-overlay, .vs-quick-overlay');
          if (!parentOverlay || (!parentOverlay.hidden && getComputedStyle(parentOverlay).display !== 'none')) {
            return btn;
          }
        }
      }
    }
    return null;
  }

  pushButton({ button, action }) {
    if (!this.enabled || action !== 'down') return false;
    const now = performance.now();

    if (button === 'primary' && now - this._enabledAt < 320) return true;
    if (now - this.lastClickMs < 180) return true;
    this.lastClickMs = now;

    if (button === 'primary') {
      const pt = this._getStabilizedClickPoint(now);
      this.clickFreezeUntil = now + 75;
      this.cursorState = 'press';
      this._scheduleRender();
      setTimeout(() => {
        if (this.cursorState === 'press') {
          this.cursorState = this.hoveredEl ? 'active' : 'free';
          this._scheduleRender();
        }
      }, 80);

      this._spawnRipple(this.x, this.y);

      const target = this.hoveredEl || this._findDirectClickableAt(pt.x, pt.y);
      if (target) {
        if (this.onClick?.(target) !== false) {
          target.click();
        }
        return true;
      }

      const fallbackBtn = this._findVisibleOverlayPrimaryBtn();
      if (fallbackBtn) {
        if (this.onClick?.(fallbackBtn) !== false) {
          fallbackBtn.click();
        }
        return true;
      }
      return false;
    }

    if (button === 'secondary') {
      if (this.onSecondary?.() !== false) {
        this.focusPrimaryOrCenter();
      }
      return true;
    }
    return false;
  }
}
