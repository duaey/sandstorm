// UI v2: menu/lobby, character customization, settings, buy, chat, scoreboard, HUD.
import * as S from './shared.js';
import { state, settings, saveSetting, nameOf, teamOf } from './state.js';
import * as net from './net.js';
import * as i18n from './i18n.js';
import * as audio from './audio.js';

const $ = (id) => document.getElementById(id);

export const ui = { onJoin: () => {}, onSelectSlot: () => {}, onUseEquip: () => {}, onLeaveMatch: () => {}, onQualityChange: () => {}, onEmote: () => {} };

let skin = loadSkin();
let pickedTeam = 'auto';
let roomPoll = null;
let inMenu = true;

function loadSkin() {
  try {
    const s = JSON.parse(localStorage.getItem('ss_skin') || '{}');
    return {
      c: S.clamp(s.c | 0, 0, S.SKIN.colors - 1),
      s: S.clamp(s.s | 0, 0, S.SKIN.tones - 1),
      h: S.clamp(s.h | 0, 0, S.SKIN.hats - 1),
      bag: S.clamp(s.bag | 0, 0, S.SKIN.bags - 1),
      face: S.clamp(s.face | 0, 0, S.SKIN.faces - 1),
      gear: S.clamp(s.gear | 0, 0, S.SKIN.gears - 1),
    };
  } catch (e) { return { c: 0, s: 0, h: 0, bag: 0, face: 0, gear: 0 }; }
}
function saveSkin() { localStorage.setItem('ss_skin', JSON.stringify(skin)); }
export function getSkin() { return skin; }
export function getPickedTeam() { return pickedTeam; }

// ============================================================ init
export function initUI() {
  $('nick').value = localStorage.getItem('ss_nick') || '';
  $('nick').addEventListener('input', () => localStorage.setItem('ss_nick', $('nick').value));

  buildCharacter();
  buildTeamPick();
  buildSettings();
  buildCreateSheet();
  buildChatPanel();

  $('quickbtn').addEventListener('click', () => startJoin('quick'));
  $('joinbtn').addEventListener('click', () => {
    const code = $('roomcode').value.trim().toUpperCase();
    if (code.length !== 4) { menuError('Room code is 4 characters.'); return; }
    startJoin('code', code);
  });
  $('createbtn').addEventListener('click', () => { audio.initAudio(); audio.sClick(); show('createsheet'); });
  $('createclose').addEventListener('click', () => hide('createsheet'));
  $('refreshrooms').addEventListener('click', () => { audio.sClick(); connectLobby(); net.requestRooms(); });
  $('opensettings').addEventListener('click', () => { audio.initAudio(); audio.sClick(); show('settingsmenu'); });
  $('setclose').addEventListener('click', () => hide('settingsmenu'));
  $('buyclose').addEventListener('click', () => hide('buymenu'));
  $('sbclose').addEventListener('click', () => hide('scoreboard'));
  let scoreLock = 0;
  const tapScore = (e) => {
    if (inMenu) return;
    e.preventDefault(); e.stopPropagation();
    if (Date.now() - scoreLock < 250) return;
    scoreLock = Date.now();
    toggleScoreboard();
  };
  $('topbar').addEventListener('pointerup', tapScore);
  $('topbar').addEventListener('touchend', tapScore, { passive: false });
  // weapon dock: tap a slot to select it
  let slotLock = 0;
  document.querySelectorAll('.wslot').forEach((el) => {
    const tap = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (Date.now() - slotLock < 200) return;
      slotLock = Date.now();
      if (el.classList.contains('empty')) { audio.sDeny(); return; }
      audio.sClick();
      if (el.dataset.slot === 'equip') { ui.onUseEquip(); return; }
      ui.onSelectSlot(el.dataset.slot);
    };
    el.addEventListener('pointerup', tap);
    el.addEventListener('touchend', tap, { passive: false });
  });
  const ueq = $('usequip');
  let ueqLock = 0;
  const useTap = (e) => { e.preventDefault(); e.stopPropagation(); if (Date.now() - ueqLock < 200) return; ueqLock = Date.now(); ui.onUseEquip(); };
  ueq.addEventListener('pointerup', useTap); ueq.addEventListener('touchend', useTap, { passive: false });
  $('leavematch').addEventListener('click', () => { audio.sClick(); ui.onLeaveMatch(); });
  // emote wheel
  const ebtn = $('emotebtn'), ewheel = $('emotewheel');
  if (ebtn && ewheel) {
    const toggleWheel = (e) => { e.preventDefault(); e.stopPropagation(); ewheel.classList.toggle('hidden'); audio.sClick(); };
    ebtn.addEventListener('pointerup', toggleWheel);
    ewheel.querySelectorAll('.emo').forEach((b) => {
      const pick = (e) => { e.preventDefault(); e.stopPropagation(); ui.onEmote(parseInt(b.dataset.e, 10)); ewheel.classList.add('hidden'); audio.sClick(); };
      b.addEventListener('pointerup', pick);
    });
  }

  $('buymenu').addEventListener('click', (e) => {
    const item = e.target.closest('.item');
    if (item) net.send({ t: 'buy', item: item.dataset.item });
  });

  net.on('rooms', (m) => renderRooms(m.list));
  net.on('open', () => { $('connstate').classList.add('hidden'); net.requestRooms(); });
  net.on('err', (m) => {
    const msgs = { room_not_found: 'Room not found — check the code.', room_full: 'That room is full.' };
    menuError(msgs[m.reason] || 'Error: ' + m.reason);
  });
  let reconnectTries = 0;
  net.on('open', () => { reconnectTries = 0; });
  net.on('close', () => {
    if (inMenu) return;
    reconnectTries++;
    if (reconnectTries > 8) { showBanner('CONNECTION LOST<small>tap here to return to menu</small>', 600000); $('banner').onclick = () => location.reload(); return; }
    showBanner('RECONNECTING… (' + reconnectTries + ')', 2500);
    setTimeout(() => net.reconnect(), 600 * reconnectTries);
  });
  // successful rejoin clears the banner
  net.on("welcome", (m) => { if (m.rejoin) { reconnectTries = 0; showBanner("RECONNECTED", 1200); } });

  rotateGuard();
  window.addEventListener('resize', rotateGuard);
  window.addEventListener('orientationchange', rotateGuard);

  // lobby connection + polling
  connectLobby();
  roomPoll = setInterval(() => { if (inMenu && net.isOpen()) net.requestRooms(); }, 3000);
}

