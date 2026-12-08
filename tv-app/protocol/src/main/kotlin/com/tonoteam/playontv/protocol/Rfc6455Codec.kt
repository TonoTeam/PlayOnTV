// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

/**
 * Pure-JVM RFC 6455 WebSocket handshake and framing codec.
 */
object Rfc6455Codec {
    const val WS_GUID: String = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    const val DEFAULT_MAX_PAYLOAD_BYTES: Int = 1024 * 1024

    const val OP_CONTINUATION: Int = 0x0
    const val OP_TEXT: Int = 0x1
    const val OP_BINARY: Int = 0x2
    const val OP_CLOSE: Int = 0x8
    const val OP_PING: Int = 0x9
    const val OP_PONG: Int = 0xA

    private const val MAX_CONTROL_PAYLOAD_BYTES: Int = 125

    data class WsFrame(val opcode: Int, val payload: ByteArray) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is WsFrame) return false
            return opcode == other.opcode && payload.contentEquals(other.payload)
        }

        override fun hashCode(): Int {
            var result = opcode
            result = 31 * result + payload.contentHashCode()
            return result
        }
    }

    private data class RawFrame(val fin: Boolean, val opcode: Int, val payload: ByteArray)

    /**
     * Computes RFC 6455 §1.3 `Sec-WebSocket-Accept` from the client's `Sec-WebSocket-Key`.
     */
    fun computeAcceptKey(secWebSocketKey: String): String {
        val digest = MessageDigest.getInstance("SHA-1")
            .digest((secWebSocketKey.trim() + WS_GUID).toByteArray(StandardCharsets.UTF_8))
        return Base64.getEncoder().encodeToString(digest)
    }

    /**
     * Reads HTTP upgrade request headers terminated by `\r\n\r\n`, returning lower-cased header
     * names mapped to trimmed values, or `null` on EOF or if [maxHeaderBytes] is exceeded.
     */
    fun readHttpHeaders(input: InputStream, maxHeaderBytes: Int = 16384): Map<String, String>? {
        if (maxHeaderBytes <= 0) return null
        val baos = ByteArrayOutputStream()
        var state = 0
        var terminated = false
        while (baos.size() < maxHeaderBytes) {
            val b = input.read()
            if (b == -1) return null
            baos.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> {
                    terminated = true
                    break
                }
                b == '\r'.code -> 1
                else -> 0
            }
        }
        if (!terminated) return null

        val lines = baos.toString(StandardCharsets.UTF_8.name()).split("\r\n")
        val map = HashMap<String, String>()
        for (i in 1 until lines.size) {
            val line = lines[i]
            val idx = line.indexOf(':')
            if (idx > 0) {
                map[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
        }
        return map
    }

    /**
     * Validates an RFC 6455 §4.2.1 client WebSocket upgrade header map (keys lower-cased or mixed case).
     * Requires `Upgrade: websocket`, `Sec-WebSocket-Version: 13`, and a non-blank `Sec-WebSocket-Key`.
     */
    fun isValidUpgradeRequest(headers: Map<String, String>): Boolean {
        val upgrade = headerValue(headers, "upgrade")?.trim()
        if (!upgrade.equals("websocket", ignoreCase = true)) return false
        val version = headerValue(headers, "sec-websocket-version")?.trim()
        if (version != "13") return false
        val key = headerValue(headers, "sec-websocket-key")
        return !key.isNullOrBlank()
    }

    /**
     * Reads one complete RFC 6455 message from [input], reassembling fragmented data messages
     * (`FIN = 0` followed by [OP_CONTINUATION] frames until `FIN = 1`).
     *
     * When [requireMasked] is `true` (default, RFC 6455 §5.1 for client-to-server frames),
     * unmasked frames are rejected with `null`.
     *
     * If an interleaved control frame ([OP_PING] / [OP_PONG]) arrives during fragmented data
     * reassembly, [onControlFrame] is invoked before continuing reassembly.
     *
     * Returns `null` on EOF, invalid length (including negative 64-bit length with MSB=1),
     * non-zero RSV bits, reserved opcodes, payload exceeding [maxPayloadBytes], or framing
     * protocol violations.
     */
    fun readMessage(
        input: InputStream,
        maxPayloadBytes: Int = DEFAULT_MAX_PAYLOAD_BYTES,
        requireMasked: Boolean = true,
        onControlFrame: ((WsFrame) -> Unit)? = null
    ): WsFrame? {
        if (maxPayloadBytes < 0) return null
        val first = readRawFrame(input, maxPayloadBytes, requireMasked) ?: return null

        // Control frames (0x8..0xA) are never fragmented (verified in readRawFrame)
        if (first.opcode >= OP_CLOSE) {
            return WsFrame(first.opcode, first.payload)
        }

        // Unexpected continuation without a starting data frame
        if (first.opcode == OP_CONTINUATION) {
            return null
        }

        // Fast path: unfragmented single-frame message
        if (first.fin) {
            return WsFrame(first.opcode, first.payload)
        }

        // Reassemble fragmented data message
        val initialOpcode = first.opcode
        val accumulator = ByteArrayOutputStream(first.payload.size)
        accumulator.write(first.payload)

        while (true) {
            val next = readRawFrame(input, maxPayloadBytes, requireMasked) ?: return null
            if (next.opcode >= OP_CLOSE) {
                if (next.opcode == OP_CLOSE) {
                    return WsFrame(OP_CLOSE, next.payload)
                }
                // Interleaved ping/pong inside a fragmented message (RFC 6455 §5.4)
                onControlFrame?.invoke(WsFrame(next.opcode, next.payload))
                continue
            }
            if (next.opcode != OP_CONTINUATION) {
                return null
            }
            if (accumulator.size().toLong() + next.payload.size.toLong() > maxPayloadBytes.toLong()) {
                return null
            }
            accumulator.write(next.payload)
            if (next.fin) {
                return WsFrame(initialOpcode, accumulator.toByteArray())
            }
        }
    }

    /**
     * Encodes an unmasked final (`FIN = 1`) RFC 6455 server frame supporting 7-bit, 16-bit,
     * and 64-bit payload lengths.
     */
    fun encodeServerFrame(opcode: Int, payload: ByteArray): ByteArray {
        val len = payload.size
        val firstByte = (0x80 or (opcode and 0x0F)).toByte()
        val headerLen = when {
            len < 126 -> 2
            len <= 65535 -> 4
            else -> 10
        }
        val frame = ByteArray(headerLen + len)
        frame[0] = firstByte
        when {
            len < 126 -> {
                frame[1] = len.toByte()
            }
            len <= 65535 -> {
                frame[1] = 126.toByte()
                frame[2] = ((len ushr 8) and 0xFF).toByte()
                frame[3] = (len and 0xFF).toByte()
            }
            else -> {
                frame[1] = 127.toByte()
                frame[2] = 0
                frame[3] = 0
                frame[4] = 0
                frame[5] = 0
                frame[6] = ((len ushr 24) and 0xFF).toByte()
                frame[7] = ((len ushr 16) and 0xFF).toByte()
                frame[8] = ((len ushr 8) and 0xFF).toByte()
                frame[9] = (len and 0xFF).toByte()
            }
        }
        if (len > 0) {
            System.arraycopy(payload, 0, frame, headerLen, len)
        }
        return frame
    }

    private fun headerValue(headers: Map<String, String>, lowerName: String): String? {
        headers[lowerName]?.let { return it }
        for ((k, v) in headers) {
            if (k.equals(lowerName, ignoreCase = true)) return v
        }
        return null
    }

    private fun isAllowedOpcode(opcode: Int): Boolean {
        return opcode == OP_CONTINUATION ||
            opcode == OP_TEXT ||
            opcode == OP_BINARY ||
            opcode == OP_CLOSE ||
            opcode == OP_PING ||
            opcode == OP_PONG
    }

    private fun readRawFrame(
        input: InputStream,
        maxPayloadBytes: Int,
        requireMasked: Boolean
    ): RawFrame? {
        val b0 = input.read()
        if (b0 < 0) return null
        val b1 = input.read()
        if (b1 < 0) return null

        // RFC 6455 §5.2: RSV1/RSV2/RSV3 MUST be 0 when no extensions are negotiated
        if ((b0 and 0x70) != 0) return null

        val fin = (b0 and 0x80) != 0
        val opcode = b0 and 0x0F
        if (!isAllowedOpcode(opcode)) return null

        val masked = (b1 and 0x80) != 0
        // RFC 6455 §5.1: All client-to-server frames MUST be masked
        if (requireMasked && !masked) return null

        var len = (b1 and 0x7F).toLong()

        if (len == 126L) {
            val ext = readExactOrNull(input, 2) ?: return null
            len = (((ext[0].toInt() and 0xFF) shl 8) or (ext[1].toInt() and 0xFF)).toLong()
        } else if (len == 127L) {
            val ext = readExactOrNull(input, 8) ?: return null
            var v = 0L
            for (i in 0 until 8) {
                v = (v shl 8) or (ext[i].toLong() and 0xFFL)
            }
            len = v
        }

        // RFC 6455 §5.2: MSB of 64-bit length MUST be 0 (len >= 0), and bound by maxPayloadBytes
        if (len < 0L || len > maxPayloadBytes.toLong()) return null

        // RFC 6455 §5.5: Control frames MUST NOT be fragmented and MUST have payload <= 125 bytes
        if (opcode >= OP_CLOSE && (!fin || len > MAX_CONTROL_PAYLOAD_BYTES.toLong())) {
            return null
        }

        val mask = if (masked) (readExactOrNull(input, 4) ?: return null) else null
        val payload = readExactOrNull(input, len.toInt()) ?: return null
        if (mask != null) {
            for (i in payload.indices) {
                payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            }
        }
        return RawFrame(fin, opcode, payload)
    }

    private fun readExactOrNull(input: InputStream, len: Int): ByteArray? {
        if (len == 0) return ByteArray(0)
        val buf = ByteArray(len)
        var off = 0
        while (off < len) {
            val r = input.read(buf, off, len - off)
            if (r < 0) return null
            off += r
        }
        return buf
    }
}
