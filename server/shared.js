// Shared game core (v2): multi-map context, deterministic movement, hitscan.
// IMPORTANT: server/shared.js is an auto-generated CommonJS mirror of this file.

const TILE = 48;
const PLAYER_R = 14;
const MOVE_SPEED = 205;
const MAX_INPUT_DT = 0.05;
const VIEW_R = 900;            // fog-of-war scenery radius (soft)
const AUTOFIRE_R = 320;        // ~what fits on a portrait screen (yan kenar 190 / üst-alt 405, ortası) — no off-screen shots

// ---- map context ------------------------------------------------------------
function makeMap(def) {
  const rows = def.rows;
  const W = rows[0].length, H = rows.length;
  function isWall(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= W || ty >= H) return true;
    return rows[ty][tx] === '#';
  }
  function spawns(ch) {
    const out = [];
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++)
        if (rows[y][x] === ch) out.push({ x: x * TILE + TILE / 2, y: y * TILE + TILE / 2 });
    return out;
  }
  return { rows, W, H, isWall, spawns, worldW: W * TILE, worldH: H * TILE, palette: def.palette, name: def.name };
}

function tileAt(px, py) {
  return { tx: Math.floor(px / TILE), ty: Math.floor(py / TILE) };
}

// ---- weapons ----------------------------------------------------------------
const WEAPONS = {
  knife:   { name: 'KNIFE',    slot: 'melee',     price: 0,    dmg: 55, rof: 420, mag: -1, reserve: 0,  auto: false, spread: 0,     moveSpread: 0,     range: 52,   reload: 0,    tracer: '#ffffff', melee: true },
  usp:     { name: 'USP-9',    slot: 'secondary', price: 0,    dmg: 24, rof: 190, mag: 12, reserve: 36, auto: false, spread: 0.014, moveSpread: 0.030, range: 1500, reload: 1600, tracer: '#ffd9a0' },
  deagle:  { name: 'D-EAGLE',  slot: 'secondary', price: 700,  dmg: 52, rof: 420, mag: 7,  reserve: 35, auto: false, spread: 0.012, moveSpread: 0.040, range: 1700, reload: 1900, tracer: '#ffc060' },
  rifle:   { name: 'AK-74',    slot: 'primary',   price: 2700, dmg: 32, rof: 105, mag: 30, reserve: 90, auto: true,  spread: 0.022, moveSpread: 0.045, range: 1900, reload: 2300, tracer: '#ff9a52' },
  shotgun: { name: 'MK-8 SG',  slot: 'primary',   price: 1200, dmg: 11, rof: 800, mag: 6,  reserve: 24, auto: false, spread: 0.0,   moveSpread: 0.02,  range: 520,  reload: 2600, tracer: '#ffe08a', pellets: 7, cone: 0.19 },
  flame:   { name: 'PYRO-X',   slot: 'primary',   price: 2200, dmg: 6,  rof: 70,  mag: 60, reserve: 120, auto: true, spread: 0.06,  moveSpread: 0.02,  range: 280,  reload: 2400, tracer: '#ff7a2a', flame: true, hitR: 26 },
  railgun: { name: 'RAIL-9',   slot: 'primary',   price: 3000, dmg: 95, rof: 1100, mag: 4, reserve: 12, auto: false, spread: 0.004, moveSpread: 0.02, range: 2200, reload: 2800, tracer: '#9fd8ff', rail: true, charge: 650, pierce: true },
};

// deployable / mobility equipment (4th slot)
const EQUIP = {
  c4:    { name: 'STICKY C4',   price: 1200, fuse: 3000, dmg: 100, radius: 115, throwRange: 240 },
  turret:{ name: 'AUTO-TURRET', price: 2000, hp: 80, life: 15000, range: 220, dmg: 4, rof: 550 },
  jet:   { name: 'JET DASH',    price: 800,  dashDist: 210, cooldown: 6000, uses: 2 },
};
const ARMOR_PRICE = 650;
const ARMOR_MAX = 100;

const ECO = { start: 800, kill: 300, win: 2800, loss: 1600, lossBonus: 500, max: 16000, plantKill: 300 };
const ROUND = { buyMs: 9000, liveMs: 112000, endMs: 4500, winsNeeded: 8, matchEndMs: 12000 };
const PHASE = { WAIT: 'wait', BUY: 'buy', LIVE: 'live', END: 'end', OVER: 'over' };