function connectLobby() {
  if (!net.isConfigured()) { menuError('Server URL not set in config.js — see README.'); return; }
  if (net.isOpen()) return;
  $('connstate').classList.remove('hidden');
  net.connect((err) => { $('connstate').classList.add('hidden'); menuError(err); });
}

function startJoin(mode, code) {
  audio.initAudio();
  audio.sClick();
  const name = ($('nick').value.trim() || 'Player').slice(0, 14);
  if (!net.isOpen()) { connectLobby(); menuError('Connecting… tap again in a second.'); return; }
  clearError();
  ui.onJoin({ mode, code, name, team: pickedTeam, skin, settings: null });
}

export function joinWithSettings(crSettings) {
  audio.sClick();
  const name = ($('nick').value.trim() || 'Player').slice(0, 14);
  if (!net.isOpen()) { connectLobby(); menuError('Connecting… tap again in a second.'); return; }
  hide('createsheet');
  ui.onJoin({ mode: 'create', name, team: pickedTeam, skin, settings: crSettings });
}

function menuError(msg) { const el = $('menuerr'); el.textContent = msg; el.classList.remove('hidden'); }
function clearError() { $('menuerr').classList.add('hidden'); }

export function enterGame() {
  inMenu = false;
  clearInterval(roomPoll);
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('firebtn').classList.toggle('hidden', settings.autoFire);
}

// ============================================================ rooms list
function renderRooms(list) {
  const box = $('roomlist');
  box.innerHTML = '';
  if (!list || list.length === 0) {
    box.innerHTML = '<div class="empty">No open rooms right now — create one or hit Quick Match.</div>';
    return;
  }
  for (const r of list) {
    const b = document.createElement('button');
    b.className = 'roomrow';
    const meta = `${r.mapName} · ${r.bots ? 'BOTS ' + ({ kolay: 'EASY', normal: 'NORMAL', zor: 'HARD' }[r.diff] || '') : 'NO BOTS'}`;
    b.innerHTML = `<span class="rname">${esc(r.name)}<span class="rmeta">${esc(meta)}</span></span>
                   <span class="rcount">${r.players}/${r.max}</span>`;
    b.addEventListener('click', () => startJoin('code', r.code));
    box.appendChild(b);
  }
}
function esc(s) { return String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])); }

