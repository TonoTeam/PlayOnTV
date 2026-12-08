// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DsuCodecTest {
    companion object {
        // Standard Cemuhook DSUS v1001 golden vector (byte 54 = R2 analog 0xFF, byte 55 = L2 analog 0x00)
        private const val GOLDEN_DSU_HEX =
            "44535553e90354003b1f939c785634120200100001020202aabbccddee010501" +
                "2a000000182201008080808000000000000000000000ff000000000000000000" +
                "00000000ea16b04c020000000000803e000000bf0000803f00004841000034c2" +
                "00003443"
    }

    private fun hexToBytes(hex: String): ByteArray {
        require(hex.length % 2 == 0)
        return ByteArray(hex.length / 2) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    private fun recomputeCrc(packet: ByteArray, crcLen: Int) {
        val bb = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(8, 0)
        val crc = CRC32()
        crc.update(packet, 0, crcLen)
        bb.putInt(8, crc.value.toInt())
    }

    @Test
    fun decodeGoldenVectorMatchesPhoneDshReference() {
        val raw = hexToBytes(GOLDEN_DSU_HEX)
        assertEquals(DsuCodec.MIN_DATA_PACKET_BYTES, raw.size)

        val decoded = DsuCodec.decodeDataPacket(raw)
        assertNotNull(decoded)
        decoded!!

        assertEquals(0x12345678, decoded.serverId)
        assertEquals(1, decoded.slot)
        assertEquals(2, decoded.state)
        assertEquals(1, decoded.connectedByte)
        assertFalse(decoded.isDisconnect)
        assertEquals("AA:BB:CC:DD:EE:01", decoded.macLabel)
        assertEquals(100, decoded.batteryPct)
        assertEquals(42L, decoded.packetNo)
        assertEquals(0x18, decoded.b16)
        assertEquals(0x22, decoded.b17)
        assertEquals(0x01, decoded.b18)

        // Pressed: A(0), R2(7), Options(9), D-Pad Up(12), Home(16)
        val expectedPressed = setOf(0, 7, 9, 12, 16)
        assertEquals(17, decoded.buttons.size)
        for (i in 0 until 17) {
            val expected = if (i in expectedPressed) 1f else 0f
            assertEquals("button[$i]", expected, decoded.buttons[i], 1e-4f)
        }

        // Sticks centered at 0x80 (128) -> 0.0
        assertEquals(4, decoded.axes.size)
        for (i in 0 until 4) {
            assertEquals("axis[$i]", 0f, decoded.axes[i], 1e-4f)
        }

        assertEquals(9_876_543_210L, decoded.imuTsUs)
        assertEquals(0.25f, decoded.ax, 1e-5f)
        assertEquals(-0.5f, decoded.ay, 1e-5f)
        assertEquals(1.0f, decoded.az, 1e-5f)
        assertEquals(12.5f, decoded.gx, 1e-5f)
        assertEquals(-45.0f, decoded.gy, 1e-5f)
        assertEquals(180.0f, decoded.gz, 1e-5f)
    }

    @Test
    fun rejectsCorruptedCrc() {
        val raw = hexToBytes(GOLDEN_DSU_HEX)
        // Flip 1 bit in IMU payload (byte 80) without updating CRC
        raw[80] = (raw[80].toInt() xor 0x01).toByte()
        assertNull(DsuCodec.decodeDataPacket(raw))
    }

    @Test
    fun rejectsCrcBypassWithSmallPktLenField() {
        val raw = hexToBytes(GOLDEN_DSU_HEX)
        val bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        // Attack: set pktLen=4 so CRC would only cover bytes 0..19 while leaving bytes 20..99 unauthenticated
        bb.putShort(6, 4.toShort())
        recomputeCrc(raw, 16 + 4)
        assertNull(DsuCodec.decodeDataPacket(raw))

        // Boundary: pktLen=83 (1 byte short of 84) must also be rejected
        bb.putShort(6, 83.toShort())
        recomputeCrc(raw, 16 + 83)
        assertNull(DsuCodec.decodeDataPacket(raw))
    }

    @Test
    fun rejectsTruncatedWrongMagicWrongVersionAndWrongMsgType() {
        val valid = hexToBytes(GOLDEN_DSU_HEX)

        // Truncated byte array and truncated len argument
        assertNull(DsuCodec.decodeDataPacket(valid.copyOf(99)))
        assertNull(DsuCodec.decodeDataPacket(valid, 99))
        assertNull(DsuCodec.decodeDataPacket(valid, 101))

        // Wrong magic ("DSUC")
        val badMagic = valid.copyOf()
        badMagic[3] = 'C'.code.toByte()
        recomputeCrc(badMagic, 100)
        assertNull(DsuCodec.decodeDataPacket(badMagic))

        // Wrong version (1000)
        val badVersion = valid.copyOf()
        ByteBuffer.wrap(badVersion).order(ByteOrder.LITTLE_ENDIAN).putShort(4, 1000.toShort())
        recomputeCrc(badVersion, 100)
        assertNull(DsuCodec.decodeDataPacket(badVersion))

        // Wrong msgType (MSG_PORTS instead of MSG_DATA)
        val badType = valid.copyOf()
        ByteBuffer.wrap(badType).order(ByteOrder.LITTLE_ENDIAN).putInt(16, DsuCodec.MSG_PORTS)
        recomputeCrc(badType, 100)
        assertNull(DsuCodec.decodeDataPacket(badType))

        // pktLen extends beyond packet buffer
        val overflowLen = valid.copyOf()
        ByteBuffer.wrap(overflowLen).order(ByteOrder.LITTLE_ENDIAN).putShort(6, 90.toShort())
        assertNull(DsuCodec.decodeDataPacket(overflowLen))
    }

    @Test
    fun decodesDisconnectPacketCorrectly() {
        val disconnect = hexToBytes(GOLDEN_DSU_HEX)
        disconnect[21] = 0 // state = 0 (disconnected)
        disconnect[31] = 0 // connectedByte = 0
        recomputeCrc(disconnect, 100)

        val decoded = DsuCodec.decodeDataPacket(disconnect)
        assertNotNull(decoded)
        assertTrue(decoded!!.isDisconnect)
        assertEquals(0, decoded.state)
        assertEquals(0, decoded.connectedByte)
    }

    @Test
    fun buildClientPacketProducesValidCrcAndHeader() {
        val payload = byteArrayOf(4, 0, 0, 0, 0, 1, 2, 3)
        val pkt = DsuCodec.buildClientPacket(0x504C4159, DsuCodec.MSG_PORTS, payload)

        assertEquals(28, pkt.size)
        assertEquals('D'.code.toByte(), pkt[0])
        assertEquals('S'.code.toByte(), pkt[1])
        assertEquals('U'.code.toByte(), pkt[2])
        assertEquals('C'.code.toByte(), pkt[3])

        val bb = ByteBuffer.wrap(pkt).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(DsuCodec.DSU_VERSION, bb.getShort(4).toInt() and 0xFFFF)
        assertEquals(4 + payload.size, bb.getShort(6).toInt() and 0xFFFF)
        assertEquals(0x504C4159, bb.getInt(12))
        assertEquals(DsuCodec.MSG_PORTS, bb.getInt(16))

        val declaredCrc = bb.getInt(8).toLong() and 0xFFFFFFFFL
        val copy = pkt.copyOf()
        copy[8] = 0; copy[9] = 0; copy[10] = 0; copy[11] = 0
        val crc = CRC32()
        crc.update(copy)
        assertEquals(crc.value and 0xFFFFFFFFL, declaredCrc)
    }

    @Test
    fun blendAngleDegHandlesWrapAcrossPlusMinus180WithoutDiscontinuity() {
        // Crossing from +179 deg toward -179 deg is +2 deg shortest arc, NOT -358 deg
        val blendedPos = DsuCodec.blendAngleDeg(
            currentDeg = 179f,
            gyroDeltaDeg = 0f,
            accelDeg = -179f,
            alpha = 0.96f
        )
        assertEquals(179.08f, blendedPos, 1e-3f)

        // Crossing from -179 deg toward +179 deg is -2 deg shortest arc
        val blendedNeg = DsuCodec.blendAngleDeg(
            currentDeg = -179f,
            gyroDeltaDeg = 0f,
            accelDeg = 179f,
            alpha = 0.96f
        )
        assertEquals(-179.08f, blendedNeg, 1e-3f)

        // Gyro pushes past +180 into -179.5, accel confirms -179.0
        val crossed = DsuCodec.blendAngleDeg(
            currentDeg = 179.5f,
            gyroDeltaDeg = 1.0f,
            accelDeg = -179.0f,
            alpha = 0.96f
        )
        assertEquals(-179.48f, crossed, 1e-3f)

        // wrapDegrees180 sanity checks
        assertEquals(-179f, DsuCodec.wrapDegrees180(181f), 1e-4f)
        assertEquals(179f, DsuCodec.wrapDegrees180(-181f), 1e-4f)
        assertEquals(0f, DsuCodec.wrapDegrees180(Float.NaN), 1e-4f)
    }

    @Test
    fun decodeStandardCemuhookDistinctL2AndR2AnalogOffsets() {
        // Cemuhook/DS4Windows spec: packet byte 54 (payload + 34) = Analog R2, byte 55 (payload + 35) = Analog L2
        val pkt = hexToBytes(GOLDEN_DSU_HEX)
        pkt[37] = 0x00 // Clear digital button byte b17 so analog trigger values are tested directly
        pkt[54] = 200.toByte() // R2 = 200
        pkt[55] = 100.toByte() // L2 = 100
        recomputeCrc(pkt, DsuCodec.MIN_DATA_PACKET_BYTES)

        val decoded = DsuCodec.decodeDataPacket(pkt)
        assertNotNull(decoded)
        decoded!!

        assertEquals(200f / 255f, decoded.buttons[7], 1e-5f) // R2 -> W3C button[7]
        assertEquals(100f / 255f, decoded.buttons[6], 1e-5f) // L2 -> W3C button[6]
    }

    @Test
    fun rejectsInvalidSlotGreaterThanThree() {
        val validSlot0 = hexToBytes(GOLDEN_DSU_HEX)
        validSlot0[20] = 0
        recomputeCrc(validSlot0, DsuCodec.MIN_DATA_PACKET_BYTES)
        assertEquals(0, DsuCodec.decodeDataPacket(validSlot0)?.slot)

        val validSlot3 = hexToBytes(GOLDEN_DSU_HEX)
        validSlot3[20] = 3
        recomputeCrc(validSlot3, DsuCodec.MIN_DATA_PACKET_BYTES)
        assertEquals(3, DsuCodec.decodeDataPacket(validSlot3)?.slot)

        val invalidSlot4 = hexToBytes(GOLDEN_DSU_HEX)
        invalidSlot4[20] = 4
        recomputeCrc(invalidSlot4, DsuCodec.MIN_DATA_PACKET_BYTES)
        assertNull(DsuCodec.decodeDataPacket(invalidSlot4))

        val invalidSlot255 = hexToBytes(GOLDEN_DSU_HEX)
        invalidSlot255[20] = 0xFF.toByte()
        recomputeCrc(invalidSlot255, DsuCodec.MIN_DATA_PACKET_BYTES)
        assertNull(DsuCodec.decodeDataPacket(invalidSlot255))
    }
}
