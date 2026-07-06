// Renderer v2: palette-driven maps, fog of war, decals, skins, kill-punch zoom.
import * as S from './shared.js';
import { PALETTES } from './maps.js';
import { state, currentWeapon, skinOf, cameraEye, settings } from './state.js';
import { input } from './input.js';
// roundRect polyfill for older mobile webviews
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    if (typeof r === 'number') r = { tl: r, tr: r, br: r, bl: r };
    else if (Array.isArray(r)) r = { tl: r[0]||0, tr: r[1]||0, br: r[2]||0, bl: r[3]||0 };
    this.beginPath();
    this.moveTo(x + r.tl, y);
    this.lineTo(x + w - r.tr, y); this.quadraticCurveTo(x + w, y, x + w, y + r.tr);
    this.lineTo(x + w, y + h - r.br); this.quadraticCurveTo(x + w, y + h, x + w - r.br, y + h);
    this.lineTo(x + r.bl, y + h); this.quadraticCurveTo(x, y + h, x, y + h - r.bl);
    this.lineTo(x, y + r.tl); this.quadraticCurveTo(x, y, x + r.tl, y);
    this.closePath();
    return this;
  };
}


const WALL_H = 13;
const APRON = 2;
export const ZOOM = 1.05;   // pulled back — fog covers distance, see more of the field

const TEAM = { T: '#ff8a3d', CT: '#35c4c8' };
const TEAM_DARK = { T: '#b35a1e', CT: '#1e7f83' };
const ACCENTS = ['#ffd23e', '#e84a5f', '#7bd389', '#5aa9e6', '#c893e0', '#f5f5f0'];
const TONES = ['#f6e2be', '#e0b98a', '#b98356', '#8a5c38'];

let canvas, ctx, W = 0, H = 0, DPR = 1;
let floorCv = null, fogCv = null, fogCtx = null;
let props = [];
let landmark = null;
let atmos = [];
let pal = PALETTES.sunset;
let FLOOR_X = 0, FLOOR_Y = 0;

export function initRender(cv) {
  canvas = cv;
  ctx = canvas.getContext('2d', { alpha: false });
  resize();
  window.addEventListener('resize', resize);
}
export function applyQuality() {
  resize();
  if (state.map) rebuildMap();
}

function resize() {
  const q = settings.quality === undefined ? 1 : settings.quality;
  const dprCap = q === 0 ? 1.25 : (q === 1 ? 1.6 : 2);   // lower render resolution on weak devices = big FPS win
  DPR = Math.min(dprCap, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.floor(W * DPR);
  canvas.height = Math.floor(H * DPR);
  fogCv = document.createElement('canvas');
  fogCv.width = Math.ceil(W / 2); fogCv.height = Math.ceil(H / 2);
  fogCtx = fogCv.getContext('2d');
}

// call after state.map changes
export function rebuildMap() {
  pal = PALETTES[state.map.palette] || PALETTES.sunset;
  FLOOR_X = -APRON * S.TILE; FLOOR_Y = -APRON * S.TILE;
  bakeFloor();
  placeProps();
}

export function screenToWorld(sx, sy) {
  const dx = (sx - W / 2) / curZ, dy = (sy - H / 2) / curZ;
  // invert camera rotation
  const c = Math.cos(-curRot), s = Math.sin(-curRot);
  return { x: curCx + (dx * c - dy * s), y: curCy + (dx * s + dy * c) };
}
export function getCamRot() { return curRot; }

function hash(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >> 13)) * 1274126177; return ((h ^ (h >> 16)) >>> 0) / 4294967295; }

// ---------------------------------------------------------------- floor bake
function bakeFloor() {
  const mp = state.map;
  const w = (mp.W + APRON * 2) * S.TILE;
  const h = (mp.H + APRON * 2) * S.TILE;
  floorCv = document.createElement('canvas');
  floorCv.width = w; floorCv.height = h;
  const c = floorCv.getContext('2d');

  const g = c.createLinearGradient(0, 0, w, h * 0.3);
  g.addColorStop(0, pal.floorA);
  g.addColorStop(1, pal.floorB);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);

  for (let ty = -APRON; ty < mp.H + APRON; ty++) {
    for (let tx = -APRON; tx < mp.W + APRON; tx++) {
      const px = (tx + APRON) * S.TILE, py = (ty + APRON) * S.TILE;
      const v = hash(tx, ty);
      if (v > 0.5) {
        c.fillStyle = `rgba(0,0,0,${(v - 0.5) * 0.08})`;
        c.fillRect(px, py, S.TILE, S.TILE);
      }
      const n = 3 + Math.floor(v * 4);
      for (let i = 0; i < n; i++) {
        const r = hash(tx * 31 + i, ty * 17 + i);
        c.fillStyle = r > 0.5 ? pal.speckLight : pal.speckDark;
        c.fillRect(px + (r * 97 % 1) * S.TILE, py + (r * 53 % 1) * S.TILE, 2, 2);
      }
      // cracks on some open tiles
      if (tx >= 0 && ty >= 0 && tx < mp.W && ty < mp.H && !mp.isWall(tx, ty) && hash(tx * 11, ty * 13) > 0.86) {
        c.strokeStyle = 'rgba(0,0,0,0.10)';
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(px + 8, py + 12 + v * 20);
        c.lineTo(px + 22 + v * 10, py + 22);
        c.lineTo(px + 40, py + 30 + v * 10);
        c.stroke();
      }
    }
  }

  // baked wall shadows
  c.save();
  if ((settings.quality === undefined ? 1 : settings.quality) > 0 && 'filter' in c) c.filter = 'blur(5px)';
  c.fillStyle = pal.shadow;
  for (let ty = 0; ty < mp.H; ty++)
    for (let tx = 0; tx < mp.W; tx++)
      if (mp.isWall(tx, ty))
        c.fillRect((tx + APRON) * S.TILE + pal.shadowDX, (ty + APRON) * S.TILE + pal.shadowDY, S.TILE, S.TILE);
  c.restore();
  c.fillStyle = pal.floorB;
  for (let ty = 0; ty < mp.H; ty++)
    for (let tx = 0; tx < mp.W; tx++)
      if (mp.isWall(tx, ty))
        c.fillRect((tx + APRON) * S.TILE, (ty + APRON) * S.TILE, S.TILE, S.TILE);

  // AO strips beside walls
  for (let ty = 0; ty < mp.H; ty++) {
    for (let tx = 0; tx < mp.W; tx++) {
      if (mp.isWall(tx, ty)) continue;
      const px = (tx + APRON) * S.TILE, py = (ty + APRON) * S.TILE;
      const strip = 7;
      const sides = [
        [mp.isWall(tx, ty - 1), 0, py, 0, py + strip, px, py, S.TILE, strip],
        [mp.isWall(tx, ty + 1), 0, py + S.TILE, 0, py + S.TILE - strip, px, py + S.TILE - strip, S.TILE, strip],
        [mp.isWall(tx - 1, ty), px, 0, px + strip, 0, px, py, strip, S.TILE],
        [mp.isWall(tx + 1, ty), px + S.TILE, 0, px + S.TILE - strip, 0, px + S.TILE - strip, py, strip, S.TILE],
      ];
      for (const [on, gx0, gy0, gx1, gy1, rx, ry, rw, rh] of sides) {
        if (!on) continue;
        const gg = c.createLinearGradient(gx0, gy0, gx1, gy1);
        gg.addColorStop(0, pal.aoColor); gg.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = gg;
        c.fillRect(rx, ry, rw, rh);
      }
    }
  }

  // night palette: warm lamp pools baked near prop markers + seeded spots
  if (pal.lamp) {
    const spots = [];
    for (let ty = 0; ty < mp.H; ty++)
      for (let tx = 0; tx < mp.W; tx++) {
        if (mp.rows[ty][tx] === 'P') spots.push([tx + 0.5, ty + 0.5]);
        else if (!mp.isWall(tx, ty) && hash(tx * 5, ty * 9) > 0.955) spots.push([tx + 0.5, ty + 0.5]);
      }
    for (const [sx, sy] of spots) {
      const cx = (sx + APRON) * S.TILE, cy = (sy + APRON) * S.TILE;
      const lg = c.createRadialGradient(cx, cy, 0, cx, cy, pal.lamp.r);
      lg.addColorStop(0, pal.lamp.color);
      lg.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = lg;
      c.beginPath(); c.arc(cx, cy, pal.lamp.r, 0, Math.PI * 2); c.fill();
    }
  }

  // ---------- street-life decor: graffiti, stains, skidmarks, papers ----------
  const GRAF = ['#ff5f9e', '#4cd7ff', '#c8ff4c', '#ffb84c', '#b98cff'];
  const TAGS = ['AX7', 'ZKR', '\u2620', 'REKT', 'GG', '\u2691', 'X'];
  for (let ty = 1; ty < mp.H - 1; ty++) {
    for (let tx = 1; tx < mp.W - 1; tx++) {
      if (mp.isWall(tx, ty)) continue;
      const px = (tx + APRON) * S.TILE, py = (ty + APRON) * S.TILE;
      const hv = hash(tx * 71, ty * 37);
      const nearWall = mp.isWall(tx - 1, ty) || mp.isWall(tx + 1, ty) || mp.isWall(tx, ty - 1);
      // graffiti spray near walls
      if (nearWall && hv > 0.84) {
        const col = GRAF[Math.floor(hv * 41) % GRAF.length];
        c.save();
        c.translate(px + S.TILE / 2, py + S.TILE / 2);
        c.rotate((hv - 0.95) * 3);
        c.globalAlpha = 0.5;
        c.fillStyle = col;
        c.font = '900 ' + (13 + hv * 14).toFixed(0) + 'px "Trebuchet MS", sans-serif';
        c.textAlign = 'center';
        c.fillText(TAGS[Math.floor(hv * 113) % TAGS.length], 0, 5);
        c.globalAlpha = 0.18;
        c.beginPath(); c.arc(0, 0, 15, 0, Math.PI * 2); c.fill();
        c.restore();
      }
      // oil stains
      if (hv > 0.79 && hv <= 0.82) {
        c.globalAlpha = 0.28;
        c.fillStyle = '#151210';
        c.beginPath(); c.ellipse(px + 24, py + 24, 14 + hv * 20, 9, hv * 3, 0, Math.PI * 2); c.fill();
        c.globalAlpha = 1;
      }
      // skid marks
      if (hv > 0.755 && hv <= 0.78) {
        c.strokeStyle = 'rgba(20,14,10,0.3)';
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(px + 4, py + 30);
        c.quadraticCurveTo(px + 24, py + 22 + hv * 10, px + 46, py + 34);
        c.stroke();
        c.beginPath();
        c.moveTo(px + 4, py + 38);
        c.quadraticCurveTo(px + 24, py + 30 + hv * 10, px + 46, py + 42);
        c.stroke();
      }
      // papers / debris
      if (hv > 0.70 && hv <= 0.735) {
        c.save(); c.translate(px + 20, py + 26); c.rotate(hv * 6);
        c.fillStyle = 'rgba(235,228,210,0.55)';
        c.fillRect(-4, -5, 8, 10);
        c.restore();
      }
    }
  }
  // spawn zone markings: faded team letters + arrows
  const markZone = (ch2, label, color) => {
    const sps = mp.spawns(ch2);
    if (!sps.length) return;
    let ax = 0, ay = 0;
    for (const s of sps) { ax += s.x; ay += s.y; }
    ax = ax / sps.length + APRON * S.TILE; ay = ay / sps.length + APRON * S.TILE;
    c.save();
    c.globalAlpha = 0.16;
    c.fillStyle = color;
    c.font = '900 84px "Trebuchet MS", sans-serif';
    c.textAlign = 'center';
    c.fillText(label, ax, ay + 30);
    c.globalAlpha = 0.22;
    const dir = ch2 === 'T' ? 1 : -1;
    for (let i = 0; i < 3; i++) {
      const yy = ay + dir * (70 + i * 34);
      c.beginPath();
      c.moveTo(ax - 16, yy); c.lineTo(ax, yy + dir * 16); c.lineTo(ax + 16, yy);
      c.lineWidth = 6; c.strokeStyle = color; c.stroke();
    }
    c.restore();
  };
  markZone('T', 'T', '#ff8a3d');
  markZone('C', 'CT', '#35c4c8');

  if (pal.ocean) {
    const band = 20;
    c.fillStyle = 'rgba(255,242,214,0.5)';
    c.fillRect(0, 0, w, band); c.fillRect(0, h - band, w, band);
    c.fillRect(0, 0, band, h); c.fillRect(w - band, 0, band, h);
  }
}

