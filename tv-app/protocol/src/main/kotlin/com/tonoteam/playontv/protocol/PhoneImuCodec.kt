// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import kotlin.math.roundToInt

/**
 * Pure-JVM codec for PlayOnTV External Phone IMU Protocol v1 (40-byte Format A binary frame).
 */
object PhoneImuCodec {
    const val BINARY_MAGIC: Byte = 0x02
    const val BINARY_TYPE_IMU: Byte = 0x21
    const val BINARY_FRAME_LENGTH: Int = 40
    const val FLAG_STICKS3_BOARD_AXES: Int = 0x01

    data class PhoneBinaryFrame(
        val seq: Int,
        val timestampMs: Long,
        val axRaw: Short,
        val ayRaw: Short,
        val azRaw: Short,
        val gxRaw: Short,
        val gyRaw: Short,
        val gzRaw: Short,
        val flags: Int,
        val buttonsMask: Int,
        val deviceUuid: UUID
    )

    /**
     * Decodes a 40-byte Format A binary IMU frame (`0x02 0x21`, little-endian fields +
     * 16-byte big-endian RFC 4122 UUID at offsets 24..39).
     */
    fun decodeBinaryFrame(data: ByteArray, len: Int = data.size): PhoneBinaryFrame? {
        if (len != BINARY_FRAME_LENGTH || len > data.size) return null
        if (data[0] != BINARY_MAGIC || data[1] != BINARY_TYPE_IMU) return null

        val bb = ByteBuffer.wrap(data, 0, len).order(ByteOrder.LITTLE_ENDIAN)
        val seq = bb.getShort(2).toInt() and 0xFFFF
        val timestampMs = bb.getInt(4).toLong() and 0xFFFFFFFFL
        val axRaw = bb.getShort(8)
        val ayRaw = bb.getShort(10)
        val azRaw = bb.getShort(12)
        val gxRaw = bb.getShort(14)
        val gyRaw = bb.getShort(16)
        val gzRaw = bb.getShort(18)
        val flags = data[20].toInt() and 0xFF
        val buttonsMask = data[21].toInt() and 0xFF

        val uuidBuf = ByteBuffer.wrap(data, 24, 16).order(ByteOrder.BIG_ENDIAN)
        val msb = uuidBuf.long
        val lsb = uuidBuf.long

        return PhoneBinaryFrame(
            seq = seq,
            timestampMs = timestampMs,
            axRaw = axRaw,
            ayRaw = ayRaw,
            azRaw = azRaw,
            gxRaw = gxRaw,
            gyRaw = gyRaw,
            gzRaw = gzRaw,
            flags = flags,
            buttonsMask = buttonsMask,
            deviceUuid = UUID(msb, lsb)
        )
    }

    fun clampShort(v: Double): Short {
        if (!v.isFinite()) return 0
        return v.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
    }

    fun clampShortInt(v: Int): Short {
        return v.coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
    }
}
