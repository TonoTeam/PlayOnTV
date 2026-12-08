// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import java.net.URI
import java.util.Locale

/**
 * Pure-JVM URL, origin, and DSU host allow-list policy shared by PlayOnTV WebView,
 * local WebSocket bridge, and Cemuhook DSU client.
 */
object DeepLinkPolicy {
    const val DEFAULT_LOCAL_PORT: Int = 8788

    /**
     * Returns `true` ONLY for `http://127.0.0.1:<localPort>` or `http://localhost:<localPort>`
     * (with any path/query/fragment, and without userinfo).
     */
    fun isTrustedLocalOrigin(rawUrl: String?, localPort: Int = DEFAULT_LOCAL_PORT): Boolean {
        if (rawUrl.isNullOrBlank() || localPort !in 1..65535) return false
        val uri = parseUriOrNull(rawUrl) ?: return false
        if (uri.rawUserInfo != null) return false
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
        val host = uri.host?.lowercase(Locale.ROOT) ?: return false
        return scheme == "http" && (host == "127.0.0.1" || host == "localhost") && uri.port == localPort
    }

    /**
     * Returns `true` for [isTrustedLocalOrigin] OR `https://` URLs with a non-blank host
     * (without embedded userinfo and with a valid port if specified).
     */
    fun isAllowedGameUrl(rawUrl: String?, localPort: Int = DEFAULT_LOCAL_PORT): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        if (isTrustedLocalOrigin(rawUrl, localPort)) return true
        val uri = parseUriOrNull(rawUrl) ?: return false
        if (uri.rawUserInfo != null) return false
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
        if (scheme != "https") return false
        if (uri.host.isNullOrBlank()) return false
        return uri.port == -1 || uri.port in 1..65535
    }

    /**
     * Returns `true` ONLY for local / private LAN DSU hosts:
     * - `localhost`
     * - IPv4 loopback `127.0.0.0/8`
     * - IPv4 RFC 1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)
     * - IPv4 link-local `169.254.0.0/16`
     * - IPv6 loopback `::1`, link-local `fe80::/10`, and ULA `fc00::/7`
     *
     * Parses literal IP addresses directly without triggering DNS lookups on arbitrary hostnames.
     */
    fun isAllowedDsuHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val trimmed = host.trim()
        if (trimmed.equals("localhost", ignoreCase = true)) return true

        parseIpv4Bytes(trimmed)?.let { ip ->
            val o0 = ip[0].toInt() and 0xFF
            val o1 = ip[1].toInt() and 0xFF
            return o0 == 127 ||
                o0 == 10 ||
                (o0 == 172 && o1 in 16..31) ||
                (o0 == 192 && o1 == 168) ||
                (o0 == 169 && o1 == 254)
        }

        val hasZone = trimmed.contains('%')
        parseIpv6Bytes(trimmed)?.let { ip ->
            val b0 = ip[0].toInt() and 0xFF
            val b1 = ip[1].toInt() and 0xFF
            val isLinkLocal = b0 == 0xFE && (b1 and 0xC0) == 0x80
            if (isLinkLocal) return true
            // Zone IDs are only valid on link-local IPv6 addresses
            if (hasZone) return false
            val isUla = (b0 and 0xFE) == 0xFC
            if (isUla) return true
            // Loopback ::1
            for (i in 0 until 15) {
                if (ip[i].toInt() != 0) return false
            }
            return ip[15].toInt() == 1
        }

        return false
    }

    /**
     * Returns `true` if [origin] is `null`/blank (native local WebSocket clients that omit `Origin`)
     * OR [isTrustedLocalOrigin]. Rejects all other browser origins (including `"null"` and external
     * domains) to defend against DNS rebinding and cross-origin hijacking.
     */
    fun isAllowedWsOrigin(origin: String?, localPort: Int = DEFAULT_LOCAL_PORT): Boolean {
        if (origin.isNullOrBlank()) return true
        return isTrustedLocalOrigin(origin, localPort)
    }

    private fun parseUriOrNull(rawUrl: String): URI? {
        return try {
            URI(rawUrl.trim())
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Strict dotted-quad IPv4 parser (4 decimal octets `0..255`, no leading zeros like `0177`).
     */
    private fun parseIpv4Bytes(raw: String): ByteArray? {
        if (raw.isEmpty() || raw.length > 15) return null
        val parts = raw.split('.')
        if (parts.size != 4) return null
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3) return null
            if (part.length > 1 && part[0] == '0') return null
            var value = 0
            for (ch in part) {
                if (ch !in '0'..'9') return null
                value = value * 10 + (ch - '0')
            }
            if (value !in 0..255) return null
            out[i] = value.toByte()
        }
        return out
    }

    /**
     * Strict RFC 4291 IPv6 literal parser supporting optional surrounding `[...]` brackets,
     * optional `%zone` interface suffix, `::` zero-compression, and optional embedded IPv4 suffix.
     * Performs zero DNS lookups.
     */
    private fun parseIpv6Bytes(raw: String): ByteArray? {
        var s = raw
        if (s.startsWith("[") || s.endsWith("]")) {
            if (!s.startsWith("[") || !s.endsWith("]")) return null
            s = s.substring(1, s.length - 1)
        }
        if (s.isEmpty() || !s.contains(':')) return null

        val zoneIdx = s.indexOf('%')
        if (zoneIdx >= 0) {
            val zone = s.substring(zoneIdx + 1)
            if (zone.isEmpty() || zone.length > 32) return null
            for (ch in zone) {
                val ok = ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' ||
                    ch == '_' || ch == '-' || ch == '.'
                if (!ok) return null
            }
            s = s.substring(0, zoneIdx)
        }

        val compressSplit = s.split("::")
        if (compressSplit.size > 2) return null
        val hasCompression = compressSplit.size == 2

        val leftGroups = if (compressSplit[0].isEmpty()) {
            emptyList()
        } else {
            parseIpv6Segments(compressSplit[0], allowIpv4Tail = !hasCompression) ?: return null
        }

        val rightGroups = if (!hasCompression || compressSplit[1].isEmpty()) {
            emptyList()
        } else {
            parseIpv6Segments(compressSplit[1], allowIpv4Tail = true) ?: return null
        }

        val totalGroups = leftGroups.size + rightGroups.size
        if (hasCompression) {
            if (totalGroups >= 8) return null
        } else {
            if (totalGroups != 8) return null
        }

        val out = ByteArray(16)
        var outIdx = 0
        for (g in leftGroups) {
            out[outIdx++] = ((g ushr 8) and 0xFF).toByte()
            out[outIdx++] = (g and 0xFF).toByte()
        }
        val missingGroups = 8 - totalGroups
        outIdx += missingGroups * 2
        for (g in rightGroups) {
            out[outIdx++] = ((g ushr 8) and 0xFF).toByte()
            out[outIdx++] = (g and 0xFF).toByte()
        }
        return out
    }

    private fun parseIpv6Segments(segment: String, allowIpv4Tail: Boolean): List<Int>? {
        val tokens = segment.split(':')
        val groups = ArrayList<Int>(tokens.size + 1)
        for (i in tokens.indices) {
            val tok = tokens[i]
            if (tok.isEmpty()) return null
            if (tok.contains('.')) {
                if (!allowIpv4Tail || i != tokens.lastIndex) return null
                val ipv4 = parseIpv4Bytes(tok) ?: return null
                val hi = ((ipv4[0].toInt() and 0xFF) shl 8) or (ipv4[1].toInt() and 0xFF)
                val lo = ((ipv4[2].toInt() and 0xFF) shl 8) or (ipv4[3].toInt() and 0xFF)
                groups.add(hi)
                groups.add(lo)
            } else {
                if (tok.length > 4) return null
                var value = 0
                for (ch in tok) {
                    val digit = when (ch) {
                        in '0'..'9' -> ch - '0'
                        in 'a'..'f' -> 10 + (ch - 'a')
                        in 'A'..'F' -> 10 + (ch - 'A')
                        else -> return null
                    }
                    value = (value shl 4) or digit
                }
                groups.add(value)
            }
        }
        return groups
    }
}
