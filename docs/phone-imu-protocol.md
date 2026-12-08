# PlayOnTV 外部手机 IMU 体感接入协议规范
# PlayOnTV External Phone IMU Protocol Specification (v1)

> **版本 / Version**: Protocol v1 (`0x02 / 0x21`)  
> **适用对象 / Audience**: 任意外部移动端 App（iOS / Android / Flutter / React Native / Unity 等）开发者  
> **服务端 / Receiver**: PlayOnTV（Android TV 端 `PhoneImuReceiver`，监听 `0.0.0.0`）

---

## 1. 概述 / Overview

PlayOnTV 作为局域网（LAN）体感接收端，允许**任意外部手机 App** 通过 **WebSocket** 或 **UDP** 发送重力/加速度计（Gravity / Accelerometer）、陀螺仪（Gyroscope）以及虚拟按键事件，将手机直接作为 6 轴体感手柄接入 PlayOnTV 内的所有体感游戏（如单人/双人网球、钓鱼、拳击等）。

接入后，外部手机与原生 BLE VoiceStick StickS3 享受完全统一的设备管理能力：
- 自动出现在 PlayOnTV 首页与游戏设备列表（`roster`）中
- 支持自动/手动角色分配（`racket`、`leftHand`、`rightHand`）
- 支持 **挥拍加入（Swing-to-Join）**（陀螺仪合角速度峰值 $\ge 220^\circ/\text{s}$）
- 支持 **单手机**、**双手机**、以及 **1 个 StickS3 + 1 部手机** 混合联机

> PlayOnTV receives 6-axis IMU (gravity/accelerometer + gyroscope) and virtual button events from any external mobile app over LAN via WebSocket or UDP, normalizing them into the same internal 36-byte `MotionWire` stream used by hardware StickS3 controllers.

---

## 2. 局域网接入端点 / LAN Receiver Endpoints

PlayOnTV 启动后会在所有网卡（`0.0.0.0`）上同时开启以下两个端口，并在 TV 首页展示本机局域网 IP（如 `ws://<tv-ip>:47893 · udp://:47894`）：

| 协议 / Transport | 地址 / Endpoint | 支持载荷 / Supported Payloads | 推荐场景 / Recommended Use |
| :--- | :--- | :--- | :--- |
| **WebSocket (RFC 6455)** | `ws://<TV_LAN_IP>:47893` | JSON 文本帧 + 40B 二进制帧 | 快速接入、需要握手/角色推送（`welcome`/`role`）、可靠按键事件、心跳测延迟（`ping`/`pong`） |
| **UDP** | `udp://<TV_LAN_IP>:47894` | 40B 二进制数据报 + UTF-8 JSON 数据报 | 超低延迟 100 Hz 高频流传输、无连接即发即注册 |

### 推荐连接模式 / Recommended Topologies

1. **纯 WebSocket 模式（最简接入）**：仅连接 `ws://<TV_LAN_IP>:47893`，先发 `hello`，随后以 100 Hz 发送 40 字节 Binary 帧（或 JSON `imu` 帧）及 JSON `button` 事件。
2. **纯 UDP 模式（最轻量）**：直接向 `<TV_LAN_IP>:47894` 发送 40 字节 Binary 帧（或 JSON `imu` 帧）。服务端收到首个合法数据包后自动注册设备，按键状态可直接随 Binary 帧的 `buttons_mask` 字段内联携带，或单独发送 JSON `button` 数据报。
3. **WS + UDP 混合模式（生产推荐）**：用 WebSocket 完成 `hello` 握手、接收 `role` 角色推送与可靠 `button` 事件；同时携带**相同的 `deviceId`** 通过 UDP `47894` 以 100 Hz 发送 40 字节 Binary IMU 帧，兼顾双向控制可靠性与最低运动延迟。

---

## 3. 设备身份与握手 / Device Identity & Handshake (WebSocket)

### 3.1 客户端握手：`hello` (Client → Server)

建立 WebSocket 连接后，外部 App 应首先发送一条 JSON 文本消息：

```json
{
  "type": "hello",
  "protocol": 1,
  "deviceId": "550E8400-E29B-41D4-A716-446655440000",
  "name": "Phone-1P",
  "sampleRateHz": 100,
  "axes": "phone_portrait"
}
```

| 字段 / Field | 类型 / Type | 必填 / Required | 默认值 / Default | 说明 / Description |
| :--- | :--- | :---: | :--- | :--- |
| `type` | `string` | 是 | — | 固定为 `"hello"` |
| `protocol` | `integer` | 是 | `1` | 协议版本号，当前固定为 `1` |
| `deviceId` | `string` | 否 | 服务端派生 | 标准 RFC 4122 UUID 字符串（输入不区分大小写，服务端统一规范为大写）。若省略或为空，服务端根据 `name` + 客户端 IP 确定性派生 UUID。**双手机联机时每台手机必须提供唯一 `deviceId`**。 |
| `name` | `string` | 否 | `"Phone"` | 显示在 PlayOnTV 首页控制器列表中的设备名称（如 `"iPhone-1P"`、`"Pixel-2P"`）。 |
| `sampleRateHz` | `integer` | 否 | `100` | 客户端目标发送频率（Hz），推荐 `100`（最低建议 `50`，最高建议 `200`）。 |
| `axes` | `string` | 否 | `"phone_portrait"` | 默认坐标系约定：`"phone_portrait"`（竖屏手机坐标系，服务端自动映射至 StickS3 板载坐标系）或 `"sticks3_board"`（客户端已完成映射，服务端直通）。详见第 6 节。 |

