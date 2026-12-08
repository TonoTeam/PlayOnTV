# PlayOnTV

（中文 | [English](README.md)）

## 介绍

PlayOnTV 是面向 Android TV 的体感游戏与大屏 Web 应用运行载体，原生支持标准 Cemuhook DSU v1001（`udp://0.0.0.0:26760`）、局域网手机 IMU（`47893`/`47894`）以及 VoiceStick Protocol v2 蓝牙 6 轴体感手柄，并在电视端自动转为浏览器标准 W3C 事件（`navigator.getGamepads()`、`deviceorientation`、`devicemotion`）与本机回环 WebSocket 桥（`ws://127.0.0.1:47892`）。

配合 **DSH bot**，无需引入额外网络部署协议，复用标准 ADB 与 `playontv://` Deep Link 即可完成大屏应用与体感游戏的编写、推送、热重载与性能验收闭环。

📖 [协议规范](playontv-skill/PLAYONTV_PROTOCOL.md) · [开发与部署 Skill](playontv-skill/PLAYONTV_SKILL.md) · [安全说明](SECURITY.md) · [贡献指南](CONTRIBUTING.md) · [第三方声明](THIRD_PARTY.md)

## 已实现功能

- **标准 Cemuhook DSU v1001（`udp://0.0.0.0:26760`）**：支持 DSH bot 零配置 UDP 直推与标准 DSU Server 订阅（`playontv://dsu?host=<ip>&port=26760`），强制整包 IEEE CRC32 校验
- **浏览器标准 W3C 自动桥接**：所有位于 `http://127.0.0.1:8788/apps/<app-id>/` 的动态应用自动注入 `/sdk/w3c-bridge.js`，将 DSU 槽位 `0..3` 原生映射为 W3C Standard Gamepad（17 键 + 4 轴）、`deviceorientation` 与 `devicemotion`
- **多源手柄统一融合**：同时汇聚标准 DSU 手柄、局域网手机 IMU（`ws://:47893` / `udp://:47894`）与蓝牙 6 轴体感棒，通过本机回环 `ws://127.0.0.1:47892` 统一输出
- **低配 Android TV 离线兼容**：内置 Chromium 66 离线转译管线（`esbuild`）与共享 Three.js 离线库（`/tv-vendor-three.js`），适配老版本 WebView 与 2GB 内存电视环境
- **DSH bot 即推即玩闭环**：通过 ADB 推包、`playontv://open/<app-id>` 或 `playontv://url?src=https%3A%2F%2F...` 唤起/热重载，并通过 `logcat` 回读 JS 报错与 5 秒 FPS 遥测
- **内置示范体感游戏**：预装 3D 体感网球（`games/tennis/`），开箱即可体验 6 轴挥拍交互

## 架构与目录

| 部分 | 路径 | 说明 |
|---|---|---|
| Android TV 客户端 | [tv-app/app/](tv-app/app/) | PlayOnTV 原生大厅、全屏 WebView 容器、本地回环 HTTP、DSU/手机/BLE 体感接入 |
| 纯 JVM 协议与单测模块 | [tv-app/protocol/](tv-app/protocol/) | 零 Android 依赖的 DSU v1001、Phone IMU、VoiceStick v2 与 RFC 6455 编解码器及 Golden 单测 |
| DSH bot 协议与 Skill | [playontv-skill/](playontv-skill/) | `PLAYONTV_PROTOCOL.md`、`PLAYONTV_SKILL.md` 及 2D/3D 体感 Few-Shot 模板 |
| 内置体感网球游戏 | [games/](games/) | 预装 3D 体感网球（`tennis/`）源码与共享运行时（`shared/`） |
| 局域网手机 IMU 协议 | [docs/phone-imu-protocol.md](docs/phone-imu-protocol.md) | 手机局域网 WebSocket / UDP IMU 协议规范 |
| 构建与质量门禁脚本 | [tv-app/scripts/](tv-app/scripts/) | Chrome 66 离线转译器（`build_tv_bundle.mjs`）与静态门禁（`ci_quality_check.py`） |

## 快速开始

### 环境要求

- **JDK 17**（AGP 8.7.3、Kotlin 2.1.0）
- **Android SDK**（`compileSdk = 35`、`minSdk = 26`，在未入库的 `tv-app/local.properties` 中配置 `sdk.dir`）
- **Node.js 18+**（用于在 `tv-app/scripts/` 安装锁定的 `esbuild`）

### 编译、测试与质检

```sh
# 1. 安装前端转译依赖（esbuild）
npm --prefix tv-app/scripts ci

# 2. 运行静态卫生与结构质量门禁
python3 tv-app/scripts/ci_quality_check.py

# 3. 运行纯 JVM 协议单测、App 单测、Android Lint 与 Debug/Release 构建
cd tv-app
./gradlew :protocol:test :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease --rerun-tasks
```

### 通过 DSH bot / ADB 推送动态应用

```sh
# 推送静态包到电视应用目录（无需 Root）
adb shell mkdir -p /sdcard/Android/data/com.tonoteam.playontv/files/apps/my-game
adb push ./index.html /sdcard/Android/data/com.tonoteam.playontv/files/apps/my-game/index.html

# 直接在 PlayOnTV 中全屏打开或热重载
adb shell am start -a android.intent.action.VIEW -d "playontv://open/my-game"
```

## 致谢与许可证

- 内置示范体感网球游戏（`games/tennis/`、`games/shared/`）及 VoiceStick Protocol v2 兼容性基于开源项目 [78/voicestick-games](https://github.com/78/voicestick-games) 与 [78/voicestick](https://github.com/78/voicestick) 演进与适配，特此致谢。
- 随仓库打包的第三方开源库清单及各自许可证见 [THIRD_PARTY.md](THIRD_PARTY.md)。
- 本项目采用 **MIT License** 开源，详见 [LICENSE](LICENSE)。
