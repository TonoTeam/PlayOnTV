import * as THREE from 'three';
import { TennisAvatar, SwingRibbon } from '../character.js';

// Smooth continuous pose blending between any two IK poses
function lerp(a, b, t) { return a + (b - a) * t; }
function lerp3(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }

function blendPose(a, b, t) {
  const u = Math.max(0, Math.min(1, t));
  return {
    pelvis: lerp3(a.pelvis, b.pelvis, u),
    torsoYaw: lerp(a.torsoYaw, b.torsoYaw, u),
    torsoLean: lerp(a.torsoLean, b.torsoLean, u),
    lFoot: lerp3(a.lFoot, b.lFoot, u),
    rFoot: lerp3(a.rFoot, b.rFoot, u),
    rHand: lerp3(a.rHand, b.rHand, u),
    racketDir: lerp3(a.racketDir, b.racketDir, u),
    racketNormal: lerp3(a.racketNormal, b.racketNormal, u),
    rElbowPole: lerp3(a.rElbowPole, b.rElbowPole, u),
    lHand: lerp3(a.lHand, b.lHand, u),
    lElbowPole: lerp3(a.lElbowPole, b.lElbowPole, u),
    trail: Boolean(b.trail),
  };
}

// Athletic core poses in player local space (facing -Z toward opponent)
const POSES = {
  ready: {
    pelvis: [0, 0.89, 0], torsoYaw: 0, torsoLean: 0.18,
    lFoot: [-0.29, 0, 0.06], rFoot: [0.29, 0, -0.04],
    rHand: [0.14, 1.02, -0.36], racketDir: [-0.24, 0.86, -0.45], racketNormal: [0.65, 0.15, -0.74],
    rElbowPole: [0.68, -0.58, 0.44], lHand: [0.05, 1.18, -0.46], lElbowPole: [-0.68, -0.52, 0.42], trail: false,
  },
  fhPrep: {
    pelvis: [0.04, 0.84, 0.02], torsoYaw: -1.05, torsoLean: 0.22,
    lFoot: [-0.28, 0, -0.22], rFoot: [0.36, 0, 0.2],
    rHand: [0.46, 0.96, 0.34], racketDir: [0.24, 0.84, 0.48], racketNormal: [0.78, -0.1, -0.62],
    rElbowPole: [0.75, -0.45, 0.45], lHand: [-0.24, 1.24, -0.44], lElbowPole: [-0.65, -0.35, 0.2], trail: false,
  },
  fhContact: {
    pelvis: [0.02, 0.87, -0.08], torsoYaw: 0.35, torsoLean: 0.2,
    lFoot: [-0.32, 0, -0.28], rFoot: [0.34, 0.04, 0.16],
    rHand: [0.3, 1.02, -0.52], racketDir: [0.88, 0.16, -0.44], racketNormal: [-0.45, 0.08, -0.88],
    rElbowPole: [0.65, -0.58, 0.45], lHand: [-0.44, 1.12, 0.1], lElbowPole: [-0.75, -0.45, 0.45], trail: true,
  },
  fhFollow: {
    pelvis: [-0.02, 0.92, -0.1], torsoYaw: 0.98, torsoLean: 0.14,
    lFoot: [-0.32, 0, -0.26], rFoot: [0.28, 0.06, 0.14],
    rHand: [-0.3, 1.44, -0.2], racketDir: [-0.66, 0.5, 0.55], racketNormal: [-0.45, -0.75, -0.48],
    rElbowPole: [0.18, -0.45, -0.82], lHand: [-0.38, 1.04, 0.28], lElbowPole: [-0.7, -0.5, 0.55], trail: true,
  },
  fhTopFollow: {
    pelvis: [-0.02, 0.95, -0.08], torsoYaw: 0.92, torsoLean: 0.12,
    lFoot: [-0.32, 0, -0.26], rFoot: [0.28, 0.08, 0.14],
    rHand: [-0.18, 1.6, -0.16], racketDir: [-0.3, 0.9, 0.32], racketNormal: [-0.4, -0.65, -0.6],
    rElbowPole: [0.22, -0.35, -0.85], lHand: [-0.38, 1.04, 0.26], lElbowPole: [-0.7, -0.5, 0.55], trail: true,
  },
  bhPrep: {
    pelvis: [-0.04, 0.84, 0.02], torsoYaw: 1.12, torsoLean: 0.22,
    lFoot: [-0.36, 0, 0.24], rFoot: [0.24, 0, -0.24],
    rHand: [-0.36, 0.96, 0.3], racketDir: [-0.32, 0.8, 0.5], racketNormal: [-0.78, 0.1, -0.62],
    rElbowPole: [-0.25, -0.65, -0.45], lHand: [-0.38, 1.12, 0.26], lElbowPole: [-0.78, -0.45, 0.45], trail: false,
  },
  bhContact: {
    pelvis: [0, 0.87, -0.08], torsoYaw: -0.28, torsoLean: 0.2,
    lFoot: [-0.34, 0.04, 0.18], rFoot: [0.28, 0, -0.3],
    rHand: [0.2, 1.04, -0.52], racketDir: [-0.82, 0.18, -0.54], racketNormal: [0.52, 0.08, -0.85],
    rElbowPole: [0.48, -0.65, 0.55], lHand: [-0.5, 1.12, 0.36], lElbowPole: [-0.75, -0.45, 0.56], trail: true,
  },
  bhFollow: {
    pelvis: [0.02, 0.92, -0.08], torsoYaw: -0.86, torsoLean: 0.14,
    lFoot: [-0.32, 0.05, 0.16], rFoot: [0.28, 0, -0.28],
    rHand: [0.6, 1.44, -0.18], racketDir: [0.72, 0.66, 0.22], racketNormal: [0.68, -0.42, -0.6],
    rElbowPole: [0.76, -0.45, 0.45], lHand: [-0.52, 1.06, 0.44], lElbowPole: [-0.72, -0.45, 0.6], trail: true,
  },
  bhSliceFollow: {
    pelvis: [-0.02, 0.82, -0.08], torsoYaw: -0.42, torsoLean: 0.24,
    lFoot: [-0.34, 0.02, 0.18], rFoot: [0.28, 0, -0.32],
    rHand: [0.44, 0.88, -0.44], racketDir: [0.52, 0.18, -0.82], racketNormal: [0.2, 0.6, -0.77],
    rElbowPole: [0.65, -0.55, 0.45], lHand: [-0.5, 1.08, 0.36], lElbowPole: [-0.72, -0.45, 0.56], trail: true,
  },
  serveToss: {
    pelvis: [0.02, 0.86, 0.04], torsoYaw: -0.95, torsoLean: -0.12,
    lFoot: [-0.26, 0, -0.22], rFoot: [0.34, 0, 0.24],
    rHand: [0.42, 1.54, 0.2], racketDir: [0.12, -0.42, 0.88], racketNormal: [0.85, 0.2, -0.48],
    rElbowPole: [0.85, 0.1, 0.4], lHand: [-0.1, 1.84, -0.34], lElbowPole: [-0.6, 0.1, -0.3], trail: false,
  },
  smashContact: {
    pelvis: [0, 1.04, -0.06], torsoYaw: 0.22, torsoLean: 0.18,
    lFoot: [-0.26, 0.14, -0.22], rFoot: [0.28, 0.16, 0.14],
    rHand: [0.22, 1.92, -0.32], racketDir: [0.16, 0.92, -0.34], racketNormal: [0, -0.32, -0.95],
    rElbowPole: [0.65, 0.2, 0.3], lHand: [-0.36, 1.12, 0.16], lElbowPole: [-0.7, -0.4, 0.4], trail: true,
  },
};

