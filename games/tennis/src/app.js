import * as THREE from 'three';
import { PACKS, DRILLS, sampleDrillPose, activePhaseAt } from './curriculum.js';
import { TrainingStudioScene } from './scene.js';
import { MotionBridgeClient, RacketPoseTracker, QuickSwingDetector, SimulatedIMU } from './imu.js';
import { StudioAudio } from './audio.js';
import { evaluateTrialQuality } from './quality.js';

// Parse URL params (?ws=ws://127.0.0.1:47892&token=...)
const params = new URLSearchParams(window.location.search);
const WS_URL = params.get('ws') || 'ws://127.0.0.1:47892';

// DOM refs
const $ = (id) => document.getElementById(id);
const viewport = $('viewport');
const wsDot = $('ws-dot');
const connStatus = $('conn-status');
const onboardingPanel = $('onboarding-panel');
const obKicker = $('ob-kicker');
const obTitle = $('ob-title');
const obDesc = $('ob-desc');
const obProgressWrap = $('ob-progress-wrap');
const obProgressBar = $('ob-progress-bar');
const deviceListEl = $('device-list');
const obPrimaryBtn = $('ob-primary-btn');
const obSecondaryBtn = $('ob-secondary-btn');
const studioDrawer = $('studio-drawer');
const packTabsEl = $('pack-tabs');
const drillListEl = $('drill-list');
const phaseHud = $('phase-hud');
const hudDirectionBadge = $('hud-direction-badge');
const hudDrillName = $('hud-drill-name');
const hudRepPill = $('hud-rep-pill');
const phaseTimelineEl = $('phase-timeline');
const hudLiveCue = $('hud-live-cue');
const countdownFlash = $('countdown-flash');
const controlCard = $('control-card');
const repRingFg = $('rep-ring-fg');
const ringCenterText = $('ring-center-text');
const nextDrillName = $('next-drill-name');
const btnRecordToggle = $('btn-record-toggle');
const btnCaptureMode = $('btn-capture-mode');
const btnMarkDirty = $('btn-mark-dirty');
const btnRecalibrate = $('btn-recalibrate');
const btnCameraView = $('btn-camera-view');
const btnSimMode = $('btn-sim-mode');
const btnMute = $('btn-mute');
const btnSaveDataset = $('btn-save-dataset');
const btnDownloadJsonl = $('btn-download-jsonl');
const btnToggleDrawer = $('btn-toggle-drawer');
const savedCountEl = $('saved-count');
const datasetSummaryEl = $('dataset-summary');
const hzReadout = $('hz-readout');
const qualityBadge = $('quality-badge');
const poseReadout = $('pose-readout');
const waveformCanvas = $('imu-waveform');
const waveCtx = waveformCanvas.getContext('2d');
const toastStack = $('toast-stack');

// Core subsystems
const studio = new TrainingStudioScene(viewport);
const audio = new StudioAudio();
const poseTracker = new RacketPoseTracker();
const quickSwing = new QuickSwingDetector();

// Application state
const state = {
  step: 1, // 1=bind device, 2=grip calibration, 3=swing to start, 4=training studio
  simMode: false,
  roster: null,
  boundDeviceId: null,
  boundDeviceName: null,
  streamingLive: false,

  // Step 2 calibration state
  calibSubStep: 'still', // 'still' | 'swing'
  calibStillSamples: [],
  calibSwingSamples: [],
  calibGravityMean: null,
  calibGyroBias: null,

  // Studio curriculum & recording state
  activePack: PACKS[0].id,
  activeDrillId: 'fh_cross',
  sessionId: `session-${new Date().toISOString().replace(/[:.]/g, '-')}`,
  captureMode: 'button', // 'button' (press StickS3 side button to start & stop) | 'auto' (timed loop)
  recordingLoop: false,
  recStage: 'idle', // 'idle' | 'countdown' | 'capturing' | 'manual_capturing' | 'rest'
  recStageStartMs: 0,
  lastButtonEventMs: 0,
  countdownSec: 3,
  lastCountdownShown: 0,
  lastPhaseCueId: null,
  currentTrialSamples: [],
  coachDemoTime: 0,

  // All collected trials (never delete raw — mark userDiscarded/suspectDirty cleanly)
  trials: [],

  // Telemetry & waveform ring buffer
  waveBuffer: [],
  sampleCounter: 0,
  hzTimer: performance.now(),
  currentHz: 0,
  recentPeakGyro: 0,
};

function toast(text, tone = 'neutral') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = text;
  toastStack.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function getActiveDrill() {
  return DRILLS.find((d) => d.id === state.activeDrillId) || DRILLS[0];
}

function getNextDrill(currentDrill) {
  const packDrills = DRILLS.filter((d) => d.pack === currentDrill.pack);
  const idx = packDrills.findIndex((d) => d.id === currentDrill.id);
  if (idx >= 0 && idx < packDrills.length - 1) return packDrills[idx + 1];
  const allIdx = DRILLS.findIndex((d) => d.id === currentDrill.id);
  return DRILLS[(allIdx + 1) % DRILLS.length];
}

function goodTrialsFor(drillId) {
  return state.trials.filter((t) => t.drillId === drillId && !t.userDiscarded);
}