### 3.2 服务端欢迎响应：`welcome` (Server → Client)

服务端收到 `hello` 后立即回复：

```json
{
  "type": "welcome",
  "protocol": 1,
  "deviceId": "550E8400-E29B-41D4-A716-446655440000",
  "assignedRole": null,
  "sampleRateHz": 100,
  "udpPort": 47894
}
```

| 字段 / Field | 类型 / Type | 说明 / Description |
| :--- | :--- | :--- |
| `type` | `string` | 固定为 `"welcome"` |
| `protocol` | `integer` | 服务端协商协议版本（`1`） |
| `deviceId` | `string` | 服务端确认的规范大写 RFC 4122 UUID（若客户端未提供 `deviceId`，请保存此值用于后续 UDP 帧） |
| `assignedRole` | `string \| null` | 当前已分配角色：`null`、`"racket"`、`"leftHand"` 或 `"rightHand"` |
| `sampleRateHz` | `integer` | 服务端建议采样率（`100`） |
| `udpPort` | `integer` | 服务端 UDP 接收端口（`47894`） |

### 3.3 角色变更推送：`role` (Server → Client)

每当 PlayOnTV 将该手机分配给游戏角色或释放角色时，服务端会通过 WebSocket 主动推送：

```json
{
  "type": "role",
  "role": "racket",
  "label": "Racket"
}
```

| `role` 取值 | 对应 `label` | 含义 / Meaning |
| :--- | :--- | :--- |
| `"racket"` | `"Racket"` | 单人主球拍 / 主手柄（1P） |
| `"leftHand"` | `"Left Hand"` | 左手 / 1P 角色（双人或双手模式） |
| `"rightHand"` | `"Right Hand"` | 右手 / 2P 角色（双人或双手模式） |
| `null` | `"TV Ready"` | 未分配游戏角色（已连接待命） |

---

## 4. IMU 数据帧格式 / IMU Data Formats

PlayOnTV 同时支持 **Format A（40 字节紧凑二进制帧）** 与 **Format B（灵活 JSON 帧）**，且两种格式均可在 **WebSocket** 与 **UDP** 上直接发送。

### 4.1 Format A — 紧凑二进制帧（40 字节，小端序 / Little-Endian）

适用于 **WebSocket Binary Frame** 与 **UDP Datagram**。推荐 100 Hz 实时流使用此格式（每包仅 40 字节，100 Hz 带宽仅 4 KB/s）。

| 偏移 / Offset | 长度 / Size | 类型 / Type | 字节序 / Endian | 字段名 / Field | 说明 / Description |
| :---: | :---: | :--- | :---: | :--- | :--- |
| `0` | `1` | `uint8` | — | `magic` | 固定 `0x02`（协议魔数/版本） |
| `1` | `1` | `uint8` | — | `type` | 固定 `0x21`（Phone 6-axis IMU 帧类型） |
| `2..3` | `2` | `uint16` | LE | `seq` | 递增包序号（`0..65535` 回绕） |
| `4..7` | `4` | `uint32` | LE | `timestamp_ms` | 单调递增毫秒时间戳（`0..2³²-1` 回绕，**禁止使用 Unix 墙钟毫秒**，详见第 8.3 节） |
| `8..9` | `2` | `int16` | LE | `ax` | X 轴加速度，定点数：`round(accel_x_g * 8192)`，饱和裁剪至 `[-32768, 32767]`（量程 `±4.0g`） |
| `10..11` | `2` | `int16` | LE | `ay` | Y 轴加速度，定点数：`round(accel_y_g * 8192)` |
| `12..13` | `2` | `int16` | LE | `az` | Z 轴加速度，定点数：`round(accel_z_g * 8192)` |
| `14..15` | `2` | `int16` | LE | `gx` | X 轴角速度，定点数：`round(gyro_x_dps * 16.384)`，饱和裁剪至 `[-32768, 32767]`（量程 `±2000°/s`） |
| `16..17` | `2` | `int16` | LE | `gy` | Y 轴角速度，定点数：`round(gyro_y_dps * 16.384)` |
| `18..19` | `2` | `int16` | LE | `gz` | Z 轴角速度，定点数：`round(gyro_z_dps * 16.384)` |
| `20` | `1` | `uint8` | — | `flags` | 标志位掩码（见下表） |
| `21` | `1` | `uint8` | — | `buttons_mask` | 内联按键状态掩码（见下表，方便纯 UDP 携带按键） |
| `22..23` | `2` | `uint16` | LE | `reserved` | 保留字段，固定填 `0x0000` |
| `24..39` | `16` | `byte[16]` | **BE** | `device_uuid` | RFC 4122 16 字节原始 UUID（大端序，即标准十六进制字符串顺序） |

#### `flags`（Offset 20）位定义

