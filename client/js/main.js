// Main v2: boot, join flow, prediction loop, AUTO-FIRE + aim assist, events, juice.
import * as S from './shared.js';
import { state, settings, setMap, canMove, canShoot, currentWeapon, cameraEye,
         updateInterpolation, updateEffects, updateVisibility,
         addTracer, addFlash, addSparks, addHitmark, addDmgDir, addDmgNum,
         addDecal, addFootprint, killPunch, addCasing, addFlameJet, addSlash,
         addRailBeam, addExplosion } from './state.js';
import * as net from './net.js';
import { setupInput, input, updateAim } from './input.js';
import { initRender, rebuildMap, render, ZOOM, getCamRot, applyQuality } from './render.js';
import * as ui from './ui.js';
import * as audio from './audio.js';
import * as i18n from './i18n.js';

const canvas = document.getElementById('game');
initRender(canvas);
setupInput();
// language: build selector, apply saved/detected language
(function initLang() {
  const sel = document.getElementById('set-lang');
  if (sel) {
    i18n.LANGS.forEach((l) => { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; sel.appendChild(o); });
    sel.value = i18n.getLang();
    sel.addEventListener('change', () => { i18n.setLang(sel.value); });
  }
  i18n.setLang(i18n.getLang());
})();
ui.initUI();

function vibrate(ms) {
  if (settings.haptics && navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) {} }
}

// ---------------- join flow ----------------
ui.ui.onJoin = (opts) => {
  audio.initAudio();
  try { localStorage.setItem('ss_lastname', opts.name || ''); localStorage.setItem('ss_lastskin', JSON.stringify(opts.skin || {})); } catch (e) {}
  net.send({
    t: 'join', mode: opts.mode, code: opts.code, name: opts.name,
    team: opts.team, skin: opts.skin, settings: opts.settings,
  });
};
// after a drop, net reconnect() reopens the socket — resend a join to the SAME room+name
net.on('open', () => {
  if (state.wasInGame && state.roomCode) {
    let skin = {}; try { skin = JSON.parse(localStorage.getItem('ss_lastskin') || '{}'); } catch (e) {}
    const name = localStorage.getItem('ss_lastname') || 'Player';
    net.send({ t: 'join', mode: 'code', code: state.roomCode, name, team: 'auto', skin });
  }
});

net.on('welcome', (m) => {
  state.myId = m.id;
  state.myTeam = m.team;
  state.roomCode = m.code;
  try { localStorage.setItem('ss_lastroom', m.code); } catch (e) {}
  state.roomName = m.roomName || '';
  state.inGame = true;
  state.wasInGame = true;
  setMap(m.map);
  rebuildMap();
  const spawn = state.map.spawns(m.team === 'T' ? 'T' : 'C')[0];
  if (spawn) { state.me.x = spawn.x; state.me.y = spawn.y; }
  state.camera.x = state.me.x; state.camera.y = state.me.y;
  ui.enterGame();
  audio.startAmbient(state.map.palette);
  ui.showBanner(`${state.map.name}<small>${m.code} · ${m.team === 'T' ? 'TERRORISTS' : 'COUNTER-TERRORISTS'}</small>`, 2600);
  if (m.ph === S.PHASE.BUY) ui.toggleBuyMenu(true);
});

// ---------------- input wiring ----------------
input.onAnyInteract = () => audio.initAudio();
input.onReload = () => { if (state.inGame) net.send({ t: 'reload' }); };
input.onSwitch = () => { if (state.inGame) net.send({ t: 'sw' }); };
ui.ui.onSelectSlot = (slot) => { if (state.inGame) net.send({ t: 'sw', slot }); };
ui.ui.onUseEquip = () => { if (state.inGame) net.send({ t: 'equip', a: state.worldAim }); };
ui.ui.onQualityChange = () => applyQuality();
ui.ui.onEmote = (e) => { if (state.inGame) net.send({ t: 'emote', e }); };
ui.ui.onLeaveMatch = () => { try { localStorage.removeItem('ss_lastroom'); } catch(e){} net.send({ t: 'leave' }); setTimeout(() => location.reload(), 150); };
input.onBuyToggle = () => { if (state.inGame) ui.toggleBuyMenu(); };
input.onScore = () => { if (state.inGame) ui.toggleScoreboard(); };
input.onChat = () => { if (state.inGame) ui.toggleChatPanel(); };

