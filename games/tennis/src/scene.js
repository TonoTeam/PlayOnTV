import * as THREE from 'three';
import { TennisAvatar, SwingRibbon } from './character.js';

export class TrainingStudioScene {
  constructor(container) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xcde8f9);
    this.scene.fog = new THREE.Fog(0xd8ecfa, 18, 48);

    this.camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      100
    );
    this.cameraTarget = new THREE.Vector3(0, 1.15, 0);
    this.cameraGoalPos = new THREE.Vector3(0, 2.35, 6.2);
    this.camera.position.copy(this.cameraGoalPos);
    this.camera.lookAt(this.cameraTarget);

    const tvMode = Boolean(typeof window !== 'undefined' && window.__VS_TV_MODE__);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(
      tvMode ? (window.__VS_TV_PIXEL_RATIO__ || 1.5) : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = tvMode ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.buildLights();
    this.buildStudioEnvironment();
    this.buildFloorArrows();
    this.buildShotVisualizer();

    // Coach solid avatar demonstrating the drill
    this.coach = new TennisAvatar({ ghost: false });
    this.coachGroup = new THREE.Group();
    this.coachGroup.position.set(-0.55, 0, 0);
    this.coachGroup.add(this.coach.root);
    this.scene.add(this.coachGroup);
    this.coachRibbon = new SwingRibbon(0x38e8ff, 34);
    this.scene.add(this.coachRibbon.mesh);

    // Translucent emerald mirror avatar reflecting player's live IMU racket
    this.playerGhost = new TennisAvatar({ ghost: true });
    this.playerGroup = new THREE.Group();
    this.playerGroup.position.set(1.25, 0, 0.12);
    this.playerGroup.add(this.playerGhost.root);
    this.scene.add(this.playerGroup);
    this.playerRibbon = new SwingRibbon(0x34f5a8, 28);
    this.scene.add(this.playerRibbon.mesh);
    this.cameraView = 'quarter'; // 'quarter' | 'front' | 'side'

    this.handleResize = () => {
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this.handleResize);
  }

  buildLights() {
    const hemi = new THREE.HemisphereLight(0xf0f9ff, 0x3b6e8c, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.position.set(8, 12, 7);
    sun.castShadow = true;
    const shadowRes = (typeof window !== 'undefined' && window.__VS_TV_MODE__) ? 512 : 2048;
    sun.shadow.mapSize.set(shadowRes, shadowRes);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 35;
    sun.shadow.camera.left = -8;
    sun.shadow.camera.right = 8;
    sun.shadow.camera.top = 8;
    sun.shadow.camera.bottom = -8;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x74d8ff, 0.75);
    rim.position.set(-7, 5, -8);
    this.scene.add(rim);
  }

  buildStudioEnvironment() {
    // Ocean-blue modern hard court floor
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(46, 46),
      new THREE.MeshStandardMaterial({ color: 0x2a7c82, roughness: 0.78 })
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.01;
    apron.receiveShadow = true;
    this.scene.add(apron);

    const court = new THREE.Mesh(
      new THREE.PlaneGeometry(11, 24),
      new THREE.MeshStandardMaterial({ color: 0x265f9e, roughness: 0.65 })
    );
    court.rotation.x = -Math.PI / 2;
    court.position.z = -5.0;
    court.receiveShadow = true;
    this.scene.add(court);

    // Crisp white court lines (near court + far target court beyond net at z = -6.2)
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xf4f9ff });
    const addLine = (x, z, w, d) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), lineMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.004, z);
      this.scene.add(m);
    };
    addLine(0, 2.2, 9.2, 0.08);    // near baseline
    addLine(0, -13.2, 9.2, 0.08);  // far baseline
    addLine(0, -2.8, 9.2, 0.06);   // near service line
    addLine(0, -9.6, 9.2, 0.06);   // far service line
    addLine(0, -6.2, 0.06, 6.8);   // center service line
    addLine(-4.6, -5.5, 0.07, 15.4);
    addLine(4.6, -5.5, 0.07, 15.4);
    addLine(0, 2.2, 0.06, 0.28);   // center mark

    // Warm timber studio beams & glass backdrop (matches concept art!)
    const woodMat = new THREE.MeshStandardMaterial({ color: 0xd8a878, roughness: 0.6 });
    const beamMat = new THREE.MeshStandardMaterial({ color: 0xc28f5e, roughness: 0.55 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xe6f7ff,
      transparent: true,
      opacity: 0.18,
      roughness: 0.1,
      metalness: 0.05,
    });

    // Timber pillars on left & right framing the sunlit studio
    for (const x of [-6.8, -3.4, 3.4, 6.8]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 6.2, 0.28), woodMat);
      post.position.set(x, 3.1, -8.5);
      post.castShadow = true;
      this.scene.add(post);
    }
    const headerBeam = new THREE.Mesh(new THREE.BoxGeometry(15.2, 0.35, 0.42), beamMat);
    headerBeam.position.set(0, 5.9, -8.5);
    this.scene.add(headerBeam);

    // Side architectural glass walls
    for (const side of [-1, 1]) {
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.08, 5.5, 16), glassMat);
      glass.position.set(side * 7.2, 2.75, -1);
      this.scene.add(glass);

      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 16), woodMat);
      rail.position.set(side * 7.2, 5.5, -1);
      this.scene.add(rail);
    }

    // Distant outdoor lawn & target boards visible beyond studio opening
    const lawn = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 22),
      new THREE.MeshStandardMaterial({ color: 0x6ea854, roughness: 0.92 })
    );
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.set(0, -0.02, -20);
    this.scene.add(lawn);

    for (const tx of [-2.4, 2.4]) {
      const board = new THREE.Group();
      board.position.set(tx, 1.35, -12.5);
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 1.5, 0.08),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 })
      );
      board.add(frame);
      const ring1 = new THREE.Mesh(
        new THREE.RingGeometry(0.45, 0.62, 32),
        new THREE.MeshBasicMaterial({ color: 0x1d4ed8 })
      );
      ring1.position.z = 0.05;
      board.add(ring1);
      const bull = new THREE.Mesh(
        new THREE.CircleGeometry(0.22, 24),
        new THREE.MeshBasicMaterial({ color: 0xef4444 })
      );
      bull.position.z = 0.055;
      board.add(bull);
      this.scene.add(board);
    }

    // Practice net low in front
    const netMat = new THREE.MeshBasicMaterial({
      color: 0x172a3a,
      wireframe: true,
      transparent: true,
      opacity: 0.32,
    });
    const net = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 0.98, 28, 5), netMat);
    net.position.set(0, 0.5, -6.2);
    this.scene.add(net);
    const tape = new THREE.Mesh(
      new THREE.BoxGeometry(11.7, 0.07, 0.06),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 })
    );
    tape.position.set(0, 1.0, -6.2);
    this.scene.add(tape);
  }

  buildFloorArrows() {
    this.arrowGroup = new THREE.Group();
    this.arrowGroup.position.set(-0.55, 0.018, 0);
    this.scene.add(this.arrowGroup);

    const shape = new THREE.Shape();
    shape.moveTo(0, 0.42);
    shape.lineTo(0.26, 0.06);
    shape.lineTo(0.11, 0.06);
    shape.lineTo(0.11, -0.42);
    shape.lineTo(-0.11, -0.42);
    shape.lineTo(-0.11, 0.06);
    shape.lineTo(-0.26, 0.06);
    shape.closePath();

    const geo = new THREE.ShapeGeometry(shape);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    this.arrowMesh = new THREE.Mesh(geo, mat);
    this.arrowMesh.rotation.x = -Math.PI / 2;
    this.arrowGroup.add(this.arrowMesh);
    this.arrowGroup.visible = false;
  }

  buildShotVisualizer() {
    // Glowing target ring on the far court (left corner vs right corner -> instant Cross-Court vs DTL clarity!)
    this.targetGroup = new THREE.Group();
    const outer = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.86, 40),
      new THREE.MeshBasicMaterial({ color: 0x38e8ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    outer.rotation.x = -Math.PI / 2;
    const inner = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 32),
      new THREE.MeshBasicMaterial({ color: 0x38e8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
    );
    inner.rotation.x = -Math.PI / 2;
    inner.position.y = 0.004;
    this.targetOuterMat = outer.material;
    this.targetInnerMat = inner.material;
    this.targetGroup.add(outer, inner);
    this.targetGroup.visible = false;
    this.scene.add(this.targetGroup);

    // Static glowing 3D shot trajectory tube showing exact ball path from coach to far-court corner
    this.shotArcMesh = null;

    // Animated bright yellow tennis ball + impact flash ring right on the racket strings!
    this.demoBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.095, 20, 16),
      new THREE.MeshStandardMaterial({ color: 0xeaff4b, emissive: 0x99b800, emissiveIntensity: 0.7, roughness: 0.32 })
    );
    this.demoBall.visible = false;
    this.scene.add(this.demoBall);

    this.impactFlash = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.24, 28),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0, side: THREE.DoubleSide })
    );
    this.impactFlash.visible = false;
    this.scene.add(this.impactFlash);

    this.activeShot = null;
    this.activeShotCurve = null;
    this.incomingCurvePre = null;
    this.incomingCurvePost = null;
    this.contactWorldPos = new THREE.Vector3();
  }

  setShotPreview(shot, contactPose = null) {
    if (this.shotArcMesh) {
      this.scene.remove(this.shotArcMesh);
      this.shotArcMesh.geometry.dispose();
      this.shotArcMesh.material.dispose();
      this.shotArcMesh = null;
    }
    this.activeShot = shot || null;
    if (!shot) {
      this.targetGroup.visible = false;
      this.demoBall.visible = false;
      this.impactFlash.visible = false;
      this.activeShotCurve = null;
      this.incomingCurvePre = null;
      this.incomingCurvePost = null;
      return;
    }

    // Compute exact 3D world sweet-spot position of the Coach's racket strings at contactT!
    // Sweet spot = coachGroup.position + contactPose.rHand + normalize(contactPose.racketDir) * 0.47
    const start = new THREE.Vector3();
    if (contactPose) {
      const dir = new THREE.Vector3(...contactPose.racketDir).normalize();
      start.set(
        this.coachGroup.position.x + contactPose.rHand[0] + dir.x * 0.47,
        this.coachGroup.position.y + contactPose.rHand[1] + dir.y * 0.47,
        this.coachGroup.position.z + contactPose.rHand[2] + dir.z * 0.47
      );
    } else {
      start.set(this.coachGroup.position.x + 0.35, 1.08, -0.45);
    }
    this.contactWorldPos.copy(start);

    // Outgoing shot arc: launches directly from exact racket string sweet spot -> far-court target ring
    const end = new THREE.Vector3(shot.target[0], 0.08, shot.target[2]);
    const mid = start.clone().lerp(end, 0.52);
    mid.y = Math.max(shot.arcHeight || 2.3, start.y + 0.55);
    const outCurve = new THREE.QuadraticBezierCurve3(start, mid, end);
    this.activeShotCurve = outCurve;

    // Incoming feed arc: flies from far court -> bounces cleanly -> rises straight into exact string sweet spot!
    const feedOrigin = new THREE.Vector3(0.0, 1.35, -10.8);
    const isOverhead = start.y > 1.75;
    if (isOverhead) {
      // High lob drops directly onto overhead smash strings
      const lobMid = feedOrigin.clone().lerp(start, 0.52);
      lobMid.y = 4.6;
      this.incomingCurvePre = new THREE.QuadraticBezierCurve3(feedOrigin, lobMid, start);
      this.incomingCurvePost = null;
    } else {
      const bouncePt = new THREE.Vector3(start.x * 0.88, 0.095, start.z - 1.95);
      const preMid = feedOrigin.clone().lerp(bouncePt, 0.5);
      preMid.y = 2.45;
      const postMid = bouncePt.clone().lerp(start, 0.55);
      postMid.y = start.y * 0.82 + 0.28;
      this.incomingCurvePre = new THREE.QuadraticBezierCurve3(feedOrigin, preMid, bouncePt);
      this.incomingCurvePost = new THREE.QuadraticBezierCurve3(bouncePt, postMid, start);
    }

    const tubeGeo = new THREE.TubeGeometry(outCurve, 36, 0.042, 8, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: shot.color || 0x38e8ff,
      transparent: true,
      opacity: 0.72,
    });
    this.shotArcMesh = new THREE.Mesh(tubeGeo, tubeMat);
    this.scene.add(this.shotArcMesh);

    this.targetOuterMat.color.setHex(shot.color || 0x38e8ff);
    this.targetInnerMat.color.setHex(shot.color || 0x38e8ff);
    this.targetGroup.position.set(end.x, 0.025, end.z);
    this.targetGroup.visible = true;
  }

  updateShotBall(progress) {
    if (!this.activeShot || !this.activeShotCurve) {
      this.demoBall.visible = false;
      this.impactFlash.visible = false;
      return;
    }
    const cT = this.activeShot.contactT ?? 0.58;
    const pulse = 1 + 0.09 * Math.sin(performance.now() * 0.006);
    this.targetGroup.scale.set(pulse, 1, pulse);

    // At the exact contact instant, snap curve origin + visible arc tube to the live IK string sweet spot
    if (this.coach.ready && Math.abs(progress - cT) < 0.03) {
      const liveSweet = this.coach.getRacketSweetSpotWorld();
      if (liveSweet.distanceTo(this.contactWorldPos) > 0.025 && liveSweet.distanceTo(this.contactWorldPos) < 0.5) {
        this.contactWorldPos.copy(liveSweet);
        this.activeShotCurve.v0.copy(liveSweet);
        if (this.incomingCurvePost) this.incomingCurvePost.v2.copy(liveSweet);
        else if (this.incomingCurvePre) this.incomingCurvePre.v2.copy(liveSweet);
        if (this.shotArcMesh) {
          this.shotArcMesh.geometry.dispose();
          this.shotArcMesh.geometry = new THREE.TubeGeometry(this.activeShotCurve, 36, 0.042, 8, false);
        }
      }
    }

    // Impact ring flash right on the strings for 12% of cycle after contact
    const dtHit = progress - cT;
    if (dtHit >= -0.015 && dtHit <= 0.14) {
      const u = Math.max(0, dtHit / 0.14);
      this.impactFlash.visible = true;
      this.impactFlash.position.copy(this.contactWorldPos);
      this.impactFlash.lookAt(this.camera.position);
      const s = 0.65 + u * 1.9;
      this.impactFlash.scale.set(s, s, 1);
      this.impactFlash.material.opacity = (1 - u) * 0.92;
      this.impactFlash.material.color.setHex(this.activeShot.color || 0xffffff);
    } else {
      this.impactFlash.visible = false;
    }

    if (progress < cT) {
      // Incoming ball approaches and bounces straight into the racket sweet spot!
      const u = Math.max(0, Math.min(1, progress / Math.max(0.05, cT)));
      this.demoBall.visible = true;
      if (this.incomingCurvePost) {
        const bounceSplit = 0.68;
        if (u < bounceSplit) {
          this.incomingCurvePre.getPoint(u / bounceSplit, this.demoBall.position);
        } else {
          this.incomingCurvePost.getPoint((u - bounceSplit) / (1 - bounceSplit), this.demoBall.position);
        }
      } else if (this.incomingCurvePre) {
        this.incomingCurvePre.getPoint(u, this.demoBall.position);
      }
      return;
    }

    // Outgoing ball flies cleanly from the exact racket sweet spot into the far-court target ring!
    const flight = Math.min(1, (progress - cT) / Math.max(0.18, 1.0 - cT));
    this.demoBall.visible = true;
    this.activeShotCurve.getPoint(flight, this.demoBall.position);
  }

  setFloorArrow(spec) {
    if (!spec || !spec.dir) {
      this.arrowGroup.visible = false;
      return;
    }
    this.arrowGroup.visible = true;
    const angles = {
      forward: 0,
      backward: Math.PI,
      left: Math.PI / 2,
      right: -Math.PI / 2,
      fh_cross: Math.PI * 0.22,
      fh_dtl: 0,
      bh_cross: -Math.PI * 0.22,
      bh_dtl: 0,
      left_bh_cross: Math.PI * 0.42,
      left_bh_dtl: Math.PI * 0.5,
      right_fh_cross: -Math.PI * 0.42,
      right_fh_dtl: -Math.PI * 0.5,
      turn_left: Math.PI * 0.35,
      turn_right: -Math.PI * 0.35,
      rally_lr: 0,
    };
    this.arrowMesh.rotation.z = angles[spec.dir] ?? 0;
  }

  setMode(mode) {
    this.mode = mode;
    if (mode === 'onboarding') {
      this.cameraGoalPos.set(2.05, 1.78, 3.35);
      this.cameraTarget.set(1.25, 1.12, 0.1);
      this.coachGroup.visible = false;
      this.coachRibbon.clear();
      this.arrowGroup.visible = false;
      this.setShotPreview(null);
    } else {
      this.coachGroup.visible = true;
      this.applyCameraView();
    }
  }

  cycleCameraView() {
    const order = ['quarter', 'front', 'side'];
    const idx = order.indexOf(this.cameraView);
    this.cameraView = order[(idx + 1) % order.length];
    if (this.mode !== 'onboarding') this.applyCameraView();
    return this.cameraView;
  }

  applyCameraView() {
    if (this.cameraView === 'front') {
      // Front mirror view: looking along +Z, shifting target to +X moves BOTH avatars into the open right stage
      this.cameraGoalPos.set(0.35, 1.92, -5.85);
      this.cameraTarget.set(1.05, 1.05, 0.0);
    } else if (this.cameraView === 'side') {
      // Side profile view: see step depth and low-to-high swing arc
      this.cameraGoalPos.set(5.2, 1.88, 2.2);
      this.cameraTarget.set(0.35, 1.05, 0.45);
    } else {
      // Default 3/4 behind-right view: looking along -Z, shifting target to -X moves BOTH avatars into the open right stage
      this.cameraGoalPos.set(0.95, 2.38, 6.05);
      this.cameraTarget.set(-0.48, 1.05, -0.1);
    }
  }

  updateCoach(pose) {
    this.coach.applyPose(pose);
    if (pose.trail) {
      this.coachRibbon.push(this.coach.getRacketTipWorld());
    } else if (this.coachRibbon.points.length > 0) {
      // Fade trail slowly by popping tail
      this.coachRibbon.points.shift();
      this.coachRibbon.rebuild();
    }
  }

  updatePlayer(quat, swingSpeed, liftOffset = 0) {
    this.playerGhost.applyLiveIMUOrientation(quat, swingSpeed, liftOffset);
    if (swingSpeed > 110) {
      this.playerRibbon.push(this.playerGhost.getRacketTipWorld());
    } else if (this.playerRibbon.points.length > 0) {
      this.playerRibbon.points.shift();
      this.playerRibbon.rebuild();
    }
  }

  render(dt) {
    const smooth = 1 - Math.exp(-dt * 4.5);
    this.camera.position.lerp(this.cameraGoalPos, smooth);
    this.camera.lookAt(this.cameraTarget);
    this.renderer.render(this.scene, this.camera);
  }
}