| Bit | 掩码 / Mask | 含义 / Meaning |
| :---: | :---: | :--- |
| `bit 0` | `0x01` | 坐标系标志：`0` = `phone_portrait`（默认，由 PlayOnTV 自动转换）；`1` = `sticks3_board`（已转换，直通） |
| `bit 1` | `0x02` | 加速度语义：`0` = 总加速度（`gravity + linearAccel`，推荐）；`1` = 纯重力向量（仅 gravity，不含线性加速度） |
| `bits 2..7` | `0xFC` | 保留，置 `0` |

> **提示 / Note**: 若发送端只有分开的 `gravity` 与 `linearAccel`，在 Format A 中应填入 `accel = gravity + linearAccel`（`bit1 = 0`）；若仅有 `gravity` 传感器，可直接填入 `gravity` 并置 `bit1 = 1`；或者直接使用 Format B（JSON）分别传入。

#### `buttons_mask`（Offset 21）位定义

| Bit | 掩码 / Mask | 按键 / Button | 边沿检测行为 / Edge Detection |
| :---: | :---: | :--- | :--- |
| `bit 0` | `0x01` | `primary` | `0 → 1` 触发 `action: "down"`，`1 → 0` 触发 `action: "up"` |
| `bit 1` | `0x02` | `secondary` | `0 → 1` 触发 `action: "down"`，`1 → 0` 触发 `action: "up"` |
| `bits 2..7` | `0xFC` | 保留，置 `0` | — |

#### 二进制帧结构图 / Binary Wire Layout (40 bytes)

```text
 0      1      2      3      4      5      6      7
+------+------+-------------+---------------------------+
| 0x02 | 0x21 |  seq (u16)  |    timestamp_ms (u32)     |
+------+------+-------------+---------------------------+
 8      9     10     11     12     13     14     15
+-------------+-------------+-------------+-------------+
|  ax (i16)   |  ay (i16)   |  az (i16)   |  gx (i16)   |
+-------------+-------------+-------------+-------------+
16     17     18     19     20     21     22     23
+-------------+-------------+------+------+-------------+
|  gy (i16)   |  gz (i16)   |flags | btns | reserved=0  |
+-------------+-------------+------+------+-------------+
24                                                     39
+-------------------------------------------------------+
|          device_uuid (16 bytes, RFC 4122 BE)          |
+-------------------------------------------------------+
```

> **内部转发说明 / Internal Relay**: PlayOnTV 接收到 Format A 或 Format B 后，会完成单位换算与坐标系归一化，并打包为标准的 36 字节 `MotionWire` 帧（头部 `0x01 0x11`，缩放 `8192 LSB/g` 与 `16.384 LSB/dps`，UUID 位于偏移 `20..35`），通过本机 `ws://127.0.0.1:47892` 实时推送给 WebView 内的游戏。

---

### 4.2 Format B — JSON IMU 帧（UTF-8 文本）

适用于 **WebSocket Text Frame** 与 **UDP UTF-8 Datagram**。字段灵活，无需手动换算单位或打包二进制，适合快速原型与跨平台脚本接入。

```json
{
  "type": "imu",
  "deviceId": "550E8400-E29B-41D4-A716-446655440000",
  "name": "iPhone-1P",
  "seq": 123,
  "ts_ms": 456789,
  "axes": "phone_portrait",
  "accel": [0.02, 0.98, 0.12],
  "gravity": [0.01, 0.99, 0.10],
  "linearAccel": [0.01, -0.01, 0.02],
  "gyro": [12.5, -4.2, 180.0],
  "units": {
    "accel": "g",
    "gyro": "dps"
  }
}
```

| 字段 / Field | 类型 / Type | 必填 / Required | 默认值 / Default | 说明 / Description |
| :--- | :--- | :---: | :--- | :--- |
| `type` | `string` | 是 | — | 固定为 `"imu"` |
| `deviceId` | `string` | 条件必填 | WS 继承 `hello` | RFC 4122 UUID。WebSocket 握手后可省略；**UDP 强烈建议每包携带**（省略则按 `name` + 来源 IP 派生）。 |
| `name` | `string` | 否 | `"Phone"` | 设备显示名称（UDP 首次自动注册时用于 UI 展示）。 |
| `seq` | `integer` | 否 | 服务端自增 | 包序号（`0..65535`）。 |
| `ts_ms` | `integer` | 推荐 | 服务端接收时刻 | 单调递增毫秒时间戳（建议由发送端传感器采样时间戳提供，避免网络抖动影响姿态积分）。 |
| `axes` | `string` | 否 | 会话默认 / `"phone_portrait"` | `"phone_portrait"` 或 `"sticks3_board"`。 |
| `accel` | `number[3]` | 二选一* | — | 总加速度 `[ax, ay, az]`（含重力）。 |
| `gravity` | `number[3]` | 二选一* | — | 重力分量 `[gx, gy, gz]`。 |
| `linearAccel` | `number[3]` | 否 | `[0, 0, 0]` | 线性加速度 `[lx, ly, lz]`，仅当未提供 `accel` 且提供了 `gravity` 时参与合成。 |
| `gyro` | `number[3]` | 推荐 | `[0, 0, 0]` | 三轴角速度 `[wx, wy, wz]`。缺少陀螺仪将无法精准追踪快速挥拍与 Swing-to-Join。 |
| `units` | `object` | 否 | `{"accel":"g","gyro":"dps"}` | 单位声明对象（见下表）。 |

