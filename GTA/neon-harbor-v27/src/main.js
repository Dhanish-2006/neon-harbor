import * as THREE from 'three';
import { initMissions, updateMissions, missionInfo, addMoney } from './missions.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { makeStreetTools } from './streets.js';
import { sfx } from './audio.js';
import { buildStaticRig } from './rigstatic.js';
import { BIKE_DEFS, buildBike } from './bikes.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

/* ---------------- config (tweak these) ---------------- */
const CFG = {
  walk: 3.2, run: 6.5, carMax: 22, carAccel: 14, carBrake: 26, carTurn: 1.9,
  driveOnLeft: false,            // false = traffic keeps to the RIGHT (like this US-style map); true = keep LEFT
  citizenCount: 22, trafficCount: 6, stepHeight: 0.6, playerRadius: 0.4,
  // Spawn search: the game raycasts down from these XZ points until it finds ground
  spawnCandidates: [[25, -30], [0, 0], [40, -60], [-20, -20], [60, -20], [10, -80]],
};

const $ = (id) => document.getElementById(id);
let isTouch = matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches);
if (isTouch) document.body.classList.add('touch');
function enableTouch() {                 // a touch on a hybrid device (laptop with touch screen) turns the touch controls on too
  if (isTouch) return;
  isTouch = true; document.body.classList.add('touch');
  refreshHint(); fit();
}

/* ---------------- settings (saved on this device) ---------------- */
const SETTINGS_KEY = 'gta_settings_v2';      // v31: new default look (sky, shiny cars, far view on laptop), so old saved settings start fresh
const PRESETS = {
  low:    { resolution: 50,  shadows: 'off',  aa: 'off',  textures: 'low',    view: 'near',   ao: 'off', reflections: 'off',  motionBlur: 'off' },
  medium: { resolution: 75,  shadows: 'low',  aa: 'fxaa', textures: 'medium', view: 'medium', ao: 'off', reflections: 'low',  motionBlur: 'off' },
  // v31: better look by default: sky reflections on the cars, and on a laptop the far view too (phones keep the shorter view for speed)
  high:   { resolution: 100, shadows: 'high', aa: 'fxaa', textures: 'high',   view: isTouch ? 'medium' : 'far', ao: 'off', reflections: 'low', motionBlur: 'off' },
  ultra:  { resolution: 100, shadows: 'high', aa: 'fxaa', textures: 'high',   view: 'far',    ao: 'on',  reflections: 'high', motionBlur: 'on' },
};
const DEFAULT_SETTINGS = { ...PRESETS.high, quality: 'high', fps: 60, vsync: 'on', sensitivity: 100 };
const SETTING_CHOICES = { quality: ['low', 'medium', 'high', 'ultra', 'custom'], resolution: [50, 75, 100], fps: [30, 60, 90, 120], shadows: ['off', 'low', 'high'], aa: ['off', 'fxaa'], textures: ['low', 'medium', 'high'], view: ['near', 'medium', 'far'], ao: ['off', 'on'], reflections: ['off', 'low', 'high'], motionBlur: ['off', 'on'], vsync: ['off', 'on'], sensitivity: null };
function loadSettings() {
  const s = { ...DEFAULT_SETTINGS };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (raw && typeof raw === 'object') for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (!(k in raw)) continue;
      if (k === 'sensitivity') { const n = Math.round(+raw[k]); if (isFinite(n)) s[k] = Math.max(0, Math.min(100, n)); }
      else if (SETTING_CHOICES[k].includes(raw[k])) s[k] = raw[k];
    }
  } catch (e) {}
  return s;
}
const settings = loadSettings();
function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} }
const lookSens = () => settings.sensitivity / 100;

/* ---------------- renderer / scene ---------------- */
const pixelRatio = () => Math.min(devicePixelRatio || 1, isTouch ? 1.25 : 2);  // v31: phones 1.25 (plus the faster automatic step-down below) keep the frame rate up; a laptop uses full sharpness up to 2x
let resScale = 1;                                                                 // adaptive resolution: 1 = full quality (only drops if the frame rate is low)
let resMul = settings.resolution / 100, autoRes = settings.resolution === 100;
let resDirty = true, rendererAA = settings.aa !== 'off';
let post = null, postReset = true, envMap = null;                                 // motion-blur buffers, reflection map
function createRenderer(aa) {
  const r = new THREE.WebGLRenderer({ antialias: aa, powerPreference: 'high-performance' });
  r.shadowMap.enabled = settings.shadows !== 'off';
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.03;                     // v31: slightly brighter, richer colours (not washed out)
  return r;
}
let renderer = createRenderer(rendererAA);
let canvas = renderer.domElement;
function sizeCanvas() {                    // called right BEFORE a draw: resizing then never shows a blank frame
  renderer.setPixelRatio(pixelRatio() * resScale * resMul);
  renderer.setSize(innerWidth, innerHeight);
  resDirty = false;
  resizePost();
}
sizeCanvas();
document.body.appendChild(canvas);
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
/* v31: soft sky gradient (blue top, pale warm horizon, glowing sun) instead of one flat blue. The fog
   uses the horizon colour, so far buildings fade into the sky. One cheap mesh that follows the camera. */
const SKY_HORIZON = 0xcfe2f3, SKY_ZENITH = 0x3a78cf, SKY_GROUND = 0x8fa3b6;
scene.background = new THREE.Color(SKY_HORIZON);
scene.fog = new THREE.Fog(SKY_HORIZON, 90, 320);
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.5, 400);

const hemi = new THREE.HemisphereLight(0xdceaff, 0x556070, 1.55);   // more sky light so the road in shadow stays readable
scene.add(hemi);
/* Shadows are the main source of the road "flicker": the ground used to cast
   its own shadow (blocky acne) and the shadow camera moved with the player by
   fractions of a texel every frame (edge shimmer). Fix both: ground no longer
   casts, and the shadow frustum snaps to whole shadow-map texels. */
const SHADOW_MAP = isTouch ? 1024 : 2048, SHADOW_AREA = 70, SHADOW_TEXEL = SHADOW_AREA / SHADOW_MAP;
const SUN_OFFSET = new THREE.Vector3(40, 70, 25);
const SUN_DIR = SUN_OFFSET.clone().normalize();
const SUN_RIGHT = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize();
const SUN_UP = new THREE.Vector3().crossVectors(SUN_DIR, SUN_RIGHT).normalize();
const skyDome = (() => {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: true,
    uniforms: { top: { value: new THREE.Color(SKY_ZENITH) }, horizon: { value: new THREE.Color(SKY_HORIZON) },
      ground: { value: new THREE.Color(SKY_GROUND) }, sunDir: { value: SUN_DIR.clone() } },
    vertexShader: 'varying vec3 vDir;\nvoid main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vDir;\nuniform vec3 top;\nuniform vec3 horizon;\nuniform vec3 ground;\nuniform vec3 sunDir;\nvoid main() {\n'
      + '  vec3 d = normalize(vDir);\n'
      + '  vec3 c = mix(horizon, top, pow(smoothstep(0.0, 0.8, d.y), 0.8));\n'
      + '  c = mix(c, ground, smoothstep(0.0, -0.25, d.y));\n'
      + '  float s = max(dot(d, sunDir), 0.0);\n'
      + '  c += vec3(1.0, 0.86, 0.62) * (pow(s, 260.0) * 0.9 + pow(s, 10.0) * 0.06);\n'
      + '  gl_FragColor = vec4(c, 1.0);\n  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n}',
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), mat);
  m.scale.setScalar(10); m.renderOrder = -100; m.frustumCulled = false;
  scene.add(m); return m;
})();
const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
Object.assign(sun.shadow.camera, { left: -SHADOW_AREA / 2, right: SHADOW_AREA / 2, top: SHADOW_AREA / 2, bottom: -SHADOW_AREA / 2, near: 1, far: 220 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target);
/* Ambient Occlusion: a soft shadow light from above. It is hidden and costs nothing while the option is Off. */
const AO_OFFSET = new THREE.Vector3(5, 36, 9);
const aoLight = new THREE.DirectionalLight(0xc9dcff, 0);
aoLight.castShadow = false; aoLight.visible = false;
aoLight.shadow.mapSize.set(1024, 1024);
Object.assign(aoLight.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 90 });
aoLight.shadow.camera.updateProjectionMatrix();
aoLight.shadow.bias = -0.0006; aoLight.shadow.normalBias = 0.06;
scene.add(aoLight, aoLight.target);
const _snap = new THREE.Vector3();
function snapToShadowTexel(focus) {          // keep the shadow grid still while moving
  const t = SHADOW_TEXEL;
  return _snap.set(0, 0, 0)
    .addScaledVector(SUN_RIGHT, Math.round(focus.dot(SUN_RIGHT) / t) * t)
    .addScaledVector(SUN_UP, Math.round(focus.dot(SUN_UP) / t) * t)
    .addScaledVector(SUN_DIR, Math.round(focus.dot(SUN_DIR) / t) * t);
}

function fit() {                         // resize, phone rotation, and the mobile browser bar sliding away
  const w = innerWidth, h = innerHeight;
  camera.aspect = w / h;
  camera.fov = isTouch && h > w ? 78 : 65;     // portrait phones: wider view so you still see to the sides
  camera.updateProjectionMatrix();
  resDirty = true;                         // the canvas is resized right before the next draw (no blank frame)
}
fit();
addEventListener('resize', fit);
addEventListener('orientationchange', () => setTimeout(fit, 300));
if (window.visualViewport) visualViewport.addEventListener('resize', fit);

/* ---------------- loading ---------------- */
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
/* v30: one progress bar for ALL model files together (they download at the same time), so it moves steadily
   and does not jump back to 0% every time the next file starts. */
const LOAD_TOTAL = 132094264;            // size in bytes of all /models files (update this if models are added)
const loadState = new Map();             // url -> bytes received so far
let loadShown = 0;
function loadPercent() {
  let sum = 0;
  for (const n of loadState.values()) sum += n;
  const bar = $('bar');
  if (bar) { loadShown = Math.max(loadShown, Math.min(0.995, sum / LOAD_TOTAL)); bar.firstChild.style.width = (loadShown * 100).toFixed(1) + '%'; }
}
const setLoadText = (t) => { const el = $('loadtxt'); if (el) el.textContent = t; };
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));   // let the loading text repaint before heavy work
const loadGLB = (url, label) => new Promise((res, rej) => {
  loadState.set(url, 0);
  loader.load(url, res, (e) => { loadState.set(url, e.loaded); loadPercent(); }, rej);
});

// Clone a skinned glTF model and point the copy at its own bones.
function cloneSkinned(source) {
  const copy = source.clone(true);
  const srcMap = new Map(), copyMap = new Map();
  const walk = (a, b) => { srcMap.set(b, a); copyMap.set(a, b); for (let i = 0; i < a.children.length; i++) walk(a.children[i], b.children[i]); };
  walk(source, copy);
  copy.traverse((node) => {
    if (!node.isSkinnedMesh) return;
    const src = srcMap.get(node), srcSkel = src.skeleton;
    const skel = srcSkel.clone();
    skel.bones = srcSkel.bones.map((b) => copyMap.get(b));
    node.bind(skel, src.bindMatrix);
  });
  return copy;
}

/* ---------------- world collision (BVH raycasts) ---------------- */
const worldMeshes = [];
const ray = new THREE.Raycaster();
ray.firstHitOnly = true;
const DOWN = new THREE.Vector3(0, -1, 0), _UP = new THREE.Vector3(0, 1, 0);
const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _gunW = new THREE.Vector3();
const _HAND_DEF = new THREE.Vector3(0, -0.5, 0.03);     // right hand, in the arm bone's own space (girl rig)

function groundAt(x, y, z, maxDrop = 60) {
  _o.set(x, y, z); ray.set(_o, DOWN); ray.near = 0; ray.far = maxDrop;
  const h = ray.intersectObjects(worldMeshes, false)[0];
  return h ? h.point.y : null;
}
/* --- pedestrians stand on the WALKING surface only (sidewalk / kerb / road), never on props ---
   groundAt() hits everything in the city file (scaffold decks, stage ledges, bins, crates), which is
   how people ended up standing on top of them. walkY() only looks at the pavement meshes. */
function walkY(x, y, z, drop = 6) {
  _o.set(x, y, z); ray.set(_o, DOWN); ray.near = 0; ray.far = drop;
  const h = ray.intersectObjects(walkMeshes, false)[0];
  return h ? h.point.y : null;
}
function propOn(x, y, z, gw) {          // is there a prop top (higher than the pavement) at this spot?
  if (gw === undefined) gw = walkY(x, y + 0.9, z, 3);
  if (gw === null) return true;
  const ga = groundAt(x, y + 0.9, z, 3);
  return ga !== null && ga > gw + 0.12;
}
function spotFree(x, y, z) {            // pavement, no prop top, no pole / box / wall right next to it
  const gw = walkY(x, y + 0.9, z, 3); if (gw === null || propOn(x, y, z)) return false;
  for (let k = 0; k < 16; k++) {
    const a = k * Math.PI / 8;
    if (blocked(x, gw + 0.9, z, Math.cos(a), Math.sin(a), 0.6) || blocked(x, gw + 0.35, z, Math.cos(a), Math.sin(a), 0.6)) return false;
  }
  return true;
}
function pedGround(x, y, z) { return walkY(x, y + 0.8, z, 6); }
// waiting benches are solid too: a box 2.28 m long and 0.62 m deep around each bench (yaw-turned)
function benchBlocked(x, y, z, ux, uz, dist) {
  const pad = 0.08, hx = 1.14 + pad, hz = 0.31 + pad, cz = -0.02;
  for (const b of benches) {
    if (y < b.y - 0.3 || y > b.y + 1.2) continue;
    const ox = x - b.x, oz = z - b.z;
    if (Math.hypot(ox, oz) > 3.4 + dist) continue;
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const lx = ox * c - oz * s, lz = ox * s + oz * c;            // ray start in bench space
    if (lx > -hx && lx < hx && lz > cz - hz && lz < cz + hz) continue;   // already touching: let it walk out
    const ldx = ux * c - uz * s, ldz = ux * s + uz * c;
    let t0 = 0, t1 = dist, ok = true;
    for (const [p, d, min, max] of [[lx, ldx, -hx, hx], [lz, ldz, cz - hz, cz + hz]]) {
      if (Math.abs(d) < 1e-6) { if (p < min || p > max) { ok = false; break; } continue; }
      let a = (min - p) / d, bb = (max - p) / d; if (a > bb) { const t = a; a = bb; bb = t; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, bb);
      if (t0 > t1) { ok = false; break; }
    }
    if (ok && t0 <= dist) return true;
  }
  return false;
}

/* ---- Benches are solid. The ray test in benchBlocked() stops you walking INTO a bench head-on, but a
   person who jumped in, was standing there when it got pushed, or brushed a corner ended up inside the
   box and could walk around freely, and a car only tested a few thin rays in front of it. So on top of
   that, every frame anything that overlaps a bench is pushed back out through the nearest side. ---- */
const BENCH_HX = 1.14, BENCH_HZ = 0.31, BENCH_CZ = -0.02, BENCH_TOP = 1.15;
// circle (x, z, radius) with its feet at feetY -> the shift needed to leave every bench, or null
function benchPush(x, z, r, feetY) {
  let px = 0, pz = 0, hit = false;
  for (const b of benches) {
    if (feetY > b.y + BENCH_TOP || feetY < b.y - 0.6) continue;           // above or below the bench: no contact
    const ox = x + px - b.x, oz = z + pz - b.z;
    if (Math.abs(ox) > 3.8 || Math.abs(oz) > 3.8) continue;
    const c = Math.cos(b.yaw), sn = Math.sin(b.yaw);
    const lx = ox * c - oz * sn, lz = ox * sn + oz * c;                    // bench space (same as benchBlocked)
    const ex = BENCH_HX + r, ez = BENCH_HZ + r, dz = lz - BENCH_CZ;
    if (Math.abs(lx) >= ex || Math.abs(dz) >= ez) continue;                // outside the (grown) box
    let nx = lx, nz = lz;                                                  // leave through the closest side
    if (ex - Math.abs(lx) < ez - Math.abs(dz)) nx = (lx < 0 ? -1 : 1) * ex; else nz = BENCH_CZ + (dz < 0 ? -1 : 1) * ez;
    const wx = nx * c + nz * sn, wz = -nx * sn + nz * c;                   // back to world space
    px += wx - ox; pz += wz - oz; hit = true;
  }
  return hit ? { x: px, z: pz } : null;
}
function resolveBenches() {
  if (!benches.length) return;
  const shove = (root, r) => {
    const bp = benchPush(root.position.x, root.position.z, r, root.position.y);
    if (bp) { root.position.x += bp.x; root.position.z += bp.z; }
  };
  if (!state.inCar && state.dead <= 0) shove(state.player.root, CFG.playerRadius);
  for (const n of state.npcs) if (!n.sitting && !(n.dead > 0)) shove(n.root, 0.35);
  for (const o of copState.officers) if (o.actor && o.actor.root.parent && !(o.dead > 0)) shove(o.actor.root, 0.35);
  for (const car of state.cars) {
    let sx = 0, sz = 0, hit = false;
    for (const c of carCircles(car)) {                                      // the three circles that make up the car body
      const bp = benchPush(c.x + sx, c.z + sz, c.r, car.position.y);
      if (bp) { sx += bp.x; sz += bp.z; hit = true; }
    }
    if (hit) { car.position.x += sx; car.position.z += sz; car.userData.speed *= 0.5; }   // a bench stops the car
  }
}
function blockedBy(x, y, z, dx, dz, dist) {            // debug: which world mesh is in the way
  const len = Math.hypot(dx, dz); _o.set(x, y, z); _d.set(dx / len, 0, dz / len); ray.set(_o, _d); ray.near = 0; ray.far = dist;
  const h = ray.intersectObjects(worldMeshes, false)[0]; return h ? { name: h.object.name, parent: h.object.parent && h.object.parent.name, d: +h.distance.toFixed(2), y: +h.point.y.toFixed(2) } : null;
}
function blocked(x, y, z, dx, dz, dist) {
  const len = Math.hypot(dx, dz); if (len < 1e-5) return false;
  if (benchBlocked(x, y, z, dx / len, dz / len, dist)) return true;
  _o.set(x, y, z); _d.set(dx / len, 0, dz / len);
  ray.set(_o, _d); ray.near = 0; ray.far = dist;
  return ray.intersectObjects(worldMeshes, false).length > 0;
}

/* ---------------- run animation ----------------
   The run clip comes from models/anim-run.glb.  At boot we sample it at 30 fps once.  Each
   character keeps its own bones and we copy the motion onto them: take the animation bone's
   rotation from its bind pose, line up the model's rest pose with the animation bind pose, then
   apply the motion to the character's bones.  This works for the Mixamo rigs (man, police) and
   for the small 7-bone rigs (girl, citizens).  Walking, idling, punching and sitting still use
   the simple built-in motion. */
const ANIM_BONES = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
  'thigh_l', 'calf_l', 'foot_l', 'ball_l',
  'thigh_r', 'calf_r', 'foot_r', 'ball_r'];
const ANIM_CHILD = {
  pelvis: 'spine_01', spine_01: 'spine_02', spine_02: 'spine_03', spine_03: 'neck_01', neck_01: 'head', head: 'head_leaf',
  clavicle_l: 'upperarm_l', upperarm_l: 'lowerarm_l', lowerarm_l: 'hand_l', hand_l: 'middle_01_l',
  clavicle_r: 'upperarm_r', upperarm_r: 'lowerarm_r', lowerarm_r: 'hand_r', hand_r: 'middle_01_r',
  thigh_l: 'calf_l', calf_l: 'foot_l', foot_l: 'ball_l', ball_l: 'ball_leaf_l',
  thigh_r: 'calf_r', calf_r: 'foot_r', foot_r: 'ball_r', ball_r: 'ball_leaf_r',
};
const ANIM = {};                     // key -> sampled clip: { duration, fps, frames, rot:{bone:[Quaternion]}, pelvis:[Vector3], bindDir:{bone:Vector3}, bindHipY }
const _qTmp = new THREE.Quaternion();

// Mixamo bone names -> the short names used by ANIM_BONES (so walk / run clips on Mixamo rigs also load)
const ANIM_BONE_ALIAS = { Hips: 'pelvis', Spine: 'spine_01', Spine1: 'spine_02', Spine2: 'spine_03', Neck: 'neck_01', Head: 'head',
  LeftShoulder: 'clavicle_l', LeftArm: 'upperarm_l', LeftForeArm: 'lowerarm_l', LeftHand: 'hand_l',
  LeftHandMiddle1: 'middle_01_l', RightShoulder: 'clavicle_r', RightArm: 'upperarm_r', RightForeArm: 'lowerarm_r', RightHand: 'hand_r',
  RightHandMiddle1: 'middle_01_r', LeftUpLeg: 'thigh_l', LeftLeg: 'calf_l', LeftFoot: 'foot_l', LeftToeBase: 'ball_l', LeftToe_End: 'ball_leaf_l',
  RightUpLeg: 'thigh_r', RightLeg: 'calf_r', RightFoot: 'foot_r', RightToeBase: 'ball_r', RightToe_End: 'ball_leaf_r', HeadTop_End: 'head_leaf' };
const animBoneKey = (name) => { const n = name.replace(/^mixamorig:?/i, '').replace(/_\d+$/, ''); return ANIM_BONE_ALIAS[n] || n; };