// ============================================================ character
const ACCENTS = ['#ffd23e', '#e84a5f', '#7bd389', '#5aa9e6', '#c893e0', '#f5f5f0'];
const TONES = ['#f6e2be', '#e0b98a', '#b98356', '#8a5c38'];
const HATS = ['NONE', 'CAP', 'BEANIE', 'HELMET'];

function buildCharacter() {
  const colorBox = $('opt-color'), toneBox = $('opt-tone'), hatBox = $('opt-hat');
  ACCENTS.forEach((c, i) => {
    const b = document.createElement('button');
    b.style.background = c;
    if (i === skin.c) b.classList.add('on');
    b.addEventListener('click', () => { skin.c = i; saveSkin(); refreshSw(colorBox, i); drawPreview(); audio.sClick(); });
    colorBox.appendChild(b);
  });
  TONES.forEach((c, i) => {
    const b = document.createElement('button');
    b.style.background = c;
    if (i === skin.s) b.classList.add('on');
    b.addEventListener('click', () => { skin.s = i; saveSkin(); refreshSw(toneBox, i); drawPreview(); audio.sClick(); });
    toneBox.appendChild(b);
  });
  HATS.forEach((h, i) => {
    const b = document.createElement('button');
    b.textContent = h;
    if (i === skin.h) b.classList.add('on');
    b.addEventListener('click', () => { skin.h = i; saveSkin(); refreshSw(hatBox, i); drawPreview(); audio.sClick(); });
    hatBox.appendChild(b);
  });
  const rowMaker = (boxId, labels, key) => {
    const box = $(boxId); if (!box) return;
    labels.forEach((lab, i) => {
      const b = document.createElement('button');
      b.textContent = lab;
      if (i === skin[key]) b.classList.add('on');
      b.addEventListener('click', () => { skin[key] = i; saveSkin(); refreshSw(box, i); drawPreview(); audio.sClick(); });
      box.appendChild(b);
    });
  };
  rowMaker('opt-bag', ['NONE', 'PACK', 'FIELD'], 'bag');
  rowMaker('opt-face', ['NONE', 'GOGGLES', 'MASK'], 'face');
  rowMaker('opt-gear', ['NONE', 'HEADSET'], 'gear');
  drawPreview();
}
function refreshSw(box, idx) {
  [...box.children].forEach((el, i) => el.classList.toggle('on', i === idx));
}

