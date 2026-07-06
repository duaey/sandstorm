// Input v2: portrait dual virtual sticks. Left = move, right = aim.
// Fire decision (auto/manual) lives in main.js; this module reports raw sticks.
import { state } from './state.js';

export const input = {
  mx: 0, my: 0,
  aim: 0,               // smoothed angle actually used by the game
  aimTarget: 0,         // raw stick angle
  aimMag: 0,            // 0..1 stick deflection
  aimActive: false,     // right stick currently held
  manualFire: false,    // fire button (manual mode only)
  onReload: () => {}, onSwitch: () => {}, onBuyToggle: () => {},
  onScore: () => {}, onChat: () => {}, onAnyInteract: () => {},
};

// call every frame: eases aim toward the stick — buttery, never snaps or sticks
export function updateAim(dt) {
  let d = input.aimTarget - input.aim;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  const k = 1 - Math.exp(-dt / 0.02);             // near-instant: 95% in ~60ms, just kills touch noise
  input.aim += d * k;
}

export function setupInput() {
  const zones = {
    move: document.getElementById('stick-move'),
    aim: document.getElementById('stick-aim'),
  };
  setupStick(zones.move, (dx, dy, active) => {
    const R = 52, dead = 8;
    if (!active || (Math.abs(dx) < dead && Math.abs(dy) < dead)) { input.mx = 0; input.my = 0; return; }
    input.mx = dx / R; input.my = dy / R;
  });
  setupStick(zones.aim, (dx, dy, active) => {
    const d = Math.hypot(dx, dy);
    input.aimActive = active && d > 6;           // tiny deadzone — no sticking
    if (input.aimActive) {
      input.aimTarget = Math.atan2(dy, dx);
      input.aimMag = Math.min(1, d / 52);
    } else {
      input.aimMag *= 0.9;                        // released: keep last angle, ease magnitude
    }
  });

  // fire button (manual mode)
  const fb = document.getElementById('firebtn');
  fb.addEventListener('touchstart', (e) => { e.preventDefault(); input.manualFire = true; fb.classList.add('on'); input.onAnyInteract(); }, { passive: false });
  const off = () => { input.manualFire = false; fb.classList.remove('on'); };
  fb.addEventListener('touchend', (e) => { e.preventDefault(); off(); }, { passive: false });
  fb.addEventListener('touchcancel', off);
  fb.addEventListener('mousedown', () => { input.manualFire = true; });
  window.addEventListener('mouseup', () => { input.manualFire = false; });

  bindBtn('btn-buy', () => input.onBuyToggle());
  bindBtn('btn-reload', () => input.onReload());
  bindBtn('btn-chat', () => input.onChat());

  // minimal desktop fallback for testing in a browser (not the target platform)
  window.addEventListener('keydown', (e) => {
    if (e.repeat || (document.activeElement && document.activeElement.tagName === 'INPUT')) return;
    input.onAnyInteract();
    if (e.code === 'KeyR') input.onReload();
    if (e.code === 'KeyQ') input.onSwitch();
    if (e.code === 'KeyB') input.onBuyToggle();
    if (e.code === 'Tab') { e.preventDefault(); input.onScore(); }
  });
}

function bindBtn(id, fn) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); input.onAnyInteract(); fn(); }, { passive: false });
  el.addEventListener('click', (e) => { e.preventDefault(); fn(); });
}

// generic joystick: dynamic origin inside its zone, knob follows finger, mouse fallback
function setupStick(zone, cb) {
  const base = zone.querySelector('.stickbase');
  const knob = zone.querySelector('.stickknob');
  const R = 52;
  let id = null, ox = 0, oy = 0;

  function start(x, y) {
    ox = x; oy = y;
    base.style.display = 'block';
    base.style.left = x + 'px'; base.style.top = y + 'px';
    knob.style.transform = 'translate(-50%,-50%)';
  }
  function move(x, y) {
    let dx = x - ox, dy = y - oy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx = dx / d * R; dy = dy / d * R; }
    knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    cb(dx, dy, true);
  }
  function end() {
    base.style.display = 'none';
    cb(0, 0, false);
  }

  zone.addEventListener('touchstart', (e) => {
    // ignore touches that begin on a button / interactive control — let them work
    if (e.target.closest('button, .abtn, .wslot, #wdock, #topbar, #vitals, #emotebtn, #emotewheel, #usequip, .panel, .sheet')) return;
    e.preventDefault(); input.onAnyInteract();
    if (id !== null) return;
    const t = e.changedTouches[0];
    id = t.identifier;
    start(t.clientX, t.clientY);
  }, { passive: false });
  window.addEventListener('touchmove', (e) => {
    for (const t of e.changedTouches) if (t.identifier === id) move(t.clientX, t.clientY);
  }, { passive: false });
  const tEnd = (e) => { for (const t of e.changedTouches) if (t.identifier === id) { id = null; end(); } };
  window.addEventListener('touchend', tEnd);
  window.addEventListener('touchcancel', tEnd);

  // mouse fallback for desk testing
  let mDown = false;
  zone.addEventListener('mousedown', (e) => { mDown = true; input.onAnyInteract(); start(e.clientX, e.clientY); });
  window.addEventListener('mousemove', (e) => { if (mDown && zone.contains(e.target)) move(e.clientX, e.clientY); });
  window.addEventListener('mouseup', () => { if (mDown) { mDown = false; end(); } });
}
