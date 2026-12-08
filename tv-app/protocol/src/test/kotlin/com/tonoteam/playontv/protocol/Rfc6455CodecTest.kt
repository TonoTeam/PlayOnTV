// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Rfc6455CodecTest {

    private fun buildClientFrame(
        fin: Boolean,
        opcode: Int,
        payload: ByteArray,
        maskKey: ByteArray? = byteArrayOf(0x37, 0xFA.toByte(), 0x21, 0x3D)
    ): ByteArray {
        val out = ByteArrayOutputStream()
        out.write((if (fin) 0x80 else 0x00) or (opcode and 0x0F))
        val maskBit = if (maskKey != null) 0x80 else 0x00
        val len = payload.size
        when {
            len < 126 -> out.write(maskBit or len)
            len <= 65535 -> {
                out.write(maskBit or 126)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
            else -> {
                out.write(maskBit or 127)
                out.write(0); out.write(0); out.write(0); out.write(0)
                out.write((len ushr 24) and 0xFF)
                out.write((len ushr 16) and 0xFF)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
        }
        if (maskKey != null) {
            out.write(maskKey)
            for (i in payload.indices) {
                out.write((payload[i].toInt() xor maskKey[i and 3].toInt()) and 0xFF)
            }
        } else {
            out.write(payload)
        }
        return out.toByteArray()
    }

    @Test
    fun computeAcceptKeyMatchesRfc6455OfficialVector() {
        assertEquals(
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
            Rfc6455Codec.computeAcceptKey("dGhlIHNhbXBsZSBub25jZQ==")
        )
    }

    @Test
    fun readHttpHeadersParsesCaseInsensitiveAndRejectsOversized() {
        val req = "GET / HTTP/1.1\r\n" +
            "Host: 127.0.0.1:47892\r\n" +
            "Upgrade: websocket\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        val headers = Rfc6455Codec.readHttpHeaders(ByteArrayInputStream(req.toByteArray(StandardCharsets.UTF_8)))
        assertNotNull(headers)
        assertEquals("websocket", headers!!["upgrade"])
        assertEquals("dGhlIHNhbXBsZSBub25jZQ==", headers["sec-websocket-key"])

        // Exceeding maxHeaderBytes must return null
        assertNull(
            Rfc6455Codec.readHttpHeaders(
                ByteArrayInputStream(req.toByteArray(StandardCharsets.UTF_8)),
                maxHeaderBytes = 20
            )
        )
    }

    @Test
    fun readMaskedClientFrame7Bit16BitAnd64Bit() {
        // 7-bit masked text frame
        val hello = "Hello PlayOnTV!".toByteArray(StandardCharsets.UTF_8)
        val f7 = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_TEXT, payload = hello)
        val msg7 = Rfc6455Codec.readMessage(ByteArrayInputStream(f7))
        assertNotNull(msg7)
        assertEquals(Rfc6455Codec.OP_TEXT, msg7!!.opcode)
        assertArrayEquals(hello, msg7.payload)

        // 16-bit extended length (126): 300 bytes
        val payload16 = ByteArray(300) { (it and 0xFF).toByte() }
        val f16 = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_BINARY, payload = payload16)
        val msg16 = Rfc6455Codec.readMessage(ByteArrayInputStream(f16))
        assertNotNull(msg16)
        assertEquals(Rfc6455Codec.OP_BINARY, msg16!!.opcode)
        assertArrayEquals(payload16, msg16.payload)

        // 64-bit extended length (127): 70_000 bytes
        val payload64 = ByteArray(70_000) { ((it * 7) and 0xFF).toByte() }
        val f64 = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_BINARY, payload = payload64)
        val msg64 = Rfc6455Codec.readMessage(ByteArrayInputStream(f64))
        assertNotNull(msg64)
        assertEquals(Rfc6455Codec.OP_BINARY, msg64!!.opcode)
        assertArrayEquals(payload64, msg64.payload)
    }

    @Test
    fun rejects64BitLengthWithMsbSetWithoutThrowing() {
        // Craft header: FIN=1, OP_TEXT, MASK=1, len=127, 64-bit length = 0x8000000000000001 (negative signed Long)
        val maliciousMasked = byteArrayOf(
            (0x80 or Rfc6455Codec.OP_TEXT).toByte(),
            (0x80 or 127).toByte(),
            0x80.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01
        )
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(maliciousMasked)))

        val maliciousUnmasked = byteArrayOf(
            (0x80 or Rfc6455Codec.OP_TEXT).toByte(),
            127.toByte(),
            0x80.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01
        )
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(maliciousUnmasked), requireMasked = false))
    }

    @Test
    fun reassemblesFragmentedTextMessage() {
        val part1 = buildClientFrame(
            fin = false,
            opcode = Rfc6455Codec.OP_TEXT,
            payload = """{"action":"""".toByteArray(StandardCharsets.UTF_8)
        )
        val part2 = buildClientFrame(
            fin = true,
            opcode = Rfc6455Codec.OP_CONTINUATION,
            payload = """ping","clientTime":123}""".toByteArray(StandardCharsets.UTF_8)
        )
        val combined = part1 + part2
        val msg = Rfc6455Codec.readMessage(ByteArrayInputStream(combined))
        assertNotNull(msg)
        assertEquals(Rfc6455Codec.OP_TEXT, msg!!.opcode)
        assertEquals("""{"action":"ping","clientTime":123}""", String(msg.payload, StandardCharsets.UTF_8))
    }

    @Test
    fun rejectsOversizedSingleAndFragmentedPayloads() {
        val bigSingle = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_BINARY, payload = ByteArray(101))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(bigSingle), maxPayloadBytes = 100))

        val frag1 = buildClientFrame(fin = false, opcode = Rfc6455Codec.OP_TEXT, payload = ByteArray(60))
        val frag2 = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_CONTINUATION, payload = ByteArray(60))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(frag1 + frag2), maxPayloadBytes = 100))
    }

    @Test
    fun rejectsInvalidControlAndUnexpectedContinuationFrames() {
        // Fragmented ping (FIN=0) is illegal per RFC 6455 §5.5
        val fragPing = buildClientFrame(fin = false, opcode = Rfc6455Codec.OP_PING, payload = byteArrayOf(1, 2))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(fragPing)))

        // Control frame payload > 125 bytes is illegal
        val hugePing = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_PING, payload = ByteArray(126))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(hugePing)))

        // Standalone continuation without initial data frame
        val orphanCont = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_CONTINUATION, payload = byteArrayOf(1))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(orphanCont)))
    }

    @Test
    fun encodeServerFrameRoundTripsAcrossAllLengthTiers() {
        for (size in listOf(0, 12, 125, 126, 1024, 65535, 70_000)) {
            val payload = ByteArray(size) { ((it * 13 + 5) and 0xFF).toByte() }
            val encoded = Rfc6455Codec.encodeServerFrame(Rfc6455Codec.OP_BINARY, payload)
            val decoded = Rfc6455Codec.readMessage(ByteArrayInputStream(encoded), requireMasked = false)
            assertNotNull("Failed round-trip for size=$size", decoded)
            assertEquals(Rfc6455Codec.OP_BINARY, decoded!!.opcode)
            assertArrayEquals(payload, decoded.payload)
        }
    }

    @Test
    fun rejectsUnmaskedClientFrameWhenRequireMaskedIsTrue() {
        val payload = "unmasked".toByteArray(StandardCharsets.UTF_8)
        val unmasked = buildClientFrame(
            fin = true,
            opcode = Rfc6455Codec.OP_TEXT,
            payload = payload,
            maskKey = null
        )
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(unmasked), requireMasked = true))
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(unmasked)))

        val allowed = Rfc6455Codec.readMessage(ByteArrayInputStream(unmasked), requireMasked = false)
        assertNotNull(allowed)
        assertArrayEquals(payload, allowed!!.payload)
    }

    @Test
    fun rejectsNonZeroRsvBitsAndReservedOpcodes() {
        val payload = "hi".toByteArray(StandardCharsets.UTF_8)
        for (rsv in listOf(0x40, 0x20, 0x10, 0x70)) {
            val frame = buildClientFrame(fin = true, opcode = Rfc6455Codec.OP_TEXT, payload = payload)
            frame[0] = (frame[0].toInt() or rsv).toByte()
            assertNull("Expected RSV=0x${rsv.toString(16)} to be rejected", Rfc6455Codec.readMessage(ByteArrayInputStream(frame)))
        }

        for (reservedOp in listOf(0x3, 0x4, 0x5, 0x6, 0x7, 0xB, 0xC, 0xD, 0xE, 0xF)) {
            val frame = buildClientFrame(fin = true, opcode = reservedOp, payload = payload)
            assertNull("Expected reserved opcode 0x${reservedOp.toString(16)} to be rejected", Rfc6455Codec.readMessage(ByteArrayInputStream(frame)))
        }
    }

    @Test
    fun isValidUpgradeRequestValidatesHeaders() {
        val valid = mapOf(
            "upgrade" to "websocket",
            "sec-websocket-version" to "13",
            "sec-websocket-key" to "dGhlIHNhbXBsZSBub25jZQ=="
        )
        assertTrue(Rfc6455Codec.isValidUpgradeRequest(valid))

        val validMixedCase = mapOf(
            "Upgrade" to "WebSocket",
            "Sec-WebSocket-Version" to " 13 ",
            "Sec-WebSocket-Key" to "abc123=="
        )
        assertTrue(Rfc6455Codec.isValidUpgradeRequest(validMixedCase))

        // Invalid cases
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid - "upgrade"))
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid + ("upgrade" to "h2c")))
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid - "sec-websocket-version"))
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid + ("sec-websocket-version" to "8")))
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid - "sec-websocket-key"))
        assertFalse(Rfc6455Codec.isValidUpgradeRequest(valid + ("sec-websocket-key" to "   ")))
    }

    @Test
    fun invokesOnControlFrameForInterleavedPingDuringFragmentedTextMessage() {
        val pingPayload = "hb-42".toByteArray(StandardCharsets.UTF_8)
        val part1 = buildClientFrame(
            fin = false,
            opcode = Rfc6455Codec.OP_TEXT,
            payload = "hello ".toByteArray(StandardCharsets.UTF_8)
        )
        val interleavedPing = buildClientFrame(
            fin = true,
            opcode = Rfc6455Codec.OP_PING,
            payload = pingPayload
        )
        val part2 = buildClientFrame(
            fin = true,
            opcode = Rfc6455Codec.OP_CONTINUATION,
            payload = "playontv".toByteArray(StandardCharsets.UTF_8)
        )

        val seenControls = ArrayList<Rfc6455Codec.WsFrame>()
        val msg = Rfc6455Codec.readMessage(
            input = ByteArrayInputStream(part1 + interleavedPing + part2),
            onControlFrame = { seenControls.add(it) }
        )

        assertNotNull(msg)
        assertEquals(Rfc6455Codec.OP_TEXT, msg!!.opcode)
        assertEquals("hello playontv", String(msg.payload, StandardCharsets.UTF_8))
        assertEquals(1, seenControls.size)
        assertEquals(Rfc6455Codec.OP_PING, seenControls[0].opcode)
        assertArrayEquals(pingPayload, seenControls[0].payload)
    }
}
