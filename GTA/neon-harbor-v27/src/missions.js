// Story missions, markers, GPS + minimap, rewards and saving. Uses the game's own player, cars, people and police.
let wide, lastSpd = 0, G, save, pts, active = null, step = 0, timer = 0, hold = 0, ents = [], gpsT = 0, path = [], beam, mapBg, map, box;
const KEY = 'neonHarborSave';
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const me = () => (G.state.inCar || G.state.player.root).position;
// p = [metres from spawn, angle] - snapped to the nearest reachable road
const M = [
  { name: 'Hot Pizza', cash: 200, xp: 150, steps: [
    { t: 'go', p: [40, 0], text: 'Get a car and collect the order', car: 1 },
    { t: 'go', p: [75, 1.6], text: 'Deliver it before it gets cold', car: 1, time: 60 } ] },
  { name: 'Street Race', cash: 400, xp: 200, unlock: 'Body armour (+25 health)', steps: [
    { t: 'go', p: [30, 3.1], text: 'Drive to the start line', car: 1 },
    ...[[65, 3.9], [90, 5], [60, 0.4], [25, 1.5]].map((p, i) => ({ t: 'go', p, car: 1, time: 22, text: `Race checkpoint ${i + 1} of 4` })) ] },
  { name: 'Turf War', cash: 600, xp: 250, steps: [
    { t: 'go', p: [55, 2.3], text: 'Find the gang' },
    { t: 'kill', p: [55, 2.3], n: 4, text: 'Take down the gang (pistol: 2)' } ] },
  { name: 'Ambulance Run', cash: 800, xp: 300, unlock: 'Faster sprint', steps: [
    { t: 'go', p: [80, 4.4], text: 'Reach the injured man in a car', car: 1, victim: 1 },
    { t: 'go', p: [45, 3.4], text: 'Rush him to the hospital area', car: 1, time: 55 } ] },
  { name: 'Runaway Driver', cash: 1200, xp: 400, steps: [
    { t: 'go', p: [35, 0.8], text: 'Get a car and reach the lookout', car: 1 },
    { t: 'chase', p: [50, 0.8], time: 100, text: 'Stop the runaway car: ram it, shoot it or steal it' } ] },
  { name: 'The Harbor Heist', cash: 5000, xp: 800, unlock: 'Tuned engines (faster cars)', steps: [
    { t: 'go', p: [70, 5.6], text: 'Go to the cash depot' },
    { t: 'kill', p: [70, 5.6], n: 5, text: 'Clear out the guards' },
    { t: 'hold', p: [70, 5.6], sec: 6, text: 'Stay in the marker to crack the safe' },
    { t: 'go', p: [95, 2.8], text: 'Escape the police to the safehouse', time: 120, wanted: 3 } ] },
  // ---- more missions: each one uses a different kind of challenge ----
  { name: 'Bike Courier', cash: 1500, xp: 450, steps: [
    { t: 'go', p: [28, 2], text: 'Get on a parked bike (F) and ride to the pick-up', car: 1, bike: 1 },
    ...[[60, 2.6], [85, 3.6], [55, 4.8], [30, 5.9]].map((p, i) => ({ t: 'go', p, car: 1, bike: 1, time: 22, text: `Courier drop ${i + 1} of 4 (stay on the bike)` })) ] },
  { name: 'Sprint Courier', cash: 1000, xp: 350, steps: [
    { t: 'go', p: [22, 0.3], text: 'Get to the start line on foot', foot: 1 },
    ...[[50, 1.1], [70, 2.2], [48, 3], [20, 4]].map((p, i) => ({ t: 'go', p, foot: 1, time: 20, text: `Sprint checkpoint ${i + 1} of 4 (hold Shift to run, no cars!)` })) ] },
  { name: 'Speed Trap', cash: 1800, xp: 450, steps: [
    { t: 'go', p: [40, 5.3], text: 'Get a car and reach the open road', car: 1 },
    { t: 'speed', p: [40, 5.3], v: 16, sec: 8, car: 1, time: 60, text: 'Floor it! Keep your speed up for 8 seconds' },
    { t: 'go', p: [70, 0.9], text: 'Cruise to the finish line', car: 1, time: 50 } ] },
  { name: 'Cash Grab', cash: 2000, xp: 500, steps: [
    { t: 'go', p: [75, 5], text: 'Head to the drop zone' },
    { t: 'collect', p: [75, 5], n: 8, time: 100, text: 'Grab all the cash bags before time runs out' },
    { t: 'go', p: [40, 3.3], text: 'Take the money to the boss', time: 60 } ] },
  { name: 'Lose the Heat', cash: 2600, xp: 600, steps: [
    { t: 'go', p: [60, 1.9], text: 'Go to the shady deal' },
    { t: 'evade', p: [60, 1.9], wanted: 2, time: 150, text: 'The cops are on you! Get away and stay hidden until the heat is gone' },
    { t: 'go', p: [85, 4.2], text: 'Reach the safehouse', time: 90 } ] },
  { name: 'Last Stand', cash: 8000, xp: 1000, unlock: 'Iron body (150 health)', steps: [
    { t: 'go', p: [90, 1.2], text: 'Meet the crew at the docks' },
    { t: 'kill', p: [90, 1.2], n: 5, text: 'First wave: take them down (pistol: 2)' },
    { t: 'go', p: [60, 2.1], text: 'Move to the second spot' },
    { t: 'kill', p: [60, 2.1], n: 7, wanted: 2, text: 'Second wave: the cops are coming, finish them fast' },
    { t: 'go', p: [100, 4], text: 'Escape to the safehouse', time: 120 } ] },
];

