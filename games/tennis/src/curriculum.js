// Progressive Biomechanical World-Space IK Curriculum (Simple -> Footwork -> Compound)
// Each stroke/combo includes `shotTarget` so the 3D scene renders a bright far-court
// target ring AND a live glowing ball trajectory arc (clearly distinguishing Cross-Court vs DTL!).

export const PACKS = [
  { id: 'basic', label: '1. 基础动作', desc: '从最简单的待机与单拍开始' },
  { id: 'footwork', label: '2. 步法转体', desc: '纯左右/前后迈步与原地转体' },
  { id: 'compound', label: '3. 连贯组合', desc: '迈步 + 转体 + 击球 + 回位' },
];

const READY = {
  pelvis: [0, 0.89, 0],
  torsoYaw: 0,
  torsoLean: 0.18,
  lFoot: [-0.29, 0, 0.06],
  rFoot: [0.29, 0, -0.04],
  rHand: [0.14, 1.02, -0.36],
  racketDir: [-0.24, 0.86, -0.45],
  racketNormal: [0.65, 0.15, -0.74],
  rElbowPole: [0.68, -0.58, 0.44],
  lHand: [0.05, 1.18, -0.46],
  lElbowPole: [-0.68, -0.52, 0.42],
  trail: false,
};

function P(o = {}) {
  return { ...READY, ...o };
}

function shift(base, dx = 0, dz = 0, extra = {}) {
  return P({
    ...base,
    ...extra,
    pelvis: [base.pelvis[0] + dx, (extra.pelvis?.[1] ?? base.pelvis[1]), base.pelvis[2] + dz],
    lFoot: [base.lFoot[0] + dx, (extra.lFoot?.[1] ?? base.lFoot[1]), base.lFoot[2] + dz],
    rFoot: [base.rFoot[0] + dx, (extra.rFoot?.[1] ?? base.rFoot[1]), base.rFoot[2] + dz],
    rHand: [base.rHand[0] + dx, (extra.rHand?.[1] ?? base.rHand[1]), base.rHand[2] + dz],
    lHand: [base.lHand[0] + dx, (extra.lHand?.[1] ?? base.lHand[1]), base.lHand[2] + dz],
  });
}

// Exaggerated, unmistakable biomechanical key poses (clear visual distinction between Cross-Court & DTL!)
const FH_TAKEBACK = P({
  pelvis: [0.04, 0.84, 0.02],
  torsoYaw: -1.12,
  torsoLean: 0.22,
  lFoot: [-0.28, 0, -0.24],
  rFoot: [0.36, 0, 0.22],
  rHand: [0.48, 0.96, 0.36],
  racketDir: [0.22, 0.84, 0.48],
  racketNormal: [0.78, -0.1, -0.62],
  rElbowPole: [0.75, -0.45, 0.45],
  lHand: [-0.24, 1.24, -0.44],
  lElbowPole: [-0.65, -0.35, 0.2],
  trail: false,
});

// Cross-court forehand: early contact far in front, hips & chest whip strongly left, wrap over left shoulder
const FH_CONTACT_CROSS = P({
  pelvis: [0.0, 0.87, -0.08],
  torsoYaw: 0.48,
  torsoLean: 0.2,
  lFoot: [-0.32, 0, -0.3],
  rFoot: [0.34, 0.04, 0.16],
  rHand: [0.22, 1.02, -0.58],
  racketDir: [0.76, 0.14, -0.63],
  racketNormal: [-0.62, 0.08, -0.78],
  rElbowPole: [0.65, -0.58, 0.45],
  lHand: [-0.46, 1.12, 0.12],
  lElbowPole: [-0.75, -0.45, 0.45],
  trail: true,
});

const FH_FOLLOW_CROSS = P({
  pelvis: [-0.02, 0.92, -0.1],
  torsoYaw: 1.05,
  torsoLean: 0.14,
  lFoot: [-0.32, 0, -0.28],
  rFoot: [0.28, 0.06, 0.14],
  rHand: [-0.34, 1.42, -0.18],
  racketDir: [-0.72, 0.42, 0.55],
  racketNormal: [-0.45, -0.75, -0.48],
  rElbowPole: [0.15, -0.45, -0.82],
  lHand: [-0.38, 1.04, 0.28],
  lElbowPole: [-0.7, -0.5, 0.55],
  trail: true,
});

// Down-the-line forehand: later contact on right side, shoulders stay square, arm drives STRAIGHT forward!
const FH_CONTACT_DTL = P({
  pelvis: [0.06, 0.87, -0.02],
  torsoYaw: -0.28,
  torsoLean: 0.22,
  lFoot: [-0.26, 0, -0.26],
  rFoot: [0.36, 0.02, 0.2],
  rHand: [0.48, 1.0, -0.24],
  racketDir: [0.99, 0.12, 0.06],
  racketNormal: [0.08, 0.06, -0.99],
  rElbowPole: [0.78, -0.55, 0.35],
  lHand: [-0.36, 1.16, -0.08],
  lElbowPole: [-0.72, -0.45, 0.4],
  trail: true,
});