function placeProps() {
  props = [];
  const mp = state.map;
  if (pal.props === 'palm') {
    const ring = [];
    for (let tx = -1; tx <= mp.W; tx += 3) { ring.push([tx, -1.2]); ring.push([tx + 1.4, mp.H + 0.3]); }
    for (let ty = 1; ty < mp.H; ty += 3) { ring.push([-1.3, ty]); ring.push([mp.W + 0.3, ty + 1.2]); }
    for (const [tx, ty] of ring) {
      const j = hash(tx * 13 | 0, ty * 7 | 0);
      if (j < 0.35) continue;
      props.push({ kind: 'palm', x: (tx + j * 0.8) * S.TILE, y: (ty + j * 0.5) * S.TILE, s: 0.8 + j * 0.5, phase: j * 7 });
    }
  }
  for (let ty = 0; ty < mp.H; ty++)
    for (let tx = 0; tx < mp.W; tx++) {
      if (mp.rows[ty][tx] === 'P')
        props.push({ kind: pal.props, x: (tx + 0.5) * S.TILE, y: (ty + 0.5) * S.TILE, s: 1, phase: tx });
      else if (mp.rows[ty][tx] === 'L')
        landmark = { x: (tx + 0.5) * S.TILE, y: (ty + 0.5) * S.TILE, kind: pal.landmark || 'statue' };
      else if (!mp.isWall(tx, ty)) {
        const hv = hash(tx * 91, ty * 53);
        if (hv > 0.985) props.push({ kind: 'crate', x: (tx + 0.5) * S.TILE, y: (ty + 0.5) * S.TILE, s: 0.8 + hv, phase: tx });
      }
    }
  // drifting atmosphere particles
  atmos = [];
  for (let i = 0; i < 46; i++)
    atmos.push({ x: Math.random() * mp.worldW, y: Math.random() * mp.worldH,
      vx: (Math.random() - 0.5) * 12, vy: (Math.random() - 0.5) * 12 + 4,
      r: 1 + Math.random() * 2, ph: Math.random() * 6.28 });
}

