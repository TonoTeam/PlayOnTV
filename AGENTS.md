# AGENTS.md

## Project

PlayOnTV is an Android TV motion-gaming and web-app runtime (`com.tonoteam.playontv`, `minSdk = 26`, `targetSdk = 35`, JDK 17, AGP 8.7.3, Kotlin 2.1.0). It bridges standard Cemuhook DSU v1001 (`udp://0.0.0.0:26760`), LAN phone IMU (`47893`/`47894`), and VoiceStick Protocol v2 BLE controllers to browser W3C APIs (`navigator.getGamepads()`, `deviceorientation`, `devicemotion`) and a local WebSocket bridge (`ws://127.0.0.1:47892`).

## Architecture

- `tv-app/protocol/`: pure-JVM Kotlin codecs and policies (`DsuCodec`, `PhoneImuCodec`, `VoiceStickCodec`, `Rfc6455Codec`, `DeepLinkPolicy`) and golden/negative unit tests. Zero `android.*` imports.
- `tv-app/app/`: Android TV runtime (`MainActivity`, `LocalGameHttpServer`, `DsuMotionReceiver`, `MotionWebSocketServer`, `PhoneImuReceiver`, `VoiceStickBleManager`, `PlayOnTVAppStore`, `AdbAutoHeal`) and bundled WebView SDKs (`assets/sdk/w3c-bridge.js`, `assets/sdk/motion.js`).
- `tv-app/scripts/`: Chrome 66 offline bundler (`build_tv_bundle.mjs`, `package.json`) and static repository quality gate (`ci_quality_check.py`).
- `games/`: built-in showcase motion Tennis (`games/tennis/`) and shared browser runtime (`games/shared/`).
- `playontv-skill/`: DSH bot deployment/protocol specification (`PLAYONTV_PROTOCOL.md`, `PLAYONTV_SKILL.md`) and 2D/3D few-shot templates.
- `docs/`: LAN phone IMU wire protocol specification (`phone-imu-protocol.md`).

Read the closest existing implementation before adding a new one. Keep wire parsing and math in `tv-app/protocol/`, never duplicated inside Android receivers or UI classes.

## Required Rules

- Preserve unrelated worktree changes and keep patches focused.
- Keep `tv-app/protocol/` strictly pure JVM (zero `android.*` imports). Every wire format change must update both the specification and golden + negative tests (truncated, corrupted CRC, out-of-range length, overflow).
- Keep WebView hardened: `allowFileAccess = false`, `allowContentAccess = false`, `MIXED_CONTENT_NEVER_ALLOW`, and grant `PermissionRequest` only to loopback origins (`http://127.0.0.1:8788` / `http://localhost:8788`). Never allow arbitrary external cleartext `http://` URLs.
- Keep `network_security_config.xml` at `<base-config cleartextTrafficPermitted="false" />`, allowing cleartext only for `127.0.0.1` and `localhost`.
- Never use unbounded `Executors.newCachedThreadPool()` or leak threads; every network server must use a bounded daemon pool and shut it down in `stop()`. Guard shared mutable state across BLE, UDP, WebSocket, and UI threads.
- Keep local HTTP static serving strictly confined to canonical directory boundaries (`isWithinDirectory` / `isSafeRelativePath`) and stream binary assets without loading entire files into heap memory.
- Keep `tv-app/settings.gradle.kts` strictly on official repositories (`google()`, `mavenCentral()`). Pin versions in `tv-app/gradle/libs.versions.toml` and `tv-app/scripts/package.json`.
- Never commit credentials, personal absolute paths (`/Users/...`, `/home/...`), private LAN IPs, or `tv-app/local.properties`.
- Every `.kt`, `.kts`, `.js`, `.mjs`, and `.py` file under `tv-app/` must include `SPDX-License-Identifier: MIT` within its first 3 lines. Update `THIRD_PARTY.md` and `tv-app/THIRD_PARTY.md` whenever bundled libraries or assets change.
- Never report Gradle `UP-TO-DATE` or `SKIPPED` tasks as verification proof; run verification with `--rerun-tasks`.

## Packaging & Transpilation Chain

Built-in web assets flow through a coupled build chain:

`games/` -> `:app:syncWebGames` -> `tv-app/scripts/build_tv_bundle.mjs` (`:app:transpileTvGames`, target `chrome66`) -> `tv-app/app/build/generated/webGamesAssets/` -> APK `assets/games/`.

When modifying built-in game entries, update `games/games.json`, `tv-app/scripts/build_tv_bundle.mjs` (`REQUIRED_ENTRIES`), and `PlayOnTVAppStore.loadPreinstalledGames()` together.

## Commands

```sh
# 1. Install pinned esbuild bundler dependency
npm --prefix tv-app/scripts ci

# 2. Run static hygiene, SPDX, and structural quality gate
python3 tv-app/scripts/ci_quality_check.py

# 3. Run pure-JVM protocol tests, app unit tests, Android Lint, and Release R8 build
cd tv-app && ./gradlew :protocol:test :app:testDebugUnitTest :app:lintDebug :app:assembleRelease --rerun-tasks --console=plain
```
