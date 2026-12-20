/* Motorbikes.  Every bike file is turned to face +Z (the same way cars drive), scaled to a real length, centred
   on the ground between its wheels, and its many small meshes are merged per material so four detailed bikes do
   not cost hundreds of draw calls.  The two wheels are found automatically so they can spin.
   Rider points (seat / bars / pegs) are in the bike's own space: x = sideways, y = up, z = forward. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const BIKE_DEFS = [
  { id: 'ducati', name: 'Ducati V4 R', file: '/models/bikes/ducati.glb', rotY: Math.PI / 2, length: 2.05,
    seat: [0, 0.92, -0.40], bars: [0.30, 0.97, 0.45], pegs: [0.26, 0.38, -0.30], lean: 0.55,
    maxSpeed: 31, accel: 18, turn: 2.5 },
  { id: 'harley', name: 'Harley Custom', file: '/models/bikes/harley.glb', rotY: Math.PI, length: 2.25,
    seat: [0, 0.86, -0.38], bars: [0.40, 1.02, 0.33], pegs: [0.28, 0.36, 0.10], lean: 0.12,
    wheelHints: [{ front: true, z: 0.795, y: 0.33, R: 0.33 }, { front: false, z: -0.795, y: 0.33, R: 0.33 }],
    maxSpeed: 24, accel: 14, turn: 2.2 },
  { id: 'sports', name: 'Sport Bike', file: '/models/bikes/sports.glb', rotY: 0, length: 2.1,
    seat: [0, 0.93, -0.38], bars: [0.33, 1.0, 0.55], pegs: [0.28, 0.40, -0.28], lean: 0.55,
    wheelHints: [{ front: true, z: 0.735, y: 0.32, R: 0.315 }, { front: false, z: -0.715, y: 0.32, R: 0.315 }],
    maxSpeed: 30, accel: 17, turn: 2.5 },
  { id: 'suzuki', name: 'Suzuki GSX 750', file: '/models/bikes/suzuki.glb', rotY: Math.PI, length: 2.1,
    seat: [0, 0.88, -0.30], bars: [0.36, 0.96, 0.47], pegs: [0.30, 0.40, -0.25], lean: 0.5,
    maxSpeed: 28, accel: 16, turn: 2.4 },
];

function toFloat(g, name) {
  const a = g.attributes[name]; if (!a) return;
  const arr = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) {
    arr[i * a.itemSize] = a.getX(i); arr[i * a.itemSize + 1] = a.getY(i);
    if (a.itemSize > 2) arr[i * a.itemSize + 2] = a.getZ(i);
  }
  g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
}

// make every geometry carry the same attributes (position, normal, uv, index) so they can be merged
function normaliseForMerge(geo, keepColor) {
  for (const name of Object.keys(geo.attributes)) {
    if (name === 'position' || name === 'normal' || name === 'uv') continue;
    if (name === 'color' && keepColor) continue;
    geo.deleteAttribute(name);
  }
  if (!geo.attributes.normal) geo.computeVertexNormals();
  if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  else if (geo.attributes.uv.itemSize !== 2) geo.deleteAttribute('uv');
  if (!geo.index) {
    const n = geo.attributes.position.count, idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  return geo;
}

// split a geometry into the triangles that pass `inside` (all three corners) and the rest
function splitTriangles(geo, inside) {
  const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv, idx = geo.index;
  const n = idx ? idx.count : pos.count;
  const A = { p: [], n: [], u: [] }, B = { p: [], n: [], u: [] };
  for (let t = 0; t < n; t += 3) {
    const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
    const out = inside(pos.getX(i0), pos.getY(i0), pos.getZ(i0)) && inside(pos.getX(i1), pos.getY(i1), pos.getZ(i1)) && inside(pos.getX(i2), pos.getY(i2), pos.getZ(i2)) ? A : B;
    for (const i of [i0, i1, i2]) {
      out.p.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (nor) out.n.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      if (uv) out.u.push(uv.getX(i), uv.getY(i));
    }
  }
  const mk = (o) => { if (!o.p.length) return null; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); if (o.n.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3)); if (o.u.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(o.u, 2)); return g; };
  return { inside: mk(A), rest: mk(B) };
}

export function buildBike(gltf, def) {
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  gltf.scene.traverse((o) => {
    if (!o.isMesh || !o.geometry.attributes.position) return;
    const g = o.geometry.clone();
    toFloat(g, 'position'); toFloat(g, 'normal');
    g.applyMatrix4(o.matrixWorld);
    if (def.rotY) g.rotateY(def.rotY);
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    parts.push({ geo: g, mat, name: o.name });
  });
  // --- normalise: real length, centred, wheels on the ground ---
  const box = new THREE.Box3();
  parts.forEach((p) => { p.geo.computeBoundingBox(); box.union(p.geo.boundingBox); });
  const k = def.length / (box.max.z - box.min.z);
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
  parts.forEach((p) => { p.geo.translate(-cx, -box.min.y, -cz); p.geo.scale(k, k, k); p.geo.computeBoundingBox(); p.bb = p.geo.boundingBox.clone(); });

  // --- wheels: a tyre is a disc, 0.5 - 0.85 m across, narrow, sitting on the ground on the centre line ---
  const tyres = parts.filter((p) => {
    const b = p.bb, sx = b.max.x - b.min.x, sy = b.max.y - b.min.y, sz = b.max.z - b.min.z, d = Math.max(sy, sz);
    return sx > 0.03 && sx < 0.38 && d > 0.5 && d < 0.85 && Math.abs(sy - sz) < 0.1 * d
      && Math.abs((b.min.y + b.max.y) / 2 - d / 2) < 0.09 && Math.abs((b.min.x + b.max.x) / 2) < 0.07;
  });
  if (typeof window !== 'undefined' && window.__bikeDebug) window.__bikeDebug[def.id] = parts.map((p) => { const b = p.bb; return [p.name, p.geo.attributes.position.count, +(b.max.x - b.min.x).toFixed(2), +(b.max.y - b.min.y).toFixed(2), +(b.max.z - b.min.z).toFixed(2), +((b.min.x + b.max.x) / 2).toFixed(2), +((b.min.y + b.max.y) / 2).toFixed(2), +((b.min.z + b.max.z) / 2).toFixed(2)].join(' '); });
  const wheelDefs = [];
  for (const front of [true, false]) {
    const list = tyres.filter((p) => (((p.bb.min.z + p.bb.max.z) / 2) > 0) === front);
    if (!list.length) continue;
    const t = list.reduce((a, b) => ((b.bb.max.y - b.bb.min.y) > (a.bb.max.y - a.bb.min.y) ? b : a));
    const R = Math.max(t.bb.max.y - t.bb.min.y, t.bb.max.z - t.bb.min.z) / 2;
    wheelDefs.push({ front, R, cy: (t.bb.min.y + t.bb.max.y) / 2, cz: (t.bb.min.z + t.bb.max.z) / 2, parts: [] });
  }
  // some bikes have each wheel merged into big body meshes: cut the triangles inside the wheel out so the wheel can still spin
  const splitParts = [];
  if (def.wheelHints) for (const h of def.wheelHints) {
    if (wheelDefs.some((w) => w.front === h.front)) continue;
    wheelDefs.push({ front: h.front, R: h.R, cy: h.y, cz: h.z, parts: [], hinted: true });
  }
  for (const wd of wheelDefs.filter((w) => w.hinted)) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      const sx = p.bb.max.x - p.bb.min.x;
      if (p.bb.max.y < wd.cy - wd.R || p.bb.min.y > wd.cy + wd.R || p.bb.max.z < wd.cz - wd.R || p.bb.min.z > wd.cz + wd.R) continue;
      const lim = wd.R * 1.02;
      const { inside, rest } = splitTriangles(p.geo, (x, y, z) => Math.abs(x) < 0.12 && Math.hypot(y - wd.cy, z - wd.cz) <= lim);
      if (!inside) continue;
      inside.computeBoundingBox();
      splitParts.push({ geo: inside, mat: p.mat, name: p.name + '_wheel', bb: inside.boundingBox.clone(), wd });
      if (rest) { rest.computeBoundingBox(); p.geo = rest; p.bb = rest.boundingBox.clone(); } else parts.splice(i, 1);
    }
  }
  for (const sp of splitParts) sp.wd.parts.push(sp);
  const loose = [];
  for (const p of parts) {
    const b = p.bb, mx = (b.min.x + b.max.x) / 2, my = (b.min.y + b.max.y) / 2, mz = (b.min.z + b.max.z) / 2;
    const ext = Math.max(b.max.y - b.min.y, b.max.z - b.min.z) / 2;
    const w = wheelDefs.find((wd) => Math.hypot(my - wd.cy, mz - wd.cz) < 0.2 * wd.R && ext < wd.R * 1.06 && Math.abs(mx) < 0.08 && (b.max.x - b.min.x) < 0.4);
    if (w) w.parts.push(p); else loose.push(p);
  }

  const model = new THREE.Group();
  const wheels = [];
  for (const wd of wheelDefs) {
    const pivot = new THREE.Group();
    pivot.position.set(0, wd.cy, wd.cz);
    for (const p of wd.parts) {
      p.geo.translate(0, -wd.cy, -wd.cz);
      const m = new THREE.Mesh(p.geo, p.mat); m.castShadow = true; pivot.add(m);
    }
    model.add(pivot);
    wheels.push({ pivot, R: wd.R, front: wd.front });
  }
  // --- everything else: merge by material ---
  const byMat = new Map();
  for (const p of loose) {
    const keep = !!(p.mat && p.mat.vertexColors);
    normaliseForMerge(p.geo, keep);
    if (!byMat.has(p.mat)) byMat.set(p.mat, []);
    byMat.get(p.mat).push(p.geo);
  }
  let drawCalls = 0;
  for (const [mat, geos] of byMat) {
    let merged = null;
    try { merged = geos.length > 1 ? mergeGeometries(geos, false) : geos[0]; } catch (e) { merged = null; }
    const list = merged ? [merged] : geos;
    for (const g of list) {
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat); m.castShadow = true; model.add(m); drawCalls++;
    }
  }
  model.traverse((o) => { if (o.isMesh && o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { if (m.map) m.map.anisotropy = 4; }); } });
  const size = new THREE.Vector3(); new THREE.Box3().setFromObject(model).getSize(size);
  return { model, wheels, halfLen: def.length / 2, halfWid: Math.max(0.25, size.x / 2), height: size.y, drawCalls, tyres: tyres.length };
}
