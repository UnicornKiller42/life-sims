// Small Society — page logic. The world itself lives in the WebAssembly module.
// The map is a grid of monospaced characters. Nothing else is drawn.

const canvas = document.getElementById('world');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

const STRIDE = 8; // x, y, hue, steal, energy, flash, heading, kin
const FAM = ['@', '%', '&', '*', '+', 'o', '$', '='];
const FOOD_CH = [' ', '.', ':', ','];
const INK = '#5cff5c';
const DIM = '#2a8a2a';
const BRIGHT = '#c8ffc8';
const FOOD_INK = '#1c5c1c';
const FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

let sim = null;
let mem = null;
let W = 220, H = 140;
let paused = false;
let speed = 2;
let seed = 1;
let tickAcc = 0;
let lastStats = 0;
let flashes = []; // brief marks: {x, y, life}

// ---------- seed in the address ----------
function readSeed() {
  const m = location.hash.match(/seed=(\d+)/);
  if (m) return parseInt(m[1], 10) >>> 0;
  return (Math.floor(Math.random() * 90000) + 1000) >>> 0;
}
function writeSeed(s) {
  try { window.history.replaceState(null, '', '#seed=' + s); } catch (e) { /* ignore */ }
}

// ---------- load the WebAssembly module ----------
async function loadWasm() {
  const url = 'society.wasm';
  const res = await fetch(url);
  if (WebAssembly.instantiateStreaming) {
    try {
      return (await WebAssembly.instantiateStreaming(Promise.resolve(res.clone()), {})).instance;
    } catch (e) { /* fall through to arrayBuffer (e.g. wrong mime type) */ }
  }
  const buf = await res.arrayBuffer();
  return (await WebAssembly.instantiate(buf, {})).instance;
}

function familyGlyph(hue) {
  const h = ((hue % 360) + 360) % 360;
  return FAM[Math.round(h / 360 * FAM.length) % FAM.length];
}

function foodGlyph(avg) {
  if (avg < 0.10) return FOOD_CH[0];
  if (avg < 0.32) return FOOD_CH[1];
  if (avg < 0.58) return FOOD_CH[2];
  return FOOD_CH[3];
}

// ---------- layout: a character grid that fits the view ----------
let dpr = 1, cw = 0, ch = 0;
let fontSize = 13, charW = 8, charH = 13;
let cols = 1, rows = 1, ox = 0, oy = 0;

function measureWidth(size) {
  ctx.font = size + 'px ' + FONT;
  return ctx.measureText('M').width;
}

function pickFont(viewW, viewH, phone) {
  const minCols = phone ? 28 : 80;
  const minRows = phone ? 22 : 48;
  const lo = phone ? 9 : 10;
  const hi = phone ? 14 : 16;
  for (let f = hi; f >= lo; f--) {
    const w = measureWidth(f);
    const h = f;
    if (w <= 0) continue;
    if (Math.floor(viewW / w) >= minCols && Math.floor(viewH / h) >= minRows) return f;
  }
  return lo;
}

function resize() {
  const view = $('view');
  const rect = view.getBoundingClientRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  cw = Math.max(1, rect.width);
  ch = Math.max(1, rect.height);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const phone = window.innerWidth <= 760;
  fontSize = pickFont(cw, ch, phone);
  charH = fontSize;
  charW = measureWidth(fontSize);
  if (charW <= 0) charW = fontSize * 0.6;

  const maxCols = Math.max(8, Math.floor(cw / charW));
  const maxRows = Math.max(8, Math.floor(ch / charH));
  const aspect = W / H;
  if (maxCols / maxRows > aspect) {
    rows = Math.min(H, maxRows);
    cols = Math.min(W, Math.max(8, Math.round(rows * aspect)));
  } else {
    cols = Math.min(W, maxCols);
    rows = Math.min(H, Math.max(8, Math.round(cols / aspect)));
  }
  ox = (cw - cols * charW) / 2;
  oy = (ch - rows * charH) / 2;
  foodTick = -1;
}
window.addEventListener('resize', resize);

// ---------- food, binned onto the character grid ----------
let foodTick = -1;
let foodRows = [];

