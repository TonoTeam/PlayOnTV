import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { solveTwoBoneIK, buildRacketQuaternion } from './ik.js';

const XBOT_URL = (typeof window !== 'undefined' && window.__VS_TV_MODE__)
  ? './assets/Xbot_tv.glb'
  : './assets/Xbot.glb';

let sharedGLTFPromise = null;
function loadSharedXbotGLTF() {
  if (!sharedGLTFPromise) {
    const loader = new GLTFLoader();
    sharedGLTFPromise = new Promise((resolve, reject) => {
      loader.load(XBOT_URL, resolve, undefined, reject);
    });
  }
  return sharedGLTFPromise;
}

function makeMat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.roughness ?? 0.45,
    metalness: opts.metalness ?? 0.08,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 0,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    depthWrite: opts.depthWrite ?? true,
  });
}

export function buildDetailedRacket({ ghost = false, accentColor = 0x2563eb } = {}) {
  const root = new THREE.Group();

  const frameMat = ghost
    ? makeMat(0x52ffbe, { emissive: 0x1ee697, emissiveIntensity: 0.55, transparent: true, opacity: 0.85, roughness: 0.25 })
    : makeMat(0x111827, { roughness: 0.3, metalness: 0.45 });
  const accentMat = ghost
    ? makeMat(0xa7ffdf, { emissive: 0x34f5a8, emissiveIntensity: 0.7, transparent: true, opacity: 0.9 })
    : makeMat(accentColor, { roughness: 0.28, metalness: 0.2 });
  const gripMat = ghost
    ? makeMat(0x34f5a8, { transparent: true, opacity: 0.65 })
    : makeMat(0xf8fafc, { roughness: 0.8 });
  const stringMat = makeMat(ghost ? 0xc2ffea : 0xeff6f1, {
    transparent: true,
    opacity: ghost ? 0.45 : 0.72,
    roughness: 0.4,
  });

  // Grip centered near hand palm at y=0 (handle spans y=-0.05 to y=+0.18)
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.017, 0.23, 12), gripMat);
  grip.position.y = 0.065;
  grip.castShadow = !ghost;
  root.add(grip);

  // Throat V-arms + Oval head merged into 1 single draw call!
  const frameParts = [];
  for (const s of [-1, 1]) {
    const tg = new THREE.CylinderGeometry(0.008, 0.0095, 0.16, 8);
    tg.rotateZ(-s * 0.41);
    tg.translate(s * 0.044, 0.25, 0);
    frameParts.push(tg);
  }
  const headGeo = new THREE.TorusGeometry(0.145, 0.012, 10, 28);
  headGeo.scale(1.0, 1.24, 0.85);
  headGeo.translate(0, 0.47, 0);
  frameParts.push(headGeo);
  const mergedFrame = mergeGeometries(frameParts, false);
  frameParts.forEach((g) => g.dispose());
  if (mergedFrame) {
    const headMesh = new THREE.Mesh(mergedFrame, frameMat);
    headMesh.castShadow = !ghost;
    root.add(headMesh);
  }

  const capGeo = new THREE.CylinderGeometry(0.02, 0.019, 0.018, 10);
  capGeo.translate(0, -0.05, 0);
  const rimGeo = new THREE.TorusGeometry(0.147, 0.0065, 6, 22, Math.PI);
  rimGeo.scale(1.0, 1.24, 0.92);
  rimGeo.translate(0, 0.47, 0);
  const mergedAccent = mergeGeometries([capGeo, rimGeo], false);
  capGeo.dispose();
  rimGeo.dispose();
  if (mergedAccent) {
    root.add(new THREE.Mesh(mergedAccent, accentMat));
  }

  // String bed — merged into 1 single draw call instead of 20 separate meshes!
  const stringParts = [];
  for (let i = -4; i <= 4; i++) {
    const x = i * 0.027;
    const h = Math.sqrt(Math.max(0.001, 0.138 * 0.138 - x * x)) * 2.4;
    const g = new THREE.BoxGeometry(0.0028, h, 0.0028);
    g.translate(x, 0.47, 0);
    stringParts.push(g);
  }
  for (let j = -5; j <= 5; j++) {
    const yOff = j * 0.028;
    const ny = yOff / 1.24;
    const w = Math.sqrt(Math.max(0.001, 0.138 * 0.138 - ny * ny)) * 1.95;
    const g = new THREE.BoxGeometry(w, 0.0028, 0.0028);
    g.translate(0, 0.47 + yOff, 0);
    stringParts.push(g);
  }
  const mergedStrings = mergeGeometries(stringParts, false);
  stringParts.forEach((g) => g.dispose());
  if (mergedStrings) {
    root.add(new THREE.Mesh(mergedStrings, stringMat));
  }

  // Front (emerald) & Back (coral) string dampeners so racket face angle is crystal clear
  const frontTag = new THREE.Mesh(
    new THREE.BoxGeometry(0.056, 0.024, 0.009),
    makeMat(0x34f5a8, { emissive: 0x10b981, emissiveIntensity: 0.55 })
  );
  frontTag.position.set(0, 0.33, 0.011);
  root.add(frontTag);

  const backTag = new THREE.Mesh(
    new THREE.BoxGeometry(0.056, 0.024, 0.009),
    makeMat(0xff7a59, { emissive: 0xea580c, emissiveIntensity: 0.45 })
  );
  backTag.position.set(0, 0.33, -0.011);
  root.add(backTag);

  const sweetSpotAnchor = new THREE.Object3D();
  sweetSpotAnchor.position.set(0, 0.47, 0);
  root.add(sweetSpotAnchor);

  const tipAnchor = new THREE.Object3D();
  tipAnchor.position.set(0, 0.65, 0);
  root.add(tipAnchor);

  return { root, tipAnchor, sweetSpotAnchor };
}

