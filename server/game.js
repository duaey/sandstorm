// Authoritative room (v2): settings, team choice, skins, chat, multi-map, bot difficulty.
const S = require('./shared.js');
const { MAPS, randomMapId } = require('./maps.js');
const { updateBot, botBuy, BOT_NAMES, DIFFICULTY } = require('./bots.js');

const SNAP_EVERY = 2;

let nextId = 1;

const DEFAULT_SETTINGS = { map: 'liman', bots: true, teamSize: 4, diff: 'normal', public: true, quick: false, wins: 8, roundSec: 112, name: '', mode: 'bomb' };

class Room {
  constructor(code, settings, hostName) {
    this.code = code;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    if (!MAPS[this.settings.map]) this.settings.map = randomMapId();
    if (!DIFFICULTY[this.settings.diff]) this.settings.diff = 'normal';
    this.settings.teamSize = S.clamp(this.settings.teamSize | 0, 1, 5);
    this.mode = this.settings.mode === 'koth' ? 'koth' : 'bomb';
    this.winsNeeded = this.mode === 'koth' ? S.KOTH.pointsToWin
      : ([3, 5, 8, 12].includes(this.settings.wins | 0) ? this.settings.wins | 0 : 8);
    this.flag = null;   // KOTH flag state
    this.liveMs = S.clamp((this.settings.roundSec | 0) || 112, 45, 240) * 1000;
    this.map = S.makeMap(MAPS[this.settings.map]);
    const customName = String(this.settings.name || '').slice(0, 20).replace(/[<>&"]/g, '').trim();
    this.name = customName || (hostName ? hostName + "'s room" : 'Match ' + code);
    this.players = new Map();
    this.phase = S.PHASE.BUY;
    this.phaseEnds = Date.now() + S.ROUND.buyMs;
    this.round = 1;
    this.score = { T: 0, CT: 0 };
    this.tickN = 0;
    this.emptySince = Date.now();
    this.spawnsT = this.map.spawns('T');
    this.spawnsC = this.map.spawns('C');
    this.turrets = [];   // {id, owner, team, x, y, hp, ang, last, until}
    this.c4s = [];       // {id, owner, team, x, y, until}
    this.barrels = [];   // {id, x, y, hp}
    this.nextObj = 1;
    this.barrelSpots = this.map.spawns('B');   // 'B' markers in map = barrel positions
    this.balanceBots();
    if (this.needPlayers()) this.enterWait();
    else this.beginBuy();
  }

  // a bot-less room can't play until both teams have someone
  needPlayers() {
    return !this.settings.bots &&
      (this.teamCount('T', false) === 0 || this.teamCount('CT', false) === 0);
  }
  enterWait() {
    this.phase = S.PHASE.WAIT;
    this.phaseEnds = Date.now() + 1e12; // frozen until players arrive
    this.broadcast({ t: 'ev', k: 'round', phase: 'wait', round: this.round });
  }

  info() {
    return {
      code: this.code, name: this.name, map: this.settings.map,
      mapName: this.map.name, players: this.humanCount(),
      max: this.settings.teamSize * 2, bots: this.settings.bots,
      diff: this.settings.diff, phase: this.phase,
    };
  }

  // ---------------- players ----------------
  humanCount() { let n = 0; for (const p of this.players.values()) if (!p.bot && !p.disconnected) n++; return n; }
  teamCount(team, humansOnly) {
    let n = 0;
    for (const p of this.players.values()) if (p.team === team && (!humansOnly || !p.bot)) n++;
    return n;
  }

  makePlayer(name, bot, team, skin) {
    const p = {
      id: nextId++, ws: null, bot, name, team,
      skin: sanitizeSkin(skin),
      x: 0, y: 0, ang: 0, hp: 100, armor: 0, alive: true,
      money: S.ECO.start, kills: 0, deaths: 0,
      weapons: { melee: 'knife', secondary: 'usp', primary: null, equip: null }, cur: 'secondary',
      ammo: { usp: { mag: S.WEAPONS.usp.mag, res: S.WEAPONS.usp.reserve } },
      equipUses: 0, jetCd: 0, turretId: 0, railCharge: 0,
      lastShot: 0, reloadUntil: 0, reloadingW: null, prevFire: false, lastSeq: 0,
      inputQ: [], msgCount: 0, lastChat: 0,
      bs: bot ? { path: [], goal: null, lastSeen: null, repath: 0, strafe: 0, strafeDir: 1, target: null, acquiredAt: 0 } : null,
    };
    this.spawnPlayer(p);
    return p;
  }

  pickTeam(wanted) {
    const t = this.teamCount('T', true), c = this.teamCount('CT', true);
    if (wanted === 'T' || wanted === 'CT') {
      // allow explicit choice unless it unbalances a quick-match room by 2+
      if (!this.settings.quick) {
        if (this.teamCount(wanted, true) < this.settings.teamSize) return wanted;
      } else {
        const other = wanted === 'T' ? c : t;
        const mine = wanted === 'T' ? t : c;
        if (mine <= other && mine < this.settings.teamSize) return wanted;
      }
    }
    if (t <= c && t < this.settings.teamSize) return 'T';
    if (c < this.settings.teamSize) return 'CT';
    return t <= c ? 'T' : 'CT';
  }

  addHuman(ws, name, wantedTeam, skin) {
    const team = this.pickTeam(wantedTeam);
    const p = this.makePlayer(name, false, team, skin);
    p.ws = ws;
    this.players.set(p.id, p);
    this.balanceBots();
    this.broadcastRoster();
    this.broadcast({ t: 'ev', k: 'join', name: p.name, team: p.team });
    if (this.phase === S.PHASE.WAIT && !this.needPlayers()) {
      this.resetMatch(); // enough players now → fresh match starts INSTANTLY
    } else if (this.phase === S.PHASE.LIVE) { p.alive = false; p.hp = 0; }
    return p;
  }

  removeHuman(p, hard) {
    if (!hard) {
      // soft disconnect: keep the player's slot for 30s so they can reconnect into it
      p.disconnected = Date.now();
      p.ws = null;
      this.broadcast({ t: 'ev', k: 'leave', name: p.name, temp: 1 });
      if (this.humanCount() === 0) this.emptySince = Date.now();
      this.broadcastRoster();
      return;
    }
    this.players.delete(p.id);
    this.broadcast({ t: 'ev', k: 'leave', name: p.name });
    this.balanceBots();
    this.broadcastRoster();
    if (this.humanCount() === 0) this.emptySince = Date.now();
    if (this.needPlayers() && this.phase !== S.PHASE.WAIT) this.enterWait();
    else this.checkElimination();
  }

  // find a disconnected slot matching this name to reconnect into
  findReconnectSlot(name) {
    for (const p of this.players.values())
      if (p.disconnected && p.name === name) return p;
    return null;
  }
  reconnect(p, ws) {
    p.disconnected = null;
    p.ws = ws;
    this.broadcast({ t: 'ev', k: 'join', name: p.name, team: p.team, rejoin: 1 });
    this.broadcastRoster();
    return p;
  }

  // called each tick: purge slots whose grace period expired
  purgeDisconnected(now) {
    let changed = false;
    for (const p of [...this.players.values()]) {
      if (p.disconnected && now - p.disconnected > 30000) {
        this.players.delete(p.id); changed = true;
        this.broadcast({ t: 'ev', k: 'leave', name: p.name });
      }
    }
    if (changed) {
      this.balanceBots(); this.broadcastRoster();
      if (this.needPlayers() && this.phase !== S.PHASE.WAIT) this.enterWait();
    }
  }

  balanceBots() {
    const size = this.settings.teamSize;
    for (const team of ['T', 'CT']) {
      let total = this.teamCount(team, false);
      const target = this.settings.bots ? size : this.teamCount(team, true);
      if (total > target) {
        for (const p of [...this.players.values()]) {
          if (total <= target) break;
          if (p.bot && p.team === team) { this.players.delete(p.id); total--; }
        }
      }
      while (this.settings.bots && this.teamCount(team, false) < size) {
        const name = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)] + '-' + Math.floor(Math.random() * 90 + 10);
        const b = this.makePlayer(name, true, team, randomSkin());
        if (this.phase === S.PHASE.LIVE) { b.alive = false; b.hp = 0; }
        this.players.set(b.id, b);
      }
    }
  }