#### 加速度输入组合规则 / Flexible Acceleration Resolution

服务端按以下优先级解析三轴加速度：
1. 若存在有效 3 元数组 `accel` → 直接采用 `accel`（忽略 `gravity` / `linearAccel`）。
2. 否则若存在有效 3 元数组 `gravity`：
   - 若同时存在 `linearAccel` → 合成总加速度 `accel = [gravity[i] + linearAccel[i]]`；
   - 若未提供 `linearAccel` → 直接使用纯 `gravity` 向量。
3. 若 `accel` 与 `gravity` 均缺失或非法 → 该帧被丢弃。

#### `units` 单位换算规则 / Unit Normalization

| 字段 / Key | 允许值 / Allowed Values | 默认值 / Default | 服务端换算公式 / Server Conversion |
| :--- | :--- | :---: | :--- |
| `units.accel` | `"g"` \| `"m/s2"` | `"g"` | `"m/s2"` → 除以 `9.80665` 转为 `g`（同时作用于 `accel`、`gravity`、`linearAccel`） |
| `units.gyro` | `"dps"` \| `"rad/s"` | `"dps"` | `"rad/s"` → 乘以 `57.2957795`（$180/\pi$）转为 `deg/s` |

---

## 5. 虚拟按键与心跳保活 / Virtual Buttons & Keepalive

### 5.1 虚拟按键消息：`button` (Client → Server，支持 WS 与 UDP)

```json
{
  "type": "button",
  "deviceId": "550E8400-E29B-41D4-A716-446655440000",
  "button": "primary",
  "action": "down",
  "ts_ms": 456790
}
```

| 字段 / Field | 类型 / Type | 必填 / Required | 说明 / Description |
| :--- | :--- | :---: | :--- |
| `type` | `string` | 是 | 固定为 `"button"` |
| `deviceId` | `string` | 条件必填 | RFC 4122 UUID（WS 握手后可省略；UDP 必须携带） |
| `button` | `string` | 是 | `"primary"`（主按键：确认/发球/回正视角等）或 `"secondary"`（副按键：返回/辅助功能） |
| `action` | `string` | 是 | `"down"`（按下）或 `"up"`（松开） |
| `ts_ms` | `integer` | 否 | 单调毫秒时间戳（省略则由服务端填充） |

### 5.2 心跳与往返延迟：`ping` / `pong` (WebSocket)

客户端可定期发送 `ping` 以维持连接活跃（防止 5 秒无数据掉线）并测量局域网 RTT：

**Client → Server:**
```json
{"type": "ping", "clientTime": 12345}
```

**Server → Client:**
```json
{"type": "pong", "clientTime": 12345, "serverTime": 1733300000123}
```

---

## 6. 坐标系映射规范 / Coordinate Axis Mapping (`phone_portrait` → `sticks3_board` → `racket`)

这是保证「把手机竖着当球拍握持，挥拍/倾斜/正反手方向与原生 StickS3 完全一致」的核心约定。

### 6.1 握持姿态与三套坐标系定义

**标准握持姿态（Upright Portrait）**：手机竖直握持，充电口朝下，听筒/顶部朝上，**屏幕朝向玩家自己**。

```text
         +Y (顶部 / Top)
            ▲
            │   +Z (垂直屏幕朝向玩家 / Out of screen toward user)
            │  ╱
      ┌─────┼─╱───┐
      │     ●─────┼──▶ +X (手机右侧 / Right)
      │  Screen   │
      │ (向玩家)   │
      │  [USB-C]  │
      └───────────┘
```

| 坐标系 / Frame | 轴向定义（竖持、屏幕朝向玩家） | 静止竖持时加速度读数（`g`） | 陀螺仪正向规则 |
| :--- | :--- | :--- | :--- |
| **`phone_portrait`**（协议输入默认） | `+X` 右，`+Y` 上，`+Z` 垂直屏幕朝向玩家 | `(0, +1.0, 0)` | 右手定则绕 `+X, +Y, +Z` |
| **`sticks3_board`**（StickS3 板载帧 / `MotionWire`） | `+X` 下，`+Y` 右，`+Z` 朝向玩家 | `(-1.0, 0, 0)` | 右手定则绕板载 `+X, +Y, +Z` |
| **`racket`**（游戏内 `tennis/src/imu.js` 球拍局部系） | `+X` 右，`+Y` 上（`refGravity`），`+Z` 朝向玩家 | `(0, +1.0, 0)` | 右手定则绕 `+X, +Y, +Z` |

### 6.2 精确变换公式（已对照 `tennis/src/imu.js` 验证）

1. **PlayOnTV 服务端变换（`phone_portrait` → `sticks3_board`）**：
   $$\begin{bmatrix} x_{\text{board}} \\ y_{\text{board}} \\ z_{\text{board}} \end{bmatrix} = \begin{bmatrix} -y_{\text{phone}} \\ +x_{\text{phone}} \\ +z_{\text{phone}} \end{bmatrix}$$
   该变换同时应用于加速度向量 `accel` 与角速度向量 `gyro`（是一个行列式 $\det = +1$ 的严格右手系绕 $+Z$ 旋转 $+90^\circ$ 变换）：
   - `board.accel = [-ay, ax, az]`
   - `board.gyro  = [-gy, gx, gz]`

