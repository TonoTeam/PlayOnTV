import { VoiceStickMotionClient, DEFAULT_WS_URL, detectBrowserSupport } from './motion-sdk.js';
import { AirMouseController } from './air-mouse.js';
import { SixAxisTracker, TriadCalibrationWizard, SoundFX } from './game-shell.js';

const $ = (id) => document.getElementById(id);

const topbar = $('topbar');
const statusPill = $('status-pill');
const statusDot = $('status-dot');
const statusText = $('status-text');
const browserBanner = $('browser-banner');
const authBanner = $('auth-banner');
const authBannerText = $('auth-banner-text');
const authRetryBtn = $('auth-retry-btn');
const devicePopover = $('device-popover');
const btnDeviceClose = $('btn-device-close');
const btnPopoverReconnect = $('btn-popover-reconnect');
const btnPopoverCalib = $('btn-popover-calib');
const deviceTitle = $('device-title');
const deviceDesc = $('device-desc');
const deviceChips = $('device-chips');
const gamesGrid = $('games-grid');
const categoryBar = $('category-bar');
const catCount = $('cat-count');
const btnAirMouse = $('btn-air-mouse');
const airMouseDot = $('air-mouse-dot');
const airMouseText = $('air-mouse-text');
const btnLobbyCalib = $('btn-lobby-calib');
const btnAirTune = $('btn-air-tune');
const tuneDrawer = $('tune-drawer');
const btnTuneClose = $('btn-tune-close');
const btnResetGrip = $('btn-reset-grip');
const tuneX = $('tune-x');
const tuneY = $('tune-y');
const tuneXVal = $('tune-x-val');
const tuneYVal = $('tune-y-val');
const tuneInvX = $('tune-inv-x');
const tuneInvY = $('tune-inv-y');
const tuneLive = $('tune-live');
const toastStack = $('lobby-toast-stack');

// Hero Spotlight DOM
const heroSpotlight = $('hero-spotlight');
const heroImgA = $('hero-img-a');
const heroImgB = $('hero-img-b');
const heroHit = $('hero-hit');
const heroContent = $('hero-content');
const heroEyebrowText = $('hero-eyebrow-text');
const heroTitle = $('hero-title');
const heroDesc = $('hero-desc');
const heroMeta = $('hero-meta');
const heroCta = $('hero-cta');
const heroNextBtn = $('hero-next-btn');
const heroProgress = $('hero-progress');

// Recently Played DOM
const recentSection = $('recent-section');
const recentRow = $('recent-row');

const RECENT_KEY = 'voicestick_recent_games_v1';
const HERO_IDS = ['tennis', 'boxing', 'fishing'];
const HERO_INTERVAL_MS = 8000;
const THREE_ESM_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

const CATEGORY_LABELS = {
  all: '全部',
  action: '动作与球类',
  release: '投掷与蓄力',
  rhythm: '节奏与双持',
};

const GAME_ENTRY_MODULES = {
  tennis: './tennis/src/match/game.js',
  boxing: './boxing/src/game.js',
  fishing: './fishing/main.js',
};

const GAME_STAGE1_ASSETS = {
  tennis: ['./tennis/assets/Xbot.glb'],
  boxing: ['./tennis/assets/Xbot.glb'],
};

let catalog = null;
let devices = [];
let bridge = null;
let lastGamesRenderKey = '';
let activeCategory = 'all';
let airMouseActive = false;
let lobbySampleCount = 0;
let lobbyHz = 0;
let lobbyHzAt = performance.now();
let lastScrollAt = 0;
let lastStickEventAt = 0;
let lastFlickAt = 0;

// Hero state
let heroGames = [];
let heroIndex = 0;
let heroActiveLayer = 0;
let heroPaused = false;
let heroTimer = null;
let heroStayTimer = null;

// ============================================================================
// Input Mode Manager (html[data-input]: mouse | touch | stick)
// ============================================================================

const urlParams = new URLSearchParams(window.location.search);
const forcedStickMode = urlParams.get('input') === 'stick';

function setInputMode(mode) {
  if (forcedStickMode && mode !== 'stick') return;
  if (document.documentElement.dataset.input !== mode) {
    document.documentElement.dataset.input = mode;
  }
}

if (forcedStickMode) {
  setInputMode('stick');
}

window.addEventListener('touchstart', () => setInputMode('touch'), { passive: true });
window.addEventListener('mousemove', (ev) => {
  if (Math.abs(ev.movementX) + Math.abs(ev.movementY) < 4) return;
  if (performance.now() - lastStickEventAt > 5000 && !airMouseActive) {
    setInputMode('mouse');
  }
}, { passive: true });

window.addEventListener('scroll', () => {
  lastScrollAt = performance.now();
  if (topbar) {
    topbar.classList.toggle('is-scrolled', window.scrollY > 24);
  }
}, { passive: true });

// ============================================================================
// Toast Notifications (Zero Icons, Max 2 On-Screen)
// ============================================================================

