// Client state v2: multi-map, fog, decals, damage numbers, settings.
import * as S from './shared.js';
import { MAPS } from './maps.js';

export const settings = {
  autoFire: localStorage.getItem('ss_autofire') !== '0',
  aimAssist: localStorage.getItem('ss_assist') !== '0',
  haptics: localStorage.getItem('ss_haptics') !== '0',
  camMode: parseInt(localStorage.getItem('ss_cammode') || '0', 10),  // 0 fixed · 1 aim · 2 move
  quality: parseInt(localStorage.getItem('ss_quality') || autoQuality(), 10),  // 0 low · 1 med · 2 high
};
// guess a starting quality from the device (low-core / mobile → lower)
function autoQuality() {
  try {
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
    if (mobile && (cores <= 4 || mem <= 3)) return '0';   // low
    if (mobile) return '1';                                // med
    return '2';                                            // high (desktop)
  } catch (e) { return '1'; }
}
export function saveSetting(key, storageKey, v) {
  settings[key] = v;
  localStorage.setItem(storageKey, v ? '1' : '0');
}

export const state = {
  connected: false,
  inGame: false,
  myId: 0, myTeam: 'T', roomCode: '', roomName: '', wasInGame: false,
  map: S.makeMap(MAPS.liman), mapId: 'liman',
  me: {
    x: 0, y: 0, ang: 0, hp: 100, armor: 0, alive: true,
    money: S.ECO.start, cur: 'secondary',
    weapons: { secondary: 'usp', primary: null },
    mag: S.WEAPONS.usp.mag, res: S.WEAPONS.usp.reserve,
    reloadingMs: 0, lastShot: 0, prevFire: false, moving: false,
  },
  seq: 0,
  pending: [],
  players: new Map(),
  roster: new Map(),
  phase: S.PHASE.BUY, timeLeftMs: S.ROUND.buyMs, phaseAt: performance.now(),
  score: [0, 0], round: 1,
  serverOffset: 0, ping: 0,
  turrets: [], c4s: [], barrels: [], flag: null, gameMode: 'bomb',
  graffiti: [], // sprayed tags on the ground {x, y, e, until}
  equip: null, equipUses: 0, jetCd: 0,
  railCharge: 0, railCharging: false,
  camera: { x: 0, y: 0, zoom: 1, punch: 0 },
  effects: {
    tracers: [], flashes: [], sparks: [], marks: [], corpses: [], dmgDir: [],
    dmgNums: [], decals: [], blood: [], steps: [], casings: [], fire: [], slash: [], rail: [], booms: [],
  },
  dmgFlash: 0, shake: 0, recoilX: 0, recoilY: 0, killFlash: 0,
};

export function setMap(id) {
  if (!MAPS[id]) id = 'liman';
  state.mapId = id;
  state.map = S.makeMap(MAPS[id]);
}

export function canMove() {
  return state.me.alive && state.phase !== S.PHASE.BUY;
}
export function canShoot() {
  return state.me.alive && state.phase === S.PHASE.LIVE;
}
export function currentWeapon() {
  const wid = state.me.weapons[state.me.cur] || 'usp';
  return { id: wid, def: S.WEAPONS[wid] };
}
// v3 effects
export function addCasing(x, y, ang) {
  const side = ang + Math.PI / 2;
  state.effects.casings.push({ x, y, vx: Math.cos(side) * (60 + Math.random() * 50), vy: Math.sin(side) * (60 + Math.random() * 50) - 30, t: 0, life: 3.5, rot: Math.random() * 6 });
  if (state.effects.casings.length > 60) state.effects.casings.shift();
}
export function addFlameJet(x1, y1, x2, y2) {
  const d = Math.hypot(x2 - x1, y2 - y1), n = Math.max(3, Math.min(7, d / 40 | 0));
  for (let i = 0; i < n; i++) {
    const t = (i + Math.random()) / n;
    state.effects.fire.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40 - 20, t: 0, life: 0.28 + Math.random() * 0.22, r: 7 + t * 14 });
  }
  if (state.effects.fire.length > 120) state.effects.fire.splice(0, state.effects.fire.length - 120);
}
export function addSlash(x, y, ang) { state.effects.slash.push({ x, y, ang, t: 0, life: 0.16 }); }
export function addRailBeam(x1, y1, x2, y2) { state.effects.rail.push({ x1, y1, x2, y2, t: 0, life: 0.4 }); }
export function addExplosion(x, y, r) {
  state.effects.booms.push({ x, y, r, t: 0, life: 0.5 });
  for (let i = 0; i < 14; i++) { const a = Math.random() * 6.28, s = 80 + Math.random() * 200;
    state.effects.sparks.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: 0.4 + Math.random() * 0.3, color: i % 2 ? '#ffb347' : '#ff5a2a' }); }
}

