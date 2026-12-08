// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.mobiledebugkit.DebugTelemetry
import com.tonoteam.playontv.protocol.PhoneImuCodec
import com.tonoteam.playontv.protocol.Rfc6455Codec
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketAddress
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * External Phone IMU LAN Receiver for PlayOnTV.
 *
 * Accepts 6-axis gravity/accelerometer + gyroscope + virtual buttons from any external iOS/Android
 * app over LAN without requiring BLE:
 * - WebSocket server on ws://0.0.0.0:47893 (JSON hello/imu/button/ping + 40B binary 0x02 0x21)
 * - UDP socket on udp://0.0.0.0:47894 (40B binary 0x02 0x21 + JSON UTF-8 imu/button/ping)
 *
 * Normalizes coordinate frames (phone_portrait -> StickS3 board) & units (g or m/s2, dps or rad/s)
 * and feeds VoiceStickProtocol.ImuSample straight into MotionWebSocketServer.
 */
class PhoneImuReceiver(
    val wsPort: Int = WS_PORT,
    val udpPort: Int = UDP_PORT
) {
    companion object {
        private const val TAG = "PhoneImuReceiver"
        const val WS_PORT = 47893
        const val UDP_PORT = 47894
        private const val THREAD_POOL_SIZE = 12
        private const val MAX_WS_CONNECTIONS = 10
        private const val MAX_SESSIONS = 8
        private const val MAX_DEVICE_NAME_LEN = 32
        private const val UDP_REPLY_MIN_INTERVAL_MS = 200L
        private const val MAX_UDP_RATE_LIMIT_ENTRIES = 64
        private const val BIND_RETRIES = 3
        private const val BIND_RETRY_DELAY_MS = 250L
        private const val IDLE_TIMEOUT_MS = 5_000L
        private const val G_TO_MS2 = 9.80665
        private const val RAD_TO_DEG = 57.29577951308232
        private const val BINARY_MAGIC = 0x02
        private const val BINARY_TYPE_IMU = 0x21
        private const val BINARY_FRAME_LEN = 40
    }

    interface Listener {
        fun onPhoneDevicesChanged(devices: List<VoiceStickBleManager.ConnectedStickInfo>)
        fun onPhoneImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double)
        fun onPhoneButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long)
        fun onPhoneIdentify(deviceId: UUID)
    }

    var listener: Listener? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private val lifecycleLock = Any()
    private val sessionCreateLock = Any()

    @Volatile
    private var executor: ExecutorService? = null
    @Volatile
    private var running = false
    @Volatile
    private var wsServerSocket: ServerSocket? = null
    @Volatile
    private var udpSocket: DatagramSocket? = null

    private val activeWsConnections = AtomicInteger(0)
    private val sessionsById = ConcurrentHashMap<UUID, PhoneSession>()
    private val assignedRoles = ConcurrentHashMap<UUID, Pair<String?, String>>()
    private val lastButtonEdgeMs = ConcurrentHashMap<String, Long>()
    private val lastUdpReplyMsByIp = ConcurrentHashMap<String, Long>()
    private val devicesNotifyScheduled = AtomicBoolean(false)

    private val watchdogRunnable = object : Runnable {
        override fun run() {
            if (!running) return
            expireIdleSessions()
            mainHandler.postDelayed(this, 1000L)
        }
    }

    private class PhoneSession(
        val id: UUID,
        name: String,
        remoteIp: String,
        transport: String,
        defaultAxes: String = "phone_portrait",
        sampleRateHz: Int = 100
    ) {
        val lock = Any()

        var name: String = name
        var remoteIp: String = remoteIp
        var transport: String = transport
        var defaultAxes: String = defaultAxes
        var sampleRateHz: Int = sampleRateHz
        var wsConn: WsClientConn? = null
        var lastSeenMs: Long = SystemClock.elapsedRealtime()
        var lastImuMs: Long = 0L
        var lastUdpImuMs: Long = 0L
        var lastForwardedImuMs: Long = 0L
        var currentHz: Int = 0
        var sampleCountWindow: Int = 0
        var hzWindowStartMs: Long = SystemClock.elapsedRealtime()
        var lastHzTelemetryMs: Long = 0L
        var buttonsMask: Int = 0
        var secondaryDownAtMs: Long? = null
        var seqFallback: Int = 0

        fun toInfo(): VoiceStickBleManager.ConnectedStickInfo {
            val now = SystemClock.elapsedRealtime()
            return synchronized(lock) {
                val activeStream = lastImuMs > 0L && (now - lastImuMs) < 2000L
                val label = if (activeStream) "手机体感已就绪" else "手机已连接"
                VoiceStickBleManager.ConnectedStickInfo(
                    id = id,
                    address = "lan:$remoteIp",
                    name = name,
                    hardware = "phone_lan",
                    firmwareVersion = transport.uppercase(),
                    supportsMotionGame = true,
                    batteryPercent = null,
                    charging = false,
                    streamingImu = activeStream,
                    hz = if (activeStream) currentHz else 0,
                    statusLabel = label
                )
            }
        }
    }

    private fun createExecutor(): ExecutorService {
        val threadNum = AtomicInteger(1)
        return Executors.newFixedThreadPool(THREAD_POOL_SIZE, ThreadFactory { r ->
            Thread(r, "phone-imu-${threadNum.getAndIncrement()}").apply {
                isDaemon = true
            }
        })
    }

    fun start() {
        synchronized(lifecycleLock) {
            if (running) return
            running = true
            val pool = executor?.takeUnless { it.isShutdown || it.isTerminated } ?: createExecutor()
            executor = pool
            pool.execute { wsAcceptLoop() }
            pool.execute { udpReceiveLoop() }
            mainHandler.postDelayed(watchdogRunnable, 1000L)
        }
    }

    fun stop() {
        val poolToShutdown: ExecutorService?
        synchronized(lifecycleLock) {
            running = false
            mainHandler.removeCallbacks(watchdogRunnable)
            try {
                wsServerSocket?.close()
            } catch (_: Throwable) {
            }
            wsServerSocket = null
            try {
                udpSocket?.close()
            } catch (_: Throwable) {
            }
            udpSocket = null
            poolToShutdown = executor
            executor = null
        }
        for (session in sessionsById.values.toList()) {
            val conn = synchronized(session.lock) {
                val c = session.wsConn
                session.wsConn = null
                c
            }
            conn?.closeQuietly()
        }
        sessionsById.clear()
        assignedRoles.clear()
        lastButtonEdgeMs.clear()
        lastUdpReplyMsByIp.clear()
        devicesNotifyScheduled.set(false)
        try {
            poolToShutdown?.shutdownNow()
        } catch (_: Throwable) {
        }
    }

    fun getMotionDevices(): List<VoiceStickBleManager.ConnectedStickInfo> {
        return sessionsById.values
            .map { it.toInfo() }
            .sortedWith(compareBy<VoiceStickBleManager.ConnectedStickInfo> { it.name }.thenBy { it.id.toString() })
    }

    fun disconnectDevice(deviceId: UUID) {
        val removed = sessionsById.remove(deviceId) ?: return
        val name: String
        val transport: String
        val conn = synchronized(removed.lock) {
            name = removed.name
            transport = removed.transport
            val c = removed.wsConn
            removed.wsConn = null
            c
        }
        conn?.closeQuietly()
        Log.i(TAG, "Disconnected phone device $name ($deviceId)")
        DebugTelemetry.record(
            "phone_imu.disconnect",
            mapOf("name" to name, "uuid" to deviceId.toString(), "transport" to transport, "reason" to "user")
        )
        notifyDevicesChanged(immediate = true)
    }

    fun notifyRoleAssigned(deviceId: UUID, role: String?, label: String) {
        val prev = assignedRoles[deviceId]
        val next = role to label
        if (prev == next) return
        assignedRoles[deviceId] = next
        val session = sessionsById[deviceId] ?: return
        val conn = synchronized(session.lock) { session.wsConn } ?: return
        val msg = JSONObject()
            .put("type", "role")
            .put("role", role ?: JSONObject.NULL)
            .put("label", label)
        conn.sendText(msg.toString())
    }

    fun getLanIpAddress(): String? {
        return try {
            var fallback: String? = null
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return null
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
                val ifaceName = iface.name?.lowercase() ?: ""
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
                        val ip = addr.hostAddress ?: continue
                        val preferredIface = ifaceName.startsWith("wlan") || ifaceName.startsWith("eth") || ifaceName.startsWith("en")
                        if (preferredIface && addr.isSiteLocalAddress) {
                            return ip
                        }
                        if (fallback == null || addr.isSiteLocalAddress) {
                            fallback = ip
                        }
                    }
                }
            }
            fallback
        } catch (_: Throwable) {
            null
        }
    }

    // ==================== WS SERVER (0.0.0.0:47893) ====================

    private fun wsAcceptLoop() {
        try {
            var boundSocket: ServerSocket? = null
            var lastBindError: Throwable? = null
            for (attempt in 0..BIND_RETRIES) {
                if (!running) return
                val candidate = ServerSocket()
                try {
                    candidate.reuseAddress = true
                    candidate.bind(InetSocketAddress("0.0.0.0", wsPort), 16)
                    boundSocket = candidate
                    break
                } catch (t: Throwable) {
                    lastBindError = t
                    try {
                        candidate.close()
                    } catch (_: Throwable) {
                    }
                    if (attempt < BIND_RETRIES && running) {
                        Log.w(TAG, "Phone IMU WS bind attempt ${attempt + 1} failed on port $wsPort, retrying in ${BIND_RETRY_DELAY_MS}ms: ${t.message}")
                        try {
                            Thread.sleep(BIND_RETRY_DELAY_MS)
                        } catch (_: InterruptedException) {
                            return
                        }
                    }
                }
            }
            val ss = boundSocket ?: run {
                if (running && lastBindError != null) throw lastBindError
                return
            }
            wsServerSocket = ss
            if (!running) {
                try {
                    ss.close()
                } catch (_: Throwable) {
                }
                return
            }
            Log.i(TAG, "Phone IMU WebSocket server listening on ws://0.0.0.0:$wsPort")
            DebugTelemetry.record(
                "phone_imu.server.start",
                mapOf("transport" to "ws", "port" to wsPort, "lan_ip" to (getLanIpAddress() ?: ""), "ok" to true)
            )
            while (running) {
                val sock = try {
                    ss.accept()
                } catch (_: Throwable) {
                    break
                }
                if (activeWsConnections.incrementAndGet() > MAX_WS_CONNECTIONS) {
                    activeWsConnections.decrementAndGet()
                    Log.w(TAG, "Rejecting phone WS connection: max capacity ($MAX_WS_CONNECTIONS) reached")
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                    continue
                }
                sock.tcpNoDelay = true
                val pool = executor
                if (pool == null || pool.isShutdown) {
                    activeWsConnections.decrementAndGet()
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                    break
                }
                try {
                    pool.execute { handleWsSocket(sock) }
                } catch (_: Throwable) {
                    activeWsConnections.decrementAndGet()
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (t: Throwable) {
            if (running) {
                Log.e(TAG, "Failed to start Phone IMU WS server on port $wsPort", t)
                DebugTelemetry.record(
                    "phone_imu.server.start",
                    mapOf("transport" to "ws", "port" to wsPort, "ok" to false, "error" to (t.message ?: t.javaClass.simpleName))
                )
            }
        }
    }

    private fun handleWsSocket(socket: Socket) {
        val remoteIp = socket.inetAddress?.hostAddress ?: "unknown"
        var boundSessionId: UUID? = null
        var conn: WsClientConn? = null
        try {
            socket.soTimeout = 5_000
            val input = BufferedInputStream(socket.getInputStream(), 8192)
            val output = socket.getOutputStream()

            val headers = Rfc6455Codec.readHttpHeaders(input) ?: run {
                return
            }
            val wsKey = headers["sec-websocket-key"]
            if (!Rfc6455Codec.isValidUpgradeRequest(headers) || wsKey.isNullOrBlank()) {
                output.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
                output.flush()
                return
            }
            val accept = Rfc6455Codec.computeAcceptKey(wsKey)
            val resp = "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n"
            output.write(resp.toByteArray(StandardCharsets.UTF_8))
            output.flush()
            socket.soTimeout = 0

            val clientConn = WsClientConn(socket, output)
            conn = clientConn

            while (running && !socket.isClosed) {
                val frame = Rfc6455Codec.readMessage(
                    input = input,
                    onControlFrame = { ctrl ->
                        if (ctrl.opcode == Rfc6455Codec.OP_PING) clientConn.sendPong(ctrl.payload)
                    }
                ) ?: break
                when (frame.opcode) {
                    Rfc6455Codec.OP_TEXT -> {
                        val text = String(frame.payload, StandardCharsets.UTF_8)
                        val sid = handleJsonPayload(text, remoteIp, "ws", clientConn, boundSessionId, null)
                        if (sid != null) boundSessionId = sid
                    }
                    Rfc6455Codec.OP_BINARY -> {
                        val sid = handleBinaryImuFrame(frame.payload, frame.payload.size, remoteIp, "ws", clientConn, boundSessionId)
                        if (sid != null) boundSessionId = sid
                    }
                    Rfc6455Codec.OP_CLOSE -> {
                        clientConn.sendClose()
                        break
                    }
                    Rfc6455Codec.OP_PING -> clientConn.sendPong(frame.payload)
                    else -> {
                        // ignore pong
                    }
                }
            }
        } catch (_: Throwable) {
        } finally {
            conn?.closeQuietly()
            val sid = boundSessionId
            if (sid != null) {
                val existing = sessionsById[sid]
                if (existing != null) {
                    val shouldRemove: Boolean
                    val sessionName: String
                    synchronized(existing.lock) {
                        shouldRemove = existing.wsConn === conn
                        sessionName = existing.name
                        if (shouldRemove) {
                            existing.wsConn = null
                        }
                    }
                    if (shouldRemove && sessionsById.remove(sid, existing)) {
                        Log.i(TAG, "Phone WS disconnected: $sessionName ($sid)")
                        DebugTelemetry.record(
                            "phone_imu.disconnect",
                            mapOf("name" to sessionName, "uuid" to sid.toString(), "transport" to "ws", "reason" to "socket_closed")
                        )
                        notifyDevicesChanged(immediate = true)
                    }
                }
            }
            try {
                socket.close()
            } catch (_: Throwable) {
            }
            activeWsConnections.decrementAndGet()
        }
    }

    // ==================== UDP SERVER (0.0.0.0:47894) ====================

    private fun udpReceiveLoop() {
        try {
            var boundSocket: DatagramSocket? = null
            var lastBindError: Throwable? = null
            for (attempt in 0..BIND_RETRIES) {
                if (!running) return
                val candidate = DatagramSocket(null)
                try {
                    candidate.reuseAddress = true
                    candidate.bind(InetSocketAddress("0.0.0.0", udpPort))
                    boundSocket = candidate
                    break
                } catch (t: Throwable) {
                    lastBindError = t
                    try {
                        candidate.close()
                    } catch (_: Throwable) {
                    }
                    if (attempt < BIND_RETRIES && running) {
                        Log.w(TAG, "Phone IMU UDP bind attempt ${attempt + 1} failed on port $udpPort, retrying in ${BIND_RETRY_DELAY_MS}ms: ${t.message}")
                        try {
                            Thread.sleep(BIND_RETRY_DELAY_MS)
                        } catch (_: InterruptedException) {
                            return
                        }
                    }
                }
            }
            val ds = boundSocket ?: run {
                if (running && lastBindError != null) throw lastBindError
                return
            }
            udpSocket = ds
            if (!running) {
                try {
                    ds.close()
                } catch (_: Throwable) {
                }
                return
            }
            Log.i(TAG, "Phone IMU UDP socket listening on udp://0.0.0.0:$udpPort")
            DebugTelemetry.record(
                "phone_imu.server.start",
                mapOf("transport" to "udp", "port" to udpPort, "lan_ip" to (getLanIpAddress() ?: ""), "ok" to true)
            )
            val buf = ByteArray(2048)
            val pkt = DatagramPacket(buf, buf.size)
            while (running && !ds.isClosed) {
                try {
                    ds.receive(pkt)
                } catch (_: Throwable) {
                    if (!running || ds.isClosed) break
                    continue
                }
                val len = pkt.length
                if (len <= 0) continue
                val remoteIp = pkt.address?.hostAddress ?: "udp"
                val senderAddr = pkt.socketAddress

                if (len >= BINARY_FRAME_LEN && (buf[0].toInt() and 0xFF) == BINARY_MAGIC && (buf[1].toInt() and 0xFF) == BINARY_TYPE_IMU) {
                    handleBinaryImuFrame(buf, len, remoteIp, "udp", null, null)
                } else {
                    val text = String(buf, 0, len, StandardCharsets.UTF_8).trim()
                    if (text.startsWith("{")) {
                        handleJsonPayload(text, remoteIp, "udp", null, null, senderAddr)
                    }
                }
            }
        } catch (t: Throwable) {
            if (running) {
                Log.e(TAG, "Failed to start Phone IMU UDP socket on port $udpPort", t)
                DebugTelemetry.record(
                    "phone_imu.server.start",
                    mapOf("transport" to "udp", "port" to udpPort, "ok" to false, "error" to (t.message ?: t.javaClass.simpleName))
                )
            }
        }
    }

    // ==================== PROTOCOL PARSING & NORMALIZATION ====================

    private fun handleJsonPayload(
        text: String,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        boundSessionId: UUID?,
        udpReplyTo: SocketAddress?
    ): UUID? {
        val obj = try {
            JSONObject(text)
        } catch (_: Throwable) {
            return boundSessionId
        }
        val type = obj.optString("type", "").lowercase()
        return when (type) {
            "hello" -> handleHello(obj, remoteIp, transport, wsConn, udpReplyTo)
            "imu" -> handleJsonImu(obj, remoteIp, transport, wsConn, boundSessionId)
            "button" -> handleJsonButton(obj, remoteIp, transport, wsConn, boundSessionId)
            "ping" -> {
                if (boundSessionId != null) {
                    sessionsById[boundSessionId]?.let { session ->
                        synchronized(session.lock) {
                            session.lastSeenMs = SystemClock.elapsedRealtime()
                        }
                    }
                }
                val pong = JSONObject()
                    .put("type", "pong")
                    .put("clientTime", obj.opt("clientTime") ?: 0)
                    .put("serverTime", SystemClock.elapsedRealtime())
                    .toString()
                if (wsConn != null) {
                    wsConn.sendText(pong)
                } else if (udpReplyTo != null) {
                    sendUdpText(udpReplyTo, remoteIp, pong)
                }
                boundSessionId
            }
            else -> boundSessionId
        }
    }

    private fun handleHello(
        obj: JSONObject,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        udpReplyTo: SocketAddress?
    ): UUID? {
        val rawName = obj.optString("name", "").trim().take(MAX_DEVICE_NAME_LEN)
        val name = rawName.ifEmpty { "Phone-${remoteIp.substringAfterLast('.')}" }.take(MAX_DEVICE_NAME_LEN)
        val uuid = parseOrDeriveUuid(obj.optString("deviceId", ""), name, remoteIp)
        val sampleRate = obj.optInt("sampleRateHz", 100).coerceIn(10, 200)
        val axes = normalizeAxesName(obj.optString("axes", "phone_portrait"))

        val session = getOrCreateSession(uuid, name, remoteIp, transport, wsConn, axes, sampleRate)
            ?: return null
        val assigned = assignedRoles[uuid]?.first
        val rateHz = synchronized(session.lock) { session.sampleRateHz }

        val welcome = JSONObject()
            .put("type", "welcome")
            .put("protocol", 1)
            .put("deviceId", uuid.toString().uppercase())
            .put("assignedRole", assigned ?: JSONObject.NULL)
            .put("sampleRateHz", rateHz)
            .put("udpPort", udpPort)
            .toString()

        if (wsConn != null) {
            wsConn.sendText(welcome)
        } else if (udpReplyTo != null) {
            sendUdpText(udpReplyTo, remoteIp, welcome)
        }
        return uuid
    }

    private fun handleJsonImu(
        obj: JSONObject,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        boundSessionId: UUID?
    ): UUID? {
        val rawId = obj.optString("deviceId", "").trim()
        val rawName = obj.optString("name", "").trim().take(MAX_DEVICE_NAME_LEN)
        val uuid = when {
            rawId.isNotEmpty() -> parseOrDeriveUuid(rawId, rawName.ifEmpty { "Phone" }, remoteIp)
            boundSessionId != null -> boundSessionId
            else -> parseOrDeriveUuid("", rawName.ifEmpty { "Phone-$remoteIp" }, remoteIp)
        }
        val existingName = sessionsById[uuid]?.let { s -> synchronized(s.lock) { s.name } }
        val name = rawName.ifEmpty { existingName ?: "Phone-${uuid.toString().take(4).uppercase()}" }.take(MAX_DEVICE_NAME_LEN)
        val axesOverride = obj.optString("axes", "").trim()
        val session = getOrCreateSession(
            uuid = uuid,
            name = name,
            remoteIp = remoteIp,
            transport = transport,
            wsConn = wsConn,
            axes = if (axesOverride.isNotEmpty()) normalizeAxesName(axesOverride) else null,
            sampleRate = null
        ) ?: return boundSessionId

        val axes: String
        val seq: Int
        synchronized(session.lock) {
            axes = if (axesOverride.isNotEmpty()) normalizeAxesName(axesOverride) else session.defaultAxes
            seq = if (obj.has("seq")) {
                obj.optInt("seq", 0) and 0xFFFF
            } else {
                (session.seqFallback++) and 0xFFFF
            }
        }
        val units = obj.optJSONObject("units")
        val accelUnit = units?.optString("accel", "g")?.lowercase()?.trim() ?: "g"
        val gyroUnit = units?.optString("gyro", "dps")?.lowercase()?.trim() ?: "dps"

        val accelScale = if (accelUnit == "m/s2" || accelUnit == "m/s^2" || accelUnit == "ms2") {
            1.0 / G_TO_MS2
        } else {
            1.0
        }
        val gyroScale = if (gyroUnit == "rad/s" || gyroUnit == "rads" || gyroUnit == "rad") {
            RAD_TO_DEG
        } else {
            1.0
        }

        // Flexible acceleration input: accel OR (gravity + optional linearAccel) OR gravity
        val accelArr = obj.optJSONArray("accel")
        val gravityArr = obj.optJSONArray("gravity")
        val linearArr = obj.optJSONArray("linearAccel")

        var ax = 0.0
        var ay = 1.0
        var az = 0.0
        when {
            accelArr != null && accelArr.length() >= 3 -> {
                ax = accelArr.optDouble(0, 0.0) * accelScale
                ay = accelArr.optDouble(1, 0.0) * accelScale
                az = accelArr.optDouble(2, 0.0) * accelScale
            }
            gravityArr != null && gravityArr.length() >= 3 -> {
                ax = gravityArr.optDouble(0, 0.0) * accelScale
                ay = gravityArr.optDouble(1, 0.0) * accelScale
                az = gravityArr.optDouble(2, 0.0) * accelScale
                if (linearArr != null && linearArr.length() >= 3) {
                    ax += linearArr.optDouble(0, 0.0) * accelScale
                    ay += linearArr.optDouble(1, 0.0) * accelScale
                    az += linearArr.optDouble(2, 0.0) * accelScale
                }
            }
            linearArr != null && linearArr.length() >= 3 -> {
                ax = linearArr.optDouble(0, 0.0) * accelScale
                ay = linearArr.optDouble(1, 0.0) * accelScale
                az = linearArr.optDouble(2, 0.0) * accelScale
            }
            else -> {
                if (axes == "sticks3_board") {
                    ax = -1.0; ay = 0.0; az = 0.0
                }
            }
        }

        val gyroArr = obj.optJSONArray("gyro")
        val gx = if (gyroArr != null && gyroArr.length() >= 3) gyroArr.optDouble(0, 0.0) * gyroScale else 0.0
        val gy = if (gyroArr != null && gyroArr.length() >= 3) gyroArr.optDouble(1, 0.0) * gyroScale else 0.0
        val gz = if (gyroArr != null && gyroArr.length() >= 3) gyroArr.optDouble(2, 0.0) * gyroScale else 0.0

        // Map phone_portrait -> StickS3 board frame: board = (-y, x, z)
        // Verified against tennis/src/imu.js boardToRacket(v) = (v[1], -v[0], v[2]) => (x, y, z)
        val bAx: Double
        val bAy: Double
        val bAz: Double
        val bGx: Double
        val bGy: Double
        val bGz: Double
        if (axes == "sticks3_board") {
            bAx = ax; bAy = ay; bAz = az
            bGx = gx; bGy = gy; bGz = gz
        } else {
            bAx = -ay; bAy = ax; bAz = az
            bGx = -gy; bGy = gx; bGz = gz
        }

        val tsMs = if (obj.has("ts_ms")) {
            obj.optLong("ts_ms", SystemClock.elapsedRealtime()) and 0xFFFFFFFFL
        } else {
            SystemClock.elapsedRealtime() and 0xFFFFFFFFL
        }

        val samples = shortArrayOf(
            PhoneImuCodec.clampShort(bAx * VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G),
            PhoneImuCodec.clampShort(bAy * VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G),
            PhoneImuCodec.clampShort(bAz * VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G),
            PhoneImuCodec.clampShort(bGx * VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS),
            PhoneImuCodec.clampShort(bGy * VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS),
            PhoneImuCodec.clampShort(bGz * VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS)
        )
        val imuSample = VoiceStickProtocol.ImuSample(
            streamId = 1,
            seq = seq,
            timestampMs = tsMs,
            hasGyro = true,
            samples = samples
        )
        emitImuSample(session, imuSample, transport)
        return uuid
    }

    private fun handleBinaryImuFrame(
        data: ByteArray,
        len: Int,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        boundSessionId: UUID?
    ): UUID? {
        val frame = PhoneImuCodec.decodeBinaryFrame(data, len) ?: return boundSessionId
        val uuid = when {
            frame.deviceUuid.mostSignificantBits != 0L || frame.deviceUuid.leastSignificantBits != 0L -> frame.deviceUuid
            boundSessionId != null -> boundSessionId
            else -> parseOrDeriveUuid("", "Phone-$remoteIp", remoteIp)
        }

        val alreadyStickBoard = (frame.flags and 0x01) != 0
        val existingName = sessionsById[uuid]?.let { s -> synchronized(s.lock) { s.name } }
        val session = getOrCreateSession(
            uuid = uuid,
            name = existingName ?: "Phone-${uuid.toString().take(4).uppercase()}",
            remoteIp = remoteIp,
            transport = transport,
            wsConn = wsConn,
            axes = if (alreadyStickBoard) "sticks3_board" else null,
            sampleRate = null
        ) ?: return boundSessionId

        val samples = if (alreadyStickBoard) {
            shortArrayOf(
                frame.axRaw,
                frame.ayRaw,
                frame.azRaw,
                frame.gxRaw,
                frame.gyRaw,
                frame.gzRaw
            )
        } else {
            // phone_portrait -> StickS3 board frame: (-y, x, z)
            shortArrayOf(
                PhoneImuCodec.clampShortInt(-frame.ayRaw.toInt()),
                PhoneImuCodec.clampShortInt(frame.axRaw.toInt()),
                PhoneImuCodec.clampShortInt(frame.azRaw.toInt()),
                PhoneImuCodec.clampShortInt(-frame.gyRaw.toInt()),
                PhoneImuCodec.clampShortInt(frame.gxRaw.toInt()),
                PhoneImuCodec.clampShortInt(frame.gzRaw.toInt())
            )
        }

        val imuSample = VoiceStickProtocol.ImuSample(
            streamId = 1,
            seq = frame.seq,
            timestampMs = frame.timestampMs,
            hasGyro = true,
            samples = samples
        )
        emitImuSample(session, imuSample, transport)

        // Process inline buttons_mask edges (bit0 = primary, bit1 = secondary)
        var primaryAction: String? = null
        var secondaryAction: String? = null
        synchronized(session.lock) {
            val prevMask = session.buttonsMask
            if (frame.buttonsMask != prevMask) {
                session.buttonsMask = frame.buttonsMask
                val changed = frame.buttonsMask xor prevMask
                if ((changed and 0x01) != 0) {
                    primaryAction = if ((frame.buttonsMask and 0x01) != 0) "down" else "up"
                }
                if ((changed and 0x02) != 0) {
                    secondaryAction = if ((frame.buttonsMask and 0x02) != 0) "down" else "up"
                }
            }
        }
        if (primaryAction != null) {
            dispatchButton(session, "primary", primaryAction!!, frame.timestampMs)
        }
        if (secondaryAction != null) {
            dispatchButton(session, "secondary", secondaryAction!!, frame.timestampMs)
        }
        return uuid
    }

    private fun handleJsonButton(
        obj: JSONObject,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        boundSessionId: UUID?
    ): UUID? {
        val rawId = obj.optString("deviceId", "").trim()
        val rawName = obj.optString("name", "").trim().take(MAX_DEVICE_NAME_LEN)
        val uuid = when {
            rawId.isNotEmpty() -> parseOrDeriveUuid(rawId, rawName.ifEmpty { "Phone" }, remoteIp)
            boundSessionId != null -> boundSessionId
            else -> parseOrDeriveUuid("", rawName.ifEmpty { "Phone-$remoteIp" }, remoteIp)
        }
        val existingName = sessionsById[uuid]?.let { s -> synchronized(s.lock) { s.name } }
        val name = rawName.ifEmpty { existingName ?: "Phone-${uuid.toString().take(4).uppercase()}" }.take(MAX_DEVICE_NAME_LEN)
        val session = getOrCreateSession(uuid, name, remoteIp, transport, wsConn, null, null)
            ?: return boundSessionId
        val button = obj.optString("button", "primary").trim().ifEmpty { "primary" }
        val action = obj.optString("action", "down").trim().lowercase()
        val tsMs = obj.optLong("ts_ms", SystemClock.elapsedRealtime()) and 0xFFFFFFFFL
        if (action == "down" || action == "up") {
            dispatchButton(session, button, action, tsMs)
        }
        return uuid
    }

    private fun dispatchButton(session: PhoneSession, button: String, action: String, tsMs: Long) {
        val nowMs = SystemClock.elapsedRealtime()
        val dedupeKey = "${session.id}:$button:$action"
        val prevMs = lastButtonEdgeMs.put(dedupeKey, nowMs)
        if (prevMs != null && (nowMs - prevMs) < 40L) {
            return
        }
        var triggerIdentify = false
        val sessionName: String
        synchronized(session.lock) {
            sessionName = session.name
            if (button == "secondary") {
                if (action == "down") {
                    session.secondaryDownAtMs = tsMs
                } else {
                    val downAt = session.secondaryDownAtMs
                    session.secondaryDownAtMs = null
                    if (downAt != null && ((tsMs - downAt) and 0xFFFFFFFFL) < 3000L) {
                        triggerIdentify = true
                    }
                }
            }
        }
        if (triggerIdentify) {
            listener?.onPhoneIdentify(session.id)
        }
        DebugTelemetry.record(
            "phone_imu.button",
            mapOf("name" to sessionName, "uuid" to session.id.toString(), "button" to button, "action" to action, "ok" to true)
        )
        listener?.onPhoneButtonEvent(session.id, button, action, tsMs)
    }

    private fun emitImuSample(
        session: PhoneSession,
        sample: VoiceStickProtocol.ImuSample,
        frameTransport: String
    ) {
        val now = SystemClock.elapsedRealtime()
        var shouldForward = false
        var shouldNotifyDevices = false
        var telemetryRecord: Map<String, Any>? = null

        synchronized(session.lock) {
            session.lastSeenMs = now
            if (frameTransport == "udp") {
                session.lastUdpImuMs = now
            } else if (session.lastUdpImuMs > 0L && (now - session.lastUdpImuMs) < 500L) {
                // Phone is streaming on both WS and UDP simultaneously: prefer low-latency UDP, drop duplicate WS IMU!
                return
            }
            // Cap forwarded IMU rate to ~110 Hz max to prevent dual-transport storms from saturating WebView
            if (session.lastForwardedImuMs > 0L && (now - session.lastForwardedImuMs) < 8L) {
                return
            }
            session.lastForwardedImuMs = now
            shouldForward = true

            val wasStreaming = session.lastImuMs > 0L && (now - session.lastImuMs) < 2000L
            session.lastImuMs = now
            session.sampleCountWindow++
            val elapsed = now - session.hzWindowStartMs
            if (elapsed >= 1000L) {
                val prevHz = session.currentHz
                val nextHz = ((session.sampleCountWindow * 1000L) / elapsed).toInt()
                session.currentHz = nextHz
                session.sampleCountWindow = 0
                session.hzWindowStartMs = now
                if (now - session.lastHzTelemetryMs >= 5000L) {
                    session.lastHzTelemetryMs = now
                    telemetryRecord = mapOf(
                        "name" to session.name,
                        "uuid" to session.id.toString(),
                        "transport" to session.transport,
                        "hz" to session.currentHz,
                        "ok" to (session.currentHz > 0)
                    )
                }
                if (!wasStreaming || kotlin.math.abs(nextHz - prevHz) >= 20) {
                    shouldNotifyDevices = true
                }
            } else if (!wasStreaming) {
                shouldNotifyDevices = true
            }
        }

        if (telemetryRecord != null) {
            DebugTelemetry.record("phone_imu.hz", telemetryRecord!!)
        }
        if (shouldNotifyDevices) {
            notifyDevicesChanged(immediate = false)
        }
        if (shouldForward) {
            listener?.onPhoneImuFrame(
                session.id,
                sample,
                VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G,
                VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS
            )
        }
    }

    private fun getOrCreateSession(
        uuid: UUID,
        name: String,
        remoteIp: String,
        transport: String,
        wsConn: WsClientConn?,
        axes: String?,
        sampleRate: Int?
    ): PhoneSession? {
        val now = SystemClock.elapsedRealtime()
        val safeName = name.take(MAX_DEVICE_NAME_LEN)
        var session = sessionsById[uuid]
        var createdNew = false
        if (session == null) {
            synchronized(sessionCreateLock) {
                session = sessionsById[uuid]
                if (session == null) {
                    if (sessionsById.size >= MAX_SESSIONS) {
                        Log.w(TAG, "Rejecting phone IMU session ($uuid) from $remoteIp: max sessions ($MAX_SESSIONS) reached")
                        return null
                    }
                    val candidate = PhoneSession(
                        id = uuid,
                        name = safeName,
                        remoteIp = remoteIp,
                        transport = transport,
                        defaultAxes = axes ?: "phone_portrait",
                        sampleRateHz = sampleRate ?: 100
                    ).apply {
                        this.wsConn = wsConn
                        this.lastSeenMs = now
                    }
                    sessionsById[uuid] = candidate
                    session = candidate
                    createdNew = true
                }
            }
        }
        val resolvedSession = session ?: return null

        if (createdNew) {
            Log.i(TAG, "Phone IMU connected: $safeName ($uuid) via $transport from $remoteIp")
            DebugTelemetry.record(
                "phone_imu.connect",
                mapOf(
                    "name" to safeName,
                    "uuid" to uuid.toString(),
                    "transport" to transport,
                    "ip" to remoteIp,
                    "axes" to (axes ?: "phone_portrait"),
                    "ok" to true
                )
            )
            notifyDevicesChanged(immediate = true)
            return resolvedSession
        }

        var oldConnToClose: WsClientConn? = null
        var nameChanged = false
        synchronized(resolvedSession.lock) {
            resolvedSession.lastSeenMs = now
            resolvedSession.remoteIp = remoteIp
            if (safeName.isNotBlank() && resolvedSession.name != safeName) {
                resolvedSession.name = safeName
                nameChanged = true
            }
            if (axes != null) resolvedSession.defaultAxes = axes
            if (sampleRate != null) resolvedSession.sampleRateHz = sampleRate
            if (wsConn != null) {
                if (resolvedSession.wsConn != null && resolvedSession.wsConn !== wsConn) {
                    oldConnToClose = resolvedSession.wsConn
                }
                resolvedSession.wsConn = wsConn
                resolvedSession.transport = "ws"
            } else if (resolvedSession.wsConn == null) {
                resolvedSession.transport = transport
            }
        }
        oldConnToClose?.closeQuietly()
        if (nameChanged) {
            notifyDevicesChanged(immediate = false)
        }
        return resolvedSession
    }

    private fun expireIdleSessions() {
        val now = SystemClock.elapsedRealtime()
        var changed = false
        for ((id, session) in sessionsById.entries.toList()) {
            var removeSession = false
            var sessionName = ""
            var sessionTransport = ""
            synchronized(session.lock) {
                val silentMs = now - session.lastSeenMs
                if (session.wsConn == null && silentMs >= IDLE_TIMEOUT_MS) {
                    removeSession = true
                    sessionName = session.name
                    sessionTransport = session.transport
                } else if (session.lastImuMs > 0L && now - session.lastImuMs >= 2000L && session.currentHz > 0) {
                    session.currentHz = 0
                    changed = true
                }
            }
            if (removeSession && sessionsById.remove(id, session)) {
                changed = true
                Log.i(TAG, "UDP phone timed out (5s silence): $sessionName ($id)")
                DebugTelemetry.record(
                    "phone_imu.disconnect",
                    mapOf("name" to sessionName, "uuid" to id.toString(), "transport" to sessionTransport, "reason" to "idle_timeout")
                )
            }
        }
        if (changed) notifyDevicesChanged(immediate = true)
    }

    private fun notifyDevicesChanged(immediate: Boolean) {
        if (immediate) {
            devicesNotifyScheduled.set(false)
            mainHandler.post { listener?.onPhoneDevicesChanged(getMotionDevices()) }
            return
        }
        if (!devicesNotifyScheduled.compareAndSet(false, true)) return
        mainHandler.postDelayed({
            devicesNotifyScheduled.set(false)
            listener?.onPhoneDevicesChanged(getMotionDevices())
        }, 500L)
    }

    private fun allowUdpReply(remoteIp: String): Boolean {
        val now = SystemClock.elapsedRealtime()
        val prev = lastUdpReplyMsByIp[remoteIp]
        if (prev != null && (now - prev) < UDP_REPLY_MIN_INTERVAL_MS) {
            return false
        }
        if (prev == null && lastUdpReplyMsByIp.size >= MAX_UDP_RATE_LIMIT_ENTRIES) {
            val cutoff = now - UDP_REPLY_MIN_INTERVAL_MS
            lastUdpReplyMsByIp.entries.removeIf { it.value < cutoff }
            if (lastUdpReplyMsByIp.size >= MAX_UDP_RATE_LIMIT_ENTRIES) {
                return false
            }
        }
        lastUdpReplyMsByIp[remoteIp] = now
        return true
    }

    private fun sendUdpText(target: SocketAddress, remoteIp: String, text: String) {
        if (!allowUdpReply(remoteIp)) return
        val ds = udpSocket ?: return
        try {
            val bytes = text.toByteArray(StandardCharsets.UTF_8)
            ds.send(DatagramPacket(bytes, bytes.size, target))
        } catch (_: Throwable) {
        }
    }

    private fun normalizeAxesName(raw: String): String {
        return if (raw.equals("sticks3_board", ignoreCase = true)) "sticks3_board" else "phone_portrait"
    }

    private fun parseOrDeriveUuid(rawUuid: String, name: String, remoteIp: String): UUID {
        if (rawUuid.isNotBlank()) {
            try {
                return UUID.fromString(rawUuid.trim())
            } catch (_: Throwable) {
            }
        }
        return UUID.nameUUIDFromBytes("phone-imu:$name:$remoteIp".toByteArray(StandardCharsets.UTF_8))
    }

    private class WsClientConn(private val socket: Socket, private val out: OutputStream) {
        private val writeExecutor = Executors.newSingleThreadExecutor(ThreadFactory { r ->
            Thread(r, "phone-imu-ws-writer").apply { isDaemon = true }
        })
        @Volatile
        private var closed = false

        fun sendText(text: String) {
            if (closed) return
            val bytes = text.toByteArray(StandardCharsets.UTF_8)
            try {
                writeExecutor.execute { writeFrameBlocking(0x1, bytes) }
            } catch (_: Throwable) {
            }
        }

        fun sendPong(payload: ByteArray) {
            if (closed) return
            try {
                writeExecutor.execute { writeFrameBlocking(0xA, payload) }
            } catch (_: Throwable) {
            }
        }

        fun sendClose() {
            if (closed) return
            try {
                writeExecutor.execute {
                    writeFrameBlocking(0x8, ByteArray(0))
                    closeQuietly()
                }
            } catch (_: Throwable) {
                closeQuietly()
            }
        }

        private fun writeFrameBlocking(opcode: Int, payload: ByteArray) {
            if (closed || socket.isClosed) return
            try {
                val frame = Rfc6455Codec.encodeServerFrame(opcode, payload)
                out.write(frame)
                out.flush()
            } catch (_: Throwable) {
                closeQuietly()
            }
        }

        fun closeQuietly() {
            closed = true
            try {
                socket.close()
            } catch (_: Throwable) {
            }
            try {
                writeExecutor.shutdownNow()
            } catch (_: Throwable) {
            }
        }
    }
}
