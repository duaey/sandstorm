// Networking v2: lobby (room list) + game connection on one socket.
import { SERVER_URL } from '../config.js';
import { state, onSnapshot } from './state.js';

let ws = null;
let lastConnectFail = () => {};
export function reconnect() { connect(lastConnectFail); }
let inputBatch = [];
const handlers = { ev: [], welcome: [], err: [], roster: [], close: [], rooms: [], open: [] };

export function on(type, fn) { handlers[type].push(fn); }
function emit(type, m) { for (const fn of handlers[type]) fn(m); }

export function isConfigured() { return !SERVER_URL.includes('REPLACE-WITH-YOUR-SERVER'); }
export function isOpen() { return ws && ws.readyState === 1; }

export function connect(onFail) {
  if (!isConfigured()) { onFail('Server URL not set in config.js — see README.'); return; }
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  try { ws = new WebSocket(SERVER_URL); }
  catch (e) { onFail('Invalid server URL: ' + SERVER_URL); return; }

  let opened = false;
  ws.onopen = () => { opened = true; state.connected = true; emit('open', {}); };
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    switch (m.t) {
      case 's': onSnapshot(m); break;
      case 'ev': emit('ev', m); break;
      case 'welcome': emit('welcome', m); break;
      case 'roster':
        state.roster.clear();
        for (const r of m.players) state.roster.set(r.id, r);
        emit('roster', m);
        break;
      case 'rooms': emit('rooms', m); break;
      case 'err': emit('err', m); break;
      case 'pong': state.ping = Math.round(performance.now() - m.ts); break;
    }
  };
  ws.onclose = () => {
    state.connected = false;
    ws = null;
    if (!opened) onFail('Could not reach the server. Is it running? (' + SERVER_URL + ')');
    else emit('close', {});
  };
  lastConnectFail = onFail;
  ws.onerror = () => {};
}

export function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

export function requestRooms() { send({ t: 'rooms' }); }

export function queueInput(i) { inputBatch.push(i); }

let lastFlush = 0;
export function flushInputs(now) {
  if (now - lastFlush < 45) return;
  lastFlush = now;
  if (inputBatch.length === 0) return;
  send({ t: 'ib', inputs: inputBatch });
  inputBatch = [];
}

setInterval(() => { if (state.connected && state.inGame) send({ t: 'ping', ts: performance.now() }); }, 2000);
