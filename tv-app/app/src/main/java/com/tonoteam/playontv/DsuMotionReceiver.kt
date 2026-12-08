// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.os.SystemClock
import android.util.Log
import com.mobiledebugkit.DebugTelemetry
import com.tonoteam.playontv.protocol.DeepLinkPolicy
import com.tonoteam.playontv.protocol.DsuCodec
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.atan2
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Industry-standard Cemuhook DSU (DualShock UDP) v1001 protocol receiver & optional client subscriber.
 *
 * Supports BOTH:
 * 1. Zero-config Push Mode: Any phone/app/device sends standard `DSUS` 0x100002 UDP packets to `<tv-ip>:26760`.
 * 2. Standard Pull Mode: Call `subscribeServer(host, port)` (e.g. AndroidDSU, GyroDSU, BetterJoy, DS4Windows)
 *    to periodically send `DSUC` 0x100001 / 0x100002 registration packets.
 *
 * Produces:
 * - Full W3C Standard Gamepad state (17 buttons + 4 axes per slot 0..3)
 * - 6-axis IMU (accel in g, gyro in deg/s) + complementary-filtered W3C Euler angles (alpha/beta/gamma)
 * - Standard VoiceStickProtocol.ImuSample feed for existing Tennis / Boxing / Fishing games.
 */