// ---------- snapshots ----------
export function onSnapshot(m) {
  const nowP = performance.now();
  const off = m.now - nowP;
  state.serverOffset = state.serverOffset === 0 ? off : state.serverOffset * 0.9 + off * 0.1;
  state.phase = m.ph;
  state.timeLeftMs = m.tl;
  state.phaseAt = nowP;
  state.score = m.sc;
  state.round = m.rn;

  const seen = new Set();
  for (const row of m.p) {
    const [id, x, y, ang, hp, armor, alive, w, team, moving] = row;
    seen.add(id);
    if (id === state.myId) { reconcile(m, x, y, hp, armor, alive, team); continue; }
    let e = state.players.get(id);
    if (!e) {
      e = { id, x, y, ang, hp, armor, alive: !!alive, w, team, moving: !!moving,
            buf: [], footT: 0, rx: x, ry: y, rang: ang, vis: (team === state.myTeam ? 1 : 0), hitFlash: 0 };
      state.players.set(id, e);
    }
    e.hp = hp; e.armor = armor; e.w = w; e.team = team; e.moving = !!moving;
    if (e.alive && !alive) addCorpse(x, y, team, e.rang || 0);
    e.alive = !!alive;
    e.buf.push({ t: m.now, x, y, ang });
    if (e.buf.length > 30) e.buf.splice(0, e.buf.length - 30);
  }
  for (const [id, e] of state.players) if (!seen.has(id)) state.players.delete(id);

  state.turrets = m.tr || [];
  state.c4s = m.c4 || [];
  state.barrels = m.br || [];
  state.flag = m.fl || null;
  state.gameMode = m.md || 'bomb';
  if (m.me) {
    const me = state.me;
    me.money = m.me.money; me.hp = m.me.hp; me.armor = m.me.armor;
    me.cur = m.me.cur; me.weapons = m.me.w;
    me.mag = m.me.mag; me.res = m.me.res;
    me.reloadingMs = m.me.rl;
    state.equip = m.me.eq; state.equipUses = m.me.eu; state.jetCd = m.me.jcd;
  }
}

function reconcile(m, sx, sy, hp, armor, alive, team) {
  const me = state.me;
  const wasAlive = me.alive;
  me.hp = hp; me.armor = armor; me.alive = !!alive;
  state.myTeam = team;
  if (wasAlive && !alive) { addCorpse(me.x, me.y, team, me.rang || 0); state.dmgFlash = 1; }
  const ls = m.ls || 0;
  state.pending = state.pending.filter(i => i.seq > ls);
  const px = me.x, py = me.y;
  me.x = sx; me.y = sy;
  if (canMove()) for (const i of state.pending) S.stepMove(state.map, me, i.mx, i.my, i.dt);
  const err = Math.hypot(me.x - px, me.y - py);
  if (err < 24) { me.x = px + (me.x - px) * 0.35; me.y = py + (me.y - py) * 0.35; }
}

export function updateInterpolation() {
  const renderT = performance.now() + state.serverOffset - 120;
  for (const e of state.players.values()) {
    const b = e.buf;
    if (b.length === 0) continue;
    let a = b[0], c = b[b.length - 1];
    for (let i = 0; i < b.length - 1; i++)
      if (b[i].t <= renderT && b[i + 1].t >= renderT) { a = b[i]; c = b[i + 1]; break; }
    if (renderT >= c.t) { e.rx = c.x; e.ry = c.y; e.rang = c.ang; }
    else if (renderT <= a.t) { e.rx = a.x; e.ry = a.y; e.rang = a.ang; }
    else {
      const t = (renderT - a.t) / Math.max(1, c.t - a.t);
      e.rx = S.lerp(a.x, c.x, t);
      e.ry = S.lerp(a.y, c.y, t);
      e.rang = S.lerpAngle(a.ang, c.ang, t);
    }
    while (b.length > 2 && b[1].t < renderT - 400) b.shift();
  }
}

// fog-of-war visibility for an enemy entity (teammates always visible)
export function updateVisibility(dt) {
  const eye = cameraEye();
  for (const e of state.players.values()) {
    if (e.team === state.myTeam) {
      e.vis = 1;                               // teammates are ALWAYS fully visible, instantly
    } else {
      let want = 0;
      if (e.alive) {
        const d = Math.hypot(e.rx - eye.x, e.ry - eye.y);
        if (d < S.VIEW_R && S.hasLOS(state.map, eye.x, eye.y, e.rx, e.ry)) want = 1;
      }
      e.vis = S.clamp(e.vis + (want ? dt * 8 : -dt * 5), 0, 1);
    }
    e.hitFlash = Math.max(0, e.hitFlash - dt * 6);
  }
}

