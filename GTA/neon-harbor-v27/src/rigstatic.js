/* Builds a playable character out of a STATIC model (no bones, no animation).
   The model is normalised (turned to face +Z, scaled, feet at y = 0, centred on its feet) and gets a small
   skeleton: root, 2 thighs, 2 shins, 2 arms.  Skin weights are computed from each vertex position, so the
   same walk / run / punch / aim / ride code that drives every other character drives these too.
   All numbers in cfg are in the model's own units, measured AFTER the model has been turned by cfg.rotY and
   moved so its feet are at y = 0 and centred on x = z = 0. */
import * as THREE from 'three';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function toFloat(g, name) {
  const a = g.attributes[name]; if (!a) return;
  const arr = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) {
    arr[i * a.itemSize] = a.getX(i); arr[i * a.itemSize + 1] = a.getY(i);
    if (a.itemSize > 2) arr[i * a.itemSize + 2] = a.getZ(i);
  }
  g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
}

/* Some models are exported with the head turned on the neck.  headFix = { yaw, pivot: [x, z], blend: [y0, y1], bodyMats, fullMats }
   turns every head vertex by `yaw` (radians, about the vertical axis through `pivot`) so the face looks the same way as the body.
   Coordinates are the model's own, after its node transforms.  Vertices of `bodyMats` never move, vertices of `fullMats`
   (hair, cap, face parts) always turn, everything else turns gradually between heights y0 and y1 (the neck twists smoothly). */
function straightenHead(g, matName, fx) {
  if (fx.bodyMats && fx.bodyMats.includes(matName)) return;
  const pos = g.attributes.position, nor = g.attributes.normal, full = fx.fullMats && fx.fullMats.includes(matName);
  const [px, pz] = fx.pivot, c = Math.cos(fx.yaw), sn = Math.sin(fx.yaw);
  for (let i = 0; i < pos.count; i++) {
    const w = full ? 1 : smooth(fx.blend[0], fx.blend[1], pos.getY(i));
    if (w <= 0) continue;
    const a = fx.yaw * w, ca = Math.cos(a), sa = Math.sin(a);          // same turn as THREE's rotateY(a)
    const x = pos.getX(i) - px, z = pos.getZ(i) - pz;
    pos.setX(i, px + x * ca + z * sa); pos.setZ(i, pz - x * sa + z * ca);
    if (nor) { const nx = nor.getX(i), nz = nor.getZ(i); nor.setX(i, nx * ca + nz * sa); nor.setZ(i, -nx * sa + nz * ca); }
  }
  pos.needsUpdate = true; if (nor) nor.needsUpdate = true;
}

/* A rigged model (SkinnedMesh, e.g. the female character; arm_* bones in v24, Mixamo bones in v25) is also supported: cfg.skin = true.
   Every vertex is put where it stands in the loaded model (rest pose) and its own bone weights tell which
   part it belongs to: arm / left leg / right leg / below the knee.  Those weights replace the position rules below. */
function bakeSkin(o, g) {
  const pos = g.attributes.position, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, n = pos.count;
  const out = { arm: new Float32Array(n), legL: new Float32Array(n), legR: new Float32Array(n), lowL: new Float32Array(n), lowR: new Float32Array(n) };
  const bones = o.skeleton.bones;
  const role = bones.map((b) => { const nm = b.name;
    if (/^arm_/.test(nm)) return /(shoulder_2|elbow|wrist|finger|shoulder_twist)/.test(nm) ? 'arm' : '';   // incl. arm_finger_left/right; not the chest / back helper bones
    if (/^(leg_left|l_leg)_/.test(nm)) return /(knee|ankle|toe|ball)/.test(nm) ? 'lowL' : 'legL';
    if (/^(leg_right|r_leg)_/.test(nm)) return /(knee|ankle|toe|ball)/.test(nm) ? 'lowR' : 'legR';
    // v25: Mixamo names (mixamorigLeftArm_011, mixamorigLeftUpLeg_057, ...): the female thief model
    if (/^(mixamorig)?(Left|Right)(Shoulder|Arm|ForeArm|Hand)/.test(nm)) return 'arm';
    if (/^(mixamorig)?LeftUpLeg/.test(nm)) return 'legL';
    if (/^(mixamorig)?Left(Leg|Foot|ToeBase|Toe_End)/.test(nm)) return 'lowL';
    if (/^(mixamorig)?RightUpLeg/.test(nm)) return 'legR';
    if (/^(mixamorig)?Right(Leg|Foot|ToeBase|Toe_End)/.test(nm)) return 'lowR';
    return ''; });
  const mats = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, o.skeleton.boneInverses[i]).multiply(o.bindMatrix));
  const v = new THREE.Vector3(), r = new THREE.Vector3(), t = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i); r.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k); if (!w) continue;
      const j = si.getComponent(i, k); t.copy(v).applyMatrix4(mats[j]); r.addScaledVector(t, w);
      const ro = role[j]; if (ro) out[ro][i] += w;
    }
    pos.setXYZ(i, r.x, r.y, r.z);
  }
  pos.needsUpdate = true;
  g.deleteAttribute('normal'); g.computeVertexNormals();
  return out;
}

