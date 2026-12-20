/* NEON HARBOR sound system.
   Every sound is synthesised with the Web Audio API, so there are no audio files to download.
   Browsers only allow sound after a click or key press, so the audio engine starts on your first input. */

const AC = window.AudioContext || window.webkitAudioContext;
let ctx = null, master = null, bus = null, noiseBuf = null, muted = false;
const last = {};                                   // per-sound rate limiting
const L = { x: 0, y: 0, z: 0, rx: 1, ry: 0, rz: 0 };   // listener (the camera)

/* ---------------- engine start ---------------- */
function ensure() {
  if (ctx) return true;
  if (!AC) return false;
  ctx = new AC();
  const comp = ctx.createDynamicsCompressor();     // keeps explosions + gunfire from clipping
  comp.threshold.value = -14; comp.knee.value = 18; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.25;
  master = ctx.createGain(); master.gain.value = muted ? 0 : 0.8;
  bus = ctx.createGain(); bus.gain.value = 1;
  bus.connect(comp); comp.connect(master); master.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0); let b = 0;
  for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = (b + 0.02 * w) / 1.02; d[i] = w * 0.6 + b * 6; }   // white + a little brown
  startBeds();
  return true;
}
function unlock() {
  if (!ensure()) return;
  if (ctx.state === 'suspended') ctx.resume();
}
['pointerdown', 'mousedown', 'keydown', 'touchstart'].forEach((e) => addEventListener(e, unlock, { passive: true }));
document.addEventListener('visibilitychange', () => { if (!ctx) return; if (document.hidden) ctx.suspend(); else if (!muted) ctx.resume(); });
const live = () => ctx && ctx.state === 'running';

/* ---------------- building blocks ---------------- */
function noise(t, out, o) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const f = ctx.createBiquadFilter(); f.type = o.type || 'lowpass'; f.Q.value = o.q || 0.7;
  f.frequency.setValueAtTime(o.f0 || 1000, t);
  if (o.f1) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + o.dur);
  const g = ctx.createGain(), a = o.att || 0.004;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.vol), t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  s.connect(f); f.connect(g); g.connect(out);
  s.start(t, Math.random() * 1.5); s.stop(t + o.dur + 0.05);
}
function tone(t, out, o) {
  const s = ctx.createOscillator(); s.type = o.type || 'sine';
  s.frequency.setValueAtTime(o.f0, t);
  if (o.f1) s.frequency.exponentialRampToValueAtTime(Math.max(10, o.f1), t + o.dur);
  const g = ctx.createGain(), a = o.att || 0.005;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.vol), t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  let node = s;
  if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; s.connect(f); node = f; }
  node.connect(g); g.connect(out);
  s.start(t); s.stop(t + o.dur + 0.05);
}
const rnd = (a, b) => a + Math.random() * (b - a);

