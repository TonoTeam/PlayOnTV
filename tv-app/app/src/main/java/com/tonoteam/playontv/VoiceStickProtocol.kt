// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.os.SystemClock
import com.tonoteam.playontv.protocol.VoiceStickCodec
import java.util.UUID

/**
 * Android facade delegating VoiceStick Protocol v2 BLE GATT UUIDs, binary framing,
 * 0x1F JSON-RPC chunking/reassembly, and 36-byte MotionWire serialization to the
 * pure-JVM `:protocol` [VoiceStickCodec].
 */
object VoiceStickProtocol {
    val SERVICE_UUID: UUID = VoiceStickCodec.SERVICE_UUID
    val STREAM_TX_UUID: UUID = VoiceStickCodec.STREAM_TX_UUID
    val CONTROL_TX_UUID: UUID = VoiceStickCodec.CONTROL_TX_UUID
    val CONTROL_RX_UUID: UUID = VoiceStickCodec.CONTROL_RX_UUID
    val AUTHORIZED_UUID: UUID = VoiceStickCodec.AUTHORIZED_UUID
    val PAIRING_ADV_UUID: UUID = VoiceStickCodec.PAIRING_ADV_UUID
    val RECONNECT_ADV_UUID: UUID = VoiceStickCodec.RECONNECT_ADV_UUID
    val CCCD_UUID: UUID = VoiceStickCodec.CCCD_UUID

    const val VERSION_V2: Int = VoiceStickCodec.VERSION_V2
    const val TYPE_NOP: Int = VoiceStickCodec.TYPE_NOP
    const val TYPE_AUDIO_IN: Int = VoiceStickCodec.TYPE_AUDIO_IN
    const val TYPE_IMU: Int = VoiceStickCodec.TYPE_IMU
    const val TYPE_INPUT: Int = VoiceStickCodec.TYPE_INPUT
    const val TYPE_CONTROL_JSON: Int = VoiceStickCodec.TYPE_CONTROL_JSON
    const val TYPE_CONTROL_CHUNK: Int = VoiceStickCodec.TYPE_CONTROL_CHUNK

    const val LEGACY_ACCEL_LSB_PER_G: Double = VoiceStickCodec.LEGACY_ACCEL_LSB_PER_G
    const val LEGACY_GYRO_LSB_PER_DPS: Double = VoiceStickCodec.LEGACY_GYRO_LSB_PER_DPS

    data class ImuSample(
        val streamId: Int,
        val seq: Int,
        val timestampMs: Long,
        val hasGyro: Boolean,
        val samples: ShortArray // 3 (accel) or 6 (accel + gyro)
    ) {
        internal fun toCodec(): VoiceStickCodec.ImuSample =
            VoiceStickCodec.ImuSample(streamId, seq, timestampMs, hasGyro, samples)

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is ImuSample) return false
            return streamId == other.streamId &&
                seq == other.seq &&
                timestampMs == other.timestampMs &&
                hasGyro == other.hasGyro &&
                samples.contentEquals(other.samples)
        }

        override fun hashCode(): Int {
            var result = streamId
            result = 31 * result + seq
            result = 31 * result + timestampMs.hashCode()
            result = 31 * result + hasGyro.hashCode()
            result = 31 * result + samples.contentHashCode()
            return result
        }
    }

    data class InputSnapshot(
        val streamId: Int,
        val seq: Int,
        val timestampMs: Long,
        val buttonsMask: Long
    )

    /**
     * Encodes a UTF-8 JSON control message into one 0x10 frame or multiple 0x1F chunk frames
     * respecting min(attMtu - 3, 244).
     */
    fun encodeControlJson(json: String, attMtu: Int, nextMsgId: () -> Int): List<ByteArray> =
        VoiceStickCodec.encodeControlJson(json, attMtu, nextMsgId)

    /**
     * Decodes a 0x03 ImuStreamFrame received on stream_tx.
     */
    fun decodeImuFrame(data: ByteArray): ImuSample? =
        VoiceStickCodec.decodeImuFrame(data)?.let {
            ImuSample(it.streamId, it.seq, it.timestampMs, it.hasGyro, it.samples)
        }

    /**
     * Decodes a 0x04 InputStreamFrame received on stream_tx.
     */
    fun decodeInputFrame(data: ByteArray): InputSnapshot? =
        VoiceStickCodec.decodeInputFrame(data)?.let {
            InputSnapshot(it.streamId, it.seq, it.timestampMs, it.buttonsMask)
        }

    /**
     * Encodes an ImuSample into the exact 36-byte MotionWire binary frame expected by
     * all voicestick-games (shared/motion-sdk.js & tennis/src/imu.js).
     */
    fun encodeMotionWireSample(
        sample: ImuSample,
        deviceUuid: UUID,
        accelLsbPerG: Double,
        gyroLsbPerDps: Double
    ): ByteArray? = VoiceStickCodec.encodeMotionWireSample(
        sample = sample.toCodec(),
        deviceUuid = deviceUuid,
        accelLsbPerG = accelLsbPerG,
        gyroLsbPerDps = gyroLsbPerDps
    )

    /**
     * Deterministic fallback UUID from BLE MAC address before device.get_info returns device_uuid.
     */
    fun uuidFromMac(mac: String): UUID = VoiceStickCodec.uuidFromMac(mac)

    class ControlReassembler(maxBytes: Int = 4096) {
        private val delegate = VoiceStickCodec.ControlReassembler(
            maxBytes = maxBytes,
            clockMs = { SystemClock.elapsedRealtime() }
        )

        fun reset() = delegate.reset()

        fun push(data: ByteArray): String? = delegate.push(data)
    }
}
