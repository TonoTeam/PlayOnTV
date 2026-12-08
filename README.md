# PlayOnTV

(English | [中文](README_zh.md))

## Introduction

PlayOnTV is an Android TV runtime for motion games and big-screen web apps. It natively receives standard Cemuhook DSU v1001 (`udp://0.0.0.0:26760`), LAN phone IMU (`47893`/`47894`), and VoiceStick Protocol v2 6-axis BLE controllers, exposing them to browser apps via standard W3C APIs (`navigator.getGamepads()`, `deviceorientation`, `devicemotion`) and a loopback WebSocket bridge (`ws://127.0.0.1:47892`).

Paired with **DSH bot**, developers and agents can push, hot-reload, and verify any 2D/3D web app on Android TV over standard ADB without extra deployment protocols.

📖 [Protocol Specification](playontv-skill/PLAYONTV_PROTOCOL.md) · [Agent Skill Guide](playontv-skill/PLAYONTV_SKILL.md) · [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Third-Party Notices](THIRD_PARTY.md)

## Features Implemented

- **Standard Cemuhook DSU v1001 (`udp://0.0.0.0:26760`)**: Supports zero-config direct UDP push from DSH bot as well as standard DSU Server subscriptions (`playontv://dsu?host=<ip>&port=26760`) with full-packet IEEE CRC32 validation
- **Automatic W3C Browser Bridge**: Injects `/sdk/w3c-bridge.js` into dynamic apps served at `http://127.0.0.1:8788/apps/<app-id>/`, mapping DSU slots `0..3` directly to W3C Standard Gamepad (17 buttons + 4 axes), `deviceorientation`, and `devicemotion`
- **Multi-Transport Controller Fusion**: Combines DSU controllers, LAN phone IMU (`ws://:47893` / `udp://:47894`), and 6-axis BLE VoiceStick devices behind a unified loopback motion bridge (`ws://127.0.0.1:47892`)
- **Entry-Level Android TV Compatibility**: Offline Chromium 66 transpilation pipeline (`esbuild`) and shared Three.js bundle (`/tv-vendor-three.js`) for low-RAM TV WebViews
- **DSH bot Deploy & Telemetry Loop**: Push apps via ADB, launch/hot-reload via `playontv://open/<app-id>` or `playontv://url?src=https%3A%2F%2F...`, and inspect JS errors and 5-second FPS metrics via `logcat`
- **Built-in Showcase Game**: Ships with 3D motion Tennis (`games/tennis/`) ready to play out of the box

## Architecture

| Component | Path | Description |
|---|---|---|
| Android TV App | [tv-app/app/](tv-app/app/) | Native TV lobby, fullscreen WebView runtime, loopback HTTP server, DSU/LAN/BLE receivers |
| Pure-JVM Protocol Module | [tv-app/protocol/](tv-app/protocol/) | Zero-Android-dependency DSU v1001, Phone IMU, VoiceStick v2, and RFC 6455 codecs + golden tests |
| DSH bot Protocol & Skill | [playontv-skill/](playontv-skill/) | `PLAYONTV_PROTOCOL.md`, `PLAYONTV_SKILL.md`, and 2D/3D motion few-shot templates |
| Built-in Tennis Game | [games/](games/) | 3D motion Tennis (`tennis/`) source and shared browser motion runtime (`shared/`) |
| Phone IMU Spec | [docs/phone-imu-protocol.md](docs/phone-imu-protocol.md) | LAN WebSocket/UDP Phone IMU wire specification |
| Build & CI Tooling | [tv-app/scripts/](tv-app/scripts/) | Chrome 66 bundler (`build_tv_bundle.mjs`) and static quality gate (`ci_quality_check.py`) |

## Quick Start

### Prerequisites

- **JDK 17** (AGP 8.7.3, Kotlin 2.1.0)
- **Android SDK** (`compileSdk = 35`, `minSdk = 26`; configure `sdk.dir` in gitignored `tv-app/local.properties`)
- **Node.js 18+** (to install pinned `esbuild` in `tv-app/scripts/`)

### Build & Verify

```sh
# 1. Install pinned bundler dependency (esbuild)
npm --prefix tv-app/scripts ci

# 2. Run static hygiene & structural quality gate
python3 tv-app/scripts/ci_quality_check.py

# 3. Run protocol tests, app unit tests, Android Lint, and Debug/Release builds
cd tv-app
./gradlew :protocol:test :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease --rerun-tasks
```

### Deploy a Dynamic App from DSH bot

```sh
# Push app files to TV external app storage (no root required)
adb shell mkdir -p /sdcard/Android/data/com.tonoteam.playontv/files/apps/my-game
adb push ./index.html /sdcard/Android/data/com.tonoteam.playontv/files/apps/my-game/index.html

# Launch or hot-reload directly in PlayOnTV
adb shell am start -a android.intent.action.VIEW -d "playontv://open/my-game"
```

## Credits & License

- The bundled showcase motion game (`games/tennis/`, `games/shared/`) and VoiceStick Protocol v2 interoperability build upon [78/voicestick-games](https://github.com/78/voicestick-games) and [78/voicestick](https://github.com/78/voicestick).
- Third-party libraries and build tools are documented in [THIRD_PARTY.md](THIRD_PARTY.md).
- Released under the **MIT License** — see [LICENSE](LICENSE).