function load() {
  try { save = JSON.parse(localStorage.getItem(KEY)); } catch { save = null; }
  save = { money: 0, xp: 0, done: 0, cp: 0, ...save };      // done = missions finished, cp = checkpoint in the next one
}
const store = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch {} };
function unlocks() {
  if (save.done >= 2) G.state.maxHealth = 125;
  if (save.done >= 4) G.CFG.run = 8;
  if (save.done >= 6) G.CFG.carMax = 29;
  if (save.done >= 12) G.state.maxHealth = 150;
}

/* ---- navigation grid (1 m cells; 1 = road, 2 = pavement) ---- */
function bfs(from, to, roadOnly) {
  if (roadOnly) { const r = route(from, to, (i) => wide[i]); if (r.length) return r; }
  return route(from, to, (i) => G.ROAD.d[i] === 1 || G.ROAD.d[i] === 2);
}
function route(from, to, ok) {
  const { w, h, x0, z0, d } = G.ROAD;
  const near = (p) => {
    const cx = Math.floor(p.x - x0), cz = Math.floor(p.z - z0);
    for (let r = 0; r < 25; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      const x = cx + a, z = cz + b;
      if (x >= 0 && z >= 0 && x < w && z < h && ok(z * w + x)) return z * w + x;
    }
    return -1;
  };
  const s = near(to), e = near(from);
  if (s < 0 || e < 0) return [];
  const prev = new Int32Array(w * h).fill(-1), q = new Int32Array(w * h);
  let head = 0, tail = 0; q[tail++] = s; prev[s] = s;
  while (head < tail && prev[e] < 0) {
    const i = q[head++], x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && prev[j] < 0 && ok(j)) { prev[j] = i; q[tail++] = j; }
  }
  if (prev[e] < 0) return [];
  const out = [];
  for (let i = e; ; i = prev[i]) { out.push({ x: x0 + (i % w) + 0.5, z: z0 + Math.floor(i / w) + 0.5 }); if (i === s) return out; }
}
function makeWide() {                                   // road cells with 2 m of road on every side: room for a car
  const { w, h, d } = G.ROAD; wide = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let ok = 1;
    for (let z = -2; z <= 2 && ok; z++) for (let x = -2; x <= 2; x++) if (d[i + z * w + x] !== 1) { ok = 0; break; }
    wide[i] = ok;
  }
}
function makePoints() {
  const { w, h, x0, z0, d } = G.ROAD, sp = G.state.spawn, cells = [];
  const seen = new Uint8Array(w * h), q = [Math.floor(sp.z - z0) * w + Math.floor(sp.x - x0)];
  seen[q[0]] = 1;
  for (let k = 0; k < q.length; k++) {
    const i = q[k];
    if (wide[i]) cells.push({ x: x0 + (i % w) + 0.5, z: z0 + Math.floor(i / w) + 0.5 });
    for (const j of [i - 1, i + 1, i - w, i + w]) if (d[j] === 1 || d[j] === 2) if (!seen[j]) { seen[j] = 1; q.push(j); }
  }
  const snap = ([r, a]) => {
    const t = { x: sp.x + Math.cos(a) * r, z: sp.z + Math.sin(a) * r };
    let best = sp, bd = 1e9;
    for (const c of cells) { const k = dist(c, t); if (k < bd) { bd = k; best = c; } }
    const y = G.streets.streetY(best.x, best.z);
    return new G.THREE.Vector3(best.x, y === null ? sp.y : y, best.z);
  };
  pts = M.map((m) => ({ start: snap([14 + m.steps[0].p[0] * 0.25, m.steps[0].p[1] + 1]), steps: m.steps.map((s) => snap(s.p)) }));
}

