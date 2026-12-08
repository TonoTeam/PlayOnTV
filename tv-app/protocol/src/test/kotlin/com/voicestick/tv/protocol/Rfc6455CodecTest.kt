// SPDX-License-Identifier: MIT
package com.voicestick.tv.protocol

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
        // Craft header: FIN=1, OP_TEXT, MASK=0, len=127, 64-bit length = 0x8000000000000001 (negative signed Long)
        val malicious = byteArrayOf(
            (0x80 or Rfc6455Codec.OP_TEXT).toByte(),
            127.toByte(),
            0x80.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01
        )
        assertNull(Rfc6455Codec.readMessage(ByteArrayInputStream(malicious)))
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
            val decoded = Rfc6455Codec.readMessage(ByteArrayInputStream(encoded))
            assertNotNull("Failed round-trip for size=$size", decoded)
            assertEquals(Rfc6455Codec.OP_BINARY, decoded!!.opcode)
            assertArrayEquals(payload, decoded.payload)
        }
    }
}