function showLobbyToast(title, sub = '', tone = 'info') {
  if (!toastStack) return;
  while (toastStack.children.length >= 2) {
    toastStack.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = `lobby-toast ${tone}`;
  const titleEl = document.createElement('div');
  titleEl.className = 'lobby-toast-title';
  titleEl.textContent = title;
  el.appendChild(titleEl);
  if (sub) {
    const subEl = document.createElement('div');
    subEl.className = 'lobby-toast-sub';
    subEl.textContent = sub;
    el.appendChild(subEl);
  }
  toastStack.appendChild(el);
  const ttl = document.documentElement.dataset.input === 'stick' ? 6000 : 3800;
  setTimeout(() => el.remove(), ttl);
}

// ============================================================================
// Audio, Tracker, Air-Mouse & Calibration Wizard
// ============================================================================

const sfx = new SoundFX();
const tracker = new SixAxisTracker();
const airMouse = new AirMouseController({
  autoScroll: true,
  onClick: () => { sfx.chime(6); return true; },
  onSecondary: () => {
    sfx.tone({ freq: 520, duration: 0.08, gain: 0.1 });
    if (closeAllPopovers()) return false;
    handleBackNavigation();
    airMouse.center();
    return false;
  },
});

const calibWizard = new TriadCalibrationWizard({
  sfx,
  onComplete: (matrix) => {
    tracker.setGripMatrix(matrix, true);
    airMouse.center();
    showLobbyToast('握姿校准已完成', '大厅空中鼠标与全部游戏已同步生效', 'ok');
  },
});

function closeAllPopovers() {
  let closed = false;
  if (tuneDrawer && !tuneDrawer.hidden) {
    tuneDrawer.hidden = true;
    btnAirTune?.setAttribute('aria-expanded', 'false');
    closed = true;
  }
  if (devicePopover && !devicePopover.hidden) {
    devicePopover.hidden = true;
    statusPill?.setAttribute('aria-expanded', 'false');
    closed = true;
  }
  return closed;
}

function setAirMouseMode(enable, { persist = true } = {}) {
  airMouseActive = Boolean(enable);
  airMouse.setEnabled(airMouseActive);
  if (airMouseActive) {
    lastStickEventAt = performance.now();
    setInputMode('stick');
  } else if (!forcedStickMode) {
    setInputMode('mouse');
  }
  if (airMouseDot) airMouseDot.className = 'led ' + (airMouseActive ? 'live' : '');
  if (airMouseText) airMouseText.textContent = airMouseActive ? '体感鼠标：开' : '体感鼠标：关';
  if (btnAirMouse) btnAirMouse.classList.toggle('active', airMouseActive);
  if (persist) {
    try { localStorage.setItem('voicestick_lobby_airmouse', airMouseActive ? '1' : '0'); } catch {}
  }
  if (bridge?.authorized) {
    if (airMouseActive) {
      if (devices.length > 0) {
        bridge.assignRoles(['racket'], { racket: devices[0].id });
      } else {
        bridge.requestRoles(['racket'], { swingToJoin: false });
      }
    } else {
      bridge.release();
    }
  }
  renderDevices();
}

btnAirMouse?.addEventListener('click', () => {
  sfx.ensure();
  setAirMouseMode(!airMouseActive);
  showLobbyToast(
    airMouseActive ? '体感鼠标已开启' : '体感鼠标已关闭',
    airMouseActive ? '手腕指向选游戏，语音键确认，侧键返回或回中' : 'VoiceStick 已交还系统语音输入',
    airMouseActive ? 'ok' : 'info'
  );
});

btnLobbyCalib?.addEventListener('click', () => {
  sfx.ensure();
  closeAllPopovers();
  if (!airMouseActive) setAirMouseMode(true, { persist: false });
  calibWizard.show();
});

btnPopoverCalib?.addEventListener('click', () => {
  sfx.ensure();
  closeAllPopovers();
  if (!airMouseActive) setAirMouseMode(true, { persist: false });
  calibWizard.show();
});

btnPopoverReconnect?.addEventListener('click', () => {
  bridge?.connect();
  showLobbyToast('正在重新连接', '尝试连接本机 VoiceStick 服务');
});

statusPill?.addEventListener('click', () => {
  if (!devicePopover) return;
  const open = devicePopover.hidden;
  closeAllPopovers();
  devicePopover.hidden = !open;
  statusPill.setAttribute('aria-expanded', String(open));
});

btnDeviceClose?.addEventListener('click', () => closeAllPopovers());

function syncTuneUI() {
  if (tuneX) tuneX.value = String(Math.round(airMouse.pxPerDegX));
  if (tuneY) tuneY.value = String(Math.round(airMouse.pxPerDegY));
  if (tuneXVal) tuneXVal.textContent = String(Math.round(airMouse.pxPerDegX));
  if (tuneYVal) tuneYVal.textContent = String(Math.round(airMouse.pxPerDegY));
  if (tuneInvX) tuneInvX.checked = airMouse.invertX;
  if (tuneInvY) tuneInvY.checked = airMouse.invertY;
}
syncTuneUI();

btnAirTune?.addEventListener('click', () => {
  if (!tuneDrawer) return;
  const open = tuneDrawer.hidden;
  closeAllPopovers();
  tuneDrawer.hidden = !open;
  btnAirTune.setAttribute('aria-expanded', String(open));
  if (open) syncTuneUI();
});

btnTuneClose?.addEventListener('click', () => closeAllPopovers());

document.addEventListener('click', (ev) => {
  if (!ev.target.closest('.popover-panel, #btn-air-tune, #status-pill')) {
    closeAllPopovers();
  }
});

tuneDrawer?.querySelectorAll('.tune-chip[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    airMouse.applyPreset(btn.dataset.preset);
    tuneDrawer.querySelectorAll('.tune-chip[data-preset]').forEach((b) => b.classList.toggle('active', b === btn));
    syncTuneUI();
    showLobbyToast('手感预设已切换', `当前模式：${btn.textContent}`, 'ok');
  });
});

tuneX?.addEventListener('input', () => {
  airMouse.setConfig({ pxPerDegX: Number(tuneX.value) });
  if (tuneXVal) tuneXVal.textContent = tuneX.value;
});

tuneY?.addEventListener('input', () => {
  airMouse.setConfig({ pxPerDegY: Number(tuneY.value) });
  if (tuneYVal) tuneYVal.textContent = tuneY.value;
});

tuneInvX?.addEventListener('change', () => airMouse.setConfig({ invertX: tuneInvX.checked }));
tuneInvY?.addEventListener('change', () => airMouse.setConfig({ invertY: tuneInvY.checked }));