function activeCounts() {
  let valid = 0;
  let suspect = 0;
  for (const t of state.trials) {
    if (t.userDiscarded) continue;
    if (t.quality?.suspectDirty) suspect++;
    else valid++;
  }
  return { valid, suspect, total: state.trials.filter((t) => !t.userDiscarded).length };
}

// ==================== STEP NAVIGATION & ONBOARDING ====================

function setStep(nextStep) {
  state.step = nextStep;
  stopRecordingLoop();

  for (let i = 1; i <= 4; i++) {
    const btn = $(`step-btn-${i}`);
    btn.classList.toggle('active', i === nextStep);
    btn.classList.toggle('done', i < nextStep);
  }
  $('step-badge-1').textContent = state.boundDeviceName ? `✓` : '';
  $('step-badge-2').textContent = poseTracker.calibrated ? `✓` : '';
  $('step-badge-3').textContent = nextStep === 4 ? `✓` : '';

  const inStudio = nextStep === 4;
  onboardingPanel.hidden = inStudio;
  studioDrawer.hidden = !inStudio;
  phaseHud.hidden = !inStudio;
  controlCard.hidden = !inStudio;
  studio.setMode(inStudio ? 'studio' : 'onboarding');

  if (nextStep === 1) renderStep1UI();
  else if (nextStep === 2) startGripCalibration();
  else if (nextStep === 3) renderStep3UI();
  else if (nextStep === 4) {
    renderCurriculumUI();
    renderActiveDrillHUD();
  }
}

function renderStep1UI() {
  obKicker.textContent = 'STEP 1 / 3 · 定位球拍设备';
  obProgressWrap.hidden = true;
  if (state.simMode) {
    obTitle.textContent = '模拟传感器已就绪';
    obDesc.textContent = '当前处于无硬件模拟模式（100 Hz 合成六轴流）。点击下方按钮进入握持姿态校准。';
    obPrimaryBtn.textContent = '下一步：握持姿态校准';
    obSecondaryBtn.textContent = '切回真实 StickS3';
    deviceListEl.innerHTML = `<button class="device-chip selected">SIM-STICK-S3 · 100Hz ✓</button>`;
    return;
  }

  const devices = state.roster?.devices || [];
  const prompt = state.roster?.swingPrompt;
  if (state.boundDeviceId && state.streamingLive) {
    obTitle.textContent = `已绑定球拍：${state.boundDeviceName}`;
    obDesc.textContent = '100 Hz 六轴体感数据已连通！确认握稳后进入下一步校准握持姿态。';
    obPrimaryBtn.textContent = '下一步：握持姿态校准';
    obSecondaryBtn.textContent = '重新挥拍换设备';
  } else if (prompt?.phase === 'listening') {
    obTitle.textContent = '拿稳 VoiceStick，轻挥一次绑定为球拍';
    obDesc.textContent = '正在监听全部已连接设备的体感信号，挥动你想当球拍的 StickS3 即可自动绑定。';
    obPrimaryBtn.textContent = '重新挥拍识别';
    obSecondaryBtn.textContent = '暂用模拟传感器体验';
  } else {
    obTitle.textContent = devices.length ? '挥动设备或点击下方选择球拍' : '等待 VoiceStick 设备连接…';
    obDesc.textContent = devices.length
      ? '你可以点「重新挥拍识别」轻挥绑定，或直接点击下方设备名绑定。'
      : '请在 PlayOnTV 首页连接蓝牙体感手柄、手机 IMU 或 DSU 手柄；也可先点右侧用模拟传感器完整体验流程。';
    obPrimaryBtn.textContent = '重新挥拍识别';
    obSecondaryBtn.textContent = '暂用模拟传感器体验';
  }

  deviceListEl.innerHTML = '';
  for (const dev of devices) {
    const btn = document.createElement('button');
    btn.className = `device-chip ${dev.id === state.boundDeviceId ? 'selected' : ''}`;
    btn.textContent = `${dev.name}${dev.id === state.boundDeviceId ? ' ✓' : ''}`;
    btn.addEventListener('click', () => {
      bridge.assignDevice(dev.id, 'racket');
      toast(`正在绑定 ${dev.name}…`);
    });
    deviceListEl.appendChild(btn);
  }
}

function startGripCalibration() {
  poseTracker.recenter();
  obKicker.textContent = 'STEP 2 / 3 · 确认握姿并回正';
  obTitle.textContent = 'USB 口朝下、屏幕朝自己、大拇指搭在语音键上';
  obDesc.textContent = '慢慢转动手腕核对画面里的球拍（绿色标记 = 你的屏幕面）。对准后按一下正面语音键（或点下方按钮）直接开练！';
  obProgressWrap.hidden = true;
  deviceListEl.innerHTML = '';
  obPrimaryBtn.textContent = '回正并进入训练室';
  obSecondaryBtn.textContent = '仅回正当前拍面 (R)';
}

function finishGripCalibration() {
  poseTracker.recenter();
  audio.bound();
  toast('已按当前握姿回正，进入训练室！', 'good');
  setStep(4);
}

