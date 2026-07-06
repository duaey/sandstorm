// Bot AI v2: difficulty profiles, map-context pathfinding, chase & engage.
const S = require('./shared.js');

const BOT_NAMES = [
  'Viper', 'Ghost', 'Reaper', 'Havoc', 'Blitz', 'Shadow', 'Falcon', 'Wolf',
  'Storm', 'Raven', 'Titan', 'Cobra', 'Onyx', 'Jinx', 'Slate', 'Rogue',
];

// FAIRNESS: on a portrait phone the player sees ~340 world units around them.
// A bot must NEVER engage from beyond that — no more off-screen deaths.
// sight <= AUTOFIRE_R (340). Bots also fire in human bursts with pauses,
// and carry a per-burst aim bias so even good bots miss like people do.
const DIFFICULTY = {
  kolay:  { aimErr: 0.28, react: 900, sight: 360, turn: 4,  burst: 2, pause: 620, chatty: 0.002 },
  normal: { aimErr: 0.16, react: 600, sight: 460, turn: 7,  burst: 3, pause: 420, chatty: 0.004 },
  zor:    { aimErr: 0.10, react: 400, sight: 560, turn: 10, burst: 5, pause: 260, chatty: 0.006 },
};

const NODE_REACH = 12;

// ---- A* on tile grid (4-dir) ----
function astar(mp, sx, sy, gx, gy) {
  if (mp.isWall(gx, gy) || mp.isWall(sx, sy)) return null;
  const W = mp.W;
  const key = (x, y) => y * W + x;
  const open = [[0, sx, sy]];
  const came = new Map();
  const g = new Map([[key(sx, sy), 0]]);
  const h = (x, y) => Math.abs(x - gx) + Math.abs(y - gy);
  const closed = new Set();
  let guard = 0;
  while (open.length && guard++ < 4000) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
    const [, cx, cy] = open.splice(bi, 1)[0];
    const ck = key(cx, cy);
    if (closed.has(ck)) continue;
    closed.add(ck);
    if (cx === gx && cy === gy) {
      const path = [];
      let k = ck;
      while (came.has(k)) { path.push([k % W, Math.floor(k / W)]); k = came.get(k); }
      path.push([sx, sy]);
      path.reverse();
      return path;
    }
    const cg = g.get(ck);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (mp.isWall(nx, ny)) continue;
      const nk = key(nx, ny);
      const ng = cg + 1;
      if (g.has(nk) && g.get(nk) <= ng) continue;
      g.set(nk, ng);
      came.set(nk, ck);
      open.push([ng + h(nx, ny), nx, ny]);
    }
  }
  return null;
}

function losWide(mp, x0, y0, x1, y1) {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  const px = Math.cos(ang + Math.PI / 2), py = Math.sin(ang + Math.PI / 2);
  const r = S.PLAYER_R - 2;
  return S.hasLOS(mp, x0, y0, x1, y1) &&
         S.hasLOS(mp, x0 + px * r, y0 + py * r, x1 + px * r, y1 + py * r) &&
         S.hasLOS(mp, x0 - px * r, y0 - py * r, x1 - px * r, y1 - py * r);
}

function randomWalkableTile(mp) {
  for (let i = 0; i < 200; i++) {
    const x = 1 + Math.floor(Math.random() * (mp.W - 2));
    const y = 1 + Math.floor(Math.random() * (mp.H - 2));
    if (mp.rows[y][x] !== '#') return [x, y];
  }
  return [2, 2];
}

function findVisibleEnemy(room, bot, sight) {
  let best = null, bestD = sight;
  for (const o of room.players.values()) {
    if (o.team === bot.team || !o.alive) continue;
    const d = Math.hypot(o.x - bot.x, o.y - bot.y);
    // losWide = clean sight (center + both shoulders) — a sliver around a corner doesn't count
    if (d < bestD && losWide(room.map, bot.x, bot.y, o.x, o.y)) { best = o; bestD = d; }
  }
  return best;
}

function botBuy(room, bot) {
  if (bot.money >= S.WEAPONS.rifle.price + S.ARMOR_PRICE) {
    room.buy(bot, 'rifle'); room.buy(bot, 'armor');
  } else if (bot.money >= S.WEAPONS.rifle.price) {
    room.buy(bot, 'rifle');
  } else if (bot.money >= S.WEAPONS.shotgun.price + S.ARMOR_PRICE) {
    room.buy(bot, 'shotgun'); room.buy(bot, 'armor');
  } else if (bot.money >= S.WEAPONS.deagle.price + S.ARMOR_PRICE) {
    room.buy(bot, 'deagle'); room.buy(bot, 'armor');
  } else if (bot.money >= S.WEAPONS.deagle.price) {
    room.buy(bot, 'deagle');
  } else if (bot.money >= S.ARMOR_PRICE) {
    room.buy(bot, 'armor');
  }
}

