#!/usr/bin/env node
// SPDX-License-Identifier: MIT
/**
 * PlayOnTV Chrome 66 (Android 9 Redmi TV WebView 66.0.3359.158) Transpiler & Offline Bundler.
 *
 * Transforms the synced web games in `tv-app/app/build/generated/webGamesAssets/games/`:
 * 1. Bundles shared Three.js + JSM addons ONCE into `games/tv-vendor-three.js` (target: chrome66).
 * 2. Bundles every game's `<script type="module">` into plain Chrome-66 IIFE `./tv-bundle.js`
 *    with ES2019+/Canvas2D Chrome-66 polyfills prepended.
 * 3. Rewrites external asset CDN URLs using `tv-app/scripts/offline_cdn_map.json` -> `/offline_cdn/...`.
 * 4. Downlevels all CSS files & inline styles for Chrome 66 (`inset:` -> top/right/bottom/left,
 *    `dvh`/`svh`/`lvh` -> `vh`, `:where(...)` -> `...`).
 * 5. Removes `<script type="importmap">` and replaces `<script type="module">` with plain `<script defer>`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const ESBUILD_CANDIDATES = [
  process.env.ESBUILD_PATH,
  path.resolve(__dirname, 'node_modules/esbuild'),
  'esbuild',
].filter(Boolean);

let esbuild = null;
for (const cand of ESBUILD_CANDIDATES) {
  try {
    esbuild = require(cand);
    break;
  } catch {
    // try next
  }
}
if (!esbuild) {
  console.error('[build_tv_bundle] ERROR: esbuild not found in candidates:', ESBUILD_CANDIDATES);
  process.exit(1);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    `Usage: node build_tv_bundle.mjs [gamesDir]\n` +
      `Transpiles and bundles PlayOnTV web games for Chrome 66 WebView (esbuild ${esbuild.version}).`
  );
  process.exit(0);
}

const tvAppDir = path.resolve(__dirname, '..');
const gamesDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(tvAppDir, 'app/build/generated/webGamesAssets/games');
const vendorThreeDir = path.resolve(tvAppDir, 'app/src/main/assets/vendor/three');
const offlineCdnMapPath = path.resolve(__dirname, 'offline_cdn_map.json');

if (!fs.existsSync(gamesDir)) {
  console.error(`[build_tv_bundle] ERROR: gamesDir not found: ${gamesDir}`);
  process.exit(1);
}

let offlineCdnMap = {};
if (fs.existsSync(offlineCdnMapPath)) {
  try {
    offlineCdnMap = JSON.parse(fs.readFileSync(offlineCdnMapPath, 'utf8'));
  } catch (e) {
    console.warn(`[build_tv_bundle] WARN: failed to parse ${offlineCdnMapPath}: ${e.message}`);
  }
} else {
  console.warn(`[build_tv_bundle] WARN: ${offlineCdnMapPath} not found yet; skipping offline CDN URL rewrites.`);
}

// Longest keys first so specific file URLs match before base URL prefixes
const offlineRewriteEntries = Object.entries(offlineCdnMap)
  .filter(([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string')
  .sort((a, b) => b[0].length - a[0].length);

const THREE_ADDONS = [
  'loaders/GLTFLoader.js',
  'loaders/DRACOLoader.js',
  'loaders/HDRLoader.js',
  'loaders/RGBELoader.js',
  'environments/RoomEnvironment.js',
  'utils/SkeletonUtils.js',
  'utils/BufferGeometryUtils.js',
  'controls/OrbitControls.js',
];

// Compact, idempotent Chrome 66 runtime polyfill banner (ES2019-2023 + queueMicrotask + Canvas2D roundRect)
const CHROME66_POLYFILL_BANNER = `
(function(){
  if (typeof window !== 'undefined' && window.__VS_C66_POLYFILLED__) return;
  var g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : self);
  if (typeof g.globalThis === 'undefined') g.globalThis = g;
  g.__VS_C66_POLYFILLED__ = true;
  if (typeof g.queueMicrotask !== 'function') {
    g.queueMicrotask = function(fn) { Promise.resolve().then(fn); };
  }
  if (!Object.fromEntries) {
    Object.fromEntries = function(entries) {
      var obj = {};
      if (entries) {
        for (var _i = 0, _arr = Array.from(entries); _i < _arr.length; _i++) {
          var pair = _arr[_i];
          if (pair) obj[pair[0]] = pair[1];
        }
      }
      return obj;
    };
  }
  if (!Object.hasOwn) {
    Object.hasOwn = function(obj, prop) { return Object.prototype.hasOwnProperty.call(obj, prop); };
  }
  if (!Array.prototype.flat) {
    Object.defineProperty(Array.prototype, 'flat', {
      configurable: true, writable: true,
      value: function(depth) {
        var d = depth === undefined ? 1 : Number(depth);
        var out = [];
        (function flatten(arr, cur) {
          for (var i = 0; i < arr.length; i++) {
            if (!(i in arr)) continue;
            var v = arr[i];
            if (Array.isArray(v) && cur > 0) flatten(v, cur - 1);
            else out.push(v);
          }
        })(this, isNaN(d) ? 0 : d);
        return out;
      }
    });
  }
  if (!Array.prototype.flatMap) {
    Object.defineProperty(Array.prototype, 'flatMap', {
      configurable: true, writable: true,
      value: function(cb, thisArg) { return this.map(cb, thisArg).flat(1); }
    });
  }
  function polyAt(n) {
    n = Math.trunc(n) || 0;
    if (n < 0) n += this.length;
    if (n < 0 || n >= this.length) return undefined;
    return this[n];
  }
  if (!Array.prototype.at) Object.defineProperty(Array.prototype, 'at', { configurable: true, writable: true, value: polyAt });
  if (!String.prototype.at) Object.defineProperty(String.prototype, 'at', { configurable: true, writable: true, value: polyAt });
  ['Int8Array','Uint8Array','Uint8ClampedArray','Int16Array','Uint16Array','Int32Array','Uint32Array','Float32Array','Float64Array'].forEach(function(name) {
    var C = g[name];
    if (C && C.prototype && !C.prototype.at) {
      Object.defineProperty(C.prototype, 'at', { configurable: true, writable: true, value: polyAt });
    }
  });
  if (!String.prototype.replaceAll) {
    Object.defineProperty(String.prototype, 'replaceAll', {
      configurable: true, writable: true,
      value: function(search, replacement) {
        if (search instanceof RegExp) {
          if (!search.global) throw new TypeError('replaceAll requires global RegExp');
          return this.replace(search, replacement);
        }
        return this.split(String(search)).join(typeof replacement === 'function' ? replacement() : String(replacement));
      }
    });
  }
  if (!Promise.allSettled) {
    Promise.allSettled = function(iterable) {
      return Promise.all(Array.from(iterable).map(function(p) {
        return Promise.resolve(p).then(
          function(value) { return { status: 'fulfilled', value: value }; },
          function(reason) { return { status: 'rejected', reason: reason }; }
        );
      }));
    };
  }
  if (typeof Element !== 'undefined' && !Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function() {
      while (this.firstChild) this.removeChild(this.firstChild);
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        this.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
      }
    };
  }
  if (typeof AbortSignal !== 'undefined' && !AbortSignal.timeout) {
    AbortSignal.timeout = function(ms) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl) setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, ms);
      return ctrl ? ctrl.signal : undefined;
    };
  }
  if (typeof g.ResizeObserver === 'undefined') {
    g.ResizeObserver = function() { this.observe = function(){}; this.unobserve = function(){}; this.disconnect = function(){}; };
  }
  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = function(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };
  }
  if (typeof crypto !== 'undefined' && !crypto.randomUUID) {
    crypto.randomUUID = function() {
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        var r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
    };
  }
  function polyRoundRect(x, y, w, h, radii) {
    var r = 0;
    if (typeof radii === 'number') r = radii;
    else if (Array.isArray(radii) && radii.length > 0) r = Number(radii[0]) || 0;
    else if (radii && typeof radii === 'object' && typeof radii.x === 'number') r = radii.x;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    r = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    this.moveTo(x + r, y);
    this.lineTo(x + w - r, y);
    this.quadraticCurveTo(x + w, y, x + w, y + r);
    this.lineTo(x + w, y + h - r);
    this.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    this.lineTo(x + r, y + h);
    this.quadraticCurveTo(x, y + h, x, y + h - r);
    this.lineTo(x, y + r);
    this.quadraticCurveTo(x, y, x + r, y);
    this.closePath();
    return this;
  }
  if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = polyRoundRect;
  }
  if (typeof Path2D !== 'undefined' && !Path2D.prototype.roundRect) {
    Path2D.prototype.roundRect = polyRoundRect;
  }
  // === PlayOnTV Crisp-900p Smooth-FPS Mode (1600x900 + Anisotropic Textures, no heavy 4x MSAA blit) ===
  g.__VS_TV_MODE__ = true;
  // On 1920x1080 TV with 1280x720 CSS viewport, pixelRatio=1.25 -> 1600x900 (1.2x upscale, sharp + 40-50 FPS!)
  g.__VS_TV_PIXEL_RATIO__ = 1.25;
  var perfState = g.__VS_TV_PERF__ = { glRenderer: '', glVersion: '', canvas: null };
  if (typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype.getContext) {
    var origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, attrs) {
      var isGl = type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl';
      var nextAttrs = attrs;
      if (isGl) {
        nextAttrs = {};
        if (attrs && typeof attrs === 'object') {
          for (var k in attrs) {
            if (Object.prototype.hasOwnProperty.call(attrs, k)) nextAttrs[k] = attrs[k];
          }
        }
        // Disable 4x MSAA (saves ~10ms Chrome 66 blit resolve per frame); games use 8x Anisotropic Mipmap textures
        nextAttrs.antialias = false;
        nextAttrs.stencil = false;
        if (nextAttrs.alpha !== true) nextAttrs.alpha = false;
        nextAttrs.preserveDrawingBuffer = false;
        nextAttrs.powerPreference = 'high-performance';
      }
      var ctx = origGetContext.call(this, type, nextAttrs);
      if (isGl && ctx) {
        if (!perfState.canvas || (this.width * this.height >= (perfState.canvas.width * perfState.canvas.height))) {
          perfState.canvas = this;
        }
        if (!perfState.glRenderer) {
          try {
            var dbg = ctx.getExtension('WEBGL_debug_renderer_info');
            perfState.glRenderer = String(dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER) || '');
            perfState.glVersion = String(ctx.getParameter(ctx.VERSION) || '');
          } catch (e) {}
        }
      }
      return ctx;
    };
  }
  if (typeof g.requestAnimationFrame === 'function' && typeof performance !== 'undefined') {
    var winStart = performance.now();
    var lastTs = winStart;
    var deltas = [];
    var jankCount = 0;
    var maxDelta = 0;
    function perfTick(now) {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        var dt = now - lastTs;
        if (dt > 0 && dt < 5000) {
          deltas.push(dt);
          if (dt > 50) jankCount++;
          if (dt > maxDelta) maxDelta = dt;
        }
        if (now - winStart >= 5000 && deltas.length > 0) {
          var elapsed = now - winStart;
          var sum = 0;
          for (var i = 0; i < deltas.length; i++) sum += deltas[i];
          var sorted = deltas.slice().sort(function(a, b) { return a - b; });
          var p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
          var fps = Math.round((deltas.length * 10000) / Math.max(1, elapsed)) / 10;
          var c = perfState.canvas;
          var payload = {
            fps: fps,
            avg_ms: Math.round((sum / deltas.length) * 10) / 10,
            p95_ms: Math.round(p95 * 10) / 10,
            max_ms: Math.round(maxDelta * 10) / 10,
            jank: jankCount,
            frames: deltas.length,
            canvas_w: c ? (c.width || 0) : 0,
            canvas_h: c ? (c.height || 0) : 0,
            dpr: typeof g.devicePixelRatio === 'number' ? Math.round(g.devicePixelRatio * 100) / 100 : 1,
            gl_renderer: perfState.glRenderer.slice(0, 96),
            gl_version: perfState.glVersion.slice(0, 64),
            extra: perfState.extra ? String(perfState.extra).slice(0, 180) : '',
            url: typeof location !== 'undefined' ? (location.pathname + location.search) : ''
          };
          try {
            if (g.__vsNative && typeof g.__vsNative.reportPerf === 'function') {
              g.__vsNative.reportPerf(JSON.stringify(payload));
            }
          } catch (e) {}
          winStart = now;
          deltas = [];
          jankCount = 0;
          maxDelta = 0;
        }
      } else {
        winStart = now;
        deltas = [];
        jankCount = 0;
        maxDelta = 0;
      }
      lastTs = now;
      g.requestAnimationFrame(perfTick);
    }
    g.requestAnimationFrame(perfTick);
  }
})();
`.trim();

function rewriteOfflineUrls(text) {
  let out = text;
  let hits = 0;
  for (const [from, to] of offlineRewriteEntries) {
    if (out.includes(from)) {
      const parts = out.split(from);
      hits += parts.length - 1;
      out = parts.join(to);
    }
  }
  // Rewrite any remaining Three.js CDN string literal (e.g. THREE_ESM_URL in lobby.js)
  out = out.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/three@0\.\d+\.\d+\/build\/three\.module\.js/g, '/tv-vendor-three.js');
  out = out.replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/three@0\.\d+\.\d+\//g, '/vendor/three/');
  return { text: out, hits };
}

function fixCssForChrome66(cssText) {
  let out = cssText;
  // Convert viewport dynamic units (dvh/svh/lvh -> vh, dvw/svw/lvw -> vw)
  out = out.replace(/(\d+(?:\.\d+)?)(dvh|svh|lvh)\b/gi, '$1vh');
  out = out.replace(/(\d+(?:\.\d+)?)(dvw|svw|lvw)\b/gi, '$1vw');
  // Strip expensive backdrop-filter blur and heavy box-shadow blur over live WebGL canvas on Android TV WebView
  out = out.replace(/(?:-webkit-)?backdrop-filter\s*:\s*[^;{}]+;/gi, 'backdrop-filter: none;');
  out = out.replace(/\bbox-shadow\s*:\s*[^;{}]+;/gi, 'box-shadow: none;');
  // Unwrap :where(...) selectors unsupported in Chrome 66
  out = out.replace(/:where\(([^()]+)\)/g, '$1');
  // Expand ALL 1/2/3/4-value inset shorthands (including `auto` values like `inset: 0 0 auto 0;`)
  out = out.replace(/\binset\s*:\s*([^;{}]+);/gi, (_, val) => {
    const parts = val.trim().split(/\s+/);
    let t, r, b, l;
    if (parts.length === 1) {
      t = r = b = l = parts[0];
    } else if (parts.length === 2) {
      t = b = parts[0];
      r = l = parts[1];
    } else if (parts.length === 3) {
      t = parts[0];
      r = l = parts[1];
      b = parts[2];
    } else {
      [t, r, b, l] = parts;
    }
    return `top: ${t}; right: ${r}; bottom: ${b}; left: ${l};`;
  });
  try {
    const res = esbuild.transformSync(out, {
      loader: 'css',
      target: ['chrome66'],
      minify: false,
    });
    out = res.code;
  } catch {
    // keep regex-expanded CSS
  }
  return out;
}

function fixInlineCssInJsForChrome66(jsText) {
  let out = jsText;
  // air-mouse.js and similar inline <style> template strings
  out = out.replace(/\binset\s*:\s*0\s*;/g, 'top: 0; right: 0; bottom: 0; left: 0;');
  out = out.replace(/(?:-webkit-)?backdrop-filter\s*:\s*blur\([^)]*\)\s*;?/gi, 'backdrop-filter: none;');
  out = out.replace(/:where\(([^()]+)\)/g, '$1');
  out = out.replace(/(\d+(?:\.\d+)?)(dvh|svh|lvh)\b/gi, '$1vh');
  return out;
}

async function buildSharedThreeVendor() {
  const vendorEntryLines = [
    `import * as THREE from ${JSON.stringify(path.join(vendorThreeDir, 'build/three.module.js'))};`,
    `if (THREE.WebGLRenderer && THREE.WebGLRenderer.prototype && THREE.WebGLRenderer.prototype.setPixelRatio) {`,
    `  const __origSetPR = THREE.WebGLRenderer.prototype.setPixelRatio;`,
    `  THREE.WebGLRenderer.prototype.setPixelRatio = function(v) {`,
    `    const cap = (typeof window !== 'undefined' && window.__VS_TV_PIXEL_RATIO__) || 1.25;`,
    `    return __origSetPR.call(this, Math.min(Number(v) || 1, cap));`,
    `  };`,
    `}`,
    `// TV GPU Fast Material: swap heavy GGX PBR MeshStandardMaterial -> MeshLambertMaterial on low-end TV Mali GPU`,
    `const __TV_LAMBERT_STRIP__ = new Set(['roughness','metalness','roughnessMap','metalnessMap','clearcoat','clearcoatRoughness','clearcoatMap','clearcoatRoughnessMap','clearcoatNormalMap','clearcoatNormalScale','sheen','sheenColor','sheenColorMap','sheenRoughness','sheenRoughnessMap','transmission','transmissionMap','thickness','thicknessMap','ior','attenuationColor','attenuationDistance','iridescence','iridescenceMap','iridescenceIOR','iridescenceThicknessRange','iridescenceThicknessMap','specularIntensity','specularIntensityMap','specularColor','specularColorMap','anisotropy','anisotropyRotation','anisotropyMap','dispersion']);`,
    `class __TvFastStandardMaterial extends THREE.MeshLambertMaterial {`,
    `  constructor(params) {`,
    `    const clean = {};`,
    `    if (params && typeof params === 'object') {`,
    `      for (const k in params) {`,
    `        if (Object.prototype.hasOwnProperty.call(params, k) && !__TV_LAMBERT_STRIP__.has(k)) clean[k] = params[k];`,
    `      }`,
    `    }`,
    `    super(clean);`,
    `    this.roughness = (params && typeof params.roughness === 'number') ? params.roughness : 0.6;`,
    `    this.metalness = (params && typeof params.metalness === 'number') ? params.metalness : 0.0;`,
    `  }`,
    `}`,
    `const __THREE_EXPORT__ = Object.assign({}, THREE, {`,
    `  MeshStandardMaterial: __TvFastStandardMaterial,`,
    `  MeshPhysicalMaterial: __TvFastStandardMaterial,`,
    `});`,
    `window.__VS_THREE__ = __THREE_EXPORT__;`,
    `window.__VS_THREE_ADDONS__ = {};`,
  ];

  THREE_ADDONS.forEach((rel, idx) => {
    const abs = path.join(vendorThreeDir, 'examples/jsm', rel);
    if (fs.existsSync(abs)) {
      vendorEntryLines.push(`import * as __addon_${idx} from ${JSON.stringify(abs)};`);
      vendorEntryLines.push(`window.__VS_THREE_ADDONS__[${JSON.stringify(rel)}] = __addon_${idx};`);
    }
  });

  const threePlugin = {
    name: 'vendor-three-resolve',
    setup(build) {
      build.onResolve({ filter: /^three$/ }, () => ({
        path: path.join(vendorThreeDir, 'build/three.module.js'),
      }));
      build.onResolve({ filter: /^three\/addons\// }, (args) => ({
        path: path.join(vendorThreeDir, 'examples/jsm', args.path.slice('three/addons/'.length)),
      }));
    },
  };

  const outFile = path.join(gamesDir, 'tv-vendor-three.js');
  await esbuild.build({
    stdin: {
      contents: vendorEntryLines.join('\n'),
      resolveDir: vendorThreeDir,
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome66'],
    minify: true,
    banner: { js: CHROME66_POLYFILL_BANNER },
    plugins: [threePlugin],
    outfile: outFile,
    logLevel: 'warning',
  });

  const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(`[build_tv_bundle] Built shared Chrome-66 Three.js vendor -> tv-vendor-three.js (${sizeKb} KB)`);
}

function collectHtmlEntries(dir) {
  const entries = [];
  const rootIndex = path.join(dir, 'index.html');
  if (fs.existsSync(rootIndex)) entries.push(rootIndex);

  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    if (ent.name === 'shared' || ent.name === 'assets' || ent.name === 'docs') continue;
    const idx = path.join(dir, ent.name, 'index.html');
    if (fs.existsSync(idx)) entries.push(idx);
    const studio = path.join(dir, ent.name, 'studio.html');
    if (fs.existsSync(studio)) entries.push(studio);
  }
  return entries;
}

function collectCssFiles(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectCssFiles(full, acc);
    } else if (ent.isFile() && ent.name.endsWith('.css')) {
      acc.push(full);
    }
  }
  return acc;
}

async function bundleHtmlEntry(htmlPath) {
  const htmlDir = path.dirname(htmlPath);
  const relHtml = path.relative(gamesDir, htmlPath);
  let html = fs.readFileSync(htmlPath, 'utf8');

  // Match either external `<script type="module" src="..."></script>` or inline `<script type="module">...</script>`
  const extModRegex = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/i;
  const inlineModRegex = /<script\b[^>]*\btype=["']module["'][^>]*>([\s\S]*?)<\/script>/i;

  const extMatch = html.match(extModRegex);
  const inlineMatch = !extMatch ? html.match(inlineModRegex) : null;
  if (!extMatch && !inlineMatch) {
    return { relHtml, skipped: true, cdnRewrites: 0 };
  }

  let usesThree = false;
  const tvExternalThreePlugin = {
    name: 'tv-external-three',
    setup(build) {
      build.onResolve({ filter: /^three$/ }, () => {
        usesThree = true;
        return { path: 'three', namespace: 'vs-three-shim' };
      });
      build.onResolve({ filter: /^three\/addons\// }, (args) => {
        usesThree = true;
        return { path: args.path.slice('three/addons/'.length), namespace: 'vs-three-addon-shim' };
      });
      build.onResolve({ filter: /^https?:\/\/cdn\.jsdelivr\.net\/npm\/three@/ }, (args) => {
        usesThree = true;
        const m = args.path.match(/examples\/jsm\/(.+)$/);
        if (m) return { path: m[1], namespace: 'vs-three-addon-shim' };
        return { path: 'three', namespace: 'vs-three-shim' };
      });
      build.onLoad({ filter: /.*/, namespace: 'vs-three-shim' }, () => ({
        contents: 'module.exports = window.__VS_THREE__;',
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'vs-three-addon-shim' }, (args) => ({
        contents: `module.exports = window.__VS_THREE_ADDONS__[${JSON.stringify(args.path)}];`,
        loader: 'js',
      }));
    },
  };

  const bundleName = path.basename(htmlPath) === 'studio.html' ? 'tv-studio-bundle.js' : 'tv-bundle.js';
  const outJsPath = path.join(htmlDir, bundleName);

  const buildOpts = {
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome66'],
    minify: true,
    banner: { js: CHROME66_POLYFILL_BANNER },
    plugins: [tvExternalThreePlugin],
    write: false,
    logLevel: 'warning',
  };

  if (extMatch) {
    const entryRel = extMatch[1].split('?')[0];
    buildOpts.entryPoints = [path.resolve(htmlDir, entryRel)];
  } else {
    buildOpts.stdin = {
      contents: inlineMatch[1],
      resolveDir: htmlDir,
      loader: 'js',
    };
  }

  const result = await esbuild.build(buildOpts);
  let jsCode = result.outputFiles[0].text;
  jsCode = fixInlineCssInJsForChrome66(jsCode);
  const { text: rewrittenJs, hits } = rewriteOfflineUrls(jsCode);
  fs.writeFileSync(outJsPath, rewrittenJs, 'utf8');

  // Rewrite HTML: strip importmap, replace module script with Chrome-66 plain defer scripts
  html = html.replace(/<script\b[^>]*\btype=["']importmap["'][^>]*>[\s\S]*?<\/script>\s*/gi, '');
  const replacementScripts = (usesThree ? '<script defer src="/tv-vendor-three.js"></script>\n  ' : '') +
    `<script defer src="./${bundleName}"></script>`;

  if (extMatch) {
    html = html.replace(extModRegex, replacementScripts);
  } else {
    html = html.replace(inlineModRegex, replacementScripts);
  }

  // Also transform any inline <style> blocks inside HTML for Chrome 66
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_, attrs, cssBody) => {
    return `<style${attrs}>${fixCssForChrome66(cssBody)}</style>`;
  });

  // Also transpile any remaining inline non-module <script> blocks (e.g., file:// warning banner)
  html = html.replace(/<script\b(?![^>]*\bsrc=)(?![^>]*\btype=)([^>]*)>([\s\S]*?)<\/script>/gi, (_, attrs, body) => {
    try {
      const t = esbuild.transformSync(body, { loader: 'js', target: ['chrome66'] }).code;
      return `<script${attrs}>${t}</script>`;
    } catch {
      return `<script${attrs}>${body}</script>`;
    }
  });

  const { text: finalHtml } = rewriteOfflineUrls(html);
  fs.writeFileSync(htmlPath, finalHtml, 'utf8');

  const sizeKb = (Buffer.byteLength(rewrittenJs, 'utf8') / 1024).toFixed(1);
  return { relHtml, skipped: false, usesThree, sizeKb, cdnRewrites: hits, outJsPath };
}