function drawPreview() {
  const cv = $('charpreview');
  const c = cv.getContext('2d');
  const team = pickedTeam === 'CT' ? 'CT' : 'T';
  const col = team === 'T' ? '#ff8a3d' : '#35c4c8';
  const dark = team === 'T' ? '#b35a1e' : '#1e7f83';
  c.clearRect(0, 0, 120, 120);
  c.save();
  c.translate(60, 62);
  c.scale(2.6, 2.6);
  const ang = -Math.PI / 2;
  // gun
  c.rotate(ang); c.fillStyle = '#2b2118'; c.fillRect(4, -2.5, 16, 5); c.rotate(-ang);
  // body
  c.beginPath(); c.arc(0, 0, S.PLAYER_R, 0, Math.PI * 2);
  c.fillStyle = col; c.fill();
  c.lineWidth = 2.5; c.strokeStyle = dark; c.stroke();
  c.beginPath(); c.arc(0, 0, S.PLAYER_R - 4, ang - 2.2, ang + 2.2);
  c.strokeStyle = ACCENTS[skin.c]; c.lineWidth = 3; c.stroke();
  // backpack behind
  if (skin.bag) {
    c.save(); c.rotate(ang);
    c.fillStyle = skin.bag === 2 ? '#3a5a3a' : '#4a4a52';
    c.fillRect(-13, -6, 7, 12);
    c.restore();
  }
  // arms
  c.save(); c.rotate(ang); c.strokeStyle = TONES[skin.s]; c.lineWidth = 3.5; c.lineCap = 'round';
  c.beginPath(); c.moveTo(2, -5); c.lineTo(9, -2); c.stroke();
  c.beginPath(); c.moveTo(2, 5); c.lineTo(9, 2); c.stroke();
  c.restore();
  const hx = Math.cos(ang) * 3.5, hy = Math.sin(ang) * 3.5;
  c.beginPath(); c.arc(hx, hy, 6.5, 0, Math.PI * 2);
  c.fillStyle = TONES[skin.s]; c.fill();
  c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = 1.5; c.stroke();
  // face accessory
  if (skin.face === 1) { c.save(); c.translate(hx, hy); c.rotate(ang); c.fillStyle = '#1a2a3a'; c.fillRect(1, -5, 3, 10); c.fillStyle = '#4cc9ff'; c.fillRect(2, -4, 1.5, 3); c.fillRect(2, 1.5, 1.5, 3); c.restore(); }
  else if (skin.face === 2) { c.save(); c.translate(hx, hy); c.rotate(ang); c.fillStyle = '#2a2a30'; c.beginPath(); c.arc(2.5, 0, 4, -1.4, 1.4); c.fill(); c.restore(); }
  // headset
  if (skin.gear) { c.save(); c.translate(hx, hy); c.rotate(ang); c.fillStyle = '#26262c'; c.fillRect(-1, -7, 2.5, 2.5); c.fillRect(-1, 4.5, 2.5, 2.5); c.strokeStyle = '#26262c'; c.lineWidth = 1.5; c.beginPath(); c.arc(0, 0, 6.5, -1.7, -Math.PI + 1.7, true); c.stroke(); c.restore(); }
  if (skin.h === 1) {
    c.fillStyle = ACCENTS[skin.c];
    c.beginPath(); c.arc(hx, hy, 5.4, ang + Math.PI * 0.5, ang + Math.PI * 1.5); c.fill();
    c.save(); c.translate(hx, hy); c.rotate(ang); c.fillRect(2, -4, 4.5, 8); c.restore();
  } else if (skin.h === 2) {
    c.beginPath(); c.arc(hx, hy, 5.2, 0, Math.PI * 2); c.fillStyle = ACCENTS[skin.c]; c.fill();
    c.beginPath(); c.arc(hx, hy, 3, 0, Math.PI * 2); c.fillStyle = TONES[skin.s]; c.fill();
  } else if (skin.h === 3) {
    c.beginPath(); c.arc(hx, hy, 6.2, 0, Math.PI * 2); c.fillStyle = '#5a5f52'; c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.4)'; c.lineWidth = 1; c.stroke();
  }
  c.restore();
}

function buildTeamPick() {
  document.querySelectorAll('.tp').forEach((b) => {
    b.addEventListener('click', () => {
      pickedTeam = b.dataset.team;
      document.querySelectorAll('.tp').forEach((o) => o.classList.toggle('on', o === b));
      drawPreview();
      audio.initAudio(); audio.sClick();
    });
  });
}

// ============================================================ settings
function buildSettings() {
  $('set-sfx').value = audio.audioSettings.sfx;
  $('set-music').value = audio.audioSettings.music;
  $('set-sfx').addEventListener('input', (e) => { audio.initAudio(); audio.setSfxVolume(parseFloat(e.target.value)); });
  $('set-sfx').addEventListener('change', () => audio.sClick());
  $('set-music').addEventListener('input', (e) => { audio.initAudio(); audio.setMusicVolume(parseFloat(e.target.value)); });

  bindToggle('set-autofire', settings.autoFire, (v) => {
    saveSetting('autoFire', 'ss_autofire', v);
    $('firebtn').classList.toggle('hidden', v || inMenu);
  });
  bindToggle('set-assist', settings.aimAssist, (v) => saveSetting('aimAssist', 'ss_assist', v));
  bindToggle('set-haptics', settings.haptics, (v) => saveSetting('haptics', 'ss_haptics', v));
  // camera mode pills
  const camBox = $('set-cammode');
  if (camBox) {
    [...camBox.children].forEach((b) => b.classList.toggle('on', parseInt(b.dataset.v, 10) === settings.camMode));
    camBox.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      settings.camMode = parseInt(b.dataset.v, 10);
      localStorage.setItem('ss_cammode', String(settings.camMode));
      [...camBox.children].forEach((o) => o.classList.toggle('on', o === b));
      audio.sClick();
    }));
  }
  // graphics quality pills
  const qBox = $('set-quality');
  if (qBox) {
    [...qBox.children].forEach((b) => b.classList.toggle('on', parseInt(b.dataset.v, 10) === settings.quality));
    qBox.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      settings.quality = parseInt(b.dataset.v, 10);
      localStorage.setItem('ss_quality', String(settings.quality));
      [...qBox.children].forEach((o) => o.classList.toggle('on', o === b));
      if (ui.onQualityChange) ui.onQualityChange();
      audio.sClick();
    }));
  }
}