btnResetGrip?.addEventListener('click', () => {
  tracker.clearCalibration();
  airMouse.center();
  showLobbyToast('握姿矩阵已重置', '已恢复默认自适应握姿', 'warn');
});

// ============================================================================
// Recently Played Storage
// ============================================================================

function loadRecentList() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => x && typeof x.id === 'string') : [];
  } catch {
    return [];
  }
}

function recordRecentGame(gameId) {
  if (!gameId) return;
  try {
    const next = [{ id: gameId, ts: Date.now() }, ...loadRecentList().filter((x) => x.id !== gameId)].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
}

function formatRelativeTime(ts) {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return '刚刚游玩';
  if (diffMin < 60) return `上次 ${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `上次 ${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `上次 ${diffDay} 天前`;
}

function renderRecent() {
  if (!recentSection || !recentRow || !catalog) return;
  const recent = loadRecentList();
  const byId = new Map(catalog.games.map((g) => [g.id, g]));
  const items = recent.map((entry) => ({ entry, game: byId.get(entry.id) })).filter((x) => x.game && x.game.playable);
  if (items.length === 0) {
    recentSection.hidden = true;
    recentRow.innerHTML = '';
    return;
  }
  recentSection.hidden = false;
  recentRow.innerHTML = '';
  for (const { entry, game } of items) {
    const cell = buildGameCell(game, { eager: true, metaOverride: formatRelativeTime(entry.ts) });
    recentRow.appendChild(cell);
  }
}

// ============================================================================
// P0 / P1 Cover Art Lazy Loading (IntersectionObserver, Max Concurrency 4)
// ============================================================================

const MAX_COVER_CONCURRENCY = 4;
let activeCoverLoads = 0;
const coverQueue = [];
let p2WarmScheduled = false;

const coverObserver = typeof IntersectionObserver !== 'undefined'
  ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          coverObserver.unobserve(entry.target);
          enqueueCoverLoad(entry.target);
        }
      }
    }, {
      rootMargin: window.matchMedia('(min-width: 1600px)').matches ? '1000px 0px' : '600px 0px',
      threshold: 0.01,
    })
  : null;

function distToViewportCenter(el) {
  const rect = el.getBoundingClientRect();
  return Math.abs((rect.top + rect.height * 0.5) - window.innerHeight * 0.5);
}

function enqueueCoverLoad(cell) {
  if (!cell || cell.dataset.coverStarted === '1') return;
  coverQueue.push(cell);
  pumpCoverQueue();
}

function pumpCoverQueue() {
  // Drop items scrolled > 3 screens away before starting (and re-observe them)
  const dropDist = window.innerHeight * 3;
  for (let i = coverQueue.length - 1; i >= 0; i--) {
    const c = coverQueue[i];
    if (!c.isConnected) {
      coverQueue.splice(i, 1);
      continue;
    }
    if (distToViewportCenter(c) > dropDist && coverObserver) {
      coverQueue.splice(i, 1);
      coverObserver.observe(c);
    }
  }

  while (activeCoverLoads < MAX_COVER_CONCURRENCY && coverQueue.length > 0) {
    coverQueue.sort((a, b) => distToViewportCenter(a) - distToViewportCenter(b));
    const next = coverQueue.shift();
    if (next && next.isConnected && next.dataset.coverStarted !== '1') {
      loadCellCover(next);
    }
  }

  if (activeCoverLoads === 0 && coverQueue.length === 0) {
    scheduleP2IdleWarmup();
  }
}

async function decodeWithTimeout(img, timeoutMs = 8000) {
  if (typeof img.decode !== 'function') {
    await new Promise((resolve, reject) => {
      if (img.complete && img.naturalWidth > 0) return resolve();
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', reject, { once: true });
    });
    return;
  }
  await Promise.race([
    img.decode(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('decode-timeout')), timeoutMs)),
  ]);
}

async function loadCellCover(cell) {
  const img = cell.querySelector('.card__img');
  if (!img) return;
  cell.dataset.coverStarted = '1';
  activeCoverLoads++;

  const src = img.dataset.src || img.getAttribute('src');
  if (!src) {
    cell.classList.add('is-error');
    activeCoverLoads--;
    pumpCoverQueue();
    return;
  }

  const attempt = async (url) => {
    if (img.getAttribute('src') !== url) {
      img.src = url;
    }
    img.removeAttribute('data-src');
    if (img.complete && img.naturalWidth > 0) {
      return;
    }
    await decodeWithTimeout(img);
  };

  try {
    await attempt(src);
    cell.classList.add('is-loaded');
  } catch {
    // 1 retry after 1.5s
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const retryUrl = src + (src.includes('?') ? '&' : '?') + 'r=1';
      await attempt(retryUrl);
      cell.classList.add('is-loaded');
    } catch {
      cell.classList.add('is-error');
    }
  } finally {
    activeCoverLoads--;
    pumpCoverQueue();
  }
}

// ============================================================================
// P2 Shared 3D Runtime Idle Preloader (No WebGLContext in Lobby)
// ============================================================================

const preloadedLinks = new Set();

function addPreloadLink(rel, href, asType) {
  const key = `${rel}:${href}`;
  if (preloadedLinks.has(key)) return;
  preloadedLinks.add(key);
  const link = document.createElement('link');
  link.rel = rel;
  link.href = href;
  if (asType) link.as = asType;
  if (href.startsWith('http')) link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
}

function isNetworkAllowed(stage) {
  const conn = navigator.connection;
  if (!conn) return true;
  if (conn.saveData) return false;
  if (/^(slow-2g|2g)$/.test(conn.effectiveType || '')) return false;
  if ((stage === 'P2' || stage === 'B') && conn.effectiveType === '3g') return false;
  return true;
}