2. **游戏端变换（`tennis/src/imu.js` 中的 `boardToRacket(v)`）**：
   ```js
   function boardToRacket(v) {
     return new THREE.Vector3(v[1], -v[0], v[2]);
   }
   ```
   代入上式得到合成变换：
   $$\text{boardToRacket}(\text{phoneToBoard}(p)) = (p_x,\ -(-p_y),\ p_z) = (p_x,\ p_y,\ p_z)$$
   **完全恒等映射！** 验证结果：
   - **竖直静止**：`phone = (0, +1, 0)` → `board = (-1, 0, 0)` → `racket = (0, +1, 0)`（精准对齐 `refGravity = (0, 1, 0)`）。
   - **向右倾斜（Roll）**：屏幕顶部偏向右侧 → `phone_accel = (-sinθ, +cosθ, 0)` → `racket` 向右倾相同角度 `θ`。
   - **前倾/后仰（Pitch）**：屏幕顶部朝前/朝后倾 → `racket` 前倾/后仰完全一致。
   - **正手/反手挥拍（`QuickSwingDetector`）**：游戏中判断 `side = gz_board >= 0 ? 'forehand' : 'backhand'`，且 `speed = hypot(gy_board, gz_board)`。由于 `gz_board = gz_phone`、`gy_board = gx_phone`，竖持手机从右向左扫过身体（绕 `+Z` 逆时针旋转，`gz_phone > 0`）即判定为 **正手（Forehand）**，反之为 **反手（Backhand）**。

> 若外部 App 希望自己完成坐标变换，可将 `axes` 设为 `"sticks3_board"`（或在 Binary 帧将 `flags` 的 `bit 0` 置 `1`），此时服务端不做任何轴映射，直接透传。

### 6.3 iOS 与 Android 传感器符号与单位差异（必读 / CRITICAL）

| 平台与 API / Platform & API | 静止竖持重力读数 | 单位 / Units | 转换为 `phone_portrait` 协议标准的方法 |
| :--- | :--- | :--- | :--- |
| **Android `SensorManager`**<br>`TYPE_ACCELEROMETER` / `TYPE_GRAVITY` | `(0, +9.80665, 0)` | `m/s²` | 符号**完全一致**！JSON 直接传原值并声明 `"units":{"accel":"m/s2","gyro":"rad/s"}`；Binary 帧除以 `9.80665` 得 `g`。 |
| **Android `SensorManager`**<br>`TYPE_LINEAR_ACCELERATION` | `(0, 0, 0)`（向上甩为 `+Y`） | `m/s²` | 符号**一致**，`accel = gravity + linearAccel`。 |
| **Android `SensorManager`**<br>`TYPE_GYROSCOPE` | `(0, 0, 0)` | `rad/s` | 符号**一致**；JSON 声明 `"gyro":"rad/s"`，Binary 帧乘 `57.2957795` 得 `dps`。 |
| **iOS `CoreMotion`**<br>`CMDeviceMotion.gravity` & `userAcceleration`（或 `CMAccelerometerData.acceleration`） | **`(0, -1.0, 0)`（符号相反！）** | `g` | **必须三轴取反！**<br>`accel = [-(g.x + u.x), -(g.y + u.y), -(g.z + u.z)]`<br>或分别发送 `gravity = [-g.x, -g.y, -g.z]`、`linearAccel = [-u.x, -u.y, -u.z]`。 |
| **iOS `CoreMotion`**<br>`CMDeviceMotion.rotationRate` / `CMGyroData` | `(0, 0, 0)` | `rad/s` | **不要取反！** 与 Android 陀螺仪同为右手定则。JSON 声明 `"gyro":"rad/s"`，Binary 帧乘 `180 / .pi` 得 `dps`。 |

> **自检口诀 / Sanity Check**：将手机竖直立在桌面上、屏幕面向自己，发送给 PlayOnTV 的 `phone_portrait` 加速度读数必须是 **`[0, +1.0, 0]`（g）** 或 **`[0, +9.81, 0]`（m/s²）**；若看到 `y ≈ -1.0`，说明忘记对 iOS CoreMotion 加速度取反！

---

## 7. 客户端接入代码示例 / Client Implementation Examples

### 7.1 iOS (Swift) — `CMMotionManager` + WebSocket & UDP 100 Hz

以下示例演示如何使用 `CMMotionManager` 以 100 Hz 采集 6 轴数据（含 iOS 重力/线性加速度符号取反修正），通过 WebSocket 完成 `hello` 握手与虚拟按键发送，并通过 UDP 发送 40 字节 Binary IMU 帧（也可改为直接发给 WebSocket）：