function buildAnimLibrary(gltfs) {   // gltfs: { run, sheruWalk, sheruRun }
  for (const key of Object.keys(gltfs)) {
    const entry = gltfs[key]; if (!entry) continue;
    const gltf = entry.gltf || entry;                     // v27: an entry can also be { gltf, clip: 'ClipName' } to pick a clip by name
    if (!gltf.animations || !gltf.animations.length) continue;
    const scene = gltf.scene, clip = (entry.clip && gltf.animations.find((a) => a.name === entry.clip)) || gltf.animations[0];
    let sm = null; scene.traverse((o) => { if (o.isSkinnedMesh && !sm) sm = o; });
    const bones = {}; scene.traverse((o) => { if (o.isBone) bones[animBoneKey(o.name)] = o; });
    if (!sm || !bones.pelvis) continue;
    scene.updateMatrixWorld(true);
    // bind pose (T-pose) comes from the inverse bind matrices, not from the node rest transforms
    const bindQ = {}, bindP = {}, m = new THREE.Matrix4();
    sm.skeleton.bones.forEach((b, i) => {
      const bn = animBoneKey(b.name);
      m.copy(sm.skeleton.boneInverses[i]).invert();
      bindQ[bn] = new THREE.Quaternion().setFromRotationMatrix(m);
      bindP[bn] = new THREE.Vector3().setFromMatrixPosition(m);
    });
    const bindDir = {};
    for (const n of ANIM_BONES) {
      const p = bindP[n], c = bindP[ANIM_CHILD[n]];
      bindDir[n] = (p && c) ? c.clone().sub(p).normalize() : new THREE.Vector3(0, 1, 0);
    }
    // sample the clip at a fixed frame rate
    // v23: the sampling mixer must leave the scene in its rest (T) pose: the Sheru Bhai GLBs are also the
    // game character models, so a scene left posed in the last animation frame gave a wrong rest pose
    const keep = []; scene.traverse((o) => keep.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
    const mixer = new THREE.AnimationMixer(scene);
    const action = mixer.clipAction(clip); action.play();
    const fps = 30, duration = clip.duration, frames = Math.max(2, Math.ceil(duration * fps) + 1);
    const rot = {}; for (const n of ANIM_BONES) rot[n] = [];
    const pelvis = [];
    for (let i = 0; i < frames; i++) {
      mixer.setTime(Math.min(duration, i / fps));
      scene.updateMatrixWorld(true);
      for (const n of ANIM_BONES) {
        if (!bones[n] || !bindQ[n]) { rot[n].push(new THREE.Quaternion()); continue; }
        const w = bones[n].getWorldQuaternion(new THREE.Quaternion());
        rot[n].push(w.multiply(_qTmp.copy(bindQ[n]).invert()));
      }
      const pp = bones.pelvis.getWorldPosition(new THREE.Vector3());
      pelvis.push(pp.sub(bindP.pelvis));
    }
    action.stop(); mixer.uncacheRoot(scene);
    for (const [o, p, q, s] of keep) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
    scene.updateMatrixWorld(true);
    ANIM[key] = { duration, loop: true, fps, frames, rot, pelvis, bindDir, bindHipY: bindP.pelvis ? bindP.pelvis.y : 0.917 };
  }
}

function sampleAnim(clip, t, outQ, outP) {
  const n = clip.frames;
  let f = t * clip.fps;
  const period = n - 1; f = ((f % period) + period) % period;
  const i0 = Math.floor(f), i1 = Math.min(i0 + 1, n - 1), a = f - i0;
  for (const bn of ANIM_BONES) outQ[bn].slerpQuaternions(clip.rot[bn][i0], clip.rot[bn][i1], a);
  outP.lerpVectors(clip.pelvis[i0], clip.pelvis[i1], a);
}

// Bind a character's bones to the run clip.  type 'mixamo' = man / police, 'proc' = girl / citizens.
function makeAnimRig(actor, type, list, byAnim, hipRestY, animKey = 'run') {
  const ref = ANIM[animKey] || ANIM.run;
  const rig = { type, list, byAnim, hipRestY, dq: {}, idleD: {}, pelvis: new THREE.Vector3(), scale: hipRestY / (ref ? ref.bindHipY : 0.917), axisX: new THREE.Vector3(1, 0, 0), aimQ: new THREE.Quaternion() };
  for (const n of ANIM_BONES) rig.dq[n] = new THREE.Quaternion();
  for (const rec of list) { rig.idleD[rec.anim] = new THREE.Quaternion(); rec.restLocal = rec.bone.quaternion.clone(); }   // pose to return to when the run stops
  for (const side of ['l', 'r']) {                 // arm-down pose, used when the pistol is held while running
    const up = list[byAnim['upperarm_' + side]]; if (!up) continue;
    const downDir = new THREE.Vector3(side === 'l' ? 0.12 : -0.12, -1, 0).normalize();
    const Bdown = new THREE.Quaternion().setFromUnitVectors(up.dir, downDir);
    for (const nm of ['upperarm_' + side, 'lowerarm_' + side, 'hand_' + side]) {
      const r = list[byAnim[nm]]; if (!r) continue;
      rig.idleD[nm].copy(Bdown).multiply(_qTmp.copy(r.B).invert());
    }
  }
  actor.animRig = rig;
  return rig;
}

function setupMixamoAnim(actor, animKey = 'run') {
  const ref = ANIM[animKey] || ANIM.run; if (!ref) return;
  const root = actor.root; root.updateMatrixWorld(true);
  const bn = {};
  root.traverse((o) => { if (o.isBone) bn[o.name.replace(/^mixamorig:?/i, '').replace(/_\d+$/, '')] = o; });   // 'mixamorig:Hips' / 'LeftArm_09' -> 'Hips' / 'LeftArm'
  const map = { pelvis: 'Hips', spine_01: 'Spine', spine_02: 'Spine1', spine_03: 'Spine2', neck_01: 'Neck', head: 'Head',
    clavicle_l: 'LeftShoulder', upperarm_l: 'LeftArm', lowerarm_l: 'LeftForeArm', hand_l: 'LeftHand',
    clavicle_r: 'RightShoulder', upperarm_r: 'RightArm', lowerarm_r: 'RightForeArm', hand_r: 'RightHand',
    thigh_l: 'LeftUpLeg', calf_l: 'LeftLeg', foot_l: 'LeftFoot', ball_l: 'LeftToeBase',
    thigh_r: 'RightUpLeg', calf_r: 'RightLeg', foot_r: 'RightFoot', ball_r: 'RightToeBase' };
  const childMap = {   // the bone one step further out, used to find which way each bone points
    pelvis: 'Spine', spine_01: 'Spine1', spine_02: 'Spine2', spine_03: 'Neck', neck_01: 'Head', head: 'HeadTop_End',
    clavicle_l: 'LeftArm', upperarm_l: 'LeftForeArm', lowerarm_l: 'LeftHand', hand_l: 'LeftHandMiddle1',
    clavicle_r: 'RightArm', upperarm_r: 'RightForeArm', lowerarm_r: 'RightHand', hand_r: 'RightHandMiddle1',
    thigh_l: 'LeftLeg', calf_l: 'LeftFoot', foot_l: 'LeftToeBase', ball_l: 'LeftToe_End',
    thigh_r: 'RightLeg', calf_r: 'RightFoot', foot_r: 'RightToeBase', ball_r: 'RightToe_End',
  };
  const list = [], byAnim = {}, byBone = new Map();
  for (const n of ANIM_BONES) {
    const bone = bn[map[n]]; if (!bone) continue;
    let p = bone.parent, pIdx = -1;
    while (p) { if (byBone.has(p)) { pIdx = byBone.get(p); break; } p = p.parent; }
    const parentRestQ = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    const restQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const restP = bone.getWorldPosition(new THREE.Vector3());
    const ch = bn[childMap[n]];
    const dir = ch ? ch.getWorldPosition(new THREE.Vector3()).sub(restP).normalize() : new THREE.Vector3(0, 1, 0);
    const B = new THREE.Quaternion().setFromUnitVectors(dir, ref.bindDir[n] || dir);
    byBone.set(bone, list.length); byAnim[n] = list.length;
    list.push({ anim: n, bone, parentIdx: pIdx, parentRestQ, restQ, restP, dir, B, curQ: new THREE.Quaternion(), targetQ: new THREE.Quaternion() });
  }
  const hip = bn.Hips, hipRestY = hip ? hip.getWorldPosition(new THREE.Vector3()).y : 0.95;
  makeAnimRig(actor, 'mixamo', list, byAnim, hipRestY, animKey);
}

function setupProcAnim(actor, armL, armR, bindQ = null, animKey = 'run') {
  const ref = ANIM[animKey] || ANIM.run; if (!ref) return;
  const L = actor.limbs, root = actor.root; root.updateMatrixWorld(true);
  const spec = [
    ['legL', 'thigh_l', null, new THREE.Vector3(0, -1, 0)], ['legR', 'thigh_r', null, new THREE.Vector3(0, -1, 0)],
    ['shinL', 'calf_l', 'legL', new THREE.Vector3(0, -1, 0)], ['shinR', 'calf_r', 'legR', new THREE.Vector3(0, -1, 0)],
    ['armL', 'upperarm_l', null, armL], ['armR', 'upperarm_r', null, armR],
  ];
  const list = [], byAnim = {}, byBone = new Map();
  for (const [limb, anim, parentLimb, localDir] of spec) {
    const bone = L[limb]; if (!bone) continue;
    let pIdx = -1, p = bone.parent;
    while (p) { if (byBone.has(p)) { pIdx = byBone.get(p); break; } p = p.parent; }
    // citizens are skinned in a T-pose and only lowered afterwards, so their arms must use the bind pose
    const parentRestQ = bindQ ? new THREE.Quaternion() : (bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion());
    const restQ = bindQ && bindQ[limb] ? bindQ[limb].clone() : bone.getWorldQuaternion(new THREE.Quaternion());
    const restP = bone.getWorldPosition(new THREE.Vector3());
    const dir = localDir.clone().applyQuaternion(restQ).normalize();
    const B = new THREE.Quaternion().setFromUnitVectors(dir, ref.bindDir[anim] || dir);
    byBone.set(bone, list.length); byAnim[anim] = list.length;
    list.push({ anim, bone, parentIdx: pIdx, parentRestQ, restQ, restP, dir, B, curQ: new THREE.Quaternion(), targetQ: new THREE.Quaternion() });
  }
  const hipRestY = L.legL ? L.legL.getWorldPosition(new THREE.Vector3()).y : 0.86;
  makeAnimRig(actor, 'proc', list, byAnim, hipRestY, animKey);
}

/* Turn frustum culling back on for a character / vehicle mesh so the GPU can skip what is behind the camera.
   Skinned meshes deform on the GPU, so their rest-pose bounding sphere is padded (a running limb never gets cut). */
function enableCulling(mesh, pad = 1.08) {
  mesh.frustumCulled = true;
  const g = mesh.geometry; if (!g) return;
  if (!g.boundingSphere) g.computeBoundingSphere();
  const bs = g.boundingSphere;
  if (!bs || !isFinite(bs.radius) || !isFinite(bs.center.x + bs.center.y + bs.center.z)) { mesh.frustumCulled = false; return; }
  if (!g.userData.cullPad) { g.userData.cullPad = pad; bs.radius *= pad; }
}

/* ---------------- character wrapper ---------------- */
// Every character is normalised to: feet at y=0, facing +Z, ~1.8 m tall.
class Actor {
  constructor(kind, model, name) {
    this.kind = kind; this.name = name;
    this.root = new THREE.Group();
    this.root.rotation.order = 'YXZ';
    this.down = 0; this.kvx = 0; this.kvz = 0;
    this.root.add(model);
    this.t = Math.random() * 10;
    this.bones = null; this.limbs = null; this.animRig = null;
    this.animName = null; this.animTime = 0;
    this.attack = 0; this.attackDur = 0.38;      // punch / throw animation timer
    this.aim = false;                            // pistol equipped: gun stays in the right hand
    this.raise = 0;                              // > 0: shooting stance, the arm is raised and points the pistol forward
    this.recoil = 0;
    this.sitting = false; this.talking = false;  // crowd poses
    model.traverse((o) => { if (o.isMesh) { o.castShadow = true; enableCulling(o, o.isSkinnedMesh ? 2.2 : 1.08); } });
  }
  animate(dt, speed) {
    if (this.riding) return;                                // seated on a bike: the pose is fixed by poseRider()
    if (this.crowd) { if (this.crowd.awake !== false) this.crowd.mixer.update(dt); return; }   // v26: sitting / talking person from crowd.glb (animation paused while far away)
    this.t += dt * (2 + speed * 1.6);
    const s = Math.min(speed / CFG.run, 1);
    const punch = this.attack > 0 ? Math.sin((1 - this.attack / this.attackDur) * Math.PI) : 0;
    if (this.attack > 0) this.attack = Math.max(0, this.attack - dt);
    if (this.raise > 0) this.raise = Math.max(0, this.raise - dt);
    if (this.animRig && ANIM.run && !this.sitting && !this.talking && this.attack <= 0) {
      const actual = (this.kind === 'npc' || this.kind === 'cop') ? speed / 2 : speed;   // npcs and police are called with speed * 2
      const wk = this.animRig.walkKey;
      // v24: the female (7-bone rig + limbs) ran with the same leg / arm swing as her walk, only faster.
      // v26: the new female uses the Sheru Bhai walk / run clips (animRig.clipRun = true), so she
      //      plays the full run clip like Sheru Bhai.  Other proc girl rigs keep the old guard.
      const clipRun = this.animRig.clipRun !== undefined ? this.animRig.clipRun : !(this.animRig.type === 'proc' && this.limbs && this.kind === 'girl');
      if (wk && ANIM[wk] && actual > 0.4 && actual <= 3.4) { this.animateRun(dt, actual, wk, true); return; }   // v22: walk clip (Sheru Bhai)
      if (actual > 3.4 && clipRun) { this.animateRun(dt, actual, this.animRig.runKey || 'run', false); return; }
    }
    if (this.animRig && this.animName) this.resetAnimPose();   // the run stopped: put the bones back to their rest pose
    if (this.limbs) {                                    // skinned citizen: swing legs, knees and arms
      const L = this.limbs, k = Math.min(1, s * 2.2), sw = Math.sin(this.t) * 0.65 * k;
      const setKnees = (l, r) => { if (L.shinL) { L.shinL.rotation.x = l; L.shinR.rotation.x = r; } };
      if (this.sitting) {                                 // sitting on a waiting bench: bent knees, feet on the ground, hands on thighs
        const breathe = Math.sin(this.t * 0.8) * 0.015;
        L.legL.rotation.x = -1.52; L.legR.rotation.x = -1.52; setKnees(1.52, 1.52);
        L.armL.rotation.set(-0.7 + breathe, 0, -L.lower * 0.85);
        L.armR.rotation.set(-0.7 - breathe, 0, L.lower * 0.85);
        this.root.children[0].position.y = 0;
        return;
      }
      if (this.talking) {                                 // standing in a group, gesturing while talking
        const g1 = Math.sin(this.t * 1.3), g2 = Math.sin(this.t * 0.9 + 1.4);
        L.legL.rotation.x = 0; L.legR.rotation.x = 0; setKnees(0, 0);
        L.armR.rotation.set(-0.5 - g1 * 0.25, 0, L.lower);
        L.armL.rotation.set(-0.2 - g2 * 0.15, 0, -L.lower);
        this.root.children[0].position.y = Math.sin(this.t * 1.1) * 0.008;
        return;
      }
      L.legL.rotation.x = sw; L.legR.rotation.x = -sw;
      setKnees(Math.max(0, Math.sin(this.t)) * 0.85 * k + 0.06, Math.max(0, -Math.sin(this.t)) * 0.85 * k + 0.06);
      L.armL.rotation.set(-sw * 0.8, 0, -L.lower);
      if (this.aim) {                                  // pistol: arm carried low at the side, raised and forward while shooting
        const raised = this.raise > 0;
        this.recoil = Math.max(0, this.recoil - dt * 7);
        if (raised) L.armR.rotation.set(-1.45 - this.recoil * 0.25, 0, 0.1);   // the hand hangs down at rest, so swing it forward
        else L.armR.rotation.set(-0.12, 0, 0.1);
        if (this.gun) {                                // the pistol sits in the right hand (end of the arm bone)
          this.root.updateMatrixWorld(true);
          const hand = _gunW.copy(L.handLocal || _HAND_DEF);
          L.armR.localToWorld(hand);
          this.gun.position.copy(this.root.worldToLocal(hand));
          this.gun.rotation.set(raised ? -this.recoil * 0.22 : 0.42, 0, 0);
        }
      }
      else L.armR.rotation.set(sw * 0.8 - punch * 1.95, 0, L.lower);   // right arm throws the punch
      this.root.children[0].position.y = Math.abs(Math.cos(this.t)) * 0.025 * k;
      return;
    }
    if (this.bones) {
      const sw = Math.sin(this.t) * 0.9 * s;
      const raised = this.aim && this.raise > 0;                       // shooting stance: arm up and forward
      const Q = (axis, ang) => new THREE.Quaternion().setFromAxisAngle(axis, ang);
      this.bones.forEach((b) => {
        // new local = inv(parentW) * R * parentW * bindLocal  (R is in character space)
        let R;
        if (b.role === 'legL') R = Q(b.axis, sw * b.amp);
        else if (b.role === 'legR') R = Q(b.axis, -sw * b.amp);
        else if (b.role === 'shinL' || b.role === 'shinR') {
          const back = b.role === 'shinL' ? sw : -sw;
          R = Q(b.axis, Math.max(0, back) * 0.85 + 0.05);
        } else {
          const swing = Q(b.axis, (b.role === 'armR' ? sw : -sw) * b.amp);
          R = swing.multiply(Q(b.downAxis, b.downAng));
          if (b.role === 'armR' && punch) R = Q(b.axis, -punch * 1.95).multiply(R);   // punch
          if (b.role === 'armR' && this.aim) {
            if (raised) { this.recoil = Math.max(0, this.recoil - dt * 7); R = Q(b.axis, -1.45 - this.recoil * 0.25).multiply(R); }   // pistol arm forward, pointing at the crosshair
            else R = Q(b.axis, -0.18).multiply(R);                    // gun carried low in the hand at the side
          }
        }
        b.bone.quaternion.copy(b.invPW).multiply(R).multiply(b.pW).multiply(b.bind);
      });
      if (this.aim && this.gun && this.hand) {              // the pistol stays in the right hand: low carry when idle, level and forward while shooting
        this.root.updateMatrixWorld(true);
        this.hand.getWorldPosition(_gunW);
        this.gun.position.copy(this.root.worldToLocal(_gunW));
        if (raised) { this.gun.position.y -= 0.02; this.gun.position.z += 0.035; this.gun.rotation.set(-this.recoil * 0.22, 0, 0); }
        else { this.gun.position.y -= 0.045; this.gun.position.z += 0.015; this.gun.rotation.set(0.42, 0, 0); }
      }
    } else {
      // static meshes: bob & sway to fake a walk
      const m = this.root.children[0];
      m.position.y = Math.abs(Math.sin(this.t)) * 0.06 * s;
      m.rotation.z = Math.sin(this.t) * 0.05 * s;
      m.rotation.x = 0.08 * s;
    }
  }
  // Play the sampled run (or walk) clip on this character's rig.
  animateRun(dt, actual, key = 'run', isWalk = false) {
    const rig = this.animRig, clip = ANIM[key] || ANIM.run;
    // v23: the walk clip walks at about 1.63 m/s and the run clip runs at about 5.75 m/s on the ground,
    // so the clip speed follows the real speed and the feet do not slide
    const rate = actual / (isWalk ? 1.63 : 5.75);
    if (this.animName !== key) { this.animName = key; this.animTime = 0; }
    else this.animTime += dt * THREE.MathUtils.clamp(rate, isWalk ? 0.6 : 0.8, isWalk ? 2.1 : 1.6);
    sampleAnim(clip, this.animTime, rig.dq, rig.pelvis);
    const raised = this.aim && this.raise > 0;
    // pistol on a Mixamo rig: override the right arm so it points forward when shooting and carries low at rest
    if (this.aim && rig.type === 'mixamo' && rig.byAnim.upperarm_r !== undefined) {
      this.recoil = Math.max(0, this.recoil - dt * 7);
      rig.aimQ.setFromAxisAngle(rig.axisX, raised ? -1.45 - this.recoil * 0.25 : -0.18);
      if (rig.idleD.upperarm_r) rig.aimQ.multiply(rig.idleD.upperarm_r);
      rig.dq.upperarm_r.copy(rig.aimQ);
      if (rig.byAnim.lowerarm_r !== undefined) rig.dq.lowerarm_r.copy(rig.aimQ);
      if (rig.byAnim.hand_r !== undefined) rig.dq.hand_r.copy(rig.aimQ);
    }
    // copy the motion onto the character's bones
    for (let i = 0; i < rig.list.length; i++) {
      const rec = rig.list[i];
      rec.targetQ.copy(rig.dq[rec.anim]).multiply(rec.B).multiply(rec.restQ);
      const parentQ = rec.parentIdx >= 0 ? rig.list[rec.parentIdx].curQ : rec.parentRestQ;
      rec.curQ.copy(rec.targetQ);
      rec.bone.quaternion.copy(parentQ).invert().multiply(rec.targetQ);
    }
    // body bob from the clip
    this.root.children[0].position.y = rig.pelvis.y * rig.scale;
    // pistol in hand
    if (this.aim && this.gun) {
      if (rig.type === 'mixamo' && this.hand) {
        this.root.updateMatrixWorld(true);
        this.hand.getWorldPosition(_gunW);
        this.gun.position.copy(this.root.worldToLocal(_gunW));
        if (raised) { this.gun.position.y -= 0.02; this.gun.position.z += 0.035; this.gun.rotation.set(-this.recoil * 0.22, 0, 0); }
        else { this.gun.position.y -= 0.045; this.gun.position.z += 0.015; this.gun.rotation.set(0.42, 0, 0); }
      } else if (rig.type === 'proc' && this.limbs && this.kind === 'girl') {
        const L = this.limbs;
        this.recoil = Math.max(0, this.recoil - dt * 7);
        if (raised) L.armR.rotation.set(-1.45 - this.recoil * 0.25, 0, 0.1);
        else L.armR.rotation.set(-0.12, 0, 0.1);
        this.root.updateMatrixWorld(true);
        const hand = _gunW.copy(L.handLocal || _HAND_DEF);
        L.armR.localToWorld(hand);
        this.gun.position.copy(this.root.worldToLocal(hand));
        this.gun.rotation.set(raised ? -this.recoil * 0.22 : 0.42, 0, 0);
      }
    }
  }
  resetAnimPose() {
    for (const rec of this.animRig.list) rec.bone.quaternion.copy(rec.restLocal);
    this.root.children[0].position.y = 0;
    this.animName = null; this.animTime = 0;
  }
}

function fitModel(obj, height = 1.8) {
  const wrap = new THREE.Group(); wrap.add(obj);
  wrap.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const k = height / size.y;
  obj.scale.multiplyScalar(k);
  wrap.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(obj);
  const c = b2.getCenter(new THREE.Vector3());
  obj.position.x -= c.x; obj.position.z -= c.z; obj.position.y -= b2.min.y;
  return wrap;
}

/* --- skinned Mixamo character (Man, Sheru Bhai): procedural walk cycle + sampled run / walk clips --- */
function buildMixamoActor(model, kind, name, height, animKey = 'run', opts = {}) {
  const holder = new THREE.Group(); holder.add(model);
  const bonesByName = {};
  model.traverse((o) => { if (o.isBone) bonesByName[o.name.replace(/^mixamorig:?/i, '').replace(/_\d+$/, '')] = o; });   // 'LeftArm_09' -> 'LeftArm'
  holder.updateMatrixWorld(true);
  const wp = (n) => bonesByName[n] ? bonesByName[n].getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
  // detect facing: toes should be in front (+Z) of ankle
  if (bonesByName.LeftToeBase && bonesByName.LeftFoot && wp('LeftToeBase').z < wp('LeftFoot').z) {
    model.rotation.y = Math.PI; holder.updateMatrixWorld(true);
  }
  const fitted = fitModel(holder, height);
  const actorModel = fitted; // wrapper
  fitted.updateMatrixWorld(true);
  const actor = new Actor(kind, actorModel, name);
  actor.root.updateMatrixWorld(true);
  const leftSide = Math.sign(wp('LeftHand').x - wp('Hips').x) || 1;
  const list = [];
  const add = (name, role, amp) => {
    const bone = bonesByName[name]; if (!bone) return;
    const pQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    const rec = { bone, role, amp, axis: new THREE.Vector3(1, 0, 0), bind: bone.quaternion.clone(), pW: pQ.clone(), invPW: pQ.clone().invert() };
    if (role === 'armL' || role === 'armR') {
      const isLeft = role === 'armL';
      rec.downAxis = new THREE.Vector3(0, 0, 1);
      // bring the arm down to the side, whatever the model's rest pose is (T-pose or A-pose)
      const side = isLeft ? 'Left' : 'Right';
      const d = wp(side + 'ForeArm').sub(wp(side + 'Arm'));
      rec.downAng = (isLeft ? -leftSide : leftSide) * Math.max(0, Math.atan2(Math.abs(d.x), -d.y) - (opts.armGap !== undefined ? opts.armGap : 0.14));   // opts.armGap: how far (rad) the idle arm stays from the body
    }
    list.push(rec);
  };
  add('LeftUpLeg', 'legL', 1.0); add('RightUpLeg', 'legR', 1.0);
  add('LeftLeg', 'shinL', 1.0); add('RightLeg', 'shinR', 1.0);
  add('LeftArm', 'armL', 0.7); add('RightArm', 'armR', 0.7);
  actor.bones = list;
  actor.hand = bonesByName.RightHand || null;
  setupMixamoAnim(actor, animKey);
  // numbers the rider pose needs (see poseRider)
  actor.root.updateMatrixWorld(true);
  const hipsP = wp('Hips'), kids = { legL: 'LeftLeg', legR: 'RightLeg', shinL: 'LeftFoot', shinR: 'RightFoot', armL: 'LeftForeArm', armR: 'RightForeArm' };
  for (const rec of list) {
    const a = rec.bone.getWorldPosition(new THREE.Vector3()), c = bonesByName[kids[rec.role]].getWorldPosition(new THREE.Vector3());
    rec.restDir = c.sub(a); rec.len = rec.restDir.length(); rec.restDir.normalize();
    rec.side = a.x - hipsP.x >= 0 ? 1 : -1; rec.pivot = a;
  }
  const rl = (role, side) => list.find((r) => r.role.startsWith(role) && r.side === side);
  const lg = rl('leg', 1), sh = rl('shin', 1), ar = rl('arm', 1);
  actor.rideInfo = { type: 'bones', hip: new THREE.Vector3(0, hipsP.y, hipsP.z), hipX: Math.abs(lg.pivot.x - hipsP.x), thigh: lg.len, shin: sh.len,
    shX: Math.abs(ar.pivot.x - hipsP.x), shY: ar.pivot.y, shZ: ar.pivot.z, recs: list };
  return actor;
}
function rigMan(gltf) { return buildMixamoActor(gltf.scene, 'man', 'Man', 1.8, 'run'); }

/* --- police officer: new Mixamo-style model from models/police.glb --- */
function rigOfficer(gltf) {
  const model = cloneSkinned(gltf.scene);
  const holder = new THREE.Group(); holder.add(model);
  const bonesByName = {};
  model.traverse((o) => { if (o.isBone) bonesByName[o.name] = o; });
  holder.updateMatrixWorld(true);
  const wp = (n) => bonesByName[n] ? bonesByName[n].getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
  // mixamo models usually face +Z; if the toes point back, turn the model around
  if (bonesByName['mixamorigLeftToeBase_058'] && bonesByName['mixamorigLeftFoot_057']
      && wp('mixamorigLeftToeBase_058').z < wp('mixamorigLeftFoot_057').z) {
    model.rotation.y = Math.PI; holder.updateMatrixWorld(true);
  }
  const fitted = fitModel(holder, 1.8);
  const actor = new Actor('cop', fitted, 'Police');
  actor.root.updateMatrixWorld(true);
  const leftSide = Math.sign(wp('mixamorigLeftHand_011').x - wp('mixamorigHips_01').x) || 1;
  const list = [];
  const add = (name, role, amp) => {
    const bone = bonesByName[name]; if (!bone) return;
    const pQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    const rec = { bone, role, amp, axis: new THREE.Vector3(1, 0, 0), bind: bone.quaternion.clone(), pW: pQ.clone(), invPW: pQ.clone().invert() };
    if (role === 'armL' || role === 'armR') {
      rec.downAxis = new THREE.Vector3(0, 0, 1);
      rec.downAng = (role === 'armL' ? -leftSide : leftSide) * 1.2;
    }
    list.push(rec);
  };
  add('mixamorigLeftUpLeg_055', 'legL', 1.0); add('mixamorigRightUpLeg_060', 'legR', 1.0);
  add('mixamorigLeftLeg_056', 'shinL', 1.0); add('mixamorigRightLeg_061', 'shinR', 1.0);
  add('mixamorigLeftArm_09', 'armL', 0.7); add('mixamorigRightArm_033', 'armR', 0.7);
  actor.bones = list;
  actor.hand = bonesByName['mixamorigRightHand_035'] || null;
  setupMixamoAnim(actor);
  return actor;
}

/* --- girl (Carol): her mesh is split by material, so build one 4-limb skeleton
   and compute skin weights from each vertex position, like the citizens --- */
function rigGirl(gltf) {
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone();
    toFloat(g, 'position'); toFloat(g, 'normal');
    g.applyMatrix4(o.matrixWorld);              // bake the model transform
    parts.push({ geo: g, mat: o.material });
  });
  const box = new THREE.Box3();
  parts.forEach((p) => { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); });
  const H = 1.72, K = H / (box.max.y - box.min.y);
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
  parts.forEach((p) => { p.geo.scale(K, K, K); p.geo.translate(-cx * K, -box.min.y * K, -cz * K); });

  const P = { hipX: 0.075 * H, hipY: 0.50 * H, shX: 0.11 * H, shY: 0.81 * H, kneeY: 0.28 * H, lower: 0.55 };
  // her arms rest in an A-pose: find where the hands are so the run clip lines up with her real arms
  let tipLx = -Infinity, tipLy = 0, tipRx = Infinity, tipRy = 0;
  for (const p of parts) {
    const pos = p.geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i); if (y < P.hipY + 0.2) continue;
      if (x > tipLx) { tipLx = x; tipLy = y; }
      if (x < tipRx) { tipRx = x; tipRy = y; }
    }
  }
  const armLDir = new THREE.Vector3(tipLx - P.shX, tipLy - P.shY, 0).normalize();
  const armRDir = new THREE.Vector3(tipRx + P.shX, tipRy - P.shY, 0).normalize();
  const group = new THREE.Group();
  const root = new THREE.Bone(), legL = new THREE.Bone(), legR = new THREE.Bone(), armL = new THREE.Bone(), armR = new THREE.Bone();
  legL.position.set(P.hipX, P.hipY, 0); legR.position.set(-P.hipX, P.hipY, 0);
  armL.position.set(P.shX, P.shY, 0); armR.position.set(-P.shX, P.shY, 0);
  const shinL = new THREE.Bone(), shinR = new THREE.Bone();
  shinL.position.set(0, P.kneeY - P.hipY, 0); shinR.position.copy(shinL.position);
  legL.add(shinL); legR.add(shinR);
  root.add(legL, legR, armL, armR);
  group.add(root);

  const meshes = parts.map((p) => {
    const pos = p.geo.attributes.position, n = pos.count;
    const idx = new Uint16Array(n * 4), wt = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      const wArm = smooth(0.098 * H, 0.135 * H, Math.abs(x)) * smooth(0.46 * H, 0.52 * H, y);
      const leg = (1 - smooth(0.43 * H, 0.53 * H, y)) * (1 - wArm);
      const wL = leg * smooth(-0.02 * H, 0.02 * H, x), wR = leg - wL;
      const low = 1 - smooth(0.25 * H, 0.31 * H, y);       // below the knee
      idx.set([0, x > 0 ? 1 : 2, x > 0 ? 5 : 6, x > 0 ? 3 : 4], i * 4);
      const own = x > 0 ? wL : wR, other = x > 0 ? wR : wL;
      wt.set([1 - wArm - leg + other, own * (1 - low), own * low, wArm], i * 4);
    }
    p.geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    p.geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wt, 4));
    const m = new THREE.SkinnedMesh(p.geo, p.mat);
    m.castShadow = true;
    group.add(m);
    return m;
  });
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([root, legL, legR, armL, armR, shinL, shinR]);
  const bind = new THREE.Matrix4();
  meshes.forEach((m) => m.bind(skeleton, bind));
  const actor = new Actor('girl', group, 'Girl');
  actor.limbs = { legL, legR, shinL, shinR, armL, armR, lower: P.lower };
  group.rotation.y = 0;
  setupProcAnim(actor, armLDir, armRDir);
  return actor;
}

/* --- characters made from a STATIC model (Sheru Bhai, the new female): see rigstatic.js --- */
const STATIC_CHARS = {
  // all numbers are in model units after the model is turned to face +Z and set on the floor
  sheru: { file: '/models/sheru_bhai.glb', name: 'Sheru Bhai', rotY: -Math.PI / 2, height: 1.78,
    hip: 0.46, knee: 0.245, ankle: 0.05, hipX: 0.06, hipZ: -0.03, legFull: 0.40, legZero: 0.50, split: 0.012,
    shoulder: [0.115, 0.765, -0.05], armBlend: [0.10, 0.135], armBand: [0.72, 0.815], bakeArms: 1.2, lower: 0.2 },
  // v26: new female model (female.glb = "Free Fire female 11": black dress, bunny ears, headphones, white sandals).
  // Static A-pose model (no bones): rigstatic.js makes the 7-bone rig from the vertex positions.
  // rigStaticActor() binds her limbs to the Sheru Bhai walk / run clips, so she runs like Sheru Bhai.
  female: { file: '/models/female.glb', name: 'Female', rotY: 0, height: 1.70,
    hip: 4.05, knee: 2.45, ankle: 0.88, hipX: 0.44, hipZ: -0.02, legFull: 3.72, legZero: 4.55, split: 0.07,
    shoulder: [0.66, 6.66, -0.05], armBlend: [1.05, 1.35], bakeArms: 0.38, lower: 0.18 },
};
// v27: idle arm pose of the Female: radians the arms are held away from the body (0.14 = Sheru Bhai / Man).
// The dress and hips are wide, so with 0.14 her hands disappeared into the dress; a bigger gap keeps both hands clear of the body.
const FEMALE_ARM_GAP = 0.30;
function rigStaticActor(gltf, cfg, clipKey = null) {
  const r = buildStaticRig(gltf, cfg);
  const actor = new Actor('girl', r.group, cfg.name);
  actor.limbs = { ...r.limbs, lower: r.lower, handLocal: r.handR };
  setupProcAnim(actor, r.armLDir, r.armRDir);
  if (clipKey && ANIM[clipKey] && actor.animRig) {
    // v26: play the Sheru Bhai clips on this proc rig (full run clip, walk clip for walking)
    setupProcAnim(actor, r.armLDir, r.armRDir, null, clipKey);
    actor.animRig.runKey = clipKey; actor.animRig.walkKey = ANIM[clipKey.replace(/Run$/, 'Walk')] ? clipKey.replace(/Run$/, 'Walk') : null;
    actor.animRig.clipRun = true;
  }
  const R = r.ride;
  actor.rideInfo = { type: 'proc', hip: new THREE.Vector3(0, R.hip, R.hipZ), hipX: R.hipX, thigh: R.thigh, shin: R.shin, shX: R.shX, shY: R.shY, shZ: R.shZ,
    armRest: { 1: r.armLDir.clone(), '-1': r.armRDir.clone() } };
  return actor;
}

/* --- sitting on a bike: hips on the seat, feet on the pegs, hands on the bars (two-bone IK for each limb) --- */
const _AX = new THREE.Vector3(1, 0, 0);
function solveLimb(origin, target, a, b, pole) {         // returns { t1: thigh direction, t2: shin direction }
  const d = target.clone().sub(origin), dist0 = d.length() || 1e-3, dh = d.clone().divideScalar(dist0);
  const dist = THREE.MathUtils.clamp(dist0, Math.abs(a - b) + 0.02, a + b - 0.01);
  const cosA = THREE.MathUtils.clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
  const n = pole.clone().sub(dh.clone().multiplyScalar(pole.dot(dh))).normalize();
  const t1 = dh.clone().multiplyScalar(cosA).add(n.multiplyScalar(sinA)).normalize();
  const knee = origin.clone().add(t1.clone().multiplyScalar(a));
  const t2 = origin.clone().add(dh.clone().multiplyScalar(dist)).sub(knee).normalize();
  return { t1, t2 };
}
function poseRider(actor, def) {
  const info = actor.rideInfo, root = actor.root, a = def.lean, cs = Math.cos(a), sn = Math.sin(a);
  const hy = info.hip.y * cs - info.hip.z * sn, hz = info.hip.y * sn + info.hip.z * cs;
  root.position.set(def.seat[0], def.seat[1] - hy, def.seat[2] - hz);
  root.rotation.set(a, 0, 0);
  const toLocal = (arr, s) => new THREE.Vector3(s * arr[0], arr[1], arr[2]).sub(root.position).applyAxisAngle(_AX, -a);
  const down = new THREE.Vector3(0, -1, 0), q = new THREE.Quaternion();
  actor.riding = true;
  actor.root.children[0].position.y = 0;
  for (const s of [1, -1]) {
    const Hp = new THREE.Vector3(s * info.hipX, info.hip.y, info.hip.z);
    const leg = solveLimb(Hp, toLocal(def.pegs, s), info.thigh, info.shin, new THREE.Vector3(s * 0.3, 0.15, 1).normalize());
    const S = new THREE.Vector3(s * info.shX, info.shY, info.shZ);
    const armDir = toLocal(def.bars, s).sub(S).normalize();
    if (info.type === 'proc') {
      const L = actor.limbs, legB = s > 0 ? L.legL : L.legR, shinB = s > 0 ? L.shinL : L.shinR, armB = s > 0 ? L.armL : L.armR;
      const qT = new THREE.Quaternion().setFromUnitVectors(down, leg.t1), qW = new THREE.Quaternion().setFromUnitVectors(down, leg.t2);
      legB.quaternion.copy(qT); shinB.quaternion.copy(qT.clone().invert().multiply(qW));
      armB.quaternion.setFromUnitVectors(info.armRest[s], armDir);
    } else {
      const find = (role) => info.recs.find((r) => r.role.startsWith(role) && r.side === s);
      const lg = find('leg'), sh = find('shin'), ar = find('arm');
      const qT = new THREE.Quaternion().setFromUnitVectors(lg.restDir, leg.t1), qW = new THREE.Quaternion().setFromUnitVectors(sh.restDir, leg.t2);
      const apply = (rec, R) => rec.bone.quaternion.copy(rec.invPW).multiply(R).multiply(rec.pW).multiply(rec.bind);
      apply(lg, qT); apply(sh, qT.clone().invert().multiply(qW));
      apply(ar, q.setFromUnitVectors(ar.restDir, armDir));
    }
  }
  actor.root.updateMatrixWorld(true);
}
function clearRiderPose(actor) {
  actor.riding = false;
  actor.root.rotation.set(0, actor.root.rotation.y, 0);
  if (actor.limbs) for (const k of ['legL', 'legR', 'shinL', 'shinR', 'armL', 'armR']) actor.limbs[k].quaternion.identity();
  actor.animate(0, 0);
}

/* --- citizen pack: split lineup into individual pedestrians --- */
function splitCitizens(gltf) {
  const groups = {};
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = /^(Citizen[ _]00amza_\d+)/.exec(o.name);
    if (m) (groups[m[1]] ||= []).push(o);
  });
  return Object.values(groups).map((meshes) => {
    const g = new THREE.Group();
    meshes.forEach((mesh) => {
      const c = mesh.clone();
      c.matrixAutoUpdate = false;
      c.matrix.copy(mesh.matrixWorld);       // bake lineup transform
      c.matrixWorld.copy(mesh.matrixWorld);
      g.add(c);
    });
    return g;
  });
}

/* --- citizens: give each static body a small skeleton (2 legs + 2 arms) with smooth skin weights --- */
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function toFloat(g, name) {
  const a = g.attributes[name]; if (!a) return;
  const arr = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) { arr[i * a.itemSize] = a.getX(i); arr[i * a.itemSize + 1] = a.getY(i); arr[i * a.itemSize + 2] = a.getZ(i); }
  g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
}
function skinBody(geo) {
  geo.computeBoundingBox();
  const Hb = geo.boundingBox.max.y;                        // body height (feet are at y = 0)
  const pos = geo.attributes.position, n = pos.count;
  const idx = new Uint16Array(n * 4), wt = new Float32Array(n * 4);
  let tipX = 0, tipY = 0;
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    if (Math.abs(x) > Math.abs(tipX)) { tipX = x; tipY = y; }
    const wArm = smooth(0.11 * Hb, 0.20 * Hb, Math.abs(x)) * smooth(0.44 * Hb, 0.52 * Hb, y);   // T-pose hands hang low, so start well below the shoulders
    const leg = (1 - smooth(0.40 * Hb, 0.53 * Hb, y)) * (1 - wArm);
    const wL = leg * smooth(-0.03 * Hb, 0.03 * Hb, x), wR = leg - wL;
    const shin = 1 - smooth(0.26 * Hb, 0.35 * Hb, y);          // lower leg below the knee
    // bones: 0 body, 1 left thigh (+x), 2 right thigh (-x), 3 left arm / 4 right arm, 5 left shin, 6 right shin
    // slot 3 holds either the arm weight or the shin weight (arms and shins never overlap on one vertex)
    const aux = wArm > 0 ? (x > 0 ? 3 : 4) : (x > 0 ? 5 : 6);
    idx.set([0, 1, 2, aux], i * 4);
    wt.set([1 - wArm - leg, wL * (1 - shin), wR * (1 - shin), wArm + leg * shin], i * 4);
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wt, 4));
  const pivots = { hipX: 0.07 * Hb, hipY: 0.50 * Hb, kneeY: 0.285 * Hb, shX: 0.13 * Hb, shY: 0.86 * Hb };
  // how far to lower the T-pose arms so they hang down
  const slope = Math.atan2(pivots.shY - tipY, Math.abs(tipX) - pivots.shX);
  pivots.lower = THREE.MathUtils.clamp(Math.PI / 2 - slope - 0.1, 0.2, 1.3);
  return pivots;
}
function buildCitizenProtos(gltf) {
  gltf.scene.updateMatrixWorld(true);
  const groups = {};
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = /^(npc\d+)/i.exec(o.name);                  // npcs.glb: one mesh per character (npc01 .. npc20)
    if (m) (groups[m[1].toLowerCase()] ||= []).push(o);
  });
  return Object.values(groups).map((meshes) => {
    const parts = meshes.map((m) => {
      const g = m.geometry.clone(); toFloat(g, 'position'); toFloat(g, 'normal');
      g.applyMatrix4(m.matrixWorld);
      return { name: m.name, geo: g, mat: m.material };
    });
    const box = new THREE.Box3();
    parts.forEach((p) => { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); });
    const K = box.max.y - box.min.y > 10 ? 0.01 : 1;        // centimetres or metres -> metres
    parts.forEach((p) => { p.geo.scale(K, K, K); });
    box.min.multiplyScalar(K); box.max.multiplyScalar(K);
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    parts.forEach((p) => p.geo.translate(-cx, -box.min.y, -cz));
    const body = parts.find((p) => /body/i.test(p.name)) || parts.reduce((a, b) => (a.geo.attributes.position.count > b.geo.attributes.position.count ? a : b));
    const pivots = skinBody(body.geo);
    return { body, others: parts.filter((p) => p !== body), pivots };
  });
}
function makeCitizen(proto) {
  const g = new THREE.Group();
  const mesh = new THREE.SkinnedMesh(proto.body.geo, proto.body.mat);
  const root = new THREE.Bone(), legL = new THREE.Bone(), legR = new THREE.Bone(), armL = new THREE.Bone(), armR = new THREE.Bone();
  const shinL = new THREE.Bone(), shinR = new THREE.Bone();
  const P = proto.pivots;
  legL.position.set(P.hipX, P.hipY, 0); legR.position.set(-P.hipX, P.hipY, 0);
  shinL.position.set(0, -(P.hipY - P.kneeY), 0); shinR.position.set(0, -(P.hipY - P.kneeY), 0);
  legL.add(shinL); legR.add(shinR);
  armL.position.set(P.shX, P.shY, 0); armR.position.set(-P.shX, P.shY, 0);
  root.add(legL, legR, armL, armR); mesh.add(root);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([root, legL, legR, armL, armR, shinL, shinR]));
  mesh.castShadow = true; mesh.frustumCulled = false;
  g.add(mesh);
  proto.others.forEach((o) => { const m = new THREE.Mesh(o.geo, o.mat); m.castShadow = true; m.frustumCulled = false; g.add(m); });
  const limbs = { legL, legR, armL, armR, shinL, shinR, lower: P.lower, hipY: P.hipY };
  limbs.bindQ = { legL: legL.quaternion.clone(), legR: legR.quaternion.clone(), armL: armL.quaternion.clone(), armR: armR.quaternion.clone(), shinL: shinL.quaternion.clone(), shinR: shinR.quaternion.clone() };
  limbs.armL.rotation.z = -P.lower; limbs.armR.rotation.z = P.lower;   // arms down even when standing
  return { group: g, limbs };
}

