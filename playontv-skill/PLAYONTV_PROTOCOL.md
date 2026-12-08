# PlayOnTV ↔ DSH bot 对接协议文档（v1）

本文档用于 `DSH bot` 手机端与 **PlayOnTV 电视端（`com.tonoteam.playontv`）** 的直接对接，涵盖两件事：
1. **应用部署 / 唤起 / 调试**（完全复用 `DSH bot` 现有 ADB MCP 工具，零新增网络协议）
2. **体感与手柄传输**（采用行业标准 **Cemuhook DSU v1001 UDP 协议**，电视侧自动转为 W3C 标准网页事件）

> 配套给手机端 Coding Agent 用的Android TV 环境红线与 Few-Shot 模板见同目录：[PLAYONTV_SKILL.md](./PLAYONTV_SKILL.md)、[templates/fewshot-2d-motion/](./templates/fewshot-2d-motion/)、[templates/fewshot-3d-motion/](./templates/fewshot-3d-motion/)。

---

## 一、核心常量速查

| 项目 | 值 |
|---|---|
| 电视端包名 | `com.tonoteam.playontv`（Activity：`com.tonoteam.playontv.MainActivity`，`singleTask`） |
| 动态应用目录 | `/sdcard/Android/data/com.tonoteam.playontv/files/apps/<app-id>/` |
| `<app-id>` 合法格式 | `^[A-Za-z0-9._-]{1,64}$`（不可为 `.` 或 `..`，不可含路径分隔符） |
| 电视端 DSU UDP 监听端口 | **`udp://0.0.0.0:26760`**（标准 Cemuhook DSU v1001） |
| 电视端本地 HTTP（仅回环） | `http://127.0.0.1:8788`（动态应用挂载于 `/apps/<app-id>/`） |
| 电视端内置离线库（网页可用） | `/sdk/w3c-bridge.js`（自动注入）、`/tv-vendor-three.js`（Chrome 66 Three.js）、`/sdk/motion.js`（旧版兼容） |
| Logcat 关键 Tag | `PlayOnTV`、`DsuMotionReceiver`、`LocalGameHTTP`、`PlayOnTVAppStore` |

---

## 二、应用部署、唤起与调试协议（复用 ADB）

### 1. 应用目录与清单 `playontv.json`
每个应用推送为一个独立子目录：
```text
/sdcard/Android/data/com.tonoteam.playontv/files/apps/<app-id>/
├── playontv.json   # 可选；无此文件时，只要存在 index.html 也会自动识别
├── index.html      # 入口文件（或由 playontv.json 的 entry 指定）
└── cover.jpg       # 可选 16:9 封面（支持 cover.jpg / cover.png，缺省自动生成渐变卡片）
```

`playontv.json` 格式：
```json
{
  "id": "turbo-kart-rush",
  "name": "极速卡丁车 3D",
  "entry": "index.html",
  "cover": "cover.jpg",
  "type": "game"
}
```
- `type`：`"game"`（默认）或 `"app"`（大屏大厅右上角显示「自定义」或「应用」角标）。
- 卸载动态应用：直接删除对应目录 `rm -rf /sdcard/Android/data/com.tonoteam.playontv/files/apps/<app-id>`，随后调 `playontv://home` 刷新大厅。

### 2. Deep Link 控制契约（`android_open_uri` / `am start -a android.intent.action.VIEW -d ...`）

| URI | 行为 |
|---|---|
| `playontv://open/<app-id>` | 重新扫描应用目录，并立即在全屏 WebView 打开（或热重载刷新）该应用（自动附带 `?_r=<ts>` 防缓存） |
| `playontv://url?src=<urlEncodedHttpsUrl>` | 直接在电视全屏 WebView 打开受信任的 `https://` 在线网页（如 GitHub Pages）或本机 `http://127.0.0.1:8788` 地址（默认拦截外部明文 `http://`） |
| `playontv://home`（或 `playontv://refresh`） | 回到原生 60 FPS 大厅并刷新动态应用卡片墙 |
| `playontv://dsu?host=<ip>&port=26760` | 让电视主动向指定 IP:Port 的标准 DSU Server 发送 `DSUC 0x100001 / 0x100002` 订阅包（每 1.5s 保活） |

### 3. 调试回读格式（`android_logcat`）
- **JS 运行错误**（`PlayOnTV`）：`[Web ERROR] <message>`
- **自动 5 秒性能遥测**（`PlayOnTV`，动态 `/apps/` 页面自动注入）：
  ```text
  [Perf] fps=59.1 avg_ms=16.9 jank=1 canvas=1600x900 url=http://127.0.0.1:8788/apps/<app-id>/index.html
  ```
- **DSU 接入状态**（`DsuMotionReceiver`）：
  ```text
  Cemuhook DSU UDP receiver listening on udp://0.0.0.0:26760
  DSU controller connected: slot=0 mac=AA:BB:CC:DD:EE:01 ip=192.168.x.x
  ```

---

## 三、体感与手柄传输协议：Cemuhook DSU v1001（UDP `26760`）