const FH_FOLLOW_DTL = P({
  pelvis: [0.04, 0.92, -0.08],
  torsoYaw: 0.22,
  torsoLean: 0.16,
  lFoot: [-0.28, 0, -0.26],
  rFoot: [0.34, 0.04, 0.18],
  rHand: [0.26, 1.48, -0.52],
  racketDir: [0.14, 0.86, -0.48],
  racketNormal: [0.05, -0.48, -0.87],
  rElbowPole: [0.58, -0.45, -0.65],
  lHand: [-0.36, 1.08, 0.16],
  lElbowPole: [-0.7, -0.5, 0.45],
  trail: true,
});

const BH_TAKEBACK = P({
  pelvis: [-0.04, 0.84, 0.02],
  torsoYaw: 1.15,
  torsoLean: 0.22,
  lFoot: [-0.36, 0, 0.24],
  rFoot: [0.24, 0, -0.26],
  rHand: [-0.36, 0.96, 0.32],
  racketDir: [-0.32, 0.8, 0.5],
  racketNormal: [-0.78, 0.1, -0.62],
  rElbowPole: [-0.25, -0.65, -0.45],
  lHand: [-0.38, 1.12, 0.26],
  lElbowPole: [-0.78, -0.45, 0.45],
  trail: false,
});

// Cross-court backhand: sweeps powerfully diagonally to far-RIGHT corner
const BH_CONTACT_CROSS = P({
  pelvis: [0.0, 0.87, -0.08],
  torsoYaw: -0.42,
  torsoLean: 0.2,
  lFoot: [-0.34, 0.04, 0.18],
  rFoot: [0.28, 0, -0.32],
  rHand: [0.26, 1.04, -0.54],
  racketDir: [-0.72, 0.18, -0.66],
  racketNormal: [0.64, 0.08, -0.76],
  rElbowPole: [0.5, -0.65, 0.55],
  lHand: [-0.52, 1.12, 0.38],
  lElbowPole: [-0.75, -0.45, 0.58],
  trail: true,
});

const BH_FOLLOW_CROSS = P({
  pelvis: [0.02, 0.92, -0.08],
  torsoYaw: -0.95,
  torsoLean: 0.14,
  lFoot: [-0.32, 0.05, 0.16],
  rFoot: [0.28, 0, -0.3],
  rHand: [0.64, 1.44, -0.14],
  racketDir: [0.76, 0.62, 0.22],
  racketNormal: [0.68, -0.42, -0.6],
  rElbowPole: [0.78, -0.45, 0.45],
  lHand: [-0.54, 1.06, 0.44],
  lElbowPole: [-0.72, -0.45, 0.6],
  trail: true,
});

// Down-the-line backhand: stays closed on left side, pushes straight forward along far-LEFT sideline!
const BH_CONTACT_DTL = P({
  pelvis: [-0.05, 0.87, -0.04],
  torsoYaw: 0.34,
  torsoLean: 0.22,
  lFoot: [-0.36, 0.02, 0.2],
  rFoot: [0.24, 0, -0.28],
  rHand: [-0.14, 1.04, -0.48],
  racketDir: [-0.99, 0.14, 0.04],
  racketNormal: [-0.08, 0.08, -0.99],
  rElbowPole: [0.22, -0.65, 0.6],
  lHand: [-0.46, 1.12, 0.28],
  lElbowPole: [-0.72, -0.45, 0.52],
  trail: true,
});

const BH_FOLLOW_DTL = P({
  pelvis: [-0.04, 0.92, -0.08],
  torsoYaw: -0.15,
  torsoLean: 0.16,
  lFoot: [-0.34, 0.04, 0.18],
  rFoot: [0.26, 0, -0.28],
  rHand: [0.08, 1.48, -0.52],
  racketDir: [-0.14, 0.86, -0.48],
  racketNormal: [-0.05, -0.45, -0.88],
  rElbowPole: [0.42, -0.48, -0.55],
  lHand: [-0.48, 1.08, 0.34],
  lElbowPole: [-0.72, -0.45, 0.55],
  trail: true,
});

const SMASH_TROPHY = P({
  pelvis: [0.02, 0.85, 0.04],
  torsoYaw: -1.0,
  torsoLean: -0.14,
  lFoot: [-0.28, 0, -0.22],
  rFoot: [0.34, 0, 0.24],
  rHand: [0.42, 1.56, 0.2],
  racketDir: [0.12, -0.45, 0.88],
  racketNormal: [0.85, 0.2, -0.48],
  rElbowPole: [0.85, 0.1, 0.4],
  lHand: [-0.12, 1.82, -0.34],
  lElbowPole: [-0.6, 0.1, -0.3],
  trail: false,
});