/* ---- mission entities ---- */
function person(at, gang) {
  const a = G.makeCivilianActor();
  a.root.position.set(at.x + Math.random() * 6 - 3, at.y, at.z + Math.random() * 6 - 3);
  a.mode = 'walk'; a.stay = true; a.gang = gang; if (gang) a.angry = 1e9;
  G.scene.add(a.root); G.state.npcs.push(a); ents.push({ npc: a });
}
let orbGeo, orbMat;
function spot(at, r0, r1) {                                // a random road / pavement spot near `at`
  const { w, h, x0, z0, d } = G.ROAD;
  for (let k = 0; k < 80; k++) {
    const a = Math.random() * 6.283, r = r0 + Math.random() * (r1 - r0), x = at.x + Math.cos(a) * r, z = at.z + Math.sin(a) * r;
    const cx = Math.floor(x - x0), cz = Math.floor(z - z0);
    if (cx < 0 || cz < 0 || cx >= w || cz >= h) continue;
    const t = d[cz * w + cx]; if (t !== 1 && t !== 2) continue;
    const y = G.streets.streetY(x, z); if (y === null) continue;
    return { x, y, z };
  }
  return { x: at.x, y: at.y, z: at.z };
}
function orb(at) {
  if (!orbGeo) { orbGeo = new G.THREE.OctahedronGeometry(0.45); orbMat = new G.THREE.MeshBasicMaterial({ color: 0x4dff88 }); }
  const m = new G.THREE.Mesh(orbGeo, orbMat), c = spot(at, 6, 26);
  m.position.set(c.x, c.y + 0.9, c.z); G.scene.add(m);
  ents.push({ orb: m, y: c.y, ph: Math.random() * 6, got: false });
}
function clearEnts() {
  for (const e of ents) {
    if (e.orb) { G.scene.remove(e.orb); continue; }
    if (e.car === G.state.inCar && e.car) continue;           // you are driving it: keep it
    const o = e.npc ? e.npc.root : e.car, list = e.npc ? G.state.npcs : G.state.cars, i = list.indexOf(e.npc || e.car);
    if (i >= 0) list.splice(i, 1);
    G.scene.remove(o);
  }
  ents = [];
}
function enterStep() {
  const s = M[save.done].steps[step], at = pts[save.done].steps[step];
  clearEnts(); timer = s.time ? Math.max(s.time, dist(me(), at) / 6 + 10) : 0; hold = 0; gpsT = 0;
  if (s.t === 'kill') for (let i = 0; i < s.n; i++) person(at, true);
  if (s.victim) person(at, false);
  if (s.t === 'collect') for (let i = 0; i < s.n; i++) orb(at);
  if (s.t === 'chase') { const car = G.spawnTarget(at); if (car) ents.push({ car }); else fail('No room for the target, try again'); }
  if (s.wanted) G.addWanted(s.wanted);
}
function start() {
  document.getElementById('note')?.remove();
  active = M[save.done]; step = Math.min(save.cp, active.steps.length - 1);
  G.showBanner(active.name.toUpperCase(), '#ffd970'); G.sfx.play('swapChar');
  enterStep();
}
function fail(why) {
  if (!active) return;
  clearEnts(); active = null; gpsT = 0;
  G.showBanner('MISSION FAILED', '#ff5252');
  G.note(`${why}. Go back to the yellow marker to retry from your checkpoint.`);
}
function next() {
  if (++step < active.steps.length) {
    // the safe and the guards share a checkpoint, so a retry never skips a fight you have to redo
    if (active.steps[step].t !== 'hold') save.cp = step;
    store(); G.sfx.play('swapChar'); return enterStep();
  }
  save.money += active.cash; save.xp += active.xp; save.done++; save.cp = 0; store();
  if (active.steps.some((s) => s.wanted)) { G.copState.wanted = 0; G.removeCops(); }
  G.showBanner('MISSION PASSED', '#43d17a');
  G.note(`+$${active.cash}  +${active.xp} XP${active.unlock ? ' · Unlocked: ' + active.unlock : ''}`);
  clearEnts(); active = null; gpsT = 0; unlocks();
}
function action() {
  if (!active && save.done < M.length && dist(me(), pts[save.done].start) < 6) start();
  else if (!active && save.done >= M.length) { save.done = 0; save.cp = 0; store(); G.note('Story restarted. Your money and XP are kept.'); }
}