PlayOnTV 电视端实现了完整的标准 Cemuhook DSU v1001 解析器，支持**两种接入方式**（`DSH bot` 优先用**模式 A 直推**，最简单且零握手）：

- **模式 A · 零配置直推（推荐给 `DSH bot`）**：手机已知电视 IP 后，直接以 **60 Hz（~16.6ms）** 向 `<tv-ip>:26760` 发送标准 `DSUS` `0x100002` UDP 报文即可，电视收到第一帧即自动建立槽位并激活 W3C 桥接；停止发包超过 **4 秒**自动离线释放。
- **模式 B · 标准 DSU Server 拉流**：手机端按标准 DSU Server 监听 `26760`，并触发 `playontv://dsu?host=<phone-ip>&port=26760`，电视会每 1.5 秒发送标准 `DSUC` 订阅包（兼容 AndroidDSU / GyroDSU / BetterJoy / DS4Windows）。

### 1. 标准 100 字节 `DSUS 0x100002` 报文结构（全部小端序 Little-Endian）

#### (a) 20 字节协议头（Offset `0..19`）
| Offset | 长度 | 类型 | 字段 | 固定值 / 说明 |
|---:|---:|---|---|---|
| `0` | 4 | ASCII | Magic | 固定 `"DSUS"` (`0x44 0x53 0x55 0x53`) |
| `4` | 2 | `uint16` | Protocol Version | 固定 `1001` (`0xE9 0x03`) |
| `6` | 2 | `uint16` | Packet Length | 不含前 16B 头部的长度；100B 完整包填 `84` (`4 + 80`) |
| `8` | 4 | `uint32` | CRC32 | 整包（100B）的 **标准 IEEE CRC32**（计算时将 `8..11` 四字节置 `0`） |
| `12` | 4 | `uint32` | Server ID | 手机端随机生成的会话 ID |
| `16` | 4 | `uint32` | Message Type | 固定 `0x100002`（Controller Data） |

#### (b) 80 字节手柄与体感载荷（Offset `20..99`，以下标注整包绝对偏移）
| 绝对偏移 | 长度 | 类型 | 字段 | 说明 |
|---:|---:|---|---|---|
| `20` | 1 | `uint8` | Slot | 玩家槽位 `0..3`（对应 W3C `getGamepads()[0..3]`） |
| `21` | 1 | `uint8` | Slot State | `2` = 已连接（`0` = 未连接） |
| `22` | 1 | `uint8` | Device Model | `2` = Full Gyro |
| `23` | 1 | `uint8` | Connection Type | `2` = 无线（Wi-Fi / BLE） |
| `24` | 6 | `bytes` | MAC Address | 6 字节设备标识（同槽位建议固定，电视据此生成稳定设备 UUID） |
| `30` | 1 | `uint8` | Battery | `0x01`=10%, `0x02`=25%, `0x03`=50%, `0x04`=75%, `0x05`=100% |
| `31` | 1 | `uint8` | Connected | `1` = 激活 |
| `32` | 4 | `uint32` | Packet Number | 递增包序号 `0, 1, 2, ...` |
| `36` | 1 | `uint8` | Buttons 1 (`b16`) | 位掩码：`0x80`=Left, `0x40`=Down, `0x20`=Right, `0x10`=Up, `0x08`=Options/Start, `0x04`=R3, `0x02`=L3, `0x01`=Share/Select |
| `37` | 1 | `uint8` | Buttons 2 (`b17`) | 位掩码：`0x80`=Y/△, `0x40`=B/○, `0x20`=A/✕, `0x10`=X/□, `0x08`=R1, `0x04`=L1, `0x02`=R2数字, `0x01`=L2数字 |
| `38` | 1 | `uint8` | Home Button (`b18`) | `0`=未按，`1`=按下 |
| `39` | 1 | `uint8` | Touch Button (`b19`) | `0` 或 `1` |
| `40` | 1 | `uint8` | Left Stick X | `0`=最左，`128`=居中，`255`=最右 |
| `41` | 1 | `uint8` | Left Stick Y | `0`=最下，`128`=居中，`255`=最上（电视端自动翻转映射到 W3C Y 轴） |
| `42` | 1 | `uint8` | Right Stick X | `0`..`255`（`128` 居中） |
| `43` | 1 | `uint8` | Right Stick Y | `0`..`255`（`128` 居中） |
| `44..53` | 10 | `bytes` | 模拟键占位 | 填 `0` 即可 |
| `54` | 1 | `uint8` | R2 Analog | 右扳机模拟量 `0..255`（优先于 `b17 & 0x02`） |
| `55` | 1 | `uint8` | L2 Analog | 左扳机模拟量 `0..255`（优先于 `b17 & 0x01`） |
| `56..67` | 12 | `bytes` | Touchpad 占位 | 填 `0` 即可 |
| `68` | 8 | `uint64` | Motion Timestamp | 传感器时间戳（**微秒 μs**，单调递增，用于姿态融合计算 `dt`） |
| `76` | 4 | `float32` | Accel X | X 轴加速度，单位 **`g`**（`1g ≈ 9.80665 m/s²`） |
| `80` | 4 | `float32` | Accel Y | Y 轴加速度，单位 **`g`** |
| `84` | 4 | `float32` | Accel Z | Z 轴加速度，单位 **`g`**（平放静止时约 `+1.0`） |
| `88` | 4 | `float32` | Gyro Pitch (X) | 俯仰角速度，单位 **`deg/s`** |
| `92` | 4 | `float32` | Gyro Yaw (Y) | 偏航角速度，单位 **`deg/s`** |
| `96` | 4 | `float32` | Gyro Roll (Z) | 横滚角速度，单位 **`deg/s`** |