/* ---------------- the sound library ---------------- */
// each recipe: (t, out, v = volume, r = random pitch factor)
const S = {
  whoosh: (t, o, v, r) => noise(t, o, { type: 'bandpass', f0: 500 * r, f1: 1500 * r, q: 0.8, dur: 0.2, vol: 0.28 * v, att: 0.05 }),
  punchHit: (t, o, v, r) => { noise(t, o, { f0: 1200, f1: 300, dur: 0.14, vol: 0.7 * v }); tone(t, o, { f0: 150 * r, f1: 55, dur: 0.18, vol: 0.9 * v }); },
  bodyHit: (t, o, v, r) => { noise(t, o, { f0: 900, f1: 250, dur: 0.12, vol: 0.5 * v }); tone(t, o, { f0: 110 * r, f1: 50, dur: 0.15, vol: 0.6 * v }); },
  thud: (t, o, v, r) => { tone(t, o, { f0: 95 * r, f1: 45, dur: 0.2, vol: 0.7 * v }); noise(t, o, { f0: 500, f1: 150, dur: 0.15, vol: 0.35 * v }); },
  pistol: (t, o, v, r) => {
    noise(t, o, { type: 'highpass', f0: 1500, dur: 0.05, vol: 0.9 * v, att: 0.001 });
    noise(t, o, { f0: 7000, f1: 500, dur: 0.22, vol: 0.9 * v, att: 0.001 });
    tone(t, o, { f0: 200 * r, f1: 38, dur: 0.22, vol: 1.0 * v, att: 0.002 });
    noise(t + 0.03, o, { f0: 1400, f1: 200, dur: 0.6, vol: 0.18 * v, att: 0.02 });             // room tail
  },
  copShot: (t, o, v, r) => S.pistol(t, o, v * 0.85, r * 0.9),
  ricochet: (t, o, v, r) => { tone(t, o, { f0: 2600 * r, f1: 900, dur: 0.22, vol: 0.2 * v, type: 'triangle' }); noise(t, o, { type: 'highpass', f0: 3000, dur: 0.1, vol: 0.2 * v }); },
  switchWeapon: (t, o, v) => { noise(t, o, { type: 'highpass', f0: 2500, dur: 0.04, vol: 0.3 * v }); tone(t + 0.04, o, { f0: 900, f1: 600, dur: 0.05, vol: 0.2 * v, type: 'square', lp: 2500 }); },
  swapChar: (t, o, v) => { tone(t, o, { f0: 520, dur: 0.09, vol: 0.2 * v, type: 'triangle' }); tone(t + 0.09, o, { f0: 780, dur: 0.12, vol: 0.2 * v, type: 'triangle' }); },
  respawn: (t, o, v) => [392, 523, 659, 784].forEach((f, i) => tone(t + i * 0.07, o, { f0: f, dur: 0.18, vol: 0.18 * v, type: 'sine' })),
  throw: (t, o, v, r) => noise(t, o, { type: 'bandpass', f0: 300 * r, f1: 1100 * r, q: 0.9, dur: 0.28, vol: 0.32 * v, att: 0.08 }),
  bounce: (t, o, v, r) => { tone(t, o, { f0: 240 * r, f1: 130, dur: 0.09, vol: 0.25 * v, type: 'square', lp: 1200 }); noise(t, o, { f0: 1500, dur: 0.05, vol: 0.2 * v }); },
  fuse: (t, o, v) => tone(t, o, { f0: 1900, dur: 0.05, vol: 0.14 * v, type: 'square', lp: 3500 }),
  explosion: (t, o, v, r) => {
    noise(t, o, { f0: 4500, f1: 60, dur: 1.9, vol: 1.0 * v, att: 0.005 });
    tone(t, o, { f0: 95 * r, f1: 24, dur: 1.5, vol: 1.2 * v, att: 0.005 });
    noise(t + 0.12, o, { type: 'bandpass', f0: 900, f1: 200, q: 0.6, dur: 1.2, vol: 0.5 * v });
    for (let i = 0; i < 6; i++) noise(t + 0.4 + Math.random() * 1.0, o, { type: 'highpass', f0: 2500, dur: 0.05, vol: 0.12 * v });   // debris
  },
  crash: (t, o, v, r) => {
    noise(t, o, { type: 'bandpass', f0: 1400, f1: 400, q: 0.7, dur: 0.5, vol: 0.8 * v, att: 0.002 });
    tone(t, o, { f0: 130 * r, f1: 45, dur: 0.35, vol: 0.9 * v, type: 'sawtooth', lp: 800 });
    tone(t, o, { f0: 820 * r, dur: 0.18, vol: 0.12 * v, type: 'square', lp: 2500 });
    tone(t + 0.02, o, { f0: 1130 * r, dur: 0.14, vol: 0.1 * v, type: 'square', lp: 2500 });
  },
  scrape: (t, o, v, r) => noise(t, o, { type: 'bandpass', f0: 2200 * r, q: 3, dur: 0.3, vol: 0.2 * v, att: 0.03 }),
  hurt: (t, o, v, r) => { tone(t, o, { f0: 280 * r, f1: 130, dur: 0.26, vol: 0.4 * v, type: 'sawtooth', lp: 1300 }); noise(t, o, { f0: 1800, dur: 0.12, vol: 0.2 * v }); },
  oof: (t, o, v, r) => { tone(t, o, { f0: 230 * r, f1: 120 * r, dur: 0.2, vol: 0.32 * v, type: 'sawtooth', lp: 1000 }); noise(t, o, { f0: 600, dur: 0.1, vol: 0.2 * v }); },
  scream: (t, o, v, r) => {
    const s = ctx.createOscillator(); s.type = 'sawtooth';
    s.frequency.setValueAtTime(520 * r, t); s.frequency.linearRampToValueAtTime(900 * r, t + 0.18); s.frequency.linearRampToValueAtTime(420 * r, t + 0.7);
    const vib = ctx.createOscillator(), vg = ctx.createGain(); vib.frequency.value = 7; vg.gain.value = 25; vib.connect(vg); vg.connect(s.frequency);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2400;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3 * v, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
    s.connect(f); f.connect(g); g.connect(o); s.start(t); vib.start(t); s.stop(t + 0.8); vib.stop(t + 0.8);
  },
  splat: (t, o, v) => noise(t, o, { f0: 800, f1: 200, dur: 0.18, vol: 0.4 * v }),
  wasted: (t, o, v) => {
    tone(t, o, { f0: 440, f1: 90, dur: 1.6, vol: 0.4 * v, type: 'sawtooth', lp: 900, att: 0.02 });
    tone(t, o, { f0: 70, f1: 30, dur: 1.8, vol: 0.8 * v });
    noise(t, o, { f0: 600, f1: 80, dur: 1.2, vol: 0.3 * v });
  },
  wanted: (t, o, v) => { for (let i = 0; i < 4; i++) tone(t + i * 0.13, o, { f0: i % 2 ? 660 : 880, dur: 0.12, vol: 0.2 * v, type: 'square', lp: 2600 }); },
  radio: (t, o, v) => { noise(t, o, { type: 'bandpass', f0: 1800, q: 1.5, dur: 0.18, vol: 0.18 * v, att: 0.01 }); tone(t + 0.02, o, { f0: 1400, dur: 0.07, vol: 0.1 * v, type: 'square', lp: 2500 }); tone(t + 0.1, o, { f0: 1000, dur: 0.07, vol: 0.1 * v, type: 'square', lp: 2500 }); },
  doorOpen: (t, o, v) => { noise(t, o, { type: 'bandpass', f0: 1100, q: 2, dur: 0.05, vol: 0.35 * v }); tone(t + 0.02, o, { f0: 300, f1: 190, dur: 0.1, vol: 0.2 * v, type: 'square', lp: 900 }); },
  doorClose: (t, o, v) => { tone(t, o, { f0: 130, f1: 55, dur: 0.16, vol: 0.7 * v }); noise(t, o, { f0: 900, f1: 250, dur: 0.12, vol: 0.45 * v }); noise(t + 0.05, o, { type: 'bandpass', f0: 1800, q: 3, dur: 0.04, vol: 0.2 * v }); },
  jump: (t, o, v) => { noise(t, o, { type: 'bandpass', f0: 1500, q: 0.8, dur: 0.12, vol: 0.12 * v, att: 0.03 }); tone(t, o, { f0: 180, f1: 300, dur: 0.1, vol: 0.12 * v, lp: 800 }); },
  land: (t, o, v) => { tone(t, o, { f0: 100, f1: 50, dur: 0.12, vol: 0.4 * v }); noise(t, o, { f0: 500, dur: 0.1, vol: 0.25 * v }); },
  step: (t, o, v, r) => { noise(t, o, { f0: 1100 * r, f1: 400, dur: 0.07, vol: 0.2 * v, att: 0.002 }); tone(t, o, { f0: 130 * r, f1: 70, dur: 0.07, vol: 0.14 * v, att: 0.002 }); },
  hornBeep: (t, o, v) => { tone(t, o, { f0: 400, dur: 0.3, vol: 0.22 * v, type: 'square', lp: 1500, att: 0.01 }); tone(t, o, { f0: 500, dur: 0.3, vol: 0.2 * v, type: 'square', lp: 1500, att: 0.01 }); },
  carStart: (t, o, v) => { tone(t, o, { f0: 40, f1: 75, dur: 0.5, vol: 0.4 * v, type: 'sawtooth', lp: 400, att: 0.05 }); noise(t, o, { f0: 300, dur: 0.4, vol: 0.2 * v }); },
  ambAlert: (t, o, v) => { for (let i = 0; i < 2; i++) { tone(t + i * 0.3, o, { f0: 880, dur: 0.12, vol: 0.2 * v, type: 'square', lp: 2600 }); tone(t + i * 0.3 + 0.14, o, { f0: 660, dur: 0.14, vol: 0.2 * v, type: 'square', lp: 2600 }); } },
  ambStart: (t, o, v) => { [660, 880].forEach((f, i) => tone(t + i * 0.14, o, { f0: f, dur: 0.16, vol: 0.2 * v, type: 'square', lp: 2400 })); },
  ambPickup: (t, o, v) => [523, 659, 784].forEach((f, i) => tone(t + i * 0.09, o, { f0: f, dur: 0.2, vol: 0.2 * v, type: 'triangle' })),
  ambDeliver: (t, o, v) => [659, 784, 988, 1175].forEach((f, i) => tone(t + i * 0.1, o, { f0: f, dur: 0.28, vol: 0.2 * v, type: 'triangle' })),
  bird: (t, o, v) => { const b = rnd(2600, 3600); for (let i = 0; i < 3; i++) tone(t + i * 0.11, o, { f0: b, f1: b * 1.3, dur: 0.08, vol: 0.05 * v, att: 0.01 }); },
};
const LIMIT = { step: 0, hurt: 180, oof: 120, scream: 250, crash: 250, ricochet: 60, punchHit: 90, bodyHit: 90, thud: 80, splat: 80, scrape: 150, fuse: 0, bounce: 80, whoosh: 60 };

