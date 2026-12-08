// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.zip.CRC32

/**
 * Pure-JVM Cemuhook DSU (DualShock UDP) v1001 wire codec and angle-blending math.
 */
object DsuCodec {
    const val DSU_VERSION: Int = 1001
    const val MSG_VERSION: Int = 0x00100000
    const val MSG_PORTS: Int = 0x00100001
    const val MSG_DATA: Int = 0x00100002
    const val MIN_DATA_PACKET_BYTES: Int = 100
    const val MIN_DATA_PKT_LEN_FIELD: Int = 84
    const val G_TO_MS2: Double = 9.80665

    private val ZERO_CRC_FIELD = ByteArray(4)

    data class DsuDataPacket(
        val serverId: Int,
        val slot: Int,
        val state: Int,
        val connectedByte: Int,
        val macLabel: String,
        val batteryPct: Int?,
        val packetNo: Long,
        val b16: Int,
        val b17: Int,
        val b18: Int,
        val buttons: FloatArray,
        val axes: FloatArray,
        val imuTsUs: Long,
        val ax: Float,
        val ay: Float,
        val az: Float,
        val gx: Float,
        val gy: Float,
        val gz: Float
    ) {
        val isDisconnect: Boolean
            get() = state == 0 && connectedByte == 0

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is DsuDataPacket) return false
            return serverId == other.serverId &&
                slot == other.slot &&
                state == other.state &&
                connectedByte == other.connectedByte &&
                macLabel == other.macLabel &&
                batteryPct == other.batteryPct &&
                packetNo == other.packetNo &&
                b16 == other.b16 &&
                b17 == other.b17 &&
                b18 == other.b18 &&
                buttons.contentEquals(other.buttons) &&
                axes.contentEquals(other.axes) &&
                imuTsUs == other.imuTsUs &&
                ax.compareTo(other.ax) == 0 &&
                ay.compareTo(other.ay) == 0 &&
                az.compareTo(other.az) == 0 &&
                gx.compareTo(other.gx) == 0 &&
                gy.compareTo(other.gy) == 0 &&
                gz.compareTo(other.gz) == 0
        }

        override fun hashCode(): Int {
            var result = serverId
            result = 31 * result + slot
            result = 31 * result + state
            result = 31 * result + connectedByte
            result = 31 * result + macLabel.hashCode()
            result = 31 * result + (batteryPct ?: 0)
            result = 31 * result + packetNo.hashCode()
            result = 31 * result + b16
            result = 31 * result + b17
            result = 31 * result + b18
            result = 31 * result + buttons.contentHashCode()
            result = 31 * result + axes.contentHashCode()
            result = 31 * result + imuTsUs.hashCode()
            result = 31 * result + ax.hashCode()
            result = 31 * result + ay.hashCode()
            result = 31 * result + az.hashCode()
            result = 31 * result + gx.hashCode()
            result = 31 * result + gy.hashCode()
            result = 31 * result + gz.hashCode()
            return result
        }
    }

    /**
     * Builds a Cemuhook `DSUC` client packet (e.g. `MSG_PORTS` or `MSG_DATA` subscription)
     * with standard IEEE CRC32 over the full packet (bytes 8..11 zeroed during CRC calculation).
     */
    fun buildClientPacket(clientId: Int, msgType: Int, payload: ByteArray): ByteArray {
        val total = 20 + payload.size
        val out = ByteArray(total)
        val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        out[0] = 'D'.code.toByte()
        out[1] = 'S'.code.toByte()
        out[2] = 'U'.code.toByte()
        out[3] = 'C'.code.toByte()
        bb.putShort(4, DSU_VERSION.toShort())
        bb.putShort(6, (4 + payload.size).toShort())
        bb.putInt(8, 0) // CRC placeholder
        bb.putInt(12, clientId)
        bb.putInt(16, msgType)
        System.arraycopy(payload, 0, out, 20, payload.size)

        val crc = CRC32()
        crc.update(out)
        bb.putInt(8, crc.value.toInt())
        return out
    }

    /**
     * Decodes and validates a standard Cemuhook `DSUS` `MSG_DATA` (0x00100002) packet.
     *
     * Enforces [pktLen] >= [MIN_DATA_PKT_LEN_FIELD] (84) and `16 + pktLen <= len` so that the
     * IEEE CRC32 covers the entire controller + 6-axis IMU payload (bytes 0..99 minimum).
     */
    fun decodeDataPacket(data: ByteArray, len: Int = data.size): DsuDataPacket? {
        if (len < MIN_DATA_PACKET_BYTES || len > data.size) return null

        // Verify magic "DSUS"
        if (data[0] != 'D'.code.toByte() ||
            data[1] != 'S'.code.toByte() ||
            data[2] != 'U'.code.toByte() ||
            data[3] != 'S'.code.toByte()
        ) {
            return null
        }

        val bb = ByteBuffer.wrap(data, 0, len).order(ByteOrder.LITTLE_ENDIAN)
        val version = bb.getShort(4).toInt() and 0xFFFF
        val pktLen = bb.getShort(6).toInt() and 0xFFFF
        val declaredCrc = bb.getInt(8).toLong() and 0xFFFFFFFFL
        if (version != DSU_VERSION || pktLen < MIN_DATA_PKT_LEN_FIELD || 16 + pktLen > len) {
            return null
        }

        // Verify IEEE CRC32 over 0 until (16 + pktLen) with bytes 8..11 zeroed
        val crc = CRC32()
        crc.update(data, 0, 8)
        crc.update(ZERO_CRC_FIELD, 0, 4)
        crc.update(data, 12, 4 + pktLen)
        if ((crc.value and 0xFFFFFFFFL) != declaredCrc) return null

        val serverId = bb.getInt(12)
        val msgType = bb.getInt(16)
        if (msgType != MSG_DATA) return null

        val p = 20 // payload start
        val rawSlot = data[p + 0].toInt() and 0xFF
        if (rawSlot > 3) return null
        val slot = rawSlot
        val state = data[p + 1].toInt() and 0xFF
        val connectedByte = data[p + 11].toInt() and 0xFF

        val macLabel = buildString(17) {
            for (i in 0 until 6) {
                if (i > 0) append(':')
                append(String.format(Locale.US, "%02X", data[p + 4 + i].toInt() and 0xFF))
            }
        }

        val batteryRaw = data[p + 10].toInt() and 0xFF
        val batteryPct = when (batteryRaw) {
            0x01 -> 10
            0x02 -> 25
            0x03 -> 50
            0x04 -> 75
            0x05, 0xEE, 0xEF -> 100
            else -> null
        }

        val packetNo = bb.getInt(p + 12).toLong() and 0xFFFFFFFFL
        val b16 = data[p + 16].toInt() and 0xFF
        val b17 = data[p + 17].toInt() and 0xFF
        val b18 = data[p + 18].toInt() and 0xFF

        val lxRaw = data[p + 20].toInt() and 0xFF
        val lyRaw = data[p + 21].toInt() and 0xFF
        val rxRaw = data[p + 22].toInt() and 0xFF
        val ryRaw = data[p + 23].toInt() and 0xFF

        // Standard Cemuhook DSU v1001 analog triggers: payload[34] (byte 54) = R2, payload[35] (byte 55) = L2
        val r2Analog = (data[p + 34].toInt() and 0xFF) / 255f
        val l2Analog = (data[p + 35].toInt() and 0xFF) / 255f

        val buttons = FloatArray(17)
        buttons[0] = if ((b17 and 0x20) != 0) 1f else 0f // A / Cross
        buttons[1] = if ((b17 and 0x40) != 0) 1f else 0f // B / Circle
        buttons[2] = if ((b17 and 0x10) != 0) 1f else 0f // X / Square
        buttons[3] = if ((b17 and 0x80) != 0) 1f else 0f // Y / Triangle
        buttons[4] = if ((b17 and 0x04) != 0) 1f else 0f // L1
        buttons[5] = if ((b17 and 0x08) != 0) 1f else 0f // R1
        buttons[6] = if (l2Analog > 0.02f) l2Analog else if ((b17 and 0x01) != 0) 1f else 0f // L2
        buttons[7] = if (r2Analog > 0.02f) r2Analog else if ((b17 and 0x02) != 0) 1f else 0f // R2
        buttons[8] = if ((b16 and 0x01) != 0) 1f else 0f // Share / Minus
        buttons[9] = if ((b16 and 0x08) != 0) 1f else 0f // Options / Plus
        buttons[10] = if ((b16 and 0x02) != 0) 1f else 0f // L3
        buttons[11] = if ((b16 and 0x04) != 0) 1f else 0f // R3
        buttons[12] = if ((b16 and 0x10) != 0) 1f else 0f // D-Pad Up
        buttons[13] = if ((b16 and 0x40) != 0) 1f else 0f // D-Pad Down
        buttons[14] = if ((b16 and 0x80) != 0) 1f else 0f // D-Pad Left
        buttons[15] = if ((b16 and 0x20) != 0) 1f else 0f // D-Pad Right
        buttons[16] = if (b18 != 0) 1f else 0f // Home / PS

        // Map Cemuhook sticks (0..255, Y=255 up) -> W3C axes (-1..1, Y=-1 up)
        val axes = floatArrayOf(
            ((lxRaw - 128) / 127.5f).coerceIn(-1f, 1f),
            -((lyRaw - 128) / 127.5f).coerceIn(-1f, 1f),
            ((rxRaw - 128) / 127.5f).coerceIn(-1f, 1f),
            -((ryRaw - 128) / 127.5f).coerceIn(-1f, 1f)
        )

        val imuTsUs = bb.getLong(p + 48)
        val ax = bb.getFloat(p + 56)
        val ay = bb.getFloat(p + 60)
        val az = bb.getFloat(p + 64)
        val gx = bb.getFloat(p + 68)
        val gy = bb.getFloat(p + 72)
        val gz = bb.getFloat(p + 76)

        return DsuDataPacket(
            serverId = serverId,
            slot = slot,
            state = state,
            connectedByte = connectedByte,
            macLabel = macLabel,
            batteryPct = batteryPct,
            packetNo = packetNo,
            b16 = b16,
            b17 = b17,
            b18 = b18,
            buttons = buttons,
            axes = axes,
            imuTsUs = imuTsUs,
            ax = ax,
            ay = ay,
            az = az,
            gx = gx,
            gy = gy,
            gz = gz
        )
    }

    /**
     * Wraps an angle in degrees into `[-180, 180)`.
     */
    fun wrapDegrees180(deg: Float): Float {
        if (!deg.isFinite()) return 0f
        var d = (deg + 180f) % 360f
        if (d < 0f) d += 360f
        return d - 180f
    }

    /**
     * Shortest-arc complementary filter blending gyro-integrated angle with accelerometer angle,
     * avoiding wrap-around glitches across the `±180°` branch cut.
     */
    fun blendAngleDeg(
        currentDeg: Float,
        gyroDeltaDeg: Float,
        accelDeg: Float,
        alpha: Float = 0.96f
    ): Float {
        val clampedAlpha = alpha.coerceIn(0f, 1f)
        val predicted = wrapDegrees180(currentDeg + gyroDeltaDeg)
        val error = wrapDegrees180(accelDeg - predicted)
        return wrapDegrees180(predicted + (1f - clampedAlpha) * error)
    }
}