/**
 * Full Skinned-Mesh Humanoid Avatar (Mixamo Xbot.glb) driven by exact World-Space
 * Analytical 2-Bone IK for both legs (feet planted flat on court) and both arms
 * (right hand gripping the racket cleanly at the exact target swing point).
 */
export class TennisAvatar {
  constructor({ ghost = false } = {}) {
    this.ghost = ghost;
    this.root = new THREE.Group();
    this.ready = false;
    this.bones = {};
    this.restQuats = {};
    this.lengths = {};
    this.baseHipsY = 0.96;
    this.latestPose = null;

    // World-aligned racket mounted inside avatar root so grip & string face are 100% exact
    const { root: racketMesh, tipAnchor, sweetSpotAnchor } = buildDetailedRacket({
      ghost,
      accentColor: ghost ? 0x34f5a8 : 0xff6b4a,
    });
    this.racket = racketMesh;
    this.tipAnchor = tipAnchor;
    this.sweetSpotAnchor = sweetSpotAnchor;
    this.root.add(this.racket);

    // Subtle ground court shadow/position ring
    this.shadowRing = new THREE.Mesh(
      new THREE.RingGeometry(0.28, 0.38, 36),
      new THREE.MeshBasicMaterial({
        color: ghost ? 0x34f5a8 : 0x38e8ff,
        transparent: true,
        opacity: ghost ? 0.5 : 0.34,
        side: THREE.DoubleSide,
      })
    );
    this.shadowRing.rotation.x = -Math.PI / 2;
    this.shadowRing.position.y = 0.012;
    this.root.add(this.shadowRing);

    this.loadRiggedModel();
  }