// King of the Hill mode config
const KOTH = {
  captureMs: 3000,    // time standing on the flag to claim/steal it
  defendMs: 30000,    // hold duration to score a point
  pointsToWin: 5,     // first team to this many points wins the match
  radius: 70,         // capture radius around the flag
  respawnFlagMs: 2500 // brief delay before a new flag appears after a score/steal cycle
};

// chat presets (index-based protocol)
const CHAT = [
  'Go go go!', 'Enemy spotted', 'Need backup', 'Cover me', 'On my way',
  'Fall back', 'Nice shot!', 'Thanks', 'Sorry', 'Rush B',
];

// skin option counts (client renders, server relays)
const SKIN = { colors: 6, tones: 4, hats: 4, bags: 3, faces: 3, gears: 2 };

// ---- deterministic movement --------------------------------------------------
function stepMove(mp, p, mx, my, dt) {
  const len = Math.hypot(mx, my);
  if (len > 1e-6) { mx /= Math.max(1, len); my /= Math.max(1, len); }
  else { mx = 0; my = 0; }
  const d = MOVE_SPEED * Math.min(dt, MAX_INPUT_DT);
  p.x = slideAxis(mp, p.x + mx * d, p.y, true);
  p.y = slideAxis(mp, p.y + my * d, p.x, false);
}

function slideAxis(mp, v, other, isX) {
  const x = isX ? v : other;
  const y = isX ? other : v;
  const r = PLAYER_R;
  const minTx = Math.floor((x - r) / TILE), maxTx = Math.floor((x + r) / TILE);
  const minTy = Math.floor((y - r) / TILE), maxTy = Math.floor((y + r) / TILE);
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      if (!mp.isWall(tx, ty)) continue;
      const wx0 = tx * TILE, wx1 = wx0 + TILE;
      const wy0 = ty * TILE, wy1 = wy0 + TILE;
      const cx = Math.max(wx0, Math.min(x, wx1));
      const cy = Math.max(wy0, Math.min(y, wy1));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) {
        if (isX) return (x > (wx0 + wx1) / 2) ? wx1 + r : wx0 - r;
        return (y > (wy0 + wy1) / 2) ? wy1 + r : wy0 - r;
      }
    }
  }
  return v;
}

function raycastWall(mp, x0, y0, ang, maxDist) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  let t = 0;
  const step = 6;
  let px = x0, py = y0;
  while (t < maxDist) {
    t += step;
    px = x0 + dx * t; py = y0 + dy * t;
    const c = tileAt(px, py);
    if (mp.isWall(c.tx, c.ty)) {
      let lo = t - step, hi = t;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) / 2;
        const m = tileAt(x0 + dx * mid, y0 + dy * mid);
        if (mp.isWall(m.tx, m.ty)) hi = mid; else lo = mid;
      }
      return { x: x0 + dx * lo, y: y0 + dy * lo, dist: lo, wall: true };
    }
  }
  return { x: px, y: py, dist: maxDist, wall: false };
}

function segCircleHit(x0, y0, x1, y1, cx, cy, r) {
  const dx = x1 - x0, dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return null;
  let t = ((cx - x0) * dx + (cy - y0) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  const px = x0 + t * dx, py = y0 + t * dy;
  const d2 = (cx - px) ** 2 + (cy - py) ** 2;
  if (d2 <= r * r) return { t, x: px, y: py };
  return null;
}

function hasLOS(mp, x0, y0, x1, y1) {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const hit = raycastWall(mp, x0, y0, Math.atan2(y1 - y0, x1 - x0), d);
  return !hit.wall || hit.dist >= d - 1;
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
function angDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

module.exports = { TILE, PLAYER_R, MOVE_SPEED, MAX_INPUT_DT, VIEW_R, AUTOFIRE_R, makeMap, tileAt, WEAPONS, EQUIP, ARMOR_PRICE, ARMOR_MAX, ECO, ROUND, PHASE, KOTH, CHAT, SKIN, stepMove, raycastWall, segCircleHit, hasLOS, clamp, lerp, lerpAngle, angDiff };