// ---------------- auto-fire / aim assist ----------------
function acquireTarget() {
  // nearest visible enemy — used for AIM ASSIST (full sight range, not just close)
  const w = currentWeapon().def;
  const maxD = Math.min(S.VIEW_R, w.range);
  let best = null, bestD = maxD;
  for (const e of state.players.values()) {
    if (!e.alive || e.team === state.myTeam || e.vis < 0.85) continue;
    const d = Math.hypot(e.rx - state.me.x, e.ry - state.me.y);
    if (d < bestD && S.hasLOS(state.map, state.me.x, state.me.y, e.rx, e.ry)) { best = e; bestD = d; }
  }
  return best ? { e: best, d: bestD } : null;
}

// AUTO-FIRE trigger: only shoot enemies you can ACTUALLY SEE (fully out of the fog),
// within engagement range, with a clear line. No more firing at ghosts in the mist.
function laserOnEnemy() {
  const me = state.me;
  const w = currentWeapon().def;
  const maxD = Math.min(w.range, S.AUTOFIRE_R);              // on-screen engagement only
  const hit = S.raycastWall(state.map, me.x, me.y, state.worldAim, maxD);
  for (const e of state.players.values()) {
    if (!e.alive || e.team === state.myTeam) continue;
    if (e.vis < 0.85) continue;                             // must be clearly visible (not fogged)
    const d = Math.hypot(e.rx - me.x, e.ry - me.y);
    if (d > maxD) continue;
    if (!S.hasLOS(state.map, me.x, me.y, e.rx, e.ry)) continue;
    if (S.segCircleHit(me.x, me.y, hit.x, hit.y, e.rx, e.ry, S.PLAYER_R + 2)) return true;
  }
  return false;
}

function decideFire(dt) {
  if (!canShoot()) return false;
  const tgt = acquireTarget();

  // aim assist: soften aim toward target while the stick is held
  if (tgt && settings.aimAssist && input.aimActive) {
    const want = Math.atan2(tgt.e.ry - state.me.y, tgt.e.rx - state.me.x);
    if (Math.abs(S.angDiff(input.aim, want)) < 0.5) {
      input.aim = S.lerpAngle(input.aim, want, Math.min(1, dt * 16));
      input.aimTarget = S.lerpAngle(input.aimTarget, want, Math.min(1, dt * 10));
    }
  }

  if (!settings.autoFire) return input.manualFire;
  return laserOnEnemy();   // exactly what the red laser shows — near or FAR
}

// ---------------- local fire prediction ----------------
let localShotAt = 0;
function railFire(now) {
  const me = state.me;
  const w = currentWeapon().def;
  if (me.mag === 0 || me.reloadingMs > 0) return;
  if (now - localShotAt < w.rof) return;
  localShotAt = now;
  const hit = S.raycastWall(state.map, me.x, me.y, state.worldAim, w.range);
  addRailBeam(me.x, me.y, hit.x, hit.y);
  state.recoilX -= Math.cos(state.worldAim) * 18; state.recoilY -= Math.sin(state.worldAim) * 18;
  state.shake = Math.min(1, state.shake + 0.7);
  audio.sShot('deagle', 1, 0, false);
  vibrate(30);
}
function predictFire(now) {
  const me = state.me;
  const { id: wid, def: w } = currentWeapon();
  if (!w.melee && (me.reloadingMs > 0 || me.mag === 0)) return;   // mag is SERVER-authoritative (fixes 0-1-1-1 bug)
  if (now - localShotAt < w.rof) return;
  localShotAt = now;
  if (w.melee) { addSlash(me.x, me.y, state.worldAim); audio.sShot('knife', 1, 0, false); vibrate(10); return; }
  if (w.pellets || w.flame) { audio.sShot(wid, 1, 0, false); }    // visuals come from server events
  else {
    const hit = S.raycastWall(state.map, me.x, me.y, state.worldAim, w.range);
    addTracer(me.x, me.y, hit.x, hit.y, w.tracer);
    addFlash(me.x, me.y, state.worldAim);
    if (hit.wall) { addSparks(hit.x, hit.y, 5, '#ffd9a0'); addDecal(hit.x, hit.y); }
    addCasing(me.x + Math.cos(state.worldAim) * 10, me.y + Math.sin(state.worldAim) * 10, state.worldAim);
    audio.sShot(wid, 1, 0, false);
  }
  const kick = wid === 'deagle' ? 13 : (wid === 'rifle' ? 7 : 5);
  state.recoilX -= Math.cos(input.aim) * kick;   // camera kicks back against the shot
  state.recoilY -= Math.sin(input.aim) * kick;
  state.shake = Math.min(1, state.shake + (wid === 'deagle' ? 0.55 : 0.3));
  vibrate(wid === 'deagle' ? 14 : 8);
}

