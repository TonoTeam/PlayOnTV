// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.UUID
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure-JVM implementation of VoiceStick Protocol v2 BLE GATT UUIDs, binary framing,
 * 0x1F JSON-RPC chunking/reassembly, and 36-byte MotionWire sample serialization
 * matching github.com/78/voicestick (docs/protocol.md & MotionInput.swift).
 */
object VoiceStickCodec {
    val SERVICE_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5100")
    val STREAM_TX_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5101")
    val CONTROL_TX_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5102")
    val CONTROL_RX_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5103")
    val AUTHORIZED_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5108")
    val PAIRING_ADV_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5106")
    val RECONNECT_ADV_UUID: UUID = UUID.fromString("8f2f0b84-6e6f-4b23-88f7-3a3ceafc5107")
    val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    const val VERSION_V2: Int = 2
    const val TYPE_NOP: Int = 0x00
    const val TYPE_AUDIO_IN: Int = 0x01
    const val TYPE_IMU: Int = 0x03
    const val TYPE_INPUT: Int = 0x04
    const val TYPE_CONTROL_JSON: Int = 0x10
    const val TYPE_CONTROL_CHUNK: Int = 0x1F

    const val LEGACY_ACCEL_LSB_PER_G: Double = 8192.0
    const val LEGACY_GYRO_LSB_PER_DPS: Double = 16.384
    const val MAX_CONTROL_CHUNKS: Int = 255

    private const val CHUNK_TIMEOUT_MS: Long = 2500L

