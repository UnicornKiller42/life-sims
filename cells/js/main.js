// Cell Life: page logic. The cells live in the WebAssembly module (c/life.c).
// The map is a grid of monospaced characters. Nothing else is drawn.

const canvas = document.getElementById('world');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

const FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const GLYPH = ' @#%&*+o$=x~?sz';   // one glyph per species slot (slot 0 = empty)
const SP_STRIDE = 8;               // alive, pop, hue, birth, survive, parent, since, peak

let sim = null;
let W = 120, H = 80, MAXS = 16;
let paused = false;
let speed = 2;
let seed = 1;
let tickAcc = 0;
let lastStats = 0;

const phone = () => window.innerWidth <= 900;

// ---------- seed in the address ----------
function readSeed() {
  const m = location.hash.match(/seed=(\d+)/);
  if (m) return parseInt(m[1], 10) >>> 0;
  return (Math.floor(Math.random() * 90000) + 1000) >>> 0;
}
function writeSeed(s) {
  try { window.history.replaceState(null, '', '#seed=' + s); } catch (e) { /* ignore */ }
}

// ---------- WebAssembly ----------
async function loadWasm() {
  const res = await fetch('life.wasm');
  const buf = await res.arrayBuffer();
  return (await WebAssembly.instantiate(buf, {})).instance;
}

const species = () => new Int32Array(sim.memory.buffer, sim.species_ptr(), MAXS * SP_STRIDE);
const color = (hue, light) => `hsl(${hue} 95% ${light}%)`;

function ruleText(b, s) {
  let t = 'B';
  for (let i = 0; i <= 8; i++) if (b & (1 << i)) t += i;
  t += '/S';
  for (let i = 0; i <= 8; i++) if (s & (1 << i)) t += i;
  return t;
}

// ---------- layout: a character grid that fits the view ----------
let dpr = 1, cw = 0, ch = 0, fontSize = 12, charW = 7, charH = 12, ox = 0, oy = 0;

function measure(size) { ctx.font = size + 'px ' + FONT; return ctx.measureText('M').width; }

function viewRect() {
  const r = $('view').getBoundingClientRect();
  return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
}

// Pick the grid size once per world, from the space we have.
function pickGrid() {
  const { w, h } = viewRect();
  const f = phone() ? 10 : 13;
  const cwid = measure(f) || f * 0.6;
  return {
    w: Math.max(16, Math.min(200, Math.floor(w / cwid))),
    h: Math.max(16, Math.min(140, Math.floor(h / f))),
  };
}

// Fit the current grid into the view (on load and on every resize).
function resize() {
  const { w, h } = viewRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  cw = w; ch = h;
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (fontSize = 16; fontSize > 4; fontSize--) {
    charW = measure(fontSize) || fontSize * 0.6;
    charH = fontSize;
    if (charW * W <= cw && charH * H <= ch) break;
  }
  ox = Math.floor((cw - charW * W) / 2);
  oy = Math.floor((ch - charH * H) / 2);
}

// ---------- drawing ----------
function frame() {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);
  ctx.font = fontSize + 'px ' + FONT;
  ctx.textBaseline = 'top';
  const g = new Uint8Array(sim.memory.buffer, sim.grid_ptr(), W * H);
  const fr = new Uint8Array(sim.memory.buffer, sim.fresh_ptr(), W * H);
  const sp = species();
  // group by species so we set the colour once per species
  for (let s = 1; s < MAXS; s++) {
    if (!sp[s * SP_STRIDE] || !sp[s * SP_STRIDE + 1]) continue;
    const hue = sp[s * SP_STRIDE + 2];
    const glyph = GLYPH[s];
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = color(hue, pass ? 85 : 58);
      for (let i = 0; i < W * H; i++) {
        if (g[i] !== s) continue;
        if ((fr[i] === 2) !== (pass === 1)) continue;   // cells that just changed side glow
        ctx.fillText(glyph, ox + (i % W) * charW, oy + Math.floor(i / W) * charH);
      }
    }
  }
  // thin terminal frame made of characters
  ctx.fillStyle = '#333';
  if (oy >= charH) {
    ctx.fillText('+' + '-'.repeat(W) + '+', ox - charW, oy - charH);
    ctx.fillText('+' + '-'.repeat(W) + '+', ox - charW, oy + H * charH);
  }
}