  spawnPlayer(p) {
    const spawns = p.team === 'T' ? this.spawnsT : this.spawnsC;
    const idx = Math.floor(Math.random() * spawns.length);
    for (let i = 0; i < spawns.length; i++) {
      const s = spawns[(idx + i) % spawns.length];
      let busy = false;
      for (const o of this.players.values())
        if (o !== p && o.alive && Math.hypot(o.x - s.x, o.y - s.y) < S.PLAYER_R * 2.2) { busy = true; break; }
      if (!busy) { p.x = s.x; p.y = s.y; return; }
    }
    const s = spawns[idx]; p.x = s.x; p.y = s.y;
  }

  // ---------------- rounds ----------------
  beginBuy() {
    this.phase = S.PHASE.BUY;
    this.phaseEnds = Date.now() + S.ROUND.buyMs;
    this.turrets = []; this.c4s = [];
    this.barrels = this.barrelSpots.map((s, i) => ({ id: 900 + i, x: s.x, y: s.y, hp: 30 }));
    for (const p of this.players.values()) {
      p.alive = true; p.hp = 100;
      p.reloadUntil = 0; p.reloadingW = null; p.inputQ = [];
      for (const slot of ['secondary', 'primary']) {
        const w = p.weapons[slot];
        if (w) p.ammo[w] = { mag: S.WEAPONS[w].mag, res: S.WEAPONS[w].reserve };
      }
      this.spawnPlayer(p);
      if (p.bot) { p.bs.path = []; p.bs.goal = null; p.bs.lastSeen = null; p.bs.target = null; botBuy(this, p); }
    }
    this.broadcast({ t: 'ev', k: 'round', phase: 'buy', round: this.round, score: [this.score.T, this.score.CT] });
    this.broadcastRoster();
  }

  beginLive() {
    this.phase = S.PHASE.LIVE;
    this.phaseEnds = Date.now() + this.liveMs;
    if (this.mode === 'koth') this.spawnFlag();
    this.broadcast({ t: 'ev', k: 'round', phase: 'live', round: this.round });
  }