function updateBot(room, bot, dt, now, D) {
  const bs = bot.bs;
  const mp = room.map;
  if (!bot.alive) return;

  let mx = 0, my = 0, fire = false;

  if (room.phase === S.PHASE.LIVE) {
    const enemy = findVisibleEnemy(room, bot, D.sight);
    if (enemy) {
      // re-acquire delay: if we lost sight for a moment (peek), react again like a human
      if (bs.target !== enemy.id || now - (bs.lastSeenTick || 0) > 450) bs.acquiredAt = now;
      bs.target = enemy.id;
      bs.lastSeenTick = now;
      bs.lastSeen = { x: enemy.x, y: enemy.y, t: now };
      const want = Math.atan2(enemy.y - bot.y, enemy.x - bot.x);
      // re-roll a directional aim bias every burst — human-like consistent miss, not jitter
      if (bs.biasUntil === undefined || now > bs.biasUntil) {
        bs.aimBias = (Math.random() - 0.5) * 2 * D.aimErr;
        bs.biasUntil = now + 450 + Math.random() * 450;
      }
      const wobble = Math.sin(now / 170 + bot.id) * D.aimErr * 0.35 + bs.aimBias;
      bot.ang = S.lerpAngle(bot.ang, want + wobble, Math.min(1, dt * D.turn));
      const d = Math.hypot(enemy.x - bot.x, enemy.y - bot.y);
      bs.strafe -= dt;
      if (bs.strafe <= 0) { bs.strafe = 0.5 + Math.random() * 0.8; bs.strafeDir = Math.random() < 0.5 ? -1 : 1; if (Math.random() < 0.3) bs.strafeDir = 0; }
      const perp = want + Math.PI / 2;
      mx = Math.cos(perp) * bs.strafeDir * 0.8;
      my = Math.sin(perp) * bs.strafeDir * 0.8;
      if (d > 460) { mx += Math.cos(want) * 0.7; my += Math.sin(want) * 0.7; }
      const diff = Math.abs(S.angDiff(bot.ang, want));
      // burst rhythm: fire N shots, then a human pause
      if (bs.burstLeft === undefined) { bs.burstLeft = D.burst; bs.pauseUntil = 0; }
      if (now - bs.acquiredAt > D.react && diff < 0.22 && now >= bs.pauseUntil) {
        fire = true;
        if (now - bot.lastShot >= S.WEAPONS[bot.weapons[bot.cur] || 'usp'].rof - 5) {
          bs.burstLeft--;
          if (bs.burstLeft <= 0) { bs.burstLeft = D.burst; bs.pauseUntil = now + D.pause + Math.random() * 200; fire = false; }
        }
      }
      // occasional combat chatter
      if (Math.random() < D.chatty) room.chat(bot, 1, now); // "Enemy spotted"
      bs.path = [];
    } else {
      bs.target = null;
      const needGoal = !bs.goal || bs.path.length === 0 || now > bs.repath;
      if (needGoal) {
        let g;
        // KOTH: prioritize the flag — capture it, or defend/steal it
        if (room.mode === 'koth' && room.flag) {
          const f = room.flag;
          const fx = Math.floor(f.x / S.TILE), fy = Math.floor(f.y / S.TILE);
          const owner = f.o === undefined ? f.owner : (f.o === 0 ? 'T' : f.o === 1 ? 'CT' : null);
          const flagOwner = f.owner;   // server-side flag has .owner
          const iOwn = flagOwner === bot.team;
          // if we own it, hover near it; otherwise go take it. Add slight jitter so they spread around it.
          const jx = fx + (Math.floor(Math.random() * 3) - 1);
          const jy = fy + (Math.floor(Math.random() * 3) - 1);
          g = (!mp.isWall(jx, jy)) ? [jx, jy] : [fx, fy];
          if (mp.isWall(g[0], g[1])) g = randomWalkableTile(mp);
        } else if (bs.lastSeen && now - bs.lastSeen.t < 6000) {
          g = [Math.floor(bs.lastSeen.x / S.TILE), Math.floor(bs.lastSeen.y / S.TILE)];
          if (mp.isWall(g[0], g[1])) g = randomWalkableTile(mp);
        } else g = randomWalkableTile(mp);
        const st = S.tileAt(bot.x, bot.y);
        const path = astar(mp, st.tx, st.ty, g[0], g[1]);
        if (path && path.length > 1) { bs.goal = g; bs.path = path.slice(1); }
        else { bs.goal = null; bs.path = []; bs.lastSeen = null; }
        bs.repath = now + 3000 + Math.random() * 2000;
      }
      while (bs.path.length > 1) {
        const n = bs.path[1];
        const nx = n[0] * S.TILE + S.TILE / 2, ny = n[1] * S.TILE + S.TILE / 2;
        if (Math.hypot(nx - bot.x, ny - bot.y) < 170 && losWide(mp, bot.x, bot.y, nx, ny)) bs.path.shift();
        else break;
      }
      if (bs.path.length) {
        const n = bs.path[0];
        const nx = n[0] * S.TILE + S.TILE / 2, ny = n[1] * S.TILE + S.TILE / 2;
        const d = Math.hypot(nx - bot.x, ny - bot.y);
        if (d < NODE_REACH) bs.path.shift();
        else {
          mx = (nx - bot.x) / d; my = (ny - bot.y) / d;
          bot.ang = S.lerpAngle(bot.ang, Math.atan2(my, mx), Math.min(1, dt * 6));
          if (bs.path.length === 1 && d < S.TILE) bs.lastSeen = null;
        }
      }
      const wid = bot.weapons[bot.cur];
      if (wid && !S.WEAPONS[wid].melee) {
        const am = bot.ammo[wid];
        if (am && am.mag < Math.ceil(S.WEAPONS[wid].mag * 0.35) && am.res > 0) room.startReload(bot, now);
      }
    }
    S.stepMove(mp, bot, mx, my, dt);
    bot.moving = Math.abs(mx) + Math.abs(my) > 0.1;
    if (fire) room.tryFire(bot, now, true);
  } else {
    bot.moving = false;
    bot.ang += Math.sin(now / 900 + bot.id) * dt * 0.4;
  }
}

module.exports = { updateBot, botBuy, BOT_NAMES, DIFFICULTY };
