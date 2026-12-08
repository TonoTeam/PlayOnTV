// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.mobiledebugkit.DebugTelemetry
import com.tonoteam.playontv.protocol.DeepLinkPolicy
import com.tonoteam.playontv.protocol.Rfc6455Codec
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.hypot

/**
 * Loopback-only RFC6455 WebSocket Motion Bridge on ws://127.0.0.1:47892.
 * Speaks the exact same JSON control + 36-byte MotionWire binary protocol as macOS VoiceStickApp,
 * allowing all voicestick-games (1P & 2P Split-Screen Tennis, Fishing, Boxing, etc.) to run
 * directly on Android TV with zero code modifications.
 */
class MotionWebSocketServer(
    private val ble: VoiceStickBleManager,
    private val phoneReceiver: PhoneImuReceiver? = null,
    private val port: Int = 47892,
    private val dsuReceiver: DsuMotionReceiver? = null
) {
    companion object {
        private const val TAG = "MotionWSBridge"
        private const val THREAD_POOL_SIZE = 8
        private const val MAX_CONCURRENT_CONNECTIONS = 4
        private const val HANDSHAKE_TIMEOUT_MS = 5_000
        private const val BIND_RETRIES = 3
        private const val BIND_RETRY_DELAY_MS = 250L
        private const val SWING_DEBOUNCE_MS = 250L
        private val VALID_ROLES = setOf("racket", "leftHand", "rightHand")
    }

    private data class HotState(
        val hasRoles: Boolean = false,
        val assignedIds: Set<UUID> = emptySet(),
        val probingIds: Set<UUID> = emptySet(),
        val streamingIds: Set<UUID> = emptySet(),
        val swingToJoinActive: Boolean = false
    )

    private data class WantedAction(
        val id: UUID,
        val role: String?,
        val label: String,
        val displayChanged: Boolean,
        val renewOnly: Boolean
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private val lifecycleLock = Any()
    private val stateLock = Any()
    private val openConnections = AtomicInteger(0)

    @Volatile
    private var executor: ExecutorService? = null
    @Volatile
    private var running = false
    @Volatile
    private var serverSocket: ServerSocket? = null
    @Volatile
    private var activeClient: ClientConn? = null
    @Volatile
    private var hotState = HotState()

    // Session bindings — all reads/writes guarded by stateLock
    private var roles: List<String> = emptyList()
    private val assignments = LinkedHashMap<String, UUID>() // role -> deviceId
    private var swingToJoinActive = false
    private var swingJoinIndex = 0
    private val probing = HashSet<UUID>()
    private val lastFrameMs = ConcurrentHashMap<UUID, Long>()
    private val lastSwingDetectMs = HashMap<UUID, Long>()
    private val streaming = HashSet<UUID>()
    private val activeDisplayRole = HashMap<UUID, String>()
    private var lastPublishedRosterJson: String? = null

    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!running) return
            updateSession()
            mainHandler.postDelayed(this, 800L)
        }
    }

    private fun createExecutor(): ExecutorService {
        val threadNum = AtomicInteger(1)
        return Executors.newFixedThreadPool(THREAD_POOL_SIZE, ThreadFactory { r ->
            Thread(r, "motion-ws-${threadNum.getAndIncrement()}").apply {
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
            pool.execute { acceptLoop() }
            mainHandler.postDelayed(heartbeatRunnable, 800L)
        }
    }

    fun stop() {
        val poolToShutdown: ExecutorService?
        synchronized(lifecycleLock) {
            running = false
            mainHandler.removeCallbacks(heartbeatRunnable)
            try {
                serverSocket?.close()
            } catch (_: Throwable) {
            }
            serverSocket = null
            poolToShutdown = executor
            executor = null
        }
        activeClient?.closeQuietly()
        mainHandler.post { disconnectClient(notifySuperseded = false) }
        try {
            poolToShutdown?.shutdownNow()
        } catch (_: Throwable) {
        }
    }

    fun onDevicesUpdated() {
        mainHandler.post { updateSession() }
    }

    fun onImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double) {
        val client = activeClient ?: return
        val snap = hotState

        // Handle swing-to-join probing (50 Hz gyro peak > 220 dps)
        if (snap.swingToJoinActive && snap.probingIds.contains(deviceId) && sample.hasGyro && gyroLsb > 0.0) {
            val gx = sample.samples[3] / gyroLsb
            val gy = sample.samples[4] / gyroLsb
            val gz = sample.samples[5] / gyroLsb
            val mag = hypot(hypot(gx, gy), gz)
            if (mag >= 220.0) {
                val now = SystemClock.elapsedRealtime()
                val shouldPost = synchronized(stateLock) {
                    val prev = lastSwingDetectMs[deviceId] ?: 0L
                    if (now - prev >= SWING_DEBOUNCE_MS) {
                        lastSwingDetectMs[deviceId] = now
                        true
                    } else {
                        false
                    }
                }
                if (shouldPost) {
                    mainHandler.post { handleSwingJoinHit(deviceId) }
                }
            }
        }

        if (!snap.assignedIds.contains(deviceId)) return
        val wire = VoiceStickProtocol.encodeMotionWireSample(sample, deviceId, accelLsb, gyroLsb) ?: return
        lastFrameMs[deviceId] = SystemClock.elapsedRealtime()
        if (!snap.streamingIds.contains(deviceId)) {
            mainHandler.post {
                val added = synchronized(stateLock) {
                    if (assignments.values.contains(deviceId) && streaming.add(deviceId)) {
                        refreshHotStateLocked()
                        true
                    } else {
                        false
                    }
                }
                if (added) publishRoster()
            }
        }
        client.sendBinary(wire)
    }

    fun onButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long) {
        val client = activeClient ?: return
        val snap = hotState
        if (!snap.assignedIds.contains(deviceId) && !snap.hasRoles) return
        val msg = JSONObject()
            .put("type", "button")
            .put("deviceId", deviceId.toString().uppercase())
            .put("button", button)
            .put("action", action)
            .put("timestamp_ms", timestampMs)
        client.sendText(msg.toString())
    }

    fun onIdentify(deviceId: UUID) {
        val client = activeClient ?: return
        val msg = JSONObject()
            .put("type", "identify")
            .put("deviceId", deviceId.toString().uppercase())
        client.sendText(msg.toString())
    }

    private fun refreshHotStateLocked() {
        hotState = HotState(
            hasRoles = roles.isNotEmpty(),
            assignedIds = assignments.values.toHashSet(),
            probingIds = HashSet(probing),
            streamingIds = HashSet(streaming),
            swingToJoinActive = swingToJoinActive
        )
    }

    private fun getAllMotionDevices(): List<VoiceStickBleManager.ConnectedStickInfo> {
        val byId = LinkedHashMap<UUID, VoiceStickBleManager.ConnectedStickInfo>()
        for (d in ble.getMotionDevices()) byId[d.id] = d
        phoneReceiver?.getMotionDevices()?.forEach { byId[it.id] = it }
        dsuReceiver?.getMotionDevices()?.forEach { byId[it.id] = it }
        return byId.values.sortedWith(
            compareBy<VoiceStickBleManager.ConnectedStickInfo> { it.name }.thenBy { it.id.toString() }
        )
    }

    private fun roleForLocked(deviceId: UUID): String? {
        for ((r, id) in assignments) {
            if (id == deviceId) return r
        }
        return null
    }

    private fun roleLabel(role: String?): String = when (role) {
        "racket" -> "Racket"
        "leftHand" -> "Left Hand"
        "rightHand" -> "Right Hand"
        else -> "TV Ready"
    }

    private fun acceptLoop() {
        try {
            var boundSocket: ServerSocket? = null
            var lastBindError: Throwable? = null
            for (attempt in 0..BIND_RETRIES) {
                if (!running) return
                val candidate = ServerSocket()
                try {
                    candidate.reuseAddress = true
                    candidate.bind(InetSocketAddress("127.0.0.1", port), 8)
                    boundSocket = candidate
                    break
                } catch (t: Throwable) {
                    lastBindError = t
                    try {
                        candidate.close()
                    } catch (_: Throwable) {
                    }
                    if (attempt < BIND_RETRIES && running) {
                        Log.w(TAG, "WS bind attempt ${attempt + 1} failed on port $port, retrying in ${BIND_RETRY_DELAY_MS}ms: ${t.message}")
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
            serverSocket = ss
            if (!running) {
                try {
                    ss.close()
                } catch (_: Throwable) {
                }
                return
            }
            Log.i(TAG, "WebSocket Motion Bridge listening on ws://127.0.0.1:$port")
            DebugTelemetry.record("ws.server.start", mapOf("port" to port, "ok" to true))
            while (running) {
                val sock = try {
                    ss.accept()
                } catch (_: Throwable) {
                    break
                }
                if (openConnections.incrementAndGet() > MAX_CONCURRENT_CONNECTIONS) {
                    openConnections.decrementAndGet()
                    Log.w(TAG, "Rejecting WS connection: max concurrent connections ($MAX_CONCURRENT_CONNECTIONS) reached")
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                    continue
                }
                sock.tcpNoDelay = true
                val pool = executor
                if (pool == null || pool.isShutdown) {
                    openConnections.decrementAndGet()
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                    break
                }
                try {
                    pool.execute { handleSocket(sock) }
                } catch (_: Throwable) {
                    openConnections.decrementAndGet()
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (t: Throwable) {
            if (running) {
                Log.e(TAG, "Failed to bind WebSocket server on port $port", t)
                DebugTelemetry.record("ws.server.start", mapOf("port" to port, "ok" to false, "error" to (t.message ?: t.javaClass.simpleName)))
            }
        }
    }

    private fun handleSocket(socket: Socket) {
        try {
            socket.soTimeout = HANDSHAKE_TIMEOUT_MS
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
            val origin = headers["origin"]
            if (!DeepLinkPolicy.isAllowedWsOrigin(origin)) {
                Log.w(TAG, "Rejected WebSocket upgrade with disallowed Origin: $origin")
                output.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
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

            val conn = ClientConn(socket, output)
            mainHandler.post { activateClient(conn) }

            // Frame read loop (RFC6455Codec.readMessage handles fragmented frames & malformed lengths)
            while (running && !socket.isClosed) {
                val frame = Rfc6455Codec.readMessage(
                    input = input,
                    onControlFrame = { ctrl ->
                        if (ctrl.opcode == Rfc6455Codec.OP_PING) conn.sendPong(ctrl.payload)
                    }
                ) ?: break
                when (frame.opcode) {
                    Rfc6455Codec.OP_TEXT -> {
                        val text = String(frame.payload, StandardCharsets.UTF_8)
                        mainHandler.post {
                            if (activeClient === conn) handleClientText(text)
                        }
                    }
                    Rfc6455Codec.OP_CLOSE -> {
                        conn.sendClose()
                        break
                    }
                    Rfc6455Codec.OP_PING -> conn.sendPong(frame.payload)
                    else -> {
                        // ignore pong / binary from client
                    }
                }
            }
            mainHandler.post {
                if (activeClient === conn) disconnectClient(notifySuperseded = false)
            }
        } catch (_: Throwable) {
        } finally {
            try {
                socket.close()
            } catch (_: Throwable) {
            }
            openConnections.decrementAndGet()
        }
    }

    private fun activateClient(conn: ClientConn) {
        disconnectClient(notifySuperseded = true)
        activeClient = conn
        synchronized(stateLock) {
            lastPublishedRosterJson = null
        }
        val welcome = JSONObject()
            .put("type", "welcome")
            .put("protocol", 1)
            .put("sampleRateHz", 100)
            .put("origin", "tv-local")
            .put("hostUptime", SystemClock.elapsedRealtime() / 1000.0)
        conn.sendText(welcome.toString())
        updateSession()
        DebugTelemetry.record(
            "ws.client.connect",
            mapOf("ok" to true, "motion_devices" to getAllMotionDevices().size)
        )
        Log.i(TAG, "WebSocket client connected and welcomed")
    }

    private fun disconnectClient(notifySuperseded: Boolean) {
        val old = activeClient
        activeClient = null
        val prevRoles: String
        val toStop: Set<UUID>
        synchronized(stateLock) {
            prevRoles = roles.joinToString(",")
            toStop = (assignments.values + probing).toSet()
            roles = emptyList()
            assignments.clear()
            swingToJoinActive = false
            swingJoinIndex = 0
            probing.clear()
            lastFrameMs.clear()
            lastSwingDetectMs.clear()
            streaming.clear()
            activeDisplayRole.clear()
            lastPublishedRosterJson = null
            refreshHotStateLocked()
        }
        if (old != null) {
            DebugTelemetry.record(
                "ws.client.disconnect",
                mapOf("superseded" to notifySuperseded, "prev_roles" to prevRoles)
            )
        }
        if (old != null && notifySuperseded) {
            old.sendText(JSONObject().put("type", "superseded").toString())
            old.closeQuietly()
        } else {
            old?.closeQuietly()
        }
        for (id in toStop) {
            ble.stopImu(id)
            ble.setDisplay(id, "idle", "TV Ready")
            phoneReceiver?.notifyRoleAssigned(id, null, "TV Ready")
        }
    }

    private fun handleClientText(text: String) {
        val obj = try {
            JSONObject(text)
        } catch (_: Throwable) {
            return
        }
        when (obj.optString("action")) {
            "ping" -> {
                activeClient?.sendText(
                    JSONObject()
                        .put("type", "pong")
                        .put("clientTime", obj.opt("clientTime") ?: 0)
                        .put("hostUptime", SystemClock.elapsedRealtime() / 1000.0)
                        .toString()
                )
                return
            }
            "release" -> {
                DebugTelemetry.record("ws.client.request", mapOf("action" to "release", "ok" to true))
                val toStop = synchronized(stateLock) {
                    val ids = (assignments.values + probing).toSet()
                    assignments.clear()
                    probing.clear()
                    swingToJoinActive = false
                    swingJoinIndex = 0
                    lastSwingDetectMs.clear()
                    streaming.clear()
                    activeDisplayRole.clear()
                    refreshHotStateLocked()
                    ids
                }
                for (id in toStop) {
                    ble.stopImu(id)
                    ble.setDisplay(id, "idle", "TV Ready")
                    phoneReceiver?.notifyRoleAssigned(id, null, "TV Ready")
                }
                publishRoster()
                return
            }
        }

        val reqRolesArr = obj.optJSONArray("roles") ?: run {
            publishRoster(force = true)
            return
        }
        val reqRoles = ArrayList<String>()
        for (i in 0 until reqRolesArr.length()) {
            val r = reqRolesArr.optString(i)
            if (VALID_ROLES.contains(r) && !reqRoles.contains(r)) reqRoles.add(r)
        }
        if (reqRoles.isEmpty()) {
            publishRoster(force = true)
            return
        }

        val devices = getAllMotionDevices()
        val connectedIds = devices.map { it.id }.toSet()

        if (obj.optBoolean("swingToJoin", false)) {
            val autoBoundCount = synchronized(stateLock) {
                roles = reqRoles
                assignments.clear()
                lastSwingDetectMs.clear()
                swingToJoinActive = true
                swingJoinIndex = 0
                // Auto-assign immediately if only 1 device and 1 role
                if (reqRoles.size == 1 && devices.size == 1) {
                    assignments[reqRoles[0]] = devices[0].id
                    swingToJoinActive = false
                }
                refreshHotStateLocked()
                assignments.size
            }
            DebugTelemetry.record(
                "ws.client.request",
                mapOf(
                    "action" to "swing_to_join",
                    "roles" to reqRoles.joinToString(","),
                    "devices" to devices.size,
                    "auto_bound" to autoBoundCount,
                    "ok" to true
                )
            )
            updateSession()
            return
        }

        val assignObj = obj.optJSONObject("assignments")
        if (assignObj != null) {
            val proposed = LinkedHashMap<String, UUID>()
            val used = HashSet<UUID>()
            for (r in reqRoles) {
                val idStr = assignObj.optString(r, "")
                if (idStr.isEmpty()) continue
                val uuid = try {
                    UUID.fromString(idStr)
                } catch (_: Throwable) {
                    null
                }
                if (uuid != null && connectedIds.contains(uuid) && used.add(uuid)) {
                    proposed[r] = uuid
                }
            }
            val accepted = proposed.isEmpty() || proposed.size == reqRoles.size
            DebugTelemetry.record(
                "ws.client.request",
                mapOf(
                    "action" to "assign",
                    "roles" to reqRoles.joinToString(","),
                    "proposed" to proposed.size,
                    "connected" to connectedIds.size,
                    "ok" to accepted
                )
            )
            if (accepted) {
                synchronized(stateLock) {
                    roles = reqRoles
                    assignments.clear()
                    assignments.putAll(proposed)
                    swingToJoinActive = false
                    swingJoinIndex = 0
                    lastSwingDetectMs.clear()
                    refreshHotStateLocked()
                }
                updateSession()
                return
            }
        }

        synchronized(stateLock) {
            roles = reqRoles
            refreshHotStateLocked()
        }
        updateSession()
    }

    private fun handleSwingJoinHit(deviceId: UUID) {
        val changed = synchronized(stateLock) {
            if (!swingToJoinActive || roles.isEmpty()) return@synchronized false
            if (assignments.values.contains(deviceId)) return@synchronized false
            val role = roles.getOrNull(swingJoinIndex) ?: return@synchronized false
            assignments[role] = deviceId
            swingJoinIndex++
            if (swingJoinIndex >= roles.size) {
                swingToJoinActive = false
            }
            refreshHotStateLocked()
            true
        }
        if (changed) {
            updateSession()
        }
    }

    private fun updateSession() {
        val client = activeClient ?: return
        val devices = getAllMotionDevices()
        val connectedIds = devices.map { it.id }.toSet()
        val now = SystemClock.elapsedRealtime()

        val stopOldProbes: Set<UUID>
        val newProbesWithDisplay: Set<UUID>
        val allNextProbes: Set<UUID>
        val stopUnwanted: List<UUID>
        val wantedActions: List<WantedAction>

        synchronized(stateLock) {
            // Drop disconnected/evicted devices from streaming, probing & stale role assignments
            streaming.retainAll(connectedIds)
            assignments.entries.removeIf { !connectedIds.contains(it.value) }
            val wanted = assignments.values.toSet()

            // Manage swing-to-join 50Hz probes
            val nextProbes = if (swingToJoinActive) {
                connectedIds.subtract(wanted)
            } else {
                emptySet()
            }
            stopOldProbes = probing.subtract(nextProbes).subtract(wanted)
            newProbesWithDisplay = nextProbes.subtract(probing)
            allNextProbes = nextProbes
            probing.clear()
            probing.addAll(nextProbes)

            // Stop IMU on any device no longer wanted
            val unwanted = ArrayList<UUID>()
            for (id in activeDisplayRole.keys.toList()) {
                if (!wanted.contains(id)) {
                    unwanted.add(id)
                    activeDisplayRole.remove(id)
                    lastFrameMs.remove(id)
                    streaming.remove(id)
                }
            }
            stopUnwanted = unwanted

            // Start or renew 100 Hz IMU on all wanted assigned devices
            val actions = ArrayList<WantedAction>(wanted.size)
            for (id in wanted) {
                val role = roleForLocked(id)
                val label = roleLabel(role)
                val displayChanged = activeDisplayRole[id] != label
                if (displayChanged) {
                    activeDisplayRole[id] = label
                }
                val lastSeen = lastFrameMs[id]
                val renewOnly = streaming.contains(id) && lastSeen != null && now - lastSeen < 2200L
                if (!renewOnly) {
                    streaming.remove(id)
                }
                actions.add(WantedAction(id, role, label, displayChanged, renewOnly))
            }
            wantedActions = actions
            refreshHotStateLocked()
        }

        for (id in stopOldProbes) {
            ble.stopImu(id)
            ble.setDisplay(id, "idle", "TV Ready")
            phoneReceiver?.notifyRoleAssigned(id, null, "TV Ready")
        }
        for (id in allNextProbes) {
            if (newProbesWithDisplay.contains(id)) {
                ble.setDisplay(id, "idle", "Swing to join")
                phoneReceiver?.notifyRoleAssigned(id, null, "Swing to join")
            }
            ble.startImu(id, rateHz = 50, leaseMs = 3000)
        }
        for (id in stopUnwanted) {
            ble.stopImu(id)
            ble.setDisplay(id, "idle", "TV Ready")
            phoneReceiver?.notifyRoleAssigned(id, null, "TV Ready")
        }
        for (act in wantedActions) {
            if (act.displayChanged) {
                ble.setDisplay(act.id, "idle", act.label)
                phoneReceiver?.notifyRoleAssigned(act.id, act.role, act.label)
            }
            if (act.renewOnly) {
                ble.renewImu(act.id)
            } else {
                ble.startImu(act.id, rateHz = 100, leaseMs = 3000)
            }
        }

        publishRoster(client, devices)
    }

    private fun publishRoster(
        client: ClientConn? = activeClient,
        devices: List<VoiceStickBleManager.ConnectedStickInfo> = getAllMotionDevices(),
        force: Boolean = false
    ) {
        val c = client ?: return
        val devArr = JSONArray()
        for (d in devices) {
            devArr.put(JSONObject().put("id", d.id.toString().uppercase()).put("name", d.name))
        }
        val payloadToSend = synchronized(stateLock) {
            val assignJson = JSONObject()
            for ((r, id) in assignments) {
                assignJson.put(r, id.toString().uppercase())
            }
            val streamArr = JSONArray()
            for (id in streaming) streamArr.put(id.toString().uppercase())

            val roster = JSONObject()
                .put("devices", devArr)
                .put("assignments", assignJson)
                .put("streaming", streamArr)
                .put("unavailable", JSONArray())
                .put("busy", false)

            val payload = JSONObject().put("type", "roster").put("roster", roster).toString()
            if (!force && payload == lastPublishedRosterJson) {
                null
            } else {
                lastPublishedRosterJson = payload
                payload
            }
        }
        if (payloadToSend != null) {
            c.sendText(payloadToSend)
        }
    }

    private class ClientConn(private val socket: Socket, private val out: OutputStream) {
        private val writeExecutor = Executors.newSingleThreadExecutor(ThreadFactory { r ->
            Thread(r, "motion-ws-writer").apply { isDaemon = true }
        })
        @Volatile
        private var closed = false
        private val pendingBinary = AtomicInteger(0)

        fun sendText(text: String) {
            if (closed) return
            val bytes = text.toByteArray(StandardCharsets.UTF_8)
            try {
                writeExecutor.execute { writeFrameBlocking(0x1, bytes) }
            } catch (_: Throwable) {
            }
        }

        fun sendBinary(bytes: ByteArray) {
            if (closed) return
            // Drop excess IMU frames if WebView stalls, never build up latency
            if (pendingBinary.incrementAndGet() > 16) {
                pendingBinary.decrementAndGet()
                return
            }
            try {
                writeExecutor.execute {
                    try {
                        writeFrameBlocking(0x2, bytes)
                    } finally {
                        pendingBinary.decrementAndGet()
                    }
                }
            } catch (_: Throwable) {
                pendingBinary.decrementAndGet()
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
            } catch (t: Throwable) {
                Log.w(TAG, "WS writeFrame error: ${t.javaClass.simpleName}: ${t.message}")
                DebugTelemetry.record(
                    "ws.client.write_error",
                    mapOf("ok" to false, "opcode" to opcode, "error" to "${t.javaClass.simpleName}: ${t.message}")
                )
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
