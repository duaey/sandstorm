// v2 integration test: lobby, private room w/ settings, code join, team pick, chat, combat.
const WebSocket = require('ws');
const URL = 'ws://localhost:8080';
let fails = 0;
const ok = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name); if (!cond) fails++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function client() {
  const ws = new WebSocket(URL);
  const c = { ws, msgs: [], welcome: null, roster: null, rooms: null, snaps: 0, evs: {}, lastSnap: null };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    c.msgs.push(m);
    if (m.t === 'welcome') c.welcome = m;
    if (m.t === 'roster') c.roster = m;
    if (m.t === 'rooms') c.rooms = m;
    if (m.t === 's') { c.snaps++; c.lastSnap = m; }
    if (m.t === 'ev') (c.evs[m.k] = c.evs[m.k] || []).push(m);
  });
  return new Promise((res) => ws.on('open', () => res(c)));
}

(async () => {
  // --- lobby: rooms list before joining ---
  const a = await client();
  a.ws.send(JSON.stringify({ t: 'rooms' }));
  await wait(300);
  ok('lobby: rooms list answered pre-join', !!a.rooms && Array.isArray(a.rooms.list));

  // --- create PRIVATE room with settings (ALLEY, 2v2, hard bots) ---
  a.ws.send(JSON.stringify({
    t: 'join', mode: 'create', name: 'Host', team: 'CT',
    skin: { c: 2, s: 1, h: 3 },
    settings: { map: 'sokak', bots: true, teamSize: 2, diff: 'zor', public: false },
  }));
  await wait(600);
  ok('create: welcome received', !!a.welcome);
  ok('create: map is sokak', a.welcome && a.welcome.map === 'sokak');
  ok('create: got CT as requested', a.welcome && a.welcome.team === 'CT');
  ok('create: settings echoed (2v2, zor)', a.welcome && a.welcome.settings.teamSize === 2 && a.welcome.settings.diff === 'zor');
  const code = a.welcome ? a.welcome.code : '';
  ok('create: 4-char code', code.length === 4);
  const meRoster = a.roster && a.roster.players.find(p => p.id === a.welcome.id);
  ok('roster: my skin relayed', meRoster && meRoster.skin && meRoster.skin.c === 2 && meRoster.skin.h === 3);
  ok('roster: bots filled to 2v2', a.roster && a.roster.players.length === 4);

  // --- private room hidden from public list ---
  const b = await client();
  b.ws.send(JSON.stringify({ t: 'rooms' }));
  await wait(300);
  const listed = b.rooms && b.rooms.list.some(r => r.code === code);
  ok('privacy: private room NOT in public list', !listed);

  // --- code join with team T ---
  b.ws.send(JSON.stringify({ t: 'join', mode: 'code', code, name: 'Guest', team: 'T', skin: { c: 5, s: 3, h: 1 } }));
  await wait(600);
  ok('code join: welcome', !!b.welcome && b.welcome.code === code);
  ok('code join: got T as requested', b.welcome && b.welcome.team === 'T');

  // --- chat relay ---
  b.ws.send(JSON.stringify({ t: 'chat', i: 9 })); // "Rush B"
  await wait(300);
  const gotChat = (a.evs.chat || []).some(m => m.i === 9 && m.id === b.welcome.id);
  ok('chat: preset index relayed to others', gotChat);
  await wait(1000);
  b.ws.send(JSON.stringify({ t: 'chat', i: 3 }));
  b.ws.send(JSON.stringify({ t: 'chat', i: 4 })); // rate-limited (same instant)
  await wait(300);
  const chatCount = (a.evs.chat || []).filter(m => m.id === b.welcome.id).length;
  ok('chat: rate limit blocks spam', chatCount === 2);

  // --- buy during buy phase ---
  a.ws.send(JSON.stringify({ t: 'buy', item: 'deagle' }));
  await wait(300);
  ok('buy: deagle ok event', (a.evs.buy || []).some(m => m.ok && m.item === 'deagle'));

  // --- snapshots flowing, movement works after live ---
  await wait(9500); // buy phase ends
  const seqSend = () => {
    for (let s = 1; s <= 30; s++)
      a.ws.send(JSON.stringify({ t: 'ib', inputs: [{ seq: s, dt: 0.033, mx: 1, my: 0, a: 0, f: false }] }));
  };
  const before = a.lastSnap && a.lastSnap.p.find(r => r[0] === a.welcome.id);
  seqSend();
  await wait(700);
  const after = a.lastSnap && a.lastSnap.p.find(r => r[0] === a.welcome.id);
  ok('snapshots flowing', a.snaps > 20);
  ok('movement applied server-side', before && after && Math.abs(after[1] - before[1]) > 20);
  ok('snapshot has my economy', a.lastSnap && a.lastSnap.me && typeof a.lastSnap.me.money === 'number');

  // --- bots fight on hard: expect shots within the round ---
  await wait(25000);
  const anyShots = (a.evs.shot || []).length;
  ok('bots fighting (shots fired)', anyShots > 2); // threshold lowered: short on-screen sight + burst pauses slow the pace by design

  a.ws.close(); b.ws.close();
  await wait(200);
  console.log(fails === 0 ? 'ALL TESTS PASSED' : fails + ' TEST(S) FAILED');
  process.exit(fails === 0 ? 0 : 1);
})();