const runtimeState = {
  state: 'idle',
  ready: null,
};
window.__vs = window.__vs || {};
window.__vs.runtime = runtimeState;

function scheduleP2IdleWarmup() {
  if (p2WarmScheduled || runtimeState.state !== 'idle') return;
  if (document.visibilityState !== 'visible') return;
  if (!isNetworkAllowed('P2')) return;
  p2WarmScheduled = true;
  runtimeState.state = 'waiting';

  const run = () => {
    if (document.visibilityState !== 'visible' || !isNetworkAllowed('P2')) {
      p2WarmScheduled = false;
      runtimeState.state = 'idle';
      return;
    }
    if (performance.now() - lastScrollAt < 300) {
      setTimeout(run, 400);
      return;
    }
    runtimeState.state = 'warming';
    runtimeState.ready = warmSharedRuntime().then(() => {
      runtimeState.state = 'warm';
    }).catch(() => {
      runtimeState.state = 'idle';
    });
  };

  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 3000 });
  } else {
    setTimeout(run, 1200);
  }
}

async function warmSharedRuntime() {
  // Warm Three.js ESM module
  addPreloadLink('modulepreload', THREE_ESM_URL);

  // Gently warm any additional Hero posters
  for (let i = 1; i < heroGames.length; i++) {
    const cover = heroGames[i]?.cover;
    if (cover) {
      const preloadImg = new Image();
      preloadImg.decoding = 'async';
      preloadImg.src = cover;
    }
  }
}

// ============================================================================
// P3 Hover / Focus / Air-Mouse Dwell Per-Game Preloader (LRU 3, Concurrency 2)
// ============================================================================

const INTENT_DELAY = {
  mouse: { a: 150, b: 450 },
  focus: { a: 200, b: 500 },
  air: { a: 280, b: 650 },
};

const intentTimers = new Map();
const prefetchedStageB = new Set();
const lruGames = [];
const hotPrefetch = { id: null, ctl: null };

function touchLRU(id) {
  const idx = lruGames.indexOf(id);
  if (idx !== -1) lruGames.splice(idx, 1);
  lruGames.push(id);
  while (lruGames.length > 3) {
    const evicted = lruGames.shift();
    prefetchedStageB.delete(evicted);
  }
}

function prefetchStageA(id) {
  if (!id || !isNetworkAllowed('A')) return;
  const entry = GAME_ENTRY_MODULES[id];
  if (entry) addPreloadLink('modulepreload', entry);
}

async function prefetchStageB(id) {
  if (!id || prefetchedStageB.has(id) || !isNetworkAllowed('B')) return;
  const assets = GAME_STAGE1_ASSETS[id];
  if (!assets || assets.length === 0) return;

  hotPrefetch.ctl?.abort();
  const ctl = new AbortController();
  hotPrefetch.id = id;
  hotPrefetch.ctl = ctl;

  const list = assets.slice(0, 2);
  try {
    await Promise.allSettled(
      list.map((url) => fetch(url, {
        priority: 'low',
        mode: url.startsWith('http') ? 'cors' : 'same-origin',
        cache: 'force-cache',
        signal: ctl.signal,
      }).catch(() => {}))
    );
    if (!ctl.signal.aborted) {
      prefetchedStageB.add(id);
      touchLRU(id);
    }
  } catch {}
}

function scheduleGameIntent(id, kind) {
  if (!id) return;
  cancelGameIntent(id);
  if (kind === 'touch') {
    prefetchStageA(id);
    prefetchStageB(id);
    return;
  }
  const d = INTENT_DELAY[kind] || INTENT_DELAY.mouse;
  intentTimers.set(`${id}:a`, setTimeout(() => prefetchStageA(id), d.a));
  intentTimers.set(`${id}:b`, setTimeout(() => prefetchStageB(id), d.b));
}

function cancelGameIntent(id) {
  if (!id) return;
  clearTimeout(intentTimers.get(`${id}:a`));
  clearTimeout(intentTimers.get(`${id}:b`));
  intentTimers.delete(`${id}:a`);
  intentTimers.delete(`${id}:b`);
  if (hotPrefetch.id === id) {
    hotPrefetch.ctl?.abort();
    hotPrefetch.id = null;
    hotPrefetch.ctl = null;
  }
}

// Listen for Air-Mouse dwell custom event from shared/air-mouse.js
document.addEventListener('vs:aim-dwell', (ev) => {
  const target = ev.detail?.target || ev.target;
  const cell = target?.closest?.('.cell[data-id]');
  if (cell && cell.classList.contains('is-playable')) {
    scheduleGameIntent(cell.dataset.id, 'air');
  }
});

// ============================================================================
// Featured Hero Spotlight (5 Flagship 3D PBR Titles)
// ============================================================================

function initHero() {
  if (!catalog || !heroSpotlight || !heroProgress) return;
  const byId = new Map(catalog.games.map((g) => [g.id, g]));
  heroGames = HERO_IDS.map((id) => byId.get(id)).filter(Boolean);
  if (heroGames.length === 0) {
    heroGames = catalog.games.filter((g) => g.playable).slice(0, 5);
  }
  if (heroGames.length === 0) return;

  heroProgress.innerHTML = '';
  if (heroNextBtn) heroNextBtn.hidden = heroGames.length <= 1;
  if (heroProgress) heroProgress.hidden = heroGames.length <= 1;
  heroGames.forEach((g, idx) => {
    const seg = document.createElement('button');
    seg.className = 'hero-seg';
    seg.type = 'button';
    seg.role = 'tab';
    seg.setAttribute('aria-label', `切换到 ${g.title}`);
    seg.innerHTML = '<span class="hero-seg-track"><span class="hero-seg-fill"></span></span>';
    seg.addEventListener('click', (ev) => {
      ev.stopPropagation();
      selectHeroSlide(idx, { immediate: false });
    });
    heroProgress.appendChild(seg);
  });

  selectHeroSlide(0, { immediate: true });
}