// ---------------------------------------------------------------- frame
export function render(now, dt) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  // expire finished emotes / graffiti
  if (state.graffiti.length) state.graffiti = state.graffiti.filter(g => now < g.until);
  const mp = state.map;

  const Z = ZOOM * (1 + state.camera.punch * 0.09);
  const shake = state.shake;
  const cx = state.camera.x + state.recoilX + (shake ? (Math.random() - 0.5) * shake * 7 : 0);
  const cy = state.camera.y + state.recoilY + (shake ? (Math.random() - 0.5) * shake * 7 : 0);

  // ocean / outside backdrop in pure screen space
  drawOutside(now, cx, cy, Z);

  // ---- camera rotation (modes: 0 fixed · 1 aim-follow · 2 move-follow) ----
  updateCamRot(dt);
  // ---- world space: everything below draws in raw world coordinates ----
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(Z, Z);
  ctx.rotate(curRot);
  ctx.translate(-cx, -cy);
  const ox = 0, oy = 0;
  curZ = Z; curCx = cx; curCy = cy;

  ctx.drawImage(floorCv, FLOOR_X, FLOOR_Y);
  if (landmark) drawLandmark(landmark, ox, oy, now);
  drawGraffiti(ox, oy, now);

  const fx = state.effects;
  // ground layers: footprints → decals → blood → corpses
  for (const s of fx.steps) {
    ctx.save();
    ctx.globalAlpha = 0.22 * (1 - s.t / s.life);
    ctx.translate(s.x + ox, s.y + oy);
    ctx.rotate(s.ang);
    ctx.fillStyle = 'rgba(40,25,12,1)';
    ctx.beginPath(); ctx.ellipse(0, 0, 4.5, 2.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  for (const d of fx.decals) {
    ctx.globalAlpha = Math.min(1, 2 * (1 - d.t / d.life)) * 0.55;
    ctx.fillStyle = 'rgba(30,18,8,1)';
    ctx.beginPath(); ctx.arc(d.x + ox, d.y + oy, d.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const b of fx.blood) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, 3 * (1 - b.t / b.life)) * 0.5;
    ctx.translate(b.x + ox, b.y + oy);
    ctx.rotate(b.rot);
    ctx.fillStyle = '#6e1f12';
    ctx.beginPath(); ctx.ellipse(0, 0, b.r * (1 + Math.min(1, b.t) * 0.3), b.r * 0.65, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  for (const c of fx.corpses) drawCorpse(c, ox, oy);

  const hw = W / 2 / Z, hh = H / 2 / Z;
  const tx0 = Math.max(0, Math.floor((cx - hw) / S.TILE) - 1);
  const tx1 = Math.min(mp.W - 1, Math.ceil((cx + hw) / S.TILE) + 1);
  const ty0 = Math.max(0, Math.floor((cy - hh) / S.TILE) - 1);
  const ty1 = Math.min(mp.H - 1, Math.ceil((cy + hh) / S.TILE) + 2);

  const draws = [];
  for (let ty = ty0; ty <= ty1; ty++)
    for (let tx = tx0; tx <= tx1; tx++)
      if (mp.isWall(tx, ty)) draws.push({ y: ty * S.TILE + S.TILE, wall: [tx, ty] });

  if (state.inGame && state.me.alive) draws.push({ y: state.me.y + S.PLAYER_R, me: true });
  for (const e of state.players.values())
    if (e.alive && e.vis > 0.02) draws.push({ y: e.ry + S.PLAYER_R, ent: e });

  draws.sort((a, b) => a.y - b.y);

  ctx.fillStyle = pal.shadow;
  for (const d of draws) {
    if (d.wall) continue;
    const x = d.me ? state.me.x : d.ent.rx;
    const y = d.me ? state.me.y : d.ent.ry;
    const a = d.me ? 1 : d.ent.vis;
    ctx.globalAlpha = 0.6 * a;
    ctx.beginPath();
    ctx.ellipse(x + ox + pal.shadowDX * 0.5, y + oy + pal.shadowDY * 0.55, S.PLAYER_R * 0.95, S.PLAYER_R * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  for (const d of draws) {
    if (d.wall) drawWall(d.wall[0], d.wall[1], ox, oy);
    else if (d.me) { drawPlayer(state.me.x, state.me.y, state.me.ang, state.myTeam, null, state.me.hp, ox, oy, 1, skinOf(state.myId)); }
    else drawPlayer(d.ent.rx, d.ent.ry, d.ent.rang, d.ent.team, d.ent, d.ent.hp, ox, oy, d.ent.vis, skinOf(d.ent.id));
  }

  if (state.flag) drawFlag(state.flag, ox, oy, now);
  drawBarrels(ox, oy, now);
  drawDeployables(ox, oy, now);
  drawEffects(ox, oy);
  drawAtmosphere(ox, oy, now);
  drawLaser();
  drawProps(now, ox, oy);
  drawDmgNums(ox, oy);
  ctx.restore();
  // ---- screen space passes ----
  drawFog(dt);
  drawGrade();
  if (state.flag) drawFlagPointer(state.flag);
  drawCrosshair();
  drawScreenFx();
}

// arrow at screen edge pointing to the flag when it's off-screen
function drawFlagPointer(f) {
  const sx = w2sx(f.x, f.y), sy = w2sy(f.x, f.y);
  const margin = 46;
  const onScreen = sx > margin && sx < W - margin && sy > margin && sy < H - margin;
  if (onScreen) return;
  const owner = f.o === 0 ? 'T' : (f.o === 1 ? 'CT' : null);
  const col = owner ? TEAM[owner] : '#ffd23e';
  const cxs = W / 2, cys = H / 2;
  const ang = Math.atan2(sy - cys, sx - cxs);
  const rx = Math.min(W - margin, Math.max(margin, cxs + Math.cos(ang) * (W * 0.42)));
  const ry = Math.min(H - margin, Math.max(margin, cys + Math.sin(ang) * (H * 0.42)));
  ctx.save();
  ctx.translate(rx, ry);
  ctx.rotate(ang);
  ctx.fillStyle = col;
  ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-8, -9); ctx.lineTo(-8, 9); ctx.closePath();
  ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6;
  ctx.fill();
  ctx.restore();
  // small flag icon at the arrow base
  ctx.save();
  ctx.translate(rx, ry);
  ctx.fillStyle = col; ctx.globalAlpha = 0.9;
  ctx.font = '900 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('⚑', 0, -18);
  ctx.restore();
  ctx.textBaseline = 'alphabetic';
}

let curZ = ZOOM, curCx = 0, curCy = 0, curRot = 0;
function updateCamRot(dt) {
  // FIXED orientation based on your spawn side: the map is turned ONCE so your
  // team always advances "up" the screen, then it never rotates again (no motion sickness).
  //   camMode 0 = SPAWN  → T sees normal, CT sees the map flipped 180° (both push upward)
  //   camMode 1 = NORTH  → map never turned, classic top-down
  const mode = settings.camMode === undefined ? 0 : settings.camMode;
  const target = (mode === 0 && state.myTeam === 'T') ? Math.PI : 0;
  // ease only on the rare change (team assign / map load), then hold rock-steady
  let d = target - curRot;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  if (Math.abs(d) < 0.003) { curRot = target; return; }
  curRot += d * Math.min(1, dt * 5);
}
function w2sx(wx, wy) { const dx = (wx - curCx), dy = (wy - curCy); return (dx * Math.cos(curRot) - dy * Math.sin(curRot)) * curZ + W / 2; }
function w2sy(wx, wy) { const dx = (wx - curCx), dy = (wy - curCy); return (dx * Math.sin(curRot) + dy * Math.cos(curRot)) * curZ + H / 2; }

function drawOutside(now, cx, cy, Z) {
  curZ = Z; curCx = cx; curCy = cy;
  if (pal.ocean) {
    const grd = ctx.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0, pal.oceanA);
    grd.addColorStop(1, pal.oceanB);
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, W, H);
    const left = w2sx(FLOOR_X, FLOOR_Y), top = w2sy(FLOOR_X, FLOOR_Y);
    const fw = floorCv.width * Z, fh = floorCv.height * Z;
    ctx.strokeStyle = 'rgba(235,248,240,0.5)';
    ctx.lineWidth = 3;
    const pulse = 6 + Math.sin(now / 900) * 5;
    ctx.strokeRect(left - pulse, top - pulse, fw + pulse * 2, fh + pulse * 2);
    ctx.strokeStyle = 'rgba(235,248,240,0.22)';
    const pulse2 = 22 + Math.cos(now / 1300) * 8;
    ctx.strokeRect(left - pulse2, top - pulse2, fw + pulse2 * 2, fh + pulse2 * 2);
  } else {
    ctx.fillStyle = pal.groundOut;
    ctx.fillRect(0, 0, W, H);
  }
}

// ---------------------------------------------------------------- walls
function drawWall(tx, ty, ox, oy) {
  const mp = state.map;
  const x = tx * S.TILE + ox, y = ty * S.TILE + oy;
  const v = hash(tx, ty) * 0.06;
  const southOpen = !mp.isWall(tx, ty + 1);

  if (southOpen) {
    const fg = ctx.createLinearGradient(0, y + S.TILE - WALL_H, 0, y + S.TILE);
    fg.addColorStop(0, pal.wallFaceA);
    fg.addColorStop(1, pal.wallFaceB);
    ctx.fillStyle = fg;
    ctx.fillRect(x, y + S.TILE - WALL_H, S.TILE, WALL_H);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x, y + S.TILE - 2, S.TILE, 2);
  }

  const tyTop = y - WALL_H;
  ctx.fillStyle = v > 0.03 ? pal.wallTopB : pal.wallTopA;
  ctx.fillRect(x, tyTop, S.TILE, S.TILE);

  const nOpen = !mp.isWall(tx, ty - 1), wOpen = !mp.isWall(tx - 1, ty), eOpen = !mp.isWall(tx + 1, ty);
  if (wOpen) { ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(x, tyTop, 3, S.TILE); }
  if (nOpen) { ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x, tyTop, S.TILE, 3); }
  if (eOpen) { ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(x + S.TILE - 3, tyTop, 3, S.TILE); }
  if (southOpen) { ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(x, tyTop + S.TILE - 3, S.TILE, 3); }

  if (hash(tx * 3, ty * 5) > 0.6) {
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(x + 8, tyTop + S.TILE / 2, S.TILE - 16, 1);
  }
}