/* ---------------- procedural cars ---------------- */
const CAR_COLORS = [0xd7263d, 0x1b998b, 0xf46036, 0x2e294e, 0xe5c185, 0x3a86ff, 0xeeeeee];
function buildCar(color) {
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.35 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1a2330, metalness: 0.9, roughness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.8 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 4.3), paint); body.position.y = 0.65;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2.2), glass); cabin.position.set(0, 1.2, -0.2);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.08, 1.9), paint); roof.position.set(0, 1.5, -0.2);
  car.add(body, cabin, roof);
  const wg = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14); wg.rotateZ(Math.PI / 2);
  car.wheels = [];
  [[-0.95, 1.4], [0.95, 1.4], [-0.95, -1.4], [0.95, -1.4]].forEach(([x, z]) => {
    const w = new THREE.Mesh(wg, dark); w.position.set(x, 0.36, z); car.add(w); car.wheels.push(w);
  });
  const hl = new THREE.MeshBasicMaterial({ color: 0xfff6cc }), tl = new THREE.MeshBasicMaterial({ color: 0xff2222 });
  [[-0.65, 1], [0.65, 1]].forEach(([x]) => { const l = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.18, 0.05), hl); l.position.set(x, 0.72, 2.16); car.add(l); });
  [[-0.65], [0.65]].forEach(([x]) => { const l = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.18, 0.05), tl); l.position.set(x, 0.72, -2.16); car.add(l); });
  car.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  car.userData = { speed: 0, steer: 0, halfLen: 2.2, driver: null, hp: CAR_HP, maxHp: CAR_HP, destroyed: false };
  return car;
}

/* --- your car models (cars/car1..car10.glb): paint colour is applied per car --- */
const CAR_FILES = Array.from({ length: 10 }, (_, i) => `/models/cars/car${i + 1}.glb`);
const CAR_HP = 10;                          // pistol bullets needed to blow up a car
function makeCar(gltfs, i) {
  const model = gltfs[i % gltfs.length].scene.clone(true);
  const color = new THREE.Color(CAR_COLORS[i % CAR_COLORS.length]);
  const car = new THREE.Group(); car.add(model);
  const cache = new Map();
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    let m = cache.get(o.material);
    if (!m) {
      m = o.material.clone(); m.flatShading = true;
      if (o.material.name === 'paint') m.color.copy(color);
      if (o.material.name === 'glass') m.depthWrite = false;
      m.needsUpdate = true; cache.set(o.material, m);
    }
    o.material = m;
  });
  const box = new THREE.Box3().setFromObject(model);
  car.wheels = [];
  car.userData = { speed: 0, steer: 0, halfLen: (box.max.z - box.min.z) / 2, driver: null, hp: CAR_HP, maxHp: CAR_HP, destroyed: false };
  return car;
}

/* ---------------- motorbikes ---------------- */
function makeBike(def, b) {
  const car = new THREE.Group(), lean = new THREE.Group();
  lean.add(b.model); car.add(lean);
  car.wheels = [];
  car.userData = { speed: 0, steer: 0, halfLen: b.halfLen, halfW: 0.3, radius: 0.42, driver: null, hp: 6, maxHp: 6, destroyed: false,
    bike: true, def, leanGroup: lean, lean: 0, bikeWheels: b.wheels, maxSpeed: def.maxSpeed, accel: def.accel, turn: def.turn };
  car.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return car;
}
function updateBikeVisual(car, dt) {            // lean into the turn; the rider is a child of the lean group, so he leans too
  const u = car.userData, g = u.leanGroup;
  const target = car === state.inCar ? -THREE.MathUtils.clamp(u.steerIn || 0, -1, 1) * Math.min(1, Math.abs(u.speed) / 11) * 0.5 : 0;
  u.lean += (target - u.lean) * Math.min(1, dt * 6);
  g.rotation.z = u.lean;
}
const BIKE_CRASH_DAMAGE = 0.05;                // fraction of max health lost per bike hit
function bikeCrash(car, speed) {                // hitting an obstacle hurts the rider a little, but he stays on the bike
  const u = car.userData; if (u.crashCd > 0) return;
  u.crashCd = 0.8;
  sfx.at('crash', car.position, 1);
  damagePlayer(state.maxHealth * BIKE_CRASH_DAMAGE);   // every bike hit costs the same small slice of health (5 %)
}

/* ---------------- game state ---------------- */
let streets = null;
let MAP_DX = 0;           // second copy of the map stands this far east (exactly one map width: no gap)
let MAP_BOX = null;       // outer bounds of both maps together
let MAP_SEAM = 0;         // x of the line where map 1 and map 2 meet
let policeGltf = null;          // police car model
let policeOfficerGltf = null;   // police officer character model
const state = {
  player: null, actors: [], cars: [], npcs: [], inCar: null, pull: null, camYaw: 0, camPitch: 0.35, camDist: 5.5, spawn: new THREE.Vector3(), swapIdx: 0,
  health: 100, maxHealth: 100, hurt: 0, hitCd: 0, dead: 0,          // health
  vy: 0, grounded: true,                                            // jumping
  weapon: 'fist', cool: 0, aimHold: 0,                              // fighting
};
const copState = { wanted: 0, timer: 0, cops: [], officers: [], spawnT: 0 };
const bikes = [];
let citizenProtos = [];
let benches = [];         // waiting benches for the seated crowd (old fallback crowd)
let crowdProtos = [];     // v26: sitting / talking people cut from crowd.glb
let walkMeshes = [];      // sidewalk / curb / street meshes, tagged with userData.surf
let crosswalks = [];      // zebra crossings found in the city geometry
const fx = [];        // short lived visuals: tracers, muzzle flash, explosion
const bombs = [];     // bombs in the air

/* ---------------- police ---------------- */
function makePoliceCar(gltf) {
  const car = new THREE.Group();
  const model = gltf.scene.clone(true);
  car.add(model);
  const box = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(4.9 / (box.max.z - box.min.z));   // real car length
  model.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(model);
  const c = b.getCenter(new THREE.Vector3());
  model.position.x -= c.x; model.position.z -= c.z; model.position.y -= b.min.y;
  const h = b.max.y - b.min.y;
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.frustumCulled = true;
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      o.material = Array.isArray(o.material) ? mats.map((m) => m.clone()) : mats[0].clone();
    }
  });
  // flashing light bar
  const mk = (x, color) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.11, 0.2), new THREE.MeshBasicMaterial({ color }));
    m.position.set(x, h + 0.05, 0.05);
    m.visible = false;
    car.add(m);
    return m;
  };
  const red = mk(0.23, 0xff2222), blue = mk(-0.23, 0x2255ff);
  car.wheels = [];
  // officer: an officer is sitting at the wheel.  stolen: you took it.
  car.userData = { speed: 0, steer: 0, halfLen: 2.45, driver: null, police: true, ai: false, officer: true, stolen: false, lights: [red, blue], hp: CAR_HP, maxHp: CAR_HP, destroyed: false };
  return car;
}

function placeCopOnStreet(car, target, rMin, rMax) {
  if (!roadParkSpot(car, target, rMin, rMax, undefined, false, true)) return false;
  car.userData.speed = 0; car.userData.stuck = 0; car.userData.reverse = 0;
  return true;
}

const chaseCars = () => copState.cops.filter((c) => c.userData.officer && !c.userData.stolen).length;
// more stars = more patrol cars and more officers
const maxCopCars = () => Math.min(12, 2 + copState.wanted * 2);
const targetChaseCars = () => Math.min(9, copState.wanted + 1);

function spawnCop() {
  if (!policeGltf || copState.cops.length >= maxCopCars() || chaseCars() >= targetChaseCars()) return;
  const car = makePoliceCar(policeGltf);
  const target = (state.inCar || state.player.root).position;
  const rMin = Math.max(32, 46 - copState.wanted * 2), rMax = Math.max(60, 86 - copState.wanted * 3);
  if (!placeCopOnStreet(car, target, rMin, rMax)) return;
  car.userData.ai = true;
  scene.add(car);
  state.cars.push(car);
  copState.cops.push(car);
}

// extra officers on foot near the player, used by higher wanted levels
function spawnOfficerNear(rMin, rMax) {
  if (!policeOfficerGltf) return false;
  const target = (state.inCar || state.player.root).position;
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = target.x + Math.cos(a) * r, z = target.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - target.y) > 4) continue;
    if (surfaceAt(x, y, z) !== 'side' || streets.clearance(x, y, z, 4) < 1.2) continue;
    const gy = groundAt(x, y + 2, z, 8);
    const actor = makeCop(); if (!actor) return false;
    actor.root.position.set(x, gy !== null ? gy : y, z);
    actor.root.rotation.y = Math.atan2(target.x - x, target.z - z);
    scene.add(actor.root);
    copState.officers.push({ actor, car: null, hp: 3, cool: 0.7 + Math.random() * 0.5, dead: 0 });
    return true;
  }
  return false;
}

function removeCops() {
  copState.cops.forEach((c) => {
    if (c === state.inCar) return;
    scene.remove(c);
    const i = state.cars.indexOf(c); if (i >= 0) state.cars.splice(i, 1);
  });
  copState.cops.length = 0;
  copState.officers.forEach((o) => scene.remove(o.actor.root));
  copState.officers.length = 0;
}

function addWanted(n = 1) {
  const before = copState.wanted;
  copState.wanted = Math.min(5, copState.wanted + n);
  copState.timer = 25 + copState.wanted * 5;
  if (copState.wanted > before) {
    sfx.play('wanted');
    showBanner('WANTED', '#ff5252');
    reinforce(before);
  }
}

function reinforce() {
  if (!copState.wanted) return;
  // more patrol cars with every star
  const wantCars = Math.min(targetChaseCars(), copState.wanted + 1);
  for (let i = 0; i < 10 && chaseCars() < wantCars; i++) spawnCop();
  // more officers on foot too
  const wantFoot = Math.min(8, copState.wanted + 1);
  const aliveFoot = () => copState.officers.filter((o) => !o.dead).length;
  for (let i = 0; i < 10 && aliveFoot() < wantFoot; i++) if (!spawnOfficerNear(22, 40)) break;
}

/* --- police officers on foot: the new model from models/police.glb --- */
function makeCop() {
  if (!policeOfficerGltf) return null;
  const a = rigOfficer(policeOfficerGltf);
  a.gun = makePistol(); a.gun.visible = true; a.root.add(a.gun);
  a.aim = true;
  return a;
}

// An officer steps out of the car.  ejected = you grabbed the car and pulled him out.
function officerExit(car, ejected = false) {
  const u = car.userData; if (!u.officer) return;
  u.officer = false; u.ai = false;
  const a = makeCop(); if (!a) return;
  const yaw = car.rotation.y;
  let side = new THREE.Vector3(-1.9, 0, 0.4).applyAxisAngle(_UP, yaw);
  if (blocked(car.position.x, car.position.y + 0.9, car.position.z, side.x, side.z, 2.0)) side = new THREE.Vector3(1.9, 0, 0.4).applyAxisAngle(_UP, yaw);
  const p = a.root.position;
  p.copy(car.position).add(side);
  const gy = groundAt(p.x, car.position.y + 2, p.z, 8); if (gy !== null) p.y = gy;
  const t = (state.inCar || state.player.root).position;
  a.root.rotation.y = Math.atan2(t.x - p.x, t.z - p.z);
  scene.add(a.root);
  sfx.at('doorOpen', car.position); sfx.at('radio', car.position, 0.8);
  const o = { actor: a, car, hp: 3, cool: ejected ? 1.4 : 0.5 + Math.random() * 0.4, dead: 0 };
  if (ejected) knockDown(a, side.x / 1.9, side.z / 1.9, 3, 1.2);   // you yank him out of the seat
  copState.officers.push(o);
}

function hurtOfficer(o, dmg, dx, dz, power, knockdown = true) {
  if (o.dead) return;
  o.hp = Math.max(0, o.hp - dmg);
  if (o.hp <= 0) { sfx.at('scream', o.actor.root.position, 0.9, 0.85); sfx.at('splat', o.actor.root.position, 0.8); o.dead = dispatchAmbulance(o, 'officer', o.actor.root.position.x, o.actor.root.position.z) ? 1e9 : 6; o.actor.down = 1e9; o.actor.kvx = dx * power; o.actor.kvz = dz * power; addBlood(o.actor.root.position.x, o.actor.root.position.z, o.actor.root.position.y); addWanted(1); }
  else if (knockdown) knockDown(o.actor, dx, dz, power, 1.8);
  else sfx.at('oof', o.actor.root.position, 0.9);
}

function officerShoot(o, target, dist) {
  const a = o.actor;
  o.cool = 0.9 + Math.random() * 0.8;
  copState.timer = Math.max(copState.timer, 15);             // while they are shooting, the wanted level stays
  a.raise = 0.9; a.recoil = 1; a.animate(0, 0);                       // raise the arm before the shot starts
  a.root.updateMatrixWorld(true); a.gun.updateWorldMatrix(true, false);
  const from = a.gun.localToWorld(new THREE.Vector3(0, 0.1, 0.3));
  const to = new THREE.Vector3(target.x, target.y + (state.inCar ? 0.9 : 1.1), target.z);
  const chance = state.inCar ? 0.3 : THREE.MathUtils.clamp(0.62 - dist * 0.022, 0.18, 0.55);
  const hit = Math.random() < chance;
  if (!hit) to.add(new THREE.Vector3((Math.random() - 0.5) * 2.4, (Math.random() - 0.3) * 1.2, (Math.random() - 0.5) * 2.4));
  addTracer(from, to, 0xff7a66);
  muzzleFlash(from);
  sfx.at('copShot', from, 0.9);
  if (hit) damagePlayer(state.inCar ? 4 : 6);
}

function updateOfficers(dt) {
  const list = copState.officers;
  const tgt = (state.inCar || state.player.root).position;
  let arrester = null, ad = Infinity;                          // the nearest officer closes in to arrest you instead of keeping his distance
  if (copState.wanted > 0 && state.dead <= 0) for (const o of list) {
    if (!o || o.dead > 0 || o.actor.down > 0) continue;
    const dd = Math.hypot(tgt.x - o.actor.root.position.x, tgt.z - o.actor.root.position.z);
    if (dd < ad) { ad = dd; arrester = o; }
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const o = list[i]; if (!o) continue;
    const isA = o === arrester;                       // the list is emptied if the player dies mid-loop
    const a = o.actor, r = a.root;
    const down = updateDown(a, dt);
    if (o.dead > 0) {
      o.dead -= dt;
      if (o.dead <= 0) { scene.remove(r); list.splice(i, 1); }
      a.animate(dt, 0);
      continue;
    }
    const dx = tgt.x - r.position.x, dz = tgt.z - r.position.z, d = Math.hypot(dx, dz) || 0.001;
    let sp = 0;
    if (d > 75) { scene.remove(r); list.splice(i, 1); continue; }
    if (!down) {
      let yawErr = Math.atan2(dx, dz) - r.rotation.y; yawErr = Math.atan2(Math.sin(yawErr), Math.cos(yawErr));
      r.rotation.y += yawErr * Math.min(1, dt * 8);
      const los = !blocked(r.position.x, r.position.y + 1.3, r.position.z, dx, dz, d);
      if (!los || d > 13 || (isA && d > 1.4)) {                  // run up to the player
        sp = 3.6;
        const vx = (dx / d) * sp * dt, vz = (dz / d) * sp * dt;
        if (!blocked(r.position.x, r.position.y + 0.9, r.position.z, vx, vz, 0.8)) { r.position.x += vx; r.position.z += vz; }
        else {                                                   // wall in the way: slide along it
          if (!blocked(r.position.x, r.position.y + 0.9, r.position.z, vx, 0, 0.8)) r.position.x += vx;
          else if (!blocked(r.position.x, r.position.y + 0.9, r.position.z, 0, vz, 0.8)) r.position.z += vz;
        }
      } else if (d < 4.5 && !isA) {                              // too close: step back
        sp = 1.6;
        const vx = -(dx / d) * sp * dt, vz = -(dz / d) * sp * dt;
        if (!blocked(r.position.x, r.position.y + 0.9, r.position.z, vx, vz, 0.8)) { r.position.x += vx; r.position.z += vz; }
      }
      o.cool -= dt;
      if (los && d < 24 && o.cool <= 0 && state.dead <= 0 && Math.abs(yawErr) < 0.5 && !(isA && d < 7)) officerShoot(o, tgt, d);
    }
    const hit = pushPersonOutOfCars(r.position, 0.35);           // run over by a car
    if (hit.speed > 3.5 && !down) {
      hurtOfficer(o, hit.speed > 9 ? 3 : 1, hit.dx, hit.dz, Math.min(hit.speed * 0.6, 8));
      if (hit.car) hit.car.userData.speed *= 0.85;
    }
    for (let j = i + 1; j < list.length; j++) if (list[j]) separatePeople(list[j].actor.root.position, r.position, 0.4, 0.4, 0.5);
    const gy = groundAt(r.position.x, r.position.y + 0.8, r.position.z, 20);
    if (gy !== null) r.position.y = THREE.MathUtils.lerp(r.position.y, gy, Math.min(1, dt * 10));
    a.animate(dt, sp * 2);
  }
}

// You grab a police car: the officer inside is pulled out, and every cop wants you.
function stealPoliceCar(car) {
  const u = car.userData;
  u.stolen = true;
  const k = copState.cops.indexOf(car); if (k >= 0) copState.cops.splice(k, 1);
  if (u.officer) officerExit(car, true);
  copState.timer = Math.max(copState.timer, 35);
  if (copState.wanted < 2) addWanted(2 - copState.wanted);
  showBanner('POLICE CAR STOLEN', '#ff5252');
}

function updateSirens() {
  const t = Math.sin(performance.now() / 110);
  for (const c of state.cars) {
    const u = c.userData; if (!u.police) continue;
    const on = (u.ai && u.officer) || (u.stolen && c === state.inCar);
    u.lights[0].visible = on && t > 0;
    u.lights[1].visible = on && t <= 0;
  }
}

function updatePolice(dt) {
  copState.spawnT -= dt;
  const pp = (state.inCar || state.player.root).position;
  for (const cop of copState.cops) {
    const u = cop.userData;
    if (!u.officer) { stepCar(cop, 0, 0, true, dt); continue; }      // empty car: its officer is out there shooting
    const d = cop.position.distanceTo(pp);
    // too far away or wedged against a wall: bring it back onto a street near you
    if (d > 60) { if (placeCopOnStreet(cop, pp, 25, 40)) continue; }
    const dxp = pp.x - cop.position.x, dzp = pp.z - cop.position.z;
    let dy = Math.atan2(dxp, dzp) - cop.rotation.y;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    // close enough, you are on foot or slow, and nothing in the way: stop and get out
    const slow = state.inCar ? Math.abs(state.inCar.userData.speed) < 5 : true;
    const los = !blocked(cop.position.x, cop.position.y + 0.9, cop.position.z, dxp, dzp, d);
    if (d < 16 && slow && los && state.dead <= 0) {
      stepCar(cop, 0, 0, true, dt);
      u.exitT = (u.exitT || 0) + dt;
      if (u.exitT > 0.6) officerExit(cop);
      continue;
    }
    u.exitT = 0;
    const steer = THREE.MathUtils.clamp(dy * 2.2, -1, 1);
    const from = cop.position.clone();
    const peopleAhead = obstacleAhead(cop);                 // never drive through pedestrians
    if (u.reverse > 0) { u.reverse -= dt; stepCar(cop, -0.8, u.aiTurn, false, dt); }
    else stepCar(cop, peopleAhead ? 0 : (d < 6 ? 0.1 : 1), steer, peopleAhead || d < 4, dt);
    if (u.speed > 19) u.speed = 19;
    u.stuck = cop.position.distanceToSquared(from) < 0.0004 ? (u.stuck || 0) + dt : 0;
    if (u.stuck > 1.2) { u.stuck = 0; u.reverse = 1.1; u.aiTurn = (Math.random() < 0.5 ? -1 : 1) * 1.4; }
  }
  if (copState.wanted > 0) {
    // keep reinforcements coming while you are wanted; higher stars bring them faster and in bigger numbers
    if (copState.spawnT <= 0) {
      copState.spawnT = Math.max(2.5, 8 - copState.wanted);
      if (chaseCars() < Math.min(targetChaseCars(), copState.wanted + 1)) spawnCop();
      const foot = copState.officers.filter((o) => !o.dead).length;
      if (foot < Math.min(8, copState.wanted + 1)) spawnOfficerNear(24, 42);
    }
    copState.timer -= dt;
    if (copState.timer <= 0) {
      copState.wanted--; copState.timer = 25;
      if (!copState.wanted) removeCops();
    }
  }
}

let bannerTimer = 0;
function showBanner(text, color = '#fff') {
  const el = $('banner');
  el.textContent = text; el.style.color = color; el.style.opacity = 1;
  bannerTimer = 2.2;
}
function toast(t) {                           // small message near the bottom of the screen (same look as mission notes)
  setTimeout(() => {
    document.getElementById('note')?.remove();
    const el = document.createElement('div'); el.id = 'note'; el.textContent = t;
    el.style.cssText = 'position:fixed;left:50%;top:62%;width:max-content;max-width:80%;transform:translateX(-50%);background:#000c;padding:10px 18px;border-radius:12px';
    document.body.append(el); setTimeout(() => el.remove(), 4500);
  }, 0);
}
const keys = {};
const stick = { x: 0, y: 0 };
let runBtn = false, actBtn = false;

/* The flat Street_Assets.001 layer is a set of separate patch quads lying on the road and the pavement.
   Only the drain grates are useful: they live in the atlas tile u 0..0.13, v 0.75..0.88. Drop every other
   quad (the scattered concrete patches) so the road is clean. */
function keepDrainGrates(g) {
  const uv = g.attributes.uv, idx = g.index;
  if (!uv || !idx) return;
  const keep = [];
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
    const u = (uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3, v = (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3;
    if (u < 0.13 && v > 0.75 && v < 0.88) keep.push(a, b, c);
  }
  g.setIndex(keep);
  g.computeBoundingBox(); g.computeBoundingSphere();
}

/* ---------------- blood: a stain left on the ground where a person dies ---------------- */
let bloodTex = null;
const bloodStains = [];
function makeBloodTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  let seed = 20261217;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const blob = (cx, cy, r, color) => {
    g.fillStyle = color; g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  };
  // outer splashes and droplets
  for (let i = 0; i < 22; i++) {
    const a = rnd() * Math.PI * 2, d = 48 + rnd() * 62, r = (i < 12 ? 6 + rnd() * 14 : 2.5 + rnd() * 5);
    blob(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, r, i % 3 ? 'rgba(86,3,5,0.92)' : 'rgba(106,6,7,0.9)');
  }
  // main pool
  for (let i = 0; i < 12; i++) {
    const a = rnd() * Math.PI * 2, d = rnd() * 34, r = 26 + rnd() * 26;
    blob(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, r, 'rgba(92,3,5,0.95)');
  }
  blob(128, 128, 58, 'rgba(70,2,4,0.95)');
  const grad = g.createRadialGradient(120, 120, 4, 128, 128, 46);
  grad.addColorStop(0, 'rgba(124,8,10,0.7)'); grad.addColorStop(0.6, 'rgba(92,3,5,0.32)'); grad.addColorStop(1, 'rgba(70,2,4,0)');
  g.fillStyle = grad; g.beginPath(); g.arc(128, 128, 46, 0, Math.PI * 2); g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function addBlood(x, z, y) {
  if (!bloodTex) bloodTex = makeBloodTexture();
  const gy = groundAt(x, y + 2.5, z, 12);
  const baseY = gy !== null ? gy : y;
  const size = 1.25 + Math.random() * 0.55;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: bloodTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -30 }));
  m.rotation.x = -Math.PI / 2; m.rotation.z = Math.random() * Math.PI * 2;
  m.position.set(x, baseY + 0.03, z); m.renderOrder = 2;
  m.userData.life = 5; m.userData.fade = 1;      // stays 4 s, fades out over the last second: gone after 5 s
  scene.add(m); bloodStains.push(m);
  if (bloodStains.length > 70) { const old = bloodStains.shift(); scene.remove(old); old.geometry.dispose(); old.material.dispose(); }
}
function updateBlood(dt) {
  for (let i = bloodStains.length - 1; i >= 0; i--) {
    const m = bloodStains[i];
    m.userData.life -= dt;
    if (m.userData.life <= 0) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); bloodStains.splice(i, 1); }
    else if (m.userData.life < m.userData.fade) m.material.opacity = m.userData.life / m.userData.fade;
  }
}