function renderStep3UI() {
  obKicker.textContent = 'STEP 3 / 3 · 动作开启游戏';
  obTitle.textContent = '准备好了吗？轻挥一拍，立刻开启训练室！';
  obDesc.textContent = '就像比赛发球前一样，朝前干脆轻挥一次即可无感进入 3D 动作采集工作室。';
  obProgressWrap.hidden = true;
  deviceListEl.innerHTML = '';
  obPrimaryBtn.textContent = state.simMode ? '模拟挥拍开启训练' : '直接进入训练室';
  obSecondaryBtn.textContent = '重新校准握姿';
}

// ==================== CURRICULUM & RECORDING LOOP ====================

function renderCurriculumUI() {
  packTabsEl.innerHTML = '';
  for (const pack of PACKS) {
    const btn = document.createElement('button');
    btn.className = `pack-tab ${pack.id === state.activePack ? 'active' : ''}`;
    btn.textContent = pack.label;
    btn.title = pack.desc;
    btn.addEventListener('click', () => {
      state.activePack = pack.id;
      const first = DRILLS.find((d) => d.pack === pack.id);
      if (first) selectDrill(first.id);
      renderCurriculumUI();
    });
    packTabsEl.appendChild(btn);
  }

  drillListEl.innerHTML = '';
  for (const drill of DRILLS.filter((d) => d.pack === state.activePack)) {
    const doneCount = goodTrialsFor(drill.id).length;
    const item = document.createElement('button');
    item.className = `drill-item ${drill.id === state.activeDrillId ? 'active' : ''}`;
    item.innerHTML = `
      <div>
        <div class="drill-item-title">${drill.name}</div>
        <div class="drill-item-sub">${drill.durationSec.toFixed(1)}s · ${drill.phases.length} 个连贯阶段</div>
      </div>
      <span class="drill-item-count ${doneCount >= drill.defaultReps ? 'complete' : ''}">
        ${doneCount}/${drill.defaultReps}
      </span>
    `;
    item.addEventListener('click', () => selectDrill(drill.id));
    drillListEl.appendChild(item);
  }

  const c = activeCounts();
  savedCountEl.textContent = String(c.total);
  datasetSummaryEl.textContent = `已采 ${c.valid} 条干净 · ${c.suspect} 条疑似异常`;
}

function selectDrill(drillId) {
  stopRecordingLoop();
  state.activeDrillId = drillId;
  state.coachDemoTime = 0;
  studio.coachRibbon.clear();
  renderCurriculumUI();
  renderActiveDrillHUD();
}

function renderActiveDrillHUD() {
  const drill = getActiveDrill();
  const doneCount = goodTrialsFor(drill.id).length;
  const next = getNextDrill(drill);

  hudDrillName.textContent = drill.name;
  hudDirectionBadge.textContent = drill.directionBadge || '';
  hudDirectionBadge.hidden = !drill.directionBadge;
  hudRepPill.textContent = `${doneCount} / ${drill.defaultReps}`;
  hudLiveCue.textContent = state.captureMode === 'button' ? '按正面语音键开始采集' : '按空格开始自动连采';
  $('step-4-label').textContent = `动作采集 (${doneCount}/${drill.defaultReps})`;

  phaseTimelineEl.innerHTML = '';
  for (const ph of drill.phases) {
    const seg = document.createElement('div');
    seg.className = `phase-seg ${ph.isSwingTarget ? 'swing-target' : ''}`;
    seg.dataset.phaseId = ph.id;
    seg.style.flexGrow = String(Math.max(0.15, ph.end - ph.start));
    seg.innerHTML = `<div class="phase-seg-fill"></div><span>${ph.label}</span>`;
    phaseTimelineEl.appendChild(seg);
  }

  // Update circular progress ring
  const pct = Math.min(1, doneCount / drill.defaultReps);
  const circumference = 213.6;
  repRingFg.style.strokeDashoffset = String(circumference * (1 - pct));
  ringCenterText.textContent = `${doneCount}/${drill.defaultReps}`;
  nextDrillName.textContent = next.name;
  studio.setFloorArrow(drill.floorArrow);
  const contactPose = drill.shot ? sampleDrillPose(drill, drill.shot.contactT ?? 0.58) : null;
  studio.setShotPreview(drill.shot, contactPose);
  updateRecordButtonLabel();
}

function updatePhaseTimelineProgress(progress) {
  const drill = getActiveDrill();
  const segs = phaseTimelineEl.querySelectorAll('.phase-seg');
  drill.phases.forEach((ph, idx) => {
    const seg = segs[idx];
    if (!seg) return;
    const fill = seg.querySelector('.phase-seg-fill');
    const isActive = progress >= ph.start && progress < ph.end;
    seg.classList.toggle('active', isActive);
    const pct = progress <= ph.start ? 0 : progress >= ph.end ? 100 : ((progress - ph.start) / (ph.end - ph.start)) * 100;
    fill.style.width = `${pct.toFixed(1)}%`;
  });
}