function selectHeroSlide(nextIdx, { immediate = false } = {}) {
  if (heroGames.length === 0) return;
  heroIndex = ((nextIdx % heroGames.length) + heroGames.length) % heroGames.length;
  const game = heroGames[heroIndex];

  // Update progress segments & restart 8s linear animation
  const segs = heroProgress.querySelectorAll('.hero-seg');
  segs.forEach((seg, idx) => {
    const active = idx === heroIndex;
    seg.classList.remove('is-active');
    seg.setAttribute('aria-selected', String(active));
    if (active) {
      void seg.offsetWidth;
      seg.classList.add('is-active');
    }
  });

  // Crossfade poster image layers
  const incoming = heroActiveLayer === 0 ? heroImgB : heroImgA;
  const outgoing = heroActiveLayer === 0 ? heroImgA : heroImgB;
  if (immediate) {
    heroImgA.src = game.cover;
    heroImgA.classList.add('is-active');
    heroImgB.classList.remove('is-active');
    heroActiveLayer = 0;
  } else {
    incoming.src = game.cover;
    incoming.classList.add('is-active');
    outgoing.classList.remove('is-active');
    heroActiveLayer = heroActiveLayer === 0 ? 1 : 0;
  }

  // Update content block with staggered micro-transition
  const applyText = () => {
    heroEyebrowText.textContent = heroIndex === 0 ? '精选旗舰' : `精选推荐 · ${heroIndex + 1} / ${heroGames.length}`;
    heroTitle.textContent = game.title;
    heroDesc.textContent = game.description || '';
    heroHit.href = game.url;
    heroHit.setAttribute('aria-label', `进入 ${game.title}`);
    heroCta.href = game.url;
    heroCta.dataset.gameId = game.id;
    heroHit.dataset.gameId = game.id;

    const enoughDevices = devices.length >= (game.devicesRequired || 1);
    const catName = CATEGORY_LABELS[game.category] || '体感游戏';
    const devLabel = game.devicesRequired === 2
      ? (enoughDevices ? '双持设备已就绪' : '支持双持 / 键鼠')
      : (enoughDevices ? '体感设备已就绪' : '单人 / 键鼠可玩');

    heroMeta.innerHTML = [
      '<span class="meta-badge">3D PBR</span>',
      `<span class="meta-badge">${catName}</span>`,
      `<span class="meta-badge${enoughDevices ? ' ready' : ''}">${devLabel}</span>`,
    ].join('');
  };

  if (immediate) {
    applyText();
  } else {
    heroContent.classList.add('is-switching');
    setTimeout(() => {
      applyText();
      heroContent.classList.remove('is-switching');
    }, 60);
  }

  // Restart auto-advance & 1.2s Stage-A Hero prefetch
  restartHeroTimer();
  clearTimeout(heroStayTimer);
  heroStayTimer = setTimeout(() => prefetchStageA(game.id), 1200);
}

function restartHeroTimer() {
  clearTimeout(heroTimer);
  if (heroPaused || heroGames.length <= 1) return;
  heroTimer = setTimeout(() => {
    selectHeroSlide(heroIndex + 1);
  }, HERO_INTERVAL_MS);
}

function setHeroPaused(paused) {
  heroPaused = Boolean(paused);
  heroSpotlight?.classList.toggle('is-paused', heroPaused);
  if (heroPaused) {
    clearTimeout(heroTimer);
  } else {
    restartHeroTimer();
  }
}

heroSpotlight?.addEventListener('mouseenter', () => setHeroPaused(true));
heroSpotlight?.addEventListener('mouseleave', () => setHeroPaused(false));
heroSpotlight?.addEventListener('focusin', () => setHeroPaused(true));
heroSpotlight?.addEventListener('focusout', (ev) => {
  if (!heroSpotlight.contains(ev.relatedTarget)) setHeroPaused(false);
});

heroNextBtn?.addEventListener('click', (ev) => {
  ev.stopPropagation();
  selectHeroSlide(heroIndex + 1);
});

heroHit?.addEventListener('click', () => {
  if (heroHit.dataset.gameId) recordRecentGame(heroHit.dataset.gameId);
});

heroCta?.addEventListener('click', () => {
  if (heroCta.dataset.gameId) recordRecentGame(heroCta.dataset.gameId);
});

document.addEventListener('visibilitychange', () => {
  setHeroPaused(document.visibilityState !== 'visible');
});

// ============================================================================
// Game Grid Rendering
// ============================================================================

function computeEagerCount() {
  const w = window.innerWidth;
  const cols = w >= 1280 ? 3 : (w >= 640 ? 2 : 1);
  const gridTop = gamesGrid ? Math.max(0, gamesGrid.getBoundingClientRect().top) : 560;
  const remainingH = Math.max(240, window.innerHeight - gridTop);
  const approxRowH = 340;
  const rows = Math.max(1, Math.ceil(remainingH / approxRowH));
  return Math.min(6, cols * rows);
}