/* ---------------- boot ---------------- */
(async function boot() {
  setLoadText('Loading city…');
  // v30: every file starts downloading at the same time. Before, the cars waited first and the four big bike
  // files waited until the whole city was built; together that added many seconds to the loading screen.
  const bikeFiles = BIKE_DEFS.map((d) => loadGLB(d.file, 'Loading bikes…').catch((e) => { console.warn('bike failed', d.id, e); return null; }));
  const carsP = Promise.all(CAR_FILES.map((f) => loadGLB(f, 'Loading cars…').catch(() => null))).then((a) => a.filter(Boolean));
  const [carGltfs, city, man, sheruGltf, citizens, policeModel, policeCarModel, hospitalGltf, stationGltf, ambulanceModel, animRun, sheruWalkGltf, sheruRunGltf, crowdGltf, femaleRunGltf, femaleWalkGltf] = await Promise.all([
    carsP,
    loadGLB('/models/city.glb', 'Loading city…'),
    loadGLB('/models/man.glb', 'Loading characters…'),
    loadGLB(STATIC_CHARS.sheru.file, 'Loading Sheru Bhai…'),
    loadGLB('/models/npcs.glb', 'Loading citizens…'),
    loadGLB('/models/police.glb', 'Loading police…').catch(() => null),
    loadGLB('/models/police_car.glb', 'Loading police cars…').catch(() => null),
    loadGLB('/models/hospital.glb', 'Loading hospital…').catch(() => null),
    loadGLB('/models/police_station.glb', 'Loading police station…').catch(() => null),
    loadGLB('/models/volkswagen_lt_ambulance.glb', 'Loading ambulance…').catch(() => null),
    loadGLB('/models/anim-run.glb', 'Loading run animation…').catch(() => null),
    loadGLB('/models/sheru-walk.glb', 'Loading Sheru Bhai walk animation…').catch(() => null),
    loadGLB('/models/sheru-run.glb', 'Loading Sheru Bhai run animation…').catch(() => null),
    loadGLB('/models/crowd.glb', 'Loading crowd…').catch(() => null),
    loadGLB('/models/female-run.glb', 'Loading female run animation…').catch(() => null),     // v27: skinned female + her own run clip
    loadGLB('/models/female-walk.glb', 'Loading female walk animation…').catch(() => null),   // v27: her walk clip
  ]);
  // v27: the female has her own clips: femaleRun = "Running" from female-run.glb, femaleWalk = "Walking_Woman" from female-walk.glb
  setLoadText('Building the city…'); await nextPaint();
  buildAnimLibrary({ run: animRun, sheruWalk: sheruWalkGltf, sheruRun: sheruRunGltf,
    femaleRun: { gltf: femaleRunGltf, clip: 'Running' }, femaleWalk: { gltf: femaleWalkGltf, clip: 'Walking_Woman' } });
  console.log('character animation clips:', Object.keys(ANIM).join(', '));
  policeOfficerGltf = policeModel;       // officer character
  policeGltf = policeCarModel;           // patrol car
  ambulanceGltf = ambulanceModel;        // hospital ambulance

  // --- map ---
  scene.add(city.scene);
  city.scene.updateMatrixWorld(true);
  /* Several flat layers in the city file sit at the EXACT same height as the road: the plain
     white base plane, the green lane strips (PaletteMaterial001), the crosswalk paint, the
     manhole patches and the stain decals. Coplanar faces fight for the depth buffer, so the
     road blinks and tears while you move. Give EVERY layer its own height (a few millimetres
     apart, in stacking order) plus its own depth offset, so no two layers ever tie. */
  /* ROOT CAUSE of the blinking: the city file stores every vertex as a 16-bit integer (2.5 mm steps) and the
     old fix moved layers by 4-20 mm, which got rounded back onto the SAME step (two stain layers even landed on
     one height). So first turn all positions into exact floats, then give each flat layer its own height.
     Flat decals (paint, stains, grates) also stop writing depth, so they can never fight each other. */
  const FLAT_FIX = [   // [material name, height (m), polygonOffset factor, units, renderOrder, soft decal?]
    [/^PaletteMaterial002$/, -0.040, 0, 0, 0, false],      // plain white base: sink it well under the road
    [/^PaletteMaterial001$/, 0.006, -2, -4, 0, false],     // dark green strips
    [/lanes_secondary_color/, 0.012, -4, -8, 1, true],     // zebra stripes
    [/^Street_Assets\.001$/, 0.018, -6, -12, 2, true],    // manholes / drain grates
    [/DecalsStain0094/, 0.024, -8, -16, 3, true],
    [/DecalsStain0057/, 0.028, -9, -18, 4, true],
    [/DecalsStain0047/, 0.032, -10, -20, 5, true],
  ];
  // cut-out textures (the alpha is only ever 0 or 1): draw them as solid cut-outs, not as sorted transparency.
  // Sorted transparency inside one big mesh is what made shop fronts, scaffolds and leaves pop in and out.
  const CUTOUT = /^(Material|US_Doors_1|FoliageTrees\.00[12]|Street_Assets)$/;
  const FACADE_FRONT = /^(Material|US_Doors_1|PaletteMaterial004)$/;       // sit exactly on the wall: pull them forward
  const _ws = new THREE.Vector3();
  let laneMesh = null;
  city.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.receiveShadow = true;
    worldMeshes.push(o);
    toFloat(o.geometry, 'position');                       // exact positions: layer heights are no longer rounded away
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (!clearLot(o, (mats[0] && mats[0].name) || '')) { worldMeshes.pop(); o.visible = false; return; }   // whole mesh was inside the lot
    // sharp textures at a distance stop road lines from shimmering as you move
    mats.forEach((m) => {
      if (!m) return;
      ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap'].forEach((k) => {
        if (m[k]) m[k].anisotropy = MAX_ANISO;
        if (m[k]) m[k].needsUpdate = true;
      });
      if (CUTOUT.test(m.name)) {
        m.transparent = false; m.alphaTest = 0.5; m.depthWrite = true; m.alphaToCoverage = true;
      }
      if (m.transmission > 0) {                          // glass panes: the see-through pass flickered; use plain tinted glass
        m.transmission = 0; m.transparent = true; m.opacity = 0.35; m.depthWrite = false;
      }
      if (FACADE_FRONT.test(m.name)) { m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -4; }
      m.needsUpdate = true;
    });
    const matName = (mats[0] && mats[0].name) || '';
    if (/side ?walks|Curb/.test(matName)) { o.userData.surf = 'side'; walkMeshes.push(o); }
    else if (/^CityGen_Streets$/.test(matName)) { o.userData.surf = 'road'; walkMeshes.push(o); }
    if (/lanes_secondary_color/.test(matName)) laneMesh = o;
    const fix = FLAT_FIX.find(([re]) => re.test(matName));
    if (fix) {
      o.getWorldScale(_ws);
      o.geometry.translate(0, fix[1] / (_ws.y || 1), 0);   // height is in model units, not metres
      mats.forEach((m) => {
        if (!m) return;
        if (fix[2]) { m.polygonOffset = true; m.polygonOffsetFactor = fix[2]; m.polygonOffsetUnits = fix[3]; }
        if (fix[5]) { m.depthWrite = false; m.transparent = true; }
        m.needsUpdate = true;
      });
      o.renderOrder = fix[4];
    }
    if (/^Street_Assets\.001$/.test(matName)) keepDrainGrates(o.geometry);   // keep the drain grates, drop the road patches
    o.geometry.computeBoundsTree();
  });
  city.scene.updateMatrixWorld(true);
  // In this map the building parts are named Plane165*, the street/ground parts Plane / Plane_N
  let buildings = worldMeshes.filter((m) => /^Plane165/.test(m.name));
  let ground = worldMeshes.filter((m) => !buildings.includes(m));
  console.log('city meshes:', worldMeshes.map((m) => m.name), 'ground:', ground.length, 'buildings:', buildings.length);
  if (!ground.length || !buildings.length) { ground = [...worldMeshes]; buildings = []; }
  // only buildings and props cast shadows: a flat road casting onto itself = dark blocky patches
  ground.forEach((m) => { m.castShadow = false; });
  buildings.forEach((m) => { m.castShadow = true; });
  /* Only the flat road layers can hold a car or a person. Awnings, scaffolds,
     benches and trees live in the same ground mesh, so a downward ray used to
     land a car on top of them and it looked like it stood in the wall. */
  const flatGround = ground.filter((m) => {
    m.geometry.computeBoundingBox();
    const bb = m.geometry.boundingBox;
    m.getWorldScale(_ws);
    return (bb.max.y - bb.min.y) * _ws.y < 0.5;
  });
  console.log('flat street layers:', flatGround.length, 'of', ground.length);

  /* ---- v21: second copy of the whole map, joined to the east side of the first one.
     The copy stands exactly one map width to the east, so the east edge of map 1 touches the
     west edge of map 2: there is no gap between them.  It shares the same geometry (no extra memory). */
  const cityBox = new THREE.Box3().setFromObject(city.scene);
  MAP_DX = cityBox.max.x - cityBox.min.x;
  MAP_BOX = { x0: cityBox.min.x, x1: cityBox.max.x + MAP_DX, z0: cityBox.min.z, z1: cityBox.max.z };
  MAP_SEAM = cityBox.max.x;
  // the start spot is searched on the first map only, so it stays exactly where it was before
  let spawn = (flatGround.length ? makeStreetTools(flatGround, buildings) : streets).findSpawn();
  for (const m of flatGround) m.userData.flat = true;
  for (const m of buildings) m.userData.bldg = true;
  const city2 = city.scene.clone(true);
  city2.position.x += MAP_DX;
  scene.add(city2); city2.updateMatrixWorld(true);
  const flat2 = [], build2 = [];
  city2.traverse((o) => {
    if (!o.isMesh || !o.visible) return;          // hidden meshes (cut out of the lot) stay hidden and solid-free
    worldMeshes.push(o);
    if (o.userData.surf) walkMeshes.push(o);
    if (o.userData.flat) flat2.push(o);
    if (o.userData.bldg) build2.push(o);
    if (!o.geometry.boundsTree) o.geometry.computeBoundsTree();
  });
  flatGround.push(...flat2);
  buildings = buildings.concat(build2);
  console.log('second map:', flat2.length, 'street layers,', build2.length, 'buildings, offset', MAP_DX.toFixed(2));

  /* ---- v21: invisible fence around both maps.  The blue area outside the map is empty space:
     no person and no vehicle can walk or drive into it. ---- */
  const fenceMat = new THREE.MeshBasicMaterial({ visible: false });
  const addFence = (cx, cz, sx, sz) => {
    const w = new THREE.Mesh(new THREE.BoxGeometry(sx, 60, sz), fenceMat);
    w.position.set(cx, 20, cz); w.updateMatrixWorld(true); w.geometry.computeBoundsTree();
    worldMeshes.push(w); scene.add(w);
  };
  const FN = 0.4, FT = 0.4;                     // inset from the map edge, fence thickness
  addFence(MAP_BOX.x0 + FN, (MAP_BOX.z0 + MAP_BOX.z1) / 2, FT, MAP_BOX.z1 - MAP_BOX.z0);   // west edge
  addFence(MAP_BOX.x1 - FN, (MAP_BOX.z0 + MAP_BOX.z1) / 2, FT, MAP_BOX.z1 - MAP_BOX.z0);   // east edge
  addFence((MAP_BOX.x0 + MAP_BOX.x1) / 2, MAP_BOX.z0 + FN, MAP_BOX.x1 - MAP_BOX.x0, FT);   // north edge
  addFence((MAP_BOX.x0 + MAP_BOX.x1) / 2, MAP_BOX.z1 - FN, MAP_BOX.x1 - MAP_BOX.x0, FT);   // south edge

  /* ---- v22: the two roads meet with a hair-thin crack at the seam (the sky showed through as a blue line).
     A black strip just under the road surface fills that crack, so the line is black. ---- */
  const seamStrip = new THREE.Mesh(new THREE.PlaneGeometry(0.6, MAP_BOX.z1 - MAP_BOX.z0 + 2), new THREE.MeshBasicMaterial({ color: 0x000000 }));
  seamStrip.rotation.x = -Math.PI / 2;
  seamStrip.position.set(MAP_SEAM, -0.018, (MAP_BOX.z0 + MAP_BOX.z1) / 2);
  scene.add(seamStrip);

  streets = makeStreetTools(flatGround.length ? flatGround : ground, buildings);
  camBlockers = buildings;                       // only walls push the driving camera in
  // the hospital and the police station stand on the cleared block, both facing the main avenue (east)
  const placeLandmarkRoot = (root, x, z) => {
    const y = streets.streetY(x, z);
    root.position.set(x, (y === null ? 0 : y) + 0.04, z);
    scene.add(root); root.updateMatrixWorld(true);
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true; o.frustumCulled = true;
      if (!o.geometry.boundsTree) o.geometry.computeBoundsTree();
      worldMeshes.push(o); buildings.push(o);
    });
  };
  const placeLandmark = (gltf, x, z) => { if (gltf) placeLandmarkRoot(gltf.scene, x, z); };
  placeLandmark(hospitalGltf, -17.5, -17);
  placeLandmark(stationGltf, -14, 15.8);
  // v21: the same hospital and police station stand on the same block in the second map
  if (hospitalGltf) placeLandmarkRoot(hospitalGltf.scene.clone(true), -17.5 + MAP_DX, -17);
  if (stationGltf) placeLandmarkRoot(stationGltf.scene.clone(true), -14 + MAP_DX, 15.8);

  // --- spawn point: an open street spot (already found on the first map above) ---
  if (!spawn) spawn = streets.findSpawn();
  if (!spawn) {
    for (const [x, z] of CFG.spawnCandidates) { const y = groundAt(x, 200, z, 400); if (y !== null) { spawn = new THREE.Vector3(x, y, z); break; } }
  }
  if (!spawn) spawn = new THREE.Vector3(0, 5, 0);
  state.spawn.copy(spawn);

  setLoadText('Getting the city ready…'); await nextPaint();
  // --- player characters (press C to swap) ---
  const manActor = rigMan(man);
  // v22: Sheru Bhai uses the new animated model (walk clip + run clip); the old static rig is only a fallback
  let sheruActor;
  if (sheruRunGltf && ANIM.sheruRun) {
    sheruActor = buildMixamoActor(sheruRunGltf.scene, 'girl', 'Sheru Bhai', 1.78, 'sheruRun');
    if (sheruActor.animRig && ANIM.sheruWalk) sheruActor.animRig.walkKey = 'sheruWalk';
    if (sheruActor.animRig && ANIM.sheruRun) sheruActor.animRig.runKey = 'sheruRun';
  } else sheruActor = rigStaticActor(sheruGltf, STATIC_CHARS.sheru);
  // v27: the Female is the skinned Meshy model (female-run.glb, same Mixamo skeleton as Sheru Bhai) with her own run and walk clips.
  //      The old static model (female.glb + hand-made rig) is only a fallback if the new files cannot load.
  let girlActor;
  if (femaleRunGltf && ANIM.femaleRun) {
    girlActor = buildMixamoActor(femaleRunGltf.scene, 'girl', STATIC_CHARS.female.name, STATIC_CHARS.female.height, 'femaleRun', { armGap: FEMALE_ARM_GAP });
    if (girlActor.animRig && ANIM.femaleWalk) girlActor.animRig.walkKey = 'femaleWalk';
    if (girlActor.animRig) girlActor.animRig.runKey = 'femaleRun';
  } else {
    const femaleGltf = await loadGLB(STATIC_CHARS.female.file, 'Loading characters…');
    girlActor = rigStaticActor(femaleGltf, STATIC_CHARS.female, 'sheruRun');
  }
  sheruActor.walkMul = 0.62; girlActor.walkMul = 0.62;      // v28: Sheru Bhai and the Female walk slower than the Man (about 2.0 m/s)
  state.actors = [manActor, sheruActor, girlActor];
  state.player = manActor;
  scene.add(manActor.root);
  manActor.root.position.copy(spawn);

  // --- citizens as pedestrians ---
  state.actors.forEach((a) => { a.gun = makePistol(); a.root.add(a.gun); });
  setWeapon('fist');

  citizenProtos = buildCitizenProtos(citizens);
  zebraMesh = laneMesh;
  buildRoadGrid();
  for (let iz = 0; iz < ROAD.h; iz++) for (let ix = 0; ix < ROAD.w; ix++) {      // the landmark lot is not a street (both maps)
    const x = ROAD.x0 + ix + 0.5, z = ROAD.z0 + iz + 0.5;
    if (((x > LOT.x0 - 1 && x < LOT.x1 + 0.5) || (x > LOT.x0 - 1 + MAP_DX && x < LOT.x1 + 0.5 + MAP_DX)) && z > LOT.z0 && z < LOT.z1) ROAD.d[iz * ROAD.w + ix] = 3;
  }
  if (laneMesh) { crosswalks = validateCrosswalks(buildCrosswalks(laneMesh)); }
  // v21: the second map has the same zebra crossings, shifted east by one map width
  for (const cw of crosswalks.slice()) crosswalks.push(cw.axis === 'z' ? { ...cw, lat: cw.lat + MAP_DX } : { ...cw, a0: cw.a0 + MAP_DX, a1: cw.a1 + MAP_DX });
  console.log('zebra crossings:', crosswalks.length);
  const spawn2 = spawn.clone(); spawn2.x += MAP_DX;      // v21: the same spot in the second map
  state.spawn2 = spawn2.clone();
  const makeCitizens = (center) => {
    const made = [];
    for (let i = 0; citizenProtos.length && i < CFG.citizenCount; i++) {
      const c = makeCitizen(citizenProtos[i % citizenProtos.length]);
      c.group.scale.setScalar(0.94 + Math.random() * 0.12);
      const a = new Actor('npc', c.group, 'Citizen'); a.limbs = c.limbs;
      setupProcAnim(a, new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), c.limbs.bindQ);
      placeOnSidewalk(a.root, center, 8, 55);
      a.heading = Math.random() * Math.PI * 2; a.speed = 1.2 + Math.random() * 0.8;
      a.mode = 'walk'; a.modeT = 0; a.timer = Math.random() * 3; a.crossCool = Math.random() * 6;
      scene.add(a.root); state.npcs.push(a); made.push(a);
    }
    return made;
  };
  // v26: the old citizens walk the sidewalks.  The sitting and talking people come from crowd.glb
  // (own glTF animation): sitters sit on chairs, talkers stand in groups on the pathways.
  // If crowd.glb is missing, fall back to the old bench crowd.
  crowdProtos = buildCrowdProtos(crowdGltf);
  const walkers1 = makeCitizens(spawn), walkers2 = makeCitizens(spawn2);
  if (crowdProtos.length) { makeCrowd(spawn); makeCrowd(spawn2); }
  else { arrangeCrowd(spawn, walkers1); arrangeCrowd(spawn2, walkers2); }

  // --- cars: some parked near you, some cruising (v21: the same set in both maps) ---
  const nParked = 6, nCars = CFG.trafficCount + 2 + nParked;       // 2 parked near you, moving traffic, and more parked cars along the kerbs
  const spawnCars = (center, colorBase) => {
    for (let i = 0, placed = 0; placed < nCars && i < nCars + 24; i++) {
      const c = carGltfs.length ? makeCar(carGltfs, colorBase + i) : buildCar(CAR_COLORS[(colorBase + i) % CAR_COLORS.length]);
      c.userData.ai = i >= 2 && i < CFG.trafficCount + 2; c.userData.aiTimer = 0; c.userData.aiTurn = 0;
      const near = i < 2, far = i >= CFG.trafficCount + 2;
      if (!placeCar(c, center, near ? 8 : far ? 12 : 14, near ? 14 : far ? 60 : 70)) continue;   // no free road spot: do not add it
      scene.add(c); state.cars.push(c); placed++;
    }
  };
  spawnCars(spawn, 0); spawnCars(spawn2, 3);

  // a police car is parked near the start so you can steal it right away (F) — one in each map
  if (policeGltf) for (const center of [spawn, spawn2]) for (let k = 0; k < 4; k++) {
    const pc = makePoliceCar(policeGltf);
    if (placeCar(pc, center, 9, 22)) { scene.add(pc); state.cars.push(pc); break; }
  }

  // the rest of the fleet is parked in front of the police station, noses to the avenue (entrance left clear)
  if (policeGltf) for (const dx of [0, MAP_DX]) for (const z of [4.5, 8, 11.5, 20.5, 24, 27.5]) {
    const pc = makePoliceCar(policeGltf), x = -2.6 + dx, y = streets.streetY(x, z);
    pc.position.set(x, y === null ? 0 : y, z);
    pc.rotation.y = Math.PI / 2;
    pc.userData.officer = false;        // empty, but still police property: taking one makes you wanted
    pc.userData.parked = true;
    scene.add(pc); state.cars.push(pc);
  }

  // --- ambulance: one van in the bay in front of the hospital, on call for every dead person ---
  if (ambulanceGltf) {
    const a = makeAmbulance(ambulanceGltf);
    const gy = streets.streetY(AMB_PARK.x, AMB_PARK.z);
    amb.parkY = gy === null ? 0.02 : gy + 0.02;
    a.position.set(AMB_PARK.x, amb.parkY, AMB_PARK.z); a.rotation.y = AMB_PARK.yaw;
    scene.add(a); state.cars.push(a);
    amb.car = a;
    // v21: a second van waits in front of the hospital of the second map (you can drive it too)
    const a2 = makeAmbulance(ambulanceGltf);
    const g2 = streets.streetY(AMB_PARK.x + MAP_DX, AMB_PARK.z);
    a2.position.set(AMB_PARK.x + MAP_DX, g2 === null ? 0.02 : g2 + 0.02, AMB_PARK.z); a2.rotation.y = AMB_PARK.yaw;
    a2.userData.parked = true;
    scene.add(a2); state.cars.push(a2);
  }

  // --- motorbikes: v30: the four big bike files download in the background and park themselves right after
  //     the game starts, so they no longer hold up the loading screen (they are about 45% of all model data).
  const addBike = (gltf, def, i, center) => {
    const b = buildBike(gltf, def);
    console.log('bike', def.id, 'draw calls', b.drawCalls, 'tyres found', b.tyres, 'wheels', b.wheels.length, 'height', b.height.toFixed(2), 'width', (b.halfWid * 2).toFixed(2));
    const bike = makeBike(def, b);
    bike.userData.parked = true;
    if (placeCar(bike, center, 5 + i * 3, 18 + i * 8)) { scene.add(bike); state.cars.push(bike); bikes.push(bike); }
  };

  initMissions({ THREE, scene, state, copState, CFG, ROAD, streets, sfx, makeCivilianActor, damageCar, addWanted, removeCops, showBanner,
    note: toast, patients,
    spawnTarget: (at) => {
      const c = carGltfs.length ? makeCar(carGltfs, 3) : buildCar(0xd7263d);
      Object.assign(c.userData, { ai: true, aiTimer: 0, aiTurn: 0 });
      if (!placeCar(c, at, 0, 20)) return null;
      scene.add(c); state.cars.push(c); return c;
    } });

  applySettings();                                  // saved graphics settings (also builds the first shadow maps correctly)
  $('loading').style.opacity = 0; setTimeout(() => $('loading').remove(), 700);
  state.camYaw = Math.PI; // behind the player
  window.neonDebug = {   state, missionInfo, ROAD, gridAt, copState, addWanted, attack, setWeapon, damagePlayer, bombs, fx, streets, scene, sun, camera, applySettings, get renderer() { return renderer; }, get settings() { return settings; }, setAutoResolution, get resolutionScale() { return resScale; }, get resDirty() { return resDirty; }, get postActive() { return !!post && settings.motionBlur === 'on'; }, renderFrame,
    update, keys, enterCar, exitCar, blockedBy, bikes, poseRider, die, reviveAt, REVIVE, bust, updateBusted, makeBike, STATIC_CHARS, officerExit, killNPC, damageCar, blowUpCar, explode, surfaceAt, startCarjack, makeCop, addBlood, amb, patients, dispatchAmbulance, roadCell, roadPath, updateAmbulance, blocked, carStripBlocked, stepCar, ANIM,
    get blood() { return bloodStains; }, get crosswalks() { return crosswalks; }, get walkMeshes() { return walkMeshes; }, get benches() { return benches; }, get npcs() { return state.npcs; } };   // handy for testing from the console
  requestAnimationFrame(loop);

  // v30: park the bikes as their files arrive, one bike at a time, while you can already walk around.
  // The small gap between bikes keeps the first seconds of play smooth.
  (async () => {
    for (let i = 0; i < BIKE_DEFS.length; i++) {
      const g = await bikeFiles[i];
      if (!g) continue;
      await new Promise((r) => setTimeout(r, 400));
      try { addBike(g, BIKE_DEFS[i], i, spawn); addBike(g, BIKE_DEFS[i], i, spawn2); }
      catch (e) { console.warn('bike build failed', BIKE_DEFS[i].id, e); }
    }
  })();
})().catch((e) => { setLoadText('Failed to load: ' + e.message); console.error(e); });

function placeNear(obj, center, rMin, rMax) {
  for (let tries = 0; tries < 80; tries++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y !== null && Math.abs(y - center.y) < 3 && streets.clearance(x, y, z, 4) >= 2.5) { obj.position.set(x, y, z); return; }
  }
  obj.position.copy(center).add(new THREE.Vector3(3, 0, 3));
}

/* --- cars stay on the road: all four corners must stand on the road surface --- */
function carOnRoad(x, y, z, yaw, len) {
  const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const hl = Math.max(1.4, (len || 2.2) - 0.25), hw = 0.86;
  for (const a of [-hl, 0, hl]) for (const b of [-hw, hw]) {
    if (surfaceAt(x + fx * a + rx * b, y, z + fz * a + rz * b) !== 'road') return false;
  }
  return true;
}
// Pick a direction for the car at this spot: it must face along a road, not across the kerb.
// prefer = a yaw to favour (for example toward the player), randomize adds variety for parked cars.
function roadYawAt(x, y, z, len, prefer, randomize) {
  let best = null, bestScore = -1e9;
  for (let k = 0; k < 16; k++) {
    const yaw = k * Math.PI / 8;
    if (!carOnRoad(x, y, z, yaw, len)) continue;
    let run = 0, back = 0;
    for (let d = 1.6; d <= 7.2; d += 1.6) { if (carOnRoad(x + Math.sin(yaw) * d, y, z + Math.cos(yaw) * d, yaw, len)) run = d; else break; }
    for (let d = 1.6; d <= 7.2; d += 1.6) { if (carOnRoad(x - Math.sin(yaw) * d, y, z - Math.cos(yaw) * d, yaw, len)) back = d; else break; }
    if (run < 1.6) continue;
    let score = run + back;
    if (prefer !== undefined) score += Math.cos(yaw - prefer) * 1.2;
    if (randomize) score += Math.random() * 2.5;
    if (score > bestScore) { bestScore = score; best = yaw; }
  }
  return best;
}
// A car needs road under its whole body, no prop (pole, bench, scaffold, wall) around it, and room from other cars.
function carSpotClear(x, y, z, yaw, len) {
  if (!carOnRoad(x, y, z, yaw, len)) return false;
  if (streets.clearance(x, y, z, 9) < 3.0) return false;
  const reach = (len || 2.2) + 0.5;
  for (let i = 0; i < 8; i++) {
    const a = yaw + i * Math.PI / 4;
    if (blocked(x, y + 0.55, z, Math.sin(a), Math.cos(a), reach)) return false;
  }
  for (const c of state.cars) {
    if (Math.hypot(c.position.x - x, c.position.z - z) < (c.userData.halfLen || 2.2) + (len || 2.2) + 1.0) return false;
  }
  return true;
}
// Find a road spot around center and park the car there, lined up with the street.
function roadParkSpot(car, center, rMin, rMax, prefer, randomize, faceCenter = false) {
  const len = car.userData.halfLen || 2.2;
  const test = (x, z) => {
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - center.y) > 5 || surfaceAt(x, y, z) !== 'road') return false;
    const pref = faceCenter ? Math.atan2(center.x - x, center.z - z) : prefer;
    const yaw = roadYawAt(x, y, z, len, pref, randomize);
    if (yaw === null || !carSpotClear(x, y, z, yaw, len)) return false;
    car.position.set(x, y, z);
    car.rotation.set(0, yaw, 0);
    car.userData.speed = 0;
    return true;
  };
  for (let tries = 0; tries < 220; tries++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    if (test(center.x + Math.cos(a) * r, center.z + Math.sin(a) * r)) return true;
  }
  // no free spot in the first ring: search wider rings so no car is ever left on a pavement or roof
  for (let r = Math.max(10, rMax); r <= 96; r += 6) for (let k = 0; k < 24; k++) {
    const a = k * Math.PI / 12;
    if (test(center.x + Math.cos(a) * r, center.z + Math.sin(a) * r)) return true;
  }
  return false;
}
/* ---- landmark lot: a city block is cleared so the hospital and the police station can stand there ---- */
const LOT = { x0: -34, x1: -1.5, z0: -36, z1: 34 };
const LOT_KEEP = /^(PaletteMaterial002|CityGen_lanes_secondary_color|CityGen_Streets|CityGenside walks|CityGen_Curb|Street_Assets|Street_Assets\.001|CityGenTCom_Decals|CityGenWetFloorSign|CityGenmetal_trash_can|FoliageTrees|CityGenBark)/;
// removes every triangle of a building mesh that lies inside the lot; returns false if nothing is left
function clearLot(o, matName) {
  const props = matName === 'Street_Assets';                // fire escapes, roof units and ladders live in the prop mesh too
  if (!props && LOT_KEEP.test(matName)) return true;
  const inStairs = (x, y, z) => x > -2.5 && x < 3.5 && z > 17.5 && z < 28 && y > 0.05;   // old staircase in front of the police station
  const g = o.geometry, pos = g.attributes.position;
  let src = g.index ? g.index.array : null;
  if (!src) { src = new Uint32Array(pos.count); for (let i = 0; i < pos.count; i++) src[i] = i; }
  const m = o.matrixWorld.elements, minY = props ? 2.2 : matName === 'PaletteMaterial001' ? 1.5 : -1e9;   // street-level props and green road strips stay
  const keep = [];
  for (let t = 0; t < src.length; t += 3) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 3; k++) { x += pos.getX(src[t + k]); y += pos.getY(src[t + k]); z += pos.getZ(src[t + k]); }
    x /= 3; y /= 3; z /= 3;
    const wx = m[0] * x + m[4] * y + m[8] * z + m[12], wy = m[1] * x + m[5] * y + m[9] * z + m[13], wz = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (wx > LOT.x0 && wx < LOT.x1 && wz > LOT.z0 && wz < LOT.z1 && wy > minY) continue;
    if (inStairs(wx, wy, wz)) continue;
    keep.push(src[t], src[t + 1], src[t + 2]);
  }
  if (keep.length === src.length) return true;
  if (!keep.length) return false;
  g.setIndex(new THREE.BufferAttribute(pos.count > 65535 ? new Uint32Array(keep) : new Uint16Array(keep), 1));
  return true;
}

/* ================= traffic rules =================
   The street mesh is one big quad, so we first "scan" the map into a 1 m grid of road / pavement / nothing.
   With it a car can measure how far the kerb is on each side and keep to its own lane (traffic keeps to
   one side of the road), slow down for people and cars ahead, turn only at junctions and park at the kerb. */
const ROAD = { x0: 0, z0: 0, w: 0, h: 0, d: null };
let zebraMesh = null;
function buildRoadGrid() {
  const box = new THREE.Box3(); walkMeshes.forEach((m) => box.expandByObject(m));
  ROAD.x0 = Math.floor(box.min.x); ROAD.z0 = Math.floor(box.min.z);
  ROAD.w = Math.ceil(box.max.x - ROAD.x0) + 1; ROAD.h = Math.ceil(box.max.z - ROAD.z0) + 1;
  ROAD.d = new Uint8Array(ROAD.w * ROAD.h);
  for (let iz = 0; iz < ROAD.h; iz++) for (let ix = 0; ix < ROAD.w; ix++) {
    _o.set(ROAD.x0 + ix + 0.5, box.max.y + 5, ROAD.z0 + iz + 0.5); ray.set(_o, DOWN); ray.near = 0; ray.far = 400;
    const h = ray.intersectObjects(walkMeshes, false)[0];
    ROAD.d[iz * ROAD.w + ix] = h ? (h.object.userData.surf === 'road' ? 1 : 2) : 0;
  }
}
function gridAt(x, z) {
  const ix = Math.floor(x - ROAD.x0), iz = Math.floor(z - ROAD.z0);
  if (!ROAD.d || ix < 0 || iz < 0 || ix >= ROAD.w || iz >= ROAD.h) return 0;
  return ROAD.d[iz * ROAD.w + ix];
}
function marchRoad(x, z, dx, dz, max) {          // how far can you go from here before the road ends?
  for (let d = 0.5; d <= max; d += 0.5) if (gridAt(x + dx * d, z + dz * d) !== 1) return d;
  return max;
}
const angDiff = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// unit vectors for a car pointing along street direction 'dir' (yaw = dir * 90 degrees)
function laneVecs(dir) {
  const yaw = dir * Math.PI / 2, c = Math.cos(yaw), sn = Math.sin(yaw);
  const f = { x: sn, z: c }, left = { x: c, z: -sn }, right = { x: -c, z: sn };
  const kerb = CFG.driveOnLeft ? left : right;          // the side of the road this country drives on
  return { yaw, f, kerb, other: { x: -kerb.x, z: -kerb.z }, kerbTurn: CFG.driveOnLeft ? 1 : -1 };   // kerbTurn: dir change that turns toward the kerb
}
function onZebra(x, y, z) {
  if (!zebraMesh) return false;
  _o.set(x, y + 3, z); ray.set(_o, DOWN); ray.near = 0; ray.far = 8;
  return ray.intersectObject(zebraMesh, false).length > 0;
}
// is this stretch of street plain (no junction, no crossing) for 'back' and 'ahead' metres?
function plainStreet(x, z, y, v, len) {
  for (const t of [-len, 0, len]) {
    const px = x + v.f.x * t, pz = z + v.f.z * t;
    if (gridAt(px, pz) !== 1) return false;
    const dk = marchRoad(px, pz, v.kerb.x, v.kerb.z, 16), dO = marchRoad(px, pz, v.other.x, v.other.z, 16);
    if (dk >= 14 || dO >= 14) return false;
    if (onZebra(px, y, pz)) return false;
  }
  return true;
}
// put a moving car in its own lane, pointing the way the traffic goes
function placeInLane(car, center, rMin, rMax) {
  const len = car.userData.halfLen || 2.2;
  for (let tries = 0; tries < 400; tries++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    if (gridAt(x, z) !== 1) continue;
    const dir = Math.floor(Math.random() * 4), v = laneVecs(dir);
    const y = streets.streetY(x, z); if (y === null || Math.abs(y - center.y) > 5) continue;
    if (!plainStreet(x, z, y, v, 6)) continue;
    const dk = marchRoad(x, z, v.kerb.x, v.kerb.z, 16), dO = marchRoad(x, z, v.other.x, v.other.z, 16);
    const shift = dk - (dk + dO) / 4;                                   // move to the middle of the traffic lane
    const px = x + v.kerb.x * shift, pz = z + v.kerb.z * shift;
    if (!carSpotClear(px, y, pz, v.yaw, len)) continue;
    car.position.set(px, y, pz); car.rotation.set(0, v.yaw, 0);
    Object.assign(car.userData, { speed: 0, dir, lane: true, junc: false, parked: false });
    return true;
  }
  return false;
}
// park a car at the kerb, parallel to the road, facing the way the traffic goes
function parkAtKerb(car, center, rMin, rMax) {
  const len = car.userData.halfLen || 2.2;
  for (let tries = 0; tries < 600; tries++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    if (gridAt(x, z) !== 1) continue;
    const dir = Math.floor(Math.random() * 4), v = laneVecs(dir);
    const y = streets.streetY(x, z); if (y === null || Math.abs(y - center.y) > 5) continue;
    const dk = marchRoad(x, z, v.kerb.x, v.kerb.z, 16);
    if (dk > 9) continue;
    const px = x + v.kerb.x * (dk - 1.3), pz = z + v.kerb.z * (dk - 1.3);   // side of the car 0.4 m from the kerb
    if (!plainStreet(px, pz, y, v, len + 1.5)) continue;                    // never at a junction or on a zebra crossing
    let straight = true;                                                    // the kerb must be straight along the car
    for (const t of [-len, len]) if (Math.abs(marchRoad(px + v.f.x * t, pz + v.f.z * t, v.kerb.x, v.kerb.z, 16) - 1.3) > 0.5) straight = false;
    if (!straight || !carSpotClear(px, y, pz, v.yaw, len)) continue;
    car.position.set(px, y, pz); car.rotation.set(0, v.yaw, 0);
    Object.assign(car.userData, { speed: 0, dir, lane: true, junc: false, parked: true, parkT: 0 });
    return true;
  }
  return false;
}
// one frame of a civilian driver: keep to the lane, slow for people and cars, turn only at junctions
function laneDrive(car, dt) {
  const u = car.userData, p = car.position, v0 = laneVecs(u.dir), yawNow = car.rotation.y;
  // the driver looks for the nearest kerb on both sides and the road ahead
  const dk = marchRoad(p.x, p.z, v0.kerb.x, v0.kerb.z, 30), dO = marchRoad(p.x, p.z, v0.other.x, v0.other.z, 30), fwd = marchRoad(p.x, p.z, v0.f.x, v0.f.z, 25);
  const openK = dk > 14, openO = dO > 14;
  u.juncT = (u.juncT || 0) - dt;
  if (!u.junc && (openK || openO || fwd < 7)) {                           // reached a junction (or the road ends): choose
    const opts = [];
    if (fwd >= 10) opts.push('s', 's');
    if (openK) opts.push('k');
    if (openO) opts.push('o');
    if (!opts.length) opts.push(fwd < 4 ? 'u' : 's');
    const c = opts[Math.floor(Math.random() * opts.length)];
    if (c === 'k') u.dir += v0.kerbTurn; else if (c === 'o') u.dir -= v0.kerbTurn; else if (c === 'u') u.dir += 2;
    u.junc = true; u.juncT = 2.2;
  } else if (u.junc && u.juncT <= 0 && !openK && !openO && fwd >= 7) u.junc = false;
  if (u.junc && u.juncT <= 0 && fwd < 3.5 && !openK && !openO) { u.dir += 2; u.juncT = 3; }    // blocked end of the road: turn round
  const v = laneVecs(u.dir);
  let yawDes = v.yaw;
  const inStreet = dk < 14 && dO < 14;
  if (inStreet && !u.junc) {                                              // aim for the middle of the traffic lane
    const err = dk - (dk + dO) / 4;
    yawDes += THREE.MathUtils.clamp(err * 0.2, -0.4, 0.4) * (-v.kerbTurn);
  }
  const yawErr = angDiff(yawDes - yawNow);
  const steer = THREE.MathUtils.clamp(yawErr * 3, -1, 1);
  const turning = Math.abs(angDiff(v.yaw - yawNow)) > 0.3;
  let target = turning ? 4 : u.junc ? 5.5 : 8;
  const stop = obstacleAhead(car);
  if (stop) target = 0;
  const th = u.speed < target ? 0.6 : 0, brake = u.speed > target + 0.8;
  if (gridAt(p.x, p.z) !== 1) { u.offT = (u.offT || 0) + dt; if (u.offT > 1.5) { u.offT = 0; placeInLane(car, p, 1, 25); } } else u.offT = 0;
  return { stop, th, steer, brake };
}

function placeCar(car, center, rMin, rMax) {
  if (ROAD.d) {
    if (car.userData.ai ? placeInLane(car, center, rMin, rMax) : parkAtKerb(car, center, rMin, rMax)) return true;
    car.visible = false; car.userData.parkedOut = true; return false;
  }
  if (roadParkSpot(car, center, rMin, rMax, undefined, true)) return true;
  car.visible = false;                    // no road spot at all: hide it instead of gluing it to a wall
  car.userData.parkedOut = true;
  return false;
}

/* ---------------- ambulance: parks in front of the hospital, fetches every dead person and brings them back ---------------- */
let ambulanceGltf = null;
const AMB_PARK = { x: 1.4, z: -17, yaw: Math.PI };          // on-street bay at the kerb right in front of the hospital, facing south
const PT_TIME = 75;                                        // seconds a dead patient waits for the ambulance
const PT_MAX = 8;                                          // most patient markers at once
const amb = { car: null, parkY: 0.02, active: false, phase: 'idle', phaseT: 0, job: null, queue: [], path: null, pathI: 0, stuckT: 0, reverseT: 0, revSteer: 0, onBoard: 0 };
const patients = [];                                       // dead people waiting on the street: { subject, kind, x, z, t, beam }

