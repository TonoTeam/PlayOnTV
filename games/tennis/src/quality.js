// Live in-browser trial quality & dirty-data pre-checker.
// Flags low-energy forgotten swings, noisy idle trials, timing drift, and reversed direction
// by comparing against earlier valid trials of the same drill.

function resampleGyroChannels(samples, n = 40) {
  if (!samples.length) return new Float32Array(n * 3);
  const out = new Float32Array(n * 3);
  const maxIdx = samples.length - 1;
  for (let i = 0; i < n; i++) {
    const f = (i / (n - 1)) * maxIdx;
    const i0 = Math.floor(f);
    const i1 = Math.min(maxIdx, i0 + 1);
    const u = f - i0;
    const g0 = samples[i0].gyro;
    const g1 = samples[i1].gyro;
    out[i * 3] = g0[0] + (g1[0] - g0[0]) * u;
    out[i * 3 + 1] = g0[1] + (g1[1] - g0[1]) * u;
    out[i * 3 + 2] = g0[2] + (g1[2] - g0[2]) * u;
  }
  return out;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na < 1e-6 || nb < 1e-6) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function evaluateTrialQuality(trial, drill, previousGoodTrials = []) {
  const samples = trial.samples;
  const flags = [];

  if (samples.length < 30) {
    flags.push({ code: 'TOO_SHORT', label: '采样帧数过少（可能断流）' });
  }

  let peakGyro = 0;
  let peakIdx = 0;
  let peakAccel = 0;
  for (let i = 0; i < samples.length; i++) {
    const [gx, gy, gz] = samples[i].gyro;
    const [ax, ay, az] = samples[i].accel;
    const g = Math.hypot(gx, gy, gz);
    const a = Math.hypot(ax, ay, az);
    if (g > peakGyro) {
      peakGyro = g;
      peakIdx = i;
    }
    if (a > peakAccel) peakAccel = a;
  }

  const peakPhase = samples.length > 1 ? peakIdx / (samples.length - 1) : 0;
  const exp = drill.expectedMotion || {};

  if (exp.hasSwing && peakGyro < (exp.minPeakGyro || 130)) {
    flags.push({ code: 'MISSED_SWING', label: `疑似漏挥/发力太轻 (${Math.round(peakGyro)}°/s)` });
  }

  if (drill.kind === 'idle' && peakGyro > (exp.maxPeakGyro || 170)) {
    flags.push({ code: 'NOISY_IDLE', label: `静止样本晃动过大 (${Math.round(peakGyro)}°/s)` });
  }

  if (exp.swingWindow && exp.hasSwing && peakGyro >= (exp.minPeakGyro || 130)) {
    const [w0, w1] = exp.swingWindow;
    if (peakPhase < w0 - 0.18 || peakPhase > w1 + 0.18) {
      flags.push({ code: 'TIMING_DRIFT', label: '发力节拍与示范偏离较大' });
    }
  }

  // Compare directional correlation against prior clean trials of this same drill
  let consistencyScore = null;
  if (previousGoodTrials.length >= 2 && drill.kind !== 'idle') {
    const curVec = resampleGyroChannels(samples, 40);
    const sims = previousGoodTrials.slice(-6).map((t) => cosineSimilarity(curVec, resampleGyroChannels(t.samples, 40)));
    const meanSim = sims.reduce((a, b) => a + b, 0) / sims.length;
    consistencyScore = meanSim;
    if (meanSim < -0.2) {
      flags.push({ code: 'REVERSED_DIRECTION', label: '疑似正反手或方向做反！' });
    } else if (meanSim < 0.25 && exp.hasSwing) {
      flags.push({ code: 'INCONSISTENT_SHAPE', label: '轨迹与前几组差异较大' });
    }
  }

  const suspectDirty = flags.length > 0;
  const matchPercent = consistencyScore !== null
    ? Math.max(0, Math.min(99, Math.round((consistencyScore * 0.5 + 0.5) * 100)))
    : (suspectDirty ? 42 : 95);

  return {
    suspectDirty,
    flags,
    peakGyro: Math.round(peakGyro),
    peakAccel: Number(peakAccel.toFixed(2)),
    peakPhase: Number(peakPhase.toFixed(3)),
    consistencyScore: consistencyScore === null ? null : Number(consistencyScore.toFixed(3)),
    matchPercent,
  };
}