/* ---------------- playing ---------------- */
function play(name, vol = 1, pitch = 1) {
  if (!live() || !S[name]) return;
  const now = performance.now(), lim = LIMIT[name] ?? 40;
  if (lim && last[name] && now - last[name] < lim) return;
  last[name] = now;
  S[name](ctx.currentTime + 0.001, bus, vol, pitch * rnd(0.94, 1.06));
}
// a sound that comes from somewhere in the world: louder when close, panned left/right, duller when far away
function at(name, pos, vol = 1, pitch = 1) {
  if (!live() || !S[name] || !pos) return;
  const dx = pos.x - L.x, dy = pos.y - L.y, dz = pos.z - L.z;
  const d = Math.hypot(dx, dy, dz);
  const big = name === 'explosion' ? 2.2 : 1;
  const gain = Math.pow(Math.max(0, 1 - d / (110 * big)), 2) * vol;
  if (gain < 0.01) return;
  const now = performance.now(), lim = LIMIT[name] ?? 40;
  if (lim && last[name] && now - last[name] < lim) return;
  last[name] = now;
  const g = ctx.createGain(); g.gain.value = 1;
  const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, (dx * L.rx + dz * L.rz) / (d || 1))) * 0.85;
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = Math.max(900, 16000 - d * 160);
  g.connect(p); p.connect(f); f.connect(bus);
  S[name](ctx.currentTime + 0.001 + d / 600, g, gain, pitch * rnd(0.94, 1.06));   // sound travels: far things arrive a bit later
}
function setListener(cam) {
  const e = cam.matrixWorld.elements;
  L.x = e[12]; L.y = e[13]; L.z = e[14]; L.rx = e[0]; L.ry = e[1]; L.rz = e[2];
}

