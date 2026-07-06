// Audio v2: real WAV samples + synthesized ambient bed + volume settings.
const FILES = {
  shot_usp: 'shot_usp.wav', shot_deagle: 'shot_deagle.wav', shot_rifle: 'shot_rifle.wav',
  shot_shotgun: 'shot_shotgun.wav', shot_flame: 'shot_flame.wav', shot_knife: 'shot_knife.wav',
  far_shotgun: 'shot_shotgun_far.wav', far_flame: 'shot_flame_far.wav', far_knife: 'shot_knife_far.wav',
  knife_hit: 'knife_hit.wav',
  far_usp: 'shot_usp_far.wav', far_deagle: 'shot_deagle_far.wav', far_rifle: 'shot_rifle_far.wav',
  reload: 'reload.wav', step1: 'step1.wav', step2: 'step2.wav', step3: 'step3.wav',
  hit: 'hit.wav', hurt: 'hurt.wav', death: 'death.wav',
  buy: 'buy.wav', click: 'click.wav', deny: 'deny.wav', radio: 'radio.wav',
  round: 'round.wav', win: 'win.wav', lose: 'lose.wav',
};

let ctx = null, sfxGain = null, musicGain = null;
const buffers = {};
let ambientNodes = null;

export const audioSettings = {
  sfx: parseFloat(localStorage.getItem('ss_sfx') ?? '0.9'),
  music: parseFloat(localStorage.getItem('ss_music') ?? '0.45'),
};

export function setSfxVolume(v) {
  audioSettings.sfx = v;
  localStorage.setItem('ss_sfx', v);
  if (sfxGain) sfxGain.gain.value = v;
}
export function setMusicVolume(v) {
  audioSettings.music = v;
  localStorage.setItem('ss_music', v);
  if (musicGain) musicGain.gain.value = v * 0.5;
}

let visHooked = false;
function hookVisibility() {
  if (visHooked) return; visHooked = true;
  // browsers suspend the AudioContext when the tab loses focus — resume on return
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && ctx && ctx.state === 'suspended') ctx.resume();
  });
  window.addEventListener('focus', () => { if (ctx && ctx.state === 'suspended') ctx.resume(); });
  window.addEventListener('pageshow', () => { if (ctx && ctx.state === 'suspended') ctx.resume(); });
  // some mobile browsers need a touch to resume
  const kick = () => { if (ctx && ctx.state === 'suspended') ctx.resume(); };
  document.addEventListener('touchstart', kick, { passive: true });
  document.addEventListener('pointerdown', kick, { passive: true });
}

export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  hookVisibility();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  sfxGain = ctx.createGain(); sfxGain.gain.value = audioSettings.sfx; sfxGain.connect(ctx.destination);
  musicGain = ctx.createGain(); musicGain.gain.value = audioSettings.music * 0.5; musicGain.connect(ctx.destination);
  loadAll();
}

async function loadAll() {
  await Promise.all(Object.entries(FILES).map(async ([key, file]) => {
    try {
      const res = await fetch('assets/sfx/' + file);
      const ab = await res.arrayBuffer();
      buffers[key] = await ctx.decodeAudioData(ab);
    } catch (e) { /* missing file → that sound stays silent-safe */ }
  }));
}

function play(key, vol = 1, pan = 0, rate = 1) {
  if (!ctx || !buffers[key] || vol < 0.02) return;
  const src = ctx.createBufferSource();
  src.buffer = buffers[key];
  src.playbackRate.value = rate;
  const g = ctx.createGain();
  g.gain.value = vol;
  const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  src.connect(g);
  if (p) { p.pan.value = pan; g.connect(p); p.connect(sfxGain); }
  else g.connect(sfxGain);
  src.start();
}

export function spatial(dx, dy, maxDist) {
  const d = Math.hypot(dx, dy);
  const vol = Math.max(0, 1 - d / maxDist);
  const pan = Math.max(-0.85, Math.min(0.85, dx / 460));
  return { vol: vol * vol, pan, d };
}