```swift
import CoreMotion
import Foundation
import Network

final class PlayOnTVPhoneSender {
    private let motion = CMMotionManager()
    private let queue = OperationQueue()
    private let deviceUUID: UUID
    private let deviceName: String

    private var wsTask: URLSessionWebSocketTask?
    private var udpConn: NWConnection?
    private var seq: UInt16 = 0
    private var buttonsMask: UInt8 = 0

    init(name: String = "iPhone-1P", deviceUUID: UUID = UUID()) {
        self.deviceName = name
        self.deviceUUID = deviceUUID
        self.queue.maxConcurrentOperationCount = 1
    }

    func start(tvHost: String, wsPort: Int = 47893, udpPort: UInt16 = 47894) {
        // 1. Connect WebSocket for handshake, role updates, and reliable buttons
        let url = URL(string: "ws://\(tvHost):\(wsPort)")!
        let ws = URLSession(configuration: .default).webSocketTask(with: url)
        self.wsTask = ws
        ws.resume()
        sendHello()
        receiveLoop()

        // 2. Open UDP connection for ultra-low-latency 100 Hz binary frames
        let udp = NWConnection(
            host: NWEndpoint.Host(tvHost),
            port: NWEndpoint.Port(rawValue: udpPort)!,
            using: .udp
        )
        self.udpConn = udp
        udp.start(queue: .global(qos: .userInteractive))

        // 3. Start 100 Hz CoreMotion DeviceMotion (gravity + userAcceleration + rotationRate)
        guard motion.isDeviceMotionAvailable else { return }
        motion.deviceMotionUpdateInterval = 0.01 // 100 Hz
        motion.startDeviceMotionUpdates(to: queue) { [weak self] data, _ in
            guard let self, let m = data else { return }

            // CRITICAL: iOS CoreMotion gravity & userAcceleration are inverted vs phone_portrait (+1g up).
            // Total proper acceleration in g:
            let ax = -(m.gravity.x + m.userAcceleration.x)
            let ay = -(m.gravity.y + m.userAcceleration.y)
            let az = -(m.gravity.z + m.userAcceleration.z)

            // Gyroscope: same right-hand rule as Android; convert rad/s -> deg/s (DO NOT negate).
            let rad2deg = 180.0 / Double.pi
            let gx = m.rotationRate.x * rad2deg
            let gy = m.rotationRate.y * rad2deg
            let gz = m.rotationRate.z * rad2deg

            // Monotonic timestamp in ms (wrapping uint32)
            let tsMs = UInt32(truncatingIfNeeded: Int64(m.timestamp * 1000.0))
            let packet = self.packBinaryFrame(
                seq: self.seq,
                tsMs: tsMs,
                ax: ax, ay: ay, az: az,
                gx: gx, gy: gy, gz: gz,
                flags: 0x00, // phone_portrait + total accel
                buttonsMask: self.buttonsMask
            )
            self.seq &+= 1
            self.udpConn?.send(content: packet, completion: .idempotent)
        }
    }

    func sendButton(_ button: String, action: String) {
        if button == "primary" {
            buttonsMask = action == "down" ? (buttonsMask | 0x01) : (buttonsMask & ~0x01)
        } else if button == "secondary" {
            buttonsMask = action == "down" ? (buttonsMask | 0x02) : (buttonsMask & ~0x02)
        }
        let payload: [String: Any] = [
            "type": "button",
            "deviceId": deviceUUID.uuidString,
            "button": button,
            "action": action,
            "ts_ms": UInt32(truncatingIfNeeded: Int64(ProcessInfo.processInfo.systemUptime * 1000.0))
        ]
        sendJSON(payload)
    }

    func stop() {
        motion.stopDeviceMotionUpdates()
        wsTask?.cancel(with: .normalClosure, reason: nil)
        udpConn?.cancel()
    }

    private func sendHello() {
        let hello: [String: Any] = [
            "type": "hello",
            "protocol": 1,
            "deviceId": deviceUUID.uuidString,
            "name": deviceName,
            "sampleRateHz": 100,
            "axes": "phone_portrait"
        ]
        sendJSON(hello)
    }

    private func sendJSON(_ obj: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let text = String(data: data, encoding: .utf8) else { return }
        wsTask?.send(.string(text)) { _ in }
    }

    private func receiveLoop() {
        wsTask?.receive { [weak self] result in
            if case .success(.string(let text)) = result {
                print("[PlayOnTV] RX:", text) // welcome / role / pong
                self?.receiveLoop()
            }
        }
    }

    private func packBinaryFrame(
        seq: UInt16, tsMs: UInt32,
        ax: Double, ay: Double, az: Double,
        gx: Double, gy: Double, gz: Double,
        flags: UInt8, buttonsMask: UInt8
    ) -> Data {
        func clampI16(_ v: Double) -> Int16 {
            Int16(max(-32768.0, min(32767.0, v.rounded())))
        }
        var buf = Data(capacity: 40)
        buf.append(0x02)
        buf.append(0x21)
        var s = seq.littleEndian
        var t = tsMs.littleEndian
        var a0 = clampI16(ax * 8192.0).littleEndian
        var a1 = clampI16(ay * 8192.0).littleEndian
        var a2 = clampI16(az * 8192.0).littleEndian
        var g0 = clampI16(gx * 16.384).littleEndian
        var g1 = clampI16(gy * 16.384).littleEndian
        var g2 = clampI16(gz * 16.384).littleEndian
        var reserved: UInt16 = 0

        withUnsafeBytes(of: &s) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &t) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &a0) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &a1) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &a2) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &g0) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &g1) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &g2) { buf.append(contentsOf: $0) }
        buf.append(flags)
        buf.append(buttonsMask)
        withUnsafeBytes(of: &reserved) { buf.append(contentsOf: $0) }

        // RFC 4122 16-byte big-endian UUID
        var rawUUID = deviceUUID.uuid
        withUnsafeBytes(of: &rawUUID) { buf.append(contentsOf: $0) }
        return buf
    }
}
```

