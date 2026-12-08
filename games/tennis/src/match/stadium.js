import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Regulation court dimensions (meters):
// Singles width = 8.23m (-4.115..+4.115), Doubles width = 10.97m (-5.485..+5.485)
// Length = 23.77m (-11.885 far baseline .. +11.885 near baseline), Net at z = 0
export const COURT = {
  singlesHalfW: 4.115,
  doublesHalfW: 5.485,
  halfL: 11.885,
  serviceL: 6.40,
  netHCenter: 0.914,
  netHPost: 1.07,
};

export class CoastalStadiumScene {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();

    // Golden-hour coastal sky & warm atmospheric haze
    this.scene.background = new THREE.Color(0x9ac8eb);
    this.scene.fog = new THREE.FogExp2(0xe6d8c3, 0.0085);

    this.splitScreen = false;
    this._tvMode = Boolean(typeof window !== 'undefined' && window.__VS_TV_MODE__);
    this._frameCounter = 0;
    this._crowdDummy = new THREE.Object3D();
    const initW = Math.max(1, container.clientWidth);
    const initH = Math.max(1, container.clientHeight);
    this._viewportW = initW;
    this._viewportH = initH;

    this.camera = new THREE.PerspectiveCamera(40, initW / initH, 0.1, 180);
    this.camPos = new THREE.Vector3(0, 5.4, 17.2);
    this.camGoalPos = this.camPos.clone();
    this.camTarget = new THREE.Vector3(0, 1.15, -1.5);
    this.camGoalTarget = this.camTarget.clone();

    // Second independent broadcast camera for Player 2 (Right split-screen, looking from -Z toward +Z!)
    this.camera2 = new THREE.PerspectiveCamera(46, (initW * 0.5) / initH, 0.1, 180);
    this.camPos2 = new THREE.Vector3(0, 5.4, -17.2);
    this.camGoalPos2 = this.camPos2.clone();
    this.camTarget2 = new THREE.Vector3(0, 1.15, 1.5);
    this.camGoalTarget2 = this.camTarget2.clone();
    this.shakeAmount = 0;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.debug.checkShaderErrors = !this._tvMode;
    this.renderer.setPixelRatio(
      this._tvMode ? (window.__VS_TV_PIXEL_RATIO__ || 1.5) : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(initW, initH);
    this.renderer.shadowMap.enabled = !this._tvMode;
    this.renderer.shadowMap.type = this._tvMode ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
    // Update shadow map explicitly once per frame (never twice in 2P split screen!)
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = !this._tvMode;
    this.renderer.toneMapping = this._tvMode ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    this.palmFronds = [];
    this.crowdInstanced = null;
    this.crowdBaseY = [];
    this.cheerTimer = 0;
    this.dustPuffs = [];
    this.sparkRings = [];

    this.buildSkyAndLights();
    this.buildCourtAndNet();
    this.buildStadiumStands();
    this.buildCoastalPalms();
    this.buildBallAndEffects();

    this.handleResize = () => {
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this._viewportW = w;
      this._viewportH = h;
      if (this.splitScreen) {
        const halfW = Math.max(1, Math.floor(w / 2));
        this.camera.fov = 46;
        this.camera.aspect = halfW / h;
        this.camera.updateProjectionMatrix();
        this.camera2.fov = 46;
        this.camera2.aspect = Math.max(1, w - halfW) / h;
        this.camera2.updateProjectionMatrix();
      } else {
        this.camera.fov = 40;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
      }
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this.handleResize);
  }

  setSplitScreen(enabled) {
    const next = Boolean(enabled);
    if (this.splitScreen === next) return;
    this.splitScreen = next;
    if (!next) {
      this.renderer.setScissorTest(false);
    }
    this.handleResize();
  }