class DsuMotionReceiver(
    val listenPort: Int = DEFAULT_PORT
) {
    companion object {
        private const val TAG = "DsuMotionReceiver"
        const val DEFAULT_PORT = 26760
        private const val MSG_INFO = 0x100001
        private const val MSG_DATA = 0x100002
        private const val IDLE_TIMEOUT_MS = 4_000L
        private const val BIND_RETRIES = 3
        private const val BIND_RETRY_DELAY_MS = 250L
        private const val G_TO_MS2 = 9.80665
        private const val ACCEL_LSB = VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G
        private const val GYRO_LSB = VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS
    }

    interface Listener {
        fun onDsuDevicesChanged(devices: List<VoiceStickBleManager.ConnectedStickInfo>)
        fun onDsuImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double)
        fun onDsuButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long)
    }

    var listener: Listener? = null

    private data class SlotState(
        val slot: Int,
        val deviceId: UUID,
        var name: String,
        var macLabel: String,
        var remoteIp: String,
        var batteryPct: Int?,
        var lastSeenMs: Long,
        var lastPacketNo: Long,
        var lastImuTsUs: Long,
        var hz: Int,
        var hzWindowStartMs: Long,
        var hzFrames: Int,
        // W3C Standard Gamepad (17 buttons + 4 axes)
        val buttons: FloatArray = FloatArray(17),
        val axes: FloatArray = FloatArray(4),
        // 6-axis raw IMU (g & deg/s)
        var ax: Float = 0f,
        var ay: Float = 1f,
        var az: Float = 0f,
        var gx: Float = 0f,
        var gy: Float = 0f,
        var gz: Float = 0f,
        // Fused W3C DeviceOrientation Euler angles (deg)
        var alpha: Float = 0f,
        var beta: Float = 0f,
        var gamma: Float = 0f,
        var prevPrimary: Boolean = false,
        var prevSecondary: Boolean = false
    )

    private data class PadSnapshot(
        val slot: Int,
        val name: String,
        val buttons: FloatArray,
        val axes: FloatArray,
        val ax: Float,
        val ay: Float,
        val az: Float,
        val gx: Float,
        val gy: Float,
        val gz: Float,
        val alpha: Float,
        val beta: Float,
        val gamma: Float
    )

    private val lifecycleLock = Any()
    private val slotsLock = Any()
    private val maintenanceWakeLock = Object()
    private val slots = HashMap<Int, SlotState>()
    private val clientId = (SystemClock.elapsedRealtime().toInt() xor 0x504C4159)
    private val lastNotifyMs = AtomicLong(0L)

    @Volatile
    private var executor: ExecutorService? = null
    @Volatile
    private var running = false
    @Volatile
    private var socket: DatagramSocket? = null
    @Volatile
    private var subscribedTarget: InetSocketAddress? = null
    @Volatile
    private var pendingSubscription: Pair<String, Int>? = null

    private fun createExecutor(): ExecutorService {
        val threadNum = AtomicInteger(1)
        return Executors.newFixedThreadPool(2, ThreadFactory { r ->
            Thread(r, "dsu-receiver-${threadNum.getAndIncrement()}").apply {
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
            pool.execute { receiveLoop() }
            pool.execute { maintenanceLoop() }
        }
    }

    fun stop() {
        val poolToShutdown: ExecutorService?
        synchronized(lifecycleLock) {
            running = false
            pendingSubscription = null
            subscribedTarget = null
            try {
                socket?.close()
            } catch (_: Throwable) {
            }
            socket = null
            poolToShutdown = executor
            executor = null
        }
        synchronized(maintenanceWakeLock) {
            maintenanceWakeLock.notifyAll()
        }
        try {
            poolToShutdown?.shutdownNow()
        } catch (_: Throwable) {
        }
        synchronized(slotsLock) {
            slots.clear()
        }
    }

    /**
     * Actively subscribe to a standard Cemuhook DSU server (e.g. AndroidDSU / BetterJoy / DS4Windows).
     */
    fun subscribeServer(host: String, port: Int = DEFAULT_PORT) {
        val trimmed = host.trim()
        if (!DeepLinkPolicy.isAllowedDsuHost(trimmed) || port !in 1..65535) {
            Log.w(TAG, "Rejected DSU subscription target: host=$trimmed port=$port")
            return
        }
        pendingSubscription = trimmed to port
        synchronized(maintenanceWakeLock) {
            maintenanceWakeLock.notifyAll()
        }
    }

    fun clearSubscription() {
        pendingSubscription = null
        subscribedTarget = null
    }

    fun getMotionDevices(): List<VoiceStickBleManager.ConnectedStickInfo> {
        val now = SystemClock.elapsedRealtime()
        val snapshot = synchronized(slotsLock) { slots.values.toList() }
        val result = ArrayList<VoiceStickBleManager.ConnectedStickInfo>(snapshot.size)
        for (s in snapshot) {
            val info = synchronized(s) {
                if (now - s.lastSeenMs > IDLE_TIMEOUT_MS) {
                    null
                } else {
                    VoiceStickBleManager.ConnectedStickInfo(
                        id = s.deviceId,
                        address = "DSU:${s.slot}:${s.macLabel}",
                        name = s.name,
                        hardware = "dsu_udp",
                        firmwareVersion = "dsu-1001",
                        statusLabel = "DSU 已连接",
                        supportsMotionGame = true,
                        batteryPercent = s.batteryPct,
                        charging = false,
                        streamingImu = true,
                        hz = s.hz
                    )
                }
            }
            if (info != null) result.add(info)
        }
        result.sortBy { it.address }
        return result
    }

    /**
     * Compact JSON snapshot consumed by /sdk/w3c-bridge.js on requestAnimationFrame (zero extra sockets).
     * Returns empty string when no DSU controller is active to keep JS overhead near zero.
     */
    fun buildW3cSnapshotJson(): String {
        val now = SystemClock.elapsedRealtime()
        val rawSlots = synchronized(slotsLock) { slots.values.toList() }
        if (rawSlots.isEmpty()) return ""

        val active = ArrayList<PadSnapshot>(rawSlots.size)
        for (s in rawSlots) {
            val snap = synchronized(s) {
                if (now - s.lastSeenMs > IDLE_TIMEOUT_MS) {
                    null
                } else {
                    PadSnapshot(
                        slot = s.slot,
                        name = s.name,
                        buttons = s.buttons.copyOf(),
                        axes = s.axes.copyOf(),
                        ax = s.ax,
                        ay = s.ay,
                        az = s.az,
                        gx = s.gx,
                        gy = s.gy,
                        gz = s.gz,
                        alpha = s.alpha,
                        beta = s.beta,
                        gamma = s.gamma
                    )
                }
            }
            if (snap != null) active.add(snap)
        }
        if (active.isEmpty()) return ""
        active.sortBy { it.slot }

        val pads = JSONArray()
        for (s in active) {
            val btnArr = JSONArray()
            for (v in s.buttons) btnArr.put(round3(v))
            val axArr = JSONArray()
            for (v in s.axes) axArr.put(round3(v))
            pads.put(
                JSONObject()
                    .put("slot", s.slot)
                    .put("id", "DSU Standard Gamepad (Slot ${s.slot} · ${s.name})")
                    .put("b", btnArr)
                    .put("a", axArr)
                    .put("acc", JSONArray().put(round3(s.ax * G_TO_MS2.toFloat())).put(round3(s.ay * G_TO_MS2.toFloat())).put(round3(s.az * G_TO_MS2.toFloat())))
                    .put("gyro", JSONArray().put(round3(s.gx)).put(round3(s.gy)).put(round3(s.gz)))
                    .put("ori", JSONArray().put(round2(s.alpha)).put(round2(s.beta)).put(round2(s.gamma)))
            )
        }
        return JSONObject().put("ts", now).put("pads", pads).toString()
    }

    private fun receiveLoop() {
        try {
            var boundSocket: DatagramSocket? = null
            var lastBindError: Throwable? = null
            for (attempt in 0..BIND_RETRIES) {
                if (!running) return
                val candidate = DatagramSocket(null)
                try {
                    candidate.reuseAddress = true
                    candidate.bind(InetSocketAddress("0.0.0.0", listenPort))
                    boundSocket = candidate
                    break
                } catch (t: Throwable) {
                    lastBindError = t
                    try {
                        candidate.close()
                    } catch (_: Throwable) {
                    }
                    if (attempt < BIND_RETRIES && running) {
                        Log.w(TAG, "DSU UDP bind attempt ${attempt + 1} failed on port $listenPort, retrying in ${BIND_RETRY_DELAY_MS}ms: ${t.message}")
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
            ds.soTimeout = 1000
            socket = ds
            if (!running) {
                try {
                    ds.close()
                } catch (_: Throwable) {
                }
                return
            }
            Log.i(TAG, "Cemuhook DSU UDP receiver listening on udp://0.0.0.0:$listenPort")
            DebugTelemetry.record("dsu.server.start", mapOf("port" to listenPort, "ok" to true))

            val buf = ByteArray(1024)
            while (running && !ds.isClosed) {
                val pkt = DatagramPacket(buf, buf.size)
                try {
                    ds.receive(pkt)
                } catch (_: java.net.SocketTimeoutException) {
                    continue
                } catch (_: Throwable) {
                    break
                }
                if (pkt.length >= 20) {
                    handleDsuPacket(
                        buf,
                        pkt.length,
                        pkt.address?.hostAddress ?: "lan"
                    )
                }
            }
        } catch (t: Throwable) {
            if (running) {
                Log.e(TAG, "DSU UDP receiver failed on port $listenPort", t)
                DebugTelemetry.record("dsu.server.start", mapOf("port" to listenPort, "ok" to false, "error" to (t.message ?: "")))
            }
        }
    }

    private fun maintenanceLoop() {
        var lastPeriodicMs = SystemClock.elapsedRealtime()
        while (running) {
            val pending = pendingSubscription
            if (pending != null) {
                pendingSubscription = null
                try {
                    val addr = InetSocketAddress(InetAddress.getByName(pending.first), pending.second)
                    subscribedTarget = addr
                    Log.i(TAG, "Subscribed to DSU server ${pending.first}:${pending.second}")
                    DebugTelemetry.record("dsu.subscribe", mapOf("host" to pending.first, "port" to pending.second, "ok" to true))
                    sendSubscribePackets(addr)
                } catch (t: Throwable) {
                    Log.w(TAG, "Failed to subscribe DSU server ${pending.first}:${pending.second}: ${t.message}")
                }
            }

            val now = SystemClock.elapsedRealtime()
            if (now - lastPeriodicMs >= 1500L) {
                lastPeriodicMs = now
                val sub = subscribedTarget
                if (sub != null) {
                    sendSubscribePackets(sub)
                }
                val removed = synchronized(slotsLock) {
                    var any = false
                    val it = slots.entries.iterator()
                    while (it.hasNext()) {
                        val e = it.next()
                        val lastSeen = synchronized(e.value) { e.value.lastSeenMs }
                        if (now - lastSeen > IDLE_TIMEOUT_MS) {
                            it.remove()
                            any = true
                        }
                    }
                    any
                }
                if (removed) {
                    notifyDevicesChanged(force = true)
                }
            }

            val waitMs = (1500L - (SystemClock.elapsedRealtime() - lastPeriodicMs)).coerceIn(50L, 1500L)
            var interrupted = false
            synchronized(maintenanceWakeLock) {
                if (running && pendingSubscription == null) {
                    try {
                        maintenanceWakeLock.wait(waitMs)
                    } catch (_: InterruptedException) {
                        interrupted = true
                    }
                }
            }
            if (interrupted) break
        }
    }

    private fun sendSubscribePackets(target: InetSocketAddress) {
        val ds = socket ?: return
        try {
            // 1. Port info request for slots 0..3 (0x100001)
            val infoPayload = byteArrayOf(4, 0, 0, 0, 0, 1, 2, 3)
            val infoPkt = DsuCodec.buildClientPacket(clientId, MSG_INFO, infoPayload)
            ds.send(DatagramPacket(infoPkt, infoPkt.size, target))

            // 2. Subscribe to all slots (0x100002): flags=0 (all), slot=0, mac=6 zero bytes
            val dataPayload = ByteArray(8)
            val dataPkt = DsuCodec.buildClientPacket(clientId, MSG_DATA, dataPayload)
            ds.send(DatagramPacket(dataPkt, dataPkt.size, target))
        } catch (_: Throwable) {
        }
    }

    private fun handleDsuPacket(
        data: ByteArray,
        len: Int,
        remoteIp: String
    ) {
        val pkt = DsuCodec.decodeDataPacket(data, len) ?: return
        val requestedSlot = pkt.slot.coerceIn(0, 3)
        val macLabel = pkt.macLabel
        val now = SystemClock.elapsedRealtime()

        // Standard Cemuhook disconnect packet (state=0 && connected=0): evict immediately.
        if (pkt.isDisconnect) {
            val evicted = synchronized(slotsLock) {
                val existing = slots[requestedSlot]
                if (existing != null && synchronized(existing) { isSamePhysicalSender(existing, macLabel, remoteIp) }) {
                    slots.remove(requestedSlot)
                    true
                } else {
                    false
                }
            }
            if (evicted) {
                Log.i(TAG, "DSU controller disconnected: slot=$requestedSlot mac=$macLabel ip=$remoteIp")
                DebugTelemetry.record("dsu.disconnect", mapOf("slot" to requestedSlot, "mac" to macLabel, "ip" to remoteIp, "ok" to true))
                notifyDevicesChanged(force = true)
            }
            return
        }

        var isNew = false
        var evictedOldSlot: Int? = null
        val slot: Int
        val slotState: SlotState
        synchronized(slotsLock) {
            slot = resolveEffectiveSlotLocked(requestedSlot, macLabel, remoteIp, now) { oldSlot ->
                evictedOldSlot = oldSlot
            }
            val existing = slots[slot]
            if (existing != null && synchronized(existing) { isSamePhysicalSender(existing, macLabel, remoteIp) }) {
                slotState = existing
            } else {
                isNew = true
                val uuid = UUID.nameUUIDFromBytes("playontv-dsu:$slot:$macLabel".toByteArray(StandardCharsets.UTF_8))
                val created = SlotState(
                    slot = slot,
                    deviceId = uuid,
                    name = "DSU-${slot + 1} ($remoteIp)",
                    macLabel = macLabel,
                    remoteIp = remoteIp,
                    batteryPct = pkt.batteryPct,
                    lastSeenMs = now,
                    lastPacketNo = pkt.packetNo,
                    lastImuTsUs = pkt.imuTsUs,
                    hz = 0,
                    hzWindowStartMs = now,
                    hzFrames = 0
                )
                slots[slot] = created
                slotState = created
            }
        }

        var imuSampleToEmit: VoiceStickProtocol.ImuSample? = null
        var primaryEdge: String? = null
        var secondaryEdge: String? = null
        val deviceId = slotState.deviceId

        synchronized(slotState) {
            // Compute dt for complementary orientation filter
            val dtSec = if (slotState.lastImuTsUs > 0L && pkt.imuTsUs > slotState.lastImuTsUs) {
                ((pkt.imuTsUs - slotState.lastImuTsUs) / 1_000_000.0f).coerceIn(0.001f, 0.05f)
            } else {
                ((now - slotState.lastSeenMs) / 1000.0f).coerceIn(0.002f, 0.05f)
            }

            slotState.lastSeenMs = now
            slotState.lastPacketNo = pkt.packetNo
            slotState.lastImuTsUs = pkt.imuTsUs
            slotState.batteryPct = pkt.batteryPct

            // Update Hz counter
            slotState.hzFrames++
            val elapsed = now - slotState.hzWindowStartMs
            if (elapsed >= 1000L) {
                slotState.hz = ((slotState.hzFrames * 1000.0) / elapsed).roundToInt()
                slotState.hzFrames = 0
                slotState.hzWindowStartMs = now
            }

            // Copy decoded W3C buttons & axes
            val btnCount = minOf(pkt.buttons.size, slotState.buttons.size)
            System.arraycopy(pkt.buttons, 0, slotState.buttons, 0, btnCount)
            val axisCount = minOf(pkt.axes.size, slotState.axes.size)
            System.arraycopy(pkt.axes, 0, slotState.axes, 0, axisCount)

            // Update 6-axis IMU & fuse W3C Euler angles (alpha=yaw, beta=pitch, gamma=roll)
            val ax = pkt.ax
            val ay = pkt.ay
            val az = pkt.az
            val gx = pkt.gx
            val gy = pkt.gy
            val gz = pkt.gz
            if (ax.isFinite() && ay.isFinite() && az.isFinite() && gx.isFinite() && gy.isFinite() && gz.isFinite()) {
                slotState.ax = ax
                slotState.ay = ay
                slotState.az = az
                slotState.gx = gx
                slotState.gy = gy
                slotState.gz = gz

                val accBeta = Math.toDegrees(atan2(ay.toDouble(), az.toDouble())).toFloat()
                val accGamma = Math.toDegrees(atan2(-ax.toDouble(), sqrt((ay * ay + az * az).toDouble()))).toFloat()
                slotState.beta = DsuCodec.blendAngleDeg(slotState.beta, gx * dtSec, accBeta, 0.96f)
                slotState.gamma = DsuCodec.blendAngleDeg(slotState.gamma, gz * dtSec, accGamma, 0.96f).coerceIn(-90f, 90f)
                var nextAlpha = (slotState.alpha + gy * dtSec) % 360f
                if (nextAlpha < 0f) nextAlpha += 360f
                slotState.alpha = nextAlpha

                // Bridge into VoiceStick MotionWire so existing Tennis / Boxing / Fishing work with DSU too!
                val samples = ShortArray(6)
                samples[0] = (-ay * ACCEL_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                samples[1] = (ax * ACCEL_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                samples[2] = (az * ACCEL_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                samples[3] = (-gy * GYRO_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                samples[4] = (gx * GYRO_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                samples[5] = (gz * GYRO_LSB).roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
                imuSampleToEmit = VoiceStickProtocol.ImuSample(
                    streamId = slot + 1,
                    seq = (pkt.packetNo and 0xFFFFL).toInt(),
                    timestampMs = now,
                    hasGyro = true,
                    samples = samples
                )
            }

            // Edge-trigger primary (A/Cross) & secondary (B/Circle) buttons for lobby/VoiceStick compatibility
            val curPrimary = slotState.buttons[0] > 0.5f
            if (curPrimary != slotState.prevPrimary) {
                slotState.prevPrimary = curPrimary
                primaryEdge = if (curPrimary) "down" else "up"
            }
            val curSecondary = slotState.buttons[1] > 0.5f
            if (curSecondary != slotState.prevSecondary) {
                slotState.prevSecondary = curSecondary
                secondaryEdge = if (curSecondary) "down" else "up"
            }
        }

        if (imuSampleToEmit != null) {
            listener?.onDsuImuFrame(deviceId, imuSampleToEmit!!, ACCEL_LSB, GYRO_LSB)
        }
        if (primaryEdge != null) {
            listener?.onDsuButtonEvent(deviceId, "primary", primaryEdge!!, now)
        }
        if (secondaryEdge != null) {
            listener?.onDsuButtonEvent(deviceId, "secondary", secondaryEdge!!, now)
        }

        if (isNew || evictedOldSlot != null) {
            if (evictedOldSlot != null) {
                Log.i(TAG, "DSU controller switched slot: $evictedOldSlot -> $slot mac=$macLabel ip=$remoteIp")
                DebugTelemetry.record(
                    "dsu.slot_switch",
                    mapOf("from_slot" to evictedOldSlot!!, "to_slot" to slot, "mac" to macLabel, "ip" to remoteIp, "ok" to true)
                )
            } else {
                Log.i(TAG, "DSU controller connected: slot=$slot (req=$requestedSlot) mac=$macLabel ip=$remoteIp")
                DebugTelemetry.record(
                    "dsu.connect",
                    mapOf("slot" to slot, "requested_slot" to requestedSlot, "mac" to macLabel, "ip" to remoteIp, "ok" to true)
                )
            }
            notifyDevicesChanged(force = true)
        } else {
            notifyDevicesChanged(force = false)
        }
    }

    private fun isSamePhysicalSender(existing: SlotState, macLabel: String, remoteIp: String): Boolean {
        val hasRealMac = macLabel != "00:00:00:00:00:00" && existing.macLabel != "00:00:00:00:00:00"
        return if (hasRealMac) {
            existing.macLabel == macLabel
        } else {
            existing.remoteIp == remoteIp
        }
    }

    private fun resolveEffectiveSlotLocked(
        requestedSlot: Int,
        macLabel: String,
        remoteIp: String,
        now: Long,
        onEvictedOldSlot: (Int) -> Unit
    ): Int {
        val occupant = slots[requestedSlot]
        if (occupant != null && synchronized(occupant) { isSamePhysicalSender(occupant, macLabel, remoteIp) }) {
            return requestedSlot
        }

        // Check if this same physical device is currently registered under another slot (e.g. 1P -> 2P switch).
        var existingOtherSlot: Int? = null
        for ((s, st) in slots) {
            if (s != requestedSlot && synchronized(st) { isSamePhysicalSender(st, macLabel, remoteIp) }) {
                existingOtherSlot = s
                break
            }
        }

        val requestedOccupiedByOther = occupant != null && synchronized(occupant) { (now - occupant.lastSeenMs) <= IDLE_TIMEOUT_MS }
        if (!requestedOccupiedByOther) {
            if (existingOtherSlot != null) {
                slots.remove(existingOtherSlot)
                onEvictedOldSlot(existingOtherSlot)
            }
            return requestedSlot
        }

        // Requested slot is actively used by another physical device: keep sender's existing slot or pick a free one.
        if (existingOtherSlot != null) {
            return existingOtherSlot
        }
        for (candidate in 0..3) {
            val st = slots[candidate]
            if (st == null || synchronized(st) { (now - st.lastSeenMs) > IDLE_TIMEOUT_MS }) {
                return candidate
            }
        }
        return requestedSlot
    }

    private fun notifyDevicesChanged(force: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (force) {
            lastNotifyMs.set(now)
            listener?.onDsuDevicesChanged(getMotionDevices())
            return
        }
        val prev = lastNotifyMs.get()
        if (now - prev < 1000L) return
        if (lastNotifyMs.compareAndSet(prev, now)) {
            listener?.onDsuDevicesChanged(getMotionDevices())
        }
    }

    private fun round2(v: Float): Double = (v * 100.0).roundToInt() / 100.0
    private fun round3(v: Float): Double = (v * 1000.0).roundToInt() / 1000.0
}