/* ---------------- continuous sounds ---------------- */
let eng = null, sir = null, asir = null, amb = null, hornNodes = null;
function loopNoise(out, type, f, q = 0.7) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
  s.connect(fl); fl.connect(out); s.start(0, Math.random()); return { s, fl };
}
function startBeds() {
  // city air, distant traffic and crowd murmur: three quiet loops whose volume we steer every frame
  const city = ctx.createGain(); city.gain.value = 0.05; city.connect(bus);
  loopNoise(city, 'lowpass', 220);
  const wind = ctx.createGain(); wind.gain.value = 0.018; wind.connect(bus);
  const w = loopNoise(wind, 'bandpass', 700, 0.5);
  const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 0.13; lg.gain.value = 0.012; lfo.connect(lg); lg.connect(wind.gain); lfo.start();
  const traffic = ctx.createGain(); traffic.gain.value = 0; traffic.connect(bus);
  loopNoise(traffic, 'lowpass', 380, 1.2);
  const mur = ctx.createGain(); mur.gain.value = 0; mur.connect(bus);
  const am = ctx.createGain(); am.gain.value = 0.5; am.connect(mur);
  loopNoise(am, 'bandpass', 520, 1.4); loopNoise(am, 'bandpass', 1500, 1.8);
  const syl = ctx.createOscillator(), sg = ctx.createGain(); syl.frequency.value = 3.4; sg.gain.value = 0.4; syl.connect(sg); sg.connect(am.gain); syl.start();   // syllable rhythm
  amb = { traffic, mur, nextBird: ctx.currentTime + 4, nextHorn: ctx.currentTime + 9 };
  setInterval(() => {                               // little random ambient events
    if (!live() || !amb) return;
    const t = ctx.currentTime;
    if (t > amb.nextBird) { amb.nextBird = t + rnd(3, 9); const g = ctx.createGain(), p = ctx.createStereoPanner(); p.pan.value = rnd(-1, 1); g.connect(p); p.connect(bus); S.bird(t, g, 1); }
    if (t > amb.nextHorn) { amb.nextHorn = t + rnd(10, 26); const g = ctx.createGain(), p = ctx.createStereoPanner(), f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900; g.gain.value = 0.35; p.pan.value = rnd(-1, 1); g.connect(f); f.connect(p); p.connect(bus); S.hornBeep(t, g, 1); }
  }, 1000);
}
function startEngine() {
  if (eng || !ctx) return;
  const g = ctx.createGain(); g.gain.value = 0;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 2.5;
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
  const o2 = ctx.createOscillator(); o2.type = 'square';
  const o3 = ctx.createOscillator(); o3.type = 'triangle';
  const m2 = ctx.createGain(); m2.gain.value = 0.5; const m3 = ctx.createGain(); m3.gain.value = 0.9;
  o1.connect(lp); o2.connect(m2); m2.connect(lp); o3.connect(m3); m3.connect(lp); lp.connect(g); g.connect(bus);
  const wg = ctx.createGain(); wg.gain.value = 0; wg.connect(bus); loopNoise(wg, 'bandpass', 900, 0.6);       // wind
  const sg = ctx.createGain(); sg.gain.value = 0; sg.connect(bus); loopNoise(sg, 'bandpass', 1900, 3);         // tyre squeal
  o1.start(); o2.start(); o3.start();
  eng = { g, lp, o1, o2, o3, wg, sg };
}
function stopEngine() {
  if (!eng) return;
  const e = eng, t = ctx.currentTime; eng = null;
  e.g.gain.setTargetAtTime(0, t, 0.05); e.wg.gain.setTargetAtTime(0, t, 0.05); e.sg.gain.setTargetAtTime(0, t, 0.05);
  setTimeout(() => { try { e.o1.stop(); e.o2.stop(); e.o3.stop(); } catch (_) {} }, 400);
}
// speed 0..1 (share of top speed), throttle 0..1, skid 0..1
function drive(speed, throttle, skid) {
  if (!live()) return;
  if (!eng) { startEngine(); play('carStart', 0.8); }
  const t = ctx.currentTime;
  const sp = Math.min(1, Math.abs(speed)), gearsN = 5, gear = Math.min(gearsN - 1, Math.floor(sp * gearsN)), frac = sp * gearsN - gear;
  const f = 46 + gear * 9 + frac * 58 + throttle * 16;                          // rpm rises in each gear, then drops on the shift
  eng.o1.frequency.setTargetAtTime(f, t, 0.04); eng.o2.frequency.setTargetAtTime(f * 0.5, t, 0.04); eng.o3.frequency.setTargetAtTime(f * 0.25, t, 0.04);
  eng.lp.frequency.setTargetAtTime(420 + sp * 1300 + throttle * 800, t, 0.08);
  eng.g.gain.setTargetAtTime(0.1 + throttle * 0.1 + sp * 0.04, t, 0.08);
  eng.wg.gain.setTargetAtTime(sp * sp * 0.1, t, 0.1);
  eng.sg.gain.setTargetAtTime(Math.max(0, skid) * 0.16, t, 0.04);
}
function stopDrive() { stopEngine(); hornOff(); }
function siren(level, pan = 0) {                   // police siren: level 0..1 (how close the nearest one is)
  if (!live()) return;
  if (!sir && level > 0.02) {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 900;
    const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = 0.55; lg.gain.value = 330; l.connect(lg); lg.connect(o.frequency);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2300;
    const g = ctx.createGain(); g.gain.value = 0; const p = ctx.createStereoPanner();
    o.connect(f); f.connect(g); g.connect(p); p.connect(bus); o.start(); l.start();
    sir = { g, p };
  }
  if (sir) { const t = ctx.currentTime; sir.g.gain.setTargetAtTime(level * 0.13, t, 0.15); sir.p.pan.setTargetAtTime(pan, t, 0.15); }
}
function ambSiren(level, pan = 0) {               // ambulance two-tone 'wee-woo': level 0..1 (how close it is)
  if (!live()) return;
  if (!asir && level > 0.02) {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 760;
    const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 380;
    const l = ctx.createOscillator(); l.type = 'square'; l.frequency.value = 1.15;   // switches between the two tones
    const lg = ctx.createGain(); lg.gain.value = 190; l.connect(lg); lg.connect(o.frequency);
    const lg2 = ctx.createGain(); lg2.gain.value = 95; l.connect(lg2); lg2.connect(o2.frequency);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2600; f.Q.value = 1.2;
    const g = ctx.createGain(); g.gain.value = 0; const p = ctx.createStereoPanner();
    o.connect(f); o2.connect(f); f.connect(g); g.connect(p); p.connect(bus);
    o.start(); o2.start(); l.start();
    asir = { g, p };
  }
  if (asir) { const t = ctx.currentTime; asir.g.gain.setTargetAtTime(level * 0.11, t, 0.12); asir.p.pan.setTargetAtTime(pan, t, 0.15); }
}
function ambience(traffic, murmur) {
  if (!live() || !amb) return;
  const t = ctx.currentTime;
  amb.traffic.gain.setTargetAtTime(traffic * 0.12, t, 0.3);
  amb.mur.gain.setTargetAtTime(murmur * 0.07, t, 0.3);
}
function hornOn() {
  if (!live() || hornNodes) return;
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.02);
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1700;
  const a = ctx.createOscillator(), b = ctx.createOscillator(); a.type = b.type = 'square'; a.frequency.value = 415; b.frequency.value = 523;
  a.connect(f); b.connect(f); f.connect(g); g.connect(bus); a.start(); b.start();
  hornNodes = { g, a, b };
}
function hornOff() {
  if (!hornNodes) return;
  const h = hornNodes; hornNodes = null;
  h.g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03);
  setTimeout(() => { try { h.a.stop(); h.b.stop(); } catch (_) {} }, 200);
}
function toggleMute() {
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.02);
  return muted;
}

export const sfx = { play, at, setListener, drive, stopDrive, siren, ambSiren, ambience, hornOn, hornOff, toggleMute, get muted() { return muted; } };