function makeAmbulance(gltf) {
  const car = new THREE.Group();
  const model = gltf.scene.clone(true);
  car.add(model);
  const box = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(5.4 / (box.max.z - box.min.z));   // real van length
  model.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(model);
  const c = b.getCenter(new THREE.Vector3());
  model.position.x -= c.x; model.position.z -= c.z; model.position.y -= b.min.y;
  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = true; } });
  car.wheels = [];
  car.userData = { speed: 0, steer: 0, halfLen: 2.7, driver: null, police: false, ai: false, parked: true, ambulance: true, hp: CAR_HP, maxHp: CAR_HP, destroyed: false };
  return car;
}
function roadCell(x, z, maxR = 16) {        // nearest street grid cell to a point
  if (!ROAD.d) return null;
  const cx = Math.floor(x - ROAD.x0), cz = Math.floor(z - ROAD.z0);
  let best = null, bd = Infinity;
  for (let dz = -maxR; dz <= maxR; dz++) for (let dx = -maxR; dx <= maxR; dx++) {
    const ix = cx + dx, iz = cz + dz;
    if (ix < 0 || iz < 0 || ix >= ROAD.w || iz >= ROAD.h) continue;
    if (ROAD.d[iz * ROAD.w + ix] !== 1) continue;
    const d = Math.hypot(ROAD.x0 + ix + 0.5 - x, ROAD.z0 + iz + 0.5 - z);
    if (d < bd) { bd = d; best = { ix, iz }; }
  }
  return best && bd <= maxR ? best : null;
}
function roadPath(from, to) {               // shortest street path between two road cells
  if (!from || !to) return null;
  const W = ROAD.w, H = ROAD.h, N = W * H;
  const prev = new Int32Array(N).fill(-1);
  const start = from.iz * W + from.ix, goal = to.iz * W + to.ix;
  const q = [start]; prev[start] = start;
  for (let h = 0; h < q.length; h++) {
    const cur = q[h]; if (cur === goal) break;
    const ix = cur % W, iz = (cur - ix) / W;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = ix + dx, nz = iz + dz;
      if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
      const ni = nz * W + nx;
      if (prev[ni] !== -1 || ROAD.d[ni] !== 1) continue;
      prev[ni] = cur; q.push(ni);
    }
  }
  if (prev[goal] === -1) return null;
  const path = [];
  for (let c = goal; c !== start; c = prev[c]) { const ix = c % W, iz = (c - ix) / W; path.push({ x: ROAD.x0 + ix + 0.5, z: ROAD.z0 + iz + 0.5 }); }
  path.reverse();
  return path;
}
function addPatient(subject, kind, x, z) {                  // remember where the patient died and put a red beam there
  if (patients.length >= PT_MAX || patients.some((c) => c.subject === subject)) return null;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 16, 12, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xff4444, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
  const gy = streets.streetY(x, z);
  beam.position.set(x, (gy === null ? 0 : gy) + 8, z);
  scene.add(beam);
  const cs = { subject, kind, x, z, t: PT_TIME, beam };
  patients.push(cs);
  return cs;
}
function removePatient(cs) {                                // drop the case and its map / world marker
  if (!cs) return;
  const i = patients.indexOf(cs); if (i >= 0) patients.splice(i, 1);
  if (cs.beam) { scene.remove(cs.beam); cs.beam.geometry.dispose(); cs.beam.material.dispose(); cs.beam = null; }
  if (amb.job === cs) amb.job = null;
}
function releaseBody(cs) {                                  // no ride: the body leaves (NPCs respawn away, officers are removed)
  if (cs && cs.subject && cs.subject.dead > 0) cs.subject.dead = 0.05;
}
function removeBody(cs) {                                   // the body is loaded: it leaves the street
  const s = cs.subject; if (!s) return;
  if (cs.kind === 'officer') {
    const i = copState.officers.indexOf(s); if (i >= 0) copState.officers.splice(i, 1);
    if (s.actor) scene.remove(s.actor.root);
  } else {
    const i = state.npcs.indexOf(s); if (i >= 0) state.npcs.splice(i, 1);
    if (s.root) scene.remove(s.root);
  }
  cs.subject = null;
}
// Returns true when the ambulance service will take this person (so the body must wait).
function bodyRoadCell(x, z) { return roadCell(x, z, 5) || roadCell(x, z, 16); }
function dispatchAmbulance(subject, kind, x, z) {
  if (!amb.car) return false;
  if (!bodyRoadCell(x, z)) return false;                    // too far from any street
  const cs = addPatient(subject, kind, x, z);
  if (!cs) return false;
  if (state.inCar === amb.car) {                            // you are driving: the patient waits for you, marked on the map
    sfx.play('ambAlert');
    toast(`Patient down — red cross on the map${amb.onBoard ? ' · ' + amb.onBoard + ' on board' : ''}`);
  }
  return true;
}
function startAmbulanceRun(cs) {                            // AI driver: drive to the patient
  const car = amb.car, u = car.userData;
  const path = roadPath(roadCell(car.position.x, car.position.z, 20), bodyRoadCell(cs.x, cs.z));
  if (!path) { removePatient(cs); releaseBody(cs); return false; }
  u.ai = false; u.parked = false; u.driver = null;
  amb.active = true; amb.phase = 'go'; amb.phaseT = 0; amb.job = cs;
  amb.path = path; amb.pathI = 0; amb.stuckT = 0; amb.reverseT = 0; amb.waitT = 0; amb.avoidT = 0;
  sfx.at('hornBeep', car.position, 0.7);
  return true;
}
function collectPatient(cs) {                               // the body is loaded: it leaves the street and the marker goes away
  removeBody(cs); removePatient(cs);
}
function goBackToHospital() {
  const car = amb.car;
  const path = roadPath(roadCell(car.position.x, car.position.z, 20), roadCell(AMB_PARK.x, AMB_PARK.z, 20)) || [];
  path.push({ x: AMB_PARK.x, z: AMB_PARK.z });              // last metres: across the open plaza to the bay
  amb.phase = 'back'; amb.phaseT = 0; amb.path = path; amb.pathI = 0; amb.stuckT = 0; amb.reverseT = 0; amb.waitT = 0; amb.avoidT = 0;
}
function finishAmbulanceRun() {
  const car = amb.car, u = car.userData;
  car.position.set(AMB_PARK.x, amb.parkY, AMB_PARK.z); car.rotation.set(0, AMB_PARK.yaw, 0);
  u.speed = 0; u.parked = true; u.driver = null;
  amb.active = false; amb.phase = 'idle'; amb.job = null; amb.path = null;
}
const _vp = new THREE.Vector3();
function onScreen(pos) {                         // is this point inside (or just outside) what the camera shows?
  if (Math.hypot(pos.x - camera.position.x, pos.z - camera.position.z) > 150) return false;
  _vp.set(pos.x, pos.y + 1.5, pos.z).project(camera);
  return _vp.z < 1 && Math.abs(_vp.x) < 1.25 && Math.abs(_vp.y) < 1.25;
}
function ambPeopleAhead(car) {              // only people stop the ambulance; cars are steered around
  const fx = Math.sin(car.rotation.y), fz = Math.cos(car.rotation.y), cp = car.position;
  const check = (x, z, rad) => {
    const dx = x - cp.x, dz = z - cp.z, along = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
    return along > 0.4 && along < 6 + Math.abs(car.userData.speed) * 0.9 && side < 1.3 + rad;   // from the bumper, longer reach at speed
  };
  for (const n of state.npcs) if (!(n.dead > 0) && n.down <= 0 && check(n.root.position.x, n.root.position.z, 0.4)) return true;
  if (!state.inCar && check(state.player.root.position.x, state.player.root.position.z, 0.4)) return true;
  return false;
}
function ambCarAhead(car) {                 // side offset of the nearest car in front, so the van can steer around it
  const fx = Math.sin(car.rotation.y), fz = Math.cos(car.rotation.y), cp = car.position;
  let best = null, bestAlong = Infinity;
  for (const c of state.cars) {
    if (c === car) continue;
    const dx = c.position.x - cp.x, dz = c.position.z - cp.z, along = dx * fx + dz * fz, side = dx * fz - dz * fx;
    if (along > 2 && along < 10 && Math.abs(side) < 2.4 && along < bestAlong) { bestAlong = along; best = side; }
  }
  return best;
}
function updatePatients(dt) {                               // waiting time for every dead patient
  const now = performance.now();
  for (let i = patients.length - 1; i >= 0; i--) {
    const cs = patients[i];
    if (!cs.subject || !(cs.subject.dead > 0)) { removePatient(cs); continue; }
    cs.t -= dt;
    if (cs.beam) cs.beam.material.opacity = 0.2 + 0.14 * (1 + Math.sin(now / 180 + i));
    if (cs.t > 0) continue;
    const wasJob = amb.job === cs;
    removePatient(cs); releaseBody(cs);
    if (wasJob && state.inCar !== amb.car) {
      amb.job = null;
      if (amb.phase === 'go' || amb.phase === 'pickup') goBackToHospital();
    }
  }
}
function updatePlayerAmbulance(dt) {                        // you are at the wheel: pick patients up, bring them to the hospital bay
  const car = amb.car, p = car.position, sp = Math.abs(car.userData.speed || 0);
  if (sp < 3.5) {
    for (let i = patients.length - 1; i >= 0; i--) {
      const cs = patients[i];
      if (Math.hypot(cs.x - p.x, cs.z - p.z) > 6) continue;
      collectPatient(cs); amb.onBoard++;
      sfx.play('ambPickup');
      toast(`Patient on board (${amb.onBoard}). Take them to the hospital.`);
      break;
    }
  }
  if (amb.onBoard > 0 && sp < 4 && Math.hypot(p.x - AMB_PARK.x, p.z - AMB_PARK.z) < 9) {
    const n = amb.onBoard; amb.onBoard = 0;
    sfx.play('ambDeliver'); showBanner('PATIENT DELIVERED', '#43d17a');
    toast(`+$${n * 150} · ${n} patient${n > 1 ? 's' : ''} delivered to the hospital`);
    addMoney(n * 150, n * 60);
  }
}
function takeOverAmbulance() {                              // you get in: the AI driver lets you take the wheel
  amb.active = false; amb.phase = 'idle'; amb.phaseT = 0; amb.job = null; amb.path = null; amb.queue.length = 0;
  sfx.play('ambStart');
  toast('AMBULANCE: drive to the red crosses on the map. Slow down next to a patient to pick them up.');
}
function updateAmbulance(dt) {
  const car = amb.car; if (!car) return;
  const u = car.userData;
  if (u.destroyed) { amb.active = false; amb.phase = 'idle'; amb.job = null; amb.path = null; amb.queue.length = 0; return; }
  updatePatients(dt);
  if (state.inCar === car) { updatePlayerAmbulance(dt); return; }   // the player is driving
  if (amb.phase === 'idle') {                               // AI driver: next waiting patient
    const cs = patients.find((c) => c.subject && c.subject.dead > 0);
    if (cs) startAmbulanceRun(cs);
    return;
  }
  if (amb.phase === 'pickup') {
    stepCar(car, 0, 0, true, dt); amb.phaseT += dt;
    if (amb.phaseT > 1.2) {
      if (amb.job) collectPatient(amb.job);
      const next = patients.find((c) => c.subject && c.subject.dead > 0);   // another patient is waiting: go straight there
      if (!(next && startAmbulanceRun(next))) goBackToHospital();
    }
    return;
  }
  if (amb.phase === 'drop') {
    stepCar(car, 0, 0, true, dt); amb.phaseT += dt;
    if (amb.phaseT > 1.0) finishAmbulanceRun();
    return;
  }
  // driving to the patient ('go') or back to the hospital ('back')
  const p = car.position, path = amb.path;
  if (!path || !path.length) {
    if (amb.phase === 'go') { if (amb.job) { releaseBody(amb.job); removePatient(amb.job); } amb.job = null; goBackToHospital(); }
    else finishAmbulanceRun();
    return;
  }
  // follow the path from the point closest to the car (so a wide corner cut never sends it back)
  let nearI = amb.pathI, nearD = Infinity;
  for (let i = 0; i < path.length; i++) {
    const d2 = Math.hypot(path[i].x - p.x, path[i].z - p.z);
    if (d2 < nearD) { nearD = d2; nearI = i; }
  }
  if (nearI > amb.pathI) amb.pathI = nearI;
  const goal = path[path.length - 1], dGoal = Math.hypot(goal.x - p.x, goal.z - p.z);
  if (dGoal < (amb.phase === 'back' ? 2.0 : 3.4) || amb.phaseT > 90) {
    if (amb.phase === 'go') {
      if (amb.job && amb.job.subject && amb.job.subject.dead > 0) { amb.phase = 'pickup'; amb.phaseT = 0; sfx.at('hornBeep', p, 0.6); }
      else { if (amb.job) removePatient(amb.job); amb.job = null; goBackToHospital(); }
    } else { amb.phase = 'drop'; amb.phaseT = 0; }
    return;
  }
  amb.phaseT += dt;
  let wp = goal;
  for (let i = amb.pathI + 1; i < path.length; i++) {
    const w = path[i];
    if (Math.hypot(w.x - p.x, w.z - p.z) >= 4.5) { wp = w; break; }
  }
  let tx = wp.x, tz = wp.z;
  if (amb.avoidT > 0) { amb.avoidT -= dt; tx += Math.cos(car.rotation.y) * amb.avoid; tz -= Math.sin(car.rotation.y) * amb.avoid; }   // keep clear of the kerb that stopped us
  const sideCar = ambCarAhead(car);
  if (sideCar !== null) { const off = sideCar >= 0 ? -2.8 : 2.8; tx += Math.cos(car.rotation.y) * off; tz -= Math.sin(car.rotation.y) * off; }   // swing out and pass the car
  const dx = tx - p.x, dz = tz - p.z, dist = Math.hypot(dx, dz) || 1;
  let err = Math.atan2(dx, dz) - car.rotation.y; err = Math.atan2(Math.sin(err), Math.cos(err));
  const steer = THREE.MathUtils.clamp(err * 2.2, -1, 1);
  // people in the way: honk and wait a moment, then edge forward (pedestrians step aside) so the van never waits forever
  const people = dist > 3 && ambPeopleAhead(car);
  amb.waitT = people ? (amb.waitT || 0) + dt : 0;
  if (people && amb.waitT > 0.6 && !amb.honked) { sfx.at('hornBeep', p, 0.8); amb.honked = true; }
  if (!people) amb.honked = false;
  const stop = people && amb.waitT < 1.6;
  const creep = people && !stop;
  // look further ahead to brake for a corner and go flat out on a straight street
  let far = goal;
  for (let i = amb.pathI + 1; i < path.length; i++) { if (Math.hypot(path[i].x - p.x, path[i].z - p.z) >= 16) { far = path[i]; break; } }
  let errF = Math.atan2(far.x - p.x, far.z - p.z) - car.rotation.y; errF = Math.atan2(Math.sin(errF), Math.cos(errF));
  let target = stop ? 0 : creep ? 2.0 : Math.abs(err) > 0.6 ? 3.0 : Math.abs(err) > 0.3 ? 5.5 : Math.abs(errF) > 0.5 ? 7.5 : Math.abs(errF) > 0.2 ? 11 : 15;
  if (dGoal < 18) target = Math.min(target, Math.max(3, dGoal * 0.5));
  const th = u.speed < target - 0.3 ? 0.9 : (u.speed > target + 0.9 ? -0.5 : 0);
  if (amb.reverseT > 0) { amb.reverseT -= dt; stepCar(car, -0.55, amb.revSteer, false, dt); }
  else stepCar(car, th, steer, target === 0 || u.speed > target + 2, dt);
  if (u.speed > 15.5) u.speed = 15.5;
  if (Math.abs(u.speed) < 0.15 && !stop) {
    amb.stuckT += dt;
    if (amb.stuckT > 0.8) {
      amb.stuckT = 0; amb.reverseT = 1.1;
      const y = car.rotation.y, fx = Math.sin(y), fz = Math.cos(y), rx = Math.cos(y), rz = -Math.sin(y), hy = car.position.y + 0.8, L = u.halfLen - 0.2;
      const side = (lat) => blocked(p.x + rx * lat + fx * L, hy, p.z + rz * lat + fz * L, fx, fz, 0.8) || blocked(p.x + rx * lat * 0.6 + fx * L, hy, p.z + rz * lat * 0.6 + fz * L, fx, fz, 0.8);
      const bR = side(-0.85), bL = side(0.85);
      if (bR && !bL) { amb.avoid = 2.6; amb.avoidT = 6; amb.revSteer = 0.8; }          // kerb on the right: back out and aim left
      else if (bL && !bR) { amb.avoid = -2.6; amb.avoidT = 6; amb.revSteer = -0.8; }
      else amb.revSteer = (Math.random() < 0.5 ? -1 : 1) * 0.8;
    }
  } else amb.stuckT = 0;
  // on-time guarantee: if the van is running late and nobody can see it, it turns up on the street just before the goal
  const remaining = path.length - amb.pathI;
  if (remaining > 45 && amb.phaseT > (amb.phase === 'go' ? 18 : 22) && !onScreen(p)) {
    const k = Math.max(amb.pathI + 1, path.length - 40), w = path[k], w2 = path[k + 1] || goal;
    car.position.x = w.x; car.position.z = w.z; car.rotation.y = Math.atan2(w2.x - w.x, w2.z - w.z);
    u.speed = 6; amb.pathI = k; amb.stuckT = 0; amb.reverseT = 0; amb.waitT = 0;
  }
}

/* ---------------- input ---------------- */
addEventListener('keydown', (e) => {
  if (e.target && e.target.closest && e.target.closest('#setPanel')) return;   // typing in the settings panel
  keys[e.code] = true;
  if (e.code === 'KeyF') actBtn = true;
  if (e.code === 'KeyC') swapCharacter();
  if (e.code === 'KeyR') respawn();
  if (e.code === 'KeyH' && state.inCar && !e.repeat) sfx.hornOn();
  if (e.code === 'KeyM' && !e.repeat) { const m = sfx.toggleMute(); showBanner(m ? 'SOUND OFF' : 'SOUND ON', '#ffffff'); }
  if (e.code === 'Digit1') setWeapon('fist');
  if (e.code === 'Digit2') setWeapon('pistol');
  if (e.code === 'Digit3') setWeapon('bomb');
  if (e.code === 'KeyJ' && !e.repeat) attack();
});
addEventListener('keyup', (e) => { if (e.target && e.target.closest && e.target.closest('#setPanel')) return; keys[e.code] = false; if (e.code === 'KeyH') sfx.hornOff(); });

/* Mouse look: click the game once and the mouse is captured (pointer lock), then just move the
   mouse to look around, no dragging. Esc releases it. Touch screens (and browsers that refuse
   pointer lock) keep the old behaviour: drag to look. */
let dragging = false, lastX = 0, lastY = 0, moved = 0, lookId = null;   // lookId = the finger that is turning the camera
let locked = false, lockFailed = false, lastLook = -1e9, zoomDir = 0;
const lockHint = $('lockhint');
const useDrag = () => isTouch || lockFailed;
function refreshHint() {
  if (!lockHint) return;
  lockHint.style.display = isTouch || locked ? 'none' : 'block';
  lockHint.textContent = lockFailed ? 'Click and drag to look around' : 'Click here to look around with the mouse  ·  Esc to release';
}
function requestLook() {
  try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => { lockFailed = true; refreshHint(); }); }
  catch (e) { lockFailed = true; refreshHint(); }
}
document.addEventListener('pointerlockchange', () => { locked = document.pointerLockElement === canvas; refreshHint(); });
document.addEventListener('pointerlockerror', () => { lockFailed = true; refreshHint(); });
refreshHint();
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('dblclick', (e) => e.preventDefault());
addEventListener('gesturestart', (e) => e.preventDefault());
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
addEventListener('pointerdown', (e) => {
  if (e.target.closest && e.target.closest('#stick, .btn, #mBox, #setBtn, #setPanel, #zoomCtl')) return;
  if (e.pointerType === 'touch' || e.pointerType === 'pen') enableTouch();
  if (useDrag()) {
    if (lookId !== null) return;                 // one finger looks around; the thumb can use the stick at the same time
    lookId = e.pointerId; dragging = true; lastX = e.clientX; lastY = e.clientY; moved = 0;
    return;
  }
  if (!locked) { requestLook(); return; }        // the first click only captures the mouse
  if (e.button === 0) attack();
});
function endLook(e) {
  if (e.pointerId !== lookId) return;           // ignore other fingers (stick, buttons)
  const tap = dragging && moved < 6 && e.type === 'pointerup';   // touch / fallback: a tap (not a drag) attacks
  lookId = null; dragging = false;
  if (tap) attack();
}
addEventListener('pointerup', endLook);
addEventListener('pointercancel', endLook);
addEventListener('mousemove', (e) => {          // locked mouse: plain movement looks around
  if (!locked) return;
  const mx = THREE.MathUtils.clamp(e.movementX, -150, 150), my = THREE.MathUtils.clamp(e.movementY, -150, 150);
  state.camYaw -= mx * 0.0025 * lookSens();
  state.camPitch = THREE.MathUtils.clamp(state.camPitch + my * 0.002 * lookSens(), -0.3, 1.2);
  lastLook = performance.now();
});
addEventListener('pointermove', (e) => {        // touch / fallback drag
  if (!dragging || e.pointerId !== lookId) return;
  moved += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
  state.camYaw -= (e.clientX - lastX) * 0.005 * lookSens();
  state.camPitch = THREE.MathUtils.clamp(state.camPitch + (e.clientY - lastY) * 0.004 * lookSens(), -0.3, 1.2);
  lastLook = performance.now();
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener('wheel', (e) => { if (e.target && e.target.closest && e.target.closest('#setPanel')) return; state.camDist = THREE.MathUtils.clamp(state.camDist + e.deltaY * 0.005, 2.5, 12); }, { passive: true });

// touch zoom buttons (hold + to move the camera closer, hold − to move it farther away)
for (const [id, dir] of [['zoomIn', -1], ['zoomOut', 1]]) {
  const el = $(id); if (!el) continue;
  const stop = () => { zoomDir = 0; el.classList.remove('on'); };
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); zoomDir = dir; el.classList.add('on'); try { el.setPointerCapture(e.pointerId); } catch {} });
  el.addEventListener('pointerup', stop); el.addEventListener('pointercancel', stop); el.addEventListener('lostpointercapture', stop);
}

// touch controls: stick, FIRE, ENTER, JUMP (also the handbrake in a car), RUN (hold-to-toggle button), weapon, character swap
{
  const st = $('stick'), kn = $('knob'); let id = null;
  const move = (e) => {
    const r = st.getBoundingClientRect();
    const reach = Math.max(12, r.width / 2 - kn.offsetWidth / 2);
    let dx = (e.clientX - (r.left + r.width / 2)) / reach, dy = (e.clientY - (r.top + r.height / 2)) / reach;
    const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    stick.x = dx; stick.y = dy; kn.style.transform = `translate(${dx * reach}px,${dy * reach}px)`;
  };
  st.addEventListener('pointerdown', (e) => { e.preventDefault(); id = e.pointerId; try { st.setPointerCapture(id); } catch {} move(e); });
  st.addEventListener('pointermove', (e) => { if (e.pointerId === id) { e.preventDefault(); move(e); } });
  const end = (e) => { if (e.pointerId !== id) return; id = null; stick.x = stick.y = 0; kn.style.transform = ''; };
  st.addEventListener('pointerup', end); st.addEventListener('pointercancel', end); st.addEventListener('lostpointercapture', end);
  const press = (btnId, fn) => { const el = $(btnId); if (el) el.addEventListener('pointerdown', (e) => { e.preventDefault(); fn(el, e); }); };
  press('bAct', () => (actBtn = true));
  press('bChar', () => swapCharacter());
  press('bFire', () => attack());
  press('bWpn', () => cycleWeapon());
  press('bRun', (el) => { runBtn = !runBtn; el.classList.toggle('on', runBtn); });
  const jump = $('bJump');
  if (jump) {
    jump.addEventListener('pointerdown', (e) => { e.preventDefault(); keys.Space = true; jump.classList.add('on'); try { jump.setPointerCapture(e.pointerId); } catch {} });
    const up = () => { keys.Space = false; jump.classList.remove('on'); };
    jump.addEventListener('pointerup', up); jump.addEventListener('pointercancel', up); jump.addEventListener('lostpointercapture', up);
  }
}

function swapCharacter() {
  if (state.inCar) return;
  const cur = state.player; state.swapIdx = (state.swapIdx + 1) % state.actors.length;
  const next = state.actors[state.swapIdx];
  next.root.position.copy(cur.root.position); next.root.rotation.y = cur.root.rotation.y;
  scene.remove(cur.root); scene.add(next.root); state.player = next;
  sfx.play('swapChar');
  setWeapon(state.weapon);
}
function respawn() {
  sfx.play('respawn');
  if (state.inCar) exitCar();
  state.player.root.position.copy(state.spawn);
}

/* ---------------- enter / exit cars ---------------- */
function finishEnterCar(car) {
  state.inCar = car; car.userData.driver = state.player; car.userData.ai = false; car.userData.parked = false;
  if (car.userData.ambulance) takeOverAmbulance();   // the player takes the wheel from the AI driver
  sfx.play('doorClose');
  if (car.userData.bike) {                           // on a bike you stay visible and sit on the seat
    if (state.weapon !== 'fist') setWeapon('fist');
    state.player.down = 0; state.vy = 0; state.grounded = true;
    car.userData.leanGroup.add(state.player.root);
    poseRider(state.player, car.userData.def);
  } else scene.remove(state.player.root);
}
function makeCivilianActor() {
  const proto = citizenProtos[Math.floor(Math.random() * citizenProtos.length)];
  const c = makeCitizen(proto);
  c.group.scale.setScalar(0.94 + Math.random() * 0.12);
  const a = new Actor('npc', c.group, 'Citizen'); a.limbs = c.limbs;
  setupProcAnim(a, new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), c.limbs.bindQ);
  a.heading = 0; a.speed = 1.45; a.mode = 'return'; a.modeT = 0; a.timer = 0; a.crossCool = 4; a.rt = undefined; a.wdT = 0; a.kvx = 0; a.kvz = 0;
  return a;
}
// The driver's door opens: the driver is on the pavement at once (knocked off his feet)
// and the player takes the seat. There is no pull-out animation.
function startCarjack(car) {
  const u = car.userData;
  const isPolice = u.police && !u.stolen;
  if (isPolice ? !u.officer : !(u.ai && !u.police)) return false;
  if (state.inCar) return false;
  const yaw = car.rotation.y;
  const gy0 = groundAt(car.position.x, car.position.y + 3, car.position.z, 12);
  const baseY = gy0 !== null ? gy0 : car.position.y;
  const sideAt = (lx) => new THREE.Vector3(lx, 0, 0.3).applyAxisAngle(_UP, yaw).normalize();
  // use the side with room for the driver to land
  const sideFree = (lx, dist) => { const s = sideAt(lx); return !blocked(car.position.x, baseY + 0.9, car.position.z, s.x, s.z, dist); };
  let localX = -1;
  if (!sideFree(-1, 2.2) && sideFree(1, 2.2)) localX = 1;
  else if (!sideFree(-1, 1.6)) localX = 1;
  const side = sideAt(localX);
  const actor = isPolice ? makeCop() : makeCivilianActor();
  if (!actor) return false;
  sfx.at('doorOpen', car.position); sfx.at('oof', car.position, 0.8, 0.9);
  // the driver lands on the pavement just outside the door
  const out = new THREE.Vector3(localX * 1.75, 0, 0.45).applyAxisAngle(_UP, yaw).add(car.position);
  const gy = groundAt(out.x, baseY + 2, out.z, 8); out.y = gy !== null ? gy : baseY;
  actor.root.position.copy(out);
  const outYaw = Math.atan2(side.x, side.z);
  actor.root.rotation.set(0, outYaw, 0);
  actor.sitting = false; actor.talking = false;
  scene.add(actor.root);
  if (isPolice) {
    u.officer = false; u.stolen = true; u.ai = false; u.speed = 0;
    const k = copState.cops.indexOf(car); if (k >= 0) copState.cops.splice(k, 1);
    copState.officers.push({ actor, car, hp: 3, cool: 1.4, dead: 0 });
    knockDown(actor, side.x, side.z, 2.4, 1.25);      // the officer is thrown to the pavement
    copState.timer = Math.max(copState.timer, 35);
    if (copState.wanted < 2) addWanted(2 - copState.wanted);
    showBanner('POLICE CAR STOLEN', '#ff5252');
  } else {
    u.ai = false; u.speed = 0;
    actor.heading = outYaw; actor.mode = 'return'; actor.modeT = 0; actor.rt = undefined; actor.crossCool = 6; actor.wdT = 0;
    actor.down = 1.0; actor.kvx = side.x * 1.7; actor.kvz = side.z * 1.7;   // stumbles away from the door
    state.npcs.push(actor);
    showBanner('CARJACKED', '#ff5252');
  }
  finishEnterCar(car);
  setWeapon(state.weapon);
  return true;
}
function enterCar(car) {
  if (car === state.inCar) return;
  if (startCarjack(car)) return;            // driver at the wheel: he is out and you take his seat
  if (car.userData.police && !car.userData.stolen) stealPoliceCar(car);
  finishEnterCar(car);
}
function exitBike(car) {
  const p = state.player.root, yaw = car.rotation.y, gy0 = groundAt(car.position.x, car.position.y + 3, car.position.z, 12);
  const baseY = gy0 !== null ? gy0 : car.position.y;
  let side = new THREE.Vector3(1.15, 0, 0).applyAxisAngle(_UP, yaw);
  if (blocked(car.position.x, baseY + 0.9, car.position.z, side.x, side.z, 1.4)) side = new THREE.Vector3(-1.15, 0, 0).applyAxisAngle(_UP, yaw);
  scene.add(p);                                        // leaves the lean group
  p.position.copy(car.position).add(side);
  const gy = groundAt(p.position.x, car.position.y + 2, p.position.z, 10);
  p.position.y = gy !== null ? gy : baseY;
  p.rotation.set(0, yaw, 0);
  clearRiderPose(state.player);
  car.userData.leanGroup.rotation.z = 0; car.userData.lean = 0;
}
function exitCar() {
  const car = state.inCar; if (!car) return;
  if (car.userData.bike) {
    exitBike(car);
    car.userData.driver = null; car.userData.speed = 0; state.inCar = null;
    sfx.stopDrive();
    return;
  }
  const side = new THREE.Vector3(-2.2, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), car.rotation.y);
  const p = state.player.root;
  p.position.copy(car.position).add(side);
  const gy = groundAt(p.position.x, car.position.y + 2, p.position.z, 10);
  if (gy !== null) p.position.y = gy;
  p.rotation.y = car.rotation.y;
  scene.add(p);
  car.userData.driver = null; car.userData.speed = 0; state.inCar = null;
  sfx.play('doorClose'); sfx.stopDrive();
}

/* ---------------- update loops ---------------- */
const _v = new THREE.Vector3();
/* ---------------- collisions: people <-> cars, people <-> people, car <-> car ---------------- */
// each car is approximated by 3 circles along its length
function carCircles(car) {
  const r = car.userData.radius || 1.05, off = Math.max(0, (car.userData.halfLen || 2.2) - r);
  const fx = Math.sin(car.rotation.y), fz = Math.cos(car.rotation.y);
  return [-off, 0, off].map((o) => ({ x: car.position.x + fx * o, z: car.position.z + fz * o, r }));
}
// pushes a person out of every car; reports the fastest car that touched them
function pushPersonOutOfCars(pos, pr) {
  const res = { speed: 0, dx: 0, dz: 0, car: null };
  for (const car of state.cars) {
    if (Math.abs(car.position.x - pos.x) > 6 || Math.abs(car.position.z - pos.z) > 6) continue;
    for (const c of carCircles(car)) {
      const dx = pos.x - c.x, dz = pos.z - c.z, d = Math.hypot(dx, dz) || 0.001, min = c.r + pr;
      if (d >= min) continue;
      pos.x += (dx / d) * (min - d); pos.z += (dz / d) * (min - d);
      const sp = Math.abs(car.userData.speed);
      if (sp > res.speed) {
        const dir = Math.sign(car.userData.speed) || 1;
        res.speed = sp; res.car = car; res.dx = Math.sin(car.rotation.y) * dir; res.dz = Math.cos(car.rotation.y) * dir;
      }
    }
  }
  return res;
}
/* People can't stand inside bins, poles, crates or walls either: feel for solid things around the body
   (knee and hip height, 8 directions) and slide out of them. */