function bindToggle(id, initial, cb) {
  const el = $(id);
  el.classList.toggle('on', initial);
  el.addEventListener('click', () => {
    const v = !el.classList.contains('on');
    el.classList.toggle('on', v);
    audio.sClick();
    cb(v);
  });
}

// ============================================================ create sheet
const cr = { map: 'liman', teamSize: 4, bots: true, diff: 'normal', public: false, wins: 8, roundSec: 112, name: '', mode: 'bomb' };

function buildCreateSheet() {
  bindPills('cr-map', (v) => cr.map = v);
  bindPills('cr-mode', (v) => cr.mode = v);
  bindPills('cr-wins', (v) => cr.wins = parseInt(v, 10));
  bindPills('cr-time', (v) => cr.roundSec = parseInt(v, 10));
  $('cr-name').addEventListener('input', (e) => cr.name = e.target.value);
  bindPills('cr-size', (v) => cr.teamSize = parseInt(v, 10));
  bindPills('cr-diff', (v) => cr.diff = v);
  bindToggle('cr-bots', cr.bots, (v) => { cr.bots = v; $('cr-diffrow').style.display = v ? '' : 'none'; });
  bindToggle('cr-public', cr.public, (v) => cr.public = v);
  $('cr-go').addEventListener('click', () => joinWithSettings({ ...cr }));
}

function bindPills(id, cb) {
  const box = $(id);
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    [...box.children].forEach((o) => o.classList.toggle('on', o === b));
    audio.sClick();
    cb(b.dataset.v);
  });
}

// ============================================================ chat panel
function buildChatPanel() {
  const grid = $('chatgrid');
  S.CHAT.forEach((msg, i) => {
    const b = document.createElement('button');
    b.textContent = msg;
    b.addEventListener('click', () => {
      net.send({ t: 'chat', i });
      hide('chatpanel');
    });
    grid.appendChild(b);
  });
  // free-typed chat
  const input = $('chattext'), sendBtn = $('chatsend');
  const sendText = () => {
    const v = (input.value || '').trim();
    if (!v) return;
    net.send({ t: 'chattext', m: v });
    input.value = '';
    hide('chatpanel');
  };
  if (sendBtn) sendBtn.addEventListener('click', sendText);
  if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendText(); } });
  document.addEventListener('click', (e) => {
    if (!$('chatpanel').classList.contains('hidden') &&
        !$('chatpanel').contains(e.target) && e.target.id !== 'btn-chat') hide('chatpanel');
  });
}

export function toggleChatPanel() { toggle('chatpanel'); }
export function toggleBuyMenu(force) {
  if (force === false) { hide('buymenu'); return; }
  if (force === true) { show('buymenu'); refreshBuyMenu(); return; }
  if ($('buymenu').classList.contains('hidden')) { show('buymenu'); refreshBuyMenu(); }
  else hide('buymenu');
}
export function toggleScoreboard() {
  if ($('scoreboard').classList.contains('hidden')) { show('scoreboard'); renderScoreboard(); }
  else hide('scoreboard');
}

export function refreshBuyMenu() {
  $('buymoney').textContent = '$' + state.me.money;
  document.querySelectorAll('#buymenu .item').forEach((el) => {
    const id = el.dataset.item;
    let owned = false, price = 0;
    if (id === 'armor') { owned = state.me.armor >= S.ARMOR_MAX; price = S.ARMOR_PRICE; }
    else if (S.EQUIP[id]) { owned = state.me.weapons.equip === id; price = S.EQUIP[id].price; }
    else { const w = S.WEAPONS[id]; owned = state.me.weapons[w.slot] === id; price = w.price; }
    if (owned && id !== 'armor') el.classList.remove('locked');
    el.classList.toggle('owned', owned);
    el.classList.toggle('locked', !owned && state.me.money < price);
    const priceEl = el.querySelector('.iprice');
    if (priceEl) priceEl.textContent = owned ? 'OWNED' : '$' + price;
  });
}

