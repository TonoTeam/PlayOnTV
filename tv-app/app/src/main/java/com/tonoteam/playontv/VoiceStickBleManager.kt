// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.mobiledebugkit.DebugTelemetry
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Redmi/Xiaomi/Android TV hardened BLE GATT Central for VoiceStick Protocol v2.
 * Key TV fixes:
 * - Unfiltered BLE scan + software matching (avoids MTK/Amlogic 128-bit ScanFilter drops)
 * - Direct connect to OS-bonded devices (bypasses Android 9-11 Location-off BLE scan blocks!)
 * - Optional "show all nearby BLE devices" mode for TVs that strip scan record names
 * - Full hardware / BT / Location diagnostics and live event log ring buffer
 */
@SuppressLint("MissingPermission")
class VoiceStickBleManager(private val context: Context) {

    companion object {
        private const val TAG = "VoiceStickBLE"
        private const val PREFS_NAME = "voicestick_tv_prefs"
        private const val KEY_SAVED_MACS = "saved_macs"
    }

    data class ScannedStick(
        val address: String,
        val name: String,
        val rssi: Int,
        val isVoiceStick: Boolean,
        val isPairingMode: Boolean,
        val isBonded: Boolean,
        val lastSeenMs: Long
    )

    data class ConnectedStickInfo(
        val id: UUID,
        val address: String,
        val name: String,
        val hardware: String,
        val firmwareVersion: String,
        val supportsMotionGame: Boolean,
        val batteryPercent: Int?,
        val charging: Boolean,
        val streamingImu: Boolean,
        val hz: Int,
        val statusLabel: String
    )

    data class BleDiagnostics(
        val hasBleFeature: Boolean,
        val btAdapterPresent: Boolean,
        val btEnabled: Boolean,
        val locationEnabled: Boolean,
        val isScanning: Boolean,
        val rawScanPackets: Int,
        val bondedTotalCount: Int,
        val recentLogs: List<String>
    )