export class MatchPlayer {
  constructor({ scene, isOpponent = false, spawnDust }) {
    this.isOpponent = isOpponent;
    this.spawnDust = spawnDust;

    this.group = new THREE.Group();
    if (isOpponent) this.group.rotation.y = Math.PI;
    scene.add(this.group);

    this.avatar = new TennisAvatar({ ghost: false });
    this.group.add(this.avatar.root);

    // Customize Opponent kit to Navy + Lime once Xbot loads
    if (isOpponent) {
      const tintInterval = setInterval(() => {
        if (!this.avatar.ready) return;
        clearInterval(tintInterval);
        this.avatar.root.traverse((obj) => {
          if (!obj.isMesh || !obj.material) return;
          const n = obj.name.toLowerCase();
          if (n.includes('surface')) {
            obj.material = obj.material.clone();
            obj.material.color.setHex(0x1e2d4a); // sleek navy athletic kit
          } else if (n.includes('joint')) {
            obj.material = obj.material.clone();
            obj.material.color.setHex(0xa3e635); // electric lime accent
          }
        });
      }, 80);
    }

    this.ribbon = new SwingRibbon(isOpponent ? 0xa3e635 : 0x38e8ff, 26);
    scene.add(this.ribbon.mesh);

    // Court kinematics
    this.x = 0;
    this.z = isOpponent ? -10.8 : 10.8;
    this.vx = 0;
    this.vz = 0;
    this.targetX = 0;
    this.targetZ = this.z;
    this.maxSpeed = isOpponent ? 6.8 : 7.6;

    // Continuous blended animation state
    this.animState = 'ready'; // 'ready' | 'prep_fh' | 'prep_bh' | 'serve_toss' | 'swing' | 'miss'
    this.swingStyle = 'FH_CROSS';
    this.swingTimer = 0;
    this.swingDuration = 0.56;
    this.splitStepTimer = 0;
    this.stridePhase = 0;
    this.dustCooldown = 0;
    this.currentPose = { ...POSES.ready };
  }