function cacheFood() {
  const food = new Float32Array(mem.buffer, sim.food_ptr(), W * H);
  const sum = new Float32Array(cols * rows);
  const n = new Uint16Array(cols * rows);
  for (let y = 0; y < H; y++) {
    const r = Math.min(rows - 1, Math.floor(y * rows / H));
    const rowOff = r * cols;
    const srcOff = y * W;
    for (let x = 0; x < W; x++) {
      const c = Math.min(cols - 1, Math.floor(x * cols / W));
      const i = rowOff + c;
      sum[i] += food[srcOff + x];
      n[i]++;
    }
  }
  const lines = new Array(rows);
  for (let r = 0; r < rows; r++) {
    let line = '';
    const off = r * cols;
    for (let c = 0; c < cols; c++) {
      const k = off + c;
      const avg = n[k] ? sum[k] / n[k] : 0;
      line += foodGlyph(avg);
    }
    lines[r] = line;
  }
  foodRows = lines;
}

function cellOf(x, y) {
  let c = Math.floor(x / W * cols);
  let r = Math.floor(y / H * rows);
  c = ((c % cols) + cols) % cols;
  r = ((r % rows) + rows) % rows;
  return (r * cols) + c;
}

// ---------- drawing (fillText only, on the cell grid) ----------
function frame(dt) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const tick = sim ? currentTick() : 0;
  if (tick !== foodTick) { cacheFood(); foodTick = tick; }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = fontSize + 'px ' + FONT;

  // food, one row at a time
  ctx.fillStyle = FOOD_INK;
  for (let r = 0; r < rows; r++) {
    const line = foodRows[r];
    if (line) ctx.fillText(line, ox, oy + r * charH);
  }

  // people: family glyph, or ! if just robbed
  const count = sim.people_count();
  const p = new Float32Array(mem.buffer, sim.people_ptr(), count * STRIDE);
  const used = new Uint8Array(cols * rows);
  const glyphs = new Array(cols * rows);
  const tone = new Uint8Array(cols * rows); // 1 share, 2 steal, 3 bang
  for (let i = 0; i < count; i++) {
    const o = i * STRIDE;
    const iCell = cellOf(p[o], p[o + 1]);
    const bang = p[o + 5] < -0.35;
    const steal = p[o + 3] >= 0.5;
    if (used[iCell] && tone[iCell] === 3) continue;
    if (used[iCell] && !bang && !(steal && tone[iCell] === 1)) continue;
    used[iCell] = 1;
    glyphs[iCell] = bang ? '!' : familyGlyph(p[o + 2]);
    tone[iCell] = bang ? 3 : (steal ? 2 : 1);
  }
  for (const f of flashes) {
    f.life -= dt * 1.8;
    if (f.life <= 0) continue;
    const iCell = cellOf(f.x, f.y);
    used[iCell] = 1;
    glyphs[iCell] = '!';
    tone[iCell] = 3;
  }
  flashes = flashes.filter((f) => f.life > 0);

  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    const r = Math.floor(i / cols);
    const c = i - r * cols;
    ctx.fillStyle = tone[i] === 3 || tone[i] === 2 ? BRIGHT : INK;
    ctx.fillText(glyphs[i], ox + c * charW, oy + r * charH);
  }
}

function collectFlashes() {
  const n = sim.relations_count();
  if (n === 0) return;
  const r = new Float32Array(mem.buffer, sim.relations_ptr(), n * 5);
  const start = Math.max(0, n - 40);
  for (let i = start; i < n; i++) {
    const o = i * 5;
    if (r[o + 4] < 0) flashes.push({ x: r[o + 2], y: r[o + 3], life: 1 });
  }
  sim.relations_clear();
  if (flashes.length > 80) flashes.splice(0, flashes.length - 80);
}

function currentTick() {
  const s = new Float32Array(mem.buffer, sim.stats_ptr(), 13);
  return s[4];
}

// ---------- stats & sparkline ----------
const history = [];
const SPARK = ' .:-=+*#';

function sparkline(width) {
  if (history.length < 2) return '';
  const slice = history.slice(-width);
  let max = 1;
  for (const p of slice) if (p.pop > max) max = p.pop;
  let out = '';
  for (const p of slice) {
    const i = Math.min(SPARK.length - 1, Math.round(p.pop / max * (SPARK.length - 1)));
    out += SPARK[i];
  }
  return out;
}

function pad(n, w) {
  return String(Math.round(n)).padStart(w, ' ');
}

