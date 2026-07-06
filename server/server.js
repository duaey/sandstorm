// WebSocket game server v2 — lobby (room list), private/public rooms, settings.
const http = require('http');
const { WebSocketServer } = require('ws');
const { Room } = require('./game.js');
const { randomMapId } = require('./maps.js');

const PORT = process.env.PORT || 8080;
const TICK_MS = 33;

const rooms = new Map();

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  let humans = 0;
  for (const r of rooms.values()) humans += r.humanCount();
  res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: humans }));
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024 });

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  do { c = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
  while (rooms.has(c));
  return c;
}

function publicRoomList() {
  const list = [];
  for (const r of rooms.values())
    if (r.settings.public) list.push(r.info());
  list.sort((a, b) => b.players - a.players);
  return list.slice(0, 20);
}

// quick match only fills system-created quick rooms (never someone's private/custom room)
function quickMatch() {
  for (const r of rooms.values())
    if (r.settings.quick && r.humanCount() < r.settings.teamSize * 2) return r;
  const r = new Room(makeCode(), { map: randomMapId(), bots: true, teamSize: 4, diff: 'normal', public: true, quick: true }, null);
  r.name = 'Quick Match ' + r.code;
  rooms.set(r.code, r);
  return r;
}

wss.on('connection', (ws) => {
  let room = null, player = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    if (!player) {
      // lobby-stage messages
      if (msg.t === 'rooms') {
        try { ws.send(JSON.stringify({ t: 'rooms', list: publicRoomList() })); } catch (e) {}
        return;
      }
      if (msg.t !== 'join') return;
      const name = String(msg.name || 'Player').slice(0, 14).replace(/[<>&"]/g, '') || 'Player';
      const team = msg.team === 'T' || msg.team === 'CT' ? msg.team : 'auto';
      if (msg.mode === 'code') {
        const code = String(msg.code || '').toUpperCase().trim();
        const r = rooms.get(code);
        if (!r) { ws.send(JSON.stringify({ t: 'err', reason: 'room_not_found' })); return; }
        room = r;
        // reconnect: rejoin an existing disconnected slot with the same name
        const slot = r.findReconnectSlot(name);
        if (slot) {
          player = r.reconnect(slot, ws);
          ws.send(JSON.stringify({
            t: 'welcome', id: player.id, code: r.code, team: player.team,
            map: r.settings.map, roomName: r.name, rejoin: 1,
            settings: { bots: r.settings.bots, teamSize: r.settings.teamSize, diff: r.settings.diff, public: r.settings.public, mode: r.mode },
            ph: r.phase, sc: [r.score.T, r.score.CT], rn: r.round,
          }));
          r.broadcastRoster();
          return;
        }
        if (r.humanCount() >= r.settings.teamSize * 2) { ws.send(JSON.stringify({ t: 'err', reason: 'room_full' })); return; }
      } else if (msg.mode === 'create') {
        const st = msg.settings || {};
        room = new Room(makeCode(), {
          map: st.map, bots: !!st.bots, teamSize: st.teamSize, mode: st.mode,
          diff: st.diff, public: !!st.public, quick: false,
          wins: st.wins, roundSec: st.roundSec, name: st.name,
        }, name);
        rooms.set(room.code, room);
      } else {
        room = quickMatch();
      }
      player = room.addHuman(ws, name, team, msg.skin);
      ws.send(JSON.stringify({
        t: 'welcome', id: player.id, code: room.code, team: player.team,
        map: room.settings.map, roomName: room.name,
        settings: { bots: room.settings.bots, teamSize: room.settings.teamSize, diff: room.settings.diff, public: room.settings.public, mode: room.mode },
        ph: room.phase, sc: [room.score.T, room.score.CT], rn: room.round,
      }));
      room.broadcastRoster();
      return;
    }

    player.msgCount++;
    if (player.msgCount > 400) return;

    switch (msg.t) {
      case 'ib': room.queueInputs(player, msg.inputs); break;
      case 'buy': room.buy(player, String(msg.item || '')); break;
      case 'reload': room.startReload(player, Date.now()); break;
      case 'sw': room.switchWeapon(player, typeof msg.slot === 'string' ? msg.slot : null); break;
      case 'chat': room.chat(player, msg.i, Date.now()); break;
      case 'chattext': room.chatText(player, String(msg.m || ''), Date.now()); break;
      case 'equip': room.useEquip(player, typeof msg.a === 'number' ? msg.a : player.ang, Date.now()); break;
      case 'leave': room.removeHuman(player, true); try { ws.close(); } catch (e) {} break;
      case 'ping': room.sendTo(player, { t: 'pong', ts: msg.ts }); break;
      case 'emote': room.emote(player, msg.e | 0, Date.now()); break;
    }
  });

  ws.on('close', () => { if (room && player) room.removeHuman(player, false); });
  ws.on('error', () => { try { ws.close(); } catch (e) {} });
});

setInterval(() => {
  for (const [code, r] of rooms) {
    r.tick(TICK_MS);
    for (const p of r.players.values()) p.msgCount = 0;
    if (r.humanCount() === 0 && Date.now() - r.emptySince > 60000) rooms.delete(code);
  }
}, TICK_MS);

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { try { ws.terminate(); } catch (e) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 30000);

httpServer.listen(PORT, () => console.log('game server listening on :' + PORT));
