# Security Policy & Threat Model

PlayOnTV is designed for **trusted home Wi-Fi LAN** living-room setups where an Android TV runs web motion games and receives controller telemetry from phones or BLE controllers on the same local network.

## 1. LAN Trust Model (Controller Receivers)

PlayOnTV listens on local network interfaces (`0.0.0.0`) for low-latency controller input:

| Service | Protocol / Port | Authentication | Intended Scope |
| --- | --- | --- | --- |
| Cemuhook DSU v1001 Receiver | `UDP 26760` | None (IEEE CRC32 integrity check) | Trusted home Wi-Fi LAN |
| Phone IMU WebSocket Receiver | `TCP 47893` | None (RFC 6455 upgrade validation) | Trusted home Wi-Fi LAN |
| Phone IMU UDP Receiver | `UDP 47894` | None (exact 40-byte frame / JSON validation) | Trusted home Wi-Fi LAN |

- **Network assumption**: Only run PlayOnTV on a trusted private home LAN. Do **not** port-forward ports `26760`, `47893`, or `47894` to the public internet, and avoid running on untrusted shared/public Wi-Fi networks.
- **Abuse & DoS mitigations**:
  - Active outbound DSU server subscriptions (`playontv://dsu?host=<ip>&port=<port>`) are validated against `DeepLinkPolicy.isAllowedDsuHost`, permitting only loopback, RFC 1918 private IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local (`169.254.0.0/16`), and IPv6 loopback/link-local/ULA literals without triggering DNS lookups. Public IPs and arbitrary external hostnames are rejected to prevent UDP beaconing.
  - Phone IMU active sessions are capped (`MAX_SESSIONS = 8`), device display names are truncated, and UDP `ping`/`hello` replies are rate-limited per source IP to prevent UDP reflection amplification and UI DoS.

## 2. Loopback Services & Origin Policy

Services consumed by the embedded TV WebView bind strictly to loopback (`127.0.0.1`):

- **Local HTTP Game Server (`http://127.0.0.1:8788`)**:
  - Accepts only `GET` and `HEAD` requests; all other HTTP methods return `405 Method Not Allowed`.
  - Enforces bounded request-line and header parsing, canonical directory boundary checks (`isWithinDirectory` / `isSafeRelativePath`), and `X-Content-Type-Options: nosniff`.
- **Motion WebSocket Bridge (`ws://127.0.0.1:47892`)**:
  - Caps concurrent connections (`MAX_CONCURRENT_CONNECTIONS = 4`) and applies handshake read timeouts.
  - Validates RFC 6455 upgrade headers and enforces `DeepLinkPolicy.isAllowedWsOrigin`: browser `Origin` headers must match `http://127.0.0.1:8788` or `http://localhost:8788` (empty `Origin` is permitted only for local native clients). Requests from arbitrary web origins are rejected with `403 Forbidden` to defend against DNS rebinding and cross-site WebSocket hijacking.

## 3. WebView Sandbox & Deep Link Boundaries

- `WebSettings` disables file and content URI access (`allowFileAccess = false`, `allowContentAccess = false`) and blocks mixed content (`MIXED_CONTENT_NEVER_ALLOW`).
- `network_security_config.xml` sets `<base-config cleartextTrafficPermitted="false" />`, allowing cleartext HTTP solely for `127.0.0.1` and `localhost`.
- Deep link URL loading (`playontv://url?src=...`) and WebView navigation allow only trusted local origins (`http://127.0.0.1:8788` / `http://localhost:8788`) or `https://` URLs.
- The `playontv://` `VIEW` intent filter intentionally omits `android.intent.category.BROWSABLE` so untrusted web pages cannot silently trigger TV navigation or DSU subscriptions.
- `WebChromeClient.onPermissionRequest` denies all untrusted origins and grants only an explicit subset (`RESOURCE_AUDIO_CAPTURE`, `RESOURCE_VIDEO_CAPTURE`, `RESOURCE_MIDI_SYSEX`) on the trusted loopback origin.
- `WebViewClient.onRenderProcessGone` recovers gracefully from renderer crashes without terminating the TV app.

## 4. Dynamic App Storage (Android 8–10 Caveats)

Dynamic web apps are pushed via ADB to app-specific external storage so no root access is required:

```text
/sdcard/Android/data/com.tonoteam.playontv/files/apps/<app-id>/
```

- **Android 11+ (API 30+)**: Scoped Storage isolates this directory from other installed apps.
- **Android 8–10 (API 26–29)**: Any third-party app on the TV that has been granted `WRITE_EXTERNAL_STORAGE` may be able to read or modify files in `/sdcard/Android/data/...`. PlayOnTV blocks dynamic apps from shadowing reserved built-in app IDs (such as `tennis`), and all dynamic apps still run inside the hardened WebView sandbox. On Android 8–10 TVs, install only trusted apps alongside PlayOnTV.

## 5. `AdbAutoHeal` Opt-In Warning

`AdbAutoHeal` is a developer convenience helper that restores `adb_enabled = 1` and sets `adb_allowed_connection_time = 0` after reboot on TV ROMs that disable Network ADB on boot.

- **Disabled by default**: `AdbAutoHeal.isEnabled` defaults to `false`.
- **Two-step explicit opt-in required**: It remains a complete no-op unless the TV owner **both** explicitly enables it in app preferences **and** manually runs:
  ```sh
  adb shell pm grant com.tonoteam.playontv android.permission.WRITE_SECURE_SETTINGS
  ```
- **Protected broadcasts only**: `AdbHealBootReceiver` only accepts `ACTION_BOOT_COMPLETED` and `ACTION_MY_PACKAGE_REPLACED`.
- **Security warning**: Keeping Network ADB enabled indefinitely with non-expiring keys significantly increases the attack surface of an Android TV. Only enable `AdbAutoHeal` on dedicated development TVs connected to a trusted private network, and revoke `WRITE_SECURE_SETTINGS` when no longer needed.

## 6. Reporting a Vulnerability

If you discover a security vulnerability in PlayOnTV, please avoid opening a public issue with exploit details. Instead, report it privately to the maintainers via GitHub Security Advisories (or direct maintainer contact) with reproduction steps and affected versions so a fix can be coordinated before disclosure.
