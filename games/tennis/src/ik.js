import * as THREE from 'three';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _wantDir = new THREE.Vector3();
const _worldQ = new THREE.Quaternion();
const _parentWorldQ = new THREE.Quaternion();
const _deltaQ = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _rootPos = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _midPos = new THREE.Vector3();
const _actualMid = new THREE.Vector3();
const _lowerDir = new THREE.Vector3();
const _rkX = new THREE.Vector3();
const _rkY = new THREE.Vector3();
const _rkZ = new THREE.Vector3();

/**
 * Aligns a bone so that the vector from `bone` to `childBone` points along `desiredWorldDir`.
 * Completely agnostic to the skeleton's bind-pose local axis conventions (works on Mixamo, etc.).
 */
export function aimBoneToWorldDirection(bone, childBone, desiredWorldDir) {
  bone.updateWorldMatrix(true, false);
  childBone.updateWorldMatrix(true, false);

  const p0 = _v1.setFromMatrixPosition(bone.matrixWorld);
  const p1 = _v2.setFromMatrixPosition(childBone.matrixWorld);
  _curDir.subVectors(p1, p0);
  if (_curDir.lengthSq() < 1e-8) return;
  _curDir.normalize();

  _wantDir.copy(desiredWorldDir).normalize();
  if (_wantDir.lengthSq() < 1e-8) return;

  _deltaQ.setFromUnitVectors(_curDir, _wantDir);
  bone.getWorldQuaternion(_worldQ);
  _worldQ.premultiply(_deltaQ);

  if (bone.parent) {
    bone.parent.getWorldQuaternion(_parentWorldQ);
    bone.quaternion.copy(_parentWorldQ.invert().multiply(_worldQ));
  } else {
    bone.quaternion.copy(_worldQ);
  }
  bone.updateMatrixWorld(true);
}

/**
 * Exact 2-bone analytical IK solver in world space.
 * Positions the mid-joint (elbow or knee) using law of cosines along `poleWorldDir`,
 * then aims `upperBone -> midBone` and `midBone -> endBone`.
 */
export function solveTwoBoneIK(upperBone, midBone, endBone, targetWorldPos, poleWorldDir, L1, L2) {
  upperBone.updateWorldMatrix(true, false);
  const rootPos = _rootPos.setFromMatrixPosition(upperBone.matrixWorld);

  const toTarget = _toTarget.subVectors(targetWorldPos, rootPos);
  const rawDist = toTarget.length();
  const minDist = Math.abs(L1 - L2) + 0.02;
  const maxDist = (L1 + L2) * 0.992;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist < 1e-5) return;
  _dir.copy(toTarget).divideScalar(rawDist);

  // Law of cosines for angle at root joint
  const cosA = Math.max(-1, Math.min(1, (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Orthogonalize pole direction against root->target axis
  _bend.copy(poleWorldDir);
  const proj = _bend.dot(_dir);
  _bend.addScaledVector(_dir, -proj);
  if (_bend.lengthSq() < 1e-6) {
    _bend.set(0, 0, -1);
    _bend.addScaledVector(_dir, -_bend.dot(_dir));
  }
  _bend.normalize();

  // Exact world position of knee / elbow
  const midPos = _midPos
    .copy(rootPos)
    .addScaledVector(_dir, L1 * cosA)
    .addScaledVector(_bend, L1 * sinA);

  const upperDir = _v3.subVectors(midPos, rootPos).normalize();
  aimBoneToWorldDirection(upperBone, midBone, upperDir);

  const actualMidPos = _actualMid.setFromMatrixPosition(midBone.matrixWorld);
  const lowerDir = _lowerDir.subVectors(targetWorldPos, actualMidPos).normalize();
  aimBoneToWorldDirection(midBone, endBone, lowerDir);
}

/**
 * Builds a world-space quaternion for a tennis racket where:
 *   +Y = handle -> racket head tip (`racketDir`)
 *   +Z = front string face normal (`faceNormal`, green dampener side)
 */
export function buildRacketQuaternion(racketDir, faceNormal, out = new THREE.Quaternion()) {
  const y = _rkY.copy(racketDir).normalize();
  const z = _rkZ.copy(faceNormal);
  // Orthogonalize Z against Y
  z.addScaledVector(y, -z.dot(y));
  if (z.lengthSq() < 1e-5) {
    // Fallback if faceNormal is parallel to racketDir
    z.set(0, 0, -1);
    z.addScaledVector(y, -z.dot(y));
    if (z.lengthSq() < 1e-5) z.set(1, 0, 0);
  }
  z.normalize();
  const x = _rkX.crossVectors(y, z).normalize();
  _mat.makeBasis(x, y, z);
  return out.setFromRotationMatrix(_mat);
}