function buildGameCell(g, { eager = false, metaOverride = '' } = {}) {
  const li = document.createElement('li');
  li.className = `cell ${g.playable ? 'is-playable' : 'is-coming-soon'}`;
  li.dataset.id = g.id;
  if (!eager) li.dataset.lazy = '1';

  const enoughDevices = devices.length >= (g.devicesRequired || 1);
  const catLabel = CATEGORY_LABELS[g.category] || '体感';
  const primaryTag = (g.tags && g.tags[0]) ? g.tags[0] : '6 轴体感';
  const metaLine = metaOverride || `${catLabel} · ${primaryTag}`;

  const badges = [];
  if (g.playable) {
    if (g.devicesRequired === 2) {
      badges.push(`<span class="card__badge${enoughDevices ? ' ready' : ''}">${enoughDevices ? '双持就绪' : '双持'}</span>`);
    } else if (enoughDevices) {
      badges.push('<span class="card__badge ready">体感就绪</span>');
    } else {
      badges.push('<span class="card__badge">6 轴体感</span>');
    }
    if ((g.subtitle || '').includes('3D')) {
      badges.push('<span class="card__badge">3D PBR</span>');
    }
  } else {
    badges.push('<span class="card__badge soon">开发中</span>');
  }

  const linkHtml = g.playable
    ? `<a class="cell__link" href="${g.url}" aria-label="${g.title}"></a>`
    : '';

  const imgAttrs = eager
    ? `src="${g.cover}" fetchpriority="high" loading="eager"`
    : `data-src="${g.cover}"`;

  const ctaHtml = g.playable
    ? `<span class="card__cta"><span>开始</span><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8h9M8.5 3.5 13 8l-4.5 4.5"/></svg></span>`
    : '<span class="card__cta disabled">开发中</span>';

  li.innerHTML = `
    ${linkHtml}
    <article class="card">
      <div class="card__media">
        <img class="card__img" ${imgAttrs} alt="" width="1280" height="720" decoding="async" />
        <div class="card__fallback">${g.title}</div>
        <div class="card__vignette" aria-hidden="true"></div>
        <div class="card__badges" aria-hidden="true">${badges.join('')}</div>
      </div>
      <div class="card__info">
        <div class="card__text">
          <h3 class="card__title">${g.title}</h3>
          <div class="card__meta">${metaLine}</div>
        </div>
        ${ctaHtml}
      </div>
    </article>
  `;

  if (g.playable) {
    const link = li.querySelector('.cell__link');
    link?.addEventListener('click', () => recordRecentGame(g.id));
    link?.addEventListener('pointerenter', (ev) => {
      if (ev.pointerType === 'mouse') scheduleGameIntent(g.id, 'mouse');
    });
    link?.addEventListener('pointerleave', () => cancelGameIntent(g.id));
    link?.addEventListener('focus', () => scheduleGameIntent(g.id, 'focus'));
    link?.addEventListener('blur', () => cancelGameIntent(g.id));
    link?.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'touch') scheduleGameIntent(g.id, 'touch');
    }, { passive: true });
  }

  if (eager) {
    const img = li.querySelector('.card__img');
    if (img && img.complete && img.naturalWidth > 0) {
      li.classList.add('is-loaded');
    } else if (img) {
      li.dataset.coverStarted = '1';
      decodeWithTimeout(img).then(() => {
        li.classList.add('is-loaded');
      }).catch(() => {
        li.classList.add('is-error');
      });
    }
  } else if (coverObserver) {
    coverObserver.observe(li);
  } else {
    enqueueCoverLoad(li);
  }

  return li;
}

function renderGames({ animateFilter = false } = {}) {
  if (!catalog || !gamesGrid) return;
  const renderKey = `${devices.length}:${catalog.games.length}:${activeCategory}`;
  if (renderKey === lastGamesRenderKey) return;
  lastGamesRenderKey = renderKey;

  const list = activeCategory === 'all'
    ? catalog.games
    : catalog.games.filter((g) => g.category === activeCategory);

  if (catCount) {
    const playableCount = list.filter((g) => g.playable).length;
    catCount.textContent = activeCategory === 'all'
      ? `${playableCount} 款可玩`
      : `${list.length} 款`;
  }

  // Clear pending lazy queue for previous DOM nodes
  coverQueue.length = 0;

  const doRender = () => {
    gamesGrid.innerHTML = '';
    const eagerCount = computeEagerCount();
    const frag = document.createDocumentFragment();
    list.forEach((g, idx) => {
      frag.appendChild(buildGameCell(g, { eager: idx < eagerCount }));
    });
    gamesGrid.appendChild(frag);
    gamesGrid.classList.remove('is-filtering');
    if (activeCoverLoads === 0 && coverQueue.length === 0) {
      scheduleP2IdleWarmup();
    }
  };

  if (animateFilter) {
    gamesGrid.classList.add('is-filtering');
    setTimeout(doRender, 90);
  } else {
    doRender();
  }
}

categoryBar?.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.cat-pill');
  if (!btn) return;
  const nextCat = btn.dataset.cat || 'all';
  if (nextCat === activeCategory) return;
  activeCategory = nextCat;
  categoryBar.querySelectorAll('.cat-pill').forEach((el) => {
    el.classList.toggle('active', el === btn);
  });
  renderGames({ animateFilter: true });
});

// ============================================================================
// Spatial Navigation (Keyboard Arrows & Stick >180 deg/s Flick)
// ============================================================================