// ---------------- events ----------------
net.on('ev', (m) => {
  switch (m.k) {
    case 'shot': {
      const own = m.id === state.myId;
      const wdef = S.WEAPONS[m.w] || S.WEAPONS.usp;
      const special = wdef.pellets || wdef.flame || wdef.melee;
      if (own && !special) break;                     // plain bullets already predicted locally
      const ang = Math.atan2(m.ty - m.y, m.tx - m.x);
      if (m.rail) { if (!own) addRailBeam(m.x, m.y, m.tx, m.ty); }
      else if (wdef.flame) { addFlameJet(m.x + Math.cos(ang) * 18, m.y + Math.sin(ang) * 18, m.tx, m.ty); }
      else if (wdef.melee) { if (!own) addSlash(m.x, m.y, ang); }
      else {
        addTracer(m.x, m.y, m.tx, m.ty, wdef.tracer);
        addFlash(m.x, m.y, ang);
        if (m.wall) { addSparks(m.tx, m.ty, 4, '#ffd9a0'); addDecal(m.tx, m.ty); }
        if (!m.q || Math.random() < 0.3) addCasing(m.x, m.y, ang);
      }
      if (!own && !m.q) {                              // pellet volley: one sound already enough
        const sp = audio.spatial(m.x - state.me.x, m.y - state.me.y, 1500);
        if (sp.vol > 0.02 && !(wdef.flame && Math.random() < 0.6)) audio.sShot(m.w, sp.vol, sp.pan, sp.d > 520);
      } else if (!own && m.q && Math.random() < 0.15) {
        const sp = audio.spatial(m.x - state.me.x, m.y - state.me.y, 1500);
        if (sp.vol > 0.02) audio.sShot(m.w, sp.vol, sp.pan, sp.d > 520);
      }
      break;
    }
    case 'hitc': { // I hit someone
      addHitmark();
      if (currentWeapon().def.melee) audio.sKnifeHit(); else audio.sHitmark();
      addDmgNum(m.x, m.y, m.dmg);
      const e = state.players.get(m.vid);
      if (e) e.hitFlash = 1;
      vibrate(18);
      break;
    }
    case 'dmg': { // someone hit me
      addDmgDir(m.x, m.y);
      audio.sDamage();
      state.shake = Math.min(1, state.shake + 0.45);
      vibrate(34);
      break;
    }
    case 'kill': {
      ui.addKillfeed(m.kid, m.vid, m.w);
      const sp = audio.spatial(m.x - state.me.x, m.y - state.me.y, 1100);
      if (sp.vol > 0.03) audio.sDeath(sp.vol, sp.pan);
      if (m.kid === state.myId) { killPunch(); ui.showKillReward(); state.killFlash = 1; vibrate(46); }
      if (m.vid === state.myId) vibrate([60, 40, 60]);
      break;
    }
    case 'chat': {
      ui.addChatfeed(m.id, m.i);
      audio.sRadio();
      break;
    }
    case 'chatmsg': {
      ui.addChatText(m.id, m.m);
      audio.sRadio();
      break;
    }
    case 'jet': {
      if (m.id === state.myId) { state.shake = Math.min(1, state.shake + 0.4); vibrate(20); }
      for (let i = 0; i < 6; i++) addSparks(m.x, m.y, 1, '#9fd8ff');
      audio.sShot('usp', 0.5, 0, true);
      break;
    }
    case 'c4': {
      if (m.act === 'boom') {
        addExplosion(m.x, m.y, S.EQUIP.c4.radius);
        const sp = audio.spatial(m.x - state.me.x, m.y - state.me.y, 900);
        if (sp.vol > 0.02) audio.sShot('deagle', sp.vol, sp.pan, false);
        state.shake = Math.min(1, state.shake + sp.vol * 0.8);
        vibrate(40);
      }
      break;
    }
    case 'turret': break; // rendered from snapshot
    case 'emote': {
      const now = performance.now();
      // graffiti only (4-7): spray a tag on the ground where the player stands
      state.graffiti.push({ x: m.x, y: m.y, e: m.e, until: now + 15000 });
      if (state.graffiti.length > 24) state.graffiti.shift();
      if (m.id === state.myId) vibrate(15);
      break;
    }
    case 'flag': {
      if (m.act === 'spawn') {
        ui.showBanner(i18n.t('flagAppeared') + '<small>' + i18n.t('flagRush') + '</small>', 2600);
        audio.sRadio();
      } else if (m.act === 'capture') {
        const mine = m.team === state.myTeam;
        ui.showBanner((mine ? i18n.t('yourTeam') : i18n.t('enemyTeam')) + ' ' + i18n.t('flagCaptured') + '<small>' + i18n.t('flagDefend') + '</small>', 2400);
        audio.sRadio();
        state.shake = Math.min(1, state.shake + 0.2);
      } else if (m.act === 'steal') {
        const mine = m.team === state.myTeam;
        ui.showBanner((mine ? i18n.t('yourTeam') : i18n.t('enemyTeam')) + ' ' + i18n.t('flagStolen'), 2200);
        audio.sRadio();
      } else if (m.act === 'score') {
        const mine = m.team === state.myTeam;
        ui.showBanner((mine ? i18n.t('yourTeam') : i18n.t('enemyTeam')) + ' ' + i18n.t('flagScored') + '<small>' + m.score[0] + ' – ' + m.score[1] + '</small>', 2600);
        audio.sRadio();
      }
      break;
    }
    case 'barrel': {
      addExplosion(m.x, m.y, 130);
      const sp = audio.spatial(m.x - state.me.x, m.y - state.me.y, 1000);
      if (sp.vol > 0.02) audio.sShot('deagle', Math.min(1, sp.vol * 1.2), sp.pan, false);
      state.shake = Math.min(1, state.shake + sp.vol * 0.9);
      vibrate(35);
      break;
    }
    default: handleMore(m);
  }
});
function handleMore(m) {
  switch (m.k) {
    case 'round': {
      if (m.phase === 'wait') {
        ui.showBanner(i18n.t('waiting') + '<small>share the room code — match starts instantly when someone joins</small>', 60000);
      } else if (m.phase === 'buy') {
        ui.showBanner(i18n.t('round') + ' ' + m.round + '<small>' + i18n.t('buyPhase') + '</small>', 1900);
        audio.sBuyPhase();
        ui.toggleBuyMenu(true);
      } else if (m.phase === 'live') {
        ui.showBanner('GO GO GO!', 1300);
        audio.sRoundStart();
        ui.hidePanels();
      } else if (m.phase === 'end') {
        const winT = m.winner === 'T';
        const mine = m.winner === state.myTeam;
        ui.showBanner((winT ? i18n.t('terrorists') : i18n.t('cts')) + ' ' + i18n.t('win') + '<small>' + (m.reason === 'time' ? i18n.t('timeExpired') : i18n.t('teamElim')) + '</small>', 2600);
        audio.sWin(mine);
      }
      break;
    }
    case 'match': {
      const mine = m.winner === state.myTeam;
      const mvp = m.mvp ? `MVP ★ ${m.mvp.name} — ${m.mvp.k}/${m.mvp.d}` : '';
      ui.showBanner((mine ? i18n.t('victory') : i18n.t('defeat')) + '<small>' + mvp + '</small><small>' + m.score[0] + '–' + m.score[1] + '</small>', 6500);
      audio.sWin(mine);
      vibrate(mine ? [40, 60, 90] : 90);
      break;
    }
    case 'buy': {
      if (m.ok) { audio.sBuyOk(); if (typeof m.money === 'number') state.me.money = m.money; ui.refreshBuyMenu(); }
      else audio.sDeny();
      break;
    }
    case 'reload': audio.sReload(); break;
    case 'switch': audio.sClick(); break;
    case 'join': ui.addChatfeed ? null : null; break;
  }
}

