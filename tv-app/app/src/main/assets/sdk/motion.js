// SPDX-License-Identifier: MIT
/* PlayOnTV Motion & Runtime SDK v1 (Chrome 66 / ES5+ compatible)
 * Connects to the local VoiceStick / Phone IMU bridge on ws://127.0.0.1:47892
 * and exposes clean callbacks for motion games & TV web apps.
 */
(function (global) {
  'use strict';

  var ACCEL_LSB_PER_G = 8192.0;
  var GYRO_LSB_PER_DPS = 16.384;
  var WS_URL = 'ws://127.0.0.1:47892';

  function bytesToUuid(dv, offset) {
    var hex = '';
    for (var i = 0; i < 16; i++) {
      var b = dv.getUint8(offset + i);
      hex += (b < 16 ? '0' : '') + b.toString(16);
      if (i === 3 || i === 5 || i === 7 || i === 9) hex += '-';
    }
    return hex.toUpperCase();
  }

  function connect(opts) {
    opts = opts || {};
    var roles = Array.isArray(opts.roles) && opts.roles.length ? opts.roles : ['racket'];
    var swingToJoin = opts.swingToJoin !== false;
    var onFrame = typeof opts.onFrame === 'function' ? opts.onFrame : null;
    var onButton = typeof opts.onButton === 'function' ? opts.onButton : null;
    var onRoster = typeof opts.onRoster === 'function' ? opts.onRoster : null;
    var onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : null;

    var ws = null;
    var closed = false;
    var retryTimer = null;
    var idToRole = {};
    var lastRoster = null;

    function sendJson(obj) {
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify(obj)); } catch (e) {}
      }
    }

    function openSocket() {
      if (closed) return;
      try {
        ws = new WebSocket(WS_URL);
        ws.binaryType = 'arraybuffer';
      } catch (e) {
        scheduleRetry();
        return;
      }

      ws.onopen = function () {
        if (onStatus) onStatus('connected');
        sendJson({ type: 'session', roles: roles, swingToJoin: swingToJoin });
      };

      ws.onmessage = function (ev) {
        if (typeof ev.data === 'string') {
          var msg = null;
          try { msg = JSON.parse(ev.data); } catch (e) { return; }
          if (!msg || !msg.type) return;

          if (msg.type === 'roster' && msg.roster) {
            lastRoster = msg.roster;
            idToRole = {};
            var assigns = msg.roster.assignments || {};
            var keys = Object.keys(assigns);
            for (var i = 0; i < keys.length; i++) {
              var r = keys[i];
              var devId = assigns[r];
              if (devId) idToRole[String(devId).toUpperCase()] = r;
            }
            // Auto-assign first available devices if single role and not yet bound
            var devs = msg.roster.devices || [];
            if (keys.length === 0 && devs.length > 0) {
              var auto = {};
              for (var j = 0; j < roles.length && j < devs.length; j++) {
                auto[roles[j]] = devs[j].id;
              }
              if (Object.keys(auto).length === roles.length) {
                sendJson({ type: 'session', roles: roles, assignments: auto });
              }
            }
            if (onRoster) onRoster(msg.roster, idToRole);
          } else if (msg.type === 'button' && onButton) {
            var did = String(msg.deviceId || '').toUpperCase();
            var role = idToRole[did] || roles[0];
            onButton(role, msg.button || 'primary', msg.action || 'down', msg.timestamp_ms || Date.now());
          }
          return;
        }

        // 36-byte MotionWire binary frame
        if (ev.data && ev.data.byteLength === 36 && onFrame) {
          var dv = new DataView(ev.data);
          if (dv.getUint8(0) !== 0x01 || dv.getUint8(1) !== 0x11) return;
          var seq = dv.getUint16(2, true);
          var ts = dv.getUint32(4, true);
          var ax = dv.getInt16(8, true) / ACCEL_LSB_PER_G;
          var ay = dv.getInt16(10, true) / ACCEL_LSB_PER_G;
          var az = dv.getInt16(12, true) / ACCEL_LSB_PER_G;
          var gx = dv.getInt16(14, true) / GYRO_LSB_PER_DPS;
          var gy = dv.getInt16(16, true) / GYRO_LSB_PER_DPS;
          var gz = dv.getInt16(18, true) / GYRO_LSB_PER_DPS;
          var devUuid = bytesToUuid(dv, 20);
          var roleName = idToRole[devUuid] || roles[0];
          var speed = Math.sqrt(gx * gx + gy * gy + gz * gz);
          onFrame(roleName, {
            seq: seq,
            ts: ts,
            ax: ax, ay: ay, az: az,
            gx: gx, gy: gy, gz: gz,
            speed: speed,
            deviceId: devUuid
          });
        }
      };

      ws.onclose = function () {
        if (onStatus) onStatus('disconnected');
        scheduleRetry();
      };
      ws.onerror = function () {
        try { ws.close(); } catch (e) {}
      };
    }

    function scheduleRetry() {
      if (closed || retryTimer) return;
      retryTimer = setTimeout(function () {
        retryTimer = null;
        openSocket();
      }, 1200);
    }

    openSocket();

    return {
      getRoster: function () { return lastRoster; },
      requestSwingToJoin: function (nextRoles) {
        if (Array.isArray(nextRoles) && nextRoles.length) roles = nextRoles;
        sendJson({ type: 'session', roles: roles, swingToJoin: true });
      },
      close: function () {
        closed = true;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        if (ws) { try { ws.close(); } catch (e) {} ws = null; }
      }
    };
  }

  function exitToLobby() {
    if (global.__vsNative && typeof global.__vsNative.exit === 'function') {
      global.__vsNative.exit();
    } else {
      global.location.href = '/';
    }
  }

  function reportPerf(stats) {
    if (global.__vsNative && typeof global.__vsNative.reportPerf === 'function') {
      try { global.__vsNative.reportPerf(JSON.stringify(stats || {})); } catch (e) {}
    }
  }

  global.PlayOnTVMotion = {
    connect: connect,
    exit: exitToLobby,
    reportPerf: reportPerf
  };
  global.PlayOnTV = global.PlayOnTV || {
    motion: global.PlayOnTVMotion,
    exit: exitToLobby,
    reportPerf: reportPerf
  };
  if (global.__VS_THREE__ && !global.THREE) {
    global.THREE = global.__VS_THREE__;
  }
})(window);