---

### 7.2 Android (Kotlin) — `SensorManager` + UDP Binary & JSON 示例

以下示例展示 Android 端使用 `SensorManager`（`TYPE_ACCELEROMETER` + `TYPE_GYROSCOPE`）以 100 Hz（`10_000 µs`）发送 40 字节 Binary 帧（以及附带 JSON 帧构造方式）：

```kotlin
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.SystemClock
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.roundToInt

class PlayOnTVAndroidSender(
    context: Context,
    private val tvHost: String,
    private val udpPort: Int = 47894,
    private val deviceUuid: UUID = UUID.randomUUID()
) : SensorEventListener {

    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val socket = DatagramSocket()
    private val targetAddr: InetAddress = InetAddress.getByName(tvHost)

    private val lastAccelG = FloatArray(3) { if (it == 1) 1f else 0f }
    private val lastGyroDps = FloatArray(3)
    @Volatile private var buttonsMask: Int = 0
    private var seq: Int = 0

    fun start() {
        val accel = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val gyro = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE)
        // Request 100 Hz (10,000 us)
        accel?.let { sensorManager.registerListener(this, it, 10_000) }
        gyro?.let { sensorManager.registerListener(this, it, 10_000) }
    }

    fun setButton(primaryDown: Boolean? = null, secondaryDown: Boolean? = null) {
        var mask = buttonsMask
        primaryDown?.let { mask = if (it) (mask or 0x01) else (mask and 0x01.inv()) }
        secondaryDown?.let { mask = if (it) (mask or 0x02) else (mask and 0x02.inv()) }
        buttonsMask = mask
    }

    fun stop() {
        sensorManager.unregisterListener(this)
        socket.close()
        ioExecutor.shutdown()
    }

    override fun onSensorChanged(event: SensorEvent) {
        when (event.sensor.type) {
            Sensor.TYPE_ACCELEROMETER -> {
                // Android m/s^2 -> g (already matches phone_portrait sign!)
                lastAccelG[0] = event.values[0] / 9.80665f
                lastAccelG[1] = event.values[1] / 9.80665f
                lastAccelG[2] = event.values[2] / 9.80665f
            }
            Sensor.TYPE_GYROSCOPE -> {
                // Android rad/s -> deg/s
                val rad2deg = 57.2957795f
                lastGyroDps[0] = event.values[0] * rad2deg
                lastGyroDps[1] = event.values[1] * rad2deg
                lastGyroDps[2] = event.values[2] * rad2deg
                emitBinarySample()
            }
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    private fun emitBinarySample() {
        val frame = ByteArray(40)
        val bb = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
        bb.put(0, 0x02)
        bb.put(1, 0x21)
        bb.putShort(2, (seq++ and 0xFFFF).toShort())
        bb.putInt(4, (SystemClock.elapsedRealtime() and 0xFFFFFFFFL).toInt())

        fun clampI16(v: Float): Short =
            v.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()

        bb.putShort(8, clampI16(lastAccelG[0] * 8192f))
        bb.putShort(10, clampI16(lastAccelG[1] * 8192f))
        bb.putShort(12, clampI16(lastAccelG[2] * 8192f))
        bb.putShort(14, clampI16(lastGyroDps[0] * 16.384f))
        bb.putShort(16, clampI16(lastGyroDps[1] * 16.384f))
        bb.putShort(18, clampI16(lastGyroDps[2] * 16.384f))
        bb.put(20, 0x00) // flags: phone_portrait + total accel
        bb.put(21, (buttonsMask and 0xFF).toByte())
        bb.putShort(22, 0)

        val uuidBuf = ByteBuffer.wrap(frame, 24, 16).order(ByteOrder.BIG_ENDIAN)
        uuidBuf.putLong(deviceUuid.mostSignificantBits)
        uuidBuf.putLong(deviceUuid.leastSignificantBits)

        ioExecutor.execute {
            runCatching {
                socket.send(DatagramPacket(frame, frame.size, targetAddr, udpPort))
            }
        }
    }
}
```

> **纯 JSON 快速测试示例（Android 直接发原始 `m/s²` 与 `rad/s`）**：  
> 无需在手机端换算，直接发送：
> ```json
> {"type":"imu","deviceId":"550E8400-E29B-41D4-A716-446655440000","name":"Android-1P","seq":1,"ts_ms":12345,"axes":"phone_portrait","accel":[0.12,9.79,0.45],"gyro":[0.01,-0.02,3.14],"units":{"accel":"m/s2","gyro":"rad/s"}}
> ```

---

## 8. 生命周期、超时与错误处理规范 / Lifecycle, Timeouts & Error Handling

