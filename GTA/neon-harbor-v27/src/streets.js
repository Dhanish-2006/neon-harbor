import * as THREE from 'three';

// Finds street-level spots: ground that has open sky above it and some free space around it.
export function makeStreetTools(ground, buildings) {
  const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
  const o = new THREE.Vector3(), d = new THREE.Vector3();
  const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);

  function streetY(x, z) {
    o.set(x, 400, z); ray.set(o, DOWN); ray.near = 0; ray.far = 800;
    const h = ray.intersectObjects(ground, false)[0];
    if (!h) return null;
    const y = h.point.y;
    if (buildings.length) {               // something above us (roof / ceiling)? then not a street
      o.set(x, y + 0.6, z); ray.set(o, UP); ray.near = 0; ray.far = 120;
      if (ray.intersectObjects(buildings, false).length) return null;
    }
    return y;
  }

  function clearance(x, y, z, cap = 15) {  // distance to nearest building in 8 directions
    let m = cap;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      o.set(x, y + 1, z); d.set(Math.cos(a), 0, Math.sin(a)); ray.set(o, d); ray.near = 0; ray.far = m;
      const h = ray.intersectObjects(buildings, false)[0];
      if (h) m = Math.min(m, h.distance);
    }
    return m;
  }

  function findSpawn(tries = 900) {
    const box = new THREE.Box3();
    ground.forEach((g) => box.expandByObject(g));
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    let best = null, bestScore = -1e9;
    for (let i = 0; i < tries; i++) {
      const x = box.min.x + rnd() * (box.max.x - box.min.x), z = box.min.z + rnd() * (box.max.z - box.min.z);
      const y = streetY(x, z); if (y === null) continue;
      const c = clearance(x, y, z, 12); if (c < 4) continue;
      const score = c * 2 - Math.hypot(x - cx, z - cz) * 0.05;
      if (score > bestScore) { bestScore = score; best = new THREE.Vector3(x, y, z); }
    }
    return best;
  }
  return { streetY, clearance, findSpawn };
}