  setPosition(x, z) {
    this.x = x;
    this.z = z;
    this.targetX = x;
    this.targetZ = z;
    this.vx = 0;
    this.vz = 0;
    this.group.position.set(x, 0, z);
  }

  setTarget(x, z) {
    this.targetX = x;
    this.targetZ = z;
  }

  triggerSplitStep() {
    if (this.animState === 'ready') this.splitStepTimer = 0.28;
  }

  setPrep(side) {
    if (this.animState === 'swing' || this.animState === 'serve_toss') return;
    if (side === 'forehand') this.animState = 'prep_fh';
    else if (side === 'backhand') this.animState = 'prep_bh';
    else this.animState = 'ready';
  }

  startServeToss() {
    this.animState = 'serve_toss';
    this.ribbon.clear();
  }

  triggerSwing(style = 'FH_CROSS', colorHex = 0x38e8ff) {
    this.animState = 'swing';
    this.swingStyle = style;
    this.swingTimer = 0;
    this.swingDuration = style === 'VOLLEY' ? 0.42 : 0.56;
    this.ribbon.mesh.material.color.set(colorHex);
    this.ribbon.clear();
  }

  triggerMiss() {
    if (this.animState !== 'swing') {
      this.animState = 'miss';
      this.swingTimer = 0;
    }
  }

  getRacketWorldPos() {
    if (this.avatar.ready) return this.avatar.getRacketSweetSpotWorld();
    return new THREE.Vector3(this.x, 1.1, this.z);
  }

