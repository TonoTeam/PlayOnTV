// SPDX-License-Identifier: MIT
/* PlayOnTV W3C Standard Input Bridge (Chrome 66 / ES5+ compatible)
 * Bridges Cemuhook DSU controllers (UDP 26760) to standard browser Web APIs:
 *   1. navigator.getGamepads()   (W3C Standard Gamepad, 17 buttons + 4 axes, slots 0..3)
 *   2. window 'devicemotion'     (W3C DeviceMotionEvent: accelerationIncludingGravity + rotationRate)
 *   3. window 'deviceorientation' (W3C DeviceOrientationEvent: fused alpha / beta / gamma)
 * Zero extra sockets — polls native snapshot synchronously on requestAnimationFrame.
 */
(function (global) {
  'use strict';
  if (global.__playOnTvW3cBridge) return;
  global.__playOnTvW3cBridge = true;

  var nativeGetGamepads = (navigator && typeof navigator.getGamepads === 'function')
    ? navigator.getGamepads.bind(navigator)
    : function () { return []; };

  var virtualPads = [null, null, null, null];
  var connectedSlots = {};

  function makePadObject(slot, p, ts) {
    var btns = [];
    var rawB = p.b || [];
    for (var i = 0; i < 17; i++) {
      var val = rawB[i] || 0;
      btns.push({ pressed: val > 0.5, touched: val > 0.05, value: val });
    }
    var rawA = p.a || [0, 0, 0, 0];
    return {
      id: p.id || ('DSU Standard Gamepad (Slot ' + slot + ')'),
      index: slot,
      connected: true,
      timestamp: ts,
      mapping: 'standard',
      axes: [rawA[0] || 0, rawA[1] || 0, rawA[2] || 0, rawA[3] || 0],
      buttons: btns
    };
  }

  function dispatchGamepadEvent(type, pad) {
    try {
      var ev = new Event(type);
      ev.gamepad = pad;
      global.dispatchEvent(ev);
    } catch (e) {}
  }

  function dispatchMotion(acc, gyro) {
    try {
      var ev = new Event('devicemotion');
      ev.accelerationIncludingGravity = { x: acc[0] || 0, y: acc[1] || 0, z: acc[2] || 0 };
      ev.acceleration = { x: acc[0] || 0, y: acc[1] || 0, z: (acc[2] || 0) - 9.81 };
      ev.rotationRate = { alpha: gyro[1] || 0, beta: gyro[0] || 0, gamma: gyro[2] || 0 };
      ev.interval = 16.67;
      global.dispatchEvent(ev);
    } catch (e) {}
  }

  function dispatchOrientation(ori) {
    try {
      var ev = new Event('deviceorientation');
      ev.alpha = ori[0] || 0;
      ev.beta = ori[1] || 0;
      ev.gamma = ori[2] || 0;
      ev.absolute = false;
      global.dispatchEvent(ev);
    } catch (e) {}
  }

  // Override navigator.getGamepads() so standard GitHub / Three.js games read DSU controllers natively!
  if (navigator) {
    try {
      navigator.getGamepads = function () {
        var real = [];
        try {
          var list = nativeGetGamepads();
          for (var i = 0; i < list.length; i++) real.push(list[i]);
        } catch (e) {}
        var out = [null, null, null, null];
        for (var s = 0; s < 4; s++) {
          out[s] = virtualPads[s] || real[s] || null;
        }
        return out;
      };
    } catch (e) {}
  }

  function disconnectMissing(seen) {
    for (var k = 0; k < 4; k++) {
      if (connectedSlots[k] && (!seen || !seen[k])) {
        var oldPad = virtualPads[k];
        virtualPads[k] = null;
        connectedSlots[k] = false;
        if (oldPad) {
          oldPad.connected = false;
          dispatchGamepadEvent('gamepaddisconnected', oldPad);
        }
      }
    }
  }

  function tick() {
    if (global.__vsNative && typeof global.__vsNative.pollW3cInput === 'function') {
      var raw = '';
      try { raw = global.__vsNative.pollW3cInput(); } catch (e) {}
      if (raw) {
        var snap = null;
        try { snap = JSON.parse(raw); } catch (e) {}
        if (snap && snap.pads && snap.pads.length) {
          var seen = {};
          var now = performance.now();
          for (var i = 0; i < snap.pads.length; i++) {
            var p = snap.pads[i];
            var slot = p.slot || 0;
            if (slot < 0 || slot > 3) continue;
            seen[slot] = true;
            var padObj = makePadObject(slot, p, now);
            var wasConnected = !!connectedSlots[slot];
            virtualPads[slot] = padObj;
            connectedSlots[slot] = true;
            if (!wasConnected) dispatchGamepadEvent('gamepadconnected', padObj);
            if (i === 0) {
              if (p.acc && p.gyro) dispatchMotion(p.acc, p.gyro);
              if (p.ori) dispatchOrientation(p.ori);
            }
          }
          disconnectMissing(seen);
        } else {
          disconnectMissing(null);
        }
      } else {
        disconnectMissing(null);
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})(window);
