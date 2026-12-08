// SPDX-License-Identifier: MIT
package com.tonoteam.playontv.protocol

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepLinkPolicyTest {

    @Test
    fun isTrustedLocalOriginAcceptsOnlyLoopbackHttpOnExpectedPort() {
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788"))
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788/"))
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788/tennis/index.html?v=1"))
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("http://localhost:8788"))
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("HTTP://LOCALHOST:8788/apps/demo/index.html"))
        assertTrue(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:9000/game", localPort = 9000))

        // Adversarial & invalid origins
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin(null))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin(""))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("   "))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("https://127.0.0.1:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("https://localhost:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://localhost"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8789"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.2:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://0.0.0.0:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://[::1]:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://192.168.1.10:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1.evil.com:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://localhost.evil.com:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788@evil.com:8788/"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://user:pass@127.0.0.1:8788/"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("ws://127.0.0.1:8788"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("file:///etc/passwd"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("javascript:alert(1)"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788/bad space"))
        assertFalse(DeepLinkPolicy.isTrustedLocalOrigin("http://127.0.0.1:8788", localPort = 0))
    }

    @Test
    fun isAllowedGameUrlAcceptsTrustedLocalAndHttpsRejectsDangerousSchemes() {
        assertTrue(DeepLinkPolicy.isAllowedGameUrl("http://127.0.0.1:8788/tennis/index.html"))
        assertTrue(DeepLinkPolicy.isAllowedGameUrl("http://localhost:8788/"))
        assertTrue(DeepLinkPolicy.isAllowedGameUrl("https://play.example.com/game"))
        assertTrue(DeepLinkPolicy.isAllowedGameUrl("HTTPS://cdn.example.com:8443/app/index.html?mode=2"))

        // Reject cleartext remote HTTP, dangerous schemes, missing host, userinfo, invalid port
        assertFalse(DeepLinkPolicy.isAllowedGameUrl(null))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl(""))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("http://example.com/game"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("http://192.168.1.10:8080/game"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("http://127.0.0.1:8789/game"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("https://"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("https:///path-only"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("https://trusted.com@evil.com/phish"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("https://example.com:99999/game"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("javascript:alert(1)"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("file:///sdcard/index.html"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("content://com.example.provider/file"))
        assertFalse(DeepLinkPolicy.isAllowedGameUrl("data:text/html,<script>alert(1)</script>"))
    }

    @Test
    fun isAllowedDsuHostAcceptsOnlyLocalPrivateAndLinkLocalLiterals() {
        // Allowed: localhost, IPv4 loopback, RFC 1918, IPv4 link-local
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("localhost"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("LOCALHOST"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("127.0.0.1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("127.255.255.254"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("10.0.0.1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("10.255.255.254"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("172.16.0.1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("172.31.255.254"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("192.168.0.1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("192.168.255.254"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("169.254.0.1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("169.254.255.254"))

        // Allowed: IPv6 loopback, link-local (fe80::/10), ULA (fc00::/7)
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("::1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("[::1]"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("0:0:0:0:0:0:0:1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("fe80::1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("[fe80::1]"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("fe80::1%wlan0"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("febf:ffff::1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("fc00::1"))
        assertTrue(DeepLinkPolicy.isAllowedDsuHost("fd12:3456:789a::1"))

        // Rejected: public IPs, RFC 1918 boundary misses, external domains, obfuscated/malformed IPs
        assertFalse(DeepLinkPolicy.isAllowedDsuHost(null))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost(""))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("   "))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("8.8.8.8"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("1.1.1.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("0.0.0.0"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("172.15.255.255"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("172.32.0.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("192.167.1.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("192.169.0.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("169.253.0.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("100.64.0.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("255.255.255.255"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("0177.0.0.1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("2130706433"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("evil.com"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("localhost.evil.com"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("192.168.1.1.nip.io"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("::"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("2001:4860:4860::8888"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("fec0::1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("fe00::1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("::ffff:8.8.8.8"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("::1%wlan0"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("fe80::1%"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("[127.0.0.1]"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("[::1"))
        assertFalse(DeepLinkPolicy.isAllowedDsuHost("fe80::1::2"))
    }

    @Test
    fun isAllowedWsOriginAllowsBlankAndTrustedLocalRejectsCrossOriginAndNullString() {
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin(null))
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin(""))
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin("   "))
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin("http://127.0.0.1:8788"))
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin("http://localhost:8788"))
        assertTrue(DeepLinkPolicy.isAllowedWsOrigin("http://127.0.0.1:9001", localPort = 9001))

        // Defend against browser sandboxed "null" origin and DNS rebinding / external pages
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("null"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("http://evil.com"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("https://evil.com"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("https://127.0.0.1:8788"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("http://127.0.0.1:8789"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("http://192.168.1.10:8788"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("http://127.0.0.1.evil.com:8788"))
        assertFalse(DeepLinkPolicy.isAllowedWsOrigin("http://127.0.0.1:8788@evil.com:8788"))
    }
}