function updateRecordButtonLabel() {
  const isRec = state.recStage === 'manual_capturing' || state.recStage === 'capturing';
  phaseHud.classList.toggle('recording', isRec);
  studioDrawer.classList.toggle('dimmed', isRec);
  if (state.captureMode === 'button') {
    btnCaptureMode.textContent = '按停模式';
    if (state.recStage === 'manual_capturing') {
      btnRecordToggle.textContent = '⏹ 结束采集';
      btnRecordToggle.classList.add('recording');
    } else {
      btnRecordToggle.textContent = '🔘 语音键开始';
      btnRecordToggle.classList.remove('recording');
    }
  } else {
    btnCaptureMode.textContent = '定时模式';
    if (state.recordingLoop) {
      btnRecordToggle.textContent = '⏹ 停止连采';
      btnRecordToggle.classList.add('recording');
    } else {
      btnRecordToggle.textContent = '▶ 开始连采';
      btnRecordToggle.classList.remove('recording');
    }
  }
}

function toggleManualButtonCapture() {
  if (!state.streamingLive && !state.simMode) {
    toast('请先连接 StickS3 或开启右上角「模拟传感器」', 'warn');
    return;
  }
  audio.ensureContext();
  const now = performance.now();
  if (state.recStage === 'manual_capturing') {
    // Require at least 0.35s so accidental double-tap does not create empty 0-frame trials
    if (now - state.recStageStartMs < 350) return;
    finishCapturingRep({ manual: true });
  } else {
    // Auto-advance drill if previous drill already hit target reps
    const drill = getActiveDrill();
    if (goodTrialsFor(drill.id).length >= drill.defaultReps) {
      const next = getNextDrill(drill);
      toast(`「${drill.name}」已满 ${drill.defaultReps} 组，已切到下一项：${next.name}`, 'good');
      state.activeDrillId = next.id;
      state.activePack = next.pack;
      renderCurriculumUI();
      renderActiveDrillHUD();
    }
    state.recordingLoop = false;
    state.recStage = 'manual_capturing';
    state.recStageStartMs = now;
    state.lastPhaseCueId = null;
    state.currentTrialSamples = [];
    poseTracker.recenterYaw();
    countdownFlash.hidden = true;
    studio.coachRibbon.clear();
    audio.go();
    hudLiveCue.textContent = '🔴 正在采集！按你自己的节奏做完整个连贯动作，做完再按一次语音键结束';
    updateRecordButtonLabel();
  }
}

function startRecordingLoop() {
  if (state.captureMode === 'button') {
    toggleManualButtonCapture();
    return;
  }
  if (!state.streamingLive && !state.simMode) {
    toast('请先连接 StickS3 或开启右上角「模拟传感器」', 'warn');
    return;
  }
  audio.ensureContext();
  state.recordingLoop = true;
  updateRecordButtonLabel();
  beginNextRepCountdown();
}

function stopRecordingLoop() {
  state.recordingLoop = false;
  state.recStage = 'idle';
  state.currentTrialSamples = [];
  countdownFlash.hidden = true;
  updateRecordButtonLabel();
}

function beginNextRepCountdown() {
  if (!state.recordingLoop) return;
  const drill = getActiveDrill();
  const doneCount = goodTrialsFor(drill.id).length;
  if (doneCount >= drill.defaultReps) {
    const next = getNextDrill(drill);
    toast(`「${drill.name}」已集满 ${drill.defaultReps} 组，自动切到下一项：${next.name}`, 'good');
    state.activeDrillId = next.id;
    state.activePack = next.pack;
    renderCurriculumUI();
    renderActiveDrillHUD();
  }
  state.recStage = 'countdown';
  state.recStageStartMs = performance.now();
  state.countdownSec = 2; // crisp 2-second beat between reps
  state.lastCountdownShown = 0;
  studio.coachRibbon.clear();
  hudLiveCue.textContent = '回到起始准备站姿，跟着节拍同步模仿教练…';
}

function beginCapturingRep() {
  state.recStage = 'capturing';
  state.recStageStartMs = performance.now();
  state.lastPhaseCueId = null;
  state.currentTrialSamples = [];
  countdownFlash.hidden = true;
  audio.go();
  hudLiveCue.textContent = '🔴 正在同步录制 100 Hz 六轴动作序列！';
}