  async loadRiggedModel() {
    try {
      const gltf = await loadSharedXbotGLTF();
      const model = SkeletonUtils.clone(gltf.scene);

      // Xbot faces +Z in bind pose; rotate inner rig 180 deg around Y so character faces -Z (toward net)
      this.modelHolder = new THREE.Group();
      this.modelHolder.rotation.y = Math.PI;
      this.modelHolder.add(model);
      this.root.add(this.modelHolder);

      // Style materials: Coach = crisp white/navy/coral Switch athlete; Ghost = glowing emerald hologram
      model.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.castShadow = !this.ghost;
        obj.receiveShadow = !this.ghost;
        if (this.ghost) {
          const isJoint = obj.name.toLowerCase().includes('joint');
          obj.material = makeMat(isJoint ? 0x22d3ee : 0x52ffbe, {
            emissive: isJoint ? 0x0ea5e9 : 0x10b981,
            emissiveIntensity: isJoint ? 0.55 : 0.35,
            transparent: true,
            opacity: isJoint ? 0.52 : 0.38,
            roughness: 0.25,
            depthWrite: false,
          });
        } else {
          const isJoint = obj.name.toLowerCase().includes('joint');
          obj.material = isJoint
            ? makeMat(0x1e3a5f, { roughness: 0.38, metalness: 0.15 })
            : makeMat(0xf4f7fb, { roughness: 0.42, metalness: 0.08 });
        }
      });

      // Resolve Mixamo bones
      const needed = [
        'mixamorigHips',
        'mixamorigSpine',
        'mixamorigSpine1',
        'mixamorigSpine2',
        'mixamorigNeck',
        'mixamorigHead',
        'mixamorigLeftShoulder',
        'mixamorigLeftArm',
        'mixamorigLeftForeArm',
        'mixamorigLeftHand',
        'mixamorigRightShoulder',
        'mixamorigRightArm',
        'mixamorigRightForeArm',
        'mixamorigRightHand',
        'mixamorigLeftUpLeg',
        'mixamorigLeftLeg',
        'mixamorigLeftFoot',
        'mixamorigRightUpLeg',
        'mixamorigRightLeg',
        'mixamorigRightFoot',
      ];
      for (const name of needed) {
        const b = model.getObjectByName(name);
        if (b) {
          this.bones[name] = b;
          this.restQuats[name] = b.quaternion.clone();
        }
      }

      // Attach athletic coral visor to head & wristband to right wrist for tennis flair
      if (this.bones.mixamorigHead) {
        const visorColor = this.ghost ? 0x38e8ff : 0xff6b4a;
        const visorMat = makeMat(visorColor, {
          emissive: this.ghost ? 0x38e8ff : 0x000000,
          emissiveIntensity: this.ghost ? 0.55 : 0,
          transparent: this.ghost,
          opacity: this.ghost ? 0.65 : 1,
          roughness: 0.35,
        });
        const visorGroup = new THREE.Group();
        // Mixamo head bones are in centimeter scale (100x under Armature scale 0.01)
        const band = new THREE.Mesh(new THREE.TorusGeometry(10.6, 1.8, 8, 24), visorMat);
        band.position.set(0, 14.5, 0.5);
        band.rotation.x = Math.PI / 2;
        visorGroup.add(band);
        const brim = new THREE.Mesh(new THREE.BoxGeometry(15.5, 1.4, 9.5), visorMat);
        brim.position.set(0, 14.8, 10.5);
        brim.rotation.x = -0.08;
        visorGroup.add(brim);
        this.bones.mixamorigHead.add(visorGroup);
      }

      // Measure exact bind-pose world lengths of limbs
      this.root.updateMatrixWorld(true);
      const wPos = (name) => new THREE.Vector3().setFromMatrixPosition(this.bones[name].matrixWorld);
      this.baseHipsLocalPos = this.bones.mixamorigHips.position.clone();
      this.baseHipsWorldY = wPos('mixamorigHips').y;
      this.baseFootWorldY = Math.min(wPos('mixamorigLeftFoot').y, wPos('mixamorigRightFoot').y);