// ---------- effects ----------
export function addTracer(x1, y1, x2, y2, color) { state.effects.tracers.push({ x1, y1, x2, y2, color, t: 0, life: 0.09 }); }
export function addFlash(x, y, ang) { state.effects.flashes.push({ x, y, ang, t: 0, life: 0.06 }); }
export function addSparks(x, y, n, color) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 160;
    state.effects.sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0, life: 0.25 + Math.random() * 0.2, color });
  }
}
export function addHitmark() { state.effects.marks.push({ t: 0, life: 0.22 }); }
export function addCorpse(x, y, team, ang) {
  state.effects.corpses.push({ x, y, team, ang: ang || 0, t: 0, life: 3.2 });
  state.effects.blood.push({ x: x + 5, y: y + 4, t: 0, life: 22, r: 10 + Math.random() * 8, rot: Math.random() * Math.PI });
  if (state.effects.blood.length > 24) state.effects.blood.shift();
}
export function addDecal(x, y) {
  state.effects.decals.push({ x, y, t: 0, life: 9, r: 2.5 + Math.random() * 2 });
  if (state.effects.decals.length > 70) state.effects.decals.shift();
}
export function addFootprint(x, y, ang, side) {
  state.effects.steps.push({ x: x + Math.cos(ang + Math.PI / 2) * 5 * side, y: y + Math.sin(ang + Math.PI / 2) * 5 * side, ang, t: 0, life: 4 });
  if (state.effects.steps.length > 90) state.effects.steps.shift();
}
export function addDmgNum(x, y, dmg) {
  state.effects.dmgNums.push({ x: x + (Math.random() - 0.5) * 10, y, dmg, t: 0, life: 0.75 });
}
export function addDmgDir(fromX, fromY) {
  const a = Math.atan2(fromY - state.me.y, fromX - state.me.x);
  state.effects.dmgDir.push({ a, t: 0, life: 0.8 });
  state.dmgFlash = Math.min(1, state.dmgFlash + 0.55);
}
export function killPunch() { state.camera.punch = Math.min(1, state.camera.punch + 1); }

export function updateEffects(dt) {
  const fx = state.effects;
  for (const list of [fx.tracers, fx.flashes, fx.marks, fx.corpses, fx.dmgDir, fx.dmgNums, fx.decals, fx.blood, fx.steps, fx.slash, fx.rail, fx.booms]) {
    for (let i = list.length - 1; i >= 0; i--) { list[i].t += dt; if (list[i].t > list[i].life) list.splice(i, 1); }
  }
  for (let i = fx.sparks.length - 1; i >= 0; i--) {
    const s = fx.sparks[i];
    s.t += dt; s.x += s.vx * dt; s.y += s.vy * dt; s.vx *= 0.9; s.vy *= 0.9;
    if (s.t > s.life) fx.sparks.splice(i, 1);
  }
  for (let i = fx.casings.length - 1; i >= 0; i--) {
    const c = fx.casings[i];
    c.t += dt; c.x += c.vx * dt; c.y += c.vy * dt; c.vx *= 0.88; c.vy = c.vy * 0.88 + 60 * dt; c.rot += dt * 9;
    if (c.t > c.life) fx.casings.splice(i, 1);
  }
  for (let i = fx.fire.length - 1; i >= 0; i--) {
    const f = fx.fire[i];
    f.t += dt; f.x += f.vx * dt; f.y += f.vy * dt; f.r += dt * 26;
    if (f.t > f.life) fx.fire.splice(i, 1);
  }
  state.dmgFlash = Math.max(0, state.dmgFlash - dt * 1.6);
  state.shake = Math.max(0, state.shake - dt * 6);
  state.camera.punch = Math.max(0, state.camera.punch - dt * 3.2);
  state.killFlash = Math.max(0, state.killFlash - dt * 4.5);
  const rk = Math.pow(0.0004, dt);
  state.recoilX *= rk; state.recoilY *= rk;
}

// camera eye: me, or spectated teammate when dead
export function cameraEye() {
  if (state.me.alive || !state.inGame) return { x: state.me.x, y: state.me.y };
  let best = null, bd = Infinity;
  for (const e of state.players.values()) {
    if (!e.alive || e.team !== state.myTeam) continue;
    const d = Math.hypot(e.rx - state.me.x, e.ry - state.me.y);
    if (d < bd) { bd = d; best = e; }
  }
  return best ? { x: best.rx, y: best.ry } : { x: state.me.x, y: state.me.y };
}

export function nameOf(id) { const r = state.roster.get(id); return r ? r.name : '???'; }
export function teamOf(id) {
  if (id === state.myId) return state.myTeam;
  const r = state.roster.get(id);
  return r ? r.team : 'T';
}
export function skinOf(id) {
  const r = state.roster.get(id);
  return (r && r.skin) || { c: 0, s: 0, h: 0 };
}