export function renderScoreboard() {
  const rows = { T: [], CT: [] };
  for (const r of state.roster.values()) rows[r.team === 'CT' ? 'CT' : 'T'].push(r);
  for (const team of ['T', 'CT']) {
    rows[team].sort((a, b) => b.k - a.k || a.d - b.d);
    const tbl = $(team === 'T' ? 'sbT' : 'sbCT');
    tbl.innerHTML = '';
    for (const r of rows[team]) {
      const tr = document.createElement('tr');
      if (r.id === state.myId) tr.className = 'me';
      tr.innerHTML = `<td>${esc(r.name)}${r.bot ? ' 🤖' : ''}</td><td>${r.k}</td><td>${r.d}</td>`;
      tbl.appendChild(tr);
    }
  }
  $('sbroom').textContent = `${state.roomName} · CODE ${state.roomCode}`;
}

// ============================================================ feeds & banners
const WTAG = { usp: 'USP', deagle: 'DGL', rifle: 'AK', shotgun: 'SG', flame: 'PYRO', knife: 'KNIFE' };
export function addKillfeed(killerId, victimId, weapon) {
  const div = document.createElement('div');
  div.className = 'kf';
  const tag = WTAG[weapon] || '';
  div.innerHTML = `<span class="${teamOf(killerId) === 'CT' ? 'ct' : 't'}">${esc(nameOf(killerId))}</span>
    <i class="wtag${weapon === 'knife' ? ' kn' : ''}">${tag}</i> <span class="${teamOf(victimId) === 'CT' ? 'ct' : 't'}">${esc(nameOf(victimId))}</span>`;
  const feed = $('killfeed');
  feed.appendChild(div);
  while (feed.children.length > 4) feed.firstChild.remove();
  setTimeout(() => div.remove(), 4200);
}

export function addChatfeed(id, msgIdx) {
  pushChatLine(id, S.CHAT[msgIdx] || '');
}
export function addChatText(id, text) {
  pushChatLine(id, text);
}
function pushChatLine(id, text) {
  const div = document.createElement('div');
  div.className = 'cf';
  div.innerHTML = `<b class="${teamOf(id) === 'CT' ? 'ct' : 't'}">${esc(nameOf(id))}</b> ${esc(text)}`;
  const feed = $('chatfeed');
  feed.appendChild(div);
  while (feed.children.length > 5) feed.firstChild.remove();
  setTimeout(() => div.classList.add('fade'), 5400);
  setTimeout(() => div.remove(), 6200);
}

let bannerTimer = null;
export function showBanner(html, ms = 2200) {
  const b = $('banner');
  b.innerHTML = html;
  b.classList.remove('hidden');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => b.classList.add('hidden'), ms);
}

let rewardTimer = null;
export function showKillReward() {
  const el = $('killreward');
  el.classList.remove('hidden');
  el.style.animation = 'none';
  void el.offsetWidth; // restart animation
  el.style.animation = '';
  clearTimeout(rewardTimer);
  rewardTimer = setTimeout(() => el.classList.add('hidden'), 900);
}

// ============================================================ HUD
const WCLASS = { knife: 'ic-knife', usp: 'ic-pistol', deagle: 'ic-pistol',
  rifle: 'ic-rifle', shotgun: 'ic-rifle', flame: 'ic-rifle', railgun: 'ic-rifle' };