      this.lengths = {
        rUpperArm: wPos('mixamorigRightArm').distanceTo(wPos('mixamorigRightForeArm')),
        rForeArm: wPos('mixamorigRightForeArm').distanceTo(wPos('mixamorigRightHand')),
        lUpperArm: wPos('mixamorigLeftArm').distanceTo(wPos('mixamorigLeftForeArm')),
        lForeArm: wPos('mixamorigLeftForeArm').distanceTo(wPos('mixamorigLeftHand')),
        lThigh: wPos('mixamorigLeftUpLeg').distanceTo(wPos('mixamorigLeftLeg')),
        lShin: wPos('mixamorigLeftLeg').distanceTo(wPos('mixamorigLeftFoot')),
        rThigh: wPos('mixamorigRightUpLeg').distanceTo(wPos('mixamorigRightLeg')),
        rShin: wPos('mixamorigRightLeg').distanceTo(wPos('mixamorigRightFoot')),
      };

      this.restQuatPairs = Object.entries(this.restQuats).map(([n, q]) => [this.bones[n], q]);
      this._yAxis = new THREE.Vector3(0, 1, 0);
      this._tmpQ1 = new THREE.Quaternion();
      this._tmpQ2 = new THREE.Quaternion();
      this._tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
      this._rootQuat = new THREE.Quaternion();
      this._vLFoot = new THREE.Vector3();
      this._vRFoot = new THREE.Vector3();
      this._vLKnee = new THREE.Vector3();
      this._vRKnee = new THREE.Vector3();
      this._vRHand = new THREE.Vector3();
      this._vRElbow = new THREE.Vector3();
      this._vLHand = new THREE.Vector3();
      this._vLElbow = new THREE.Vector3();
      this._vHandW = new THREE.Vector3();
      this._vRacketDir = new THREE.Vector3();
      this._vRacketNorm = new THREE.Vector3();
      this.ready = true;
      if (this.latestPose) this.applyPose(this.latestPose);
    } catch (err) {
      console.error('Failed to load Xbot.glb rigged character:', err);
    }
  }

  resetToBindPose() {
    const pairs = this.restQuatPairs;
    if (pairs) {
      for (let i = 0; i < pairs.length; i++) {
        pairs[i][0].quaternion.copy(pairs[i][1]);
      }
    }
    if (this.bones.mixamorigHips && this.baseHipsLocalPos) {
      this.bones.mixamorigHips.position.copy(this.baseHipsLocalPos);
    }
  }

  /**
   * Apply biomechanical world-space IK pose (zero per-frame allocations!)
   */
  applyPose(p) {
    this.latestPose = p;
    if (!this.ready) return;

    this.resetToBindPose();

    const hips = this.bones.mixamorigHips;
    const spine = this.bones.mixamorigSpine;
    const spine1 = this.bones.mixamorigSpine1;
    const spine2 = this.bones.mixamorigSpine2;
    const head = this.bones.mixamorigHead;

    const px = p.pelvis[0];
    const py = p.pelvis[1];
    const pz = p.pelvis[2];
    const dropY = py - this.baseHipsWorldY;
    const armScale = hips.parent ? Math.abs(hips.parent.scale.x) || 0.01 : 0.01;
    hips.position.set(
      this.baseHipsLocalPos.x - px / armScale,
      this.baseHipsLocalPos.y + dropY / armScale,
      this.baseHipsLocalPos.z - pz / armScale
    );

    const yaw = p.torsoYaw || 0;
    const lean = p.torsoLean || 0.14;
    this._tmpQ1.setFromAxisAngle(this._yAxis, yaw * 0.35);
    hips.quaternion.premultiply(this._tmpQ1);

    if (spine) {
      this._tmpEuler.set(lean * 0.45, yaw * 0.3, 0, 'YXZ');
      this._tmpQ1.setFromEuler(this._tmpEuler);
      spine.quaternion.multiply(this._tmpQ1);
    }
    if (spine1) {
      this._tmpEuler.set(lean * 0.55, yaw * 0.35, 0, 'YXZ');
      this._tmpQ1.setFromEuler(this._tmpEuler);
      spine1.quaternion.multiply(this._tmpQ1);
    }
    if (spine2) {
      this._tmpEuler.set(0, yaw * 0.12, 0, 'YXZ');
      this._tmpQ1.setFromEuler(this._tmpEuler);
      spine2.quaternion.multiply(this._tmpQ1);
    }
    if (head) {
      this._tmpEuler.set(-lean * 0.55, -yaw * 0.72, 0, 'YXZ');
      this._tmpQ1.setFromEuler(this._tmpEuler);
      head.quaternion.multiply(this._tmpQ1);
    }

    this.shadowRing.position.set(px, 0.012, pz);
    this.root.updateMatrixWorld(true);

    const mw = this.root.matrixWorld;
    this.root.getWorldQuaternion(this._rootQuat);
    const rq = this._rootQuat;
    const footLiftY = this.baseFootWorldY;
    const sinYaw = Math.sin(yaw) * 0.25;

    this._vLFoot.set(p.lFoot[0], p.lFoot[1] + footLiftY, p.lFoot[2]).applyMatrix4(mw);
    this._vRFoot.set(p.rFoot[0], p.rFoot[1] + footLiftY, p.rFoot[2]).applyMatrix4(mw);
    this._vLKnee.set(-0.28 + sinYaw, 0.08, -1.0).applyQuaternion(rq).normalize();
    this._vRKnee.set(0.28 + sinYaw, 0.08, -1.0).applyQuaternion(rq).normalize();

    solveTwoBoneIK(
      this.bones.mixamorigLeftUpLeg,
      this.bones.mixamorigLeftLeg,
      this.bones.mixamorigLeftFoot,
      this._vLFoot,
      this._vLKnee,
      this.lengths.lThigh,
      this.lengths.lShin
    );
    solveTwoBoneIK(
      this.bones.mixamorigRightUpLeg,
      this.bones.mixamorigRightLeg,
      this.bones.mixamorigRightFoot,
      this._vRFoot,
      this._vRKnee,
      this.lengths.rThigh,
      this.lengths.rShin
    );

    const rEP = p.rElbowPole;
    this._vRHand.set(p.rHand[0], p.rHand[1], p.rHand[2]).applyMatrix4(mw);
    this._vRElbow.set(rEP ? rEP[0] : 0.65, rEP ? rEP[1] : -0.55, rEP ? rEP[2] : 0.45).applyQuaternion(rq).normalize();
    solveTwoBoneIK(
      this.bones.mixamorigRightArm,
      this.bones.mixamorigRightForeArm,
      this.bones.mixamorigRightHand,
      this._vRHand,
      this._vRElbow,
      this.lengths.rUpperArm,
      this.lengths.rForeArm
    );

    const lEP = p.lElbowPole;
    this._vLHand.set(p.lHand[0], p.lHand[1], p.lHand[2]).applyMatrix4(mw);
    this._vLElbow.set(lEP ? lEP[0] : -0.65, lEP ? lEP[1] : -0.55, lEP ? lEP[2] : 0.4).applyQuaternion(rq).normalize();
    solveTwoBoneIK(
      this.bones.mixamorigLeftArm,
      this.bones.mixamorigLeftForeArm,
      this.bones.mixamorigLeftHand,
      this._vLHand,
      this._vLElbow,
      this.lengths.lUpperArm,
      this.lengths.lForeArm
    );

    this.bones.mixamorigRightHand.updateWorldMatrix(true, false);
    this._vHandW.setFromMatrixPosition(this.bones.mixamorigRightHand.matrixWorld);
    this.root.worldToLocal(this._vHandW);
    this.racket.position.copy(this._vHandW);
    this._vRacketDir.set(p.racketDir[0], p.racketDir[1], p.racketDir[2]);
    this._vRacketNorm.set(p.racketNormal[0], p.racketNormal[1], p.racketNormal[2]);
    buildRacketQuaternion(this._vRacketDir, this._vRacketNorm, this.racket.quaternion);
  }

  /**
   * Drives the Player Ghost Mirror Avatar 1:1 from the live StickS3 RacketPose quaternion!
   * Grip convention (exact match with StickS3 & RacketPose.swift):
   *   - USB port down (-Y), top of StickS3 up (+Y)
   *   - Screen + front voice button facing YOU (+Z, emerald front dampener faces you!)
   */
  applyLiveIMUOrientation(quat, swingSpeed = 0, liftOffset = 0) {
    // Live racket tip direction (+Y) in world space
    const racketDir = new THREE.Vector3(0, 1, 0).applyQuaternion(quat).normalize();

    // Only follow natural tilt/reach of the racket head (never invert wrist twist!)
    const sideHint = Math.max(-0.85, Math.min(0.85, racketDir.x * 0.85));
    const heightHint = Math.max(-0.28, Math.min(0.48, (racketDir.y - 0.85) * 0.35 + liftOffset));

    const torsoYaw = -sideHint * 0.38;
    const rHand = [
      0.22 + sideHint * 0.32,
      1.04 + heightHint,
      -0.36 + Math.abs(sideHint) * 0.1,
    ];
    const lHand = [
      -0.26,
      1.06,
      -0.32,
    ];

    this.applyPose({
      pelvis: [0, 0.89, 0],
      torsoYaw,
      torsoLean: 0.14,
      lFoot: [-0.28, 0, 0.08],
      rFoot: [0.28, 0, -0.06],
      rHand,
      racketDir: [0, 1, 0],
      racketNormal: [0, 0, 1],
      rElbowPole: [0.68, -0.6, 0.45],
      lHand,
      lElbowPole: [-0.65, -0.55, 0.4],
      trail: swingSpeed > 110,
    });

    // Apply the exact 1:1 sensor quaternion directly to the racket (zero reconstruction distortion!)
    this.racket.quaternion.copy(quat);

    const pulse = 1 + Math.min(0.42, swingSpeed / 850);
    this.shadowRing.scale.set(pulse, pulse, 1);
  }

  getRacketTipWorld(target = new THREE.Vector3()) {
    this.root.updateWorldMatrix(true, true);
    return this.tipAnchor.getWorldPosition(target);
  }

  getRacketSweetSpotWorld(target = new THREE.Vector3()) {
    this.root.updateWorldMatrix(true, true);
    return this.sweetSpotAnchor.getWorldPosition(target);
  }
}