  update(dt, liveIMUQuat = null, liveBlend = 0.38, liveLiftOffset = 0, liveTiltQuat = null) {
    // 1. Smooth athletic movement toward targetX / targetZ with acceleration & braking
    const dx = this.targetX - this.x;
    const dz = this.targetZ - this.z;
    const dist = Math.hypot(dx, dz);
    let desiredVx = 0;
    let desiredVz = 0;
    if (dist > 0.08) {
      const speed = Math.min(this.maxSpeed, dist * 5.2);
      desiredVx = (dx / dist) * speed;
      desiredVz = (dz / dist) * speed;
    }
    const accel = 1 - Math.exp(-dt * 11.5);
    const prevVx = this.vx;
    this.vx += (desiredVx - this.vx) * accel;
    this.vz += (desiredVz - this.vz) * accel;

    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.group.position.set(this.x, 0, this.z);

    // Sneaker dust puffs when sprinting or braking hard laterally!
    const speedMag = Math.hypot(this.vx, this.vz);
    this.dustCooldown = Math.max(0, this.dustCooldown - dt);
    if (this.spawnDust && this.dustCooldown <= 0 && (speedMag > 4.2 || Math.abs(this.vx - prevVx) > 1.4)) {
      this.spawnDust(this.x, this.z);
      this.dustCooldown = 0.11;
    }

    // 2. Compute desired athletic pose based on current state + running stride!
    let targetPose = POSES.ready;
    let blendRate = 12;

    if (this.animState === 'swing') {
      this.swingTimer += dt;
      const u = Math.min(1, this.swingTimer / this.swingDuration);
      const isBH = this.swingStyle.startsWith('BH_');
      const isSmash = this.swingStyle === 'SMASH' || this.swingStyle === 'SERVE';
      const isTop = this.swingStyle === 'FH_TOPSPIN';
      const isSlice = this.swingStyle === 'BH_SLICE';

      const prepP = isSmash ? POSES.serveToss : isBH ? POSES.bhPrep : POSES.fhPrep;
      const hitP = isSmash ? POSES.smashContact : isBH ? POSES.bhContact : POSES.fhContact;
      const followP = isSlice
        ? POSES.bhSliceFollow
        : isBH
          ? POSES.bhFollow
          : isTop
            ? POSES.fhTopFollow
            : POSES.fhFollow;

      if (u < 0.24) targetPose = blendPose(prepP, hitP, u / 0.24);
      else if (u < 0.64) targetPose = blendPose(hitP, followP, (u - 0.24) / 0.4);
      else targetPose = blendPose(followP, POSES.ready, (u - 0.64) / 0.36);

      blendRate = 24;
      if (u >= 1) {
        this.animState = 'ready';
      }
    } else if (this.animState === 'serve_toss') {
      targetPose = POSES.serveToss;
      blendRate = 10;
    } else if (this.animState === 'prep_fh') {
      targetPose = POSES.fhPrep;
      blendRate = 11;
    } else if (this.animState === 'prep_bh') {
      targetPose = POSES.bhPrep;
      blendRate = 11;
    } else if (this.animState === 'miss') {
      this.swingTimer += dt;
      targetPose = { ...POSES.ready, pelvis: [0, 0.82, 0], torsoLean: 0.32 };
      if (this.swingTimer > 0.65) this.animState = 'ready';
    } else {
      targetPose = POSES.ready;
    }

    // 3. Layer continuous athletic running footwork & body lean on top of upper-body state!
    const localVx = this.isOpponent ? -this.vx : this.vx;
    const localVz = this.isOpponent ? -this.vz : this.vz;
    let composed = {
      ...targetPose,
      pelvis: [...targetPose.pelvis],
      lFoot: [...targetPose.lFoot],
      rFoot: [...targetPose.rFoot],
      rHand: [...targetPose.rHand],
      lHand: [...targetPose.lHand],
    };

    if (speedMag > 0.45 && this.animState !== 'swing') {
      this.stridePhase += dt * (4.5 + speedMag * 1.45);
      const runFactor = Math.min(1, speedMag / 5.5);
      const s = Math.sin(this.stridePhase);
      const c = Math.cos(this.stridePhase);

      // Dynamic stride legs (alternating lift & push, zero foot sliding!)
      const strideX = (localVx / Math.max(1, speedMag)) * 0.38 * runFactor;
      const strideZ = (localVz / Math.max(1, speedMag)) * 0.38 * runFactor;
      composed.lFoot = [
        -0.25 + strideX * s,
        Math.max(0, c) * 0.2 * runFactor,
        0.04 + strideZ * s,
      ];
      composed.rFoot = [
        0.25 - strideX * s,
        Math.max(0, -c) * 0.2 * runFactor,
        -0.04 - strideZ * s,
      ];
      // Athletic vertical running bounce & directional lean
      composed.pelvis[1] = 0.85 + Math.abs(c) * 0.06 * runFactor;
      composed.torsoLean = 0.2 + runFactor * 0.14;
      composed.torsoYaw += Math.max(-0.45, Math.min(0.45, -localVx * 0.07));
    } else if (this.splitStepTimer > 0) {
      this.splitStepTimer = Math.max(0, this.splitStepTimer - dt);
      const hop = Math.sin((this.splitStepTimer / 0.28) * Math.PI);
      composed.pelvis[1] += hop * 0.1;
      composed.lFoot[1] += hop * 0.08;
      composed.rFoot[1] += hop * 0.08;
    } else if (this.animState === 'ready') {
      // Subtle living athletic idle breathing bounce
      const breath = Math.sin(performance.now() * 0.0045) * 0.015;
      composed.pelvis[1] += breath;
      composed.rHand[1] += breath;
      composed.lHand[1] += breath;
    }

    // 4. Nintendo Switch Sports-style clean avatar animation:
    // Body stance & left/right side are driven cleanly by game context (ready / fhPrep / bhPrep / swing),
    // so the protagonist NEVER flips left<->right or twists behind their back from 6-axis Yaw drift!
    // In Grip Check mode (liveBlend >= 0.8), mirror subtle upright wrist roll/pitch only.
    this.currentPose = blendPose(this.currentPose, composed, 1 - Math.exp(-dt * blendRate));
    this.avatar.applyPose(this.currentPose);

    if (!this.isOpponent && liveTiltQuat && liveBlend >= 0.8 && this.animState === 'ready') {
      // Gentle grip-check preview: tilt racket face directly with pure gravity roll/pitch (capped smoothly)
      this.avatar.racket.quaternion.slerp(liveTiltQuat, 0.55);
    }

    // Swing arc ribbon on racket tip during active swing!
    if (this.animState === 'swing' && this.swingTimer < this.swingDuration * 0.72) {
      this.ribbon.push(this.avatar.getRacketTipWorld());
    } else if (this.ribbon.points.length > 0) {
      this.ribbon.points.shift();
      this.ribbon.rebuild();
    }
  }
}