  // place a fresh neutral flag near the map center (avoids edge advantage)
  spawnFlag() {
    const cx = this.map.worldW / 2, cy = this.map.worldH / 2;
    let best = { x: cx, y: cy }, tries = 0;
    // jitter around center, keep it on open floor
    while (tries < 40) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * Math.min(this.map.worldW, this.map.worldH) * 0.22;
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      const tx = (x / S.TILE) | 0, ty = (y / S.TILE) | 0;
      if (!this.map.isWall(tx, ty)) { best = { x, y }; break; }
      tries++;
    }
    this.flag = {
      x: best.x, y: best.y,
      owner: null,          // 'T' | 'CT' | null(neutral)
      capTeam: null,        // team currently standing/capturing
      capMs: 0,             // capture progress (ms)
      defendLeft: 0,        // remaining hold time once owned (ms)
      contested: false,
    };
    this.broadcast({ t: 'ev', k: 'flag', act: 'spawn', x: r1(best.x), y: r1(best.y) });
  }

  // KOTH per-tick logic
  updateFlag(now, dtMs) {
    const f = this.flag;
    if (!f) return;
    const R = S.KOTH.radius;
    // who is on the flag?
    let tOn = 0, ctOn = 0;
    for (const p of this.players.values()) {
      if (!p.alive || p.disconnected) continue;
      const d = Math.hypot(p.x - f.x, p.y - f.y);
      if (d <= R) { if (p.team === 'T') tOn++; else ctOn++; }
    }
    const contested = tOn > 0 && ctOn > 0;
    f.contested = contested;

    if (f.owner == null) {
      // NEUTRAL: a single team standing captures it over captureMs
      const capTeam = tOn > 0 && ctOn === 0 ? 'T' : (ctOn > 0 && tOn === 0 ? 'CT' : null);
      if (capTeam) {
        if (f.capTeam !== capTeam) { f.capTeam = capTeam; f.capMs = 0; }
        f.capMs += dtMs;
        if (f.capMs >= S.KOTH.captureMs) {
          f.owner = capTeam; f.capTeam = null; f.capMs = 0;
          f.defendLeft = S.KOTH.defendMs;
          this.broadcast({ t: 'ev', k: 'flag', act: 'capture', team: capTeam, x: r1(f.x), y: r1(f.y) });
        }
      } else { f.capMs = Math.max(0, f.capMs - dtMs * 0.5); if (f.capMs === 0) f.capTeam = null; }
    } else {
      // OWNED: enemy standing (uncontested) steals over captureMs; else defender's timer ticks down
      const enemy = f.owner === 'T' ? 'CT' : 'T';
      const enemyOn = enemy === 'T' ? tOn : ctOn;
      const ownerOn = f.owner === 'T' ? tOn : ctOn;
      if (enemyOn > 0 && ownerOn === 0) {
        if (f.capTeam !== enemy) { f.capTeam = enemy; f.capMs = 0; }
        f.capMs += dtMs;
        if (f.capMs >= S.KOTH.captureMs) {
          const prev = f.owner;
          f.owner = enemy; f.capTeam = null; f.capMs = 0;
          f.defendLeft = S.KOTH.defendMs;
          this.broadcast({ t: 'ev', k: 'flag', act: 'steal', team: enemy, from: prev, x: r1(f.x), y: r1(f.y) });
        }
      } else {
        // not being stolen → defender holds; timer counts down (pauses while contested)
        f.capMs = Math.max(0, f.capMs - dtMs * 0.5);
        if (!contested) {
          f.defendLeft -= dtMs;
          if (f.defendLeft <= 0) {
            // SCORE for the owner
            this.score[f.owner]++;
            const scorer = f.owner;
            this.broadcast({ t: 'ev', k: 'flag', act: 'score', team: scorer, score: [this.score.T, this.score.CT] });
            if (this.score[scorer] >= S.KOTH.pointsToWin) { this.kothMatchEnd(scorer); return; }
            // fresh life for everyone + next flag after a short beat (this is the KOTH "round reset")
            this.flag = null;
            this.kothRespawnAll();
            setTimeout(() => { if (this.phase === S.PHASE.LIVE) this.spawnFlag(); }, S.KOTH.respawnFlagMs);
          }
        }
      }
    }
  }

  // respawn all players at their spawns with a fresh loadout (called after each point)
  kothRespawnAll() {
    for (const p of this.players.values()) {
      if (p.disconnected) continue;
      p.alive = true; p.hp = 100;
      p.reloadUntil = 0; p.reloadingW = null; p.inputQ = [];
      for (const slot of ['secondary', 'primary']) {
        const w = p.weapons[slot];
        if (w) p.ammo[w] = { mag: S.WEAPONS[w].mag, res: S.WEAPONS[w].reserve };
      }
      this.spawnPlayer(p);
      if (p.bot) { p.bs.path = []; p.bs.goal = null; p.bs.lastSeen = null; p.bs.target = null; }
    }
    this.broadcast({ t: 'ev', k: 'round', phase: 'live', round: this.round });
    this.broadcastRoster();
  }

  kothMatchEnd(winner) {
    this.phase = S.PHASE.OVER;
    this.phaseEnds = Date.now() + S.ROUND.matchEndMs;
    let mvp = null;
    for (const p of this.players.values())
      if (!mvp || p.kills > mvp.kills || (p.kills === mvp.kills && p.deaths < mvp.deaths)) mvp = p;
    this.broadcast({ t: 'ev', k: 'match', winner, score: [this.score.T, this.score.CT],
      mvp: mvp ? { name: mvp.name, k: mvp.kills, d: mvp.deaths, team: mvp.team } : null });
  }

  endRound(winner, reason) {
    if (this.phase !== S.PHASE.LIVE) return;
    this.phase = S.PHASE.END;
    this.phaseEnds = Date.now() + S.ROUND.endMs;
    this.score[winner]++;
    const loser = winner === 'T' ? 'CT' : 'T';
    this.lossStreak = this.lossStreak || { T: 0, CT: 0 };
    this.lossStreak[loser] = Math.min(4, (this.lossStreak[loser] || 0) + 1);
    this.lossStreak[winner] = 0;
    for (const p of this.players.values()) {
      let gain = p.team === winner ? S.ECO.win : (S.ECO.loss + S.ECO.lossBonus * (this.lossStreak[p.team] - 1));
      p.money = Math.min(S.ECO.max, p.money + gain);
    }
    this.broadcast({ t: 'ev', k: 'round', phase: 'end', winner, reason, score: [this.score.T, this.score.CT] });
    if (this.score[winner] >= this.winsNeeded) {
      this.phase = S.PHASE.OVER;
      this.phaseEnds = Date.now() + S.ROUND.matchEndMs;
      let mvp = null;
      for (const p of this.players.values())
        if (!mvp || p.kills > mvp.kills || (p.kills === mvp.kills && p.deaths < mvp.deaths)) mvp = p;
      this.broadcast({ t: 'ev', k: 'match', winner, score: [this.score.T, this.score.CT],
        mvp: mvp ? { name: mvp.name, k: mvp.kills, d: mvp.deaths, team: mvp.team } : null });
    }
  }

  resetMatch() {
    this.score = { T: 0, CT: 0 };
    for (const p of this.players.values()) {
      p.money = S.ECO.start; p.kills = 0; p.deaths = 0; p.armor = 0;
      p.weapons = { melee: 'knife', secondary: 'usp', primary: null, equip: null }; p.cur = 'secondary';
      p.equipUses = 0; p.jetCd = 0;
      p.ammo = { usp: { mag: S.WEAPONS.usp.mag, res: S.WEAPONS.usp.reserve } };
    }
    this.round = 1;
    this.beginBuy();
  }

  checkElimination() {
    if (this.phase !== S.PHASE.LIVE) return;
    if (this.mode === 'koth') return;   // KOTH never ends a round on elimination — the flag decides
    let tAlive = 0, cAlive = 0, tTotal = 0, cTotal = 0;
    for (const p of this.players.values()) {
      if (p.team === 'T') { tTotal++; if (p.alive) tAlive++; }
      else { cTotal++; if (p.alive) cAlive++; }
    }
    if (tTotal === 0 || cTotal === 0) return;
    if (tAlive === 0) this.endRound('CT', 'elim');
    else if (cAlive === 0) this.endRound('T', 'elim');
  }

  // ---------------- input / combat ----------------
  queueInputs(p, inputs) {
    if (!Array.isArray(inputs)) return;
    for (const i of inputs) {
      if (typeof i.seq !== 'number' || typeof i.dt !== 'number') continue;
      p.inputQ.push(i);
    }
    if (p.inputQ.length > 90) p.inputQ.splice(0, p.inputQ.length - 90);
  }

  processInputs(p, now) {
    while (p.inputQ.length) {
      const i = p.inputQ.shift();
      if (i.seq <= p.lastSeq) continue;
      p.lastSeq = i.seq;
      p.ang = typeof i.a === 'number' ? i.a : p.ang;
      if (!p.alive) continue;
      const canMove = this.phase !== S.PHASE.BUY;
      if (canMove) {
        const mx = S.clamp(+i.mx || 0, -1, 1), my = S.clamp(+i.my || 0, -1, 1);
        S.stepMove(this.map, p, mx, my, S.clamp(+i.dt || 0, 0, S.MAX_INPUT_DT));
        p.moving = Math.abs(mx) + Math.abs(my) > 0.1;
      } else p.moving = false;
      const f = !!i.f;
      if (f) this.tryFire(p, now, !p.prevFire);
      p.prevFire = f;
    }
  }

  tryFire(p, now, isEdge) {
    if (!p.alive || this.phase !== S.PHASE.LIVE) return;
    const wid = p.weapons[p.cur];
    if (!wid) return;
    const w = S.WEAPONS[wid];
    if (!w.auto && !isEdge) return;
    if (now < p.reloadUntil) return;
    if (now - p.lastShot < w.rof) return;
    const am = p.ammo[wid];
    if (!w.melee) {
      if (!am || am.mag <= 0) { this.startReload(p, now); return; }
      am.mag--;
    }
    p.lastShot = now;

    // ---------- KNIFE: melee arc ----------
    if (w.melee) {
      let victim = null, vd = w.range + S.PLAYER_R;
      for (const o of this.players.values()) {
        if (o === p || !o.alive || o.team === p.team) continue;
        const d = Math.hypot(o.x - p.x, o.y - p.y);
        if (d < vd && Math.abs(S.angDiff(p.ang, Math.atan2(o.y - p.y, o.x - p.x))) < 1.1) { victim = o; vd = d; }
      }
      const ex = p.x + Math.cos(p.ang) * w.range, ey = p.y + Math.sin(p.ang) * w.range;
      this.broadcast({ t: 'ev', k: 'shot', id: p.id, x: r1(p.x), y: r1(p.y), tx: r1(ex), ty: r1(ey), w: wid, wall: 0 });
      if (victim) this.applyDamage(p, victim, w.dmg, wid, now);
      return;
    }

    const rewind = (o) => {
      if (p.bot || !o.hist || !o.hist.length) return { x: o.x, y: o.y };
      const target = now - 130;
      for (let i = o.hist.length - 1; i >= 0; i--)
        if (o.hist[i].t <= target) return { x: o.hist[i].x, y: o.hist[i].y };
      return { x: o.hist[0].x, y: o.hist[0].y };
    };
    const fireRay = (ang, hitRadius) => {
      const wallHit = S.raycastWall(this.map, p.x, p.y, ang, w.range);
      let best = null, bestT = 1;
      for (const o of this.players.values()) {
        if (o === p || !o.alive || o.team === p.team) continue;
        const rp = rewind(o);
        const h = S.segCircleHit(p.x, p.y, wallHit.x, wallHit.y, rp.x, rp.y, hitRadius);
        if (h && h.t < bestT) { best = { o, h }; bestT = h.t; }
      }
      return { wallHit, best };
    };

    // ---------- SHOTGUN: pellet fan ----------
    if (w.pellets) {
      const hits = new Map(); let lastEnd = null;
      for (let i = 0; i < w.pellets; i++) {
        const a = p.ang + (i / (w.pellets - 1) - 0.5) * w.cone + (Math.random() - 0.5) * 0.02;
        const r = fireRay(a, S.PLAYER_R);
        const ex = r.best ? r.best.h.x : r.wallHit.x, ey = r.best ? r.best.h.y : r.wallHit.y;
        this.broadcast({ t: 'ev', k: 'shot', id: p.id, x: r1(p.x), y: r1(p.y), tx: r1(ex), ty: r1(ey), w: wid, wall: r.best ? 0 : (r.wallHit.wall ? 1 : 0), q: 1 });
        if (r.best) hits.set(r.best.o, (hits.get(r.best.o) || 0) + w.dmg);
        lastEnd = { ex, ey };
      }
      for (const [o, dmg] of hits) this.applyDamage(p, o, dmg, wid, now);
      if (am.mag === 0 && am.res > 0) this.startReload(p, now);
      return;
    }

    // ---------- FLAME: short wide stream ----------
    if (w.flame) {
      const a = p.ang + (Math.random() - 0.5) * w.spread;
      const r = fireRay(a, w.hitR);
      const ex = r.best ? r.best.h.x : r.wallHit.x, ey = r.best ? r.best.h.y : r.wallHit.y;
      this.broadcast({ t: 'ev', k: 'shot', id: p.id, x: r1(p.x), y: r1(p.y), tx: r1(ex), ty: r1(ey), w: wid, wall: 0 });
      if (r.best) this.applyDamage(p, r.best.o, w.dmg, wid, now);
      if (am.mag === 0 && am.res > 0) this.startReload(p, now);
      return;
    }

    // ---------- RAILGUN: piercing charged beam ----------
    if (w.rail) {
      const wallHit = S.raycastWall(this.map, p.x, p.y, p.ang, w.range);
      // pierce: damage EVERY enemy along the beam
      let hitAny = false;
      for (const o of this.players.values()) {
        if (o === p || !o.alive || o.team === p.team) continue;
        if (S.segCircleHit(p.x, p.y, wallHit.x, wallHit.y, o.x, o.y, S.PLAYER_R + 4)) {
          this.applyDamage(p, o, w.dmg, wid, now); hitAny = true;
        }
      }
      this.broadcast({ t: 'ev', k: 'shot', id: p.id, x: r1(p.x), y: r1(p.y), tx: r1(wallHit.x), ty: r1(wallHit.y), w: wid, wall: wallHit.wall ? 1 : 0, rail: 1 });
      if (am.mag === 0 && am.res > 0) this.startReload(p, now);
      return;
    }

    // ---------- BULLETS: laser guarantee ----------
    // Fan a few rays around the aim; if ANY connects, that's the hit (no move penalty).
    // This makes "laser on the enemy" land whether standing or strafing.
    let shot = null;
    for (const off of [0, 0.03, -0.03, 0.06, -0.06]) {
      const r = fireRay(p.ang + off, S.PLAYER_R + 4);
      if (r.best) { shot = r; break; }
    }
    if (!shot) {
      const spread = w.spread + (p.moving ? w.moveSpread : 0);
      shot = fireRay(p.ang + (Math.random() * 2 - 1) * spread, S.PLAYER_R);
    }
    const ex = shot.best ? shot.best.h.x : shot.wallHit.x;
    const ey = shot.best ? shot.best.h.y : shot.wallHit.y;
    this.broadcast({ t: 'ev', k: 'shot', id: p.id, x: r1(p.x), y: r1(p.y), tx: r1(ex), ty: r1(ey), w: wid, wall: shot.best ? 0 : (shot.wallHit.wall ? 1 : 0) });
    if (shot.best) this.applyDamage(p, shot.best.o, w.dmg, wid, now);
    else if (!this.hitBarrel(p.x, p.y, ex, ey, p, now)) this.damageTurret(p.x, p.y, ex, ey, p, now);
    if (am.mag === 0 && am.res > 0) this.startReload(p, now);
  }

  applyDamage(from, to, dmg, wid, now) {
    let hpDmg = dmg;
    if (to.armor > 0) {
      hpDmg = Math.round(dmg * 0.55);
      to.armor = Math.max(0, to.armor - Math.round(dmg * 0.45));
    }
    to.hp -= hpDmg;
    this.sendTo(from, { t: 'ev', k: 'hitc', dmg: hpDmg, vid: to.id, x: r1(to.x), y: r1(to.y) });
    this.sendTo(to, { t: 'ev', k: 'dmg', from: from.id, dmg: hpDmg, x: r1(from.x), y: r1(from.y) });
    if (to.hp <= 0) {
      to.hp = 0; to.alive = false; to.deaths++;
      from.kills++;
      from.money = Math.min(S.ECO.max, from.money + S.ECO.kill);
      this.broadcast({ t: 'ev', k: 'kill', kid: from.id, vid: to.id, w: wid, x: r1(to.x), y: r1(to.y), team: to.team });
      this.broadcastRoster();
      this.checkElimination();
    }
  }

  startReload(p, now) {
    const wid = p.weapons[p.cur];
    if (!wid || S.WEAPONS[wid].melee) return;
    const w = S.WEAPONS[wid];
    const am = p.ammo[wid];
    if (now < p.reloadUntil || am.mag >= w.mag || am.res <= 0) return;
    p.reloadUntil = now + w.reload;
    p.reloadingW = wid;
    this.sendTo(p, { t: 'ev', k: 'reload', ms: w.reload });
  }

  finishReloads(now) {
    for (const p of this.players.values()) {
      if (p.reloadingW && now >= p.reloadUntil && p.reloadUntil > 0) {
        const w = S.WEAPONS[p.reloadingW];
        const am = p.ammo[p.reloadingW];
        if (am) {
          const take = Math.min(w.mag - am.mag, am.res);
          am.mag += take; am.res -= take;
        }
        p.reloadingW = null; p.reloadUntil = 0;
      }
    }
  }

  switchWeapon(p, slot) {
    if (!p.alive) return;
    const order = ['secondary', 'primary', 'melee'];
    let next;
    if (slot && p.weapons[slot]) next = slot;                       // direct tap-select
    else {
      let i = order.indexOf(p.cur);
      for (let s = 1; s <= 3; s++) { const cand = order[(i + s) % 3]; if (p.weapons[cand]) { next = cand; break; } }
    }
    if (next && next !== p.cur) {
      p.cur = next;
      p.reloadingW = null; p.reloadUntil = 0;
      p.lastShot = Date.now() - 1;
      this.sendTo(p, { t: 'ev', k: 'switch', cur: p.cur, w: p.weapons[p.cur] });
    }
  }

  buy(p, item) {
    if (this.phase !== S.PHASE.BUY || !p.alive) {
      this.sendTo(p, { t: 'ev', k: 'buy', ok: false, reason: 'phase' }); return;
    }
    let ok = false;
    if (S.EQUIP[item]) {
      const e = S.EQUIP[item];
      if (p.weapons.equip !== item && p.money >= e.price) {
        p.money -= e.price;
        p.weapons.equip = item;
        p.equipUses = item === 'jet' ? e.uses : 1;
        ok = true;
      }
      this.sendTo(p, { t: 'ev', k: 'buy', ok, item, money: p.money });
      return;
    }
    if (item === 'armor') {
      if (p.money >= S.ARMOR_PRICE && p.armor < S.ARMOR_MAX) {
        p.money -= S.ARMOR_PRICE; p.armor = S.ARMOR_MAX; ok = true;
      }
    } else if (S.WEAPONS[item]) {
      const w = S.WEAPONS[item];
      const owned = p.weapons[w.slot] === item;
      if (!owned && p.money >= w.price) {
        p.money -= w.price;
        p.weapons[w.slot] = item;
        p.ammo[item] = { mag: w.mag, res: w.reserve };
        p.cur = w.slot;
        ok = true;
      }
    }
    this.sendTo(p, { t: 'ev', k: 'buy', ok, item, money: p.money });
  }

  useEquip(p, aim, now) {
    if (!p.alive || this.phase !== S.PHASE.LIVE) return;
    // live C4 out? this press DETONATES it (even though equip slot is now empty)
    const myC4 = this.c4s.find(c => c.owner === p.id);
    if (myC4) { myC4.until = now; return; }
    const id = p.weapons.equip;
    if (!id || p.equipUses <= 0) return;
    const e = S.EQUIP[id];
    if (id === 'jet') {
      if (now < p.jetCd) return;
      p.jetCd = now + e.cooldown;
      p.equipUses--;
      // dash: step player forward along aim, colliding with walls
      const steps = 14, stepD = e.dashDist / steps;
      for (let i = 0; i < steps; i++) S.stepMove(this.map, p, Math.cos(aim), Math.sin(aim), stepD / S.MOVE_SPEED);
      this.broadcast({ t: 'ev', k: 'jet', id: p.id, x: r1(p.x), y: r1(p.y), a: Math.round(aim * 100) / 100 });
      if (p.equipUses <= 0) p.weapons.equip = p.weapons.equip; // keep name, uses spent
      return;
    }
    if (id === 'c4') {
      p.equipUses--;
      const hit = S.raycastWall(this.map, p.x, p.y, aim, e.throwRange);
      const cx = hit.wall ? hit.x - Math.cos(aim) * 6 : hit.x;
      const cy = hit.wall ? hit.y - Math.sin(aim) * 6 : hit.y;
      // long safety fuse so it only blows when YOU trigger it (or after ~12s failsafe)
      const c4 = { id: this.nextObj++, owner: p.id, team: p.team, x: cx, y: cy, until: now + 12000, armed: now + 700 };
      this.c4s.push(c4);
      this.broadcast({ t: 'ev', k: 'c4', act: 'plant', oid: c4.id, x: r1(cx), y: r1(cy), team: p.team, fuse: 12000 });
      p.weapons.equip = null;
      return;
    }
    if (id === 'turret') {
      p.equipUses--;
      const t = { id: this.nextObj++, owner: p.id, team: p.team, x: p.x + Math.cos(aim) * 26, y: p.y + Math.sin(aim) * 26,
                  hp: e.hp, ang: aim, last: 0, until: now + e.life };
      this.turrets.push(t);
      this.broadcast({ t: 'ev', k: 'turret', act: 'deploy', oid: t.id, x: r1(t.x), y: r1(t.y), team: p.team });
      p.weapons.equip = null;
      return;
    }
  }

  explodeBarrel(b, from, now) {
    b.dead = true;
    this.broadcast({ t: 'ev', k: 'barrel', x: r1(b.x), y: r1(b.y) });
    const R = 130, DMG = 85;
    for (const o of this.players.values()) {
      if (!o.alive) continue;
      const d = Math.hypot(o.x - b.x, o.y - b.y);
      if (d < R && S.hasLOS(this.map, b.x, b.y, o.x, o.y)) {
        const dmg = Math.round(DMG * (1 - d / R));
        if (dmg > 0) this.applyDamage(from || o, o, dmg, 'barrel', now);
      }
    }
    // chain reaction
    for (const other of this.barrels) {
      if (other.dead || other === b) continue;
      if (Math.hypot(other.x - b.x, other.y - b.y) < R * 0.9) { other.hp = 0; this.explodeBarrel(other, from, now); }
    }
  }

  hitBarrel(x0, y0, x1, y1, from, now) {
    for (const b of this.barrels) {
      if (b.dead) continue;
      if (S.segCircleHit(x0, y0, x1, y1, b.x, b.y, 16)) {
        b.hp -= 30;
        if (b.hp <= 0) this.explodeBarrel(b, from, now);
        return true;
      }
    }
    return false;
  }

  updateDeployables(now) {
    if (this.barrels.length) this.barrels = this.barrels.filter(b => !b.dead);
    // C4 detonation
    for (let i = this.c4s.length - 1; i >= 0; i--) {
      const c = this.c4s[i];
      if (now >= c.until) {
        const e = S.EQUIP.c4;
        for (const o of this.players.values()) {
          if (!o.alive) continue;
          const d = Math.hypot(o.x - c.x, o.y - c.y);
          if (d < e.radius && S.hasLOS(this.map, c.x, c.y, o.x, o.y)) {
            let dmg = Math.round(e.dmg * (1 - d / e.radius));
            if (o.id === c.owner) dmg = Math.round(dmg * 0.5);
            const from = this.players.get(c.owner) || o;
            if (dmg > 0) this.applyDamage(from === o ? o : from, o, dmg, 'c4', now);
          }
        }
        this.broadcast({ t: 'ev', k: 'c4', act: 'boom', oid: c.id, x: r1(c.x), y: r1(c.y) });
        this.c4s.splice(i, 1);
      }
    }
    // turrets fire
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const t = this.turrets[i];
      if (now >= t.until || t.hp <= 0) {
        this.broadcast({ t: 'ev', k: 'turret', act: 'dead', oid: t.id });
        this.turrets.splice(i, 1);
        continue;
      }
      const e = S.EQUIP.turret;
      let tgt = null, td = e.range;
      for (const o of this.players.values()) {
        if (!o.alive || o.team === t.team) continue;
        const d = Math.hypot(o.x - t.x, o.y - t.y);
        if (d < td && S.hasLOS(this.map, t.x, t.y, o.x, o.y)) { tgt = o; td = d; }
      }
      if (tgt) {
        t.ang = Math.atan2(tgt.y - t.y, tgt.x - t.x);
        if (now - t.last >= e.rof) {
          t.last = now;
          const from = this.players.get(t.owner) || tgt;
          this.applyDamage(from === tgt ? tgt : from, tgt, e.dmg, 'turret', now);
          this.broadcast({ t: 'ev', k: 'shot', id: -t.id, x: r1(t.x), y: r1(t.y), tx: r1(tgt.x), ty: r1(tgt.y), w: 'usp', wall: 0 });
        }
      }
      this.broadcast({ t: 'ev', k: 'turret', act: 'aim', oid: t.id, a: Math.round(t.ang * 100) / 100 });
    }
  }

  // bullets can damage turrets too
  damageTurret(x0, y0, x1, y1, from, now) {
    for (const t of this.turrets) {
      if (t.team === from.team) continue;
      if (S.segCircleHit(x0, y0, x1, y1, t.x, t.y, 16)) { t.hp -= 34; if (t.hp <= 0) t.hp = 0; return true; }
    }
    return false;
  }

  emote(p, idx, now) {
    if (!p.alive) return;
    if (idx < 0 || idx > 7) return;
    if (now - (p.lastEmote || 0) < 900) return;   // rate limit
    p.lastEmote = now;
    this.broadcast({ t: 'ev', k: 'emote', id: p.id, e: idx, x: r1(p.x), y: r1(p.y) });
  }

  chat(p, idx, now) {
    idx = idx | 0;
    if (idx < 0 || idx >= S.CHAT.length) return;
    if (now - p.lastChat < 900) return; // 1 msg / 0.9s
    p.lastChat = now;
    this.broadcast({ t: 'ev', k: 'chat', id: p.id, i: idx });
  }

  // free-typed chat message
  chatText(p, text, now) {
    if (typeof text !== 'string') return;
    const clean = text.slice(0, 80).replace(/[<>]/g, '').trim();
    if (!clean) return;
    if (now - p.lastChat < 700) return;   // light rate limit
    p.lastChat = now;
    this.broadcast({ t: 'ev', k: 'chatmsg', id: p.id, m: clean });
  }

  // ---------------- tick ----------------
  tick(TICK_MS) {
    const now = Date.now();
    this.tickN++;
    if (now >= this.phaseEnds) {
      if (this.phase === S.PHASE.WAIT) { /* frozen: waiting for players */ }
      else if (this.phase === S.PHASE.BUY) this.beginLive();
      else if (this.phase === S.PHASE.LIVE) {
        if (this.mode === 'koth') { this.phaseEnds = now + this.liveMs; }  // KOTH: no time-loss, keep playing
        else this.endRound('CT', 'time');
      }
      else if (this.phase === S.PHASE.END) { this.round++; this.beginBuy(); }
      else if (this.phase === S.PHASE.OVER) this.resetMatch();
    }
    const diff = DIFFICULTY[this.settings.diff];
    for (const p of this.players.values()) {
      if (p.bot) updateBot(this, p, TICK_MS / 1000, now, diff);
      else this.processInputs(p, now);
    }
    this.finishReloads(now);
    this.purgeDisconnected(now);
    for (const p of this.players.values()) {
      if (!p.hist) p.hist = [];
      p.hist.push({ t: now, x: p.x, y: p.y });
      while (p.hist.length > 12) p.hist.shift();
    }
    this.updateDeployables(now);
    if (this.mode === 'koth' && this.phase === S.PHASE.LIVE) this.updateFlag(now, TICK_MS);
    if (this.tickN % SNAP_EVERY === 0) this.sendSnapshots(now);
  }

  // ---------------- net ----------------
  sendSnapshots(now) {
    const arr = [];
    for (const p of this.players.values()) {
      arr.push([p.id, r1(p.x), r1(p.y), Math.round(p.ang * 100) / 100, p.hp, p.armor,
                p.alive ? 1 : 0, p.weapons[p.cur] || 'usp', p.team, p.moving ? 1 : 0]);
    }
    const base = {
      t: 's', now, ph: this.phase, tl: Math.max(0, this.phaseEnds - now),
      sc: [this.score.T, this.score.CT], rn: this.round, p: arr,
      tr: this.turrets.map(t => [t.id, r1(t.x), r1(t.y), Math.round(t.ang * 100) / 100, t.hp, t.team === 'T' ? 0 : 1]),
      c4: this.c4s.map(c => [c.id, r1(c.x), r1(c.y), c.team === 'T' ? 0 : 1, Math.max(0, c.until - now)]),
      br: this.barrels.map(b => [b.id, r1(b.x), r1(b.y), b.hp]),
    };
    if (this.mode === 'koth' && this.flag) {
      const f = this.flag;
      base.fl = {
        x: r1(f.x), y: r1(f.y),
        o: f.owner === 'T' ? 0 : (f.owner === 'CT' ? 1 : -1),
        ct: f.capTeam === 'T' ? 0 : (f.capTeam === 'CT' ? 1 : -1),
        cp: Math.round(f.capMs / S.KOTH.captureMs * 100) / 100,   // capture progress 0..1
        dl: Math.max(0, Math.round(f.defendLeft)),                 // defend ms left
        con: f.contested ? 1 : 0,
      };
    }
    base.md = this.mode;
    for (const p of this.players.values()) {
      if (p.bot || !p.ws || p.ws.readyState !== 1) continue;
      const wid = p.weapons[p.cur];
      const am = (wid && !S.WEAPONS[wid].melee && p.ammo[wid]) ? p.ammo[wid] : { mag: -1, res: -1 };
      base.ls = p.lastSeq;
      base.me = {
        money: p.money, hp: p.hp, armor: p.armor, cur: p.cur,
        w: { melee: 'knife', secondary: p.weapons.secondary, primary: p.weapons.primary, equip: p.weapons.equip },
        mag: am.mag, res: am.res,
        rl: p.reloadingW ? Math.max(0, p.reloadUntil - now) : 0,
        eq: p.weapons.equip, eu: p.equipUses, jcd: Math.max(0, p.jetCd - now),
      };
      try { p.ws.send(JSON.stringify(base)); } catch (e) {}
    }
  }

  broadcastRoster() {
    const roster = [];
    for (const p of this.players.values())
      roster.push({ id: p.id, name: p.name, team: p.team, bot: p.bot, k: p.kills, d: p.deaths, skin: p.skin });
    this.broadcast({ t: 'roster', players: roster });
  }

  broadcast(obj, except) {
    const s = JSON.stringify(obj);
    for (const p of this.players.values()) {
      if (p.bot || p === except || !p.ws || p.ws.readyState !== 1) continue;
      try { p.ws.send(s); } catch (e) {}
    }
  }

  sendTo(p, obj) {
    if (p.disconnected || !p.ws) return;
    if (p.bot || !p.ws || p.ws.readyState !== 1) return;
    try { p.ws.send(JSON.stringify(obj)); } catch (e) {}
  }
}

function sanitizeSkin(sk) {
  sk = sk || {};
  return {
    c: S.clamp(sk.c | 0, 0, S.SKIN.colors - 1),
    s: S.clamp(sk.s | 0, 0, S.SKIN.tones - 1),
    h: S.clamp(sk.h | 0, 0, S.SKIN.hats - 1),
    bag: S.clamp(sk.bag | 0, 0, S.SKIN.bags - 1),
    face: S.clamp(sk.face | 0, 0, S.SKIN.faces - 1),
    gear: S.clamp(sk.gear | 0, 0, S.SKIN.gears - 1),
  };
}
function randomSkin() {
  return { c: Math.floor(Math.random() * S.SKIN.colors), s: Math.floor(Math.random() * S.SKIN.tones), h: Math.floor(Math.random() * S.SKIN.hats), bag: Math.floor(Math.random() * S.SKIN.bags), face: Math.floor(Math.random() * S.SKIN.faces), gear: Math.floor(Math.random() * S.SKIN.gears) };
}

function r1(v) { return Math.round(v * 10) / 10; }

module.exports = { Room, DEFAULT_SETTINGS };