function getFocusableItems() {
  return Array.from(document.querySelectorAll(
    '.topbar-actions button:not([hidden]), #hero-cta, #hero-next-btn, #category-bar .cat-pill, #recent-row .cell__link, #games-grid .cell__link'
  )).filter((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
}

function moveSpatialFocus(dir) {
  const current = document.activeElement;
  if (current && heroSpotlight?.contains(current) && (dir === 'left' || dir === 'right')) {
    selectHeroSlide(heroIndex + (dir === 'right' ? 1 : -1));
    return true;
  }

  const items = getFocusableItems();
  if (items.length === 0) return false;
  if (!current || !items.includes(current)) {
    items[0].focus({ preventScroll: false });
    return true;
  }

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width * 0.5;
  const cy = curRect.top + curRect.height * 0.5;

  let best = null;
  let bestScore = Infinity;

  for (const el of items) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width * 0.5;
    const ey = r.top + r.height * 0.5;
    const dx = ex - cx;
    const dy = ey - cy;

    if (dir === 'right' && dx <= 8) continue;
    if (dir === 'left' && dx >= -8) continue;
    if (dir === 'down' && dy <= 8) continue;
    if (dir === 'up' && dy >= -8) continue;

    const primary = (dir === 'left' || dir === 'right') ? Math.abs(dx) : Math.abs(dy);
    const ortho = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
    if (ortho > primary * 1.15) continue;

    const score = primary + ortho * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    best.focus({ preventScroll: true });
    best.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    return true;
  }
  return false;
}

function handleBackNavigation() {
  const active = document.activeElement;
  if (active && gamesGrid?.contains(active)) {
    heroCta?.focus({ preventScroll: true });
    heroSpotlight?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (active && heroSpotlight?.contains(active)) {
    btnAirMouse?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

document.addEventListener('keydown', (ev) => {
  if (ev.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ev.target.tagName)) return;
  if (ev.key === 'Escape') {
    if (closeAllPopovers()) ev.preventDefault();
    return;
  }
  const map = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
  };
  const codeMap = {
    37: 'left',
    38: 'up',
    39: 'right',
    40: 'down',
  };
  const dir = map[ev.key] || codeMap[ev.keyCode];
  if (dir) {
    if (moveSpatialFocus(dir)) {
      ev.preventDefault();
    }
    return;
  }
  // Android TV remote OK / DPAD_CENTER (keyCode 23) or Enter on focused card/CTA
  if (ev.key === 'Enter' || ev.keyCode === 23 || ev.keyCode === 13) {
    const active = document.activeElement;
    if (!active || active === document.body) {
      const first = document.querySelector('#hero-cta, #games-grid .cell__link');
      if (first) {
        first.focus({ preventScroll: false });
        ev.preventDefault();
      }
    } else if (ev.keyCode === 23 && typeof active.click === 'function') {
      active.click();
      ev.preventDefault();
    }
  }
});

// ============================================================================
// Hardware Status & Connection Banners
// ============================================================================

function renderBrowserWarning() {
  const browser = detectBrowserSupport();
  if (!browser.supported) {
    browserBanner.hidden = false;
    browserBanner.innerHTML =
      `<div class="banner-body"><strong>当前浏览器（${browser.name}）不支持直连本机 VoiceStick</strong><br/>` +
      `Safari 会拦截 HTTPS 网页访问本机 WebSocket（<code>ws://127.0.0.1:47892</code>）。请使用 <strong>Google Chrome</strong> 或 <strong>Microsoft Edge</strong> 打开此页面。</div>`;
  } else {
    browserBanner.hidden = true;
    browserBanner.innerHTML = '';
  }
}

function renderDevices() {
  if (!deviceChips || !deviceTitle || !deviceDesc) return;
  deviceChips.innerHTML = '';

  if (!bridge?.authorized) {
    deviceTitle.textContent = '等待连接本机 VoiceStick App';
    deviceDesc.textContent = '支持 6 轴 VoiceStick（如 StickS3）。无设备时全部游戏均支持键盘/鼠标直接试玩。';
    const chip = document.createElement('span');
    chip.className = 'device-chip empty';
    chip.textContent = '未连接';
    deviceChips.appendChild(chip);
    return;
  }

  if (devices.length === 0) {
    deviceTitle.textContent = '尚未检测到 6 轴体感设备';
    deviceDesc.textContent = '请确认 StickS3 已开机并蓝牙连接桌面端。无设备时全部游戏均可使用键盘/鼠标直接试玩。';
    const chip = document.createElement('span');
    chip.className = 'device-chip empty';
    chip.textContent = '0 台 6 轴设备';
    deviceChips.appendChild(chip);
    return;
  }

  deviceTitle.textContent = `已检测到 ${devices.length} 台 6 轴设备就绪`;
  deviceDesc.textContent = airMouseActive
    ? '体感鼠标已开启：手腕控制光标，语音键确认，侧键返回或回中；点击顶栏可随时交还语音输入。'
    : '当前设备保持系统语音输入；开启顶栏「体感鼠标」即可隔空选游戏，或直接点击进入游戏。';

  for (const dev of devices) {
    const chip = document.createElement('span');
    chip.className = 'device-chip';
    const led = document.createElement('span');
    led.className = 'led live';
    led.setAttribute('aria-hidden', 'true');
    const nameEl = document.createElement('span');
    nameEl.textContent = dev.name != null ? String(dev.name) : '';
    chip.appendChild(led);
    chip.appendChild(nameEl);
    deviceChips.appendChild(chip);
  }
}

function setStatus(state, label) {
  const shortLabel =
    state === 'connected' ? (devices.length > 0 ? `已连接 · ${devices.length} 台` : '已连接') :
    state === 'connecting' || state === 'handshaking' ? '连接中' :
    state === 'auth_required' ? '等待授权' :
    state === 'auth_denied' ? '已拒绝' :
    state === 'superseded' ? '已在别处接管' : '未连接';

  statusText.textContent = shortLabel || label;
  statusDot.className = 'led ' + (
    state === 'connected' ? 'live' :
    state === 'auth_required' || state === 'connecting' || state === 'handshaking' ? 'warn' :
    state === 'auth_denied' ? 'err' : ''
  );

  if (state === 'auth_required') {
    authBanner.hidden = false;
    authBanner.className = 'banner info';
    authBannerText.innerHTML =
      '<strong>需要本机授权：</strong>请在电脑弹出的 <strong>VoiceStick</strong> 授权窗口中点击「允许」，本网站即可读取 6 轴体感与按键（不会访问麦克风）。';
    authRetryBtn.hidden = true;
  } else if (state === 'auth_denied') {
    authBanner.hidden = false;
    authBanner.className = 'banner err';
    authBannerText.innerHTML =
      '<strong>已拒绝授权：</strong>你拒绝了此网站访问 VoiceStick。如需重新授权，可点击右侧按钮再次发起请求。';
    authRetryBtn.hidden = false;
  } else if (state === 'superseded') {
    authBanner.hidden = false;
    authBanner.className = 'banner warn';
    authBannerText.innerHTML =
      '<strong>已在另一个标签页接管：</strong>本机 VoiceStick 体感连接当前由其他页面使用，点击右侧按钮可切回本页。';
    authRetryBtn.hidden = false;
  } else if (state === 'disconnected') {
    const browser = detectBrowserSupport();
    if (browser.supported) {
      authBanner.hidden = false;
      authBanner.className = 'banner warn';
      authBannerText.innerHTML =
        '<strong>未检测到 Stick 桌面端：</strong>启动电脑上的 VoiceStick App 可开启 6 轴体感，或直接使用键盘/鼠标畅玩全部游戏。';
      authRetryBtn.hidden = false;
    } else {
      authBanner.hidden = true;
    }
  } else if (state === 'connected') {
    authBanner.hidden = true;
  }
}

authRetryBtn?.addEventListener('click', () => {
  bridge?.connect();
});

// ============================================================================
// Boot
// ============================================================================

async function boot() {
  renderBrowserWarning();
  try {
    const res = await fetch('./games.json', { cache: 'no-store' });
    catalog = await res.json();
    catalog.games = Array.isArray(catalog.games) ? catalog.games.filter((g) => !g.hidden) : [];
  } catch {
    catalog = { wsUrl: DEFAULT_WS_URL, games: [] };
  }

  // Hide multi-category filter bar & redundant recent row when catalog is compact (<= 6 items)
  const catSticky = categoryBar?.closest('.category-sticky');
  if (catSticky) catSticky.hidden = catalog.games.length <= 6;
  const playableCount = catalog.games.filter((g) => g.playable).length;

  initHero();
  if (playableCount > 1) {
    renderRecent();
  } else if (recentSection) {
    recentSection.hidden = true;
  }
  renderDevices();
  renderGames();
  // Auto-focus primary CTA / first playable card so Android TV remote D-Pad + OK works immediately
  const initialFocus = document.querySelector('#hero-cta:not([hidden]), #games-grid .cell__link');
  if (initialFocus && (!document.activeElement || document.activeElement === document.body)) {
    try { initialFocus.focus({ preventScroll: true }); } catch {}
  }

  const wsUrl = urlParams.get('ws') || catalog.wsUrl || DEFAULT_WS_URL;
  const savedRemote = (() => {
    try { return localStorage.getItem('voicestick_lobby_airmouse') === '1'; } catch { return false; }
  })();
  const wantRemoteOnBoot = urlParams.get('remote') === '1' || savedRemote;

  bridge = new VoiceStickMotionClient({
    wsUrl,
    passive: true,
    roles: [],
    swingToJoin: false,
    onStatus(state, label) {
      if (state === 'disconnected' || state === 'auth_denied' || state === 'superseded') {
        devices = [];
      }
      setStatus(state, label);
      renderDevices();
      renderGames();
      if (heroGames.length > 0) selectHeroSlide(heroIndex, { immediate: true });
    },
    onWelcome() {
      if (wantRemoteOnBoot) {
        setAirMouseMode(true, { persist: false });
      }
    },
    onRoster(roster) {
      devices = Array.isArray(roster.devices) ? roster.devices : [];
      if (airMouseActive && devices.length > 0 && !roster.assignments?.racket) {
        bridge.assignRoles(['racket'], { racket: devices[0].id });
      }
      setStatus('connected', '已连接');
      renderDevices();
      renderGames();
      if (heroGames.length > 0) selectHeroSlide(heroIndex, { immediate: true });
    },
    onSample(sample) {
      lastStickEventAt = performance.now();
      setInputMode('stick');
      tracker.update(sample);
      const now = performance.now();
      lobbySampleCount++;
      if (now - lobbyHzAt >= 500) {
        lobbyHz = Math.round((lobbySampleCount * 1000) / (now - lobbyHzAt));
        lobbySampleCount = 0;
        lobbyHzAt = now;
        if (tuneLive && tuneDrawer && !tuneDrawer.hidden) {
          tuneLive.textContent = `实时：左右 ${Math.round(airMouse.telemetry.rawHoriz)}°/s · 上下 ${Math.round(airMouse.telemetry.rawVert)}°/s · dt ${airMouse.telemetry.dtMs}ms · ${lobbyHz}Hz`;
        }
      }
      if (calibWizard.open) {
        calibWizard.pushTracker(tracker, now);
        return;
      }
      if (airMouseActive) {
        airMouse.pushTracker(tracker, now);
        // Spatial flick navigation (>180 deg/s crisp flick)
        const hx = airMouse.telemetry.rawHoriz || 0;
        const vy = airMouse.telemetry.rawVert || 0;
        if (now - lastFlickAt > 340) {
          if (Math.abs(hx) > 180 && Math.abs(hx) > Math.abs(vy) * 1.6) {
            lastFlickAt = now;
            if (heroSpotlight?.contains(document.activeElement)) {
              selectHeroSlide(heroIndex + (hx > 0 ? -1 : 1));
            }
          }
        }
      }
    },
    onButton(msg) {
      lastStickEventAt = performance.now();
      setInputMode('stick');
      sfx.ensure();
      if (calibWizard.open && msg.action === 'down') {
        if (msg.button === 'primary') { calibWizard.advanceStep(tracker); return; }
        if (msg.button === 'secondary') { calibWizard.hide(); return; }
      }
      if (airMouseActive) {
        airMouse.pushButton(msg);
      }
    },
  });
  bridge.connect();
}

boot();