function pushOutOfWorld(pos, r, feetY = pos.y) {
  for (const h of [0.3, 1.0]) for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4, dx = Math.cos(a), dz = Math.sin(a);
    _o.set(pos.x, feetY + h, pos.z); _d.set(dx, 0, dz);
    ray.set(_o, _d); ray.near = 0; ray.far = r;
    const hit = ray.intersectObjects(worldMeshes, false)[0];
    if (hit) { const push = r - hit.distance; pos.x -= dx * push; pos.z -= dz * push; }
  }
}
// two people can't stand inside each other: b gets pushed most
function separatePeople(a, b, ra, rb, shareB = 0.7) {
  ra *= 1.2; rb *= 1.2;                      // a little more personal space: bodies never overlap
  const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
  const min = ra + rb;
  if (d >= min || d < 1e-4) return;
  const push = min - d, ux = dx / d, uz = dz / d;
  b.x += ux * push * shareB; b.z += uz * push * shareB;
  a.x -= ux * push * (1 - shareB); a.z -= uz * push * (1 - shareB);
}
function knockDown(a, dx, dz, power, time) {
  if (a.down > 0) return;
  if (a !== state.player) sfx.at('oof', a.root.position, 0.9);
  sfx.at('thud', a.root.position, 0.6);
  a.down = time; a.kvx = dx * power; a.kvz = dz * power;
}
function killNPC(n, dx, dz, power) {
  if (n.dead > 0) return;
  if (n.sitting) {                              // stand up from the bench before falling
    n.sitting = false;
    const gy = groundAt(n.root.position.x, n.root.position.y + 2, n.root.position.z, 10);
    if (gy !== null) n.root.position.y = gy;
  }
  sfx.at('scream', n.root.position, 1, rnd01(0.8, 1.3)); sfx.at('bodyHit', n.root.position, 0.8); sfx.at('splat', n.root.position, 0.8);
  n.talking = false; n.talkAnchor = null;
  n.dead = dispatchAmbulance(n, 'npc', n.root.position.x, n.root.position.z) ? 1e9 : 9;   // the ambulance comes for every body, otherwise it expires on its own
  n.down = 0; n.kvx = dx * power; n.kvz = dz * power;
  addBlood(n.root.position.x, n.root.position.z, n.root.position.y);   // stain stays where the person went down
}
// returns true while the person is lying on the ground
function updateDown(a, dt) {
  const r = a.root;
  if (!(a.down > 0)) {
    if (r.rotation.x !== 0) {
      r.rotation.x = THREE.MathUtils.lerp(r.rotation.x, 0, Math.min(1, dt * 8));
      if (Math.abs(r.rotation.x) < 0.01) r.rotation.x = 0;
    }
    return false;
  }
  a.down -= dt;
  r.rotation.x = THREE.MathUtils.lerp(r.rotation.x, a.down > 0.6 ? -Math.PI / 2 : 0, Math.min(1, dt * 10));
  if (!blocked(r.position.x, r.position.y + 0.9, r.position.z, a.kvx, a.kvz, 0.8)) { r.position.x += a.kvx * dt; r.position.z += a.kvz * dt; }
  const k = Math.max(0, 1 - 3.5 * dt); a.kvx *= k; a.kvz *= k;
  return true;
}
// cars bump into each other; parked cars are heavy, driven cars are light
function separateCars(dt) {
  const cars = state.cars;
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
    const a = cars[i], b = cars[j];
    if (a.position.distanceToSquared(b.position) > 49) continue;
    const ca = carCircles(a), cb = carCircles(b);
    let touched = false;
    const wt = (c) => (c.userData.driver || c.userData.ai ? 1 : c.userData.ambulance ? 0.05 : 0.2);   // the ambulance is heavy: it pushes other cars, they do not push it
    const wa = wt(a), wb = wt(b), t = wa + wb;
    for (const p of ca) for (const q of cb) {
      const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 0.001, min = p.r + q.r;
      if (d >= min) continue;
      touched = true;
      const push = min - d, ux = dx / d, uz = dz / d;
      a.position.x -= ux * push * (wa / t); a.position.z -= uz * push * (wa / t);
      b.position.x += ux * push * (wb / t); b.position.z += uz * push * (wb / t);
    }
    if (touched && Math.max(Math.abs(a.userData.speed), Math.abs(b.userData.speed)) > 3) sfx.at('crash', a.position, Math.min(1, Math.max(Math.abs(a.userData.speed), Math.abs(b.userData.speed)) / 14));
    if (touched) for (const c of [a, b]) {
      const u = c.userData; u.speed *= Math.pow(0.12, dt);
      if (u.ai && !u.reverse) { u.aiTurn = (Math.random() < 0.5 ? -1 : 1) * 1.2; }
    }
  }
}
// is a person or car in front of this AI car?
function obstacleAhead(car) {
  const fx = Math.sin(car.rotation.y), fz = Math.cos(car.rotation.y), cp = car.position;
  const check = (x, z, rad) => {
    const dx = x - cp.x, dz = z - cp.z, along = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
    return along > 1.5 && along < 6 + Math.abs(car.userData.speed) * 0.7 && side < 1.3 + rad;
  };
  for (const n of state.npcs) if (!(n.dead > 0) && n.down <= 0 && check(n.root.position.x, n.root.position.z, 0.4)) return true;
  if (!state.inCar && check(state.player.root.position.x, state.player.root.position.z, 0.4)) return true;
  for (const c of state.cars) if (c !== car && check(c.position.x, c.position.z, 1.0)) return true;
  return false;
}

let stepDist = 0;
function updatePlayerOnFoot(dt) {
  const p = state.player.root;
  const frozen = updateDown(state.player, dt);
  let ix = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + stick.x;
  let iz = (keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0) + stick.y;
  const mag = frozen ? 0 : Math.min(Math.hypot(ix, iz), 1);
  const sprint = keys.ShiftLeft || keys.ShiftRight || runBtn;
  const speed = mag * (sprint ? CFG.run : CFG.walk * (state.player.walkMul || 1));   // walkMul: Sheru Bhai and the Female walk slower
  if (mag > 0.05) {
    // camera-relative direction (camera looks along -forward)
    const fwd = _v.set(-Math.sin(state.camYaw), 0, -Math.cos(state.camYaw));
    const rightX = Math.cos(state.camYaw), rightZ = -Math.sin(state.camYaw);
    const mx = (fwd.x * -iz + rightX * ix), mz = (fwd.z * -iz + rightZ * ix);
    const ml = Math.hypot(mx, mz) || 1;
    const vx = (mx / ml) * speed * dt, vz = (mz / ml) * speed * dt;
    const y = p.position.y;
    // axis-separated collision against buildings at knee & chest height, and against other people
    const r = CFG.playerRadius;
    const pr = 1.0, cx0 = p.position.x, cz0 = p.position.z;   // people are solid: the player cannot walk through them (same space as separatePeople)
    const personOk = (nx, nz) => {
      const q = personNear(nx, nz, pr); if (!q) return true;
      const dNew = (nx - q.x) * (nx - q.x) + (nz - q.z) * (nz - q.z), dOld = (cx0 - q.x) * (cx0 - q.x) + (cz0 - q.z) * (cz0 - q.z);
      return dNew >= dOld || dOld >= pr * pr;               // blocked only when moving closer; a player already touched can walk out
    };
    if (personOk(p.position.x + vx, p.position.z) && !blocked(p.position.x, y + 0.9, p.position.z, vx, 0, Math.abs(vx) + r) && !blocked(p.position.x, y + CFG.stepHeight + 0.2, p.position.z, vx, 0, Math.abs(vx) + r)) p.position.x += vx;
    if (personOk(p.position.x, p.position.z + vz) && !blocked(p.position.x, y + 0.9, p.position.z, 0, vz, Math.abs(vz) + r) && !blocked(p.position.x, y + CFG.stepHeight + 0.2, p.position.z, 0, vz, Math.abs(vz) + r)) p.position.z += vz;
    const targetRot = state.aimHold > 0 ? Math.atan2(-Math.sin(state.camYaw), -Math.cos(state.camYaw)) : Math.atan2(mx, mz);   // while aiming, face the crosshair
    let d = targetRot - p.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d));
    p.rotation.y += d * Math.min(1, dt * 12);
  } else if (state.aimHold > 0 && !frozen) {
    let d = Math.atan2(-Math.sin(state.camYaw), -Math.cos(state.camYaw)) - p.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d));
    p.rotation.y += d * Math.min(1, dt * 12);
  }
  // jump: Space on foot (Space in a car is the handbrake)
  if (keys.Space && state.grounded && !frozen && state.dead <= 0) { state.vy = 7.4; state.grounded = false; sfx.play('jump'); }
  const gy = groundAt(p.position.x, p.position.y + CFG.stepHeight + 0.3, p.position.z, 80);
  if (state.grounded) {
    if (gy === null) { state.grounded = false; state.vy = 0; }
    else p.position.y = gy > p.position.y ? THREE.MathUtils.lerp(p.position.y, gy, Math.min(1, dt * 20)) : gy;
  }
  if (!state.grounded) {
    state.vy -= 26 * dt;
    p.position.y += state.vy * dt;
    if (gy !== null && p.position.y <= gy) { if (state.vy < -6) sfx.play('land', Math.min(1, -state.vy / 14)); p.position.y = gy; state.vy = 0; state.grounded = true; }
    else if (p.position.y < state.spawn.y - 80) respawn();
  }
  state.pSpeed = speed;
  state.player.animate(dt, speed);
  if (state.grounded && speed > 0.5 && !frozen) {                 // footsteps: one every stride
    stepDist += speed * dt;
    const stride = sprint ? 2.1 : 1.45;
    if (stepDist >= stride) { stepDist -= stride; sfx.play('step', sprint ? 1.25 : 0.9, sprint ? 1.15 : 1); }
  } else stepDist = 0;

  // cars shove you; a fast hit knocks you down and hurts. Other people block you too.
  const hit = pushPersonOutOfCars(p.position, CFG.playerRadius + 0.1);
  if (hit.speed > 7) knockDown(state.player, hit.dx, hit.dz, 4, 1.8);
  if (hit.speed > 4 && state.hitCd <= 0) { state.hitCd = 0.8; damagePlayer((hit.speed - 4) * 3.5); }
  // v31: a person sitting on a chair cannot be pushed: the player is pushed away instead
  for (const n of state.npcs) if (!(n.dead > 0)) {
    if (n.sitting) separatePeople(n.root.position, p.position, 0.4, 0.45, 1.0);
    else separatePeople(p.position, n.root.position, 0.45, 0.4, 0.8);
  }
  for (const o of copState.officers) if (!(o.dead > 0) && o.actor.root.parent) separatePeople(p.position, o.actor.root.position, 0.45, 0.4, 0.8);

  // enter nearest car
  let near = null, nd = 4.2, closest = Infinity;
  for (const c of state.cars) {
    const d = c.position.distanceTo(p.position);
    if (d < closest) closest = d;
    if (d < nd && !c.userData.driver) { nd = d; near = c; }
  }
  state.carDist = closest;
  const stealable = near && near.userData.police;
  const verb = near && near.userData.bike ? 'ride' : 'drive';
  setPrompt(near ? (isTouch ? (stealable ? 'Tap ENTER to steal the police car' : 'Tap ENTER to ' + verb) : (stealable ? 'Press F to steal the police car' : 'Press F to ' + verb)) : '');
  if (actBtn && near && !frozen) { actBtn = false; enterCar(near); }
  const spd = $('speed'); if (spd.style.display !== 'none') spd.style.display = 'none';
}

// A row of rays across the width of the car, from 'dist' along dirSign*forward up to 'reach' further.
// One centre ray misses a thin lamp pole that sits near a corner of the car, so we sample the whole width.
function carStripBlocked(car, yaw, dirSign, dist, reach, hw = 0.88, samples = 12) {
  const fx = Math.sin(yaw) * dirSign, fz = Math.cos(yaw) * dirSign;
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const y = car.position.y + 0.8, x0 = car.position.x, z0 = car.position.z;
  for (let i = 0; i <= samples; i++) {
    const lat = -hw + (2 * hw * i) / samples;
    if (blocked(x0 + rx * lat + fx * dist, y, z0 + rz * lat + fz * dist, fx, fz, reach)) return true;
  }
  return false;
}
function stepCar(car, throttle, steer, brake, dt) {
  const u = car.userData;
  u.steerIn = steer;
  const hero = car === state.inCar;
  // PERF: an empty parked car with no throttle has nothing to simulate (no raycasts, no ground sampling).
  // The AI ambulance has ai=false, driver=null and police=false, so it must still run when it gets throttle.
  if (!hero && !u.ai && !u.driver && !u.police && !throttle && Math.abs(u.speed) < 0.05) return;
  const S = hero ? 12 : 3;          // rays across the car width: full for your car, lighter for AI traffic
  const ST = hero ? 12 : 1;         // rays for the left/right turn check
  if (throttle) u.speed += throttle * (u.accel || CFG.carAccel) * dt; else u.speed -= Math.sign(u.speed) * Math.min(Math.abs(u.speed), 6 * dt);
  if (brake) u.speed -= Math.sign(u.speed) * Math.min(Math.abs(u.speed), CFG.carBrake * dt);
  u.speed = THREE.MathUtils.clamp(u.speed, -8, u.maxSpeed || CFG.carMax);
  const len = u.halfLen || 2.2;
  const turn = steer * (u.turn || CFG.carTurn) * THREE.MathUtils.clamp(u.speed / 6, -1, 1) * (u.bike ? 1 / (1 + Math.abs(u.speed) / 45) : 1);
  if (Math.abs(turn * dt) > 1e-5) {
    const yaw = car.rotation.y + turn * dt;
    // AI cars keep to the road; the player may drive anywhere except into buildings and props
    const canTurn = (u.ai && !u.lane) ? carOnRoad(car.position.x, car.position.y, car.position.z, yaw, len)
      : !carStripBlocked(car, yaw, 1, 0, len + 0.2, u.halfW || 0.88, ST) && !carStripBlocked(car, yaw, -1, 0, len + 0.2, u.halfW || 0.88, ST);
    if (canTurn) car.rotation.y = yaw;
    else if (u.ai) u.aiTurn = 0;
  }
  const fx = Math.sin(car.rotation.y), fz = Math.cos(car.rotation.y);
  const vx = fx * u.speed * dt, vz = fz * u.speed * dt;
  const nx = car.position.x + vx, nz = car.position.z + vz;
  const offRoad = u.ai && !u.lane && Math.abs(u.speed) > 0.1 && !carOnRoad(nx, car.position.y, nz, car.rotation.y, len);
  // a wall or a prop (lamp pole, bench, scaffold) in front stops the car; the kerb and sidewalks never do
  const hit = Math.abs(u.speed) > 0.1 && carStripBlocked(car, car.rotation.y, Math.sign(u.speed), len - 0.2, Math.abs(u.speed * dt) + 0.3, u.halfW || 0.88, S);
  if (hit && Math.abs(u.speed) > 3) sfx.at('crash', car.position, Math.min(1, Math.abs(u.speed) / 14));
  if (hit && u.bike && car === state.inCar && Math.abs(u.speed) > 9) bikeCrash(car, Math.abs(u.speed));
  if (offRoad || hit) { u.speed *= -0.25; if (u.ai) u.aiTurn = (Math.random() < 0.5 ? -1 : 1) * 1.2; }
  else { car.position.x = nx; car.position.z = nz; }
  // cars ride on the pavement only (not on bins, crates or paint decals), so the body never bounces over props
  if (Math.abs(u.speed) > 0.05) {       // PERF: a stopped car does not need two ground rays every frame
    let gy = walkY(car.position.x, car.position.y + 1.0, car.position.z, 30);
    if (gy === null) gy = groundAt(car.position.x, car.position.y + 1.5, car.position.z, 30);
    if (gy !== null) car.position.y = THREE.MathUtils.lerp(car.position.y, gy, 1 - Math.exp(-dt * 10));
  }
  car.wheels.forEach((w) => (w.rotation.x += u.speed * dt * 2.7));
  if (u.bikeWheels) for (const w of u.bikeWheels) w.pivot.rotation.x += u.speed * dt / w.R;
}

function updateCars(dt) {
  for (const car of state.cars) {
    if (car.userData.bike) { if (car.userData.crashCd > 0) car.userData.crashCd -= dt; updateBikeVisual(car, dt); }
    if (car.userData.ambulance && car !== state.inCar) continue;                       // an empty ambulance drives itself in updateAmbulance
    if (car.userData.police && !car.userData.stolen && car !== state.inCar) continue;   // police cars are driven by updatePolice (or parked)
    const u = car.userData;
    if (car === state.inCar) {
      const th = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0) - stick.y;
      const st = (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0) - stick.x;
      stepCar(car, THREE.MathUtils.clamp(th, -1, 1), THREE.MathUtils.clamp(st, -1, 1), keys.Space, dt);
      const spdEl = $('speed'), spdTxt = Math.round(Math.abs(u.speed) * 3.6) + ' km/h';
      if (spdEl.style.display !== 'block') spdEl.style.display = 'block';
      if (spdEl.textContent !== spdTxt) spdEl.textContent = spdTxt;
      continue;
    }
    // PERF: AI traffic and parked cars update 20 times a second (staggered over frames). Their collision
    // tests are raycasts; 60 times a second for every car is what made the game stutter. Your own car runs every frame.
    u.aiAcc = (u.aiAcc === undefined ? Math.random() * 0.066 : u.aiAcc) + dt;
    if (u.aiAcc < 0.066) continue;
    const adt = u.aiAcc; u.aiAcc = 0;
    if (u.ai) {
      if (!u.lane) { u.lane = true; u.dir = Math.round(car.rotation.y / (Math.PI / 2)); }
      const c = laneDrive(car, adt);
      u.hornT = (u.hornT || 0) - adt;
      if (c.stop && u.hornT <= 0 && Math.random() < adt * 0.6) { sfx.at('hornBeep', car.position, 0.9); u.hornT = 6 + Math.random() * 8; }
      if (c.stop && Math.abs(u.speed) < 0.4) u.stuck = (u.stuck || 0) + adt; else u.stuck = 0;
      if (u.stuck > 4) { u.reverse = 1.2; u.stuck = 0; }
      if (u.reverse > 0) { u.reverse -= adt; stepCar(car, -0.7, 0, false, adt); }
      else stepCar(car, c.th, c.steer, c.brake, adt);
      if (u.speed > 8.5) u.speed = 8.5;
    } else if (!u.driver) {
      stepCar(car, 0, 0, true, adt);
      // nobody driving: once you are away, tuck it in at the kerb
      if (!u.parked && !u.police && ROAD.d) {
        u.parkT = (u.parkT || 0) + adt;
        if (u.parkT > 5 && Math.abs(u.speed) < 0.5 && car.position.distanceTo(state.player.root.position) > 45) {
          u.parkT = 0; if (parkAtKerb(car, car.position, 1, 30)) u.parkT = 0;
        }
      }
    }
  }
  if (state.inCar) {
    const am = state.inCar.userData.ambulance;
    setPrompt(am
      ? (amb.onBoard ? (isTouch ? 'Take patients to the hospital · ENTER exit' : 'Take patients to the hospital · F exit') : (isTouch ? 'Red crosses = patients · ENTER exit' : 'Red crosses = patients · F exit'))
      : (state.inCar.userData.bike ? (isTouch ? 'Tap ENTER to get off' : 'F: get off · Space: brake') : (isTouch ? 'Tap ENTER to exit' : 'F: exit · Space: handbrake')));
    if (actBtn) { actBtn = false; exitCar(); }
  }
}

/* ---------------- pedestrians: they live on the sidewalks and only cross at zebra crossings ---------------- */
function surfaceAt(x, y, z) {            // 'side' (sidewalk / curb), 'road', or null outside the map
  _o.set(x, y + 1.5, z); ray.set(_o, DOWN); ray.near = 0; ray.far = 8;
  const h = ray.intersectObjects(walkMeshes, false)[0];
  return h ? h.object.userData.surf : null;
}

// Zebra crossings: the stripe layer of the city holds nothing but 4 m x 0.3 m stripes.
// Group the stripes that belong together into one crossing: { axis, lat, a0, a1 }.
//   axis 'z' = people walk along z, lat is the x of the crossing;  axis 'x' = walk along x, lat is the z.
function buildCrosswalks(mesh) {
  mesh.updateMatrixWorld(true);
  const g = mesh.geometry, pos = g.attributes.position, idx = g.index, n = pos.count;
  const parent = new Int32Array(n); for (let i = 0; i < n; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const tc = idx ? idx.count : n;
  for (let i = 0; i < tc; i += 3) {
    const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
    const ra = find(a); parent[find(b)] = ra; parent[find(c)] = ra;
  }
  const v = new THREE.Vector3(), boxes = new Map();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    const r = find(i); let b = boxes.get(r);
    if (!b) { b = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9 }; boxes.set(r, b); }
    b.x0 = Math.min(b.x0, v.x); b.x1 = Math.max(b.x1, v.x); b.z0 = Math.min(b.z0, v.z); b.z1 = Math.max(b.z1, v.z);
  }
  const stripes = [];
  for (const b of boxes.values()) {
    const w = b.x1 - b.x0, l = b.z1 - b.z0;
    if (Math.max(w, l) < 2.5 || Math.min(w, l) > 1.2) continue;
    const axis = w > l ? 'z' : 'x';                                   // stripes run with the traffic, people walk across them
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    stripes.push(axis === 'z' ? { axis, lat: cx, along: cz, th: l } : { axis, lat: cz, along: cx, th: w });
  }
  const out = [];
  for (const axis of ['x', 'z']) {
    const list = stripes.filter((t) => t.axis === axis).sort((p, q) => p.lat - q.lat);
    const clusters = []; let cur = null;
    for (const t of list) {
      if (cur && t.lat - cur[cur.length - 1].lat <= 0.45) cur.push(t); else { cur = [t]; clusters.push(cur); }
    }
    for (const cl of clusters) {
      cl.sort((p, q) => p.along - q.along);
      let grp = [cl[0]];
      const flush = () => {
        if (grp.length >= 3) {
          const a0 = grp[0].along - grp[0].th / 2, a1 = grp[grp.length - 1].along + grp[grp.length - 1].th / 2;
          const lat = grp.reduce((sum, t) => sum + t.lat, 0) / grp.length;
          if (a1 - a0 >= 3) out.push({ axis, lat, a0, a1 });
        }
      };
      for (let i = 1; i < cl.length; i++) {
        if (cl[i].along - cl[i - 1].along > 1.3) { flush(); grp = []; }
        grp.push(cl[i]);
      }
      flush();
    }
  }
  return out;
}
// the two ends of a crossing, on the sidewalks on both sides of the road (off = sideways shift inside the stripes)
function cwPoint(cw, end, off) {
  const along = end ? cw.a1 + 1.6 : cw.a0 - 1.6, lat = cw.lat + off;
  return cw.axis === 'z' ? { x: lat, z: along } : { x: along, z: lat };
}
// keep only crossings that really connect two sidewalks over a road
function validateCrosswalks(list) {
  return list.filter((cw) => {
    const e0 = cwPoint(cw, 0, 0), e1 = cwPoint(cw, 1, 0), mid = { x: (e0.x + e1.x) / 2, z: (e0.z + e1.z) / 2 };
    const ok = (pt, want) => { const y = streets.streetY(pt.x, pt.z); return y !== null && surfaceAt(pt.x, y, pt.z) === want; };
    return ok(e0, 'side') && ok(e1, 'side') && ok(mid, 'road');
  });
}

/* --- waiting benches, talking groups and seated people --- */
function makeWaitingBench() {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a4f2a, roughness: 0.82 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.6, roughness: 0.5 });
  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.09, 0.55), wood); seat.position.y = 0.355;   // top at 0.40 m
  const back = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.52, 0.08), wood); back.position.set(0, 0.66, -0.27);
  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.31, 0.5), metal); legL.position.set(-0.92, 0.155, 0);
  const legR = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.31, 0.5), metal); legR.position.set(0.92, 0.155, 0);
  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.33, 0.55), metal); armL.position.set(-1.1, 0.475, 0);
  const armR = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.33, 0.55), metal); armR.position.set(1.1, 0.475, 0);
  g.add(seat, back, legL, legR, armL, armR);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}
function sidewalkSpot(center, rMin, rMax, clear = 1.8) {
  for (let i = 0; i < 500; i++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - center.y) > 3) continue;
    if (surfaceAt(x, y, z) !== 'side' || streets.clearance(x, y, z, 5) < clear) continue;
    const gy = walkY(x, y + 1.5, z, 8);
    if (gy !== null && spotFree(x, gy, z)) return { x, y: gy, z };
  }
  return null;
}
function placeBenches(center) {
  const out = [];
  for (let tries = 0; tries < 2500 && out.length < 4; tries++) {
    const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * 24;
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - center.y) > 3) continue;
    if (surfaceAt(x, y, z) !== 'side' || streets.clearance(x, y, z, 5) < 2.8) continue;
    // the bench stands straight, parallel to the kerb and facing the road: only the 4 street-grid
    // directions count, and the road must be straight ahead across the whole bench width
    let yaw = null;
    for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const dx = Math.sin(ang), dz = Math.cos(ang), px = Math.cos(ang), pz = -Math.sin(ang);   // forward / bench long axis
      let ok = true;
      for (const sx of [-1.05, 0, 1.05]) {
        if (surfaceAt(x + px * sx, y, z + pz * sx) !== 'side' ||                        // under the bench
            surfaceAt(x + px * sx + dx * 1.5, y, z + pz * sx + dz * 1.5) !== 'side' ||  // in front of the bench
            surfaceAt(x + px * sx + dx * 2.7, y, z + pz * sx + dz * 2.7) !== 'road' ||  // kerb straight ahead
            surfaceAt(x + px * sx + dx * 3.5, y, z + pz * sx + dz * 3.5) !== 'road') { ok = false; break; }
      }
      if (ok) { yaw = ang; break; }
    }
    if (yaw === null) continue;
    if (out.some((b) => Math.hypot(b.x - x, b.z - z) < 9)) continue;
    const px = Math.cos(yaw), pz = -Math.sin(yaw);                 // bench long axis
    // keep the bench clear of lamp poles, trees, trash cans and other props
    let propNear = false;
    for (let k = 0; k < 8 && !propNear; k++) {
      const aa = k * Math.PI / 4;
      if (blocked(x, y + 0.45, z, Math.cos(aa), Math.sin(aa), 2.45)) propNear = true;
    }
    if (propNear) continue;
    if (groundAt(x + px * 1.05, y + 1, z + pz * 1.05, 5) === null || groundAt(x - px * 1.05, y + 1, z - pz * 1.05, 5) === null) continue;
    const b = makeWaitingBench();
    b.position.set(x, y, z); b.rotation.y = yaw; scene.add(b);
    out.push({ group: b, x, y, z, yaw });
  }
  return out;
}
/* --- v26: crowd.glb people (Audience On Stage model) ------------------------------
   crowd.glb holds 12 sitting people and 10 talking people, each with its own 9.92 s glTF clip.
   buildCrowdProtos() normalises each person (feet / seat on the ground, facing +Z) and stores a
   clone-able prototype; makeCrowd() puts the sitters on real chairs and the talkers in groups
   on the sidewalk.  Every copy has its own AnimationMixer and starts at a random time. */
const CROWD_SCALE = 1.0;
const CHAIR_WOOD = new THREE.MeshStandardMaterial({ color: 0x9a6a3c, roughness: 0.8 });
const CHAIR_METAL = new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.6, roughness: 0.5 });
function buildCrowdProtos(gltf) {
  if (!gltf) return [];
  const clips = new Map(gltf.animations.map((c) => [c.name, c]));
  const out = [];
  for (const src of [...gltf.scene.children]) {
    const m = /^crowd_(\d+)$/.exec(src.name); if (!m) continue;
    const clip = clips.get('crowdClip_' + m[1]); if (!clip) continue;
    const kind = (src.userData && src.userData.crowdKind) || (+m[1] < 12 ? 'sit' : 'talk');
    gltf.scene.remove(src);
    const holder = new THREE.Group(); holder.add(src);
    const mixer = new THREE.AnimationMixer(src), act = mixer.clipAction(clip); act.play(); mixer.setTime(0);
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(src);
    let pel = null, lf = null, rf = null;
    src.traverse((o) => { if (!o.isBone) return; if (/Pelvis/.test(o.name)) pel = o; else if (/LFoot/.test(o.name)) lf = o; else if (/RFoot/.test(o.name)) rf = o; });
    if (!pel || !lf || !rf) continue;
    const P = pel.getWorldPosition(new THREE.Vector3());
    const F = lf.getWorldPosition(new THREE.Vector3()).add(rf.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    const anchor = kind === 'sit' ? P : F;             // sitters pivot on the hips (the chair), talkers on the feet
    const inner = new THREE.Group(); inner.add(src);
    inner.rotation.y = Math.PI;                        // the audience looks toward -Z; game characters look toward +Z
    inner.scale.setScalar(CROWD_SCALE);
    inner.position.set(CROWD_SCALE * anchor.x, -CROWD_SCALE * box.min.y, CROWD_SCALE * anchor.z);
    const hipH = CROWD_SCALE * (P.y - box.min.y);
    out.push({ name: src.name, kind, source: inner, clip, seatH: THREE.MathUtils.clamp(hipH - 0.06, 0.38, 0.55) });
  }
  console.log('crowd prototypes:', out.length, '(sit', out.filter((p) => p.kind === 'sit').length, ', talk', out.filter((p) => p.kind === 'talk').length, ')');
  return out;
}
function makeCrowdActor(proto) {
  const inner = cloneSkinned(proto.source);
  const a = new Actor('npc', inner, 'Citizen');      // Actor puts inner under a.root
  const mixer = new THREE.AnimationMixer(inner), action = mixer.clipAction(proto.clip);
  action.play(); action.time = Math.random() * proto.clip.duration; mixer.update(0);
  a.crowd = { proto, mixer, action, kind: proto.kind };
  a.heading = 0; a.speed = 0; a.mode = 'talk'; a.modeT = 0; a.timer = 0; a.crossCool = 99; a.wdT = 0; a.kvx = 0; a.kvz = 0; a.rt = undefined;
  return a;
}
function makeChair(seatH) {
  const g = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.48), CHAIR_WOOD); seat.position.set(0, seatH - 0.03, 0);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.42, 0.06), CHAIR_WOOD); back.position.set(0, seatH + 0.21, -0.21);
  const legH = Math.max(0.1, seatH - 0.06), legGeo = new THREE.BoxGeometry(0.055, legH, 0.055);
  g.add(seat, back);
  for (const [x, z] of [[-0.2, -0.18], [0.2, -0.18], [-0.2, 0.18], [0.2, 0.18]]) { const l = new THREE.Mesh(legGeo, CHAIR_METAL); l.position.set(x, legH / 2, z); g.add(l); }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}
// chair rows on the sidewalk, parallel to the kerb and facing the road (same search idea as the benches)
function placeChairRows(center, rowsCount = 3, perRow = 3) {
  const out = [], spacing = 0.72;
  for (let tries = 0; tries < 6000 && out.length < rowsCount; tries++) {
    const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * 24;
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - center.y) > 3) continue;
    if (surfaceAt(x, y, z) !== 'side' || streets.clearance(x, y, z, 5) < 2.6) continue;
    let yaw = null;
    for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const dx = Math.sin(ang), dz = Math.cos(ang), px = Math.cos(ang), pz = -Math.sin(ang);
      let ok = true;
      for (let i = 0; i < perRow && ok; i++) {
        const off = (i - (perRow - 1) / 2) * spacing, cx = x + px * off, cz = z + pz * off;
        if (surfaceAt(cx, y, cz) !== 'side' || surfaceAt(cx + dx * 2.1, y, cz + dz * 2.1) !== 'road' || surfaceAt(cx + dx * 3.3, y, cz + dz * 3.3) !== 'road') { ok = false; break; }
        const gy = walkY(cx, y + 1.5, cz, 8);
        if (gy === null || Math.abs(gy - y) > 0.15 || !spotFree(cx, gy, cz)) ok = false;
      }
      if (ok) { yaw = ang; break; }
    }
    if (yaw === null || out.some((b) => Math.hypot(b.x - x, b.z - z) < 9)) continue;
    const px = Math.cos(yaw), pz = -Math.sin(yaw);
    let propNear = false;
    for (let i = 0; i < perRow && !propNear; i++) {
      const off = (i - (perRow - 1) / 2) * spacing;
      for (let k = 0; k < 8; k++) { const aa = k * Math.PI / 4; if (blocked(x + px * off, y + 0.45, z + pz * off, Math.cos(aa), Math.sin(aa), 0.55)) { propNear = true; break; } }
    }
    if (propNear) continue;
    out.push({ x, y, z, yaw, spacing, perRow });
  }
  return out;
}
function makeCrowd(center) {
  const sitters = crowdProtos.filter((p) => p.kind === 'sit'), talkers = crowdProtos.filter((p) => p.kind === 'talk');
  if (!sitters.length) return [];
  const made = [], rows = placeChairRows(center, 3, 3);
  const boxGeo = new THREE.BoxGeometry(0.58, 0.92, 0.56), boxMat = new THREE.MeshBasicMaterial({ visible: false });
  let si = Math.floor(Math.random() * sitters.length);
  for (const row of rows) for (let i = 0; i < row.perRow; i++) {
    const off = (i - (row.perRow - 1) / 2) * row.spacing, px = Math.cos(row.yaw), pz = -Math.sin(row.yaw);
    const cx = row.x + px * off, cz = row.z + pz * off, proto = sitters[si++ % sitters.length];
    const chair = makeChair(proto.seatH); chair.position.set(cx, row.y, cz); chair.rotation.y = row.yaw; scene.add(chair);
    // one invisible solid box per chair: the player, cars and walkers cannot pass through the chair
    const col = new THREE.Mesh(boxGeo, boxMat); col.position.set(cx, row.y + 0.46, cz); col.rotation.y = row.yaw; col.updateMatrixWorld(true);
    col.geometry.computeBoundsTree(); worldMeshes.push(col); scene.add(col);
    const a = makeCrowdActor(proto); a.root.position.set(cx, row.y, cz); a.root.rotation.y = row.yaw; a.heading = row.yaw;
    setMode(a, 'sit', 9999); a.sitting = true; a.talking = false;
    scene.add(a.root); state.npcs.push(a); made.push(a);
  }
  if (talkers.length) {
    let ti = Math.floor(Math.random() * talkers.length);
    for (const count of [3, 2]) {
      let anchor = null;
      for (let k = 0; k < 60 && !anchor; k++) {
        const cand = sidewalkSpot(center, 9, 26, 2.2) || sidewalkSpot(center, 10, 40, 1.6);
        if (cand && rows.every((b) => Math.hypot(b.x - cand.x, b.z - cand.z) > 4.2)) anchor = cand;
      }
      if (!anchor) continue;
      const placed = [];
      for (let i = 0; i < count; i++) {
        let spot = null;
        for (const rad of [0.8, 1.0, 1.25, 1.5]) {
          for (let k = 0; k < 16 && !spot; k++) {
            const ang = i * Math.PI * 2 / count + 0.5 + k * Math.PI / 8, px = anchor.x + Math.cos(ang) * rad, pz = anchor.z + Math.sin(ang) * rad;
            const gy = walkY(px, anchor.y + 1.5, pz, 5);
            if (gy === null || Math.abs(gy - anchor.y) > 0.12 || surfaceAt(px, gy, pz) !== 'side' || !spotFree(px, gy, pz)) continue;
            if (rows.some((b) => Math.hypot(b.x - px, b.z - pz) < 2.6)) continue;
            if (placed.some((q) => Math.hypot(q.x - px, q.z - pz) < 0.9)) continue;
            spot = { x: px, y: gy, z: pz };
          }
          if (spot) break;
        }
        if (!spot) break;
        placed.push(spot);
        const proto = talkers[ti++ % talkers.length];
        const a = makeCrowdActor(proto); a.root.position.set(spot.x, spot.y, spot.z);
        setMode(a, 'talk', 9999); a.talking = true; a.talkAnchor = { x: anchor.x, z: anchor.z };
        a.heading = Math.atan2(anchor.x - spot.x, anchor.z - spot.z); a.root.rotation.y = a.heading;
        scene.add(a.root); state.npcs.push(a); made.push(a);
      }
    }
  }
  console.log('v26 crowd:', rows.length, 'chair rows,', made.filter((n) => n.sitting).length, 'seated,', made.filter((n) => n.talking).length, 'talkers');
  return made;
}