/* cfg = {
     skin,                   optional: true for a rigged model (see bakeSkin above); the rules below are then not used for arms / legs
     rotY,                   turn the model so it faces +Z
     height,                 final height in metres
     hip, knee, ankle,       joint heights (model units)
     hipX,                   half distance between the hip joints
     legFull, legZero,       leg weight is 1 below legFull and fades to 0 at legZero
     split,                  half width of the left / right blend in the middle
     shoulder: [x, y, z],    shoulder joint (x is the distance from the centre line)
     hipZ,                   front / back position of the hip joints (default 0)
     armBlend: [x0, x1],     arm weight rises from 0 at x0 to 1 at x1 (distance from the centre line)
     armTop,                 arm weight fades out above this height ([y0, y1])
     armBand,                optional [yLow, yHigh]: only vertices in this height band can be arm
     armMats,                optional list of material names; when given only those meshes have arms
     bakeArms,               optional angle (rad): the model is in a T-pose, swing the arms down by this much
     lower                   how far the idle / walk pose tucks the arms in (rad)
     headFix                 optional, see straightenHead() above
   } */
export function buildStaticRig(gltf, cfg) {
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone();
    toFloat(g, 'position');
    let skin = null;
    if (cfg.skin && o.isSkinnedMesh) skin = bakeSkin(o, g);
    else { toFloat(g, 'normal'); g.applyMatrix4(o.matrixWorld); }
    const mat = o.material, matName = (mat && mat.name) || '';
    if (cfg.headFix) straightenHead(g, matName, cfg.headFix);
    if (cfg.rotY) g.rotateY(cfg.rotY);
    parts.push({ geo: g, mat, matName, skin });
  });

  // --- normalise: feet on y = 0 and centred on x = z = 0 (model units) ---
  const box = new THREE.Box3();
  parts.forEach((p) => { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); });
  const H = box.max.y - box.min.y;
  let fx0 = Infinity, fx1 = -Infinity, fz0 = Infinity, fz1 = -Infinity;
  for (const p of parts) {
    const pos = p.geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > box.min.y + 0.035 * H) continue;
      const x = pos.getX(i), z = pos.getZ(i);
      if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; if (z < fz0) fz0 = z; if (z > fz1) fz1 = z;
    }
  }
  const cx = (fx0 + fx1) / 2, cz = (fz0 + fz1) / 2;
  parts.forEach((p) => p.geo.translate(-cx, -box.min.y, -cz));

  const [shX, shY, shZ = 0] = cfg.shoulder, hipZ = cfg.hipZ || 0;
  const K = cfg.height / H;
  const arm0 = [], tipL = new THREE.Vector3(), tipR = new THREE.Vector3();
  let bestL = 0, bestR = 0;

  // --- per-vertex arm weight (and optional T-pose -> A-pose bake) ---
  for (const p of parts) {
    const pos = p.geo.attributes.position, nor = p.geo.attributes.normal, n = pos.count;
    const wArm = new Float32Array(n);
    const hasArms = !cfg.armMats || cfg.armMats.includes(p.matName);
    for (let i = 0; i < n; i++) {
      if (!hasArms) continue;
      if (p.skin) { wArm[i] = Math.min(1, p.skin.arm[i]); continue; }
      const x = pos.getX(i), y = pos.getY(i), ax = Math.abs(x);
      let w = smooth(cfg.armBlend[0], cfg.armBlend[1], ax);
      if (cfg.armTop) w *= 1 - smooth(cfg.armTop[0], cfg.armTop[1], y);
      if (cfg.armBand) w *= smooth(cfg.armBand[0] - 0.03 * H, cfg.armBand[0], y) * (1 - smooth(cfg.armBand[1], cfg.armBand[1] + 0.04 * H, y));
      wArm[i] = w;
    }
    if (cfg.bakeArms) {                      // swing T-pose arms down about the shoulder, blended by the arm weight
      const a = cfg.bakeArms, ca = Math.cos(a), sa = Math.sin(a);
      for (let i = 0; i < n; i++) {
        const w = wArm[i]; if (w <= 0) continue;
        const x = pos.getX(i), y = pos.getY(i), s = x >= 0 ? 1 : -1;
        const dx = x - s * shX, dy = y - shY;
        const rx = s > 0 ? dx * ca + dy * sa : dx * ca - dy * sa, ry = s > 0 ? -dx * sa + dy * ca : dx * sa + dy * ca;
        pos.setX(i, x + (s * shX + rx - x) * w); pos.setY(i, y + (shY + ry - y) * w);
        if (nor) {
          const nx = nor.getX(i), ny = nor.getY(i);
          const rnx = s > 0 ? nx * ca + ny * sa : nx * ca - ny * sa, rny = s > 0 ? -nx * sa + ny * ca : nx * sa + ny * ca;
          nor.setX(i, nx + (rnx - nx) * w); nor.setY(i, ny + (rny - ny) * w);
        }
      }
      pos.needsUpdate = true; if (nor) nor.needsUpdate = true;
    }
    p.wArm = wArm;
    // find the hand tips (the arm vertex furthest from its shoulder)
    for (let i = 0; i < n; i++) {
      if (wArm[i] < 0.9) continue;
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), s = x >= 0 ? 1 : -1;
      const d = Math.hypot(x - s * shX, y - shY, z - shZ);
      if (s > 0 && d > bestL) { bestL = d; tipL.set(x, y, z); }
      if (s < 0 && d > bestR) { bestR = d; tipR.set(x, y, z); }
    }
  }

  // --- scale to the final size ---
  parts.forEach((p) => p.geo.scale(K, K, K));
  const kh = cfg.hip * K, kk = cfg.knee * K, ka = cfg.ankle * K, kx = cfg.hipX * K, sx = shX * K, sy = shY * K, sz = shZ * K, hz = hipZ * K;
  tipL.multiplyScalar(K); tipR.multiplyScalar(K);
  const armLDir = new THREE.Vector3(tipL.x - sx, tipL.y - sy, tipL.z - sz).normalize();
  const armRDir = new THREE.Vector3(tipR.x + sx, tipR.y - sy, tipR.z - sz).normalize();

  // --- skeleton ---
  const group = new THREE.Group();
  const root = new THREE.Bone(), legL = new THREE.Bone(), legR = new THREE.Bone(), armL = new THREE.Bone(), armR = new THREE.Bone();
  const shinL = new THREE.Bone(), shinR = new THREE.Bone();
  legL.position.set(kx, kh, hz); legR.position.set(-kx, kh, hz);
  armL.position.set(sx, sy, sz); armR.position.set(-sx, sy, sz);
  shinL.position.set(0, kk - kh, 0); shinR.position.copy(shinL.position);
  legL.add(shinL); legR.add(shinR);
  root.add(legL, legR, armL, armR);
  group.add(root);

  const meshes = parts.map((p) => {
    const pos = p.geo.attributes.position, n = pos.count;
    const idx = new Uint16Array(n * 4), wt = new Float32Array(n * 4);
    if (p.skin) {                                          // real bone weights: arm / thigh / shin / rest of the body
      const sk = p.skin, wA = p.wArm;
      for (let i = 0; i < n; i++) {
        const isL = pos.getX(i) > 0;
        const arm = Math.min(1, Math.max(0, wA[i]));
        const leg = isL ? sk.legL[i] : sk.legR[i], low = Math.min(leg, isL ? sk.lowL[i] : sk.lowR[i]);
        idx.set([0, isL ? 1 : 2, isL ? 5 : 6, isL ? 3 : 4], i * 4);
        wt.set([Math.max(0, 1 - arm - leg), Math.max(0, leg - low), Math.max(0, low), arm], i * 4);
      }
    } else for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      const wArm = p.wArm[i];
      const leg = (1 - smooth(cfg.legFull * K, cfg.legZero * K, y)) * (1 - wArm);
      const wL = leg * smooth(-cfg.split * K, cfg.split * K, x), wR = leg - wL;
      const low = 1 - smooth(kk - 0.05 * cfg.height, kk + 0.05 * cfg.height, y);       // below the knee
      idx.set([0, x > 0 ? 1 : 2, x > 0 ? 5 : 6, x > 0 ? 3 : 4], i * 4);
      const own = x > 0 ? wL : wR, other = x > 0 ? wR : wL;
      wt.set([1 - wArm - leg + other, own * (1 - low), own * low, wArm], i * 4);
    }
    p.geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    p.geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wt, 4));
    const m = new THREE.SkinnedMesh(p.geo, p.mat);
    m.castShadow = true; m.frustumCulled = false;
    group.add(m);
    return m;
  });
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([root, legL, legR, armL, armR, shinL, shinR]);
  const bind = new THREE.Matrix4();
  meshes.forEach((m) => m.bind(skeleton, bind));

  // where the right hand is, in the right arm bone's own space (the pistol sits there)
  const handR = new THREE.Vector3(tipR.x + sx, tipR.y - sy, tipR.z - sz + 0.03);
  return {
    group, armLDir, armRDir, handR, lower: cfg.lower || 0,
    limbs: { legL, legR, shinL, shinR, armL, armR },
    ride: { hip: kh, hipZ: hz, knee: kk, ankle: ka, hipX: kx, shX: sx, shY: sy, shZ: sz, thigh: kh - kk, shin: kk - ka, armLen: Math.hypot(tipL.x - sx, tipL.y - sy, tipL.z - sz), height: cfg.height },
  };
}
