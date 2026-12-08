# PlayOnTV 开发与部署 Skill（Android TV 通用版）

面向具备代码生成、构建与 ADB 工具能力的 Agent（如 `DSH bot`、Claude Code、Antigravity）。  
通过本规范，你可以在 Android TV 的 **PlayOnTV** 载体上直接编写、部署、运行并自动验收任意**体感游戏**或**大屏网页应用**，也可以拉取 GitHub 开源项目编译后推上电视运行。

---

## 一、目标设备环境画像（主流入门级 Android TV 基线）

- **系统 / 芯片**：Android 9+ (API 28+) · 典型四核 TV SoC + 轻量级 Mali/PowerVR GPU (ES 3.2) · 2GB RAM · `1920×1080 @ 60Hz`
- **浏览器内核**：Android System WebView **Chromium 66**
- **本地服务**：
  - 静态资源根：`http://127.0.0.1:8788`
  - 动态应用挂载点：`http://127.0.0.1:8788/apps/<app-id>/`
  - 体感 WebSocket 桥：`ws://127.0.0.1:47892`（已整合手机局域网 IMU `47893/47894` 与蓝牙体感棒）
- **电视端目录**（ADB 可直接读写，无需 Root）：
  - `/sdcard/Android/data/com.voicestick.tv/files/apps/<app-id>/`

---

## 二、Chromium 66 语法红线（必须严格遵守！）

手写静态页面或用 `esbuild`/`vite` 编译第三方 GitHub 项目时，**必须目标 `chrome66` / `es2017`**：

- ✅ **允许**：`var`/`let`/`const`、箭头函数、`class`、`Promise`、`async/await`、Canvas2D、WebGL2、WebAudio、Flexbox/Grid。
- ❌ **严禁直接出现**（会导致 WebView 66 白屏语法报错）：
  - 可选链 `a?.b`（改用 `a && a.b`）
  - 空值合并 `a ?? b`（改用 `a !== undefined && a !== null ? a : b`）
  - 类私有字段 `#foo`、Top-level `await`、`<script type="importmap">`
  - CSS `backdrop-filter`、`flex` 里的 `gap`（改用 `margin`）、`:has()`
- **编译第三方 GitHub 项目提示**：
  - 若是 Vite 项目，在构建命令加：`npx vite build --base=./` 并在 `vite.config` 中设 `build.target = 'chrome66'`（或用 `esbuild --bundle --target=chrome66` 打包）。

---

## 三、轻量 Android TV GPU 性能铁律（保证 40–60 FPS 丝滑）

1. **2D Canvas 游戏 / 大屏应用**：
   - `1920×1080` 或 `1280×720` 可稳跑 **60 FPS**；
   - 避免每帧全屏 `ctx.shadowBlur` 和大面积多层半透明渐变叠加。
2. **3D Three.js 游戏**：
   - 直接引用电视离线预装库，无需打包 Three.js、无需联网：
     ```html
     <script src="/tv-vendor-three.js"></script>
     <script src="/sdk/motion.js"></script>
     <!-- 引入后直接使用 window.THREE 与 window.__VS_THREE_ADDONS__ -->
     ```
   - 渲染器：`antialias: false`、`alpha: false`、`stencil: false`，分辨率控在 `1600×900` 左右（`dpr = Math.min(1.25, window.devicePixelRatio || 1)`）。
   - **材质**：只用 `MeshLambertMaterial` / `MeshBasicMaterial` / 轻量 `ShaderMaterial`，**禁用** `MeshStandardMaterial` / `MeshPhysicalMaterial` 和实时阴影贴图。
   - **去锯齿**：用 `1024×1024` 或 `2048×2048` 程序化 Canvas 纹理 + `LinearMipmapLinearFilter` + `anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())` 替代细 3D 几何标线。
   - **几何体与 GC**：静态场景合并网格，总 Draw Calls `< 55`、总三角面 `< 30,000`；`requestAnimationFrame` 循环内**严禁** `new THREE.Vector3()` 等临时对象分配。

---

## 四、应用规范：`playontv.json` 与 `/sdk/motion.js`

### 1. 目录结构
每个应用是一个独立文件夹 `<app-id>`（仅允许 `[A-Za-z0-9._-]`）：
```text
<app-id>/
├── playontv.json   # 可选清单（缺省时只要有 index.html 也能自动识别）
├── index.html      # 入口页面
└── cover.jpg       # 可选海报封面（16:9，缺省时大厅自动生成渐变卡片）
```