function arrangeCrowd(spawn, list = state.npcs) {
  const npcs = list; if (!npcs.length) return;
  let idx = 0;
  // people sitting on waiting benches (benches first, so the talking groups can keep clear of them)
  const newBenches = placeBenches(spawn);
  benches.push(...newBenches);
  const seats = [];
  for (const b of newBenches) for (const lx of [-0.62, 0, 0.62]) seats.push({ b, lx });
  const sitCount = Math.min(5, seats.length, npcs.length);
  for (let s = 0; s < sitCount; s++) {
    const n = npcs[idx++], { b, lx } = seats[s];
    const lz = -0.02, c = Math.cos(b.yaw), sn = Math.sin(b.yaw);   // a little forward on the seat
    const px = b.x + lx * c + lz * sn, pz = b.z - lx * sn + lz * c;
    // the hips sit on the wooden seat (top at +0.40 m, hip joint 0.115 above it) so the thighs lie
    // on the seat, the back rests against the backrest and the bent knees put the feet on the pavement
    const sc = n.root.children[0].scale.y;
    const hipOff = (n.limbs && n.limbs.hipY ? n.limbs.hipY : 0.45) * sc;
    n.root.position.set(px, b.y + 0.515 - hipOff, pz);
    n.root.rotation.y = b.yaw; n.heading = b.yaw;
    setMode(n, 'sit', 9999);
    n.sitting = true; n.talking = false;
  }
  // two conversation groups: three people and two people, on open sidewalk away from the benches
  const clearOfBenches = (p) => benches.every((b) => Math.hypot(b.x - p.x, b.z - p.z) > 3.1);
  for (const count of [3, 2]) {
    if (idx + count > npcs.length) break;
    let anchor = null;
    for (let k = 0; k < 40 && !anchor; k++) {
      const cand = sidewalkSpot(spawn, 9, 26, 2.0) || sidewalkSpot(spawn, 10, 40, 1.4);
      if (cand && clearOfBenches(cand)) anchor = cand;
    }
    if (!anchor) break;
    const members = npcs.slice(idx, idx + count); idx += count;
    const placedSpots = [];
    members.forEach((n, i) => {
      // look for a free place on a ring around the group centre; never share a spot with another member
      let spot = null;
      for (const rad of [0.75, 0.95, 1.2, 1.5]) {
        for (let k = 0; k < 12 && !spot; k++) {
          const ang = i * Math.PI * 2 / count + 0.4 + k * Math.PI / 6;
          const px = anchor.x + Math.cos(ang) * rad, pz = anchor.z + Math.sin(ang) * rad;
          const gy = walkY(px, anchor.y + 1.5, pz, 5);
          if (gy === null || Math.abs(gy - anchor.y) > 0.12 || surfaceAt(px, gy, pz) !== 'side' || !spotFree(px, gy, pz)) continue;
          if (placedSpots.some((q) => Math.hypot(q.x - px, q.z - pz) < 0.85)) continue;
          spot = { x: px, y: gy, z: pz };
        }
        if (spot) break;
      }
      if (!spot) {                                   // no room around the group: this person just walks instead
        placeOnSidewalk(n.root, spawn, 8, 55); setMode(n, 'walk', Math.random() * 3);
        n.talking = false; n.sitting = false; n.heading = Math.random() * Math.PI * 2; n.root.rotation.y = n.heading;
        return;
      }
      placedSpots.push(spot);
      n.root.position.set(spot.x, spot.y, spot.z);
      setMode(n, 'talk', 9999);
      n.talking = true; n.sitting = false;
      n.talkAnchor = { x: anchor.x, z: anchor.z };
      n.heading = Math.atan2(anchor.x - spot.x, anchor.z - spot.z);
      n.root.rotation.y = n.heading;
    });
  }
  // the rest stroll along the sidewalks and use the zebra crossings
  for (; idx < npcs.length; idx++) {
    const n = npcs[idx];
    setMode(n, 'walk', Math.random() * 3);
    n.speed = 1.15 + Math.random() * 0.75;
    n.crossCool = Math.random() * 2;
  }
}

function placeOnSidewalk(obj, center, rMin, rMax) {
  for (let t = 0; t < 400; t++) {
    const a = Math.random() * Math.PI * 2, r = rMin + Math.random() * (rMax - rMin);
    const x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
    const y = streets.streetY(x, z);
    if (y === null || Math.abs(y - center.y) > 3) continue;
    if (surfaceAt(x, y, z) !== 'side' || streets.clearance(x, y, z, 4) < 1.3) continue;
    const gy = walkY(x, y + 1.5, z, 5);
    if (gy === null || !spotFree(x, gy, z)) continue;
    obj.position.set(x, gy, z); return true;
  }
  placeNear(obj, center, rMin, rMax);
  return false;
}
function nearestSidewalk(p) {
  for (let rad = 1.5; rad <= 30; rad += 1.5) for (let k = 0; k < 16; k++) {
    const a = k * Math.PI / 8 + rad * 0.37, x = p.x + Math.cos(a) * rad, z = p.z + Math.sin(a) * rad;
    if (surfaceAt(x, p.y, z) === 'side') return { x, z };
  }
  return null;
}
function setMode(n, m, t = 0) {
  n.mode = m; n.modeT = 0; n.timer = t; n.rt = undefined;
  n.hereT = 0; n.saT = 0; n.pdT = 0;           // a new mode starts with fresh checks
  if (m !== 'sit') n.sitting = false;
  if (m !== 'talk') { n.talking = false; n.talkAnchor = null; }
}
// can the pedestrian keep walking this way on the sidewalk?
function sideAhead(n, hx, hz, dist) {
  const p = n.root.position;
  const ax = p.x + hx * dist, az = p.z + hz * dist;
  if (surfaceAt(ax, p.y, az) !== 'side') return false;
  const gw = walkY(ax, p.y + 0.9, az, 3);                              // a step, ledge or low prop ahead: not walkable
  if (gw === null || Math.abs(gw - p.y) > 0.3 || propOn(ax, p.y, az, gw)) return false;   // reuse the walkY result (one ray less)
  return !blocked(p.x, p.y + 0.9, p.z, hx, hz, dist + 0.3);
}
function straightOnSidewalk(p, ex, ez) {
  const dx = ex - p.x, dz = ez - p.z, L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
  for (let t = 1.2; t < L; t += 1.2) if (surfaceAt(p.x + ux * t, p.y, p.z + uz * t) !== 'side') return false;
  return !blocked(p.x, p.y + 0.9, p.z, ux, uz, L);
}
function carsNear(p, r) {
  for (const c of state.cars) if (Math.abs(c.userData.speed) > 2.5 && Math.hypot(c.position.x - p.x, c.position.z - p.z) < r) return true;
  return false;
}
// is another person (player or walker) standing in front of this walker?
function personAhead(n, hx, hz, dist) {
  const p = n.root.position;
  const test = (q, rad) => {
    const dx = q.x - p.x, dz = q.z - p.z, along = dx * hx + dz * hz;
    return along > 0.1 && along < dist + rad && Math.abs(dx * hz - dz * hx) < 0.6 + rad;
  };
  if (state.player !== n && !state.inCar && state.dead <= 0 && test(state.player.root.position, 0.4)) return true;
  for (const o of state.npcs) if (o !== n && !(o.dead > 0) && !(o.down > 0) && test(o.root.position, 0.4)) return true;
  return false;
}
// nearest standing person to a point inside radius r (returns that person's position, or null)
function personNear(x, z, r) {
  let best = null, bd = r * r;
  for (const n of state.npcs) {
    if (n.dead > 0 || n.down > 0) continue;
    const q = n.root.position, dx = q.x - x, dz = q.z - z, d2 = dx * dx + dz * dz;
    if (d2 < bd) { bd = d2; best = q; }
  }
  for (const o of copState.officers) {
    if (!o.actor || !o.actor.root.parent || o.dead > 0) continue;
    const q = o.actor.root.position, dx = q.x - x, dz = q.z - z, d2 = dx * dx + dz * dz;
    if (d2 < bd) { bd = d2; best = q; }
  }
  return best;
}
// walk toward a point; returns the distance left, or -1 when something blocks the way
function pedStep(n, tx, tz, speed, dt) {
  const p = n.root.position, dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz) || 0.001;
  const ux = dx / d, uz = dz / d, step = Math.min(speed * dt, d);
  n.heading = Math.atan2(ux, uz);
  // PERF: the wall / prop rays are cached for 0.1 s; the look-ahead covers the distance walked in that time
  n.pdT = (n.pdT === undefined ? 0 : n.pdT) - dt;
  if (n.pdT <= 0 || !n.pdDir || ux * n.pdDir[0] + uz * n.pdDir[1] < 0.999) {
    n.pdT = 0.1; n.pdDir = [ux, uz];
    const look = 0.4 + speed * 0.1;
    n.pdBlocked = blocked(p.x, p.y + 0.9, p.z, ux, uz, look) || propOn(p.x + ux * (look - 0.1), p.y, p.z + uz * (look - 0.1));
  }
  if (n.pdBlocked) return -1;
  p.x += ux * step; p.z += uz * step;
  return d - step;
}
function startSeek(n) {          // walk to the end of a nearby zebra crossing (reachable on the sidewalk)
  const p = n.root.position, cands = [];
  for (const cw of crosswalks) for (let end = 0; end < 2; end++) {
    const e = cwPoint(cw, end, 0), d = Math.hypot(e.x - p.x, e.z - p.z);
    if (d > 0.8 && d < 40) cands.push({ cw, end });
  }
  for (let k = 0; k < 6 && cands.length; k++) {
    const c = cands.splice(Math.floor(Math.random() * cands.length), 1)[0];
    const off = (Math.random() - 0.5) * 2.4, e = cwPoint(c.cw, c.end, off);
    if (straightOnSidewalk(p, e.x, e.z)) { setMode(n, 'seek'); n.cw = c.cw; n.cwEnd = c.end; n.cwOff = off; return true; }
  }
  n.crossCool = 4;
  return false;
}

// one step of a pedestrian's life. returns walking speed (for the animation)
function updateWalker(n, dt) {
  const r = n.root, p = r.position;
  n.modeT += dt;
  // PERF: the surface under the feet is a raycast; check it a few times a second, not every frame
  n.hereT = (n.hereT === undefined ? 0 : n.hereT) - dt;
  if (n.hereT <= 0) { n.hereT = 0.2; n.here = surfaceAt(p.x, p.y, p.z); }
  const here = n.here;
  let sp = 0;
  // watchdog: someone who is meant to be walking across the road but makes no progress (a car parked on the zebra,
  // a prop in the way) tries a different lane first, then gives up and is put back on a sidewalk. Nobody stands on the road.
  n.wdT = (n.wdT || 0) + dt;
  if (n.wdT >= 1.5) {
    if ((n.mode === 'seek' || n.mode === 'cross' || n.mode === 'return') && Math.hypot(p.x - (n.wdX ?? p.x), p.z - (n.wdZ ?? p.z)) < 0.35) {
      n.stuck = (n.stuck || 0) + 1;
      if (n.stuck >= 3) {
        n.stuck = 0; n.crossCool = 8;
        if (here !== 'side') placeOnSidewalk(r, p, 12, 40);
        setMode(n, 'walk', 1);
      } else if (n.mode !== 'return') n.cwOff = THREE.MathUtils.clamp(n.cwOff + (Math.random() < 0.5 ? -1 : 1) * 1.1, -1.7, 1.7);
    } else n.stuck = 0;
    n.wdT = 0; n.wdX = p.x; n.wdZ = p.z;
  }
  switch (n.mode) {
    case 'idle':                                  // standing around: only ever on the sidewalk
      if (here !== 'side') setMode(n, 'return');
      else if (n.modeT > n.timer) setMode(n, 'walk', 2);
      break;
    case 'walk': {                                // strolling along the sidewalk
      if (here !== 'side') { setMode(n, 'return'); break; }
      n.timer -= dt;
      if (n.timer <= 0) {
        n.timer = 3 + Math.random() * 5;
        const roll = Math.random();
        if (roll < 0.1) { setMode(n, 'idle', 1.5 + Math.random() * 2.5); break; }
        if (roll < 0.45 && n.crossCool <= 0 && crosswalks.length && startSeek(n)) break;
        n.heading += (Math.random() - 0.5) * 0.9;
      }
      const hx = Math.sin(n.heading), hz = Math.cos(n.heading);
      // PERF: the wall / kerb / prop rays ahead are re-checked ~8 times a second; the body still moves every frame
      n.saT = (n.saT === undefined ? 0 : n.saT) - dt;
      if (n.saT <= 0 || n.saH !== n.heading) {
        n.saH = n.heading; n.saT = 0.12;
        n.saOk = sideAhead(n, hx, hz, 1.1) && !personAhead(n, hx, hz, 0.95);
      }
      if (n.saOk) { p.x += hx * n.speed * dt; p.z += hz * n.speed * dt; sp = n.speed; }
      else {                                      // curb, wall or person ahead: turn and follow the pavement
        n.saT = 0; n.saH = null;
        const sgn = Math.random() < 0.5 ? 1 : -1; let turned = false;
        for (const a of [Math.PI / 2 * sgn, -Math.PI / 2 * sgn, Math.PI * 0.75 * sgn]) {
          const h = n.heading + a;
          if (sideAhead(n, Math.sin(h), Math.cos(h), 1.1) && !personAhead(n, Math.sin(h), Math.cos(h), 0.95)) { n.heading = h; turned = true; break; }
        }
        if (!turned) n.heading += Math.PI;
      }
      break;
    }
    case 'seek': {                                // heading for the zebra crossing
      const e = cwPoint(n.cw, n.cwEnd, n.cwOff);
      sp = n.speed * 1.1;
      const left = pedStep(n, e.x, e.z, sp, dt);
      if (left < 0 || n.modeT > 30) { n.crossCool = 8; setMode(n, 'walk', 2); sp = 0; }
      else if (left < 0.35) setMode(n, 'wait');
      break;
    }
    case 'wait': {                                // at the kerb: look both ways
      const e = cwPoint(n.cw, 1 - n.cwEnd, n.cwOff);
      n.heading = Math.atan2(e.x - p.x, e.z - p.z);
      if (!carsNear(p, 13) || n.modeT > 6) setMode(n, 'cross');
      break;
    }
    case 'cross': {                               // straight across, no stopping
      const e = cwPoint(n.cw, 1 - n.cwEnd, n.cwOff);
      sp = n.speed * 1.25 + 0.3;
      const left = pedStep(n, e.x, e.z, sp, dt);
      if (left >= 0 && left < 0.4) { n.crossCool = 10; setMode(n, 'walk', 3); }
      else if (left < 0 || n.modeT > 40) setMode(n, 'return');
      break;
    }
    case 'talk': {                                // standing in a group, facing the others
      if (here !== 'side') { setMode(n, 'return'); break; }
      if (n.talkAnchor) n.heading = Math.atan2(n.talkAnchor.x - p.x, n.talkAnchor.z - p.z);
      break;
    }
    case 'sit':                                   // seated on a waiting bench
      break;
    case 'return': {                              // somehow on the road (pushed, knocked down): get off it
      if (here === 'side') { setMode(n, 'walk', 1); break; }
      if (n.rt === undefined) n.rt = nearestSidewalk(p);
      if (!n.rt) { placeOnSidewalk(r, p, 20, 60); setMode(n, 'walk', 1); break; }
      sp = n.speed * 1.5;
      const left = pedStep(n, n.rt.x, n.rt.z, sp, dt);
      if (left < 0.3 || n.modeT > 12) { n.rt = undefined; n.modeT = 0; if (left < 0) { placeOnSidewalk(r, p, 20, 60); setMode(n, 'walk', 1); } }
      break;
    }
    default: setMode(n, 'walk', 1);
  }
  return sp;
}

function updateDeadNPC(n, dt, pp) {
  const r = n.root;
  n.dead -= dt;
  r.rotation.x = THREE.MathUtils.lerp(r.rotation.x, -Math.PI / 2, Math.min(1, dt * 10));
  if (!blocked(r.position.x, r.position.y + 0.5, r.position.z, n.kvx, n.kvz, 0.8)) { r.position.x += n.kvx * dt; r.position.z += n.kvz * dt; }
  const k = Math.max(0, 1 - 4 * dt); n.kvx *= k; n.kvz *= k;
  const gy = groundAt(r.position.x, r.position.y + 0.8, r.position.z, 20);
  if (gy !== null) r.position.y = THREE.MathUtils.lerp(r.position.y, gy, Math.min(1, dt * 10));
  if (n.dead <= 0) {                             // dead people never get up: a new person appears far away
    n.sitting = false; n.talking = false; n.talkAnchor = null; n.angry = n.punches = 0;
    placeOnSidewalk(r, pp, 35, 70);
    r.rotation.x = 0; n.down = 0; n.kvx = n.kvz = 0; n.crossCool = 4; n.heading = Math.random() * Math.PI * 2;
    if (n.crowd) {                               // crowd.glb person has no walk clip: come back talking on the sidewalk
      setMode(n, 'talk', 9999); n.talking = true; n.talkAnchor = { x: r.position.x + 1.2, z: r.position.z + 0.5 };
      n.heading = Math.atan2(1.2, 0.5); r.rotation.y = n.heading;
    } else setMode(n, 'walk', 1.5);
  } else n.animate(dt, 0);
}
// an angry person runs at you and punches until you get away, drive off or go down
function fightBack(n, dt) {
  const r = n.root, t = state.player.root.position;
  n.angry -= dt; n.hitT = (n.hitT || 0) - dt;
  const dx = t.x - r.position.x, dz = t.z - r.position.z, d = Math.hypot(dx, dz) || 0.001;
  if (state.dead > 0 || (d > 30 && !n.gang)) { if (!n.gang) n.angry = 0; return 0; }
  n.heading = Math.atan2(dx, dz);
  if (state.inCar) return 0;
  if (d > 1.3) {
    const v = 4.2 * dt, mx = dx / d * v, mz = dz / d * v;
    if (blocked(r.position.x, r.position.y + 0.9, r.position.z, mx, mz, v + 0.35)) return 0;
    r.position.x += mx; r.position.z += mz;
    const gy = groundAt(r.position.x, r.position.y + 0.8, r.position.z, 10); if (gy !== null) r.position.y = gy;
    return 4.2;
  }
  if (n.hitT <= 0) { n.hitT = n.gang ? 1.4 : 1.1; n.attack = n.attackDur = 0.38; sfx.at('punchHit', t); damagePlayer(n.gang ? 6 : 8); }
  return 0;
}
function updateNPCs(dt) {
  const pp = (state.inCar || state.player.root).position;
  const list = state.npcs;
  for (let i = 0; i < list.length; i++) {
    const n = list[i], r = n.root;
    if (n.dead > 0) { updateDeadNPC(n, dt, pp); continue; }
    // far from the player: move this person to a sidewalk near the player.  v21: only people on the SAME map
    // are moved, so the people of the other map stay where they are and keep walking there.
    if (!n.crowd && r.position.distanceTo(pp) > 90 && (!MAP_SEAM || (r.position.x < MAP_SEAM) === (pp.x < MAP_SEAM))) {
      n.sitting = false; n.talking = false; n.talkAnchor = null;
      const hub = (state.spawn2 && Math.abs(pp.x - state.spawn2.x) < Math.abs(pp.x - state.spawn.x)) ? state.spawn2 : state.spawn;
      placeOnSidewalk(r, hub, 25, 60); setMode(n, 'walk', 2);
    }
    const down = updateDown(n, dt);
    n.crossCool -= dt;
    let sp = 0;
    if (!down) {
      if (n.crowd) {                              // v26: crowd.glb people stay at their chair / talk group
        if (n.talking && n.talkAnchor) n.heading = Math.atan2(n.talkAnchor.x - r.position.x, n.talkAnchor.z - r.position.z);
        const ax = r.position.x - pp.x, az = r.position.z - pp.z;
        n.crowd.awake = ax * ax + az * az < 3600;     // far crowd animation is paused (too far to see it move)
        sp = 0;
      } else if (n.angry > 0) sp = fightBack(n, dt);
      else if (n.stay) sp = 0;
      else {
        // The body moves every frame (smooth walking). The raycasts inside updateWalker (kerb, wall, prop,
        // ground) are cached inside it, so they run ~8 times a second per person instead of every frame.
        sp = updateWalker(n, dt);
      }
      let d = n.heading - r.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d)); r.rotation.y += d * Math.min(1, dt * 6);
    }
    // cars: a slow bump turns them away, a fast hit is deadly (patrol cars and the AI ambulance never run people down)
    const hit = n.sitting ? { speed: 0, dx: 0, dz: 0, car: null } : pushPersonOutOfCars(r.position, 0.35);   // v31: seated people stay on their chair
    const copCar = hit.car && hit.car.userData.police && !hit.car.userData.stolen;
    const safeCar = copCar || (hit.car && hit.car.userData.ambulance && hit.car !== state.inCar);
    if (hit.speed > 3.5 && !down && !(n.stay && !n.gang)) {
      if (safeCar) hit.car.userData.speed *= 0.35;
      else {
        sfx.at('crash', r.position, 0.5); sfx.at('thud', r.position, 1);
        killNPC(n, hit.dx, hit.dz, Math.min(hit.speed * 0.6, 9));
        if (hit.car) hit.car.userData.speed *= 0.85;
        if (hit.car === state.inCar) addWanted(1);   // your hit and run = wanted
      }
    } else if (hit.speed > 0 && !down && n.mode === 'walk') n.heading += Math.PI * 0.7;
    // people don't overlap each other (seated people stay on their seat)
    if (!n.sitting) for (let j = i + 1; j < list.length; j++) if (!(list[j].dead > 0) && !list[j].sitting) separatePeople(list[j].root.position, r.position, 0.35, 0.35, 0.5);
    if (!n.sitting && !(n.dead > 0) && Math.abs(r.position.x - pp.x) < 45 && Math.abs(r.position.z - pp.z) < 45) {
      // PERF: pushing out of props costs 24 rays, so each person checks a few times a second, not every frame
      n.pushT = (n.pushT === undefined ? Math.random() * 0.5 : n.pushT) - dt;
      if (n.pushT <= 0) {
        n.pushT = 0.5 + Math.random() * 0.2;
        if (n.pushX === undefined || Math.abs(r.position.x - n.pushX) + Math.abs(r.position.z - n.pushZ) > 0.05) {
          n.pushX = r.position.x; n.pushZ = r.position.z; pushOutOfWorld(r.position, 0.5);   // still standing still: nothing can have changed
        }
      }
    }
    if (!n.sitting) {
      // PERF: ground height is re-sampled a few times a second per person, smoothed every frame
      n.gyT = (n.gyT === undefined ? Math.random() * 0.25 : n.gyT) - dt;
      if (n.gyT <= 0) { n.gyT = 0.25 + Math.random() * 0.15; const gy = pedGround(r.position.x, r.position.y, r.position.z); if (gy !== null) n.gy = gy; }
      if (n.gy !== undefined) r.position.y = THREE.MathUtils.lerp(r.position.y, n.gy, Math.min(1, dt * 10));
    }
    n.animate(dt, sp * 2);
  }
}

let lastPrompt = null;
function setPrompt(t) {
  t = t || '';
  if (t === lastPrompt) return;            // PERF: no DOM write when the prompt text did not change
  lastPrompt = t; const p = $('prompt'); p.style.display = t ? 'block' : 'none'; p.textContent = t;
}

const _focus = new THREE.Vector3(), _raw = new THREE.Vector3(), _pivot = new THREE.Vector3(), _desired = new THREE.Vector3(), _cdir = new THREE.Vector3();
let camReady = false, camLen = 5.5, camBlockers = null;
function updateCamera(dt) {
  if (zoomDir) state.camDist = THREE.MathUtils.clamp(state.camDist + zoomDir * dt * 8, 2.5, 12);
  /* Centred third-person camera. Why it used to shake while driving: the camera chased the car with a
     frame-rate dependent lag (1.6 m behind at top speed, changing every frame), the car height jumped over
     bumps and props, and thin poles kept pulling the camera in and out. Now:
       - the focus point follows the car EXACTLY sideways (no lag to wobble) and smoothly in height,
       - the camera sits at a fixed offset from that focus, so nothing "swims",
       - only walls push the camera in (and it eases back out slowly), never lamp posts or railings. */
  const inCar = !!state.inCar;
  const onBike = inCar && state.inCar.userData.bike;
  const target = inCar ? state.inCar.position : state.player.root.position;
  _raw.copy(target); _raw.y += onBike ? 1.45 : inCar ? 1.6 : 1.5;                                  // head / roof
  if (!camReady || _focus.distanceToSquared(_raw) > 900) { _focus.copy(_raw); camReady = true; }
  _focus.x = _raw.x; _focus.z = _raw.z;
  _focus.y += (_raw.y - _focus.y) * (1 - Math.exp(-dt * (inCar ? 4 : 12)));
  const dist = state.camDist * (onBike ? 1.15 : inCar ? 1.5 : 1);
  const cp = Math.cos(state.camPitch), sp = Math.sin(state.camPitch);
  const lift = inCar ? 0.3 : 0.55;
  _pivot.set(_focus.x, _focus.y + lift, _focus.z);
  _desired.set(_pivot.x + Math.sin(state.camYaw) * cp * dist, _pivot.y + sp * dist, _pivot.z + Math.cos(state.camYaw) * cp * dist);
  // pull the camera in if a wall is between the player's head and the camera
  _cdir.copy(_desired).sub(_focus); const len = _cdir.length(); _cdir.normalize();
  let want = len;
  ray.set(_focus, _cdir); ray.near = 0; ray.far = len;
  const h = ray.intersectObjects(inCar && camBlockers && camBlockers.length ? camBlockers : worldMeshes, false)[0];
  if (h) want = Math.max(0.8, h.distance - 0.3);
  if (!inCar && want >= len) want = len;
  if (want < camLen || Math.abs(len - camLen) > 6) camLen = Math.min(want, len);          // walls: instantly
  else camLen += Math.min(want - camLen, dt * 5);                                        // free space: ease back out
  _desired.copy(_focus).addScaledVector(_cdir, Math.min(camLen, len));
  if (inCar) camera.position.copy(_desired);
  else camera.position.lerp(_desired, 1 - Math.exp(-dt * 20));
  camera.lookAt(_pivot);
  // sun follows player for shadows
  const sp2 = snapToShadowTexel(_focus);
  sun.target.position.copy(sp2);
  sun.position.copy(sp2).add(SUN_OFFSET);
  sun.target.updateMatrixWorld();
  if (aoLight.visible) {                       // keep the ambient-occlusion shadow light over the player
    aoLight.target.position.copy(sp2);
    aoLight.position.copy(sp2).add(AO_OFFSET);
    aoLight.target.updateMatrixWorld();
  }
}

const rnd01 = (a, b) => a + Math.random() * (b - a);

/* ---------------- sound: engine, siren, traffic, crowd ---------------- */
const _ls = new THREE.Vector3();
function updateAudio(dt) {
  camera.updateMatrixWorld();
  sfx.setListener(camera);
  const car = state.inCar;
  if (car) {
    const u = car.userData, sp = Math.abs(u.speed) / (u.maxSpeed || CFG.carMax);
    const th = Math.abs((keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0) - stick.y);
    const steer = Math.abs((keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0) - stick.x);
    const skid = keys.Space && Math.abs(u.speed) > 6 ? 1 : Math.max(0, (steer * sp - 0.55) * 2.5);
    sfx.drive(sp, Math.min(1, th), skid);
  }
  // siren: the nearest car with flashing lights
  let sirenLevel = 0, sirenPan = 0;
  for (const c of state.cars) {
    const u = c.userData; if (!u.police) continue;
    if (!((u.ai && u.officer) || (u.stolen && c === state.inCar))) continue;
    const d = c.position.distanceTo(camera.position);
    const lv = c === state.inCar ? 0.55 : Math.pow(Math.max(0, 1 - d / 120), 1.5);
    if (lv > sirenLevel) {
      sirenLevel = lv;
      _ls.copy(c.position).sub(camera.position);
      sirenPan = c === state.inCar ? 0 : THREE.MathUtils.clamp((_ls.x * camera.matrixWorld.elements[0] + _ls.z * camera.matrixWorld.elements[2]) / (d || 1), -1, 1) * 0.8;
    }
  }
  sfx.siren(sirenLevel, sirenPan);
  // ambulance siren: while you drive the van, or while the AI ambulance is out on a call
  let ambLevel = 0, ambPan = 0;
  if (amb.car && !amb.car.userData.destroyed && (state.inCar === amb.car || amb.active)) {
    if (state.inCar === amb.car) ambLevel = 0.62;
    else {
      const d = amb.car.position.distanceTo(camera.position);
      ambLevel = Math.pow(Math.max(0, 1 - d / 140), 1.5);
      _ls.copy(amb.car.position).sub(camera.position);
      ambPan = THREE.MathUtils.clamp((_ls.x * camera.matrixWorld.elements[0] + _ls.z * camera.matrixWorld.elements[2]) / (d || 1), -1, 1) * 0.8;
    }
  }
  sfx.ambSiren(ambLevel, ambPan);
  // distant traffic and the murmur of people talking
  const me = (car || state.player.root).position;
  let traffic = 0, murmur = 0;
  for (const c of state.cars) {
    if (c === car || Math.abs(c.userData.speed) < 1) continue;
    const d = c.position.distanceTo(me); if (d < 60) traffic += 1 - d / 60;
  }
  for (const n of state.npcs) if (n.talking && !(n.dead > 0)) { const d = n.root.position.distanceTo(me); if (d < 14) murmur += 1 - d / 14; }
  sfx.ambience(Math.min(1, traffic * 0.6), Math.min(1, murmur * 0.5));
}

/* ---------------- health, weapons and fighting ---------------- */
function makePistol() {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x3d434c, metalness: 0.85, roughness: 0.3 });
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.17, 0.09), metal);
  const slide = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.3), metal);
  slide.position.set(0, 0.1, 0.12);
  grip.rotation.x = -0.22;
  g.add(grip, slide);
  g.position.set(-0.2, 1.36, 0.5);    // in the right hand (this rig's right side is -X), arm raised
  g.scale.setScalar(0.85);
  g.visible = false;
  return g;
}
function showWeaponHud() {
  const el = $('wpn');
  if (el) el.textContent = state.weapon === 'pistol' ? 'PISTOL' : state.weapon === 'bomb' ? 'BOMB' : 'FISTS';
  const bw = $('bWpn');                     // touch button shows the weapon in your hands
  if (bw) bw.textContent = state.weapon === 'pistol' ? 'PISTOL' : state.weapon === 'bomb' ? 'BOMB' : 'FIST';
}
function cycleWeapon() { const order = ['fist', 'pistol', 'bomb']; setWeapon(order[(order.indexOf(state.weapon) + 1) % order.length]); }
function setWeapon(w) {
  if (state.weapon !== w) sfx.play('switchWeapon');
  state.weapon = w;
  state.actors.forEach((a) => {
    const on = w === 'pistol' && a === state.player;
    if (a.gun) a.gun.visible = on;
    a.aim = on;
  });
  showWeaponHud();
}
function damagePlayer(n) {
  if (state.dead > 0 || n <= 0) return;
  state.health = Math.max(0, state.health - n);
  state.hurt = 0.35;
  if (state.health > 0) sfx.play('hurt', Math.min(1.2, 0.5 + n / 20));
  if (state.health <= 0) die();
}
/* ---------------- dying and being arrested ----------------
   Dead (bomb, car, crash, bullets ...)  -> you wake up at the hospital.
   Caught by the police (BUSTED)         -> you are released from the police station.   */