// ---------------------------------------------------------------- players
// detailed weapon models, drawn in the player's facing frame (already rotated)
function drawWeaponModel(wid, accent) {
  if (wid === 'knife') {
    ctx.fillStyle = '#2a2620'; ctx.fillRect(11, -1.6, 6, 3.2);          // grip
    const g = ctx.createLinearGradient(16, 0, 27, 0);
    g.addColorStop(0, '#eef2f6'); g.addColorStop(1, '#b8c0c8');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(16, -2.4); ctx.lineTo(28, 0); ctx.lineTo(16, 2.4); ctx.closePath(); ctx.fill();
    return;
  }
  if (wid === 'flame') {
    ctx.fillStyle = '#3a2a18'; ctx.fillRect(11, -3.6, 12, 7.2);        // tank body
    ctx.fillStyle = '#c2571f'; ctx.fillRect(22, -2.4, 9, 4.8);         // nozzle
    ctx.fillStyle = '#ffc23a'; ctx.fillRect(30, -1.4, 3, 2.8);         // pilot flame
    ctx.fillStyle = '#5a3a1e'; ctx.fillRect(13, -4.6, 5, 2);           // fuel gauge
    return;
  }
  if (wid === 'shotgun') {
    ctx.fillStyle = '#3a2c1a'; ctx.fillRect(11, -3, 8, 6);             // stock/receiver
    ctx.fillStyle = '#1e1a14'; ctx.fillRect(18, -3.4, 16, 3.2);        // double barrel
    ctx.fillStyle = '#2a2620'; ctx.fillRect(18, 0.2, 16, 3.2);
    ctx.fillStyle = '#4a3a24'; ctx.fillRect(15, 2, 5, 4);             // pump
    return;
  }
  if (wid === 'railgun') {
    ctx.fillStyle = '#26303f'; ctx.fillRect(10, -3.4, 12, 6.8);        // body
    const rg = ctx.createLinearGradient(20, 0, 36, 0);
    rg.addColorStop(0, '#3a4a60'); rg.addColorStop(1, '#5a7ab0');
    ctx.fillStyle = rg; ctx.fillRect(20, -2, 16, 4);                   // rail barrel
    ctx.fillStyle = '#9fd8ff'; ctx.beginPath(); ctx.arc(22, 0, 2.4, 0, Math.PI * 2); ctx.fill(); // coil glow
    ctx.fillStyle = '#4a5a72'; ctx.fillRect(14, 2.5, 5, 4);          // grip
    return;
  }
  if (wid === 'rifle') {
    ctx.fillStyle = '#2b2118'; ctx.fillRect(9, -2.6, 6, 5.2);          // receiver
    ctx.fillStyle = '#1a1512'; ctx.fillRect(14, -1.8, 16, 3.6);        // barrel + handguard
    ctx.fillStyle = '#3a2c1a'; ctx.fillRect(28, -1.2, 4, 2.4);         // muzzle
    ctx.fillStyle = '#241c14'; ctx.fillRect(11, 2.4, 5, 5);          // magazine
    ctx.fillStyle = '#4a3a28'; ctx.fillRect(8, -2, 3, 4);             // stock
    return;
  }
  // pistols (usp / deagle)
  const len = wid === 'deagle' ? 15 : 13;
  ctx.fillStyle = '#242020'; ctx.fillRect(11, -2.2, len, 4.4);         // slide
  ctx.fillStyle = '#3a3230'; ctx.fillRect(11, -2.2, len, 1.6);         // top highlight
  ctx.fillStyle = '#1a1614'; ctx.fillRect(11, 1.8, 5, 4);           // grip
  if (wid === 'deagle') { ctx.fillStyle = '#c9a24a'; ctx.fillRect(11 + len - 2, -1.4, 2, 2.8); } // gold muzzle accent
}