export class SwingRibbon {
  constructor(color = 0x38e8ff, maxPoints = 36) {
    this.maxPoints = maxPoints;
    this.points = [];
    const positions = new Float32Array(maxPoints * 2 * 3);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const indices = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    geom.setIndex(indices);
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.58,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(geom, mat);
    this.mesh.frustumCulled = false;
  }

  clear() {
    this.points = [];
    this.mesh.geometry.setDrawRange(0, 0);
  }

  push(worldPos) {
    this.points.push(worldPos.clone());
    if (this.points.length > this.maxPoints) this.points.shift();
    this.rebuild();
  }

  rebuild() {
    const n = this.points.length;
    if (n < 2) {
      this.mesh.geometry.setDrawRange(0, 0);
      return;
    }
    const attr = this.mesh.geometry.getAttribute('position');
    const arr = attr.array;
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const p = this.points[i];
      const next = this.points[Math.min(n - 1, i + 1)];
      const prev = this.points[Math.max(0, i - 1)];
      const tan = next.clone().sub(prev).normalize();
      const side = new THREE.Vector3().crossVectors(tan, up);
      if (side.lengthSq() < 0.001) side.set(1, 0, 0);
      else side.normalize();
      const taper = Math.sin((i / (n - 1)) * Math.PI);
      const halfWidth = 0.018 + 0.085 * taper;
      const l = p.clone().addScaledVector(side, -halfWidth);
      const r = p.clone().addScaledVector(side, halfWidth);
      const base = i * 6;
      arr[base] = l.x; arr[base + 1] = l.y; arr[base + 2] = l.z;
      arr[base + 3] = r.x; arr[base + 4] = r.y; arr[base + 5] = r.z;
    }
    attr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, (n - 1) * 6);
  }
}