### 2. 单位换算提醒（iOS CoreMotion / Android SensorManager）
- **iOS (`CMDeviceMotion`)**：
  - `gravity + userAcceleration` 单位本身就是 `g`（直接填 `76..84`）；
  - `rotationRate` 单位是 `rad/s`，**乘以 `180 / π` (`57.29578`)** 转成 `deg/s` 再填 `88..96`。
- **Android (`Sensor.TYPE_ACCELEROMETER` / `TYPE_GYROSCOPE`)**：
  - 加速度单位是 `m/s²`，**除以 `9.80665`** 转成 `g`；
  - 陀螺仪单位是 `rad/s`，**乘以 `57.29578`** 转成 `deg/s`。

### 3. 最小构包参考（100 字节小端序 + IEEE CRC32，发往 `UDP <tv-ip>:26760`）

```python
# 核心构包逻辑（100 字节小端序）
buf = bytearray(100)
buf[0:4] = b'DSUS'
struct.pack_into('<HHI', buf, 4, 1001, 84, 0)       # version=1001, len=84, crc=0
struct.pack_into('<II',  buf, 12, server_id, 0x100002)
buf[20] = slot; buf[21] = 2; buf[22] = 2; buf[23] = 2
buf[24:30] = mac_6bytes
buf[30] = 0x05; buf[31] = 1
struct.pack_into('<I', buf, 32, packet_no)
buf[36] = b16; buf[37] = b17; buf[38] = home_btn
buf[40:44] = bytes([lx, ly, rx, ry])                # 128 = 居中
buf[54] = r2_analog; buf[55] = l2_analog
struct.pack_into('<Q', buf, 68, timestamp_us)
struct.pack_into('<ffffff', buf, 76, ax_g, ay_g, az_g, gx_dps, gy_dps, gz_dps)
struct.pack_into('<I', buf, 8, zlib.crc32(buf) & 0xFFFFFFFF)
udp_socket.sendto(buf, (tv_ip, 26760))
```

---

## 四、电视网页侧自动暴露的 W3C 标准映射（给 Agent 写游戏参考）

所有推入 `/apps/<app-id>/` 的 HTML 页面，PlayOnTV 都会自动在 `</head>` 前注入 `/sdk/w3c-bridge.js`，网页**无需引入任何私有脚本**即可直接使用：

### 1. W3C Standard Gamepad API（`navigator.getGamepads()`）
| `pad.buttons[i]` | 对应 DSU 按钮 | `pad.axes[i]` | 对应摇杆轴 |
|---:|---|---:|---|
| `0` | A / Cross（`b17 & 0x20`） | `0` | Left Stick X（`-1` 左 ~ `+1` 右） |
| `1` | B / Circle（`b17 & 0x40`） | `1` | Left Stick Y（`-1` 上 ~ `+1` 下） |
| `2` | X / Square（`b17 & 0x10`） | `2` | Right Stick X（`-1` 左 ~ `+1` 右） |
| `3` | Y / Triangle（`b17 & 0x80`） | `3` | Right Stick Y（`-1` 上 ~ `+1` 下） |
| `4` / `5` | L1 / R1 | | |
| `6` / `7` | L2 / R2（支持 `0.0..1.0` 模拟量） | | |
| `8` / `9` | Share(Minus) / Options(Plus) | | |
| `10` / `11` | L3 / R3 | | |
| `12` / `13` / `14` / `15` | D-Pad Up / Down / Left / Right | | |
| `16` | Home / PS | | |

### 2. W3C `deviceorientation` 与 `devicemotion`（Slot 0 主手柄）
- `window.addEventListener('deviceorientation', e => ...)`：
  - `e.alpha`（Yaw `0..360°`）、`e.beta`（Pitch `-180..180°`）、`e.gamma`（Roll `-90..90°`，电视端已做互补滤波去漂移）
- `window.addEventListener('devicemotion', e => ...)`：
  - `e.accelerationIncludingGravity`：`{ x, y, z }`（单位 `m/s²`）
  - `e.rotationRate`：`{ alpha: yaw_dps, beta: pitch_dps, gamma: roll_dps }`（单位 `deg/s`）

### 3. 兼容内置预装游戏（网球）
`DsuMotionReceiver` 同时会自动把 6 轴 IMU 与 `A/B` 键转成 `primary/secondary` 喂给旧版 `MotionWebSocketServer (47892)`，因此手机按上述 DSU 协议发包，**既能玩新推的任意 W3C 网页游戏，也能直接玩内置的体感网球**。