    data class ImuSample(
        val streamId: Int,
        val seq: Int,
        val timestampMs: Long,
        val hasGyro: Boolean,
        val samples: ShortArray // 3 (accel) or 6 (accel + gyro)
    ) {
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
     *
     * @throws IllegalArgumentException if chunking would require more than [MAX_CONTROL_CHUNKS] chunks.
     */
    fun encodeControlJson(json: String, attMtu: Int, nextMsgId: () -> Int): List<ByteArray> {
        val bytes = json.toByteArray(StandardCharsets.UTF_8)
        val frameBudget = min(attMtu - 3, 244).coerceAtLeast(20)

        if (4 + bytes.size <= frameBudget) {
            val out = ByteArray(4 + bytes.size)
            out[0] = VERSION_V2.toByte()
            out[1] = TYPE_CONTROL_JSON.toByte()
            out[2] = (bytes.size and 0xFF).toByte()
            out[3] = ((bytes.size ushr 8) and 0xFF).toByte()
            System.arraycopy(bytes, 0, out, 4, bytes.size)
            return listOf(out)
        }

        val maxSlice = (frameBudget - 7).coerceAtLeast(13)
        val chunkCount = (bytes.size + maxSlice - 1) / maxSlice
        require(chunkCount <= MAX_CONTROL_CHUNKS) {
            "Control JSON requires $chunkCount chunks, exceeding maximum $MAX_CONTROL_CHUNKS"
        }

        val msgId = nextMsgId() and 0xFF
        val frames = ArrayList<ByteArray>(chunkCount)
        var offset = 0
        for (idx in 0 until chunkCount) {
            val sliceLen = min(maxSlice, bytes.size - offset)
            val payloadLen = 3 + sliceLen
            val frame = ByteArray(4 + payloadLen)
            frame[0] = VERSION_V2.toByte()
            frame[1] = TYPE_CONTROL_CHUNK.toByte()
            frame[2] = (payloadLen and 0xFF).toByte()
            frame[3] = ((payloadLen ushr 8) and 0xFF).toByte()
            frame[4] = msgId.toByte()
            frame[5] = idx.toByte()
            frame[6] = chunkCount.toByte()
            System.arraycopy(bytes, offset, frame, 7, sliceLen)
            frames.add(frame)
            offset += sliceLen
        }
        return frames
    }

    /**
     * Decodes a 0x03 ImuStreamFrame received on stream_tx.
     */
    fun decodeImuFrame(data: ByteArray): ImuSample? {
        if (data.size < 18) return null
        val version = data[0].toInt() and 0xFF
        val type = data[1].toInt() and 0xFF
        if (version != VERSION_V2 || type != TYPE_IMU) return null

        val bb = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val payloadLen = bb.getShort(2).toInt() and 0xFFFF
        if (4 + payloadLen > data.size || payloadLen < 14) return null

        val streamId = bb.getShort(4).toInt() and 0xFFFF
        val seq = bb.getShort(6).toInt() and 0xFFFF
        val timestampMs = bb.getInt(8).toLong() and 0xFFFFFFFFL
        val axisCount = (payloadLen - 8) / 2
        if (axisCount < 3) return null

        val hasGyro = axisCount >= 6
        val count = if (hasGyro) 6 else 3
        val samples = ShortArray(count)
        for (i in 0 until count) {
            samples[i] = bb.getShort(12 + i * 2)
        }
        return ImuSample(streamId, seq, timestampMs, hasGyro, samples)
    }

    /**
     * Decodes a 0x04 InputStreamFrame received on stream_tx.
     */
    fun decodeInputFrame(data: ByteArray): InputSnapshot? {
        if (data.size < 16) return null
        val version = data[0].toInt() and 0xFF
        val type = data[1].toInt() and 0xFF
        if (version != VERSION_V2 || type != TYPE_INPUT) return null

        val bb = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val payloadLen = bb.getShort(2).toInt() and 0xFFFF
        if (payloadLen < 12 || 4 + payloadLen > data.size) return null

        val streamId = bb.getShort(4).toInt() and 0xFFFF
        val seq = bb.getShort(6).toInt() and 0xFFFF
        val timestampMs = bb.getInt(8).toLong() and 0xFFFFFFFFL
        val buttonsMask = bb.getInt(12).toLong() and 0xFFFFFFFFL
        return InputSnapshot(streamId, seq, timestampMs, buttonsMask)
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
    ): ByteArray? {
        if (!sample.hasGyro || sample.samples.size < 6) return null
        val out = ByteArray(36)
        val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        bb.put(0, 0x01)
        bb.put(1, 0x11)
        bb.putShort(2, sample.seq.toShort())
        bb.putInt(4, sample.timestampMs.toInt())

        val aScale = if (accelLsbPerG.isFinite() && accelLsbPerG > 0.0) {
            LEGACY_ACCEL_LSB_PER_G / accelLsbPerG
        } else {
            1.0
        }
        val gScale = if (gyroLsbPerDps.isFinite() && gyroLsbPerDps > 0.0) {
            LEGACY_GYRO_LSB_PER_DPS / gyroLsbPerDps
        } else {
            1.0
        }

        for (i in 0 until 3) {
            val scaled = sample.samples[i] * aScale
            val v = if (scaled.isFinite()) {
                scaled.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
            } else {
                0
            }
            bb.putShort(8 + i * 2, v.toShort())
        }
        for (i in 0 until 3) {
            val scaled = sample.samples[3 + i] * gScale
            val v = if (scaled.isFinite()) {
                scaled.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
            } else {
                0
            }
            bb.putShort(14 + i * 2, v.toShort())
        }

        // RFC 4122 16-byte big-endian UUID at offset 20..35
        val uuidBuf = ByteBuffer.wrap(out, 20, 16).order(ByteOrder.BIG_ENDIAN)
        uuidBuf.putLong(deviceUuid.mostSignificantBits)
        uuidBuf.putLong(deviceUuid.leastSignificantBits)
        return out
    }

    /**
     * Deterministic fallback UUID from BLE MAC address before device.get_info returns device_uuid.
     */
    fun uuidFromMac(mac: String): UUID {
        return UUID.nameUUIDFromBytes("voicestick:$mac".toByteArray(StandardCharsets.UTF_8))
    }

    class ControlReassembler(
        private val maxBytes: Int = 4096,
        private val clockMs: () -> Long = { System.currentTimeMillis() }
    ) {
        private var currentMsgId: Int = -1
        private var expectedCount: Int = 0
        private var nextIndex: Int = 0
        private var startedAtMs: Long = 0L
        private val buffer = ByteArrayOutputStream()

        fun reset() {
            currentMsgId = -1
            expectedCount = 0
            nextIndex = 0
            startedAtMs = 0L
            buffer.reset()
        }

        fun push(data: ByteArray): String? {
            if (data.size < 4) return null
            val version = data[0].toInt() and 0xFF
            val type = data[1].toInt() and 0xFF
            if (version != VERSION_V2) return null

            val payloadLen = (data[2].toInt() and 0xFF) or ((data[3].toInt() and 0xFF) shl 8)
            if (4 + payloadLen > data.size) return null

            if (type == TYPE_CONTROL_JSON) {
                if (payloadLen > maxBytes) return null
                return String(data, 4, payloadLen, StandardCharsets.UTF_8)
            }
            if (type == TYPE_CONTROL_CHUNK) {
                if (payloadLen < 3) return null
                val now = clockMs()
                val msgId = data[4].toInt() and 0xFF
                val chunkIdx = data[5].toInt() and 0xFF
                val chunkCount = data[6].toInt() and 0xFF
                val sliceLen = payloadLen - 3
                if (chunkCount < 2 || chunkIdx >= chunkCount) {
                    reset()
                    return null
                }
                if (currentMsgId != msgId || now - startedAtMs > CHUNK_TIMEOUT_MS) {
                    reset()
                    if (chunkIdx != 0) return null
                    currentMsgId = msgId
                    expectedCount = chunkCount
                    nextIndex = 0
                    startedAtMs = now
                }
                if (chunkCount != expectedCount || chunkIdx != nextIndex || buffer.size() + sliceLen > maxBytes) {
                    reset()
                    return null
                }
                buffer.write(data, 7, sliceLen)
                nextIndex++
                if (nextIndex >= expectedCount) {
                    val text = buffer.toString(StandardCharsets.UTF_8.name())
                    reset()
                    return text
                }
            }
            return null
        }
    }
}