export function updateDock() {
  const slots = { melee: state.me.weapons.melee, secondary: state.me.weapons.secondary, primary: state.me.weapons.primary };
  document.querySelectorAll('.wslot').forEach((el) => {
    const slot = el.dataset.slot;
    const icon = el.querySelector('.wicon');
    if (slot === 'equip') {
      const eid = state.equip;
      const has = !!eid && state.equipUses > 0;
      el.classList.toggle('empty', !has);
      el.classList.remove('active');
      icon.className = 'wicon ic-gear';
      el.querySelector('.wlabel').textContent = has ? (S.EQUIP[eid].name + (eid === 'jet' ? ' x' + state.equipUses : '')) : '\u2014';
      return;
    }
    const wid = slots[slot];
    el.classList.toggle('active', state.me.cur === slot && !!wid);
    el.classList.toggle('empty', !wid);
    icon.className = 'wicon ' + (wid ? (WCLASS[wid] || 'ic-rifle') : (slot === 'melee' ? 'ic-knife' : slot === 'secondary' ? 'ic-pistol' : 'ic-rifle'));
    el.querySelector('.wlabel').textContent = wid ? S.WEAPONS[wid].name : '\u2014';
    // ammo count lives inside the ACTIVE slot
    const am = el.querySelector('.wammo');
    if (am && state.me.cur === slot) {
      am.textContent = (state.me.mag < 0 || (wid && S.WEAPONS[wid].melee)) ? '\u221E' : state.me.mag;
    }
  });
  // USE button + jet cooldown ring
  const ueq = $('usequip');
  const myLiveC4 = state.c4s && state.c4s.some(c => c[3] === (state.myTeam === 'T' ? 0 : 1) && state.equip !== 'c4');
  const hasEq = (!!state.equip && state.equipUses > 0) || myLiveC4;
  ueq.classList.toggle('hidden', !hasEq);
  if (hasEq) {
    const hasLiveC4 = state.equip === 'c4' && state.c4s && state.c4s.some(c => c[3] === (state.myTeam === 'T' ? 0 : 1));
    $('equpname').textContent = hasLiveC4 ? 'DETONATE' : S.EQUIP[state.equip].name;
    ueq.querySelector('b').textContent = hasLiveC4 ? '!' : 'USE';
    const cd = state.equip === 'jet' ? state.jetCd : 0;
    ueq.classList.toggle('cooldown', cd > 0);
    const ring = ueq.querySelector('.uering');
    if (ring) {
      const frac = cd > 0 ? 1 - Math.min(1, cd / S.EQUIP.jet.cooldown) : 1;
      ring.style.background = cd > 0
        ? 'conic-gradient(rgba(120,200,255,0.55) ' + (frac * 360).toFixed(0) + 'deg, transparent 0deg)'
        : 'none';
    }
  }
}

export function updateHUD() {
  $('scoreT').textContent = state.score[0];
  $('scoreCT').textContent = state.score[1];
  $('roundlabel').textContent = i18n.t('round') + ' ' + state.round;

  const clock = $('clock');
  if (state.phase === S.PHASE.WAIT) {
    clock.textContent = '--:--';
    clock.className = 'buy';
    $('roundlabel').textContent = i18n.t('waitingShort');
  } else {
    const left = Math.max(0, state.timeLeftMs - (performance.now() - state.phaseAt));
    const s = Math.ceil(left / 1000);
    clock.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    clock.className = state.phase === S.PHASE.BUY ? 'buy' : (s <= 15 && state.phase === S.PHASE.LIVE ? 'low' : '');
  }

  $('hpbar').style.width = Math.max(0, state.me.hp) + '%';
  $('hpnum').textContent = Math.max(0, state.me.hp);
  $('arbar').style.width = Math.max(0, state.me.armor) + '%';
  $('arnum').textContent = Math.max(0, state.me.armor);
  $('money').textContent = '$' + state.me.money;
  const wid = state.me.weapons[state.me.cur] || 'usp';
  $('res').textContent = (state.me.mag < 0 || S.WEAPONS[wid].melee) ? '' : '/' + state.me.res;
  updateDock();
  $('reloadtag').classList.toggle('hidden', state.me.reloadingMs <= 0);

  if (!$('buymenu').classList.contains('hidden')) refreshBuyMenu();
}

// ============================================================ helpers
function show(id) { $(id).classList.remove('hidden'); }
function hide(id) { $(id).classList.add('hidden'); }
function toggle(id) { $(id).classList.toggle('hidden'); }
export function hidePanels() { hide('buymenu'); hide('chatpanel'); }

function rotateGuard() {
  const landscape = window.innerWidth > window.innerHeight && window.innerWidth > 500 && window.innerWidth < 1000;
  $('rotate').classList.toggle('hidden', !landscape);
}