const SMASH_CONTACT = P({
  pelvis: [0.0, 1.05, -0.06],
  torsoYaw: 0.22,
  torsoLean: 0.16,
  lFoot: [-0.26, 0.16, -0.22],
  rFoot: [0.28, 0.18, 0.14],
  rHand: [0.22, 1.92, -0.32],
  racketDir: [0.16, 0.92, -0.34],
  racketNormal: [0.0, -0.32, -0.95],
  rElbowPole: [0.65, 0.2, 0.3],
  lHand: [-0.36, 1.12, 0.16],
  lElbowPole: [-0.7, -0.4, 0.4],
  trail: true,
});

// Shot target presets on far court (clearly visible beyond net at z = -6.2)
const SHOT = {
  fhCross: { target: [-3.8, 0.03, -10.6], arcHeight: 2.55, color: 0x38e8ff, label: '斜线 · 打向对面左角 ↖', contactT: 0.58 },
  fhDtl:   { target: [ 3.4, 0.03, -10.6], arcHeight: 2.35, color: 0xffb74d, label: '直线 · 沿右侧边线直打 ↑', contactT: 0.60 },
  fhTop:   { target: [-3.4, 0.03, -11.0], arcHeight: 3.75, color: 0x34f5a8, label: '高弧上旋 · 由低向上刷 ⤴', contactT: 0.60 },
  bhCross: { target: [ 3.8, 0.03, -10.6], arcHeight: 2.55, color: 0x38e8ff, label: '斜线 · 打向对面右角 ↗', contactT: 0.58 },
  bhDtl:   { target: [-3.6, 0.03, -10.6], arcHeight: 2.35, color: 0xffb74d, label: '直线 · 沿左侧边线直打 ↑', contactT: 0.60 },
  bhSlice: { target: [-2.6, 0.03, -9.8 ], arcHeight: 1.45, color: 0xa78bfa, label: '低平切削 · 由高向下切 ↘', contactT: 0.62 },
  smash:   { target: [ 0.8, 0.03, -9.0 ], arcHeight: 2.05, color: 0xff6b4a, label: '高压扣杀 · 头顶猛力下劈 ⬇', contactT: 0.60 },
  volley:  { target: [-2.8, 0.03, -9.4 ], arcHeight: 1.65, color: 0x34f5a8, label: '网前截击 · 短距干脆点截 ↖', contactT: 0.62 },
};