const jitter = () => 0.94 + Math.random() * 0.12;

export function sShot(weapon, vol = 1, pan = 0, far = false) {
  const key = (far ? 'far_' : 'shot_') + (FILES['shot_' + weapon] ? weapon : 'usp');
  play(key, vol, pan, jitter());
}
export function sFootstep(vol = 1, pan = 0) { play('step' + (1 + (Math.random() * 3 | 0)), vol * 0.8, pan, jitter()); }
export function sReload() { play('reload', 0.9); }
export function sHitmark() { play('hit', 0.9, 0, jitter()); }
export function sDamage() { play('hurt', 1); }
export function sDeath(vol = 1, pan = 0) { play('death', vol, pan, jitter()); }
export function sRoundStart() { play('round', 0.8); }
export function sBuyPhase() { play('round', 0.55, 0, 0.8); }
export function sWin(won) { play(won ? 'win' : 'lose', 0.85); }
export function sClick() { play('click', 0.7); }
export function sBuyOk() { play('buy', 0.9); }
export function sDeny() { play('deny', 0.8); }
export function sRadio() { play('radio', 0.65); }
export function sKnifeHit() { play('knife_hit', 1); }

// ---------------- ambient bed (procedural, infinite, per-palette mood) ----------------
export function startAmbient(paletteId) {
  if (!ctx) return;
  stopAmbient();
  const nodes = [];
  // wind: looped noise through a slowly-wandering lowpass
  const nb = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
  const d = nb.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) { last = last * 0.97 + (Math.random() * 2 - 1) * 0.03; d[i] = last * 8; }
  const wind = ctx.createBufferSource(); wind.buffer = nb; wind.loop = true;
  const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 320; wf.Q.value = 0.4;
  const wg = ctx.createGain(); wg.gain.value = paletteId === 'night' ? 0.35 : 0.5;
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
  const lfoG = ctx.createGain(); lfoG.gain.value = 140;
  lfo.connect(lfoG); lfoG.connect(wf.frequency);
  wind.connect(wf); wf.connect(wg); wg.connect(musicGain);
  wind.start(); lfo.start();
  nodes.push(wind, lfo);

  // slow pad: two detuned triangles cycling gentle chords
  const chords = paletteId === 'night'
    ? [[110, 130.81, 164.81], [98, 123.47, 146.83], [87.31, 110, 130.81], [98, 116.54, 146.83]]   // darker minor
    : [[110, 138.59, 164.81], [87.31, 110, 130.81], [98, 123.47, 146.83], [82.41, 103.83, 123.47]];
  const padG = ctx.createGain(); padG.gain.value = 0.0;
  const pf = ctx.createBiquadFilter(); pf.type = 'lowpass'; pf.frequency.value = 700;
  padG.connect(pf); pf.connect(musicGain);
  const oscs = [];
  for (let v = 0; v < 3; v++) {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    const og = ctx.createGain(); og.gain.value = 0.16;
    o.connect(og); og.connect(padG);
    o.start();
    oscs.push(o);
    nodes.push(o);
  }
  let ci = 0;
  const t0 = ctx.currentTime;
  padG.gain.setValueAtTime(0, t0);
  padG.gain.linearRampToValueAtTime(0.5, t0 + 4);
  const chordIv = setInterval(() => {
    if (!ctx) return;
    const ch = chords[ci % chords.length]; ci++;
    const t = ctx.currentTime;
    oscs.forEach((o, i) => {
      o.frequency.cancelScheduledValues(t);
      o.frequency.setTargetAtTime(ch[i] * (i === 1 ? 1.003 : 1), t, 2.5);
    });
  }, 8000);
  const ch0 = chords[0];
  oscs.forEach((o, i) => o.frequency.value = ch0[i]);
  ambientNodes = { nodes, chordIv };
}

export function stopAmbient() {
  if (!ambientNodes) return;
  clearInterval(ambientNodes.chordIv);
  for (const n of ambientNodes.nodes) { try { n.stop(); } catch (e) {} }
  ambientNodes = null;
}