// ---------------- footsteps ----------------
let myFootT = 0, myFootSide = 1;
function footsteps(dt) {
  const moving = Math.abs(input.mx) + Math.abs(input.my) > 0.15 && canMove();
  if (moving) {
    myFootT -= dt;
    if (myFootT <= 0) {
      myFootT = 0.34;
      myFootSide = -myFootSide;
      audio.sFootstep(0.5);
      addFootprint(state.me.x, state.me.y, Math.atan2(input.my, input.mx), myFootSide);
    }
  } else myFootT = 0.12;

  for (const e of state.players.values()) {
    if (!e.alive || !e.moving || e.vis < 0.4) continue;
    e.footT -= dt;
    if (e.footT <= 0) {
      e.footT = 0.34;
      const sp = audio.spatial(e.rx - state.me.x, e.ry - state.me.y, 620);
      if (sp.vol > 0.03) audio.sFootstep(sp.vol * 0.8, sp.pan);
      addFootprint(e.rx, e.ry, e.rang, Math.random() < 0.5 ? -1 : 1);
    }
  }
}

// ---------------- main loop ----------------
let last = performance.now();
let hudT = 0;

function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  dt = Math.min(dt, 0.1);

  if (state.inGame && state.connected) {
    updateAim(dt);
    // world-space aim = screen aim minus camera rotation (single source of truth)
    state.worldAim = input.aim - getCamRot();
    const fire = decideFire(dt);

    // camera may be rotated — convert screen-space stick dirs into world-space
    const rot = -getCamRot();
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const wmx = input.mx * cr - input.my * sr;
    const wmy = input.mx * sr + input.my * cr;
    const waim = state.worldAim;
    // sequenced input for the authoritative server
    let rem = dt;
    while (rem > 1e-4) {
      const step = Math.min(rem, S.MAX_INPUT_DT);
      rem -= step;
      const i = { seq: ++state.seq, dt: step, mx: wmx, my: wmy, a: waim, f: fire };
      if (canMove()) S.stepMove(state.map, state.me, i.mx, i.my, i.dt);
      state.me.ang = waim;
      state.pending.push(i);
      net.queueInput(i);
    }
    if (state.pending.length > 120) state.pending.splice(0, state.pending.length - 120);
    net.flushInputs(now);

    // railgun: charge while held, fire on release
    const wRail = currentWeapon().def.rail;
    if (wRail && canShoot()) {
      if (fire) { state.railCharging = true; state.railCharge = Math.min(1, state.railCharge + dt * 1000 / currentWeapon().def.charge); }
      else if (state.railCharging) {
        if (state.railCharge >= 0.6) { railFire(now); }
        state.railCharging = false; state.railCharge = 0;
      }
    } else {
      state.railCharging = false; state.railCharge = 0;
      if (fire && canShoot()) predictFire(now);
    }

    footsteps(dt);
    updateInterpolation();
    updateVisibility(dt);

    // camera: follow the player with a touch of aim look-ahead
    const eye = cameraEye();
    const look = state.me.alive ? 30 + input.aimMag * 40 : 0;
    const aimA = state.worldAim !== undefined ? state.worldAim : input.aim;
    const lookX = Math.cos(aimA) * look;
    const lookY = Math.sin(aimA) * look;
    const k = 1 - Math.pow(0.0016, dt);
    state.camera.x += (eye.x + lookX - state.camera.x) * k;
    state.camera.y += (eye.y + lookY - state.camera.y) * k;
    const vw2 = window.innerWidth / 2 / ZOOM, vh2 = window.innerHeight / 2 / ZOOM;
    state.camera.x = S.clamp(state.camera.x, Math.min(vw2, state.map.worldW / 2), Math.max(state.map.worldW - vw2, state.map.worldW / 2));
    state.camera.y = S.clamp(state.camera.y, Math.min(vh2, state.map.worldH / 2), Math.max(state.map.worldH - vh2, state.map.worldH / 2));

    hudT -= dt;
    if (hudT <= 0) { hudT = 0.1; ui.updateHUD(); }
  }

  updateEffects(dt);
  render(now, dt);
}
requestAnimationFrame(frame);