  buildSkyAndLights() {
    // Stylized coastal golden-hour sky dome shader (mediump, zero pow(), layered clouds + ocean horizon)
    const skyGeo = new THREE.SphereGeometry(120, 32, 18);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x1e60b5) },
        midColor: { value: new THREE.Color(0x5fa7de) },
        horizonColor: { value: new THREE.Color(0xffd7a0) },
        seaColor: { value: new THREE.Color(0x1b5c7d) },
        sunDir: { value: new THREE.Vector3(-0.52, 0.30, -0.80).normalize() },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 horizonColor;
        uniform vec3 seaColor;
        uniform vec3 sunDir;
        varying vec3 vWorldPos;
        void main() {
          vec3 dir = normalize(vWorldPos);
          float y = dir.y;
          float h = clamp(y * 1.45, 0.0, 1.0);
          float hLow = smoothstep(0.0, 0.38, h);
          float hHigh = smoothstep(0.24, 1.0, h);
          vec3 col = mix(horizonColor, midColor, hLow);
          col = mix(col, topColor, hHigh);

          // Warm golden-hour glow band hugging the coastal horizon
          float horizBand = clamp(1.0 - abs(y) * 5.2, 0.0, 1.0);
          horizBand = horizBand * horizBand;
          col = mix(col, vec3(1.0, 0.87, 0.66), horizBand * 0.36);

          // Soft coastal clouds (cheap trig harmonics, zero pow())
          if (y > 0.02) {
            vec2 uv = dir.xz / (y + 0.22);
            float c1 = sin(uv.x * 1.35 + uv.y * 0.85) * cos(uv.y * 1.15 - uv.x * 0.6);
            float c2 = sin(uv.x * 2.7 - uv.y * 1.9 + 1.4) * 0.5;
            float cloud = smoothstep(0.28, 0.85, c1 + c2);
            float cloudFade = smoothstep(0.03, 0.18, y) * (1.0 - smoothstep(0.42, 0.85, y));
            float sunSide = clamp(dot(dir, sunDir) * 0.5 + 0.5, 0.0, 1.0);
            vec3 cloudCol = mix(vec3(0.95, 0.96, 0.99), vec3(1.0, 0.90, 0.74), sunSide * 0.75);
            col = mix(col, cloudCol, cloud * cloudFade * 0.34);
          } else {
            // Distant coastal sea plane below horizon with subtle sunlit shimmer
            float seaFade = 1.0 - smoothstep(-0.06, 0.02, y);
            float hLen = length(dir.xz);
            vec2 hd = hLen > 0.001 ? (dir.xz / hLen) : vec2(0.0, -1.0);
            vec2 sd = normalize(sunDir.xz);
            float seaSun = max(dot(hd, sd), 0.0);
            float sg = seaSun * seaSun;
            sg = sg * sg * sg * sg;
            vec3 ocean = mix(seaColor, horizonColor * 0.92, clamp(1.0 + y * 6.0, 0.0, 1.0) * 0.45);
            ocean += vec3(1.0, 0.88, 0.64) * sg * 0.35;
            col = mix(col, ocean, seaFade);
          }

          // Sun halo & crisp solar disc (pure multiplies, zero pow())
          float sunAmt = max(dot(dir, sunDir), 0.0);
          float s2 = sunAmt * sunAmt;
          float s4 = s2 * s2;
          float s16 = s4 * s4 * s4 * s4;
          col += vec3(1.0, 0.84, 0.56) * s4 * 0.16;
          col += vec3(1.0, 0.89, 0.64) * s16 * 0.48;
          col += vec3(1.0, 0.97, 0.88) * (s16 * s16 * s16) * 0.72;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    skyMesh.matrixAutoUpdate = false;
    skyMesh.updateMatrix();
    this.scene.add(skyMesh);

    const hemi = new THREE.HemisphereLight(0xfff6e5, 0x1d5866, 1.08);
    this.scene.add(hemi);

    // Warm golden-hour directional sunlight casting crisp athlete & ball shadows
    const sun = new THREE.DirectionalLight(0xffe5ba, 2.55);
    sun.position.set(-16, 17, -14);
    sun.castShadow = true;
    const shadowRes = this._tvMode ? 512 : 2048;
    sun.shadow.mapSize.set(shadowRes, shadowRes);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 65;
    sun.shadow.camera.left = -18;
    sun.shadow.camera.right = 18;
    sun.shadow.camera.top = 18;
    sun.shadow.camera.bottom = -18;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    // Subtle cool sky fill from behind player so foreground athlete pops crisply
    const rim = new THREE.DirectionalLight(0x88d4ff, 0.82);
    rim.position.set(10, 9, 18);
    this.scene.add(rim);
  }

  createCourtTexture() {
    // Unified 2048x2048 anisotropic mipmapped hard-court + apron + regulation lines texture
    // Eliminates oblique line aliasing/shimmer and collapses apron + innerCourt + lines into 1 DrawCall!
    const W = 2048;
    const H = 2048;
    const groundW = 36;
    const groundL = 48;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const pxX = (wx) => ((wx + groundW * 0.5) / groundW) * W;
    const pxY = (wz) => ((wz + groundL * 0.5) / groundL) * H;
    const scX = W / groundW;
    const scY = H / groundL;

    // 1. Rich coastal tournament green outer apron with subtle golden-hour center radiance
    const apronGrad = ctx.createRadialGradient(W * 0.45, H * 0.48, W * 0.08, W * 0.5, H * 0.5, W * 0.68);
    apronGrad.addColorStop(0, '#277b62');
    apronGrad.addColorStop(0.62, '#1f6b56');
    apronGrad.addColorStop(1, '#165242');
    ctx.fillStyle = apronGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle architectural apron trim frame outside the court
    const frameX0 = pxX(-11.8);
    const frameY0 = pxY(-16.2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 3;
    ctx.strokeRect(frameX0, frameY0, pxX(11.8) - frameX0, pxY(16.2) - frameY0);

    // 2. Deep US/Australian Open cobalt-blue inner hard court with soft sunlight gradation
    const dw = COURT.doublesHalfW;
    const sw = COURT.singlesHalfW;
    const hl = COURT.halfL;
    const sl = COURT.serviceL;
    const cx0 = pxX(-dw);
    const cy0 = pxY(-hl);
    const cw = pxX(dw) - cx0;
    const ch = pxY(hl) - cy0;

    // Subtle outer border lip blending green apron into blue hard court
    ctx.fillStyle = 'rgba(10, 32, 54, 0.28)';
    ctx.fillRect(cx0 - 4, cy0 - 4, cw + 8, ch + 8);

    const courtGrad = ctx.createLinearGradient(cx0, cy0, cx0 + cw, cy0 + ch);
    courtGrad.addColorStop(0, '#1c5794');
    courtGrad.addColorStop(0.5, '#2163a6');
    courtGrad.addColorStop(1, '#184d85');
    ctx.fillStyle = courtGrad;
    ctx.fillRect(cx0, cy0, cw, ch);

    // Subtle sunlit court highlight across the middle rally zone
    const courtGlow = ctx.createRadialGradient(W * 0.48, H * 0.5, 40, W * 0.5, H * 0.5, ch * 0.52);
    courtGlow.addColorStop(0, 'rgba(130, 200, 255, 0.09)');
    courtGlow.addColorStop(1, 'rgba(10, 30, 58, 0.06)');
    ctx.fillStyle = courtGlow;
    ctx.fillRect(cx0, cy0, cw, ch);

    // 3. Lightweight tiled acrylic cushion micro-grain (128x128 tile pattern, fast & natural)
    const grainCanvas = document.createElement('canvas');
    grainCanvas.width = 128;
    grainCanvas.height = 128;
    const gctx = grainCanvas.getContext('2d');
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 1600; i++) {
      const gx = Math.floor(rand() * 128);
      const gy = Math.floor(rand() * 128);
      const bright = rand() > 0.5;
      gctx.fillStyle = bright ? 'rgba(255, 255, 255, 0.045)' : 'rgba(5, 16, 28, 0.05)';
      gctx.fillRect(gx, gy, 2, 2);
    }
    const grainPat = ctx.createPattern(grainCanvas, 'repeat');
    if (grainPat) {
      ctx.fillStyle = grainPat;
      ctx.fillRect(0, 0, W, H);
    }

    // 4. Baked soft ambient occlusion under the net & perimeter walls (grounds scene cleanly on TV!)
    const netY = pxY(0);
    const netSpanX0 = pxX(-(dw + 0.95));
    const netSpanW = pxX(dw + 0.95) - netSpanX0;
    const netAoHalf = 0.85 * scY;
    const netAo = ctx.createLinearGradient(0, netY - netAoHalf, 0, netY + netAoHalf);
    netAo.addColorStop(0, 'rgba(6, 18, 30, 0)');
    netAo.addColorStop(0.45, 'rgba(6, 18, 30, 0.24)');
    netAo.addColorStop(0.55, 'rgba(6, 18, 30, 0.24)');
    netAo.addColorStop(1, 'rgba(6, 18, 30, 0)');
    ctx.fillStyle = netAo;
    ctx.fillRect(netSpanX0, netY - netAoHalf, netSpanW, netAoHalf * 2);

    // Subtle perimeter wall ground contact shadow
    const wallShadowDepth = 1.6 * scY;
    const topWallY = pxY(-19.0);
    const topWallAo = ctx.createLinearGradient(0, topWallY, 0, topWallY + wallShadowDepth);
    topWallAo.addColorStop(0, 'rgba(4, 15, 18, 0.36)');
    topWallAo.addColorStop(1, 'rgba(4, 15, 18, 0)');
    ctx.fillStyle = topWallAo;
    ctx.fillRect(pxX(-16.5), topWallY, pxX(16.5) - pxX(-16.5), wallShadowDepth);

    const botWallY = pxY(19.0);
    const botWallAo = ctx.createLinearGradient(0, botWallY, 0, botWallY - wallShadowDepth);
    botWallAo.addColorStop(0, 'rgba(4, 15, 18, 0.36)');
    botWallAo.addColorStop(1, 'rgba(4, 15, 18, 0)');
    ctx.fillStyle = botWallAo;
    ctx.fillRect(pxX(-16.5), botWallY - wallShadowDepth, pxX(16.5) - pxX(-16.5), wallShadowDepth);

    const sideShadowW = 1.5 * scX;
    const leftWallX = pxX(-16.2);
    const leftWallAo = ctx.createLinearGradient(leftWallX, 0, leftWallX + sideShadowW, 0);
    leftWallAo.addColorStop(0, 'rgba(4, 15, 18, 0.32)');
    leftWallAo.addColorStop(1, 'rgba(4, 15, 18, 0)');
    ctx.fillStyle = leftWallAo;
    ctx.fillRect(leftWallX, topWallY, sideShadowW, botWallY - topWallY);

    const rightWallX = pxX(16.2);
    const rightWallAo = ctx.createLinearGradient(rightWallX, 0, rightWallX - sideShadowW, 0);
    rightWallAo.addColorStop(0, 'rgba(4, 15, 18, 0.32)');
    rightWallAo.addColorStop(1, 'rgba(4, 15, 18, 0)');
    ctx.fillStyle = rightWallAo;
    ctx.fillRect(rightWallX - sideShadowW, topWallY, sideShadowW, botWallY - topWallY);

    // 5. Anti-aliased pre-filtered regulation chalk lines (soft outer edge + crisp bright core)
    const drawCourtLine = (xCenter, zCenter, widthM, depthM) => {
      const rx = pxX(xCenter - widthM * 0.5);
      const ry = pxY(zCenter - depthM * 0.5);
      const rw = Math.max(1.5, widthM * scX);
      const rh = Math.max(1.5, depthM * scY);
      // Band-limiting soft feather reduces mipmap shimmer on oblique TV viewing angles
      ctx.fillStyle = 'rgba(244, 249, 255, 0.24)';
      ctx.fillRect(rx - 1.25, ry - 1.25, rw + 2.5, rh + 2.5);
      ctx.fillStyle = '#f5faff';
      ctx.fillRect(rx, ry, rw, rh);
    };

    // Baselines
    drawCourtLine(0, hl, dw * 2 + 0.08, 0.095);
    drawCourtLine(0, -hl, dw * 2 + 0.08, 0.095);
    // Doubles sidelines
    drawCourtLine(-dw, 0, 0.075, hl * 2 + 0.095);
    drawCourtLine(dw, 0, 0.075, hl * 2 + 0.095);
    // Singles sidelines
    drawCourtLine(-sw, 0, 0.07, hl * 2);
    drawCourtLine(sw, 0, 0.07, hl * 2);
    // Service lines & center service line
    drawCourtLine(0, sl, sw * 2 + 0.07, 0.068);
    drawCourtLine(0, -sl, sw * 2 + 0.07, 0.068);
    drawCourtLine(0, 0, 0.068, sl * 2);
    // Center service marks on baselines
    drawCourtLine(0, hl - 0.16, 0.068, 0.30);
    drawCourtLine(0, -hl + 0.16, 0.068, 0.30);

    const tex = new THREE.CanvasTexture(canvas);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.max(1, Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    tex.needsUpdate = true;
    return tex;
  }

  createNetTexture(netW, netH) {
    // Mipmapped braided tennis net texture (eliminates 1px wireframe shimmer & aliasing)
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);

    // Subtle translucent dark backing so net reads cleanly from TV distance
    ctx.fillStyle = 'rgba(12, 24, 36, 0.14)';
    ctx.fillRect(0, 0, size, size);

    // Woven square cord strands with soft anti-aliased edges (2x2 mesh cells per tile)
    const step = size / 2;
    const drawCord = (x1, y1, x2, y2) => {
      ctx.strokeStyle = 'rgba(10, 20, 30, 0.34)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(18, 30, 42, 0.88)';
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(220, 236, 248, 0.22)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x1 - 1, y1 - 1);
      ctx.lineTo(x2 - 1, y2 - 1);
      ctx.stroke();
    };

    for (let i = 0; i <= 2; i++) {
      const p = i * step;
      drawCord(p, 0, p, size);
      drawCord(0, p, size, p);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(Math.round(netW * 4.5), Math.max(4, Math.round(netH * 4.5)));
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.max(1, Math.min(4, this.renderer.capabilities.getMaxAnisotropy()));
    tex.needsUpdate = true;
    return tex;
  }

  buildCourtAndNet() {
    // 1. Unified single-DrawCall court ground (outer apron + cobalt hard court + anisotropic anti-aliased lines!)
    const courtTex = this.createCourtTexture();
    const courtMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(36, 48),
      new THREE.MeshStandardMaterial({
        map: courtTex,
        roughness: 0.72,
        metalness: 0.03,
      })
    );
    courtMesh.rotation.x = -Math.PI / 2;
    courtMesh.position.y = 0;
    courtMesh.receiveShadow = !this._tvMode;
    courtMesh.matrixAutoUpdate = false;
    courtMesh.updateMatrix();
    this.scene.add(courtMesh);

    // 2. Regulation Tennis Net Posts (merged into 1 DrawCall!)
    const dw = COURT.doublesHalfW;
    const netW = (dw + 0.9) * 2;
    const postMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.55 });
    const postGeos = [];
    for (const s of [-1, 1]) {
      const pg = new THREE.CylinderGeometry(0.055, 0.06, COURT.netHPost, 12);
      pg.translate(s * (netW / 2), COURT.netHPost / 2, 0);
      postGeos.push(pg);
    }
    const mergedPosts = mergeGeometries(postGeos, false);
    postGeos.forEach((g) => g.dispose());
    if (mergedPosts) {
      const postsMesh = new THREE.Mesh(mergedPosts, postMat);
      postsMesh.castShadow = !this._tvMode;
      postsMesh.matrixAutoUpdate = false;
      postsMesh.updateMatrix();
      this.scene.add(postsMesh);
    }

    // 3. Woven Mipmapped Tennis Net (2 triangles, zero wireframe aliasing!)
    const netTex = this.createNetTexture(netW, COURT.netHCenter);
    const netPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(netW, COURT.netHCenter, 1, 1),
      new THREE.MeshBasicMaterial({
        map: netTex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    netPlane.position.set(0, COURT.netHCenter / 2, 0);
    netPlane.matrixAutoUpdate = false;
    netPlane.updateMatrix();
    this.scene.add(netPlane);

    // 4. Crisp white top net tape & center strap (merged into 1 DrawCall!)
    const tapeGeo = new THREE.BoxGeometry(netW + 0.06, 0.075, 0.055);
    tapeGeo.translate(0, COURT.netHCenter + 0.01, 0);
    const strapGeo = new THREE.BoxGeometry(0.06, COURT.netHCenter, 0.06);
    strapGeo.translate(0, COURT.netHCenter / 2, 0);
    const mergedTape = mergeGeometries([tapeGeo, strapGeo], false);
    tapeGeo.dispose();
    strapGeo.dispose();
    if (mergedTape) {
      const tapeMesh = new THREE.Mesh(
        mergedTape,
        new THREE.MeshStandardMaterial({ color: 0xf8fbff, roughness: 0.36 })
      );
      tapeMesh.castShadow = !this._tvMode;
      tapeMesh.matrixAutoUpdate = false;
      tapeMesh.updateMatrix();
      this.scene.add(tapeMesh);
    }
  }

  buildStadiumStands() {
    // Mature Grand Slam coastal stadium palette: deep pine walls + warm travertine trim + cedar seating
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x123b34, roughness: 0.62 });
    const accentWallMat = new THREE.MeshStandardMaterial({ color: 0xede6d8, roughness: 0.68 });
    const benchMat = new THREE.MeshStandardMaterial({ color: 0xa67e54, roughness: 0.72 });

    // Merge static walls, benches & architectural trim into 3 single draw calls (0 extra DrawCalls!)
    const wallGeos = [];
    const benchGeos = [];
    const accentGeos = [];
    const pushBox = (arr, w, h, d, x, y, z) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      arr.push(g);
    };

    // Low court-level perimeter backboards + crisp white/stone top coping rail (both far -Z & near +Z)
    for (const zSign of [-1, 1]) {
      pushBox(wallGeos, 34, 1.32, 0.62, 0, 0.66, zSign * 19.2);
      pushBox(accentGeos, 34.4, 0.11, 0.74, 0, 1.37, zSign * 19.2);
      // Clean vertical structural pilasters along the court backboard
      for (const px of [-15.8, -8.0, 0, 8.0, 15.8]) {
        pushBox(accentGeos, 0.32, 1.36, 0.70, px, 0.68, zSign * 19.2);
      }
    }

    for (const s of [-1, 1]) {
      pushBox(wallGeos, 0.62, 1.32, 39.2, s * 16.5, 0.66, 0);
      pushBox(accentGeos, 0.74, 0.11, 39.4, s * 16.5, 1.37, 0);
      for (const pz of [-13.0, -4.5, 4.5, 13.0]) {
        pushBox(accentGeos, 0.70, 1.36, 0.32, s * 16.5, 0.68, pz);
      }
    }

    // Tiered stadium seating behind BOTH baselines (-Z and +Z) & sides
    const tiers = this._tvMode ? 3 : 5;
    const endStepX = this._tvMode ? 2.1 : 0.92;
    const sideStepZ = this._tvMode ? 2.6 : 1.15;
    const spectatorTransforms = [];
    const spectatorColors = [];
    // Refined coastal resort audience palette (mature, harmonious under golden-hour lighting)
    const palette = [0xf4f1ea, 0x26466d, 0x4b8bb8, 0xd87a56, 0x3b7a68, 0xe2c799, 0x5c6f82, 0xe8b85a];

    for (let t = 0; t < tiers; t++) {
      const y = 1.48 + t * 0.82;
      const tierArr = t % 2 === 0 ? benchGeos : accentGeos;
      for (const zSign of [-1, 1]) {
        const zEnd = zSign * (20.15 + t * 1.15);
        pushBox(tierArr, 34 + t * 2.2, 0.76, 1.14, 0, y, zEnd);
        // Subtle crisp step lip on cedar tiers
        if (t % 2 === 0) {
          pushBox(accentGeos, 34 + t * 2.2, 0.08, 0.14, 0, y + 0.40, zEnd - zSign * 0.52);
        }

        for (let x = -15.2; x <= 15.2; x += endStepX) {
          if (Math.abs(x) < 1.3 || Math.abs(x - 7.5) < 0.7 || Math.abs(x + 7.5) < 0.7) continue;
          if (Math.random() < 0.16) continue;
          spectatorTransforms.push({
            x: x + (Math.random() - 0.5) * 0.25,
            y: y + 0.66,
            z: zEnd + (Math.random() - 0.5) * 0.2,
            phase: Math.random() * Math.PI * 2,
          });
          spectatorColors.push(palette[Math.floor(Math.random() * palette.length)]);
        }
      }

      // Side stands
      for (const s of [-1, 1]) {
        const xSide = s * (17.45 + t * 1.15);
        pushBox(tierArr, 1.14, 0.76, 40, xSide, y, 0);
        if (t % 2 === 0) {
          pushBox(accentGeos, 0.14, 0.08, 40, xSide - s * 0.52, y + 0.40, 0);
        }

        for (let z = -16.5; z <= 16.5; z += sideStepZ) {
          if (Math.random() < 0.24) continue;
          spectatorTransforms.push({
            x: xSide + (Math.random() - 0.5) * 0.2,
            y: y + 0.66,
            z: z + (Math.random() - 0.5) * 0.25,
            phase: Math.random() * Math.PI * 2,
          });
          spectatorColors.push(palette[Math.floor(Math.random() * palette.length)]);
        }
      }
    }

    // Outer stadium rim walls + clean cornice trim behind top tiers on both ends
    const rimY = this._tvMode ? 4.8 : 6.1;
    const rimZ = this._tvMode ? 24.0 : 26.2;
    for (const zSign of [-1, 1]) {
      pushBox(wallGeos, 44, 2.1, 0.8, 0, rimY, zSign * rimZ);
      pushBox(accentGeos, 44.4, 0.18, 0.96, 0, rimY + 1.1, zSign * rimZ);
    }

    const addMergedStatic = (geos, mat, receiveShadow) => {
      if (!geos.length) return;
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) return;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.receiveShadow = receiveShadow;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
    };
    addMergedStatic(wallGeos, wallMat, !this._tvMode);
    addMergedStatic(benchGeos, benchMat, !this._tvMode);
    addMergedStatic(accentGeos, accentWallMat, !this._tvMode);

    // Instanced stylized stadium spectators (super fast single draw call!)
    const specGeo = this._tvMode
      ? new THREE.CylinderGeometry(0.18, 0.22, 0.56, 6)
      : new THREE.CapsuleGeometry(0.2, 0.36, 4, 8);
    const specMat = this._tvMode
      ? new THREE.MeshLambertMaterial()
      : new THREE.MeshStandardMaterial({ roughness: 0.7 });
    const inst = new THREE.InstancedMesh(specGeo, specMat, spectatorTransforms.length);
    const dummy = new THREE.Object3D();
    const c = new THREE.Color();
    spectatorTransforms.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.scale.set(1, 0.9 + Math.random() * 0.2, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      c.setHex(spectatorColors[idx]);
      inst.setColorAt(idx, c);
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.matrixAutoUpdate = false;
    inst.updateMatrix();
    this.scene.add(inst);
    this.crowdInstanced = inst;
    this.crowdMeta = spectatorTransforms;
  }

  buildCoastalPalms() {
    const trunkMat = this._tvMode
      ? new THREE.MeshLambertMaterial({ color: 0x7c5838 })
      : new THREE.MeshStandardMaterial({ color: 0x7c5838, roughness: 0.85 });
    const leafMat = this._tvMode
      ? new THREE.MeshLambertMaterial({ color: 0x2f7d46, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: 0x2f7d46, roughness: 0.68, side: THREE.DoubleSide });
    const positions = this._tvMode
      ? [
          [-15, -27.2, 1.15],
          [-1.5, -28.6, 1.15],
          [14.5, -27.2, 1.15],
          [-15, 27.2, 1.15],
          [2.0, 28.4, 1.15],
          [14.5, 27.2, 1.15],
        ]
      : [
          [-15, -27.2, 1.15],
          [-7.5, -28.2, 1.3],
          [-1.5, -28.6, 1.05],
          [6.5, -27.8, 1.25],
          [14.5, -27.2, 1.15],
          [-15, 27.2, 1.15],
          [-6.5, 28.0, 1.25],
          [2.0, 28.4, 1.1],
          [11.5, 27.5, 1.2],
          [-23, -15, 1.2],
          [23, -14, 1.2],
          [-23, 14, 1.15],
          [23, 15, 1.15],
        ];
    const frondCount = this._tvMode ? 4 : 7;
    const sharedTrunkGeo = new THREE.CylinderGeometry(0.22, 0.38, 10.5, this._tvMode ? 5 : 8);
    const sharedFrondGeo = new THREE.ConeGeometry(0.85, 4.2, this._tvMode ? 3 : 4);
    if (this._tvMode) {
      // On TV: 2 instanced meshes total for ALL palm trunks & fronds (2 draw calls instead of 30!)
      const trunkInst = new THREE.InstancedMesh(sharedTrunkGeo, trunkMat, positions.length);
      const frondInst = new THREE.InstancedMesh(sharedFrondGeo, leafMat, positions.length * frondCount);
      const d = new THREE.Object3D();
      let fi = 0;
      positions.forEach(([x, z, sc], ti) => {
        const tilt = (Math.random() - 0.5) * 0.14;
        d.position.set(x, 5.25 * sc, z);
        d.rotation.set(0, 0, tilt);
        d.scale.set(sc, sc, sc);
        d.updateMatrix();
        trunkInst.setMatrixAt(ti, d.matrix);
        const cx = x + tilt * -4 * sc;
        const cy = 10.2 * sc;
        for (let i = 0; i < frondCount; i++) {
          const ang = (i / frondCount) * Math.PI * 2;
          d.position.set(cx + Math.cos(ang) * 1.6 * sc, cy + 0.25 * sc, z + Math.sin(ang) * 1.6 * sc);
          d.rotation.set(0, -ang, -Math.PI * 0.38);
          d.scale.set(sc, sc, sc);
          d.updateMatrix();
          frondInst.setMatrixAt(fi++, d.matrix);
        }
      });
      trunkInst.instanceMatrix.needsUpdate = true;
      frondInst.instanceMatrix.needsUpdate = true;
      trunkInst.matrixAutoUpdate = false;
      frondInst.matrixAutoUpdate = false;
      this.scene.add(trunkInst, frondInst);
      return;
    }
    for (const [x, z, sc] of positions) {
      const tree = new THREE.Group();
      tree.position.set(x, 0, z);
      const trunk = new THREE.Mesh(sharedTrunkGeo, trunkMat);
      trunk.scale.set(sc, sc, sc);
      trunk.position.y = 5.25 * sc;
      trunk.rotation.z = (Math.random() - 0.5) * 0.14;
      tree.add(trunk);

      const crown = new THREE.Group();
      crown.position.set(trunk.rotation.z * -4 * sc, 10.2 * sc, 0);
      for (let i = 0; i < frondCount; i++) {
        const ang = (i / frondCount) * Math.PI * 2;
        const frond = new THREE.Mesh(sharedFrondGeo, leafMat);
        frond.scale.set(sc, sc, sc);
        frond.position.set(Math.cos(ang) * 1.6 * sc, 0.25 * sc, Math.sin(ang) * 1.6 * sc);
        frond.rotation.z = -Math.PI * 0.38;
        frond.rotation.y = -ang;
        crown.add(frond);
      }
      tree.add(crown);
      this.palmFronds.push({ crown, phase: Math.random() * Math.PI * 2 });
      this.scene.add(tree);
    }
  }

  buildBallAndEffects() {
    // High-visibility tennis ball + soft ground shadow
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.115, 22, 16),
      new THREE.MeshStandardMaterial({
        color: 0xeaff3b,
        emissive: 0x99ad00,
        emissiveIntensity: 0.45,
        roughness: 0.38,
      })
    );
    this.ball.castShadow = true;
    this.scene.add(this.ball);

    this.ballShadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.16, 20),
      new THREE.MeshBasicMaterial({ color: 0x071a26, transparent: true, opacity: 0.42 })
    );
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ballShadow.position.y = 0.01;
    this.scene.add(this.ballShadow);

    // Glowing court bounce landing-zone marker
    this.landingRing = new THREE.Group();
    const ringOuter = new THREE.Mesh(
      new THREE.RingGeometry(0.46, 0.62, 36),
      new THREE.MeshBasicMaterial({ color: 0x52ffbe, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
    );
    ringOuter.rotation.x = -Math.PI / 2;
    const ringInner = new THREE.Mesh(
      new THREE.CircleGeometry(0.32, 28),
      new THREE.MeshBasicMaterial({ color: 0x52ffbe, transparent: true, opacity: 0.24, side: THREE.DoubleSide })
    );
    ringInner.rotation.x = -Math.PI / 2;
    ringInner.position.y = 0.004;
    this.landingOuterMat = ringOuter.material;
    this.landingInnerMat = ringInner.material;
    this.landingRing.add(ringOuter, ringInner);
    this.landingRing.position.y = 0.018;
    this.landingRing.visible = false;
    this.scene.add(this.landingRing);

    // Glowing luminous energy ball trail ribbon (color-coded by shot type!)
    this.trailMax = 28;
    this.trailPoints = [];
    const posArr = new Float32Array(this.trailMax * 2 * 3);
    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    const indices = [];
    for (let i = 0; i < this.trailMax - 1; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    tGeo.setIndex(indices);
    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.trailMesh = new THREE.Mesh(tGeo, this.trailMat);
    this.trailMesh.frustumCulled = false;
    this.scene.add(this.trailMesh);
  }

  clearTrail() {
    this.trailPoints = [];
    this.trailMesh.geometry.setDrawRange(0, 0);
  }

  setTrailColor(hex) {
    this.trailMat.color.set(hex);
  }

  pushTrailPoint(pos) {
    this.trailPoints.push(pos.clone());
    if (this.trailPoints.length > this.trailMax) this.trailPoints.shift();
    const n = this.trailPoints.length;
    if (n < 2) {
      this.trailMesh.geometry.setDrawRange(0, 0);
      return;
    }
    const attr = this.trailMesh.geometry.getAttribute('position');
    const arr = attr.array;
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const p = this.trailPoints[i];
      const next = this.trailPoints[Math.min(n - 1, i + 1)];
      const prev = this.trailPoints[Math.max(0, i - 1)];
      const tan = next.clone().sub(prev);
      if (tan.lengthSq() < 1e-6) tan.set(0, 0, -1);
      else tan.normalize();
      const side = new THREE.Vector3().crossVectors(tan, up);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      else side.normalize();
      const frac = i / (n - 1);
      const halfW = 0.015 + frac * 0.11;
      const l = p.clone().addScaledVector(side, -halfW);
      const r = p.clone().addScaledVector(side, halfW);
      const base = i * 6;
      arr[base] = l.x; arr[base + 1] = l.y; arr[base + 2] = l.z;
      arr[base + 3] = r.x; arr[base + 4] = r.y; arr[base + 5] = r.z;
    }
    attr.needsUpdate = true;
    this.trailMesh.geometry.setDrawRange(0, (n - 1) * 6);
  }

  spawnImpactBurst(worldPos, colorHex = 0xffe066, shake = 0.14) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.26, 28),
      new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.95, side: THREE.DoubleSide })
    );
    ring.position.copy(worldPos);
    ring.lookAt(this.camera.position);
    this.scene.add(ring);
    this.sparkRings.push({ mesh: ring, age: 0, life: 0.24 });
    this.shakeAmount = Math.max(this.shakeAmount, shake);
  }

  spawnSneakerDust(x, z) {
    const puff = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xe8f4f8, transparent: true, opacity: 0.55 })
    );
    puff.position.set(x + (Math.random() - 0.5) * 0.25, 0.08, z + (Math.random() - 0.5) * 0.25);
    this.scene.add(puff);
    this.dustPuffs.push({
      mesh: puff,
      vx: (Math.random() - 0.5) * 0.8,
      vy: 0.55 + Math.random() * 0.45,
      vz: (Math.random() - 0.5) * 0.8,
      age: 0,
      life: 0.36,
    });
  }

  triggerCrowdCheer(duration = 1.6) {
    this.cheerTimer = Math.max(this.cheerTimer, duration);
  }

  setLandingMarker(x, z, visible, inStrikeWindow = false, mode = 'normal') {
    this.landingRing.visible = visible;
    if (!visible) return;
    this.landingRing.position.set(x, 0.018, z);
    const col = mode === 'smash'
      ? 0xff7a2f
      : mode === 'net'
        ? 0x38e8ff
        : inStrikeWindow
          ? 0xffe14d
          : 0x52ffbe;
    this.landingOuterMat.color.setHex(col);
    this.landingInnerMat.color.setHex(col);
    const baseScale = mode === 'smash' ? 1.38 : mode === 'net' ? 1.15 : 1.0;
    const pulse = inStrikeWindow || mode === 'smash'
      ? (baseScale * (1.06 + 0.18 * Math.sin(performance.now() * 0.02)))
      : (baseScale * (0.95 + 0.06 * Math.sin(performance.now() * 0.008)));
    this.landingRing.scale.set(pulse, 1, pulse);
  }

  updateGripCameraGoal(playerX, playerZ) {
    if (this.splitScreen) {
      // Shift P1 slightly right within the left half-screen so left sidebar never obscures the racket!
      this.camGoalPos.set(playerX + 0.25, 1.78, playerZ + 3.05);
      this.camGoalTarget.set(playerX - 0.28, 1.18, playerZ - 0.15);
    } else {
      // Close-up 3/4 portrait camera showing the protagonist & live racket clearly on the open RIGHT side!
      this.camGoalPos.set(playerX + 0.35, 1.72, playerZ + 2.90);
      this.camGoalTarget.set(playerX - 0.72, 1.20, playerZ - 0.15);
    }
  }

  updateGripCameraGoal2(oppX, oppZ) {
    // Mirrored close-up portrait for P2 on the right half-screen (P2 faces +Z)!
    this.camGoalPos2.set(oppX - 0.55, 1.78, oppZ - 2.95);
    this.camGoalTarget2.set(oppX - 0.08, 1.18, oppZ + 0.15);
  }

  updateCameraGoal(playerX, playerZ, ballPos, inRally) {
    // Behind-the-player broadcast camera for P1 (+Z looking toward -Z; clamped inside perimeter wall ±18.6!)
    const camX = playerX * (this.splitScreen ? 0.56 : 0.48);
    const camZ = Math.min(18.5, Math.max(12.2, playerZ + (this.splitScreen ? 7.6 : 7.0)));
    const lobLift = ballPos && ballPos.y > 3.2 ? Math.min(1.6, (ballPos.y - 3.2) * 0.35) : 0;
    const camY = (this.splitScreen ? 5.25 : (inRally ? 4.95 : 5.35)) + lobLift * 0.4;
    this.camGoalPos.set(camX, camY, camZ);
    const lookX = playerX * 0.24 + (ballPos ? ballPos.x * 0.16 : 0);
    const lookY = (this.splitScreen ? 0.98 : 1.15) + lobLift * 0.55;
    const lookZ = ballPos ? Math.max(-5.5, Math.min(3.5, ballPos.z * 0.32 - 1.2)) : -1.8;
    this.camGoalTarget.set(lookX, lookY, lookZ);
  }

  updateCameraGoal2(oppX, oppZ, ballPos, inRally) {
    // Symmetric behind-the-player broadcast camera for P2 (-Z looking toward +Z across the net!)
    const camX = oppX * 0.56;
    const camZ = Math.max(-18.5, Math.min(-12.2, oppZ - 7.6));
    const lobLift = ballPos && ballPos.y > 3.2 ? Math.min(1.6, (ballPos.y - 3.2) * 0.35) : 0;
    const camY = 5.25 + lobLift * 0.4;
    this.camGoalPos2.set(camX, camY, camZ);
    const lookX = oppX * 0.24 + (ballPos ? ballPos.x * 0.16 : 0);
    const lookY = 0.98 + lobLift * 0.55;
    const lookZ = ballPos ? Math.min(5.5, Math.max(-3.5, ballPos.z * 0.32 + 1.2)) : 1.8;
    this.camGoalTarget2.set(lookX, lookY, lookZ);
  }

  render(dt) {
    const now = performance.now() * 0.001;

    // Gentle palm tree sway
    for (const p of this.palmFronds) {
      p.crown.rotation.z = Math.sin(now * 1.15 + p.phase) * 0.045;
    }

    // Subtle crowd bounce on points/winners
    if (this.cheerTimer > 0 && this.crowdInstanced) {
      this.cheerTimer = Math.max(0, this.cheerTimer - dt);
      const dummy = this._crowdDummy;
      const amp = Math.min(1, this.cheerTimer) * 0.22;
      for (let i = 0; i < this.crowdMeta.length; i++) {
        const m = this.crowdMeta[i];
        const hop = Math.abs(Math.sin(now * 8.5 + m.phase)) * amp;
        dummy.position.set(m.x, m.y + hop, m.z);
        dummy.updateMatrix();
        this.crowdInstanced.setMatrixAt(i, dummy.matrix);
      }
      this.crowdInstanced.instanceMatrix.needsUpdate = true;
    }

    // Update impact spark rings
    for (let i = this.sparkRings.length - 1; i >= 0; i--) {
      const s = this.sparkRings[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose();
        s.mesh.material.dispose();
        this.sparkRings.splice(i, 1);
      } else {
        const u = s.age / s.life;
        const sc = 0.7 + u * 3.4;
        s.mesh.scale.set(sc, sc, 1);
        s.mesh.material.opacity = (1 - u) * 0.95;
      }
    }

    // Update sneaker dust puffs
    for (let i = this.dustPuffs.length - 1; i >= 0; i--) {
      const p = this.dustPuffs[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        this.dustPuffs.splice(i, 1);
      } else {
        const u = p.age / p.life;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        const sc = 1 + u * 1.4;
        p.mesh.scale.set(sc, sc, sc);
        p.mesh.material.opacity = (1 - u) * 0.5;
      }
    }

    // Smooth camera follow + impact punch shake
    const smooth = 1 - Math.exp(-dt * 4.8);
    this.camPos.lerp(this.camGoalPos, smooth);
    this.camTarget.lerp(this.camGoalTarget, smooth);

    const shakeX = this.shakeAmount > 0.002 ? (Math.random() - 0.5) * this.shakeAmount : 0;
    const shakeY = this.shakeAmount > 0.002 ? (Math.random() - 0.5) * this.shakeAmount : 0;
    if (this.shakeAmount > 0.002) this.shakeAmount *= Math.exp(-dt * 14);

    this.camera.position.set(this.camPos.x + shakeX, this.camPos.y + shakeY, this.camPos.z);
    this.camera.lookAt(this.camTarget);

    const w = this._viewportW || Math.max(1, this.container.clientWidth);
    const h = this._viewportH || Math.max(1, this.container.clientHeight);

    // Update shadow map at most once per frame (disabled on TV mode for smooth 60fps on Mali-G31)
    this._frameCounter++;
    this.renderer.shadowMap.needsUpdate = !this._tvMode;

    if (!this.splitScreen) {
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.render(this.scene, this.camera);
    } else {
      this.camPos2.lerp(this.camGoalPos2, smooth);
      this.camTarget2.lerp(this.camGoalTarget2, smooth);
      this.camera2.position.set(this.camPos2.x - shakeX, this.camPos2.y + shakeY, this.camPos2.z);
      this.camera2.lookAt(this.camTarget2);

      const halfW = Math.floor(w / 2);
      this.renderer.setScissorTest(true);

      // Left half: Player 1 (near baseline, looking -Z)
      this.renderer.setViewport(0, 0, halfW, h);
      this.renderer.setScissor(0, 0, halfW, h);
      this.renderer.render(this.scene, this.camera);

      // Right half: Player 2 (far baseline, looking +Z) — reuses shadow map from left pass!
      this.renderer.shadowMap.needsUpdate = false;
      this.renderer.setViewport(halfW, 0, w - halfW, h);
      this.renderer.setScissor(halfW, 0, w - halfW, h);
      this.renderer.render(this.scene, this.camera2);
    }
  }
}