function pad(t, n) { t = String(t); return t.length >= n ? t : t + ' '.repeat(n - t.length); }
function lpad(t, n) { t = String(t); return t.length >= n ? t : ' '.repeat(n - t.length) + t; }
function esc(t) { return t.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

function updateStats() {
  const sp = species();
  const list = [];
  let total = 0;
  for (let s = 1; s < MAXS; s++) {
    const o = s * SP_STRIDE;
    if (!sp[o] || !sp[o + 1]) continue;
    list.push({ s, pop: sp[o + 1], hue: sp[o + 2], b: sp[o + 3], sv: sp[o + 4], parent: sp[o + 5] });
    total += sp[o + 1];
  }
  list.sort((a, b) => b.pop - a.pop);
  const small = phone();
  const show = small ? 4 : 12;
  const barN = small ? 10 : 14;
  let html = '<span class="h">' + pad('SPECIES', 21) + pad('share', barN) + ' cells</span>\n';
  for (const e of list.slice(0, show)) {
    const n = total ? Math.round(e.pop / total * barN) : 0;
    const bar = '#'.repeat(n) + '.'.repeat(barN - n);
    const from = !small && e.parent ? '  <' + GLYPH[e.parent] : '';
    html += `<span style="color:${color(e.hue, 62)}">${esc(GLYPH[e.s] + '  ' + pad(ruleText(e.b, e.sv), 18) + bar + lpad(e.pop, 6) + from)}</span>\n`;
  }
  if (list.length > show) html += `<span class="h">+${list.length - show} more</span>`;
  $('species').innerHTML = html;
  $('status').textContent =
    `GEN ${sim.generation()}   SPECIES ${list.length}   CELLS ${total}   MUTATIONS ${sim.mutation_count()}   SEED ${seed}` +
    (paused ? '   [paused]' : '');
}

// ---------- controls ----------
function setPaused(p) {
  paused = p;
  $('play').setAttribute('aria-pressed', String(p));
  $('play').textContent = p ? '[spc] play' : '[spc] pause';
  updateStats();
}
function setSpeed(v) {
  speed = v;
  document.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('on', +b.dataset.speed === v));
}
function newWorld(s) {
  seed = s >>> 0;
  const d = pickGrid();
  sim.sim_new(seed, d.w, d.h);
  W = sim.width(); H = sim.height();
  writeSeed(seed);
  resize();
  frame();
  updateStats();
}

$('play').addEventListener('click', () => setPaused(!paused));
$('new').addEventListener('click', () => newWorld(Math.floor(Math.random() * 90000) + 1000));

// Step: pause if running, then advance exactly one generation.
function stepOnce() {
  if (!sim) return;
  if (!paused) setPaused(true);
  tickAcc = 0;
  sim.sim_step();
  frame();
  updateStats();
}
$('step').addEventListener('click', stepOnce);
document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => setSpeed(+b.dataset.speed)));

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ') { e.preventDefault(); setPaused(!paused); }
  else if (e.key === 'n' || e.key === 'N') $('new').click();
  else if (e.key === '.') { e.preventDefault(); stepOnce(); }
  else if (e.key >= '1' && e.key <= '4') setSpeed([1, 2, 4, 8][+e.key - 1]);
});

canvas.addEventListener('pointerdown', (e) => {
  if (!sim) return;
  const r = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left - ox) / charW);
  const y = Math.floor((e.clientY - r.top - oy) / charH);
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  sim.sim_drop(x, y);
  frame();
  updateStats();
});

const rulesBox = $('rules-box');
$('rules-toggle').addEventListener('click', () => {
  const closed = rulesBox.classList.toggle('closed');
  $('rules-toggle').setAttribute('aria-expanded', String(!closed));
  $('rules-toggle').textContent = closed ? 'rules +' : 'rules -';
  resize();
});

window.addEventListener('resize', () => { if (sim) { resize(); frame(); } });
window.addEventListener('hashchange', () => {
  const m = location.hash.match(/seed=(\d+)/);
  if (sim && m && (parseInt(m[1], 10) >>> 0) !== seed) newWorld(parseInt(m[1], 10));
});

// ---------- main loop ----------
const TICKS_PER_SEC = 8; // at speed [1]
let last = performance.now();

function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    tickAcc += dt * TICKS_PER_SEC * speed;
    const steps = Math.min(Math.floor(tickAcc), 8);
    tickAcc -= Math.floor(tickAcc);
    for (let i = 0; i < steps; i++) sim.sim_step();
  }
  frame();
  if (now - lastStats > 250) { updateStats(); lastStats = now; }
  requestAnimationFrame(loop);
}

(async function main() {
  if (typeof WebAssembly === 'undefined') {
    $('loading').hidden = true;
    $('fallback').hidden = false;
    return;
  }
  try {
    sim = (await loadWasm()).exports;
    MAXS = sim.species_max();
    $('rules-toggle').textContent = 'rules -';
    updateStats();          // fill the side panel before measuring the view
    newWorld(readSeed());
    $('loading').classList.add('gone');
    window.__cells = {
      gen: () => sim.generation(),
      species: () => Array.from(species()),
      size: () => [W, H, fontSize],
      paused: () => paused,
      seed: () => seed,
    };
    requestAnimationFrame(loop);
  } catch (e) {
    $('loading').textContent = 'Could not start. Please reload the page.';
    console.error(e);
  }
})();
