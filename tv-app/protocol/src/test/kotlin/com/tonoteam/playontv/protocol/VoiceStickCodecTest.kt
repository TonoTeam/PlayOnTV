// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceStickCodecTest {

    @Test
    fun singleFrameControlJsonRoundTrip() {
        val json = """{"id":1,"method":"device.get_info"}"""
        var nextId = 7
        val frames = VoiceStickCodec.encodeControlJson(json, attMtu = 247) { nextId++ }
        assertEquals(1, frames.size)
        assertEquals(VoiceStickCodec.VERSION_V2.toByte(), frames[0][0])
        assertEquals(VoiceStickCodec.TYPE_CONTROL_JSON.toByte(), frames[0][1])

        val reassembler = VoiceStickCodec.ControlReassembler()
        assertEquals(json, reassembler.push(frames[0]))
    }

    @Test
    fun chunkedControlJsonRoundTripWithUtf8() {
        val json = """{"id":42,"method":"display.set","params":{"mode":"idle","label":"网球拍 · 1P","pad":"${"A".repeat(120)}"}}"""
        var msgSeq = 11
        val frames = VoiceStickCodec.encodeControlJson(json, attMtu = 23) { msgSeq++ }
        assertTrue("Expected multiple chunks for MTU 23", frames.size > 5)

        val reassembler = VoiceStickCodec.ControlReassembler()
        var decoded: String? = null
        for ((idx, frame) in frames.withIndex()) {
            assertEquals(VoiceStickCodec.VERSION_V2.toByte(), frame[0])
            assertEquals(VoiceStickCodec.TYPE_CONTROL_CHUNK.toByte(), frame[1])
            assertEquals(11.toByte(), frame[4])
            assertEquals(idx.toByte(), frame[5])
            assertEquals(frames.size.toByte(), frame[6])
            val out = reassembler.push(frame)
            if (idx < frames.lastIndex) {
                assertNull(out)
            } else {
                decoded = out
            }
        }
        assertEquals(json, decoded)
    }

    @Test
    fun controlReassemblerResetsOnChunkTimeoutWithFakeClock() {
        var nowMs = 10_000L
        val reassembler = VoiceStickCodec.ControlReassembler(clockMs = { nowMs })

        val msg1 = """{"msg":"first","payload":"${"x".repeat(40)}"}"""
        val frames1 = VoiceStickCodec.encodeControlJson(msg1, attMtu = 23) { 1 }
        assertTrue(frames1.size >= 3)

        // Push chunk 0 at t=10_000
        assertNull(reassembler.push(frames1[0]))
        // Advance beyond 2500 ms timeout; pushing chunk 1 must drop stale message and return null
        nowMs += 2501L
        assertNull(reassembler.push(frames1[1]))

        // Pushing a fresh message starting at chunk 0 succeeds cleanly
        val msg2 = """{"msg":"second","payload":"${"y".repeat(30)}"}"""
        val frames2 = VoiceStickCodec.encodeControlJson(msg2, attMtu = 23) { 2 }
        var result: String? = null
        for (f in frames2) {
            result = reassembler.push(f)
        }
        assertEquals(msg2, result)
    }

    @Test
    fun encodeControlJsonRejectsMoreThan255Chunks() {
        // attMtu=23 => frameBudget=20 => maxSlice=13 => 255*13 = 3315 bytes max
        val maxOk = "a".repeat(255 * 13)
        val okFrames = VoiceStickCodec.encodeControlJson(maxOk, attMtu = 23) { 1 }
        assertEquals(VoiceStickCodec.MAX_CONTROL_CHUNKS, okFrames.size)

        val tooBig = "a".repeat(255 * 13 + 1)
        var threw = false
        try {
            VoiceStickCodec.encodeControlJson(tooBig, attMtu = 23) { 2 }
        } catch (e: IllegalArgumentException) {
            threw = true
        }
        assertTrue("Expected IllegalArgumentException when chunkCount > 255", threw)
    }

    @Test
    fun decodeImuFrameValidAndNegativeCases() {
        // 6-axis IMU frame: 4B header + 20B payload = 24 bytes
        val frame6 = ByteArray(24)
        val bb = ByteBuffer.wrap(frame6).order(ByteOrder.LITTLE_ENDIAN)
        frame6[0] = VoiceStickCodec.VERSION_V2.toByte()
        frame6[1] = VoiceStickCodec.TYPE_IMU.toByte()
        bb.putShort(2, 20.toShort())
        bb.putShort(4, 1.toShort()) // streamId
        bb.putShort(6, 0xABCD.toShort()) // seq
        bb.putInt(8, 0x80000001.toInt()) // unsigned tsMs
        bb.putShort(12, 100.toShort())
        bb.putShort(14, (-200).toShort())
        bb.putShort(16, 8192.toShort())
        bb.putShort(18, 500.toShort())
        bb.putShort(20, (-600).toShort())
        bb.putShort(22, 700.toShort())

        val decoded6 = VoiceStickCodec.decodeImuFrame(frame6)
        assertNotNull(decoded6)
        assertEquals(1, decoded6!!.streamId)
        assertEquals(0xABCD, decoded6.seq)
        assertEquals(0x80000001L, decoded6.timestampMs)
        assertTrue(decoded6.hasGyro)
        assertArrayEquals(shortArrayOf(100, -200, 8192, 500, -600, 700), decoded6.samples)

        // 3-axis accel-only IMU frame: 4B header + 14B payload = 18 bytes
        val frame3 = ByteArray(18)
        val bb3 = ByteBuffer.wrap(frame3).order(ByteOrder.LITTLE_ENDIAN)
        frame3[0] = VoiceStickCodec.VERSION_V2.toByte()
        frame3[1] = VoiceStickCodec.TYPE_IMU.toByte()
        bb3.putShort(2, 14.toShort())
        bb3.putShort(4, 2.toShort())
        bb3.putShort(6, 9.toShort())
        bb3.putInt(8, 1234)
        bb3.putShort(12, 10.toShort())
        bb3.putShort(14, 20.toShort())
        bb3.putShort(16, 30.toShort())

        val decoded3 = VoiceStickCodec.decodeImuFrame(frame3)
        assertNotNull(decoded3)
        assertFalse(decoded3!!.hasGyro)
        assertArrayEquals(shortArrayOf(10, 20, 30), decoded3.samples)

        // Negative cases: truncated, bad version, wrong type, declared payload > actual size
        assertNull(VoiceStickCodec.decodeImuFrame(frame3.copyOf(17)))
        val badVer = frame6.copyOf().also { it[0] = 1 }
        assertNull(VoiceStickCodec.decodeImuFrame(badVer))
        val badType = frame6.copyOf().also { it[1] = VoiceStickCodec.TYPE_INPUT.toByte() }
        assertNull(VoiceStickCodec.decodeImuFrame(badType))
        val badLen = frame6.copyOf().also { ByteBuffer.wrap(it).order(ByteOrder.LITTLE_ENDIAN).putShort(2, 24.toShort()) }
        assertNull(VoiceStickCodec.decodeImuFrame(badLen))
    }

    @Test
    fun decodeInputFrameValidAndNegativeCases() {
        val frame = ByteArray(16)
        val bb = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
        frame[0] = VoiceStickCodec.VERSION_V2.toByte()
        frame[1] = VoiceStickCodec.TYPE_INPUT.toByte()
        bb.putShort(2, 12.toShort())
        bb.putShort(4, 3.toShort())
        bb.putShort(6, 55.toShort())
        bb.putInt(8, 0x01020304)
        bb.putInt(12, 0x80000005.toInt())

        val snap = VoiceStickCodec.decodeInputFrame(frame)
        assertNotNull(snap)
        assertEquals(3, snap!!.streamId)
        assertEquals(55, snap.seq)
        assertEquals(0x01020304L, snap.timestampMs)
        assertEquals(0x80000005L, snap.buttonsMask)

        assertNull(VoiceStickCodec.decodeInputFrame(frame.copyOf(15)))
        val badVer = frame.copyOf().also { it[0] = 3 }
        assertNull(VoiceStickCodec.decodeInputFrame(badVer))
        val badType = frame.copyOf().also { it[1] = VoiceStickCodec.TYPE_IMU.toByte() }
        assertNull(VoiceStickCodec.decodeInputFrame(badType))
    }

    @Test
    fun encodeMotionWireSampleMatches36ByteGoldenLayout() {
        val uuid = UUID.fromString("550E8400-E29B-41D4-A716-446655440000")
        val sample = VoiceStickCodec.ImuSample(
            streamId = 1,
            seq = 0x1234,
            timestampMs = 0x01020304L,
            hasGyro = true,
            samples = shortArrayOf(4096, -2048, 8192, 1638, -3277, 16384)
        )
        // Use 4096 LSB/g (2x scale to legacy 8192) and 16.384 LSB/dps (1x scale)
        val wire = VoiceStickCodec.encodeMotionWireSample(
            sample = sample,
            deviceUuid = uuid,
            accelLsbPerG = 4096.0,
            gyroLsbPerDps = 16.384
        )
        assertNotNull(wire)
        assertEquals(36, wire!!.size)
        assertEquals(0x01.toByte(), wire[0])
        assertEquals(0x11.toByte(), wire[1])

        val le = ByteBuffer.wrap(wire).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x1234.toShort(), le.getShort(2))
        assertEquals(0x01020304, le.getInt(4))
        assertEquals(8192.toShort(), le.getShort(8))
        assertEquals((-4096).toShort(), le.getShort(10))
        assertEquals(16384.toShort(), le.getShort(12))
        assertEquals(1638.toShort(), le.getShort(14))
        assertEquals((-3277).toShort(), le.getShort(16))
        assertEquals(16384.toShort(), le.getShort(18))

        val expectedUuidBytes = byteArrayOf(
            0x55, 0x0E, 0x84.toByte(), 0x00, 0xE2.toByte(), 0x9B.toByte(), 0x41, 0xD4.toByte(),
            0xA7.toByte(), 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00
        )
        assertArrayEquals(expectedUuidBytes, wire.copyOfRange(20, 36))

        // Accel-only sample (hasGyro = false) returns null
        val noGyro = sample.copy(hasGyro = false, samples = shortArrayOf(1, 2, 3))
        assertNull(VoiceStickCodec.encodeMotionWireSample(noGyro, uuid, 8192.0, 16.384))
    }

    @Test
    fun uuidFromMacIsDeterministic() {
        val u1 = VoiceStickCodec.uuidFromMac("AA:BB:CC:DD:EE:FF")
        val u2 = VoiceStickCodec.uuidFromMac("AA:BB:CC:DD:EE:FF")
        assertEquals(u1, u2)
    }
}