function drawPlayer(x, y, ang, team, ent, hp, ox, oy, alpha, skin) {
  const sx = x + ox, sy = y + oy;
  const col = TEAM[team], dark = TEAM_DARK[team];
  const accent = ACCENTS[skin.c] || ACCENTS[0];
  const tone = TONES[skin.s] || TONES[0];

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(sx, sy);
  const t = performance.now();
  const moving = ent ? ent.moving : state.me.moving;
  const stride = moving ? Math.sin(t / 95 + (ent ? ent.id : 0) * 2) : 0;
  const wid = ent ? ent.w : currentWeapon().id;

  // ground contact shadow (soft, gives the figure weight)
  ctx.save();
  ctx.rotate(ang);
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.beginPath(); ctx.ellipse(0, 0, S.PLAYER_R + 2, S.PLAYER_R - 2, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // everything below is drawn in the player's facing frame
  ctx.rotate(ang);

  // ---- legs: two boots striding along the facing axis ----
  ctx.fillStyle = '#20242a';
  ctx.save(); ctx.translate(-2, -6); ctx.rotate(stride * 0.35);
  ctx.beginPath(); ctx.roundRect(-3, -3.2, 11, 6.4, 3); ctx.fill(); ctx.restore();
  ctx.save(); ctx.translate(-2, 6); ctx.rotate(-stride * 0.35);
  ctx.beginPath(); ctx.roundRect(-3, -3.2, 11, 6.4, 3); ctx.fill(); ctx.restore();

  // ---- backpack accessory (behind torso) ----
  if (skin.bag) {
    ctx.fillStyle = skin.bag === 2 ? '#37502f' : '#41434b';
    ctx.beginPath(); ctx.roundRect(-13, -6, 8, 12, 2.5); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(-11, -3.5, 3.5, 7);
  }

  // ---- torso: tapered body (broad shoulders → narrower waist), team-tinted ----
  const bodyGrad = ctx.createLinearGradient(-8, 0, 10, 0);
  bodyGrad.addColorStop(0, dark);
  bodyGrad.addColorStop(0.5, col);
  bodyGrad.addColorStop(1, dark);
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  // shoulders wide (perpendicular = ±y), chest forward (+x)
  ctx.moveTo(8, -8);       // front-left shoulder
  ctx.quadraticCurveTo(12, 0, 8, 8);   // chest front
  ctx.lineTo(-7, 9);       // back-left
  ctx.quadraticCurveTo(-11, 0, -7, -9);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.stroke();

  // ---- tactical vest plate + accent trim ----
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath(); ctx.roundRect(0, -6, 8, 12, 2); ctx.fill();
  ctx.strokeStyle = accent; ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.roundRect(0.5, -5.5, 7, 11, 2); ctx.stroke();
  // shoulder pads
  ctx.fillStyle = dark;
  ctx.beginPath(); ctx.ellipse(5, -8, 3.5, 3, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(5, 8, 3.5, 3, 0, 0, Math.PI * 2); ctx.fill();

  // ---- arms gripping the weapon, both reaching forward ----
  ctx.strokeStyle = dark; ctx.lineWidth = 4.2; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(4, -6); ctx.lineTo(13, -3); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(4, 6); ctx.lineTo(13, 3); ctx.stroke();
  // gloves
  ctx.fillStyle = '#181a1e';
  ctx.beginPath(); ctx.arc(13, -3, 2.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(13, 3, 2.2, 0, Math.PI * 2); ctx.fill();

  // ---- WEAPON: detailed, held out front ----
  drawWeaponModel(wid, accent);

  // ---- head + helmet (on top of everything) ----
  ctx.fillStyle = tone;
  ctx.beginPath(); ctx.arc(3, 0, 5.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke();
  // face gear
  if (skin.face === 1) { ctx.fillStyle = '#16242f'; ctx.fillRect(4, -4, 3, 8); ctx.fillStyle = '#5cd0ff'; ctx.fillRect(5, -3.5, 1.5, 2.5); ctx.fillRect(5, 1, 1.5, 2.5); }
  else if (skin.face === 2) { ctx.fillStyle = '#26262c'; ctx.beginPath(); ctx.arc(5.5, 0, 3.2, -1.3, 1.3); ctx.fill(); }
  if (skin.gear) { ctx.fillStyle = '#26262c'; ctx.fillRect(1, -6, 2, 2.2); ctx.fillRect(1, 3.8, 2, 2.2); }
  // hat / helmet
  if (skin.h === 1) { ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(3, 0, 4.6, Math.PI * 0.5, Math.PI * 1.5); ctx.fill(); ctx.fillRect(3, -3.5, 5, 7); }
  else if (skin.h === 2) { ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(3, 0, 4.8, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = tone; ctx.beginPath(); ctx.arc(3, 0, 2.6, 0, Math.PI * 2); ctx.fill(); }
  else if (skin.h === 3) { ctx.fillStyle = '#565b4d'; ctx.beginPath(); ctx.arc(3, 0, 5.8, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 1; ctx.stroke(); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.arc(1.5, -1.5, 2, 0, Math.PI * 2); ctx.fill(); }

  ctx.rotate(-ang);

  // hit flash overlay
  if (ent && ent.hitFlash > 0.02) {
    ctx.globalAlpha = alpha * ent.hitFlash;
    ctx.beginPath(); ctx.arc(0, 0, S.PLAYER_R + 1, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff'; ctx.fill();
  }
  ctx.restore();

  if (ent) {
    const r = state.roster.get(ent.id);
    const name = r ? r.name : '';
    ctx.save();
    // cancel the world rotation so names/bars are ALWAYS upright & readable
    ctx.translate(sx, sy);
    ctx.rotate(-curRot);
    ctx.globalAlpha = alpha;
    ctx.font = '600 11px "Trebuchet MS", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(name, 1, -23);
    ctx.fillStyle = team === state.myTeam ? '#ffe9c4' : col;
    ctx.fillText(name, 0, -24);
    if (hp < 100 && team === state.myTeam) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(-15, -20, 30, 3);
      ctx.fillStyle = '#8fe27a';
      ctx.fillRect(-15, -20, 30 * hp / 100, 3);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }
}

const EMOJI = ['\uD83D\uDD7A', '\uD83D\uDE4C', '\uD83D\uDC83', '\uD83D\uDC4F', '\uD83D\uDC80', '\uD83D\uDD25', '\u2764\uFE0F', '\u2B50'];

// sprayed tags on the ground (fade out near the end of their life)
function drawGraffiti(ox, oy, now) {
  for (const g of state.graffiti) {
    const left = g.until - now;
    if (left <= 0) continue;
    const a = Math.min(1, left / 2000);         // fade in the last 2s
    ctx.save();
    ctx.globalAlpha = a * 0.9;
    ctx.translate(g.x + ox, g.y + oy);
    ctx.rotate(-curRot);                        // keep upright under map flip
    ctx.font = '30px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    // faint spray halo
    ctx.globalAlpha = a * 0.25;
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.arc(0, 0, 22, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = a * 0.9;
    ctx.fillText(EMOJI[g.e] || '\u2B50', 0, 1);
    ctx.restore();
  }
  ctx.globalAlpha = 1; ctx.textBaseline = 'alphabetic';
}

// KOTH flag: pole + waving cloth, capture ring, defend countdown, contest pulse
function drawFlag(f, ox, oy, now) {
  const sx = w2sx(f.x, f.y), sy = w2sy(f.x, f.y);
  const owner = f.o === 0 ? 'T' : (f.o === 1 ? 'CT' : null);
  const capTeam = f.ct === 0 ? 'T' : (f.ct === 1 ? 'CT' : null);
  const baseCol = owner ? TEAM[owner] : '#9aa0a8';
  const R = S.KOTH.radius * curZ;

  ctx.save();
  ctx.translate(sx, sy);

  // ---- ground capture zone (soft filled circle) ----
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  const zg = ctx.createRadialGradient(0, 0, R * 0.2, 0, 0, R);
  const zc = owner ? TEAM[owner] : '#8a9099';
  zg.addColorStop(0, hexA(zc, f.con ? 0.22 : 0.12));
  zg.addColorStop(1, hexA(zc, 0));
  ctx.fillStyle = zg; ctx.fill();
  // zone ring
  ctx.lineWidth = 2; ctx.strokeStyle = hexA(zc, 0.5);
  ctx.setLineDash([8, 7]); ctx.lineDashOffset = -(now / 40) % 15;
  ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);

  // ---- capture / steal progress arc (fills as someone stands) ----
  if (capTeam && f.cp > 0) {
    ctx.lineWidth = 5; ctx.strokeStyle = TEAM[capTeam];
    ctx.beginPath(); ctx.arc(0, 0, R - 4, -Math.PI / 2, -Math.PI / 2 + f.cp * Math.PI * 2); ctx.stroke();
  }

  // ---- defend countdown ring (owned + not contested) ----
  if (owner && f.dl > 0) {
    const frac = f.dl / S.KOTH.defendMs;
    ctx.lineWidth = 3.5; ctx.strokeStyle = hexA(TEAM[owner], 0.85);
    ctx.beginPath(); ctx.arc(0, 0, R + 6, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); ctx.stroke();
  }

  // rotate the whole pole upright regardless of camera flip
  ctx.rotate(-curRot);

  // ---- pole shadow ----
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(0, 4, 10, 4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;

  // ---- pole ----
  ctx.fillStyle = '#c9c4ba';
  ctx.fillRect(-2, -46, 4, 50);
  ctx.fillStyle = '#e8e4dc';
  ctx.fillRect(-2, -46, 1.5, 50);
  // finial
  ctx.beginPath(); ctx.arc(0, -47, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = owner ? baseCol : '#ffd23e'; ctx.fill();

  // ---- waving cloth (triangular pennant, animated) ----
  const wave = Math.sin(now / 160) * 3;
  const wave2 = Math.sin(now / 160 + 1) * 3;
  ctx.beginPath();
  ctx.moveTo(2, -44);
  ctx.quadraticCurveTo(20 + wave, -40, 34 + wave2, -36);
  ctx.quadraticCurveTo(20 + wave, -32, 2, -30);
  ctx.closePath();
  const cg = ctx.createLinearGradient(2, 0, 34, 0);
  cg.addColorStop(0, baseCol);
  cg.addColorStop(1, owner ? TEAM_DARK[owner] : '#6b7178');
  ctx.fillStyle = cg; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.stroke();

  // contested pulse marker
  if (f.con) {
    const pulse = 0.5 + 0.5 * Math.sin(now / 120);
    ctx.globalAlpha = pulse;
    ctx.font = '900 12px "Arial Black", sans-serif';
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffd23e';
    ctx.fillText('!', 0, -52);
    ctx.globalAlpha = 1;
  }

  ctx.restore();
}
// small helper: hex color + alpha → rgba
function hexA(hex, a) {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16), g = parseInt(h.substring(2, 4), 16), b = parseInt(h.substring(4, 6), 16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

function drawCorpse(c, ox, oy) {
  const a = 1 - c.t / c.life;
  const fall = Math.min(1, c.t * 4);          // 0→1 collapse in first 0.25s
  ctx.save();
  ctx.translate(c.x + ox, c.y + oy);
  // spreading blood pool
  ctx.globalAlpha = a * 0.5;
  ctx.fillStyle = '#6e1410';
  ctx.beginPath();
  ctx.ellipse(2, 3, (S.PLAYER_R + 3) * (0.6 + c.t * 0.5), (S.PLAYER_R - 2) * (0.5 + c.t * 0.4), 0.5, 0, Math.PI * 2);
  ctx.fill();
  // body slumped: flattens as it falls, rotates to lie down
  ctx.globalAlpha = a * 0.9;
  ctx.rotate((c.ang || 0) + fall * 0.4);
  ctx.scale(1, 1 - fall * 0.35);              // squash = lying down
  const col = TEAM[c.team] || '#888';
  ctx.fillStyle = col;
  ctx.beginPath(); ctx.ellipse(0, 0, S.PLAYER_R, S.PLAYER_R + 1, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = TEAM_DARK[c.team]; ctx.lineWidth = 2; ctx.stroke();
  // sprawled limbs
  ctx.strokeStyle = 'rgba(20,16,12,0.7)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-11, -6 * (1 - fall)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-11, 6 * (1 - fall)); ctx.stroke();
  // head to the side
  ctx.fillStyle = '#c9a071';
  ctx.beginPath(); ctx.arc(-9, 0, 5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------- effects
function drawEffects(ox, oy) {
  const fx = state.effects;
  for (const t of fx.tracers) {
    const a = 1 - t.t / t.life;
    ctx.strokeStyle = t.color;
    ctx.globalAlpha = a;
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(t.x1 + ox, t.y1 + oy); ctx.lineTo(t.x2 + ox, t.y2 + oy); ctx.stroke();
    ctx.globalAlpha = a * 0.45;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  for (const f of fx.flashes) {
    const a = 1 - f.t / f.life;
    const mx = f.x + Math.cos(f.ang) * (S.PLAYER_R + 12) + ox;
    const my = f.y + Math.sin(f.ang) * (S.PLAYER_R + 12) + oy;
    // muzzle light splash on the ground
    const lg = ctx.createRadialGradient(mx, my, 0, mx, my, 60);
    lg.addColorStop(0, `rgba(255,190,90,${a * 0.35})`);
    lg.addColorStop(1, 'rgba(255,150,60,0)');
    ctx.fillStyle = lg;
    ctx.beginPath(); ctx.arc(mx, my, 60, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createRadialGradient(mx, my, 0, mx, my, 14);
    g.addColorStop(0, `rgba(255,240,180,${a})`);
    g.addColorStop(0.5, `rgba(255,170,60,${a * 0.7})`);
    g.addColorStop(1, 'rgba(255,120,30,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(mx, my, 14, 0, Math.PI * 2); ctx.fill();
  }
  for (const s of fx.sparks) {
    ctx.globalAlpha = 1 - s.t / s.life;
    ctx.fillStyle = s.color;
    ctx.fillRect(s.x + ox - 1.5, s.y + oy - 1.5, 3, 3);
  }
  // shell casings — spinning brass on the ground
  for (const c of fx.casings) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, 3 * (1 - c.t / c.life)) * 0.9;
    ctx.translate(c.x + ox, c.y + oy);
    ctx.rotate(c.rot);
    ctx.fillStyle = '#d9a743';
    ctx.fillRect(-2.4, -1, 4.8, 2);
    ctx.restore();
  }
  // flame jets — additive fire blobs
  ctx.globalCompositeOperation = 'lighter';
  for (const f of fx.fire) {
    const p = f.t / f.life;
    const g = ctx.createRadialGradient(f.x + ox, f.y + oy, 0, f.x + ox, f.y + oy, f.r);
    g.addColorStop(0, `rgba(255,230,140,${(1 - p) * 0.9})`);
    g.addColorStop(0.5, `rgba(255,130,40,${(1 - p) * 0.7})`);
    g.addColorStop(1, 'rgba(180,40,10,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(f.x + ox, f.y + oy, f.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  // knife slash arcs
  for (const s of fx.slash) {
    const p = s.t / s.life;
    ctx.save();
    ctx.translate(s.x + ox, s.y + oy);
    ctx.rotate(s.ang);
    ctx.strokeStyle = `rgba(255,255,255,${(1 - p) * 0.9})`;
    ctx.lineWidth = 3.5 - p * 2;
    ctx.beginPath();
    ctx.arc(0, 0, 26 + p * 14, -0.8 + p * 0.5, 0.8 + p * 0.5);
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawLandmark(l, ox, oy, now) {
  const sx = l.x + ox, sy = l.y + oy;
  ctx.save();
  ctx.fillStyle = pal.shadow;
  ctx.globalAlpha = 0.5;
  ctx.beginPath(); ctx.ellipse(sx + 8, sy + 10, 46, 20, 0, 0, 6.28); ctx.fill();
  ctx.globalAlpha = 1;
  if (l.kind === 'crane') {
    ctx.strokeStyle = '#c25a2a'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.moveTo(sx, sy + 20); ctx.lineTo(sx, sy - 60); ctx.stroke();
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(sx - 4, sy - 58); ctx.lineTo(sx + 54, sy - 44); ctx.stroke();
    ctx.strokeStyle = '#e0e0e0'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(sx + 48, sy - 45); ctx.lineTo(sx + 48, sy - 8); ctx.stroke();
    ctx.fillStyle = '#3a3a42'; ctx.fillRect(sx + 40, sy - 8, 18, 14);
    ctx.fillStyle = '#ffd23e'; ctx.fillRect(sx - 10, sy + 10, 20, 12);
  } else if (l.kind === 'neon') {
    const flick = 0.6 + Math.sin(now / 120) * 0.15 + Math.random() * 0.1;
    ctx.fillStyle = '#1a1420'; ctx.fillRect(sx - 30, sy - 66, 60, 44);
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = flick;
    ctx.strokeStyle = '#ff3b8b'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(sx, sy - 44, 15, 0, 6.28); ctx.stroke();
    ctx.strokeStyle = '#4cd7ff'; ctx.lineWidth = 3;
    ctx.strokeRect(sx - 22, sy - 60, 44, 32);
    ctx.restore();
    ctx.strokeStyle = '#2a2a30'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(sx - 22, sy - 22); ctx.lineTo(sx - 22, sy + 16);
    ctx.moveTo(sx + 22, sy - 22); ctx.lineTo(sx + 22, sy + 16); ctx.stroke();
  } else {
    ctx.fillStyle = '#8a8578'; ctx.beginPath(); ctx.arc(sx, sy, 34, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#6d94a8'; ctx.beginPath(); ctx.arc(sx, sy, 27, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#9aa0a8'; ctx.beginPath(); ctx.arc(sx, sy, 9, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#b5bcc4'; ctx.fillRect(sx - 3, sy - 28, 6, 22);
    ctx.beginPath(); ctx.arc(sx, sy - 30, 6, 0, 6.28); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.15 + Math.sin(now / 500) * 0.1) + ')';
    ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx, sy, 18 + Math.sin(now / 400) * 3, 0, 6.28); ctx.stroke();
  }
  ctx.restore();
}

function drawDeployables(ox, oy, now) {
  // C4 charges: blink speeds up as the fuse runs out
  for (const c of state.c4s) {
    const x = c[1], y = c[2], left = c[4] !== undefined ? c[4] : 2000;
    const rate = left < 1000 ? 60 : (left < 2000 ? 120 : 240);
    const blink = Math.sin(now / rate) > 0;
    const sx = x + ox, sy = y + oy;
    ctx.fillStyle = pal.shadow;
    ctx.beginPath(); ctx.ellipse(sx + 2, sy + 5, 9, 4, 0, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#23231f';
    ctx.fillRect(sx - 7, sy - 5, 14, 10);
    ctx.fillStyle = '#3a382e';
    ctx.fillRect(sx - 7, sy - 5, 14, 3.5);
    ctx.fillStyle = blink ? '#ff3b2a' : '#5a1410';
    ctx.beginPath(); ctx.arc(sx, sy - 7.5, 2.6, 0, 6.28); ctx.fill();
    if (blink && left < 1000) {  // final second: danger ring
      ctx.strokeStyle = 'rgba(255,60,40,0.5)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx, sy, 16, 0, 6.28); ctx.stroke();
    }
  }
  // Auto-turrets: base + rotating barrel + hp ring
  for (const t of state.turrets) {
    const x = t[1], y = t[2], ang = t[3], hp = t[4], teamI = t[5];
    const col = teamI === 0 ? '#ff8a3d' : '#35c4c8';
    const sx = x + ox, sy = y + oy;
    ctx.save();
    ctx.fillStyle = pal.shadow;
    ctx.beginPath(); ctx.ellipse(sx + 3, sy + 7, 14, 6, 0, 0, 6.28); ctx.fill();
    ctx.translate(sx, sy);
    // tripod base
    ctx.strokeStyle = '#2a2a30'; ctx.lineWidth = 3;
    for (const a of [0.6, 2.7, 4.8]) {
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * 12, Math.sin(a) * 12 + 3); ctx.stroke();
    }
    // body
    ctx.fillStyle = '#3a3a42';
    ctx.beginPath(); ctx.arc(0, 0, 9, 0, 6.28); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
    // barrel
    ctx.rotate(ang);
    ctx.fillStyle = '#1e1e24'; ctx.fillRect(5, -2.5, 15, 5);
    ctx.fillStyle = col; ctx.fillRect(17, -1.5, 4, 3);
    ctx.rotate(-ang);
    // scanning eye glow
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.6 + Math.sin(now / 300) * 0.3;
    ctx.beginPath(); ctx.arc(0, 0, 3, 0, 6.28); ctx.fill();
    ctx.globalAlpha = 1;
    // hp ring
    ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, 6.28); ctx.stroke();
    ctx.strokeStyle = hp > 50 ? '#8fe27a' : (hp > 25 ? '#ffd23e' : '#ff5340');
    ctx.beginPath(); ctx.arc(0, 0, 13, -1.57, -1.57 + 6.28 * (hp / 80)); ctx.stroke();
    ctx.restore();
  }
}

function drawBarrels(ox, oy, now) {
  for (const b of state.barrels) {
    const x = b[1], y = b[2], hp = b[3];
    const sx = x + ox, sy = y + oy;
    ctx.fillStyle = pal.shadow;
    ctx.beginPath(); ctx.ellipse(sx + 3, sy + 7, 13, 5, 0, 0, 6.28); ctx.fill();
    ctx.fillStyle = hp < 15 ? '#c23020' : '#b02818';
    ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#d84838';
    ctx.beginPath(); ctx.arc(sx - 2, sy - 2, 7, 0, 6.28); ctx.fill();
    ctx.strokeStyle = 'rgba(30,10,5,0.8)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(sx, sy, 11, 0, 6.28); ctx.stroke();
    ctx.fillStyle = '#ffd23e'; ctx.font = '900 10px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('\u2622', sx, sy + 3.5);
    if (hp < 15) {
      ctx.fillStyle = 'rgba(255,80,40,' + (0.3 + Math.sin(now / 90) * 0.3) + ')';
      ctx.beginPath(); ctx.arc(sx, sy, 15, 0, 6.28); ctx.fill();
    }
  }
}

function drawAtmosphere(ox, oy, now) {
  const q = settings.quality === undefined ? 1 : settings.quality;
  if (q === 0) return;                       // no drifting particles on low
  ctx.save();
  ctx.fillStyle = pal.dust || 'rgba(255,230,190,0.5)';
  for (const p of atmos) {
    p.x += p.vx * 0.016; p.y += p.vy * 0.016;
    if (p.x < 0) p.x += state.map.worldW; if (p.x > state.map.worldW) p.x -= state.map.worldW;
    if (p.y < 0) p.y += state.map.worldH; if (p.y > state.map.worldH) p.y -= state.map.worldH;
    const sx = p.x + ox, sy = p.y + oy;
    ctx.globalAlpha = 0.15 + Math.sin(now / 600 + p.ph) * 0.1;
    ctx.beginPath(); ctx.arc(sx, sy, p.r, 0, 6.28); ctx.fill();
  }
  ctx.restore();
}

function drawDmgNums(ox, oy) {
  for (const n of state.effects.dmgNums) {
    const p = n.t / n.life;
    ctx.save();
    ctx.translate(n.x + ox, n.y + oy);
    ctx.rotate(-curRot);                       // keep numbers upright under camera flip
    ctx.globalAlpha = 1 - p * p;
    const pop = p < 0.15 ? 15 + (0.15 - p) * 60 : 15;
    ctx.font = '900 ' + pop.toFixed(0) + 'px "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText('-' + n.dmg, 1, -22 - p * 26 + 1);
    ctx.fillStyle = n.dmg >= 45 ? '#ff5340' : '#ffd23e';
    ctx.fillText('-' + n.dmg, 0, -22 - p * 26);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawProps(now, ox, oy) {
  for (const p of props) {
    const sx = p.x + ox, sy = p.y + oy;
    if (sx < -90 || sx > W + 90 || sy < -90 || sy > H + 90) continue;
    if (p.kind === 'palm') drawPalm(p, sx, sy, now);
    else if (p.kind === 'lamp') drawLamp(p, sx, sy, now);
    else if (p.kind === 'crate') drawCrate(p, sx, sy);
    else if (p.kind === 'barrel') drawBarrel(p, sx, sy);
    else drawTree(p, sx, sy, now);
  }
}

function drawPalm(p, sx, sy, now) {
  const sway = Math.sin(now / 1400 + p.phase) * 3 * p.s;
  ctx.fillStyle = pal.shadow;
  ctx.beginPath(); ctx.ellipse(sx + 16 * p.s, sy + 8, 22 * p.s, 9 * p.s, 0.1, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#8a5a34';
  ctx.lineWidth = 5 * p.s;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.quadraticCurveTo(sx + 4 * p.s, sy - 20 * p.s, sx + sway, sy - 34 * p.s);
  ctx.stroke();
  const hx = sx + sway, hy = sy - 34 * p.s;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + p.phase;
    const fl = 20 * p.s;
    ctx.strokeStyle = i % 2 ? '#3f8a4f' : '#57a35d';
    ctx.lineWidth = 4 * p.s;
    ctx.beginPath();
    ctx.moveTo(hx, hy);
    ctx.quadraticCurveTo(hx + Math.cos(a) * fl * 0.7, hy + Math.sin(a) * fl * 0.4 - 6 * p.s,
                         hx + Math.cos(a) * fl, hy + Math.sin(a) * fl * 0.55 + 3 * p.s);
    ctx.stroke();
  }
}

function drawLamp(p, sx, sy, now) {
  const flick = 0.85 + Math.sin(now / 90 + p.phase * 9) * 0.05 + Math.random() * 0.05;
  ctx.strokeStyle = '#22202a';
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, sy - 44); ctx.lineTo(sx + 12, sy - 44); ctx.stroke();
  const g = ctx.createRadialGradient(sx + 12, sy - 42, 0, sx + 12, sy - 42, 10);
  g.addColorStop(0, `rgba(255,220,140,${flick})`);
  g.addColorStop(1, 'rgba(255,190,90,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(sx + 12, sy - 42, 10, 0, Math.PI * 2); ctx.fill();
}

function drawCrate(p, sx, sy) {
  const s = 11 * (p.s || 1);
  ctx.fillStyle = pal.shadow;
  ctx.beginPath(); ctx.ellipse(sx + 3, sy + s * 0.55, s * 1.15, s * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#8a6a3e';
  ctx.fillRect(sx - s, sy - s, s * 2, s * 2);
  ctx.fillStyle = '#a5824e';
  ctx.fillRect(sx - s, sy - s, s * 2, s * 0.5);
  ctx.strokeStyle = 'rgba(60,40,20,0.7)';
  ctx.lineWidth = 2;
  ctx.strokeRect(sx - s, sy - s, s * 2, s * 2);
  ctx.beginPath(); ctx.moveTo(sx - s, sy - s); ctx.lineTo(sx + s, sy + s);
  ctx.moveTo(sx + s, sy - s); ctx.lineTo(sx - s, sy + s); ctx.stroke();
}
function drawBarrel(p, sx, sy) {
  ctx.fillStyle = pal.shadow;
  ctx.beginPath(); ctx.ellipse(sx + 3, sy + 6, 12, 5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#7a2f22';
  ctx.beginPath(); ctx.arc(sx, sy, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#9c4030';
  ctx.beginPath(); ctx.arc(sx - 2, sy - 2, 7, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(40,15,10,0.8)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(sx, sy, 10, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(sx, sy, 5.5, 0, Math.PI * 2); ctx.stroke();
}
function drawTree(p, sx, sy) {
  ctx.fillStyle = pal.shadow;
  ctx.beginPath(); ctx.ellipse(sx + 6, sy + 6, 18, 8, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#7a5230';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, sy - 18); ctx.stroke();
  ctx.fillStyle = '#5b8f4e';
  ctx.beginPath(); ctx.arc(sx, sy - 28, 15, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#6da55c';
  ctx.beginPath(); ctx.arc(sx - 6, sy - 24, 10, 0, Math.PI * 2); ctx.fill();
}

// ---------------------------------------------------------------- fog of war
// Smoothed: ray distances ease toward targets over time — zero flicker.
const FOG_RAYS = 96;
let rayDist = new Float32Array(FOG_RAYS + 1).fill(S.VIEW_R);
let fogEyeX = 0, fogEyeY = 0, fogInit = false;

function drawFog(dt) {
  if (!state.inGame) return;
  const eye = cameraEye();
  if (!fogInit) { fogEyeX = eye.x; fogEyeY = eye.y; fogInit = true; }
  const ek = 1 - Math.pow(0.0005, dt);
  fogEyeX += (eye.x - fogEyeX) * ek;
  fogEyeY += (eye.y - fogEyeY) * ek;

  const q = settings.quality === undefined ? 1 : settings.quality;
  const RAYS = q === 0 ? 40 : (q === 1 ? 64 : 96);   // fewer rays on low-end
  const f = fogCtx;
  const fw = fogCv.width, fh = fogCv.height;
  const sc = fw / W; // fog canvas scale (half res)
  f.setTransform(1, 0, 0, 1, 0, 0);
  f.globalCompositeOperation = 'source-over';
  f.fillStyle = pal.fog;
  f.fillRect(0, 0, fw, fh);
  f.globalCompositeOperation = 'destination-out';

  const exs = w2sx(fogEyeX, fogEyeY) * sc, eys = w2sy(fogEyeX, fogEyeY) * sc;
  const rScreen = S.VIEW_R * curZ * sc;
  const grad = f.createRadialGradient(exs, eys, rScreen * 0.35, exs, eys, rScreen);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.9)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  f.fillStyle = grad;
  f.beginPath();
  const rk = 1 - Math.pow(0.002, dt); // ray easing — kills flicker
  for (let i = 0; i <= RAYS; i++) {
    const a = (i / RAYS) * Math.PI * 2;
    const hit = S.raycastWall(state.map, fogEyeX, fogEyeY, a, S.VIEW_R);
    const target = Math.min(hit.dist + 26, S.VIEW_R);
    rayDist[i] += (target - rayDist[i]) * rk;
    const d = rayDist[i];
    const rx = fogEyeX + Math.cos(a) * d, ry = fogEyeY + Math.sin(a) * d;
    const px = w2sx(rx, ry) * sc;
    const py = w2sy(rx, ry) * sc;
    if (i === 0) f.moveTo(px, py); else f.lineTo(px, py);
  }
  f.closePath();
  f.fill();
  // teammates + own deployables always punch a clear bubble in the fog
  const clearBubble = (wx, wy, rad) => {
    const bx = w2sx(wx, wy) * sc, by = w2sy(wx, wy) * sc;
    const rr = rad * curZ * sc;
    const gg = f.createRadialGradient(bx, by, 0, bx, by, rr);
    gg.addColorStop(0, 'rgba(0,0,0,1)');
    gg.addColorStop(0.7, 'rgba(0,0,0,0.9)');
    gg.addColorStop(1, 'rgba(0,0,0,0)');
    f.fillStyle = gg;
    f.beginPath(); f.arc(bx, by, rr, 0, Math.PI * 2); f.fill();
  };
  for (const e of state.players.values())
    if (e.alive && e.team === state.myTeam && e.id !== state.myId) clearBubble(e.rx, e.ry, 220);
  for (const t of state.turrets) if (t[5] === (state.myTeam === 'T' ? 0 : 1)) clearBubble(t[1], t[2], 160);
  // second, wider ambient clearing so the edge breathes like mist
  const g2 = f.createRadialGradient(exs, eys, rScreen * 0.2, exs, eys, rScreen * 1.25);
  g2.addColorStop(0, 'rgba(0,0,0,0.35)');
  g2.addColorStop(1, 'rgba(0,0,0,0)');
  f.fillStyle = g2;
  f.fillRect(0, 0, fw, fh);
  // blur composite for soft fog — skipped on LOW to save GPU
  const canBlur = q > 0 && ('filter' in ctx);
  if (canBlur) ctx.filter = q === 1 ? 'blur(9px)' : 'blur(14px)';
  ctx.drawImage(fogCv, 0, 0, fw, fh, -16, -16, W + 32, H + 32);
  if (canBlur) ctx.filter = 'none';
}

function drawGrade() {
  ctx.globalCompositeOperation = 'multiply';
  const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
  g.addColorStop(0, pal.gradeA);
  g.addColorStop(1, pal.gradeB);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'screen';
  const s = ctx.createRadialGradient(W * pal.sunX, H * pal.sunY, 0, W * pal.sunX, H * pal.sunY, Math.max(W, H) * 0.8);
  s.addColorStop(0, pal.sun);
  s.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = s;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, pal.vignette);
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

// laser sight: the EXACT line your bullets take — no more guessing
let laserEnd = { x: 0, y: 0 };
function drawLaser() {
  if (!state.inGame || !state.me.alive) return;
  const me = state.me;
  const w = currentWeapon().def;
  const aim = state.worldAim !== undefined ? state.worldAim : input.aim;
  // short aiming laser: a sight line, NOT a full-range beam.
  const LASER_LEN = 190;                                   // stays near the player, never crosses the screen
  const engage = Math.min(w.range, S.AUTOFIRE_R);
  const wallHit = S.raycastWall(state.map, me.x, me.y, aim, LASER_LEN);
  let ex = wallHit.x, ey = wallHit.y, hot = false;
  // if a real (visible, in-range) target sits along the aim, snap the laser to it and go hot
  const fullHit = S.raycastWall(state.map, me.x, me.y, aim, engage);
  for (const e of state.players.values()) {
    if (!e.alive || e.team === state.myTeam || e.vis < 0.85) continue;
    if (Math.hypot(e.rx - me.x, e.ry - me.y) > engage) continue;
    const h = S.segCircleHit(me.x, me.y, fullHit.x, fullHit.y, e.rx, e.ry, S.PLAYER_R + 3);
    if (h) { hot = true; ex = h.x; ey = h.y; break; }       // draw all the way to the enemy when locked
  }
  laserEnd.x = ex; laserEnd.y = ey;
  const sx = me.x + Math.cos(aim) * (S.PLAYER_R + 6);
  const sy = me.y + Math.sin(aim) * (S.PLAYER_R + 6);
  ctx.save();
  ctx.strokeStyle = hot ? 'rgba(255,80,60,0.85)' : 'rgba(255,235,200,0.35)';
  ctx.lineWidth = hot ? 2 : 1.2;
  ctx.setLineDash(hot ? [] : [6, 6]);
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
  ctx.setLineDash([]);
  // dot at the impact point — this is where bullets land
  ctx.fillStyle = hot ? 'rgba(255,80,60,0.95)' : 'rgba(255,240,210,0.8)';
  ctx.beginPath(); ctx.arc(ex, ey, hot ? 4.5 : 3, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawCrosshair() {
  if (!state.inGame || !state.me.alive) return;
  const x = w2sx(laserEnd.x, laserEnd.y), y = w2sy(laserEnd.x, laserEnd.y);   // hitmarker pops right at the laser dot
  for (const m of state.effects.marks) {
    const a = 1 - m.t / m.life;
    ctx.strokeStyle = `rgba(255,90,60,${a})`;
    ctx.lineWidth = 2.5;
    const o = 4 + m.t * 30, l = 6;
    ctx.beginPath();
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.moveTo(x + dx * o, y + dy * o);
      ctx.lineTo(x + dx * (o + l), y + dy * (o + l));
    }
    ctx.stroke();
  }
}

function drawScreenFx() {
  if (state.killFlash > 0.01) {   // quick white pulse on your kill
    ctx.fillStyle = `rgba(255,245,225,${state.killFlash * 0.22})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (state.dmgFlash > 0.01) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.7);
    g.addColorStop(0, 'rgba(200,30,20,0)');
    g.addColorStop(1, `rgba(200,30,20,${state.dmgFlash * 0.5})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  for (const d of state.effects.dmgDir) {
    const a = 1 - d.t / d.life;
    const r = Math.min(W, H) * 0.33;
    ctx.strokeStyle = `rgba(255,70,50,${a * 0.9})`;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, r, d.a - 0.35, d.a + 0.35);
    ctx.stroke();
  }
  if (state.inGame && !state.me.alive && state.phase === S.PHASE.LIVE) {
    ctx.fillStyle = 'rgba(30,20,40,0.35)';
    ctx.fillRect(0, 0, W, H);
    ctx.font = '700 13px "Trebuchet MS", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,233,196,0.85)';
    ctx.fillText('ELIMINATED — SPECTATING TEAMMATE', W / 2, H * 0.8);
  }
}

export function getViewSize() { return { W, H }; }