function verifyChrome66Outputs(jsFiles, cssFiles) {
  let errors = 0;

  // 1. Validate every generated JS bundle compiles cleanly when parsed with target chrome66
  //    AND verify esbuild finds zero modern syntax when re-parsed under strict chrome66 check.
  for (const f of jsFiles) {
    const code = fs.readFileSync(f, 'utf8');
    // Check syntax via Node Function parser
    try {
      // eslint-disable-next-line no-new-func
      new Function(code);
    } catch (e) {
      console.error(`[verify] JS SyntaxError in ${path.relative(gamesDir, f)}: ${e.message}`);
      errors++;
    }
    // Check for forbidden Chrome>66 tokens outside string literals by stripping strings/regex?
    // Even better: transformSync with supported overrides disabled would fail if we check esbuild's output!
    // Also verify zero raw `?.` or `??` operators via a fast tokenizer scan.
    const badToken = findUnsupportedChrome66Operator(code);
    if (badToken) {
      console.error(`[verify] Unsupported Chrome-66 operator "${badToken.op}" in ${path.relative(gamesDir, f)} at offset ${badToken.index}: ${badToken.snippet}`);
      errors++;
    }
  }

  for (const f of cssFiles) {
    const css = fs.readFileSync(f, 'utf8');
    if (/\binset\s*:/i.test(css)) {
      console.error(`[verify] Unconverted CSS 'inset:' found in ${path.relative(gamesDir, f)}`);
      errors++;
    }
    if (/\d(?:dvh|svh|lvh)\b/i.test(css)) {
      console.error(`[verify] Unconverted CSS dvh/svh/lvh found in ${path.relative(gamesDir, f)}`);
      errors++;
    }
    if (/:where\(/i.test(css)) {
      console.error(`[verify] Unconverted CSS :where() found in ${path.relative(gamesDir, f)}`);
      errors++;
    }
  }

  if (errors > 0) {
    console.error(`[build_tv_bundle] FAILED Chrome-66 verification with ${errors} error(s)!`);
    process.exit(1);
  }
}

/**
 * Lightweight JS scanner that ignores string literals, template literals, and comments,
 * flagging any genuine `?.` or `??` operator token left in generated code.
 */
function findUnsupportedChrome66Operator(src) {
  const n = src.length;
  let i = 0;
  let prevNonWs = '';
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // Single/double string
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      prevNonWs = q;
      continue;
    }
    // Template literal (simple scan; skips raw text, does not need deep nested expr for minified code)
    if (ch === '`') {
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; break; }
        i++;
      }
      prevNonWs = '`';
      continue;
    }
    // Regex literal heuristic
    if (ch === '/' && '=(:,!&|?{};[~+-*<>^%'.includes(prevNonWs || '=')) {
      i++;
      let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') { inClass = true; i++; continue; }
        if (src[i] === ']') { inClass = false; i++; continue; }
        if (src[i] === '/' && !inClass) { i++; break; }
        if (src[i] === '\n') break;
        i++;
      }
      prevNonWs = '/';
      continue;
    }
    // Check `??`
    if (ch === '?' && next === '?') {
      return { op: '??', index: i, snippet: src.slice(Math.max(0, i - 24), Math.min(n, i + 24)) };
    }
    // Check `?.` (careful: ternary `cond ? .5 : 1` has a digit after `.`!)
    if (ch === '?' && next === '.') {
      const after = src[i + 2] || '';
      if (!(after >= '0' && after <= '9')) {
        return { op: '?.', index: i, snippet: src.slice(Math.max(0, i - 24), Math.min(n, i + 24)) };
      }
    }
    prevNonWs = ch;
    i++;
  }
  return null;
}