### 8.1 设备在线与 5 秒离线超时规则 / 5-Second Offline Timeout

- **自动注册**：
  - WebSocket 连接在收到 `hello` 或首帧 `imu` 后注册上线。
  - UDP 客户端在收到首个有效 Binary (`0x02 0x21`) 或 JSON (`imu` / `button`) 数据报后自动注册上线。
- **静默超时（5 秒）**：
  - 服务端为每台已连接手机维护 `lastSeenMs`（收到任意有效 `imu`、`button`、`ping` 或 `hello` 时刷新）。
  - 若设备连续 **5,000 ms（5 秒）** 无任何数据包到达，服务端判定该设备离线，自动将其从 PlayOnTV 活跃设备列表（`roster`）移除并释放其已分配的游戏角色。
  - 建议客户端在暂停发送 IMU（例如切后台或等待界面）但希望保持在线时，每 **2 秒** 发送一次 `ping` 心跳；若需主动下线，直接关闭 WebSocket 并停止 UDP 发包即可。
- **WebSocket 断开**：
  - 若设备仅通过 WebSocket 连接，TCP/WS 关闭后立即从活跃列表移除。
  - 若设备同时通过 UDP 持续发送有效帧，则以 UDP 数据包保活直至 5 秒静默超时。

### 8.2 非法报文处理 / Malformed Frame Rules

服务端对非法或异常报文采取**静默丢弃、不断开服务**的容错策略：

| 异常情况 / Condition | 服务端行为 / Server Behavior |
| :--- | :--- |
| Binary 帧长度 $\ne 40$ 字节，或 `byte[0] != 0x02` / `byte[1] != 0x21` | 丢弃该帧 |
| JSON 解析失败，或缺少 `type` 字段 | 丢弃该消息 |
| JSON `imu` 帧既无 `accel` 也无 `gravity`，或数值含 `NaN` / `Infinity` | 丢弃该帧 |
| Binary 定点数超出 `int16` 范围 | 发送端**必须**在打包前饱和裁剪至 `[-32768, 32767]`，避免整数溢出翻转 |
| `deviceId` 不是合法 UUID 格式 | 回退为服务端基于 `name` + 客户端 IP 派生的确定性 UUID |
| 未知 `button` / `action` 枚举值 | 忽略该按键事件 |

### 8.3 时间戳与采样率最佳实践 / Timestamp & Sample Rate Best Practices

1. **必须使用单调时钟（Monotonic Clock）**：
   - Android 使用 `SystemClock.elapsedRealtime()` 或 `event.timestamp / 1_000_000L`；
   - iOS 使用 `ProcessInfo.processInfo.systemUptime * 1000` 或 `CMDeviceMotion.timestamp * 1000`；
   - **切勿使用 Unix 纪元毫秒时间戳**（如 `System.currentTimeMillis()` 已超出 `uint32` 上限且受 NTP 校时跳变影响）。
2. **保持稳定采样间隔**：
   - 游戏姿态追踪器（`tennis/src/imu.js` 中的 `RacketPoseTracker`）会忽略 `dt == 0` 或 `dt > 180 ms` 的帧以防积分发散。
   - 推荐 **100 Hz（每 10 ms 一帧）**，最低 **50 Hz（每 20 ms 一帧）**。
3. **局域网发现与防火墙**：
   - 确保手机与 TV 处于同一局域网网段，且路由器未开启 AP 隔离（Client Isolation）。
   - Android TV 端无需配对码，直接连接 TV 首页显示的 `ws://<TV_LAN_IP>:47893` / `udp://<TV_LAN_IP>:47894`。

---

## 9. 联调与验收验证 / Verification & Testing

开发外部 App 时，可使用 Python 零依赖测试脚本模拟手机 IMU 流（支持 WS JSON、WS Binary、UDP Binary、UDP JSON、正手/反手挥拍波形及虚拟按键），快速验证与 PlayOnTV 的端到端连通性：

```bash
# 1. 测试 WebSocket 握手 + ping/pong + 100 Hz JSON/Binary IMU + 模拟挥拍 + 虚拟按键
python3 test_phone_imu_sender.py --host <TV_LAN_IP> --mode all --duration 4

# 2. 单独压测 UDP 100 Hz 40-byte 二进制流
python3 test_phone_imu_sender.py --host <TV_LAN_IP> --mode udp-bin --hz 100 --swing --duration 5

# 3. 验证纯 gravity + linearAccel + m/s2 + rad/s 单位自动换算
python3 test_phone_imu_sender.py --host <TV_LAN_IP> --mode ws-json-si --duration 3
```

验收检查点：
1. PlayOnTV 首页控制器列表出现模拟手机名称与实时帧率（`~100 Hz`）；
2. 静止竖持样本（`phone_portrait` `(0, +1, 0)`）使游戏内球拍保持竖直正立、无翻倒；
3. 触发 `--swing` 后陀螺仪峰值 $> 220^\circ/\text{s}$，可正常触发 Swing-to-Join 与正/反手挥拍；
4. `primary` 按键 `down` / `up` 正常触发游戏交互；
5. 停止发送 5 秒后，设备自动从 PlayOnTV 列表中下线移除。
