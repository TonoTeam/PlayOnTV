# Contributing to PlayOnTV

Thank you for contributing to PlayOnTV. Please follow these engineering gates before opening a pull request.

## 1. Protocol & Contract First
- Wire formats (Cemuhook DSU v1001, Phone IMU Format A, VoiceStick v2, RFC 6455) live in the pure-JVM `:protocol` module (`tv-app/protocol/`) with zero `android.*` imports.
- Every protocol change must update both the specification (`playontv-skill/PLAYONTV_PROTOCOL.md` or `docs/phone-imu-protocol.md`) and golden tests (valid + malformed/adversarial inputs) in `tv-app/protocol/src/test/`.

## 2. Security & Hygiene Boundaries
- Never commit credentials, personal absolute paths (`/Users/...`, `/home/...`), private LAN IPs, or `tv-app/local.properties`.
- Keep `settings.gradle.kts` strictly on official repositories (`google()`, `mavenCentral()`).
- WebView must keep `allowFileAccess = false`, `allowContentAccess = false`, `MIXED_CONTENT_NEVER_ALLOW`, and grant `PermissionRequest` only to loopback origins (`http://127.0.0.1:8788` / `http://localhost:8788`).
- Cleartext traffic in `network_security_config.xml` must stay restricted to `127.0.0.1` and `localhost`.
- Review [SECURITY.md](SECURITY.md) before changing network listeners, WebView policies, or `AdbAutoHeal`.

## 3. License & Third-Party Attribution
- Every `.kt`, `.kts`, `.js`, `.mjs`, and `.py` source file under `tv-app/` must include `SPDX-License-Identifier: MIT` within its first 3 lines.
- Any newly bundled library or offline asset must be recorded in `THIRD_PARTY.md` and `tv-app/THIRD_PARTY.md`.

## 4. Required Verification Commands
Run all checks without relying on cached `UP-TO-DATE` tasks:

```sh
python3 tv-app/scripts/ci_quality_check.py
cd tv-app && ./gradlew :protocol:test :app:testDebugUnitTest :app:lintDebug :app:assembleRelease --rerun-tasks
```