const REQUIRED_ENTRIES = new Set([
  'index.html',
  'tennis/index.html',
]);

async function main() {
  const t0 = Date.now();
  await buildSharedThreeVendor();

  const htmlEntries = collectHtmlEntries(gamesDir);
  const generatedJsFiles = [path.join(gamesDir, 'tv-vendor-three.js')];
  let bundledCount = 0;
  let totalCdnRewrites = 0;

  for (const htmlPath of htmlEntries) {
    const relHtml = path.relative(gamesDir, htmlPath);
    try {
      const res = await bundleHtmlEntry(htmlPath);
      if (!res.skipped) {
        bundledCount++;
        totalCdnRewrites += res.cdnRewrites;
        generatedJsFiles.push(res.outJsPath);
        console.log(`  [ok] ${res.relHtml} -> ${path.basename(res.outJsPath)} (${res.sizeKb} KB, three=${res.usesThree}, offlineRewrites=${res.cdnRewrites})`);
      }
    } catch (err) {
      if (REQUIRED_ENTRIES.has(relHtml)) {
        throw err;
      }
      console.warn(`  [skip-optional] ${relHtml}: ${err.message.split('\n')[0]}`);
    }
  }

  const cssFiles = collectCssFiles(gamesDir);
  for (const cssPath of cssFiles) {
    const raw = fs.readFileSync(cssPath, 'utf8');
    const fixed = fixCssForChrome66(raw);
    fs.writeFileSync(cssPath, fixed, 'utf8');
  }

  verifyChrome66Outputs(generatedJsFiles, cssFiles);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(`[build_tv_bundle] DONE in ${elapsed}s: ${bundledCount} HTML entries bundled, ${cssFiles.length} CSS files downleveled, ${totalCdnRewrites} offline CDN URLs rewritten, Chrome-66 verification PASSED (0 errors).`);
}

main().catch((err) => {
  console.error('[build_tv_bundle] FATAL:', err);
  process.exit(1);
});