`playontv.json` 示例：
```json
{
  "id": "neon-swing",
  "name": "霓虹挥拍打靶",
  "entry": "index.html",
  "type": "game"
}
```
> `type` 为 `"game"`（游戏）或 `"app"`（实用大屏应用）。

### 2. 体感、手柄与遥控器接入（优先用行业 W3C 标准！）
PlayOnTV 电视端原生监听行业标准 **Cemuhook DSU（UDP `26760`）**，支持两种方式连入：
- **零配置直推**：任意手机/设备直接向 `<tv-ip>:26760` 发送标准 `DSUS 0x100002` UDP 包；
- **标准订阅**：通过 `android_open_uri("playontv://dsu?host=<手机或PC的IP>&port=26760")` 订阅市面上现成 DSU 服务（AndroidDSU、GyroDSU、MotionSource、BetterJoy Switch、DS4Windows PS5）。

电视端会自动向所有 `/apps/` 网页注入 `/sdk/w3c-bridge.js`，网页**直接写标准 W3C 代码即可，无需学私有 API**：
- **标准 W3C Gamepad API（按键 + 摇杆，4 槽位 `0..3`）**：直接调 `navigator.getGamepads()`（17 键 `standard` 布局 + 4 轴摇杆），GitHub 现成支持手柄的游戏**一行不改就能玩**。
- **标准 W3C 体感姿态与挥动**：
  - `window.addEventListener('deviceorientation', function (e) { /* e.alpha, e.beta, e.gamma (已融合去漂移) */ })`
  - `window.addEventListener('devicemotion', function (e) { /* e.accelerationIncludingGravity, e.rotationRate */ })`
- **电视遥控器**：直接监听标准 `window.addEventListener('keydown', ...)`（`ArrowUp/Down/Left/Right/Enter/Escape`）。
- **（可选兼容旧版）VoiceStick 原始高频流**：也可引入 `<script src="/sdk/motion.js"></script>` 调 `PlayOnTVMotion.connect({ roles: ['racket'], onFrame, onButton })`（DSU 与 BLE 体感棒均已自动桥接至此通道）；退出回大厅调 `PlayOnTV.exit()`。

---

## 五、标准 4 步部署与自愈验收闭环（复用 `DSH bot` 现成工具）

> 无需任何额外网络协议，全程调用 `DSH bot` 已有的 ADB 工具链即可完成闭环：

1. **创建目录并推送静态包**（Worker shell / `adb push`）：
   ```bash
   # 先在电视上确保应用目录存在（android_shell）
   mkdir -p /sdcard/Android/data/com.voicestick.tv/files/apps/<app-id>
   # 逐文件或目录推送（Worker adb push）
   adb push /dsh/workspace/<app-id>/playontv.json /sdcard/Android/data/com.voicestick.tv/files/apps/<app-id>/playontv.json
   adb push /dsh/workspace/<app-id>/index.html    /sdcard/Android/data/com.voicestick.tv/files/apps/<app-id>/index.html
   ```
2. **唤起 PlayOnTV 直接运行/热重载**（`android_open_uri`）：
   - 打开刚推的应用：`playontv://open/<app-id>`
   - 直接试玩在线网页（如 GitHub Pages）：`playontv://url?src=https%3A%2F%2F...`
   - 返回并刷新原生大厅：`playontv://home`
3. **自动读取报错与真实 FPS**（`android_logcat`）：
   - 过滤关键字 `VoiceStickTV`：
     - JS 报错会直接输出：`[Web ERROR] ...`
     - PlayOnTV 会为每个动态页面自动注入 5 秒性能探针，输出：`[Perf] fps=59.8 avg_ms=16.7 jank=0 canvas=1280x720 ...`
4. **看画面验收**（`android_screenshot`）：
   - 截屏确认无白屏、无排版遮挡、无明显锯齿；若有问题直接改代码重推第 1–2 步，直到验收通过！

---

## 六、内置 Few-Shot 参考模板

- **60 FPS 2D 体感游戏模板**：`templates/fewshot-2d-motion/`（Canvas2D + `/sdk/motion.js` + 遥控器兜底 + WebAudio 合成音效）
- **45–60 FPS 3D 体感游戏模板**：`templates/fewshot-3d-motion/`（离线 `/tv-vendor-three.js` + `1600×900` + `antialias:false` + 8× 各向异性 Mipmap 纹理 + 零 GC 对象复用）
