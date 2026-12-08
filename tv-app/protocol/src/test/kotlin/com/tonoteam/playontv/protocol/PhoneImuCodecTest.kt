// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneImuCodecTest {

    private fun buildGoldenFormatAFrame(): ByteArray {
        val frame = ByteArray(PhoneImuCodec.BINARY_FRAME_LENGTH)
        val le = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
        frame[0] = PhoneImuCodec.BINARY_MAGIC
        frame[1] = PhoneImuCodec.BINARY_TYPE_IMU
        le.putShort(2, 0x1234.toShort())
        le.putInt(4, 0x01020304)
        le.putShort(8, 0.toShort())
        le.putShort(10, 8192.toShort())
        le.putShort(12, (-4096).toShort())
        le.putShort(14, 1638.toShort())
        le.putShort(16, (-4096).toShort())
        le.putShort(18, Short.MAX_VALUE)
        frame[20] = 0x00 // flags
        frame[21] = 0x01 // buttonsMask
        le.putShort(22, 0.toShort())

        // RFC 4122 BE UUID: 550E8400-E29B-41D4-A716-446655440000
        val uuidBytes = byteArrayOf(
            0x55, 0x0E, 0x84.toByte(), 0x00, 0xE2.toByte(), 0x9B.toByte(), 0x41, 0xD4.toByte(),
            0xA7.toByte(), 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00
        )
        System.arraycopy(uuidBytes, 0, frame, 24, 16)
        return frame
    }

    @Test
    fun decodeGoldenFormatAFrameMatchesPhoneDshTestVector() {
        val raw = buildGoldenFormatAFrame()
        val decoded = PhoneImuCodec.decodeBinaryFrame(raw)
        assertNotNull(decoded)
        decoded!!

        assertEquals(0x1234, decoded.seq)
        assertEquals(0x01020304L, decoded.timestampMs)
        assertEquals(0.toShort(), decoded.axRaw)
        assertEquals(8192.toShort(), decoded.ayRaw)
        assertEquals((-4096).toShort(), decoded.azRaw)
        assertEquals(1638.toShort(), decoded.gxRaw)
        assertEquals((-4096).toShort(), decoded.gyRaw)
        assertEquals(Short.MAX_VALUE, decoded.gzRaw)
        assertEquals(0, decoded.flags)
        assertEquals(0x01, decoded.buttonsMask)
        assertEquals(UUID.fromString("550E8400-E29B-41D4-A716-446655440000"), decoded.deviceUuid)
    }

    @Test
    fun decodeRespectsExplicitLenAndUnsignedFields() {
        val raw = buildGoldenFormatAFrame()
        val le = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        le.putShort(2, 0xFFFF.toShort())
        le.putInt(4, 0xFFFFFFFF.toInt())
        raw[20] = PhoneImuCodec.FLAG_STICKS3_BOARD_AXES.toByte()
        raw[21] = 0x03.toByte()

        val padded = ByteArray(64)
        System.arraycopy(raw, 0, padded, 0, 40)

        val decoded = PhoneImuCodec.decodeBinaryFrame(padded, len = 40)
        assertNotNull(decoded)
        assertEquals(0xFFFF, decoded!!.seq)
        assertEquals(0xFFFFFFFFL, decoded.timestampMs)
        assertEquals(PhoneImuCodec.FLAG_STICKS3_BOARD_AXES, decoded.flags)
        assertEquals(0x03, decoded.buttonsMask)
    }

    @Test
    fun rejectsShortFrameWrongMagicAndWrongType() {
        val valid = buildGoldenFormatAFrame()

        assertNull(PhoneImuCodec.decodeBinaryFrame(valid.copyOf(39)))
        assertNull(PhoneImuCodec.decodeBinaryFrame(valid, len = 39))
        assertNull(PhoneImuCodec.decodeBinaryFrame(valid, len = 41))
        assertNull(PhoneImuCodec.decodeBinaryFrame(valid.copyOf(41)))
        assertNull(PhoneImuCodec.decodeBinaryFrame(valid.copyOf(64), len = 41))

        val badMagic = valid.copyOf().also { it[0] = 0x01 }
        assertNull(PhoneImuCodec.decodeBinaryFrame(badMagic))

        val badType = valid.copyOf().also { it[1] = 0x20 }
        assertNull(PhoneImuCodec.decodeBinaryFrame(badType))
    }

    @Test
    fun clampHelpersSaturateAndHandleNonFiniteDoubles() {
        assertEquals(Short.MAX_VALUE, PhoneImuCodec.clampShort(40000.0))
        assertEquals(Short.MIN_VALUE, PhoneImuCodec.clampShort(-40000.0))
        assertEquals(0.toShort(), PhoneImuCodec.clampShort(Double.NaN))
        assertEquals(0.toShort(), PhoneImuCodec.clampShort(Double.POSITIVE_INFINITY))
        assertEquals(1638.toShort(), PhoneImuCodec.clampShort(1638.4))

        assertEquals(Short.MAX_VALUE, PhoneImuCodec.clampShortInt(32768))
        assertEquals(Short.MIN_VALUE, PhoneImuCodec.clampShortInt(-32769))
        assertEquals((-1234).toShort(), PhoneImuCodec.clampShortInt(-1234))
    }
}