    interface Listener {
        fun onScanResultsChanged(results: List<ScannedStick>)
        fun onDevicesChanged(devices: List<ConnectedStickInfo>)
        fun onDiagnosticsChanged(diag: BleDiagnostics)
        fun onImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double)
        fun onButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long)
        fun onIdentify(deviceId: UUID)
    }

    var listener: Listener? = null

    @Volatile
    var showAllBleDevices: Boolean = false
        set(value) {
            field = value
            notifyScanChanged()
        }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val btAdapter: BluetoothAdapter? get() = btManager?.adapter
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val timeFmt: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm:ss")

    private val scannedMap = ConcurrentHashMap<String, ScannedStick>()
    private val sessionsByMac = ConcurrentHashMap<String, DeviceSession>()
    private val macByUuid = ConcurrentHashMap<UUID, String>()
    private val bondedVsCache = ConcurrentHashMap.newKeySet<String>()
    @Volatile
    private var bondedSticksSnapshot: List<ScannedStick> = emptyList()
    private val logRing = ArrayDeque<String>()

    @Volatile
    private var isScanning = false
    private val rawScanPackets = AtomicInteger(0)
    @Volatile
    private var cachedBondedCount = 0
    private var receiverRegistered = false
    private val scanNotifyScheduled = AtomicBoolean(false)
    private val diagNotifyScheduled = AtomicBoolean(false)
    private val autoStopScanRunnable = Runnable {
        if (isScanning) {
            stopScanning()
        }
    }

    private val bondReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent?.action != BluetoothDevice.ACTION_BOND_STATE_CHANGED) return
            val device: BluetoothDevice? = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
            }
            val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.BOND_NONE)
            val prevState = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, BluetoothDevice.BOND_NONE)
            val mac = device?.address ?: return
            val session = sessionsByMac[mac]
            addLog("配对状态变化 $mac -> $state")
            DebugTelemetry.record("ble.bond.changed", mapOf("mac" to mac, "name" to (device.name ?: ""), "state" to state, "prev_state" to prevState, "ok" to (state == BluetoothDevice.BOND_BONDED)))
            refreshBondedCache()
            if (state == BluetoothDevice.BOND_BONDED) {
                if (session != null) {
                    mainHandler.postDelayed({ session.onBondedReady() }, 250L)
                }
                notifyScanChanged(immediate = true)
            } else if (state == BluetoothDevice.BOND_NONE && prevState == BluetoothDevice.BOND_BONDING) {
                if (session != null) {
                    mainHandler.post { session.onBondFailed("配对未完成，请点击重连") }
                }
                notifyScanChanged(immediate = true)
            }
        }
    }

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            handleScanResult(result)
        }

        override fun onBatchScanResults(results: MutableList<ScanResult>) {
            for (r in results) handleScanResult(r)
        }

        override fun onScanFailed(errorCode: Int) {
            isScanning = false
            mainHandler.removeCallbacks(autoStopScanRunnable)
            addLog("BLE 扫描失败 errorCode=$errorCode")
            DebugTelemetry.record("ble.scan.fail", mapOf("ok" to false, "error_code" to errorCode))
            notifyDiagnostics(immediate = true)
        }
    }

    private fun addLog(msg: String) {
        Log.i(TAG, msg)
        val line = "${LocalTime.now().format(timeFmt)} $msg"
        synchronized(logRing) {
            logRing.addLast(line)
            while (logRing.size > 10) logRing.removeFirst()
        }
    }

    private fun refreshBondedCache() {
        try {
            val now = SystemClock.elapsedRealtime()
            val bonded = btAdapter?.bondedDevices.orEmpty()
            cachedBondedCount = bonded.size
            val saved = getSavedMacs()
            bondedVsCache.clear()
            val snapshot = ArrayList<ScannedStick>()
            for (dev in bonded) {
                val mac = dev.address ?: continue
                val n = dev.name ?: ""
                val isVs = n.startsWith("VS-", ignoreCase = true) || n.contains("Stick", ignoreCase = true) || saved.contains(mac)
                if (isVs) {
                    bondedVsCache.add(mac)
                    snapshot.add(
                        ScannedStick(
                            address = mac,
                            name = if (n.isNotBlank()) n else "VS-${mac.takeLast(5).replace(":", "")}",
                            rssi = 0,
                            isVoiceStick = true,
                            isPairingMode = false,
                            isBonded = true,
                            lastSeenMs = now
                        )
                    )
                }
            }
            bondedSticksSnapshot = snapshot
        } catch (_: Throwable) {
        }
    }

    fun start() {
        if (!receiverRegistered) {
            val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
            if (Build.VERSION.SDK_INT >= 33) {
                context.registerReceiver(bondReceiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                context.registerReceiver(bondReceiver, filter)
            }
            receiverRegistered = true
        }
        refreshBondedCache()
        val d = getDiagnostics()
        addLog("初始化: BLE=${d.hasBleFeature} BT=${d.btEnabled} 定位=${d.locationEnabled} 已配对=${d.bondedTotalCount}")
        reconnectSavedDevices()
        startScanning()
    }

    fun stop() {
        stopScanning()
        if (receiverRegistered) {
            try {
                context.unregisterReceiver(bondReceiver)
            } catch (_: Throwable) {
            }
            receiverRegistered = false
        }
        for (session in sessionsByMac.values.toList()) {
            session.close()
        }
        sessionsByMac.clear()
        macByUuid.clear()
    }

    fun isBluetoothEnabled(): Boolean = btAdapter?.isEnabled == true

    fun isLocationEnabled(): Boolean {
        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return try {
            if (Build.VERSION.SDK_INT >= 28) {
                lm.isLocationEnabled
            } else {
                @Suppress("DEPRECATION")
                lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun getDiagnostics(): BleDiagnostics {
        val hasBle = context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
        val logs = synchronized(logRing) { logRing.toList() }
        return BleDiagnostics(
            hasBleFeature = hasBle,
            btAdapterPresent = btAdapter != null,
            btEnabled = isBluetoothEnabled(),
            locationEnabled = isLocationEnabled(),
            isScanning = isScanning,
            rawScanPackets = rawScanPackets.get(),
            bondedTotalCount = cachedBondedCount,
            recentLogs = logs
        )
    }

    fun startScanning(durationMs: Long = 10_000L) {
        val scanner = btAdapter?.bluetoothLeScanner
        if (scanner == null || !isBluetoothEnabled()) {
            addLog("无法扫描: 蓝牙未开启或不支持 BLE Scanner")
            DebugTelemetry.record("ble.scan.start", mapOf("ok" to false, "bt_enabled" to isBluetoothEnabled(), "location_enabled" to isLocationEnabled(), "reason" to "scanner_unavailable"))
            notifyScanChanged(immediate = true)
            notifyDiagnostics(immediate = true)
            return
        }
        if (isScanning) {
            stopScanning()
        }
        refreshBondedCache()
        scannedMap.clear()
        rawScanPackets.set(0)

        // Unfiltered BALANCED scan: avoids MTK/Amlogic 128-bit ScanFilter bugs while keeping CPU/radio smooth!
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .build()
        try {
            scanner.startScan(null, settings, scanCallback)
            isScanning = true
            mainHandler.removeCallbacks(autoStopScanRunnable)
            if (durationMs > 0L) {
                mainHandler.postDelayed(autoStopScanRunnable, durationMs)
            }
            addLog("开始扫描附近手柄 (${durationMs / 1000}s)…")
            DebugTelemetry.record("ble.scan.start", mapOf("ok" to true, "bt_enabled" to true, "location_enabled" to isLocationEnabled(), "bonded_count" to cachedBondedCount))
            notifyScanChanged(immediate = true)
            notifyDiagnostics(immediate = true)
        } catch (t: Throwable) {
            isScanning = false
            addLog("启动扫描异常: ${t.message}")
            DebugTelemetry.record("ble.scan.start", mapOf("ok" to false, "error" to (t.message ?: t.javaClass.simpleName)))
            notifyDiagnostics(immediate = true)
        }
    }

    fun stopScanning() {
        mainHandler.removeCallbacks(autoStopScanRunnable)
        if (!isScanning) return
        try {
            btAdapter?.bluetoothLeScanner?.stopScan(scanCallback)
        } catch (_: Throwable) {
        }
        isScanning = false
        notifyDiagnostics(immediate = true)
    }

    /**
     * Returns both OS-bonded candidates (even when BLE scanning is blocked by TV ROM!)
     * and live-scanned nearby BLE devices.
     */
    fun getVisibleCandidates(): List<ScannedStick> {
        val now = SystemClock.elapsedRealtime()
        val combined = LinkedHashMap<String, ScannedStick>()

        // 1. Always include cached OS-bonded VoiceSticks (zero Binder IPC on UI thread!)
        for (entry in bondedSticksSnapshot) {
            combined[entry.address] = entry
        }

        // 2. Merge live BLE scan results
        for (entry in scannedMap.values) {
            if (now - entry.lastSeenMs > 30_000L) continue
            if (entry.isVoiceStick || showAllBleDevices) {
                val prev = combined[entry.address]
                combined[entry.address] = if (prev != null) {
                    entry.copy(isBonded = prev.isBonded || entry.isBonded)
                } else {
                    entry
                }
            }
        }

        return combined.values.sortedWith(
            compareByDescending<ScannedStick> { it.isVoiceStick }
                .thenByDescending { it.isBonded }
                .thenByDescending { it.isPairingMode }
                .thenByDescending { if (it.rssi == 0) -30 else it.rssi }
        )
    }

    fun getConnectedSticks(): List<ConnectedStickInfo> {
        return sessionsByMac.values.map { it.toInfo() }.sortedBy { it.name }
    }

    fun getMotionDevices(): List<ConnectedStickInfo> {
        return sessionsByMac.values
            .filter { it.initialized && it.supportsMotionGame }
            .map { it.toInfo() }
            .sortedWith(compareBy<ConnectedStickInfo> { it.name }.thenBy { it.id.toString() })
    }

    fun connectByAddress(address: String) {
        val adapter = btAdapter ?: return
        val existing = sessionsByMac[address]
        if (existing != null && existing.isConnectingOrConnected()) {
            addLog("已在连接中: $address")
            return
        }
        existing?.close()

        val device = try {
            adapter.getRemoteDevice(address)
        } catch (t: Throwable) {
            addLog("无效地址 $address")
            return
        }
        val scanned = scannedMap[address]
        val name = scanned?.name?.takeIf { it.isNotBlank() }
            ?: device.name?.takeIf { it.isNotBlank() }
            ?: "VS-${address.takeLast(5).replace(":", "")}"

        // Pause active BLE scan during GATT connect/pairing to prevent radio contention & UI lag
        if (isScanning) {
            stopScanning()
        }

        // Only persist MAC after a successful authorized Protocol v2 handshake (never before!)
        val session = DeviceSession(device, name)
        sessionsByMac[address] = session
        macByUuid[session.deviceUuid] = address
        addLog("发起 GATT 连接: $name ($address)")
        notifyDevicesChanged()
        session.connect()
    }

    fun disconnectDevice(address: String, forget: Boolean = false) {
        if (forget) removeKnownMac(address)
        val session = sessionsByMac.remove(address)
        if (session != null) {
            macByUuid.remove(session.deviceUuid)
            session.close()
            addLog("已断开 ${session.name}")
        }
        notifyDevicesChanged()
        notifyScanChanged()
    }

    fun startImu(deviceId: UUID, rateHz: Int = 100, leaseMs: Int = 3000) {
        sessionFor(deviceId)?.startImu(rateHz, leaseMs)
    }

    fun renewImu(deviceId: UUID) {
        sessionFor(deviceId)?.renewImu()
    }

    fun stopImu(deviceId: UUID) {
        sessionFor(deviceId)?.stopImu()
    }

    fun setDisplay(deviceId: UUID, scene: String, text: String) {
        sessionFor(deviceId)?.setDisplay(scene, text)
    }

    private fun sessionFor(deviceId: UUID): DeviceSession? {
        val mac = macByUuid[deviceId] ?: return null
        return sessionsByMac[mac]
    }

    private fun handleScanResult(result: ScanResult) {
        val pktCount = rawScanPackets.incrementAndGet()
        val dev = result.device ?: return
        val mac = dev.address ?: return
        val record = result.scanRecord

        // Zero-IPC fast filter BEFORE touching dev.name / dev.bondState!
        // Office/living-room BLE environments emit 300-500 non-VoiceStick packets/sec;
        // skipping unrelated devices immediately eliminates main-thread Binder IPC storms.
        var isPairing = false
        var isReconnect = false
        var isService = false
        val parcelUuids = record?.serviceUuids
        if (parcelUuids != null) {
            for (pu in parcelUuids) {
                val u = pu.uuid
                if (u == VoiceStickProtocol.PAIRING_ADV_UUID) isPairing = true
                else if (u == VoiceStickProtocol.RECONNECT_ADV_UUID) isReconnect = true
                else if (u == VoiceStickProtocol.SERVICE_UUID) isService = true
            }
        }
        val recName = record?.deviceName ?: ""
        val isCachedBondedVs = bondedVsCache.contains(mac)
        val isVsFast = isPairing || isReconnect || isService || isCachedBondedVs ||
            recName.startsWith("VS-", ignoreCase = true) ||
            recName.contains("VoiceStick", ignoreCase = true) ||
            recName.contains("StickS3", ignoreCase = true)

        if (pktCount == 1) {
            val firstName = if (recName.isNotBlank()) recName else "BLE-${mac.takeLast(8)}"
            DebugTelemetry.record("ble.scan.first_packet", mapOf("ok" to true, "name" to firstName, "mac" to mac, "rssi" to result.rssi, "is_vs" to isVsFast))
        }

        if (!isVsFast && !showAllBleDevices) {
            return
        }

        val rawName = if (recName.isNotBlank()) recName else (dev.name ?: "")
        val isVs = isVsFast ||
            rawName.startsWith("VS-", ignoreCase = true) ||
            rawName.contains("VoiceStick", ignoreCase = true) ||
            rawName.contains("StickS3", ignoreCase = true)

        val displayName = if (rawName.isNotBlank()) rawName else "BLE-${mac.takeLast(8)}"
        val isBonded = isCachedBondedVs || dev.bondState == BluetoothDevice.BOND_BONDED

        val prev = scannedMap[mac]
        val entry = ScannedStick(
            address = mac,
            name = displayName,
            rssi = result.rssi,
            isVoiceStick = isVs,
            isPairingMode = isPairing,
            isBonded = isBonded,
            lastSeenMs = SystemClock.elapsedRealtime()
        )
        scannedMap[mac] = entry

        val metadataChanged = prev == null ||
            prev.name != entry.name ||
            prev.isVoiceStick != entry.isVoiceStick ||
            prev.isPairingMode != entry.isPairingMode ||
            prev.isBonded != entry.isBonded

        if (prev == null && isVs) {
            addLog("发现 VoiceStick: $displayName ($mac, ${result.rssi}dBm)")
            DebugTelemetry.record(
                "ble.scan.found_vs",
                mapOf(
                    "ok" to true,
                    "name" to displayName,
                    "mac" to mac,
                    "rssi" to result.rssi,
                    "is_pairing" to isPairing,
                    "is_reconnect" to isReconnect,
                    "is_bonded" to isBonded
                )
            )
        }

        if (metadataChanged && (isVs || showAllBleDevices)) {
            notifyScanChanged(immediate = (prev == null && isVs))
        }

        // Auto-reconnect ONLY devices genuinely bonded to THIS Android device (never spam unbonded Sticks owned by another PC!)
        if (isVs && isBonded && (isReconnect || isPairing || getSavedMacs().contains(mac)) && sessionsByMac[mac] == null) {
            mainHandler.post { connectByAddress(mac) }
        }
    }

    fun reconnectSavedDevices() {
        val adapter = btAdapter ?: return
        if (!adapter.isEnabled) return
        refreshBondedCache()
        // Only auto-connect OS-bonded VoiceSticks (prevents status=19 storms on unbonded Sticks paired to another computer!)
        val saved = getSavedMacs()
        val bondedVs = try {
            adapter.bondedDevices.orEmpty()
                .filter {
                    val n = it.name ?: ""
                    n.startsWith("VS-", ignoreCase = true) || n.contains("Stick", ignoreCase = true) || saved.contains(it.address)
                }
                .map { it.address }
        } catch (_: Throwable) {
            emptyList()
        }
        DebugTelemetry.record("ble.reconnect_saved", mapOf("bonded_vs_count" to bondedVs.size))
        for (mac in bondedVs.distinct()) {
            val existing = sessionsByMac[mac]
            if (existing == null) {
                connectByAddress(mac)
            } else if (existing.isAwaitingBondAuth() && existing.device.bondState == BluetoothDevice.BOND_BONDED) {
                mainHandler.post { existing.onBondedReady() }
            }
        }
    }

    private fun getSavedMacs(): Set<String> = prefs.getStringSet(KEY_SAVED_MACS, emptySet())?.toSet() ?: emptySet()

    private fun saveKnownMac(mac: String) {
        val next = getSavedMacs().toMutableSet()
        if (next.add(mac)) prefs.edit().putStringSet(KEY_SAVED_MACS, next).apply()
    }

    private fun removeKnownMac(mac: String) {
        val next = getSavedMacs().toMutableSet()
        if (next.remove(mac)) prefs.edit().putStringSet(KEY_SAVED_MACS, next).apply()
    }

    private fun notifyDevicesChanged() {
        mainHandler.post { listener?.onDevicesChanged(getConnectedSticks()) }
    }

    private fun notifyScanChanged(immediate: Boolean = false) {
        if (immediate) {
            scanNotifyScheduled.set(false)
            mainHandler.post { listener?.onScanResultsChanged(getVisibleCandidates()) }
            return
        }
        if (!scanNotifyScheduled.compareAndSet(false, true)) return
        mainHandler.postDelayed({
            scanNotifyScheduled.set(false)
            listener?.onScanResultsChanged(getVisibleCandidates())
        }, 600L)
    }

    private fun notifyDiagnostics(immediate: Boolean = false) {
        if (immediate) {
            diagNotifyScheduled.set(false)
            mainHandler.post { listener?.onDiagnosticsChanged(getDiagnostics()) }
            return
        }
        if (!diagNotifyScheduled.compareAndSet(false, true)) return
        mainHandler.postDelayed({
            diagNotifyScheduled.set(false)
            listener?.onDiagnosticsChanged(getDiagnostics())
        }, 500L)
    }

    // ==================== PER-DEVICE BLE GATT SESSION ====================

    private enum class GattOpKind {
        MTU,
        DISCOVER,
        READ,
        DESC_WRITE,
        CHAR_WRITE
    }

    private inner class DeviceSession(
        val device: BluetoothDevice,
        var name: String
    ) {
        val address: String = device.address
        @Volatile
        var deviceUuid: UUID = VoiceStickProtocol.uuidFromMac(address)
        @Volatile
        var initialized = false
        @Volatile
        var supportsMotionGame = false

        private var gatt: BluetoothGatt? = null
        private var attMtu = 23
        private var connState = BluetoothProfile.STATE_DISCONNECTED
        private var statusLabel = "连接中…"
        private var hardware = "stick_s3"
        private var firmwareVersion = ""
        private var batteryPercent: Int? = null
        private var charging = false

        private var streamTxChar: BluetoothGattCharacteristic? = null
        private var controlTxChar: BluetoothGattCharacteristic? = null
        private var controlRxChar: BluetoothGattCharacteristic? = null
        private var authorizedChar: BluetoothGattCharacteristic? = null

        private var buttonsList: List<String> = listOf("primary", "secondary")
        private var accelLsbPerG: Double = VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G
        private var gyroLsbPerDps: Double = VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS
        private var supportedRatesHz: List<Int> = listOf(50, 100)
        private var hasDisplay = true

        private var nextRpcId = 1
        private var nextTxMsgId = 0
        private val reassembler = VoiceStickProtocol.ControlReassembler()
        private val pendingRpc = ConcurrentHashMap<Int, (JSONObject?, String?) -> Unit>()

        private var inputStreamId: Int? = null
        private var lastInputSeq: Int? = null
        private var buttonsMask: Long = 0L
        private var secondaryDownAtMs: Long? = null

        @Volatile
        private var imuStreamId: Int? = null
        @Volatile
        private var imuRateHz = 0
        @Volatile
        private var imuInFlight = false
        private var lastDisplayKey = ""

        private var sampleCountWindow = 0
        private var hzWindowStartMs = SystemClock.elapsedRealtime()
        private var lastHzTelemetryMs = 0L
        private var connectStartedAtMs = 0L
        @Volatile
        private var currentHz = 0

        private val opQueue = ArrayDeque<GattOp>()
        private val opIdGen = AtomicLong(0L)
        private var activeOp: GattOp? = null
        private var activeOpId: Long = 0L
        private var opTimeoutRunnable: Runnable? = null

        private var closed = false
        private var awaitingBondAuth = false
        private var bondStartedAtMs = 0L
        private var sawBondingState = false
        private var serviceDiscoveryRetries = 0
        private var cccdRetries = 0
        private var connectTimeoutRunnable: Runnable? = null
        private var bondWatchdogRunnable: Runnable? = null

        private inner class GattOp(
            val id: Long,
            val kind: GattOpKind,
            val name: String,
            val run: () -> Boolean
        )

        fun isConnectingOrConnected(): Boolean =
            !closed && (connState == BluetoothProfile.STATE_CONNECTED || connState == BluetoothProfile.STATE_CONNECTING)

        fun isAwaitingBondAuth(): Boolean = !closed && awaitingBondAuth

        fun toInfo(): ConnectedStickInfo = ConnectedStickInfo(
            id = deviceUuid,
            address = address,
            name = name,
            hardware = hardware,
            firmwareVersion = firmwareVersion,
            supportsMotionGame = initialized && supportsMotionGame,
            batteryPercent = batteryPercent,
            charging = charging,
            streamingImu = imuStreamId != null,
            hz = if (imuStreamId != null) currentHz else 0,
            statusLabel = statusLabel
        )

        fun connect() {
            closed = false
            awaitingBondAuth = false
            serviceDiscoveryRetries = 0
            cccdRetries = 0
            connectStartedAtMs = SystemClock.elapsedRealtime()
            connState = BluetoothProfile.STATE_CONNECTING
            statusLabel = "正在连接…"
            DebugTelemetry.record("ble.gatt.connect_start", mapOf("name" to name, "mac" to address, "bond_state" to device.bondState))
            notifyDevicesChanged()
            startConnectWatchdog()
            gatt = device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
        }

        fun close() {
            closed = true
            initialized = false
            awaitingBondAuth = false
            imuStreamId = null
            imuInFlight = false
            stopConnectWatchdog()
            stopBondWatchdog()
            clearOps()
            try {
                gatt?.disconnect()
                gatt?.close()
            } catch (_: Throwable) {
            }
            gatt = null
            connState = BluetoothProfile.STATE_DISCONNECTED
        }

        private fun startConnectWatchdog() {
            stopConnectWatchdog()
            val r = Runnable {
                if (closed || connState != BluetoothProfile.STATE_CONNECTING) return@Runnable
                addLog("[$name] GATT 连接超时 (12s)")
                DebugTelemetry.record("ble.gatt.connect_timeout", mapOf("ok" to false, "name" to name, "mac" to address))
                statusLabel = "连接超时，请重试"
                notifyDevicesChanged()
                disconnectDevice(address, forget = false)
            }
            connectTimeoutRunnable = r
            mainHandler.postDelayed(r, 12_000L)
        }

        private fun stopConnectWatchdog() {
            connectTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
            connectTimeoutRunnable = null
        }

        private fun startBondWatchdog() {
            stopBondWatchdog()
            bondStartedAtMs = SystemClock.elapsedRealtime()
            sawBondingState = (device.bondState == BluetoothDevice.BOND_BONDING)
            val poller = object : Runnable {
                override fun run() {
                    if (closed || !awaitingBondAuth || connState != BluetoothProfile.STATE_CONNECTED) {
                        stopBondWatchdog()
                        return
                    }
                    val state = try {
                        device.bondState
                    } catch (_: Throwable) {
                        BluetoothDevice.BOND_NONE
                    }
                    if (state == BluetoothDevice.BOND_BONDED) {
                        stopBondWatchdog()
                        refreshBondedCache()
                        DebugTelemetry.record(
                            "ble.bond.poll_detected",
                            mapOf("ok" to true, "name" to name, "mac" to address, "elapsed_ms" to (SystemClock.elapsedRealtime() - bondStartedAtMs))
                        )
                        onBondedReady()
                        return
                    }
                    if (state == BluetoothDevice.BOND_BONDING) {
                        sawBondingState = true
                    } else if (sawBondingState && state == BluetoothDevice.BOND_NONE) {
                        onBondFailed("配对已取消，请重试")
                        return
                    }
                    if (SystemClock.elapsedRealtime() - bondStartedAtMs >= 25_000L) {
                        onBondFailed("配对超时，请长按侧键3秒重试")
                        return
                    }
                    mainHandler.postDelayed(this, 400L)
                }
            }
            bondWatchdogRunnable = poller
            mainHandler.postDelayed(poller, 400L)
        }

        private fun stopBondWatchdog() {
            bondWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
            bondWatchdogRunnable = null
        }

        private fun startServiceDiscovery(g: BluetoothGatt) {
            statusLabel = "发现服务中…"
            notifyDevicesChanged()
            enqueueOp(GattOpKind.MTU, "requestMtu") { g.requestMtu(247) }
            enqueueOp(GattOpKind.DISCOVER, "discoverServices") { g.discoverServices() }
        }

        fun onBondedReady() {
            stopBondWatchdog()
            if (closed || connState != BluetoothProfile.STATE_CONNECTED) return
            val g = gatt ?: return
            if (awaitingBondAuth) {
                awaitingBondAuth = false
                statusLabel = "配对成功，正在初始化…"
                notifyDevicesChanged()
                if (authorizedChar != null) {
                    readAuthorizedAndHandshake()
                } else {
                    startServiceDiscovery(g)
                }
            }
        }

        fun onBondFailed(reason: String) {
            stopBondWatchdog()
            if (closed || !awaitingBondAuth) return
            awaitingBondAuth = false
            statusLabel = reason
            addLog("[$name] $reason")
            DebugTelemetry.record("ble.bond.failed", mapOf("ok" to false, "name" to name, "mac" to address, "reason" to reason))
            notifyDevicesChanged()
            mainHandler.postDelayed({
                if (!closed && !initialized) {
                    disconnectDevice(address, forget = false)
                }
            }, 1800L)
        }

        private fun enqueueOp(kind: GattOpKind, opName: String, block: () -> Boolean) {
            mainHandler.post {
                if (closed || gatt == null) return@post
                opQueue.addLast(GattOp(opIdGen.incrementAndGet(), kind, opName, block))
                drainQueue()
            }
        }

        private fun drainQueue() {
            if (activeOp != null || closed) return
            val next = opQueue.pollFirst() ?: return
            activeOp = next
            activeOpId = next.id
            val timeout = Runnable {
                if (activeOp?.id != next.id) return@Runnable
                addLog("[$name] GATT 超时: ${next.name}")
                DebugTelemetry.record("ble.gatt.op_timeout", mapOf("ok" to false, "name" to name, "op" to next.name))
                opTimeoutRunnable = null
                activeOp = null
                activeOpId = 0L
                drainQueue()
            }
            opTimeoutRunnable = timeout
            mainHandler.postDelayed(timeout, 4000L)
            val ok = try {
                next.run()
            } catch (t: Throwable) {
                addLog("[$name] GATT 异常 ${next.name}: ${t.message}")
                false
            }
            if (!ok) completeOp(expectedOpId = next.id)
        }

        private fun completeOp(expectedKind: GattOpKind? = null, expectedOpId: Long? = null) {
            mainHandler.post {
                val current = activeOp ?: return@post
                if (expectedOpId != null && current.id != expectedOpId) return@post
                if (expectedKind != null && current.kind != expectedKind) return@post
                opTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                opTimeoutRunnable = null
                activeOp = null
                activeOpId = 0L
                drainQueue()
            }
        }

        private fun clearOps() {
            mainHandler.post {
                opTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                opTimeoutRunnable = null
                opQueue.clear()
                activeOp = null
                activeOpId = 0L
            }
        }

        private val gattCallback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
                connState = newState
                stopConnectWatchdog()
                val durMs = (SystemClock.elapsedRealtime() - connectStartedAtMs).coerceAtLeast(0L)
                DebugTelemetry.record(
                    "ble.gatt.state_change",
                    mapOf("name" to name, "mac" to address, "status" to status, "new_state" to newState, "duration_ms" to durMs, "ok" to (status == 0 && newState == BluetoothProfile.STATE_CONNECTED))
                )
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    statusLabel = "已连接，准备初始化…"
                    addLog("[$name] GATT 已连接 (status=$status)")
                    notifyDevicesChanged()
                    mainHandler.postDelayed({
                        if (closed || connState != BluetoothProfile.STATE_CONNECTED) return@postDelayed
                        try {
                            g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                        } catch (_: Throwable) {
                        }
                        when (device.bondState) {
                            BluetoothDevice.BOND_BONDED -> {
                                startServiceDiscovery(g)
                            }
                            BluetoothDevice.BOND_BONDING -> {
                                statusLabel = "蓝牙配对中，请点允许…"
                                awaitingBondAuth = true
                                notifyDevicesChanged()
                                startBondWatchdog()
                            }
                            else -> {
                                // Per docs/protocol.md: initiate bonding ~350ms after link up before reading encrypted chars!
                                statusLabel = "正在发起蓝牙配对，请点允许…"
                                awaitingBondAuth = true
                                notifyDevicesChanged()
                                addLog("[$name] 未配对，主动发起 createBond()")
                                val started = try {
                                    device.createBond()
                                } catch (t: Throwable) {
                                    addLog("[$name] createBond 异常: ${t.message}")
                                    false
                                }
                                DebugTelemetry.record("ble.bond.create", mapOf("name" to name, "mac" to address, "started" to started))
                                if (started) {
                                    startBondWatchdog()
                                } else {
                                    // Some ROMs return false when already bonding or require SMP via encrypted char read
                                    mainHandler.postDelayed({
                                        if (closed || connState != BluetoothProfile.STATE_CONNECTED) return@postDelayed
                                        if (device.bondState == BluetoothDevice.BOND_BONDED) {
                                            onBondedReady()
                                        } else {
                                            awaitingBondAuth = false
                                            startServiceDiscovery(g)
                                        }
                                    }, 400L)
                                }
                            }
                        }
                    }, 350L)
                } else {
                    stopBondWatchdog()
                    awaitingBondAuth = false
                    initialized = false
                    imuStreamId = null
                    imuInFlight = false
                    currentHz = 0
                    clearOps()
                    statusLabel = if (status == 19) "被设备拒绝(请长按Stick侧键3秒进配对)" else "已断开 (status=$status)"
                    addLog(
                        if (status == 19) "[$name] 被拒绝(status=19)：请先断开原电脑并长按侧键3秒进入配对"
                        else "[$name] GATT 断开 status=$status"
                    )
                    try {
                        g.close()
                    } catch (_: Throwable) {
                    }
                    if (!closed) {
                        sessionsByMac.remove(address)
                        macByUuid.remove(deviceUuid)
                        notifyDevicesChanged()
                        notifyScanChanged()
                    }
                }
            }

            override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) {
                if (status == BluetoothGatt.GATT_SUCCESS && mtu >= 23) attMtu = mtu
                addLog("[$name] MTU=$attMtu")
                DebugTelemetry.record("ble.gatt.mtu", mapOf("name" to name, "mtu" to attMtu, "status" to status, "ok" to (status == BluetoothGatt.GATT_SUCCESS)))
                completeOp(expectedKind = GattOpKind.MTU)
            }

            override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
                completeOp(expectedKind = GattOpKind.DISCOVER)
                val svc = if (status == BluetoothGatt.GATT_SUCCESS) g.getService(VoiceStickProtocol.SERVICE_UUID) else null
                DebugTelemetry.record(
                    "ble.gatt.services",
                    mapOf("name" to name, "status" to status, "service_count" to g.services.size, "has_vs_service" to (svc != null), "retry" to serviceDiscoveryRetries, "ok" to (svc != null))
                )
                if (status != BluetoothGatt.GATT_SUCCESS || svc == null) {
                    if (serviceDiscoveryRetries < 1 && !closed && connState == BluetoothProfile.STATE_CONNECTED) {
                        serviceDiscoveryRetries++
                        addLog("[$name] 重试发现服务 (status=$status)")
                        mainHandler.postDelayed({
                            if (!closed && connState == BluetoothProfile.STATE_CONNECTED) {
                                enqueueOp(GattOpKind.DISCOVER, "discoverServicesRetry") { g.discoverServices() }
                            }
                        }, 600L)
                        return
                    }
                    statusLabel = if (status != BluetoothGatt.GATT_SUCCESS) "发现服务失败 (status=$status)" else "非 VoiceStick 设备"
                    addLog("[$name] $statusLabel")
                    notifyDevicesChanged()
                    return
                }
                streamTxChar = svc.getCharacteristic(VoiceStickProtocol.STREAM_TX_UUID)
                controlTxChar = svc.getCharacteristic(VoiceStickProtocol.CONTROL_TX_UUID)
                controlRxChar = svc.getCharacteristic(VoiceStickProtocol.CONTROL_RX_UUID)
                authorizedChar = svc.getCharacteristic(VoiceStickProtocol.AUTHORIZED_UUID)
                readAuthorizedAndHandshake()
            }

            override fun onCharacteristicRead(
                g: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray,
                status: Int
            ) {
                handleAuthRead(characteristic, value, status)
            }

            @Deprecated("Deprecated in API 33")
            override fun onCharacteristicRead(
                g: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int
            ) {
                if (Build.VERSION.SDK_INT < 33) {
                    @Suppress("DEPRECATION")
                    handleAuthRead(characteristic, characteristic.value ?: ByteArray(0), status)
                }
            }

            override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
                completeOp(expectedKind = GattOpKind.DESC_WRITE)
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    addLog("[$name] CCCD 写入失败 status=$status")
                    DebugTelemetry.record("ble.gatt.cccd_fail", mapOf("ok" to false, "name" to name, "status" to status, "char" to descriptor.characteristic.uuid.toString()))
                    if ((status == 5 || status == 15) && cccdRetries < 1 && !closed && connState == BluetoothProfile.STATE_CONNECTED) {
                        cccdRetries++
                        mainHandler.postDelayed({
                            if (!closed && connState == BluetoothProfile.STATE_CONNECTED && !initialized) {
                                enableNotifications()
                            }
                        }, 500L)
                    } else {
                        statusLabel = "订阅失败，请断开重试"
                        notifyDevicesChanged()
                    }
                    return
                }
                if (descriptor.characteristic.uuid == VoiceStickProtocol.STREAM_TX_UUID) {
                    beginProtocolV2Init()
                }
            }

            override fun onCharacteristicWrite(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
                completeOp(expectedKind = GattOpKind.CHAR_WRITE)
            }

            override fun onCharacteristicChanged(
                g: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray
            ) {
                handleIncomingNotification(characteristic.uuid, value)
            }

            @Deprecated("Deprecated in API 33")
            override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
                if (Build.VERSION.SDK_INT < 33) {
                    @Suppress("DEPRECATION")
                    val v = characteristic.value ?: return
                    handleIncomingNotification(characteristic.uuid, v)
                }
            }
        }

        private fun readAuthorizedAndHandshake() {
            val g = gatt ?: return
            val auth = authorizedChar
            if (auth != null) {
                statusLabel = "蓝牙加密校验中…"
                notifyDevicesChanged()
                enqueueOp(GattOpKind.READ, "readAuthorized") { g.readCharacteristic(auth) }
            } else {
                enableNotifications()
            }
        }

        private fun handleAuthRead(char: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
            completeOp(expectedKind = GattOpKind.READ)
            if (char.uuid != VoiceStickProtocol.AUTHORIZED_UUID) return
            val authed = status == BluetoothGatt.GATT_SUCCESS && value.isNotEmpty() && value[0].toInt() == 1
            addLog("[$name] 授权校验 status=$status authed=$authed bond=${device.bondState}")
            DebugTelemetry.record("ble.gatt.auth_read", mapOf("name" to name, "status" to status, "authed" to authed, "bond_state" to device.bondState, "ok" to authed))
            if (authed) {
                enableNotifications()
            } else if (device.bondState != BluetoothDevice.BOND_BONDED) {
                statusLabel = "请在弹窗中点击配对…"
                awaitingBondAuth = true
                notifyDevicesChanged()
                val started = try {
                    device.createBond()
                } catch (_: Throwable) {
                    false
                }
                if (started || device.bondState == BluetoothDevice.BOND_BONDING) {
                    startBondWatchdog()
                } else {
                    onBondFailed("配对请求未发起，请重试")
                }
            } else {
                mainHandler.postDelayed({
                    if (!closed && connState == BluetoothProfile.STATE_CONNECTED && !initialized) {
                        enableNotifications()
                    }
                }, 400L)
            }
        }

        private fun enableNotifications() {
            val g = gatt ?: return
            val cTx = controlTxChar
            val sTx = streamTxChar
            if (cTx == null || sTx == null || controlRxChar == null) {
                statusLabel = "特征值缺失"
                notifyDevicesChanged()
                return
            }
            enableCccd(g, cTx)
            enableCccd(g, sTx)
        }

        private fun enableCccd(g: BluetoothGatt, ch: BluetoothGattCharacteristic) {
            enqueueOp(GattOpKind.DESC_WRITE, "enableNotify:${ch.uuid}") {
                g.setCharacteristicNotification(ch, true)
                val desc = ch.getDescriptor(VoiceStickProtocol.CCCD_UUID) ?: return@enqueueOp false
                if (Build.VERSION.SDK_INT >= 33) {
                    g.writeDescriptor(desc, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS
                } else {
                    @Suppress("DEPRECATION")
                    desc.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    @Suppress("DEPRECATION")
                    g.writeDescriptor(desc)
                }
            }
        }

        private fun beginProtocolV2Init() {
            statusLabel = "握手 Protocol v2…"
            notifyDevicesChanged()
            sendRpc("device.get_info", null) { result, err ->
                if (result == null) {
                    statusLabel = "握手失败: ${err ?: "超时"}"
                    addLog("[$name] get_info 失败: $err")
                    notifyDevicesChanged()
                    return@sendRpc
                }
                parseDeviceInfo(result)
                sendRpc("device.reset", null) { _, _ ->
                    sendRpc("stream.start", JSONObject().put("kind", "input")) { inputRes, _ ->
                        if (inputRes != null) {
                            inputStreamId = inputRes.optInt("stream_id", 0).takeIf { it > 0 }
                            buttonsMask = inputRes.optLong("buttons_mask", 0L)
                            lastInputSeq = null
                        }
                        initialized = true
                        saveKnownMac(address)
                        statusLabel = if (supportsMotionGame) "6轴体感已就绪" else "已就绪 (无IMU)"
                        setDisplay("idle", "PlayOnTV")
                        addLog("[$name] 就绪! fw=$firmwareVersion motion=$supportsMotionGame")
                        DebugTelemetry.record(
                            "ble.device.ready",
                            mapOf(
                                "ok" to true,
                                "name" to name,
                                "uuid" to deviceUuid.toString(),
                                "hw" to hardware,
                                "fw" to firmwareVersion,
                                "motion_supported" to supportsMotionGame,
                                "rates_hz" to supportedRatesHz.joinToString(","),
                                "battery_pct" to batteryPercent,
                                "handshake_ms" to (SystemClock.elapsedRealtime() - connectStartedAtMs).coerceAtLeast(0L)
                            )
                        )
                        notifyDevicesChanged()
                    }
                }
            }
        }

        private fun parseDeviceInfo(res: JSONObject) {
            hardware = res.optString("hardware", "stick_s3")
            firmwareVersion = res.optString("firmware_version", "")
            val uuidStr = res.optString("device_uuid", "")
            if (uuidStr.isNotEmpty()) {
                try {
                    val parsed = UUID.fromString(uuidStr)
                    macByUuid.remove(deviceUuid)
                    deviceUuid = parsed
                    macByUuid[deviceUuid] = address
                } catch (_: Throwable) {
                }
            }
            val btnArr = res.optJSONArray("buttons")
            if (btnArr != null && btnArr.length() > 0) {
                buttonsList = (0 until btnArr.length()).map { btnArr.optString(it) }
            }
            val imu = res.optJSONObject("streams")?.optJSONObject("imu")
            if (imu != null) {
                val chs = imu.optJSONArray("channels")
                var hasAccel = false
                var hasGyro = false
                if (chs != null) {
                    for (i in 0 until chs.length()) {
                        if (chs.optString(i) == "accel") hasAccel = true
                        if (chs.optString(i) == "gyro") hasGyro = true
                    }
                }
                supportsMotionGame = hasAccel && hasGyro
                accelLsbPerG = imu.optDouble("accel_lsb_per_g", VoiceStickProtocol.LEGACY_ACCEL_LSB_PER_G)
                gyroLsbPerDps = imu.optDouble("gyro_lsb_per_dps", VoiceStickProtocol.LEGACY_GYRO_LSB_PER_DPS)
                val rates = imu.optJSONArray("rates_hz")
                if (rates != null && rates.length() > 0) {
                    supportedRatesHz = (0 until rates.length()).map { rates.optInt(it) }
                }
            } else {
                supportsMotionGame = false
            }
            hasDisplay = !res.isNull("display")
            res.optJSONObject("battery")?.let { bat ->
                if (bat.has("percent")) batteryPercent = bat.optInt("percent")
                charging = bat.optBoolean("charging", false)
            }
        }

        fun startImu(rateHz: Int, leaseMs: Int) {
            if (!initialized || !supportsMotionGame) return
            val actualRate = if (supportedRatesHz.contains(rateHz)) rateHz else (supportedRatesHz.maxOrNull() ?: 50)
            if (imuStreamId != null && imuRateHz == actualRate) {
                renewImu()
                return
            }
            if (imuInFlight) return
            val existing = imuStreamId
            if (existing != null) {
                imuInFlight = true
                imuStreamId = null
                sendRpc("stream.stop", JSONObject().put("stream_id", existing)) { _, _ ->
                    imuInFlight = false
                    startImu(actualRate, leaseMs)
                }
                return
            }
            imuInFlight = true
            val params = JSONObject()
                .put("kind", "imu")
                .put("format", JSONObject().put("channels", JSONArray().put("accel").put("gyro")).put("rate_hz", actualRate))
                .put("lease_ms", leaseMs)
            sendRpc("stream.start", params) { res, err ->
                imuInFlight = false
                if (res != null) {
                    val sid = res.optInt("stream_id", 0)
                    if (sid > 0) {
                        imuStreamId = sid
                        imuRateHz = actualRate
                        sampleCountWindow = 0
                        hzWindowStartMs = SystemClock.elapsedRealtime()
                        addLog("[$name] IMU ${actualRate}Hz 流已开启")
                        DebugTelemetry.record("ble.imu.start", mapOf("ok" to true, "name" to name, "rate_hz" to actualRate, "stream_id" to sid))
                        notifyDevicesChanged()
                    }
                } else {
                    addLog("[$name] 开启 IMU 失败: $err")
                    DebugTelemetry.record("ble.imu.start", mapOf("ok" to false, "name" to name, "rate_hz" to actualRate, "error" to (err ?: "unknown")))
                }
            }
        }

        fun renewImu() {
            val sid = imuStreamId ?: return
            sendNotification("stream.renew", JSONObject().put("stream_id", sid))
        }

        fun stopImu() {
            val sid = imuStreamId ?: return
            imuStreamId = null
            imuRateHz = 0
            currentHz = 0
            sendRpc("stream.stop", JSONObject().put("stream_id", sid)) { _, _ -> }
            notifyDevicesChanged()
        }

        fun setDisplay(scene: String, text: String) {
            if (!initialized || !hasDisplay) return
            val key = "$scene|$text"
            if (key == lastDisplayKey) return
            lastDisplayKey = key
            sendNotification("display.set", JSONObject().put("scene", scene).put("text", text))
        }

        private fun sendRpc(method: String, params: JSONObject?, cb: (JSONObject?, String?) -> Unit) {
            val id = nextRpcId++
            val startedMs = SystemClock.elapsedRealtime()
            val obj = JSONObject().put("id", id).put("method", method)
            if (params != null) obj.put("params", params)
            pendingRpc[id] = { res, err ->
                val durMs = (SystemClock.elapsedRealtime() - startedMs).coerceAtLeast(0L)
                DebugTelemetry.record(
                    if (err == null) "ble.rpc.ok" else "ble.rpc.error",
                    mapOf("name" to name, "method" to method, "duration_ms" to durMs, "ok" to (err == null), "error" to err)
                )
                cb(res, err)
            }
            mainHandler.postDelayed({ pendingRpc.remove(id)?.invoke(null, "timeout") }, 3500L)
            writeControlJson(obj.toString())
        }

        private fun sendNotification(method: String, params: JSONObject?) {
            val obj = JSONObject().put("method", method)
            if (params != null) obj.put("params", params)
            writeControlJson(obj.toString())
        }

        private fun writeControlJson(json: String) {
            val g = gatt ?: return
            val rx = controlRxChar ?: return
            val frames = VoiceStickProtocol.encodeControlJson(json, attMtu) {
                val id = nextTxMsgId
                nextTxMsgId = (nextTxMsgId + 1) and 0xFF
                id
            }
            val writeType = if ((rx.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) {
                BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
            } else {
                BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            }
            for (frame in frames) {
                enqueueOp(GattOpKind.CHAR_WRITE, "writeCtrl(${frame.size}B)") {
                    if (Build.VERSION.SDK_INT >= 33) {
                        g.writeCharacteristic(rx, frame, writeType) == BluetoothStatusCodes.SUCCESS
                    } else {
                        @Suppress("DEPRECATION")
                        rx.writeType = writeType
                        @Suppress("DEPRECATION")
                        rx.value = frame
                        @Suppress("DEPRECATION")
                        g.writeCharacteristic(rx)
                    }
                }
            }
        }

        private fun handleIncomingNotification(charUuid: UUID, data: ByteArray) {
            when (charUuid) {
                VoiceStickProtocol.CONTROL_TX_UUID -> {
                    val jsonStr = reassembler.push(data) ?: return
                    handleControlJson(jsonStr)
                }
                VoiceStickProtocol.STREAM_TX_UUID -> {
                    if (data.size < 4) return
                    when (data[1].toInt() and 0xFF) {
                        VoiceStickProtocol.TYPE_NOP -> return
                        VoiceStickProtocol.TYPE_IMU -> {
                            val sample = VoiceStickProtocol.decodeImuFrame(data) ?: return
                            sampleCountWindow++
                            val now = SystemClock.elapsedRealtime()
                            if (now - hzWindowStartMs >= 1000L) {
                                currentHz = ((sampleCountWindow * 1000L) / (now - hzWindowStartMs)).toInt()
                                sampleCountWindow = 0
                                hzWindowStartMs = now
                                if (now - lastHzTelemetryMs >= 5000L) {
                                    lastHzTelemetryMs = now
                                    DebugTelemetry.record("ble.imu.hz", mapOf("name" to name, "hz" to currentHz, "battery_pct" to batteryPercent, "ok" to (currentHz > 0)))
                                }
                                notifyDevicesChanged()
                            }
                            listener?.onImuFrame(deviceUuid, sample, accelLsbPerG, gyroLsbPerDps)
                        }
                        VoiceStickProtocol.TYPE_INPUT -> {
                            val snap = VoiceStickProtocol.decodeInputFrame(data) ?: return
                            handleInputSnapshot(snap)
                        }
                    }
                }
            }
        }

        private fun handleControlJson(jsonStr: String) {
            val obj = try {
                JSONObject(jsonStr)
            } catch (_: Throwable) {
                return
            }
            if (obj.has("id")) {
                val id = obj.optInt("id", -1)
                val cb = pendingRpc.remove(id) ?: return
                val err = obj.optJSONObject("error")
                if (err != null) cb(null, err.optString("message", err.optString("code", "error")))
                else cb(obj.optJSONObject("result") ?: JSONObject(), null)
                return
            }
            when (obj.optString("event")) {
                "battery.changed" -> {
                    val d = obj.optJSONObject("data")
                    if (d != null) {
                        if (d.has("percent")) batteryPercent = d.optInt("percent")
                        charging = d.optBoolean("charging", charging)
                        notifyDevicesChanged()
                    }
                }
                "stream.closed" -> {
                    val sid = obj.optJSONObject("data")?.optInt("stream_id", -1) ?: -1
                    if (sid == imuStreamId) {
                        imuStreamId = null
                        imuRateHz = 0
                        currentHz = 0
                        notifyDevicesChanged()
                    }
                }
            }
        }

        private fun handleInputSnapshot(snap: VoiceStickProtocol.InputSnapshot) {
            val prevSeq = lastInputSeq
            lastInputSeq = snap.seq
            if (prevSeq != null && ((snap.seq - prevSeq) and 0xFFFF) > 1) {
                buttonsMask = snap.buttonsMask
                secondaryDownAtMs = null
                return
            }
            val changed = snap.buttonsMask xor buttonsMask
            buttonsMask = snap.buttonsMask
            if (changed == 0L) return
            for (bit in buttonsList.indices) {
                val bitMask = 1L shl bit
                if ((changed and bitMask) != 0L) {
                    val down = (snap.buttonsMask and bitMask) != 0L
                    val btnName = buttonsList[bit]
                    if (btnName == "secondary") {
                        if (down) secondaryDownAtMs = snap.timestampMs
                        else {
                            val downAt = secondaryDownAtMs
                            secondaryDownAtMs = null
                            if (downAt != null && ((snap.timestampMs - downAt) and 0xFFFFFFFFL) < 3000L) {
                                DebugTelemetry.record("ble.input.identify", mapOf("name" to name, "ok" to true))
                                listener?.onIdentify(deviceUuid)
                            }
                        }
                    }
                    DebugTelemetry.record("ble.input.button", mapOf("name" to name, "button" to btnName, "action" to (if (down) "down" else "up")))
                    listener?.onButtonEvent(deviceUuid, btnName, if (down) "down" else "up", snap.timestampMs)
                }
            }
        }
    }
}