function finishCapturingRep({ manual = false } = {}) {
  const drill = getActiveDrill();
  const priorClean = state.trials.filter(
    (t) => t.drillId === drill.id && !t.userDiscarded && !t.quality?.suspectDirty
  );

  const actualDurationSec = state.currentTrialSamples.length >= 2
    ? Number((state.currentTrialSamples[state.currentTrialSamples.length - 1].t).toFixed(3))
    : drill.durationSec;

  const trial = {
    trialId: `${drill.id}-${Date.now()}`,
    sessionId: state.sessionId,
    recordedAt: new Date().toISOString(),
    deviceId: state.simMode ? 'SIM-STICK-S3' : (state.boundDeviceId || 'unknown'),
    deviceName: state.simMode ? 'SIM-STICK-S3' : (state.boundDeviceName || 'unknown'),
    synthetic: state.simMode,
    captureMode: manual ? 'button_start_stop' : 'timed_metronome',
    trimStartMs: manual ? 80 : 0,
    trimEndMs: manual ? 80 : 0,
    pack: drill.pack,
    drillId: drill.id,
    drillName: drill.name,
    kind: drill.kind,
    durationSec: actualDurationSec,
    expectedDurationSec: drill.durationSec,
    phases: drill.phases.map(({ id, label, start, end }) => ({ id, label, start, end })),
    calibration: poseTracker.getCalibrationMetadata(),
    userDiscarded: false,
    samples: state.currentTrialSamples,
  };

  // For quality check in button mode, trim the 80ms thumb-click edge vibration
  const evalSamples = manual
    ? trial.samples.filter((s) => s.t >= 0.08 && s.t <= Math.max(0.16, actualDurationSec - 0.08))
    : trial.samples;
  const quality = evaluateTrialQuality({ ...trial, samples: evalSamples.length >= 20 ? evalSamples : trial.samples }, drill, priorClean);
  trial.quality = quality;
  state.trials.push(trial);
  state.currentTrialSamples = [];

  if (quality.suspectDirty) {
    const reason = quality.flags.map((f) => f.label).join('；');
    qualityBadge.className = 'quality-badge warn';
    qualityBadge.textContent = `⚠️ ${quality.flags[0].label}`;
    toast(`疑似失误样本已标记：${reason}（按 Z 可直接废除重录）`, 'warn');
    audio.repComplete(false);
  } else {
    qualityBadge.className = 'quality-badge good';
    qualityBadge.textContent = `MATCH ${quality.matchPercent}% · ${actualDurationSec.toFixed(1)}s 已录入`;
    audio.repComplete(true);
  }

  renderCurriculumUI();
  renderActiveDrillHUD();

  if (manual) {
    state.recStage = 'idle';
    updateRecordButtonLabel();
    const doneNow = goodTrialsFor(drill.id).length;
    const next = getNextDrill(drill);
    hudLiveCue.textContent = doneNow >= drill.defaultReps
      ? `🎉 「${drill.name}」已满 ${drill.defaultReps} 组！再按语音键自动开始下一项：${next.name}`
      : (quality.suspectDirty
        ? '⚠️ 上一条疑似异常（按侧面副键或 Z 废除），站稳后按语音键开始下一组'
        : `✓ 已录入 (${actualDurationSec.toFixed(1)}s)！站稳后随时按一次语音键开始第 ${doneNow + 1} 组`);
  } else {
    // Short rest before next rep
    state.recStage = 'rest';
    state.recStageStartMs = performance.now();
    hudLiveCue.textContent = quality.suspectDirty
      ? '⚠️ 上一条疑似异常（按 Z 废除），1.4 秒后自动下一组…'
      : '✓ 已录入！放松回位，准备下一组…';
  }
}

function discardLastTrial() {
  for (let i = state.trials.length - 1; i >= 0; i--) {
    if (!state.trials[i].userDiscarded) {
      state.trials[i].userDiscarded = true;
      state.trials[i].discardReason = 'user_marked_mistake';
      toast(`已废除上一条「${state.trials[i].drillName}」并记入脏数据日志`, 'warn');
      qualityBadge.className = 'quality-badge neutral';
      qualityBadge.textContent = '上条已废除';
      renderCurriculumUI();
      renderActiveDrillHUD();
      return;
    }
  }
  toast('目前没有可废除的样本', 'neutral');
}

// ==================== DATASET SERIALIZATION & SAVE ====================

function buildJSONLPayload() {
  const header = {
    recordType: 'session_header',
    formatVersion: 1,
    sessionId: state.sessionId,
    createdAt: new Date().toISOString(),
    calibration: poseTracker.getCalibrationMetadata(),
    totalTrials: state.trials.length,
    activeTrials: state.trials.filter((t) => !t.userDiscarded).length,
  };
  const lines = [JSON.stringify(header)];
  for (const t of state.trials) {
    lines.push(JSON.stringify({ recordType: 'trial', ...t }));
  }
  return lines.join('\n') + '\n';
}