export function initMissions(api) {
  G = api; load(); unlocks(); makeWide(); makePoints(); G.state.health = G.state.maxHealth;
  const { THREE, scene } = G;
  beam = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 18, 20, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffd23c, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(beam);
  box = document.createElement('div'); box.id = 'mBox';               // styles live in index.html (touch layout too)
  box.onclick = action;                                       // touch screens: tap the panel
  map = document.createElement('canvas'); map.width = map.height = 170; map.id = 'mMap';
  document.body.append(box, map);
  const { w, h, d } = G.ROAD;
  mapBg = document.createElement('canvas'); mapBg.width = w; mapBg.height = h;
  const c = mapBg.getContext('2d');
  for (let i = 0; i < w * h; i++) if (d[i] === 1 || d[i] === 2) { c.fillStyle = d[i] === 1 ? '#777' : '#3a3f4a'; c.fillRect(i % w, Math.floor(i / w), 1, 1); }
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'KeyE') action();
    if (e.code === 'KeyX' && active) fail('Mission abandoned');
  });
}

export const missionInfo = () => ({ active: active?.name, step, path, save, pts, timer });
export function addMoney(cash, xp = 0) { if (save) { save.money += cash; save.xp += xp; store(); } }   // ambulance pay
export function updateMissions(dt) {
  const st = G.state, p = me(), more = save.done < M.length;
  let goal = null, info = '';
  if (active) {
    const s = active.steps[step];
    goal = pts[save.done].steps[step];
    const near = dist(p, goal) < (s.car ? 6 : 4);
    info = s.text;
    if (s.t === 'go' && near) {
      const ok = s.bike ? !!(st.inCar && st.inCar.userData.bike) : s.car ? !!st.inCar : s.foot ? !st.inCar : true;
      if (ok) next(); else info += s.bike ? '\nYou need a bike (F)' : s.car ? '\nYou need a car (F)' : '\nOn foot only: get out of the car (F)';
    }
    else if (s.t === 'speed') {                          // keep a vehicle above a speed for a number of seconds
      goal = null;
      const c = st.inCar, v = c ? Math.abs(c.userData.speed) : 0;
      hold = v >= s.v ? hold + dt : Math.max(0, hold - dt * 2);
      info += c ? `\nSpeed: ${Math.round(v * 3.6)} km/h (keep above ${Math.round(s.v * 3.6)})` : '\nGet in a car (F)';
      info += `\n${Math.min(100, Math.round(hold / s.sec * 100))}%`;
      if (hold >= s.sec) next();
    }
    else if (s.t === 'evade') {                          // lose the police: wait until the wanted level is gone
      goal = null; hold += dt;
      info += `\nWanted level: ${G.copState.wanted | 0}`;
      if (hold > 3 && G.copState.wanted <= 0) next();
    }
    else if (s.t === 'collect') {                        // walk or drive through every cash bag
      const r = st.inCar ? 3.2 : 2.2, now = performance.now() / 1000;
      for (const e of ents) if (e.orb && !e.got) {
        e.orb.position.y = e.y + 0.9 + Math.sin(now * 3 + e.ph) * 0.18; e.orb.rotation.y = now * 2;
        if (dist(p, e.orb.position) < r) { e.got = true; e.orb.visible = false; G.sfx.play('swapChar'); }
      }
      const left = ents.filter((e) => e.orb && !e.got).sort((a, b) => dist(p, a.orb.position) - dist(p, b.orb.position));
      info += `\nCash bags: ${s.n - left.length}/${s.n}`;
      if (left.length) goal = left[0].orb.position; else next();
    }
    else if (s.t === 'hold') { hold = near && !st.inCar ? hold + dt : 0; if (st.inCar) info += "\nGet out of the car (F)"; info += `\n${Math.min(100, Math.round(hold / s.sec * 100))}%`; if (hold >= s.sec) next(); }
    else if (s.t === 'kill') {
      for (const e of ents) if (e.npc.dead > 0) e.slain = true;
      const left = ents.filter((e) => !e.slain);
      for (const e of ents) if (e.slain && e.npc.dead < 1) e.npc.dead = 99;   // mission enemies stay down
      info += `\nEnemies left: ${left.length}`;
      if (left.length) goal = left[0].npc.root.position; else next();
    } else if (s.t === 'chase' && ents[0]) {
      const car = ents[0].car, u = car.userData;
      goal = car.position;
      const c = st.inCar;
      u.ramT = (u.ramT || 0) - dt;
      if (c && c !== car && u.ramT <= 0 && dist(c.position, goal) < 5.5 && Math.max(lastSpd, Math.abs(c.userData.speed)) > 3) { u.ramT = 1; G.damageCar(car, 3, car.position); }
      lastSpd = c ? Math.abs(c.userData.speed) : 0;
      info += `\nTarget health: ${Math.max(0, u.hp)} · ${Math.round(dist(p, goal))} m`;
      if (u.destroyed || c === car) next();
      else if (dist(p, goal) > 130) fail('The target got away');
    }
    if (active && s.time && (!s.car || st.inCar)) { timer -= dt; info += `\nTime: ${Math.max(0, Math.ceil(timer))} s`; if (timer <= 0) fail('Out of time'); }
    if (active && st.dead > 0) fail('You were wasted');
    info = active ? `${active.name}\n${info}${document.body.classList.contains('touch') ? '' : '\nX: abandon'}` : '';
  } else if (more) {
    goal = pts[save.done].start;
    info = `Next: ${M[save.done].name} (${save.done + 1}/${M.length})${save.cp ? '\nResumes at checkpoint' : ''}\n` +
      (dist(p, goal) < 6 ? (document.body.classList.contains('touch') ? 'Tap here to start' : 'Press E (or tap here) to start') : `Follow the GPS: ${Math.round(dist(p, goal))} m`);
  } else info = `All missions complete!\n${document.body.classList.contains('touch') ? 'Tap here' : 'Press E'} to replay the story`;
  if (box.textContent !== (info = `$${save.money} · Level ${1 + Math.floor(save.xp / 300)} (${save.xp} XP)\n${info}`)) box.textContent = info;

  beam.visible = !!goal;
  if (goal) { beam.position.set(goal.x, goal.y + 9, goal.z); beam.material.opacity = dist(p, goal) < 10 ? 0.1 : 0.3; beam.material.color.set(active ? 0x3cff8a : 0xffd23c); }
  gpsT -= dt;
  if (gpsT > 0) return;
  gpsT = 0.4;                                                 // route + minimap refresh
  path = goal ? bfs(p, goal, !!st.inCar) : [];
  const c = map.getContext('2d'), k = 1.4, X = (q) => q.x - G.ROAD.x0, Z = (q) => q.z - G.ROAD.z0;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, 170, 170);
  c.translate(85, 85); c.rotate(st.camYaw); c.scale(k, k); c.translate(-X(p), -Z(p));
  c.drawImage(mapBg, 0, 0);
  c.strokeStyle = '#3df'; c.lineWidth = 2.5; c.beginPath(); path.forEach((q) => c.lineTo(X(q), Z(q))); c.stroke();
  const dot = (q, col, r) => { c.fillStyle = col; c.beginPath(); c.arc(X(q), Z(q), r, 0, 7); c.fill(); };
  if (goal) {                                                 // off-map goals stick to the rim
    const d = dist(p, goal), f = Math.min(1, 55 / (d || 1));
    dot({ x: p.x + (goal.x - p.x) * f, z: p.z + (goal.z - p.z) * f }, active ? '#3f8' : '#fd3', 4.5);
  }
  for (const e of ents) if (e.orb && !e.got) dot(e.orb.position, '#4f8', 2.8);
  for (const car of G.copState.cops) dot(car.position, '#f44', 2.5);
  const inAmb = !!(st.inCar && st.inCar.userData.ambulance);   // red crosses show on the map only while you drive the ambulance
  for (const cs of (inAmb ? G.patients || [] : [])) {         // dead patients waiting for the ambulance: red cross (stays on the rim when far)
    const d = Math.hypot(cs.x - p.x, cs.z - p.z), f = Math.min(1, 55 / (d || 1));
    const qx = p.x + (cs.x - p.x) * f - G.ROAD.x0, qz = p.z + (cs.z - p.z) * f - G.ROAD.z0;
    c.fillStyle = '#e5252a'; c.beginPath(); c.arc(qx, qz, 6, 0, 7); c.fill();
    c.strokeStyle = '#fff'; c.lineWidth = 2.2; c.beginPath();
    c.moveTo(qx - 3.2, qz); c.lineTo(qx + 3.2, qz); c.moveTo(qx, qz - 3.2); c.lineTo(qx, qz + 3.2); c.stroke();
  }
  dot(p, '#fff', 3.5);
}