function updateStats() {
  const s = new Float32Array(mem.buffer, sim.stats_ptr(), 13);
  const pop = s[0], sharers = s[1], stealers = s[2], groups = s[3], tick = s[4];
  const winterLeft = s[12] || 0;
  const last = history[history.length - 1];
  if (!last || last.tick !== tick) {
    history.push({ tick, pop, sharers, stealers });
    if (history.length > 48) history.shift();
  }
  const day = Math.floor(tick / 10);
  const spark = sparkline(16);
  const hold = paused ? '  PAUSED' : '';
  const winterDays = Math.ceil(winterLeft / 10);
  const winterTxt = winterDays > 0 ? '  WINTER ' + pad(winterDays, 3) : '';
  $('winter').setAttribute('aria-pressed', String(winterDays > 0));
  $('status').textContent =
    'DAY ' + pad(day, 4) +
    '  POP ' + pad(pop, 4) +
    '  GROUPS ' + pad(groups, 3) +
    '  SHARE ' + pad(sharers, 4) +
    '  STEAL ' + pad(stealers, 4) +
    winterTxt +
    (spark ? '  ' + spark : '') +
    '  SEED ' + seed +
    hold;
}

// ---------- controls ----------
function setPaused(v) {
  paused = v;
  $('play').setAttribute('aria-pressed', String(v));
  $('play-txt').textContent = v ? '[spc] run' : '[spc] pause';
}

function setSpeed(v) {
  speed = v;
  document.querySelectorAll('.speed button').forEach((b) => {
    b.classList.toggle('on', parseInt(b.dataset.speed, 10) === v);
  });
}

$('play').addEventListener('click', () => setPaused(!paused));
document.querySelectorAll('.speed button').forEach((b) => {
  b.addEventListener('click', () => setSpeed(parseInt(b.dataset.speed, 10)));
});

function newWorld(s) {
  seed = s >>> 0;
  sim.sim_new(seed);
  writeSeed(seed);
  history.length = 0;
  flashes = [];
  foodTick = -1;
  updateStats();
}
$('new').addEventListener('click', () => newWorld((Math.floor(Math.random() * 90000) + 1000) >>> 0));

function startWinter() {
  sim.sim_winter();
  foodTick = -1;
  updateStats();
}
$('winter').addEventListener('click', startWinter);

window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.code === 'Space') { e.preventDefault(); setPaused(!paused); }
  if (e.key === 'n' || e.key === 'N') $('new').click();
  if (e.key === 'w' || e.key === 'W') { e.preventDefault(); startWinter(); }
  if (e.key === '1') setSpeed(1);
  if (e.key === '2') setSpeed(2);
  if (e.key === '3') setSpeed(4);
  if (e.key === '4') setSpeed(8);
});

const rulesBox = $('rules-box');
$('rules-toggle').addEventListener('click', () => {
  if (window.innerWidth > 760) return;
  const closed = rulesBox.classList.toggle('closed');
  $('rules-toggle').setAttribute('aria-expanded', String(!closed));
  $('rules-toggle').textContent = closed ? 'rules' : 'rules (hide)';
});
if (window.innerWidth <= 760) {
  rulesBox.classList.add('closed');
  $('rules-toggle').setAttribute('aria-expanded', 'false');
}

// ---------- main loop ----------
const TICKS_PER_SEC = 12; // at 1x
let last = performance.now();

function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    tickAcc += dt * TICKS_PER_SEC * speed;
    let steps = Math.floor(tickAcc);
    tickAcc -= steps;
    steps = Math.min(steps, 40);
    for (let i = 0; i < steps; i++) sim.sim_step();
    if (steps > 0) collectFlashes();
  }
  frame(dt);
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
    const inst = await loadWasm();
    sim = inst.exports;
    mem = sim.memory;
    seed = readSeed();
    sim.sim_new(seed);
    writeSeed(seed);
    const s = new Float32Array(mem.buffer, sim.stats_ptr(), 13);
    W = s[9];
    H = s[10];
    resize();
    $('loading').classList.add('gone');
    window.__society = {
      stats: () => Array.from(new Float32Array(mem.buffer, sim.stats_ptr(), 13)),
      people: () => { const n = sim.people_count(); return Array.from(new Float32Array(mem.buffer, sim.people_ptr(), n * STRIDE)); },
      grid: () => ({ cols, rows, fontSize }),
    };
    requestAnimationFrame(loop);
  } catch (e) {
    $('loading').textContent = 'Could not start the world. Please reload the page.';
    console.error(e);
  }
})();