const REVIVE = { hospital: { x: -0.6, z: -9, yaw: Math.PI / 2 }, station: { x: -4.2, z: 16, yaw: Math.PI / 2 } };
const bust = { t: 0, officer: null };
function fadeScreen(on) { const f = $('fade'); if (f) f.style.opacity = on ? 1 : 0; }
function die(cause = 'dead') {
  if (state.dead > 0) return;
  if (state.inCar) exitCar();
  state.dead = 99; state.deadCause = cause;
  bust.t = 0; bust.officer = null; setBust(0);
  sfx.play(cause === 'busted' ? 'wanted' : 'wasted');
  if (state.player.down <= 0 || cause === 'busted') knockDown(state.player, 0, 0, 0, cause === 'busted' ? 2.4 : 2.6);
  showBanner(cause === 'busted' ? 'BUSTED' : 'WASTED', cause === 'busted' ? '#4aa3ff' : '#ff5252');
  copState.wanted = 0; copState.timer = 0; removeCops();
  setTimeout(() => fadeScreen(true), 1500);
  setTimeout(() => reviveAt(cause), 2300);
}
function reviveAt(cause) {
  const spot = cause === 'busted' ? REVIVE.station : REVIVE.hospital;
  const r = state.player.root;
  r.position.set(spot.x, spot.y !== undefined ? spot.y : r.position.y, spot.z);
  const gy = groundAt(spot.x, 40, spot.z, 120);
  if (gy !== null) r.position.y = gy;
  r.rotation.set(0, spot.yaw, 0);
  state.player.down = 0; state.player.kvx = state.player.kvz = 0;
  state.vy = 0; state.grounded = true; state.hitCd = 0; state.hurt = 0;
  state.health = state.maxHealth; state.dead = 0;
  state.camYaw = spot.yaw + Math.PI; camReady = false;
  state.player.animate(0, 0);
  sfx.play('respawn');
  setTimeout(() => fadeScreen(false), 150);
  showBanner(cause === 'busted' ? 'RELEASED' : 'REVIVED', cause === 'busted' ? '#4aa3ff' : '#43d17a');
  toast(cause === 'busted' ? 'You were arrested and released from the police station.' : 'You woke up at the hospital. The doctors patched you up.');
}
function setBust(k) {                            // arrest progress bar (0 = hidden)
  let el = $('bust');
  if (!el) return;
  el.style.display = k > 0 ? 'block' : 'none';
  if (k > 0) el.querySelector('i').style.width = Math.min(100, k * 100) + '%';
}
// A police officer who reaches you while you walk, stand still or ride slowly arrests you. Running or driving away breaks free.
function updateBusted(dt) {
  if (state.dead > 0 || copState.wanted <= 0) { if (bust.t) { bust.t = 0; setBust(0); } return; }
  const me = (state.inCar || state.player.root).position;
  const spd = state.inCar ? Math.abs(state.inCar.userData.speed) : (state.pSpeed || 0);
  let near = 0;
  for (const o of copState.officers) {
    if (o.dead > 0 || o.actor.down > 0 || !o.actor.root.parent) continue;
    if (Math.hypot(o.actor.root.position.x - me.x, o.actor.root.position.z - me.z) < 2.4 && Math.abs(o.actor.root.position.y - me.y) < 2.2) near++;
  }
  if (near && spd < 4.6) bust.t += dt * (0.75 + 0.25 * near); else bust.t = Math.max(0, bust.t - dt * 1.6);
  setBust(bust.t / 1.6);
  if (bust.t >= 1.6) die('busted');
}
function updateVitals(dt) {
  if (state.cool > 0) state.cool = Math.max(0, state.cool - dt);
  if (state.aimHold > 0) state.aimHold = Math.max(0, state.aimHold - dt);
  if (state.hurt > 0) state.hurt = Math.max(0, state.hurt - dt);
  if (state.hitCd > 0) state.hitCd = Math.max(0, state.hitCd - dt);
  if (state.dead <= 0 && state.hurt <= 0 && state.health < state.maxHealth) state.health = Math.min(state.maxHealth, state.health + 3 * dt);
  const hp = $('hp');
  if (hp) {
    hp.style.width = (state.health / state.maxHealth) * 100 + '%';
    hp.style.background = state.health > 55 ? '#43d17a' : state.health > 25 ? '#ffc447' : '#ff5252';
  }
  const hurt = $('hurt');
  if (hurt) hurt.style.opacity = state.hurt > 0 ? Math.min(0.55, state.hurt * 1.2) : 0;
  const cross = $('cross');
  if (cross) cross.style.display = state.inCar || state.dead > 0 ? 'none' : 'block';
}

function attack() {
  if (state.inCar || state.dead > 0 || state.cool > 0) return;
  if (state.weapon === 'pistol') shoot();
  else if (state.weapon === 'bomb') throwBomb();
  else punch();
}
function punch() {
  const p = state.player.root;
  state.player.attack = state.player.attackDur = 0.38;
  state.cool = 0.4;
  sfx.play('whoosh');
  const fx0 = Math.sin(p.rotation.y), fz0 = Math.cos(p.rotation.y);
  let hit = 0;
  for (const n of state.npcs) {
    if (n.down > 0) continue;
    const dx = n.root.position.x - p.position.x, dz = n.root.position.z - p.position.z;
    const d = Math.hypot(dx, dz) || 0.001;
    if (d > 2.3 || (dx * fx0 + dz * fz0) / d < 0.3) continue;   // must stand in front of you
    knockDown(n, dx / d, dz / d, 3.4, 2.4);
    const now = performance.now();
    n.punches = now - (n.punchedAt || 0) < 8000 ? (n.punches || 0) + 1 : 1; n.punchedAt = now;
    if (n.punches >= 2 && !n.gang) { n.angry = 20; n.sitting = false; n.talking = false; n.talkAnchor = null; n.mode = 'walk'; }
    sfx.at('punchHit', n.root.position);
    hit++;
    if (hit >= 2) break;
  }
  for (const o of copState.officers) {
    if (o.dead > 0 || o.actor.down > 0) continue;
    const dx = o.actor.root.position.x - p.position.x, dz = o.actor.root.position.z - p.position.z;
    const d = Math.hypot(dx, dz) || 0.001;
    if (d > 2.3 || (dx * fx0 + dz * fz0) / d < 0.3) continue;
    hurtOfficer(o, 1, dx / d, dz / d, 3.4);
    sfx.at('punchHit', o.actor.root.position);
    hit++;
  }
}
const _aim = new THREE.Vector3();
function raySphere(o, d, c, r) {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  if (-b - s > 0) return -b - s;
  return -b + s > 0 ? -b + s : null;
}
function rayCar(origin, dir, car) {              // ray against the car's oriented body box
  const c = Math.cos(car.rotation.y), s = Math.sin(car.rotation.y);
  const wx = origin.x - car.position.x, wz = origin.z - car.position.z;
  const o = [wx * c - wz * s, origin.y - car.position.y, wx * s + wz * c];
  const d = [dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c];
  const bk = car.userData.bike;
  const half = bk ? [0.4, 0.6, car.userData.halfLen] : [1.0, 0.85, car.userData.halfLen || 2.2], cen = [0, bk ? 0.6 : 0.85, 0];
  let tmin = 0, tmax = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = cen[i] - half[i], hi = cen[i] + half[i];
    if (Math.abs(d[i]) < 1e-6) { if (o[i] < lo || o[i] > hi) return null; continue; }
    let t1 = (lo - o[i]) / d[i], t2 = (hi - o[i]) / d[i];
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return tmin > 0 ? tmin : (tmax > 0 ? tmax : null);
}
function spark(pos) {
  const f = new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 5), new THREE.MeshBasicMaterial({ color: 0xffc56b, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  f.position.copy(pos); scene.add(f);
  fx.push({ obj: f, life: 0.12, max: 0.12, grow: 3 });
}
function damageCar(car, dmg, hitPoint) {
  const u = car.userData; if (u.destroyed || u.ambulance) return;      // the ambulance is indestructible
  if (u.hp === undefined) u.hp = CAR_HP;
  u.hp -= dmg;
  if (u.hp <= 0) { blowUpCar(car); return; }
  if (hitPoint) { spark(hitPoint); sfx.at('ricochet', hitPoint, 0.9); sfx.at('scrape', hitPoint, 0.6); }
}
function blowUpCar(car) {
  const u = car.userData; if (u.destroyed) return;
  u.destroyed = true; u.hp = 0;
  const pos = car.position.clone(); pos.y += 0.9;
  if (state.inCar === car) exitCar();
  scene.remove(car);
  let i = state.cars.indexOf(car); if (i >= 0) state.cars.splice(i, 1);
  i = copState.cops.indexOf(car); if (i >= 0) copState.cops.splice(i, 1);
  explode(pos);
}
function shoot() {
  state.cool = 0.22;
  camera.getWorldDirection(_aim);
  const origin = camera.position.clone();
  const p = state.player.root;
  p.rotation.y = Math.atan2(_aim.x, _aim.z); state.aimHold = 1.5;       // turn to face where the crosshair points
  state.player.raise = 0.9; state.player.recoil = 1;                   // raise the pistol arm now, so the shot starts at the muzzle
  state.player.animate(0, 0);
  p.updateMatrixWorld(true);
  const gunPos = state.player.gun.localToWorld(new THREE.Vector3(0, 0.1, 0.3));
  ray.set(origin, _aim); ray.near = 0; ray.far = 120;
  const wall = ray.intersectObjects(worldMeshes, false)[0];
  let reach = wall ? wall.distance : 120, best = null, bestOfficer = null, bestCar = null;
  for (const n of state.npcs) {
    if (n.dead > 0) continue;
    const c = n.root.position.clone(); c.y += 1.0;
    const t = raySphere(origin, _aim, c, 0.55);
    if (t !== null && t > 0.5 && t < reach) { best = n; bestOfficer = null; bestCar = null; reach = t; }
  }
  for (const o of copState.officers) {
    if (o.dead > 0) continue;
    const c = o.actor.root.position.clone(); c.y += 1.0;
    const t = raySphere(origin, _aim, c, 0.55);
    if (t !== null && t > 0.5 && t < reach) { best = null; bestOfficer = o; bestCar = null; reach = t; }
  }
  for (const car of [...state.cars]) {
    if (car.userData.destroyed) continue;
    const t = rayCar(origin, _aim, car);
    if (t !== null && t > 0.5 && t < reach) { best = null; bestOfficer = null; bestCar = car; reach = t; }
  }
  const hitPoint = origin.clone().addScaledVector(_aim, reach);
  sfx.play('pistol');
  if (!best && !bestOfficer && !bestCar) sfx.at('ricochet', hitPoint, 0.7);
  addTracer(gunPos, hitPoint);
  muzzleFlash(gunPos);
  if (best) { killNPC(best, _aim.x, _aim.z, 5); addWanted(2); }
  if (bestOfficer) { sfx.at('bodyHit', bestOfficer.actor.root.position); hurtOfficer(bestOfficer, 1, _aim.x, _aim.z, 4, false); }   // 3 bullets: 2 hits keep him on his feet, the 3rd kills
  if (bestCar) damageCar(bestCar, 1, hitPoint);
}
function addTracer(from, to, color = 0xffe08a) {
  const g = new THREE.BufferGeometry().setFromPoints([from, to]);
  const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 });
  const l = new THREE.Line(g, m); l.frustumCulled = false; scene.add(l);
  fx.push({ obj: l, life: 0.09, max: 0.09 });
}
function muzzleFlash(pos) {
  const f = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd970, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  f.position.copy(pos); scene.add(f);
  fx.push({ obj: f, life: 0.07, max: 0.07, grow: 2 });
}
function throwBomb() {
  const p = state.player.root;
  state.player.attack = state.player.attackDur = 0.4;
  state.cool = 0.6;
  camera.getWorldDirection(_aim); p.rotation.y = Math.atan2(_aim.x, _aim.z); state.aimHold = 1;
  const fx0 = Math.sin(p.rotation.y), fz0 = Math.cos(p.rotation.y);
  const b = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.4, roughness: 0.55 }));
  b.position.set(p.position.x + fx0 * 0.7, p.position.y + 1.15, p.position.z + fz0 * 0.7);
  b.userData.vel = new THREE.Vector3(fx0 * 8, 4.2, fz0 * 8);
  b.userData.fuse = 2.4; b.userData.tick = 2.4;
  sfx.play('throw');
  b.castShadow = true;
  scene.add(b); bombs.push(b);
}
function updateBombs(dt) {
  for (let i = bombs.length - 1; i >= 0; i--) {
    const b = bombs[i], u = b.userData;
    u.vel.y -= 20 * dt;
    b.position.addScaledVector(u.vel, dt);
    b.rotation.x += dt * 5;
    const gy = groundAt(b.position.x, b.position.y + 1, b.position.z, 6);
    if (gy !== null && b.position.y < gy + 0.16) {
      b.position.y = gy + 0.16;
      if (Math.abs(u.vel.y) < 1.2) u.vel.set(0, 0, 0);
      else { u.vel.y *= -0.35; u.vel.x *= 0.6; u.vel.z *= 0.6; sfx.at('bounce', b.position); }
    }
    u.fuse -= dt;
    if (u.fuse <= u.tick && u.fuse > 0) { sfx.at('fuse', b.position, 0.9); u.tick -= u.fuse > 1 ? 0.4 : 0.15; }
    if (u.fuse <= 0) { scene.remove(b); bombs.splice(i, 1); explode(b.position.clone()); }
  }
}
function explode(pos) {
  sfx.at('explosion', pos);
  const flash = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffa030, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
  flash.position.copy(pos); flash.scale.setScalar(1.4); scene.add(flash);
  fx.push({ obj: flash, life: 0.5, max: 0.5, grow: 6 });
  const light = new THREE.PointLight(0xff9a3c, 40, 30, 2);
  light.position.copy(pos).add(new THREE.Vector3(0, 1.2, 0)); scene.add(light);
  fx.push({ light, life: 0.45, max: 0.45, base: 40 });
  let killed = 0;                                   // police only come if somebody actually dies
  for (const n of state.npcs) {
    const d = n.root.position.distanceTo(pos);
    if (d > 7.5 || n.dead > 0) continue;
    const dx = (n.root.position.x - pos.x) / (d || 1), dz = (n.root.position.z - pos.z) / (d || 1);
    killNPC(n, dx, dz, 12 * (1 - d / 7.5) + 2);
    killed++;
  }
  for (const o of copState.officers) {
    const d = o.actor.root.position.distanceTo(pos);
    if (d > 7.5 || o.dead > 0) continue;
    const dx = (o.actor.root.position.x - pos.x) / (d || 1), dz = (o.actor.root.position.z - pos.z) / (d || 1);
    hurtOfficer(o, 3, dx, dz, 10 * (1 - d / 7.5) + 2);
  }
  for (const c of [...state.cars]) {
    if (c.userData.destroyed) continue;
    const d = c.position.distanceTo(pos);
    if (d > 9) continue;
    c.position.x += (c.position.x - pos.x) / (d || 1) * 0.4;
    c.position.z += (c.position.z - pos.z) / (d || 1) * 0.4;
    damageCar(c, Math.round(8 * (1 - d / 9)), null);
  }
  const dp = state.player.root.position.distanceTo(pos);
  if (!state.inCar && dp < 6) damagePlayer((1 - dp / 6) * 55);
  if (killed) addWanted(2);
}
function updateFx(dt) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const e = fx[i];
    e.life -= dt;
    const k = Math.max(0, e.life / e.max);
    if (e.obj) {
      if (e.grow) e.obj.scale.setScalar(0.4 + (1 - k) * e.grow);
      if (e.obj.material) e.obj.material.opacity = k;
    }
    if (e.light) e.light.intensity = (e.base || 40) * k;
    if (e.life <= 0) {
      if (e.obj) { scene.remove(e.obj); e.obj.geometry.dispose(); e.obj.material.dispose(); }
      if (e.light) { scene.remove(e.light); e.light.dispose(); }
      fx.splice(i, 1);
    }
  }
}

/* ---------------- settings: apply the chosen graphics options ---------------- */
function recreateRenderer() {                 // anti-aliasing can only be changed by building a new WebGL renderer
  const old = renderer, oldCanvas = canvas;
  if (document.pointerLockElement === oldCanvas && document.exitPointerLock) { try { document.exitPointerLock(); } catch (e) {} }
  disposePost(); envMap = null; scene.environment = null;
  try { old.dispose(); if (old.forceContextLoss) old.forceContextLoss(); } catch (e) {}
  if (oldCanvas && oldCanvas.parentNode) oldCanvas.parentNode.removeChild(oldCanvas);
  renderer = createRenderer(rendererAA);
  canvas = renderer.domElement;
  document.body.insertBefore(canvas, document.body.firstChild);
  sun.shadow.map = null; aoLight.shadow.map = null;
  resDirty = true;
}
let lastShadowKey = '';
function applyShadows() {
  const level = settings.shadows, on = level !== 'off';
  const size = level === 'high' ? SHADOW_MAP : (isTouch ? 512 : 1024);
  renderer.shadowMap.enabled = on;
  renderer.shadowMap.type = level === 'low' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  sun.castShadow = on;
  if (sun.shadow.mapSize.x !== size) {
    sun.shadow.mapSize.set(size, size);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  }
  const key = level + '|' + rendererAA;
  if (key !== lastShadowKey) {               // shadow shaders must be rebuilt when shadows are turned on/off or change type
    lastShadowKey = key;
    renderer.shadowMap.needsUpdate = true;
    scene.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) if (m) m.needsUpdate = true;
    });
  }
}
function applyTextures() {                    // texture quality = sharpness at an angle (anisotropic filtering)
  const a = settings.textures === 'low' ? 1 : settings.textures === 'medium' ? 2 : Math.min(16, MAX_ANISO || 16);   // v31: sharper ground and walls at a distance
  scene.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
        const t = m[k];
        if (t && t.anisotropy !== a) { t.anisotropy = a; t.needsUpdate = true; }
      }
    }
  });
}
function applyView() {
  const v = { near: { n: 55, f: 160, c: 260 }, medium: { n: 90, f: 320, c: 400 }, far: { n: 130, f: 480, c: 560 } }[settings.view];
  scene.fog.near = v.n; scene.fog.far = v.f; camera.far = v.c; camera.updateProjectionMatrix();
}
function applyAO() {
  const on = settings.ao === 'on';
  aoLight.visible = on; aoLight.castShadow = on; aoLight.intensity = on ? 0.85 : 0;
  hemi.intensity = on ? 1.22 : 1.55;
  if (on) {
    const sp = snapToShadowTexel(camera.position);
    aoLight.target.position.copy(sp); aoLight.position.copy(sp).add(AO_OFFSET); aoLight.target.updateMatrixWorld();
  }
  renderer.shadowMap.needsUpdate = true;
}
function buildEnvMap() {                      // simple sky + ground reflection map for shiny paint and glass
  if (envMap) return envMap;
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#3f76bb'); gr.addColorStop(0.42, '#bcd9f4'); gr.addColorStop(0.5, '#fff2d0'); gr.addColorStop(0.54, '#59616b'); gr.addColorStop(1, '#1c2026');
  g.fillStyle = gr; g.fillRect(0, 0, 512, 256);
  const rg = g.createRadialGradient(360, 62, 0, 360, 62, 70);
  rg.addColorStop(0, 'rgba(255,248,220,1)'); rg.addColorStop(0.25, 'rgba(255,240,190,.65)'); rg.addColorStop(1, 'rgba(255,240,190,0)');
  g.fillStyle = rg; g.fillRect(0, 0, 512, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
  try { const pm = new THREE.PMREMGenerator(renderer); envMap = pm.fromEquirectangular(tex).texture; pm.dispose(); } catch (e) { envMap = null; }
  tex.dispose();
  return envMap;
}
function applyReflections() {
  const r = settings.reflections;
  if (r === 'off') { scene.environment = null; return; }
  scene.environment = buildEnvMap();
  scene.environmentIntensity = r === 'low' ? 0.22 : 0.8;
}
function applySettings() {
  const wantAA = settings.aa !== 'off';
  if (wantAA !== rendererAA) { rendererAA = wantAA; recreateRenderer(); }
  resMul = settings.resolution / 100;
  autoRes = settings.resolution === 100;      // 100% keeps the automatic step-down on slow devices; 50% / 75% stay fixed
  if (!autoRes) resScale = 1;
  resDirty = true;
  applyShadows(); applyTextures(); applyView(); applyAO(); applyReflections();
  postReset = true;
}

/* ---- motion blur: blends the current frame with the previous one when the camera moves fast ---- */
function disposePost() {
  if (!post) return;
  post.sceneRT.dispose(); post.prevRT.dispose(); post.nextRT.dispose();
  post.blendMat.dispose(); post.showMat.dispose(); post.quad.geometry.dispose();
  post = null; postReset = true;
}
function resizePost() {
  if (!post) return;
  const w = Math.max(1, renderer.domElement.width), h = Math.max(1, renderer.domElement.height);
  if (post.sceneRT.width === w && post.sceneRT.height === h) return;
  post.sceneRT.setSize(w, h); post.prevRT.setSize(w, h); post.nextRT.setSize(w, h);
  postReset = true;
}
function makePost() {
  const w = Math.max(1, renderer.domElement.width), h = Math.max(1, renderer.domElement.height);
  const hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const opts = { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true };
  const sceneRT = new THREE.WebGLRenderTarget(w, h, { ...opts, samples: rendererAA ? 4 : 0 });
  const prevRT = new THREE.WebGLRenderTarget(w, h, { ...opts, depthBuffer: false });
  const nextRT = new THREE.WebGLRenderTarget(w, h, { ...opts, depthBuffer: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  const postScene = new THREE.Scene(); postScene.add(quad);
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const vert = 'varying vec2 vUv;\nvoid main() {\n  vUv = uv;\n  gl_Position = vec4(position.xy, 0.0, 1.0);\n}';
  const blendMat = new THREE.ShaderMaterial({
    uniforms: { tCur: { value: null }, tPrev: { value: null }, uTrail: { value: 0 } },
    vertexShader: vert,
    fragmentShader: 'uniform sampler2D tCur;\nuniform sampler2D tPrev;\nuniform float uTrail;\nvarying vec2 vUv;\nvoid main() {\n  vec3 c = texture2D(tCur, vUv).rgb;\n  vec3 p = texture2D(tPrev, vUv).rgb;\n  gl_FragColor = vec4(mix(c, p, uTrail), 1.0);\n}',
    depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
  });
  const showMat = new THREE.ShaderMaterial({
    uniforms: { tMap: { value: null } },
    vertexShader: vert,
    fragmentShader: 'uniform sampler2D tMap;\nvarying vec2 vUv;\nvoid main() {\n  gl_FragColor = texture2D(tMap, vUv);\n  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n}',
    depthTest: false, depthWrite: false, toneMapped: true, blending: THREE.NoBlending,
  });
  post = { sceneRT, prevRT, nextRT, postScene, postCam, quad, blendMat, showMat };
  postReset = true;
}
const _mbPos = new THREE.Vector3(), _mbQuat = new THREE.Quaternion();
function renderFrame() {
  // v31: on a phone the shadow map is drawn every second frame only (same look, half the shadow work)
  if (isTouch) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = settings.shadows !== 'off' && (frameNo & 1) === 0; }
  else renderer.shadowMap.autoUpdate = true;
  skyDome.position.copy(camera.position);
  if (settings.motionBlur !== 'on') {
    postReset = true;
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    return;
  }
  if (!post) makePost();
  const rot = _mbQuat.angleTo(camera.quaternion), mov = _mbPos.distanceTo(camera.position);
  const trail = (postReset || mov > 15 || rot > 1.2) ? 0 : THREE.MathUtils.clamp(rot * 2.2 + mov * 1.4, 0, 0.55);   // no ghost after respawn / teleport
  _mbPos.copy(camera.position); _mbQuat.copy(camera.quaternion);
  postReset = false;
  renderer.setRenderTarget(post.sceneRT); renderer.clear();
  renderer.render(scene, camera);
  post.blendMat.uniforms.tCur.value = post.sceneRT.texture;
  post.blendMat.uniforms.tPrev.value = post.prevRT.texture;
  post.blendMat.uniforms.uTrail.value = trail;
  post.quad.material = post.blendMat;
  renderer.setRenderTarget(post.nextRT); renderer.clear();
  renderer.render(post.postScene, post.postCam);
  post.showMat.uniforms.tMap.value = post.nextRT.texture;
  post.quad.material = post.showMat;
  renderer.setRenderTarget(null);
  renderer.render(post.postScene, post.postCam);
  const tmp = post.prevRT; post.prevRT = post.nextRT; post.nextRT = tmp;
}

/* ---------------- settings panel + fullscreen ---------------- */
function syncSettingsUI() {
  const setv = (id, v) => { const e = $(id); if (e) e.value = String(v); };
  setv('sQuality', settings.quality); setv('sRes', settings.resolution); setv('sFps', settings.fps); setv('sShadow', settings.shadows);
  setv('sAA', settings.aa); setv('sTex', settings.textures); setv('sView', settings.view); setv('sAO', settings.ao);
  setv('sRefl', settings.reflections); setv('sBlur', settings.motionBlur); setv('sVsync', settings.vsync);
  const sens = $('sSens'); if (sens) sens.value = String(settings.sensitivity);
  const sv = $('sSensVal'); if (sv) sv.textContent = settings.sensitivity + '%';
}
function goFullscreen() {
  const el = document.documentElement;
  const rq = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!rq || document.fullscreenElement) return Promise.resolve(!!document.fullscreenElement);
  try {
    const p = rq.call(el);
    return p && p.then ? p.then(() => true, () => false) : Promise.resolve(true);
  } catch (e) { return Promise.resolve(false); }
}
function initSettingsUI() {
  const btn = $('setBtn'), panel = $('setPanel'), closeBtn = $('setClose');
  if (!btn || !panel) return;
  const toggle = (on) => {
    const open = on === undefined ? !panel.classList.contains('open') : on;
    panel.classList.toggle('open', open);
    if (open && document.pointerLockElement) { try { document.exitPointerLock(); } catch (e) {} }
  };
  btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggle(); });
  if (closeBtn) closeBtn.addEventListener('click', (e) => { e.preventDefault(); toggle(false); });
  panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  panel.addEventListener('click', (e) => e.stopPropagation());
  panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  const sels = [['sQuality', 'quality', (v) => v], ['sRes', 'resolution', (v) => +v], ['sFps', 'fps', (v) => +v], ['sShadow', 'shadows', (v) => v],
    ['sAA', 'aa', (v) => v], ['sTex', 'textures', (v) => v], ['sView', 'view', (v) => v], ['sAO', 'ao', (v) => v],
    ['sRefl', 'reflections', (v) => v], ['sBlur', 'motionBlur', (v) => v], ['sVsync', 'vsync', (v) => v]];
  for (const [id, key, parse] of sels) {
    const el = $(id); if (!el) continue;
    el.addEventListener('change', () => {
      if (key === 'quality') {
        const p = PRESETS[el.value];
        if (!p) return;                         // "Custom" is only a label
        Object.assign(settings, p); settings.quality = el.value;
      } else {
        settings[key] = parse(el.value);
        if (key in PRESETS.high) settings.quality = 'custom';
        if (key === 'fps' || key === 'vsync') nextFrameAt = 0;
      }
      saveSettings(); applySettings(); syncSettingsUI();
    });
  }
  const sens = $('sSens');
  if (sens) sens.addEventListener('input', () => {
    settings.sensitivity = Math.max(0, Math.min(100, Math.round(+sens.value)));
    const sv = $('sSensVal'); if (sv) sv.textContent = settings.sensitivity + '%';
    saveSettings();
  });
  // fullscreen: the browser needs one tap or key press first, then the page fills the screen by itself
  const fbtn = $('sFull');
  const fsOK = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
  const fsLabel = () => { if (fbtn && fsOK) fbtn.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Enter fullscreen'; };
  if (fbtn) {
    if (!fsOK) { fbtn.disabled = true; fbtn.textContent = 'Fullscreen not supported'; }
    else fbtn.addEventListener('click', () => { if (document.fullscreenElement) { if (document.exitFullscreen) document.exitFullscreen(); } else goFullscreen(); });
  }
  document.addEventListener('fullscreenchange', fsLabel); document.addEventListener('webkitfullscreenchange', fsLabel);
  fsLabel(); syncSettingsUI();
  let fsArmed = true, fsPending = false;
  const tryAutoFS = () => {
    if (!fsArmed || fsPending || !fsOK || document.fullscreenElement) return;
    fsPending = true;
    goFullscreen().then((ok) => { fsPending = false; if (ok) fsArmed = false; });
  };
  addEventListener('click', tryAutoFS, { capture: true });          // after the gesture, so buttons work normally
  addEventListener('keydown', (e) => { if (e.code !== 'Escape') tryAutoFS(); }, { capture: true });
}
initSettingsUI();

/* ---------------- adaptive resolution ----------------
   The game starts at full quality. If the frame rate stays low for a few seconds, the internal render
   resolution steps down a little (12% at a time, never below 60%) until the game is smooth again.
   When there is head room for a few seconds, it steps back up to full quality.
   The size change is only marked here and done at the START of the next frame (in the loop, before the
   draw). Changing the canvas size clears it to black, so doing that after a draw showed a black frame. */
let resAcc = 0, resN = 0, resSlow = 0, resFast = 0;
function applyResolution() { resDirty = true; }
function setAutoResolution(on) { autoRes = !!on; if (!autoRes) resScale = 1; resDirty = true; }
function adaptResolution(rawDt) {
  if (!autoRes || rawDt <= 0 || rawDt > 0.25) return;        // tab switch or loading hitch: ignore
  resAcc += rawDt; resN++;
  const span = isTouch ? 0.6 : 1;              // v31: a phone reacts faster to a slow moment
  if (resAcc < span) return;
  const fps = resN / resAcc; resAcc = 0; resN = 0;
  const lowMark = Math.min(48, settings.fps * 0.8), highMark = Math.min(57, settings.fps * 0.95);   // a low FPS limit must not count as "slow"
  const minScale = isTouch ? 0.5 : 0.6, step = isTouch ? 0.85 : 0.88;
  if (fps < lowMark && resScale > minScale) { resFast = 0; if (++resSlow >= (isTouch ? 1 : 2)) { resScale = Math.max(minScale, resScale * step); applyResolution(); resSlow = 0; } }
  else if (fps > highMark && resScale < 1) { resSlow = 0; if (++resFast >= (isTouch ? 8 : 4)) { resScale = Math.min(1, resScale / step); applyResolution(); resFast = 0; } }
  else { resSlow = 0; resFast = 0; }
}

/* ---------------- main loop ---------------- */
const clock = new THREE.Clock();
let lastHud = '', nextFrameAt = 0, frameNo = 0;
function update(dt) {
  if (state.inCar) {
    // when driving, keep camera yaw gently behind the car (unless you just moved the mouse)
    const behind = state.inCar.rotation.y + Math.PI;
    let d = behind - state.camYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (!dragging && performance.now() - lastLook > 2000 && state.inCar.userData.speed > -1) state.camYaw += d * Math.min(1, dt * 1.5);   // no swinging round while reversing
  } else updatePlayerOnFoot(dt);
  updateCars(dt); updateAmbulance(dt); updatePolice(dt); updateOfficers(dt); updateBusted(dt); separateCars(dt); updateNPCs(dt); resolveBenches(); updateCamera(dt);
  updateAudio(dt); updateVitals(dt); updateBombs(dt); updateFx(dt); updateBlood(dt); updateSirens(); updateMissions(dt);
  actBtn = false;
  if (bannerTimer > 0) { bannerTimer -= dt; if (bannerTimer <= 0) $('banner').style.opacity = 0; }
}
function loop(now) {
  requestAnimationFrame(loop);
  frameNo++;
  if (settings.vsync === 'on') {                // FPS limit (V-Sync On keeps the game clock on the same rhythm as the screen)
    const interval = 1000 / settings.fps;
    if (now + 2 < nextFrameAt) return;          // skipped frame: do not advance the game clock
    nextFrameAt += interval;
    if (nextFrameAt < now - interval) nextFrameAt = now;
  }
  const raw = clock.getDelta();
  const dt = Math.min(raw, 0.05);
  update(dt);
  const stars = copState.wanted
    ? `<br><span style="color:#ff5252;font-weight:700">${'★'.repeat(copState.wanted)}${'☆'.repeat(5 - copState.wanted)} WANTED</span>`
    : '';
  const help = isTouch
    ? 'Stick move · drag look · FIRE attack'
    : 'WASD move · Space jump · Shift run · F enter/exit car · H horn · M sound · 1 fist 2 pistol 3 bomb · click/J attack · C swap · R respawn · E mission';
  const hud = `<b>GTA</b> · ${state.player.name}<br>${help}${state.inCar || state.carDist === undefined ? '' : '<br>Nearest car: ' + Math.round(state.carDist) + ' m (get within 4 m, ' + (isTouch ? 'tap ENTER' : 'press F') + ')'}${stars}`;
  if (hud !== lastHud) { lastHud = hud; $('hud').innerHTML = hud; }   // PERF: DOM is only written when the text really changes
  if (resDirty) sizeCanvas();                   // resize BEFORE drawing: no blank frame when resolution changes
  renderFrame();
  adaptResolution(raw);
}