export const DRILLS = [
  // ======================== PACK 1: BASIC (START HERE!) ========================
  {
    id: 'idle_ready',
    pack: 'basic',
    name: '自然待机（不挥拍）',
    directionBadge: '保持准备站姿 · 负样本',
    kind: 'idle',
    defaultReps: 6,
    durationSec: 2.0,
    floorArrow: null,
    shot: null,
    expectedMotion: { minPeakGyro: 0, maxPeakGyro: 160, hasSwing: false },
    phases: [
      { id: 'ready', label: '自然握拍', start: 0.0, end: 0.35, cue: 'tick' },
      { id: 'split_step', label: '轻分腿垫步', start: 0.35, end: 0.68, cue: 'step' },
      { id: 'hold', label: '保持不动', start: 0.68, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.45, p: P({ pelvis: [0, 0.99, 0], lFoot: [-0.34, 0.09, 0.05], rFoot: [0.34, 0.09, -0.05], rHand: [0.14, 1.1, -0.36], lHand: [0.05, 1.26, -0.46] }) },
      { t: 0.62, p: P({ pelvis: [0, 0.83, 0], lFoot: [-0.36, 0, 0.06], rFoot: [0.36, 0, -0.04], rHand: [0.14, 0.96, -0.38], lHand: [0.05, 1.12, -0.48] }) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'fh_cross',
    pack: 'basic',
    name: '正手斜线',
    directionBadge: SHOT.fhCross.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.3,
    floorArrow: { dir: 'fh_cross' },
    shot: SHOT.fhCross,
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2200, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'takeback', label: '右转引拍', start: 0.18, end: 0.46, cue: 'step' },
      { id: 'swing_contact', label: '斜线抽向左侧!', start: 0.46, end: 0.72, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '左肩随挥', start: 0.72, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.44, p: FH_TAKEBACK },
      { t: 0.58, p: FH_CONTACT_CROSS },
      { t: 0.76, p: FH_FOLLOW_CROSS },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'bh_cross',
    pack: 'basic',
    name: '反手斜线',
    directionBadge: SHOT.bhCross.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.3,
    floorArrow: { dir: 'bh_cross' },
    shot: SHOT.bhCross,
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2200, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'takeback', label: '左转引拍', start: 0.18, end: 0.46, cue: 'step' },
      { id: 'swing_contact', label: '斜线抽向右侧!', start: 0.46, end: 0.72, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '向右展臂', start: 0.72, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.44, p: BH_TAKEBACK },
      { t: 0.58, p: BH_CONTACT_CROSS },
      { t: 0.76, p: BH_FOLLOW_CROSS },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'fh_dtl',
    pack: 'basic',
    name: '正手直线',
    directionBadge: SHOT.fhDtl.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.3,
    floorArrow: { dir: 'fh_dtl' },
    shot: SHOT.fhDtl,
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2200, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'takeback', label: '右转引拍', start: 0.18, end: 0.48, cue: 'step' },
      { id: 'swing_contact', label: '沿右侧直推!', start: 0.48, end: 0.74, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '向前高收拍', start: 0.74, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.44, p: FH_TAKEBACK },
      { t: 0.60, p: FH_CONTACT_DTL },
      { t: 0.78, p: FH_FOLLOW_DTL },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'bh_dtl',
    pack: 'basic',
    name: '反手直线',
    directionBadge: SHOT.bhDtl.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.3,
    floorArrow: { dir: 'bh_dtl' },
    shot: SHOT.bhDtl,
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2200, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'takeback', label: '左转引拍', start: 0.18, end: 0.48, cue: 'step' },
      { id: 'swing_contact', label: '沿左侧直推!', start: 0.48, end: 0.74, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '向前收拍', start: 0.74, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.44, p: BH_TAKEBACK },
      { t: 0.60, p: BH_CONTACT_DTL },
      { t: 0.78, p: BH_FOLLOW_DTL },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'fh_topspin',
    pack: 'basic',
    name: '正手上旋',
    directionBadge: SHOT.fhTop.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.4,
    floorArrow: { dir: 'fh_cross' },
    shot: SHOT.fhTop,
    expectedMotion: { minPeakGyro: 190, maxPeakGyro: 2400, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'low_drop', label: '沉拍蓄力', start: 0.18, end: 0.46, cue: 'step' },
      { id: 'swing_contact', label: '由低向上刷!', start: 0.46, end: 0.72, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '头顶高收拍', start: 0.72, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      {
        t: 0.44,
        p: P({
          ...FH_TAKEBACK,
          pelvis: [0.05, 0.75, 0.04],
          rHand: [0.48, 0.70, 0.26],
          racketDir: [0.58, -0.68, 0.44],
          racketNormal: [0.25, -0.35, -0.9],
        }),
      },
      {
        t: 0.60,
        p: P({
          ...FH_CONTACT_CROSS,
          pelvis: [0.02, 0.94, -0.06],
          rHand: [0.30, 1.18, -0.48],
          racketDir: [0.64, 0.72, -0.25],
          racketNormal: [-0.32, -0.18, -0.93],
          trail: true,
        }),
      },
      {
        t: 0.78,
        p: P({
          ...FH_FOLLOW_CROSS,
          rHand: [-0.18, 1.58, -0.18],
          racketDir: [-0.32, 0.88, 0.34],
          trail: true,
        }),
      },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'bh_slice',
    pack: 'basic',
    name: '反手切削',
    directionBadge: SHOT.bhSlice.label,
    kind: 'swing',
    defaultReps: 8,
    durationSec: 2.3,
    floorArrow: { dir: 'bh_dtl' },
    shot: SHOT.bhSlice,
    expectedMotion: { minPeakGyro: 130, maxPeakGyro: 1800, hasSwing: true, swingWindow: [0.38, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'high_prep', label: '高架开面', start: 0.18, end: 0.46, cue: 'step' },
      { id: 'swing_contact', label: '由高向下切!', start: 0.46, end: 0.72, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '低平送拍', start: 0.72, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      {
        t: 0.44,
        p: P({
          ...BH_TAKEBACK,
          rHand: [-0.28, 1.44, 0.14],
          racketDir: [-0.3, 0.88, 0.35],
          racketNormal: [0.35, 0.55, -0.75],
        }),
      },
      {
        t: 0.62,
        p: P({
          ...BH_CONTACT_DTL,
          pelvis: [-0.02, 0.8, -0.06],
          rHand: [0.12, 0.84, -0.52],
          racketDir: [-0.88, -0.22, -0.42],
          racketNormal: [0.1, 0.58, -0.8],
          trail: true,
        }),
      },
      {
        t: 0.80,
        p: P({
          ...BH_FOLLOW_DTL,
          rHand: [0.46, 0.90, -0.42],
          racketDir: [0.55, 0.22, -0.8],
          racketNormal: [0.25, 0.55, -0.78],
          trail: true,
        }),
      },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'overhead_smash',
    pack: 'basic',
    name: '高压扣杀',
    directionBadge: SHOT.smash.label,
    kind: 'swing',
    defaultReps: 6,
    durationSec: 2.4,
    floorArrow: { dir: 'forward' },
    shot: SHOT.smash,
    expectedMotion: { minPeakGyro: 220, maxPeakGyro: 2600, hasSwing: true, swingWindow: [0.42, 0.82] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'trophy', label: '抬头架拍', start: 0.18, end: 0.48, cue: 'step' },
      { id: 'swing_contact', label: '头顶劈扣!', start: 0.48, end: 0.74, cue: 'swing', isSwingTarget: true },
      { id: 'follow_through', label: '落地缓冲', start: 0.74, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.46, p: SMASH_TROPHY },
      { t: 0.60, p: SMASH_CONTACT },
      { t: 0.78, p: FH_FOLLOW_CROSS },
      { t: 1.0, p: READY },
    ],
  },

  // ======================== PACK 2: FOOTWORK & PIVOTS ========================
  {
    id: 'step_left',
    pack: 'footwork',
    name: '向左迈步',
    directionBadge: '← 向左横移一大步 · 不挥拍',
    kind: 'footwork',
    defaultReps: 8,
    durationSec: 2.1,
    floorArrow: { dir: 'left' },
    shot: null,
    expectedMotion: { minPeakGyro: 12, maxPeakGyro: 320, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'step_left', label: '向左迈步', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '刹停回稳', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.36, p: P({ pelvis: [-0.36, 0.87, 0], lFoot: [-0.88, 0.08, 0.06], rFoot: [0.12, 0, -0.04], rHand: [-0.2, 1.02, -0.36], lHand: [-0.3, 1.18, -0.46], torsoYaw: 0.16 }) },
      { t: 0.64, p: shift(READY, -0.78, 0, { pelvis: [-0.78, 0.84, 0], torsoYaw: 0.18 }) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'step_right',
    pack: 'footwork',
    name: '向右迈步',
    directionBadge: '→ 向右横移一大步 · 不挥拍',
    kind: 'footwork',
    defaultReps: 8,
    durationSec: 2.1,
    floorArrow: { dir: 'right' },
    shot: null,
    expectedMotion: { minPeakGyro: 12, maxPeakGyro: 320, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'step_right', label: '向右迈步', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '刹停回稳', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.36, p: P({ pelvis: [0.36, 0.87, 0], lFoot: [-0.12, 0, 0.06], rFoot: [0.88, 0.08, -0.04], rHand: [0.5, 1.02, -0.36], lHand: [0.4, 1.18, -0.46], torsoYaw: -0.16 }) },
      { t: 0.64, p: shift(READY, 0.78, 0, { pelvis: [0.78, 0.84, 0], torsoYaw: -0.18 }) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'step_forward',
    pack: 'footwork',
    name: '向前上网迈步',
    directionBadge: '↑ 向前迈步上网 · 不挥拍',
    kind: 'footwork',
    defaultReps: 8,
    durationSec: 2.1,
    floorArrow: { dir: 'forward' },
    shot: null,
    expectedMotion: { minPeakGyro: 12, maxPeakGyro: 320, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'step_forward', label: '向前上网', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '退回原位', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.38, p: P({ pelvis: [0, 0.87, -0.36], torsoLean: 0.28, lFoot: [-0.28, 0.08, -0.62], rFoot: [0.28, 0, -0.02], rHand: [0.16, 1.06, -0.74], lHand: [0.06, 1.2, -0.82] }) },
      { t: 0.64, p: shift(READY, 0, -0.74, { pelvis: [0, 0.84, -0.74], torsoLean: 0.26 }) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'step_backward',
    pack: 'footwork',
    name: '向后撤步回防',
    directionBadge: '↓ 向后撤步防深球 · 不挥拍',
    kind: 'footwork',
    defaultReps: 8,
    durationSec: 2.1,
    floorArrow: { dir: 'backward' },
    shot: null,
    expectedMotion: { minPeakGyro: 12, maxPeakGyro: 320, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'step_backward', label: '向后撤步', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '回位', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.38, p: P({ pelvis: [0, 0.88, 0.36], torsoLean: 0.08, lFoot: [-0.28, 0, 0.04], rFoot: [0.28, 0.08, 0.62], rHand: [0.14, 1.02, 0.0], lHand: [0.05, 1.18, -0.1] }) },
      { t: 0.64, p: shift(READY, 0, 0.72, { pelvis: [0, 0.85, 0.72] }) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'turn_right_pivot',
    pack: 'footwork',
    name: '右转引拍（不出拍）',
    directionBadge: '↻ 只拉拍蓄力不挥拍 · 防误触发',
    kind: 'pivot',
    defaultReps: 6,
    durationSec: 2.1,
    floorArrow: { dir: 'turn_right' },
    shot: null,
    expectedMotion: { minPeakGyro: 35, maxPeakGyro: 380, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'turn_takeback', label: '右转引拍', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '收拍回正', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.54, p: FH_TAKEBACK },
      { t: 0.72, p: FH_TAKEBACK },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'turn_left_pivot',
    pack: 'footwork',
    name: '左转引拍（不出拍）',
    directionBadge: '↺ 只拉拍蓄力不挥拍 · 防误触发',
    kind: 'pivot',
    defaultReps: 6,
    durationSec: 2.1,
    floorArrow: { dir: 'turn_left' },
    shot: null,
    expectedMotion: { minPeakGyro: 35, maxPeakGyro: 380, hasSwing: false },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.22, cue: 'tick' },
      { id: 'turn_takeback', label: '左转引拍', start: 0.22, end: 0.65, cue: 'step' },
      { id: 'recover', label: '收拍回正', start: 0.65, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.54, p: BH_TAKEBACK },
      { t: 0.72, p: BH_TAKEBACK },
      { t: 1.0, p: READY },
    ],
  },

  // ======================== PACK 3: COMPOUND SEQUENCES ========================
  {
    id: 'combo_right_fh_cross',
    pack: 'compound',
    name: '右移 → 正手斜线',
    directionBadge: '→ 向右迈步 · 斜线打向对面左角 ↖',
    kind: 'compound',
    defaultReps: 8,
    durationSec: 3.3,
    floorArrow: { dir: 'right_fh_cross' },
    shot: { ...SHOT.fhCross, contactT: 0.68 },
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2400, hasSwing: true, swingWindow: [0.46, 0.84] },
    phases: [
      { id: 'split_step', label: '垫步', start: 0.0, end: 0.16, cue: 'tick' },
      { id: 'step_right', label: '向右迈步', start: 0.16, end: 0.42, cue: 'step' },
      { id: 'fh_takeback', label: '右转引拍', start: 0.42, end: 0.58, cue: null },
      { id: 'swing_contact', label: '正手斜线!', start: 0.58, end: 0.78, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回位', start: 0.78, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.12, p: P({ pelvis: [0, 0.98, 0], lFoot: [-0.34, 0.08, 0.04], rFoot: [0.34, 0.08, -0.04] }) },
      { t: 0.24, p: P({ pelvis: [0.22, 0.85, 0], lFoot: [-0.22, 0, 0.04], rFoot: [0.64, 0.06, 0.06], torsoYaw: -0.25 }) },
      { t: 0.44, p: shift(FH_TAKEBACK, 0.72, 0.04) },
      { t: 0.58, p: shift(FH_TAKEBACK, 0.85, 0.04) },
      { t: 0.68, p: shift(FH_CONTACT_CROSS, 0.82, 0.0) },
      { t: 0.80, p: shift(FH_FOLLOW_CROSS, 0.68, 0.0) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_left_bh_cross',
    pack: 'compound',
    name: '左移 → 反手斜线',
    directionBadge: '← 向左迈步 · 斜线打向对面右角 ↗',
    kind: 'compound',
    defaultReps: 8,
    durationSec: 3.3,
    floorArrow: { dir: 'left_bh_cross' },
    shot: { ...SHOT.bhCross, contactT: 0.68 },
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2400, hasSwing: true, swingWindow: [0.46, 0.84] },
    phases: [
      { id: 'split_step', label: '垫步', start: 0.0, end: 0.16, cue: 'tick' },
      { id: 'step_left', label: '向左迈步', start: 0.16, end: 0.42, cue: 'step' },
      { id: 'bh_takeback', label: '左转引拍', start: 0.42, end: 0.58, cue: null },
      { id: 'swing_contact', label: '反手斜线!', start: 0.58, end: 0.78, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回位', start: 0.78, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.12, p: P({ pelvis: [0, 0.98, 0], lFoot: [-0.34, 0.08, 0.04], rFoot: [0.34, 0.08, -0.04] }) },
      { t: 0.24, p: P({ pelvis: [-0.2, 0.85, 0], lFoot: [-0.62, 0.06, 0.08], rFoot: [0.22, 0, -0.04], torsoYaw: 0.25 }) },
      { t: 0.44, p: shift(BH_TAKEBACK, -0.72, 0.04) },
      { t: 0.58, p: shift(BH_TAKEBACK, -0.85, 0.04) },
      { t: 0.68, p: shift(BH_CONTACT_CROSS, -0.82, 0.0) },
      { t: 0.80, p: shift(BH_FOLLOW_CROSS, -0.68, 0.0) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_right_fh_dtl',
    pack: 'compound',
    name: '右移 → 正手直线',
    directionBadge: '→ 向右迈步 · 沿右侧边线直打 ↑',
    kind: 'compound',
    defaultReps: 8,
    durationSec: 3.3,
    floorArrow: { dir: 'right_fh_dtl' },
    shot: { ...SHOT.fhDtl, contactT: 0.69 },
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2400, hasSwing: true, swingWindow: [0.46, 0.84] },
    phases: [
      { id: 'split_step', label: '垫步', start: 0.0, end: 0.16, cue: 'tick' },
      { id: 'step_right', label: '向右迈步', start: 0.16, end: 0.42, cue: 'step' },
      { id: 'fh_takeback', label: '右转引拍', start: 0.42, end: 0.58, cue: null },
      { id: 'swing_contact', label: '正手直线!', start: 0.58, end: 0.78, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回位', start: 0.78, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.12, p: P({ pelvis: [0, 0.98, 0], lFoot: [-0.34, 0.08, 0.04], rFoot: [0.34, 0.08, -0.04] }) },
      { t: 0.44, p: shift(FH_TAKEBACK, 0.72, 0.04) },
      { t: 0.58, p: shift(FH_TAKEBACK, 0.85, 0.04) },
      { t: 0.69, p: shift(FH_CONTACT_DTL, 0.82, 0.0) },
      { t: 0.80, p: shift(FH_FOLLOW_DTL, 0.68, 0.0) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_left_bh_dtl',
    pack: 'compound',
    name: '左移 → 反手直线',
    directionBadge: '← 向左迈步 · 沿左侧边线直打 ↑',
    kind: 'compound',
    defaultReps: 8,
    durationSec: 3.3,
    floorArrow: { dir: 'left_bh_dtl' },
    shot: { ...SHOT.bhDtl, contactT: 0.69 },
    expectedMotion: { minPeakGyro: 160, maxPeakGyro: 2400, hasSwing: true, swingWindow: [0.46, 0.84] },
    phases: [
      { id: 'split_step', label: '垫步', start: 0.0, end: 0.16, cue: 'tick' },
      { id: 'step_left', label: '向左迈步', start: 0.16, end: 0.42, cue: 'step' },
      { id: 'bh_takeback', label: '左转引拍', start: 0.42, end: 0.58, cue: null },
      { id: 'swing_contact', label: '反手直线!', start: 0.58, end: 0.78, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回位', start: 0.78, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.12, p: P({ pelvis: [0, 0.98, 0], lFoot: [-0.34, 0.08, 0.04], rFoot: [0.34, 0.08, -0.04] }) },
      { t: 0.44, p: shift(BH_TAKEBACK, -0.72, 0.04) },
      { t: 0.58, p: shift(BH_TAKEBACK, -0.85, 0.04) },
      { t: 0.69, p: shift(BH_CONTACT_DTL, -0.82, 0.0) },
      { t: 0.80, p: shift(BH_FOLLOW_DTL, -0.68, 0.0) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_forward_fh_volley',
    pack: 'compound',
    name: '上网 → 正手截击',
    directionBadge: SHOT.volley.label,
    kind: 'compound',
    defaultReps: 8,
    durationSec: 3.0,
    floorArrow: { dir: 'forward' },
    shot: SHOT.volley,
    expectedMotion: { minPeakGyro: 110, maxPeakGyro: 1600, hasSwing: true, swingWindow: [0.44, 0.80] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.18, cue: 'tick' },
      { id: 'approach', label: '向前上网', start: 0.18, end: 0.48, cue: 'step' },
      { id: 'swing_contact', label: '正手截击!', start: 0.48, end: 0.72, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '退回', start: 0.72, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      {
        t: 0.44,
        p: P({
          pelvis: [0.08, 0.84, -0.62],
          torsoYaw: -0.42,
          torsoLean: 0.28,
          lFoot: [-0.26, 0, -0.88],
          rFoot: [0.34, 0, -0.38],
          rHand: [0.46, 1.18, -0.78],
          racketDir: [0.45, 0.86, -0.22],
          racketNormal: [-0.15, 0.25, -0.95],
          lHand: [-0.22, 1.14, -0.92],
        }),
      },
      {
        t: 0.62,
        p: P({
          pelvis: [0.06, 0.82, -0.78],
          torsoYaw: 0.08,
          torsoLean: 0.32,
          lFoot: [-0.28, 0, -1.08],
          rFoot: [0.34, 0.04, -0.48],
          rHand: [0.36, 1.12, -1.24],
          racketDir: [0.55, 0.72, -0.42],
          racketNormal: [-0.2, 0.3, -0.93],
          lHand: [-0.34, 1.08, -0.75],
          trail: true,
        }),
      },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_back_turn_smash',
    pack: 'compound',
    name: '退步转身 → 高压扣杀',
    directionBadge: '↓ 侧身退步 · 头顶劈扣',
    kind: 'compound',
    defaultReps: 6,
    durationSec: 3.5,
    floorArrow: { dir: 'backward' },
    shot: { ...SHOT.smash, contactT: 0.70 },
    expectedMotion: { minPeakGyro: 200, maxPeakGyro: 2600, hasSwing: true, swingWindow: [0.52, 0.84] },
    phases: [
      { id: 'ready', label: '准备', start: 0.0, end: 0.16, cue: 'tick' },
      { id: 'back_turn', label: '侧身退步', start: 0.16, end: 0.46, cue: 'step' },
      { id: 'trophy', label: '抬头架拍', start: 0.46, end: 0.6, cue: null },
      { id: 'swing_contact', label: '起跳扣杀!', start: 0.6, end: 0.8, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回位', start: 0.8, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.42, p: shift(SMASH_TROPHY, 0.08, 0.56) },
      { t: 0.58, p: shift(SMASH_TROPHY, 0.08, 0.68) },
      { t: 0.70, p: shift(SMASH_CONTACT, 0.04, 0.52) },
      { t: 0.82, p: shift(FH_FOLLOW_CROSS, 0.0, 0.42) },
      { t: 1.0, p: READY },
    ],
  },
  {
    id: 'combo_rally_fh_to_bh',
    pack: 'compound',
    name: '连续两拍：正手 → 反手',
    directionBadge: '→ 右移正手斜线 · ← 左移反手斜线',
    kind: 'compound',
    defaultReps: 6,
    durationSec: 4.5,
    floorArrow: { dir: 'rally_lr' },
    shot: { ...SHOT.fhCross, contactT: 0.32 },
    expectedMotion: { minPeakGyro: 170, maxPeakGyro: 2500, hasSwing: true, swingWindow: [0.22, 0.88] },
    phases: [
      { id: 'step_right', label: '右移引拍', start: 0.0, end: 0.24, cue: 'step' },
      { id: 'fh_contact', label: '第1拍 正手!', start: 0.24, end: 0.42, cue: 'swing', isSwingTarget: true },
      { id: 'cross_left', label: '急停左移', start: 0.42, end: 0.66, cue: 'step' },
      { id: 'bh_contact', label: '第2拍 反手!', start: 0.66, end: 0.84, cue: 'swing', isSwingTarget: true },
      { id: 'recover', label: '回中位', start: 0.84, end: 1.0, cue: null },
    ],
    keyframes: [
      { t: 0.0, p: READY },
      { t: 0.22, p: shift(FH_TAKEBACK, 0.68, 0) },
      { t: 0.32, p: shift(FH_CONTACT_CROSS, 0.65, 0) },
      { t: 0.42, p: shift(FH_FOLLOW_CROSS, 0.52, 0) },
      { t: 0.63, p: shift(BH_TAKEBACK, -0.7, 0) },
      { t: 0.74, p: shift(BH_CONTACT_CROSS, -0.66, 0) },
      { t: 0.85, p: shift(BH_FOLLOW_CROSS, -0.52, 0) },
      { t: 1.0, p: READY },
    ],
  },
];

export function sampleDrillPose(drill, progress) {
  const t = Math.max(0, Math.min(1, progress));
  const kfs = drill.keyframes;
  let a = kfs[0];
  let b = kfs[kfs.length - 1];
  for (let i = 0; i < kfs.length - 1; i++) {
    if (t >= kfs[i].t && t <= kfs[i + 1].t) {
      a = kfs[i];
      b = kfs[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, b.t - a.t);
  const raw = Math.max(0, Math.min(1, (t - a.t) / span));
  const u = raw * raw * (3 - 2 * raw);

  const lerp = (x, y) => x + (y - x) * u;
  const lerp3 = (v1, v2) => [lerp(v1[0], v2[0]), lerp(v1[1], v2[1]), lerp(v1[2], v2[2])];

  return {
    pelvis: lerp3(a.p.pelvis, b.p.pelvis),
    torsoYaw: lerp(a.p.torsoYaw, b.p.torsoYaw),
    torsoLean: lerp(a.p.torsoLean, b.p.torsoLean),
    lFoot: lerp3(a.p.lFoot, b.p.lFoot),
    rFoot: lerp3(a.p.rFoot, b.p.rFoot),
    rHand: lerp3(a.p.rHand, b.p.rHand),
    racketDir: lerp3(a.p.racketDir, b.p.racketDir),
    racketNormal: lerp3(a.p.racketNormal, b.p.racketNormal),
    rElbowPole: lerp3(a.p.rElbowPole, b.p.rElbowPole),
    lHand: lerp3(a.p.lHand, b.p.lHand),
    lElbowPole: lerp3(a.p.lElbowPole, b.p.lElbowPole),
    trail: Boolean(a.p.trail || b.p.trail),
  };
}

export function activePhaseAt(drill, progress) {
  const t = Math.max(0, Math.min(0.9999, progress));
  for (const ph of drill.phases) {
    if (t >= ph.start && t < ph.end) {
      return {
        ...ph,
        phaseProgress: (t - ph.start) / Math.max(0.0001, ph.end - ph.start),
      };
    }
  }
  const last = drill.phases[drill.phases.length - 1];
  return { ...last, phaseProgress: 1 };
}