async function saveDatasetToHost() {
  if (!state.trials.length) {
    toast('还没有采集到任何样本，先录几组吧！', 'warn');
    return;
  }
  const filename = `${state.sessionId}.jsonl`;
  const body = buildJSONLPayload();
  try {
    const resp = await fetch(`/api/datasets?name=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body,
    });
    const data = await resp.json();
    if (resp.ok && data.ok) {
      toast(`数据集已保存到本机：${data.name} (${(data.bytes / 1024).toFixed(1)} KB)`, 'good');
      return;
    }
    throw new Error(data.error || 'save failed');
  } catch {
    downloadDatasetJSONL();
    toast('本地接口未响应，已改为浏览器直接下载 JSONL 备份', 'warn');
  }
}

function downloadDatasetJSONL() {
  if (!state.trials.length) {
    toast('还没有采集到任何样本', 'warn');
    return;
  }
  const blob = new Blob([buildJSONLPayload()], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.sessionId}.jsonl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ==================== IMU SAMPLE INGESTION ====================

function handleIMUSample(sample) {
  state.sampleCounter++;
  const now = performance.now();
  if (now - state.hzTimer >= 1000) {
    state.currentHz = Math.round((state.sampleCounter * 1000) / (now - state.hzTimer));
    state.sampleCounter = 0;
    state.hzTimer = now;
    hzReadout.textContent = `${state.currentHz} Hz`;
  }

  const orient = poseTracker.update(sample);
  const [gx, gy, gz] = sample.gyro;
  const [ax, ay, az] = sample.accel;
  const gyroSpeed = Math.hypot(gx, gy, gz);
  const accelMag = Math.hypot(ax, ay, az);
  state.recentPeakGyro = Math.max(state.recentPeakGyro * 0.96, gyroSpeed);

  state.waveBuffer.push({ gx, gy, gz, accelMag });
  if (state.waveBuffer.length > 180) state.waveBuffer.shift();

  // Update Player Ghost 3D pose
  studio.updatePlayer(orient, gyroSpeed, poseTracker.liftOffset);

  // Readout face yaw angle
  const faceNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(orient);
  const faceDeg = Math.round((Math.atan2(faceNormal.x, faceNormal.z) * 180) / Math.PI);
  poseReadout.textContent = `拍面 ${faceDeg}° · 峰值 ${Math.round(state.recentPeakGyro)}°/s`;

  // Step 2: Live preview — no auto-calibration bias poisoning! User confirms with voice button or button click.
  if (state.step === 2) {
    return;
  }

  // Step 3: Gesture-to-start
  if (state.step === 3) {
    const sw = quickSwing.push(sample);
    if (sw) {
      audio.bound();
      toast('检测到开局挥拍，欢迎进入动作训练室！', 'good');
      setStep(4);
    }
    return;
  }

  // Step 4: Recording sample into current continuous trial (both timed & button-triggered modes!)
  if (state.step === 4 && (state.recStage === 'capturing' || state.recStage === 'manual_capturing')) {
    const drill = getActiveDrill();
    const elapsedSec = (now - state.recStageStartMs) / 1000;
    const progress = Math.max(0, Math.min(1, elapsedSec / drill.durationSec));
    const ph = activePhaseAt(drill, progress);
    state.currentTrialSamples.push({
      t: Number(elapsedSec.toFixed(4)),
      deviceMs: sample.deviceMs,
      seq: sample.seq,
      accel: [Number(ax.toFixed(4)), Number(ay.toFixed(4)), Number(az.toFixed(4))],
      gyro: [Number(gx.toFixed(2)), Number(gy.toFixed(2)), Number(gz.toFixed(2))],
      quat: [
        Number(orient.x.toFixed(4)),
        Number(orient.y.toFixed(4)),
        Number(orient.z.toFixed(4)),
        Number(orient.w.toFixed(4)),
      ],
      coachProgress: Number(progress.toFixed(4)),
      coachPhase: ph.id,
      coachPhaseProgress: Number(ph.phaseProgress.toFixed(3)),
    });
  }
}

// ==================== WEBSOCKET & SIMULATOR WIRING ====================

const bridge = new MotionBridgeClient({
  wsUrl: WS_URL,
  onStatus(status, label) {
    if (state.simMode) return;
    connStatus.textContent = label;
    wsDot.className = `brand-dot ${status === 'connected' ? 'live' : ''}`;
  },
  onRoster(roster) {
    if (state.simMode) return;
    state.roster = roster;
    const racketId = roster.assignments?.racket || null;
    const streamingSet = new Set(roster.streaming || []);
    const live = Boolean(racketId && streamingSet.has(racketId));
    const dev = (roster.devices || []).find((d) => d.id === racketId);

    const newlyBound = live && (!state.streamingLive || state.boundDeviceId !== racketId);
    state.boundDeviceId = racketId;
    state.boundDeviceName = dev ? dev.name : null;
    state.streamingLive = live;

    if (roster.busy) {
      connStatus.textContent = '语音输入占用中，体感暂挂…';
    } else if (live && dev) {
      connStatus.textContent = `已连接 ${dev.name} · 实时体感`;
    } else if (roster.devices?.length) {
      connStatus.textContent = `发现 ${roster.devices.length} 台设备 · 等待挥拍绑定`;
    } else {
      connStatus.textContent = '已连宿主机 · 等待 StickS3 连接';
    }

    if (newlyBound && state.step === 1) {
      audio.bound();
      toast(`已识别并绑定球拍：${dev?.name || 'StickS3'}`, 'good');
      setStep(2);
    } else if (state.step === 1) {
      renderStep1UI();
    }
  },
  onSample(sample) {
    if (state.simMode) return;
    handleIMUSample(sample);
  },
  onButton({ deviceId, button, action }) {
    if (state.simMode || button !== 'primary' || action !== 'down') return;
    const now = performance.now();
    if (now - state.lastButtonEventMs < 280) return;
    state.lastButtonEventMs = now;
    if (state.boundDeviceId && deviceId.toUpperCase() !== state.boundDeviceId.toUpperCase()) return;

    if (state.step === 2) {
      finishGripCalibration();
    } else if (state.step === 3) {
      audio.bound();
      toast('语音键确认开局，进入动作采集训练室！', 'good');
      setStep(4);
    } else if (state.step === 4) {
      if (state.captureMode === 'button') {
        toggleManualButtonCapture();
      } else {
        if (state.recordingLoop) stopRecordingLoop();
        else startRecordingLoop();
      }
    }
  },
  onIdentify(deviceId) {
    if (state.simMode) return;
    const now = performance.now();
    if (now - state.lastButtonEventMs < 320) return;
    state.lastButtonEventMs = now;

    if (state.step === 1 || !state.boundDeviceId) {
      bridge.assignDevice(deviceId, 'racket');
      toast('已通过设备副键绑定球拍！', 'good');
      return;
    }
    if (deviceId !== state.boundDeviceId) return;

    if (state.step === 3) {
      audio.bound();
      toast('副键确认开局，进入动作采集训练室！', 'good');
      setStep(4);
    } else if (state.step === 4) {
      // Side button acts as hands-free "cancel/discard mistake" when using voice-button capture!
      if (state.recStage === 'manual_capturing') {
        stopRecordingLoop();
        toast('已取消当前录制，站稳后按语音键重新开始', 'warn');
        hudLiveCue.textContent = '已取消当前录制 · 站稳后按一次语音键重新开始';
      } else {
        discardLastTrial();
      }
    }
  },
});

const simIMU = new SimulatedIMU((sample) => {
  if (state.simMode) handleIMUSample(sample);
});

function toggleSimMode(forceState) {
  const next = typeof forceState === 'boolean' ? forceState : !state.simMode;
  state.simMode = next;
  btnSimMode.classList.toggle('active', next);
  if (next) {
    simIMU.start();
    state.boundDeviceId = 'SIM-STICK-S3';
    state.boundDeviceName = 'SIM-STICK-S3';
    state.streamingLive = true;
    wsDot.className = 'brand-dot sim';
    connStatus.textContent = '模拟传感器运行中 · 100 Hz';
    toast('已开启模拟 100 Hz 传感器（可完整测试三步开局与连贯采集）', 'good');
  } else {
    simIMU.stop();
    state.boundDeviceId = null;
    state.boundDeviceName = null;
    state.streamingLive = false;
    wsDot.className = 'brand-dot';
    bridge.requestSwingToJoin(['racket']);
  }
  if (state.step === 1) renderStep1UI();
}

// ==================== WAVEFORM RENDERER ====================

function drawWaveform() {
  const w = waveformCanvas.width;
  const h = waveformCanvas.height;
  waveCtx.clearRect(0, 0, w, h);

  // Subtle midline
  waveCtx.strokeStyle = 'rgba(255,255,255,0.09)';
  waveCtx.lineWidth = 1;
  waveCtx.beginPath();
  waveCtx.moveTo(0, h / 2);
  waveCtx.lineTo(w, h / 2);
  waveCtx.stroke();

  const buf = state.waveBuffer;
  if (buf.length < 2) return;

  const drawSeries = (getter, color, scale, offsetY = h / 2) => {
    waveCtx.strokeStyle = color;
    waveCtx.lineWidth = 1.6;
    waveCtx.beginPath();
    for (let i = 0; i < buf.length; i++) {
      const x = (i / (buf.length - 1)) * w;
      const y = Math.max(4, Math.min(h - 4, offsetY - getter(buf[i]) * scale));
      if (i === 0) waveCtx.moveTo(x, y);
      else waveCtx.lineTo(x, y);
    }
    waveCtx.stroke();
  };

  drawSeries((s) => s.gx, '#38e8ff', h / 1400);
  drawSeries((s) => s.gy, '#34f5a8', h / 1400);
  drawSeries((s) => s.gz, '#ff7a59', h / 1400);
  drawSeries((s) => s.accelMag - 1.0, '#ffca4b', h / 6, h * 0.78);
}

// ==================== MAIN ANIMATION LOOP ====================

let lastFrameMs = performance.now();

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastFrameMs) / 1000);
  lastFrameMs = now;

  if (state.step === 4) {
    const drill = getActiveDrill();

    if (state.recStage === 'countdown') {
      const elapsed = (now - state.recStageStartMs) / 1000;
      const rem = Math.ceil(state.countdownSec - elapsed);
      if (rem > 0) {
        countdownFlash.hidden = false;
        countdownFlash.textContent = String(rem);
        if (rem !== state.lastCountdownShown) {
          state.lastCountdownShown = rem;
          audio.countdown(rem);
        }
        studio.updateCoach(sampleDrillPose(drill, 0));
        updatePhaseTimelineProgress(0);
      } else {
        beginCapturingRep();
      }
    } else if (state.recStage === 'capturing') {
      const elapsed = (now - state.recStageStartMs) / 1000;
      const progress = elapsed / drill.durationSec;
      if (progress >= 1) {
        updatePhaseTimelineProgress(1);
        finishCapturingRep();
      } else {
        const ph = activePhaseAt(drill, progress);
        if (ph.id !== state.lastPhaseCueId) {
          state.lastPhaseCueId = ph.id;
          if (ph.cue) audio.phaseCue(ph.cue);
          if (state.simMode && (ph.isSwingTarget || ph.id.startsWith('step_'))) {
            simIMU.triggerSyntheticAction(drill.id);
          }
        }
        hudLiveCue.textContent = `🔴 录制中 · ${ph.label}`;
        studio.updateCoach(sampleDrillPose(drill, progress));
        studio.updateShotBall(progress);
        updatePhaseTimelineProgress(progress);
      }
    } else if (state.recStage === 'manual_capturing') {
      const elapsed = (now - state.recStageStartMs) / 1000;
      const progress = Math.min(1, elapsed / drill.durationSec);
      const ph = activePhaseAt(drill, progress);
      if (ph.id !== state.lastPhaseCueId && elapsed <= drill.durationSec) {
        state.lastPhaseCueId = ph.id;
        if (state.simMode && (ph.isSwingTarget || ph.id.startsWith('step_'))) {
          simIMU.triggerSyntheticAction(drill.id);
        }
      }
      hudLiveCue.textContent = `🔴 正在采集 · ${elapsed.toFixed(1)}s（做完再按语音键结束）`;
      studio.updateCoach(sampleDrillPose(drill, progress));
      studio.updateShotBall(progress);
      updatePhaseTimelineProgress(progress);
      // Safety cap at 12 seconds in case user forgot to press stop
      if (elapsed >= 12.0) {
        toast('已达 12 秒上限，自动结束本条采集', 'warn');
        finishCapturingRep({ manual: true });
      }
    } else if (state.recStage === 'rest') {
      const elapsed = (now - state.recStageStartMs) / 1000;
      studio.updateCoach(sampleDrillPose(drill, 0));
      if (elapsed >= 1.45) {
        if (state.recordingLoop) beginNextRepCountdown();
        else state.recStage = 'idle';
      }
    } else {
      // Idle preview loop: coach continuously demonstrates the selected drill + live shot arc!
      state.coachDemoTime = (state.coachDemoTime + dt) % (drill.durationSec + 0.9);
      const demoProgress = Math.min(1, state.coachDemoTime / drill.durationSec);
      studio.updateCoach(sampleDrillPose(drill, demoProgress));
      studio.updateShotBall(demoProgress);
      updatePhaseTimelineProgress(demoProgress);
    }
  }

  // Always keep player ghost in a crisp IK ready/live stance even before first IMU frame arrives
  studio.updatePlayer(poseTracker.orientation, state.recentPeakGyro, poseTracker.liftOffset);

  drawWaveform();
  studio.render(dt);
}

// ==================== UI EVENT LISTENERS ====================

for (let i = 1; i <= 4; i++) {
  $(`step-btn-${i}`).addEventListener('click', () => setStep(i));
}

obPrimaryBtn.addEventListener('click', () => {
  audio.ensureContext();
  if (state.step === 1) {
    if (state.simMode || (state.boundDeviceId && state.streamingLive)) setStep(2);
    else bridge.requestSwingToJoin(['racket']);
  } else if (state.step === 2) {
    finishGripCalibration();
  } else if (state.step === 3) {
    if (state.simMode) simIMU.triggerSyntheticAction('fh_cross');
    else setStep(4);
  }
});

obSecondaryBtn.addEventListener('click', () => {
  audio.ensureContext();
  if (state.step === 1) {
    if (state.simMode) toggleSimMode(false);
    else if (state.boundDeviceId && state.streamingLive) bridge.requestSwingToJoin(['racket']);
    else toggleSimMode(true);
  } else if (state.step === 2) {
    poseTracker.recenter();
    toast('已回正当前拍面，慢转手腕确认方向', 'good');
  } else if (state.step === 3) {
    setStep(2);
  }
});

btnCameraView.addEventListener('click', () => {
  const view = studio.cycleCameraView();
  const labels = { quarter: '斜后', front: '正前', side: '侧视' };
  btnCameraView.textContent = `🎥 ${labels[view] || view}`;
});
btnSimMode.addEventListener('click', () => toggleSimMode());
btnMute.addEventListener('click', () => {
  audio.muted = !audio.muted;
  btnMute.textContent = audio.muted ? '🔇' : '🔊';
});
btnSaveDataset.addEventListener('click', () => saveDatasetToHost());
btnDownloadJsonl.addEventListener('click', () => downloadDatasetJSONL());
btnRecordToggle.addEventListener('click', () => {
  if (state.captureMode === 'button') toggleManualButtonCapture();
  else if (state.recordingLoop) stopRecordingLoop();
  else startRecordingLoop();
});
btnCaptureMode.addEventListener('click', () => {
  stopRecordingLoop();
  state.captureMode = state.captureMode === 'button' ? 'auto' : 'button';
  updateRecordButtonLabel();
  toast(state.captureMode === 'button'
    ? '已切到「语音键按停」模式：按正面语音键开始/结束，按侧面副键废除重录！'
    : '已切到「定时连采」模式：2 秒倒计时自动循环录制', 'good');
});
btnMarkDirty.addEventListener('click', () => discardLastTrial());
btnRecalibrate.addEventListener('click', () => {
  poseTracker.reset();
  toast('已回正当前握姿！', 'good');
});
btnToggleDrawer.addEventListener('click', () => {
  studioDrawer.classList.toggle('collapsed');
  btnToggleDrawer.textContent = studioDrawer.classList.contains('collapsed') ? '▶' : '◀';
});

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'Space' && state.step === 4) {
    e.preventDefault();
    if (state.captureMode === 'button') toggleManualButtonCapture();
    else if (state.recordingLoop) stopRecordingLoop();
    else startRecordingLoop();
  } else if ((e.key === 'z' || e.key === 'Z') && state.step === 4) {
    discardLastTrial();
  } else if (e.key === 'r' || e.key === 'R') {
    poseTracker.reset();
    toast('已回正当前握姿！', 'good');
  }
});

// Boot!
setStep(1);
bridge.connect();
requestAnimationFrame(animate);
