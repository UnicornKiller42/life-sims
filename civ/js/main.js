// Tiny World: page logic. The world itself lives in sim.js and world.js.
// The map is a grid of monospaced characters drawn onto a canvas. Nothing else is drawn.
import { Sim, TICKS_PER_YEAR, TIERS } from './sim.js';
import { W, H, WATER, PLAINS, FOREST, MOUNTAIN } from './world.js';

const $ = (id) => document.getElementById(id);
const canvas = $('map');
const ctx = canvas.getContext('2d');
const FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

const MARK = {
  found: '+', tier: '^', tech: '*', trade: '$', war: 'x', plague: '%',
  famine: '-', drought: '~', revolt: '!', merge: '=', collapse: '#',
};
const BIG = new Set(['war', 'plague', 'revolt', 'collapse', 'tech']);
const ROLE_LABEL = ['A resident', 'A trader', 'A soldier', 'A settler', 'Heading home'];
const ROLE_GLYPH = [',', '$', 'x', '>', ','];
const TIER_GLYPH = ['o', 'O', '#', '@'];
const SPEEDS = [1, 4, 16, 64];
const phone = () => window.innerWidth <= 900;

let sim = null;
let playing = true;
let speed = 4;
let acc = 0;
let lastYear = -1;
let logIdx = 0;
let lastUi = 0;
let focus = null;       // { k: 's', id } or { k: 'p', uid, ... }
let hover = null;
let pings = [];
let effects = [];

// ---------- seed in the address ----------
function seedFromHash() {
  const m = /seed=(\d+)/.exec(location.hash);
  return m ? Number(m[1]) >>> 0 : null;
}
function writeSeed(s) {
  try { history.replaceState(null, '', `#seed=${s}`); } catch (e) { /* ignore */ }
}

// ---------- colors ----------
function hex(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
function mix(c, k) {
  const [r, g, b] = hex(c);
  return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`;
}
const TERRAIN_INK = { [WATER]: '#1e4a73', [PLAINS]: '#59633c', [FOREST]: '#2f6e37', [MOUNTAIN]: '#857c6c' };
const TERRAIN_GLYPH = { [WATER]: '~', [PLAINS]: '.', [FOREST]: '"', [MOUNTAIN]: '^' };

// ---------- the character grid ----------
let dpr = 1, cw = 0, ch = 0, fontSize = 12, charW = 7, charH = 12, ox = 0, oy = 0;
let cols = 80, rows = 40;
let cellType = null, cellSnow = null, cellTile = null, cellOwner = null;

function measure(size) { ctx.font = size + 'px ' + FONT; return ctx.measureText('M').width || size * 0.6; }

function resize() {
  const view = $('view');
  // on a phone the page scrolls, so the map gets a share of the screen height
  view.style.height = phone() ? Math.round(window.innerHeight * 0.62) + 'px' : '';
  const r = view.getBoundingClientRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  cw = Math.max(1, r.width); ch = Math.max(1, r.height);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  fontSize = phone() ? 9 : 12;
  charW = measure(fontSize);
  charH = fontSize;
  cols = Math.max(20, Math.min(W, Math.floor(cw / charW)));
  // keep the world's shape, a little taller on phones where height is cheap
  const want = Math.round((cols * charW) / (W / H) / charH * (phone() ? 1.8 : 1));
  rows = Math.max(12, Math.min(H, Math.floor(ch / charH), want));
  if (rows < want && !phone()) cols = Math.max(20, Math.min(cols, Math.round((rows * charH * (W / H)) / charW)));
  if (phone()) {
    ch = rows * charH;
    view.style.height = ch + 'px';
    canvas.height = Math.round(ch * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  ox = Math.floor((cw - charW * cols) / 2);
  oy = Math.floor((ch - charH * rows) / 2);
  buildCells();
}

// Which world tiles a grid cell covers, and what it looks like.
function buildCells() {
  if (!sim) return;
  const { type, elev, mtn } = sim.world;
  const n = cols * rows;
  cellType = new Uint8Array(n); cellSnow = new Uint8Array(n); cellTile = new Int32Array(n);
  cellOwner = new Int16Array(n).fill(-1);
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * H) / rows), y1 = Math.max(y0 + 1, Math.floor(((r + 1) * H) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * W) / cols), x1 = Math.max(x0 + 1, Math.floor(((c + 1) * W) / cols));
      const cnt = [0, 0, 0, 0];
      let hi = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const t = y * W + x;
        cnt[type[t]]++;
        if (elev[t] > hi) hi = elev[t];
      }
      const total = (y1 - y0) * (x1 - x0);
      let best = WATER;
      if (cnt[WATER] * 2 < total) {
        best = PLAINS;
        for (const t of [FOREST, MOUNTAIN]) if (cnt[t] > cnt[best]) best = t;
      }
      const i = r * cols + c;
      cellType[i] = best;
      cellSnow[i] = best === MOUNTAIN && hi >= mtn + 0.09 ? 1 : 0;
      cellTile[i] = (((y0 + y1) >> 1) * W) + ((x0 + x1) >> 1);
    }
  }
  updateOwners();
}

function updateOwners() {
  if (!cellTile) return;
  for (let i = 0; i < cellTile.length; i++) {
    const o = sim.owner[cellTile[i]];
    cellOwner[i] = o >= 0 && sim.settlements[o] ? sim.settlements[o].faction : -1;
  }
}

const toCol = (x) => Math.max(0, Math.min(cols - 1, Math.floor((x / W) * cols)));
const toRow = (y) => Math.max(0, Math.min(rows - 1, Math.floor((y / H) * rows)));

// ---------- drawing ----------
let glyph = [], ink = [];

function put(c, r, g, color) {
  if (c < 0 || r < 0 || c >= cols || r >= rows) return;
  const i = r * cols + c;
  glyph[i] = g; ink[i] = color;
}

function draw(now) {
  const n = cols * rows;
  if (glyph.length !== n) { glyph = new Array(n); ink = new Array(n); }
  const fac = sim.factions;
  const dim = fac.map((f) => mix(f.color, 0.42));
  const strong = new Uint8Array(n);
  const winter = Math.max(0, Math.cos(sim.yearFrac * Math.PI * 2)) > 0.8;

  // land, water and who owns it
  for (let i = 0; i < n; i++) {
    const t = cellType[i];
    glyph[i] = cellSnow[i] ? '^' : TERRAIN_GLYPH[t];
    let color = cellSnow[i] ? '#d8d8d8' : TERRAIN_INK[t];
    if (t !== WATER && cellOwner[i] >= 0 && fac[cellOwner[i]]) color = dim[cellOwner[i]];
    else if (winter && t === PLAINS) color = '#7c8590';
    ink[i] = color;
  }
  // droughts dry the land brown
  for (const dr of sim.droughts) {
    const c0 = toCol(dr.x - dr.r), c1 = toCol(dr.x + dr.r), r0 = toRow(dr.y - dr.r), r1 = toRow(dr.y + dr.r);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const x = ((c + 0.5) * W) / cols, y = ((r + 0.5) * H) / rows;
      const i = r * cols + c;
      if (cellType[i] !== WATER && Math.hypot(x - dr.x, y - dr.y) < dr.r) { ink[i] = '#8f6a2c'; if (glyph[i] === '"') glyph[i] = ','; }
    }
  }
  // trade roads
  for (const rt of sim.routes) {
    const t = rt.path.t;
    for (let k = 0; k < t.length; k++) {
      const c = toCol((t[k] % W) + 0.5), r = toRow(((t[k] / W) | 0) + 0.5);
      if (cellType[r * cols + c] !== WATER) put(c, r, ':', '#d8c48a');
    }
  }
  // ruins
  for (const s of sim.settlements) if (!s.alive) put(toCol(s.x), toRow(s.y), '_', '#777777');
  // people out and about (folk near home are hidden under their settlement)
  const { px, py, home, role } = sim;
  for (let i = 0; i < sim.n; i++) {
    if (sim.dead[i]) continue;
    const s = sim.settlements[home[i]];
    const ro = role[i];
    if (ro === 0 && Math.abs(px[i] - s.x) < 1.6 && Math.abs(py[i] - s.y) < 1.6) continue;
    const f = fac[s.faction];
    put(toCol(px[i]), toRow(py[i]), ROLE_GLYPH[ro], ro === 0 || ro === 4 ? dim[s.faction] : f.color);
  }
  // settlements and the names of towns and cities
  const labels = [];
  for (const s of sim.settlements) {
    if (!s.alive) continue;
    const c = toCol(s.x), r = toRow(s.y);
    put(c, r, TIER_GLYPH[s.tier], fac[s.faction].color);
    strong[r * cols + c] = 1;
    const shown = s.tier >= 2 || s === hover || (focus && focus.k === 's' && focus.id === s.id);
    if (shown) labels.push({ s, c, r });
  }
  const taken = new Set();
  labels.sort((a, b) => b.s.tier - a.s.tier);
  for (const { s, c, r } of labels) {
    const name = s.name;
    const row = r > 0 ? r - 1 : r + 1;
    let c0 = Math.max(0, Math.min(cols - name.length, c - (name.length >> 1)));
    let clash = false;
    for (let k = -1; k <= name.length; k++) if (taken.has(row * cols + c0 + k)) clash = true;
    if (clash && !(s === hover || (focus && focus.id === s.id && focus.k === 's'))) continue;
    for (let k = 0; k < name.length; k++) { put(c0 + k, row, name[k], s.tier >= 3 ? '#ffe9a8' : '#ffffff'); taken.add(row * cols + c0 + k); strong[row * cols + c0 + k] = 1; }
  }
  // what just happened
  for (const e of sim.fx) {
    if (effects.length < 160) effects.push({ ...e, t0: now, life: { fight: 0.5, fire: 3, found: 1.2, plague: 1.5, capture: 1.4 }[e.k] || 1 });
  }
  sim.fx.length = 0;
  effects = effects.filter((e) => now - e.t0 < e.life);
  for (const e of effects) {
    const c = toCol(e.x), r = toRow(e.y);
    const blink = Math.floor(now * 8) % 2 === 0;
    if (e.k === 'fight') put(c, r, '*', '#ff5a3c');
    else if (e.k === 'fire') put(c, r - (blink ? 0 : 1) + (r === 0 ? 1 : 0), blink ? '&' : '*', '#ff8a2a');
    else if (e.k === 'found') put(c, r, '+', '#b8ff96');
    else if (e.k === 'plague') put(c, r, '%', '#c88cff');
    else if (e.k === 'capture') put(c, r, '!', fac[e.f] ? fac[e.f].color : '#ffffff');
  }
  // brackets around a pinged or followed spot
  pings = pings.filter((p) => now - p.t0 < 2.4);
  for (const p of pings) {
    if (Math.floor((now - p.t0) * 4) % 2) continue;
    const c = toCol(p.x), r = toRow(p.y);
    put(c - 1, r, '[', '#ffffff'); put(c + 1, r, ']', '#ffffff');
  }
  const fp = focusPos();
  if (fp && Math.floor(now * 2.5) % 3) {
    const c = toCol(fp.x), r = toRow(fp.y);
    put(c - 1, r, '[', fp.gone ? '#888888' : '#ffffff'); put(c + 1, r, ']', fp.gone ? '#888888' : '#ffffff');
  }

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);
  ctx.font = fontSize + 'px ' + FONT;
  ctx.textBaseline = 'top';
  for (let pass = 0; pass < 2; pass++) {
    // settlements and names go on top in bold, on a black cell so they stand out
    if (pass) ctx.font = 'bold ' + fontSize + 'px ' + FONT;
    let last = '';
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (strong[i] !== pass || glyph[i] === ' ') continue;
        if (pass) { ctx.fillStyle = '#000'; ctx.fillRect(ox + c * charW, oy + r * charH, charW, charH); last = ''; }
        if (ink[i] !== last) { ctx.fillStyle = ink[i]; last = ink[i]; }
        ctx.fillText(glyph[i], ox + c * charW, oy + r * charH);
      }
    }
  }
}

function focusPos() {
  if (!focus) return null;
  if (focus.k === 's') {
    const s = sim.settlements[focus.id];
    return s ? { x: s.x, y: s.y, gone: !s.alive } : null;
  }
  const i = sim.personByUid(focus.uid);
  if (i >= 0) { focus.x = sim.px[i]; focus.y = sim.py[i]; return { x: focus.x, y: focus.y, gone: false }; }
  return focus.x != null ? { x: focus.x, y: focus.y, gone: true } : null;
}

// ---------- side panel ----------
const pad = (s, n) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));
const lpad = (s, n) => (s.length >= n ? s : ' '.repeat(n - s.length) + s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (v) => v.toLocaleString('en-US');

function season() {
  const f = sim.yearFrac;
  return ['WINTER', 'SPRING', 'SUMMER', 'AUTUMN'][Math.floor(((f + 0.125) % 1) * 4)];
}

function updateLive() {
  const t = sim.totals();
  $('stats').textContent =
    `YEAR ${lpad(String(sim.year), 5)}   ${season()}\n` +
    `PEOPLE ${lpad(num(t.pop), 7)}   SETTLEMENTS ${t.towns}   WARS ${t.wars}`;
  const alive = sim.factions.filter((f) => f.alive).sort((a, b) => b.pop - a.pop);
  const max = Math.max(1, ...alive.map((f) => f.pop));
  $('peoples').innerHTML = '<span class="h">PEOPLES</span>\n' + (alive.map((f) => {
    const bar = '#'.repeat(Math.max(1, Math.round((f.pop / max) * 14)));
    return `<span style="color:${f.color}">${pad(bar, 14)}</span> ${esc(pad('The ' + f.name, 18))} ${lpad(num(f.pop), 6)}`;
  }).join('\n') || 'nobody is left');
  $('status').textContent =
    `YEAR ${sim.year}   PEOPLE ${num(t.pop)}   SETTLEMENTS ${t.towns}   WARS ${t.wars}   SEED ${sim.seed}` +
    (playing ? '' : '   PAUSED');
}

function drawChart() {
  const hist = sim.history;
  const CW = phone() ? 34 : 44, CH = 6;
  let out = '<span class="h">PEOPLE OVER TIME</span>\n';
  if (hist.length < 2) { $('chart').innerHTML = out + ('\n'.repeat(CH - 1)); return; }
  let max = 60;
  for (const row of hist) { let s = 0; for (const v of row) s += v; if (s > max) max = s; }
  const nf = sim.factions.length;
  const colsIdx = [];
  for (let c = 0; c < CW; c++) colsIdx.push(Math.min(hist.length - 1, Math.floor((c / (CW - 1)) * (hist.length - 1))));
  for (let r = CH - 1; r >= 0; r--) {
    const level = ((r + 0.5) / CH) * max;
    let line = '', cur = null;
    for (let c = 0; c < CW; c++) {
      const row = hist[colsIdx[c]];
      let acc2 = 0, who = -1;
      for (let f = 0; f < nf; f++) { acc2 += row[f] || 0; if (acc2 >= level) { who = f; break; } }
      const color = who >= 0 ? sim.factions[who].color : null;
      if (color !== cur) { if (cur) line += '</span>'; if (color) line += `<span style="color:${color}">`; cur = color; }
      line += who >= 0 ? '#' : ' ';
    }
    if (cur) line += '</span>';
    out += line + (r ? '\n' : '');
  }
  $('chart').innerHTML = out;
}

function rowHtml(e) {
  const color = e.f >= 0 && sim.factions[e.f] ? sim.factions[e.f].color : '#777777';
  return `<span class="yr">${esc(lpad('Y' + e.year, 6))}</span>  <span style="color:${color}">${esc(MARK[e.kind] || '-')}</span> ${esc(e.text)}`;
}

function pumpLog() {
  const list = $('chronicle');
  let fresh = sim.log.slice(logIdx);
  logIdx = sim.log.length;
  if (fresh.length > 30) fresh = fresh.slice(-30);
  for (const e of fresh) {
    const el = document.createElement('span');
    el.className = 'row' + (BIG.has(e.kind) ? ' big' : '');
    el.innerHTML = rowHtml(e);
    if (e.x !== undefined) el.addEventListener('click', () => ping(e.x, e.y));
    list.insertBefore(el, list.firstChild);
  }
  while (list.children.length > 120) list.removeChild(list.lastChild);
  if (fresh.length && focus) fillFollow();
}

function ping(x, y) { pings.push({ x, y, t0: performance.now() / 1000 }); }

// ---------- follow a settlement or traveler ----------
function clearFocus() { focus = null; $('follow').hidden = true; }
function setFocus(fo) { focus = fo; fillFollow(); }

function fillFollow() {
  const fo = focus;
  if (!fo) { $('follow').hidden = true; return; }
  let title = '', meta = '', sub = '', color = '#777777', events = [];
  if (fo.k === 's') {
    const s = sim.settlements[fo.id];
    if (!s) { clearFocus(); return; }
    const f = sim.factions[s.faction];
    color = f.color;
    title = s.name;
    const age = sim.year - s.born;
    const years = age === 1 ? '1 year old' : `${age} years old`;
    if (!s.alive) {
      meta = `gone, once the ${f.name}`;
      sub = s.born === sim.year ? 'founded and lost this year' : `founded in year ${s.born}`;
    } else {
      meta = `${TIERS[s.tier].name}, ${num(s.pop)} people, the ${f.name}`;
      sub = age <= 0 ? 'founded this year' : `founded in year ${s.born}, ${years}`;
    }
    events = sim.log.filter((e) => e.text.includes(s.name) || (e.x !== undefined && Math.hypot(e.x - s.x, e.y - s.y) < 1.2));
  } else {
    const i = sim.personByUid(fo.uid);
    if (i < 0) {
      title = fo.label || 'A traveler';
      color = fo.color || color;
      meta = fo.people ? `gone, once of the ${fo.people}` : 'gone from the world';
      events = fo.f >= 0 ? sim.log.filter((e) => e.f === fo.f) : [];
    } else {
      const f = sim.factions[sim.factionOf(i)];
      const home = sim.settlements[sim.home[i]];
      const role = sim.role[i];
      const age = sim.age[i];
      color = f.color;
      title = ROLE_LABEL[role] || 'A traveler';
      meta = `the ${f.name}, ${age === 1 ? '1 year old' : age + ' years old'}`;
      if (role === 4) sub = `to ${home.name}`;
      else if (role !== 0 && sim.tgt[i] >= 0 && sim.settlements[sim.tgt[i]]) {
        const dest = sim.settlements[sim.tgt[i]];
        sub = dest.id === home.id ? `from ${home.name}` : `from ${home.name}, bound for ${dest.name}`;
      } else sub = `from ${home.name}`;
      events = sim.log.filter((e) => e.f === f.id);
      fo.label = title; fo.color = color; fo.people = f.name; fo.f = f.id;
    }
  }
  const rows2 = events.slice(-6).reverse();
  const el = $('follow');
  el.innerHTML =
    `<span class="h">FOLLOWING</span>  <button type="button" id="followClose" aria-label="Stop following">[esc] stop</button>\n` +
    `<span style="color:${color}">#</span> <b>${esc(title)}</b>\n${esc(meta)}` + (sub ? `\n${esc(sub)}` : '') + '\n\n' +
    (rows2.length ? rows2.map((e) => `${esc(lpad('Y' + e.year, 6))} ${esc(MARK[e.kind] || '-')} ${esc(e.text)}`).join('\n') : 'Nothing in the chronicle yet.');
  el.hidden = false;
}
$('follow').addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('#followClose')) { e.stopPropagation(); clearFocus(); }
});

function worldFromEvent(ev) {
  const r = canvas.getBoundingClientRect();
  const c = (ev.clientX - r.left - ox) / charW, rr = (ev.clientY - r.top - oy) / charH;
  return { x: (c / cols) * W, y: (rr / rows) * H, inside: c >= 0 && rr >= 0 && c < cols && rr < rows };
}

canvas.addEventListener('click', (ev) => {
  const { x, y, inside } = worldFromEvent(ev);
  if (!inside) return;
  const cellW = W / cols, cellH = H / rows;
  const settleR = Math.max(2.6, 1.6 * Math.max(cellW, cellH));
  const travelR = Math.max(1.4, 1.1 * Math.max(cellW, cellH));
  const i = sim.travelerAt(x, y, travelR);
  const s = sim.nearestSettlement(x, y, () => true, settleR);
  if (i >= 0) {
    const pd = Math.hypot(sim.px[i] - x, sim.py[i] - y);
    const sd = s ? Math.hypot(s.x - x, s.y - y) : 99;
    if (!s || pd < sd * 0.75) { setFocus({ k: 'p', uid: sim.uid[i] }); ping(sim.px[i], sim.py[i]); return; }
  }
  if (s) { setFocus({ k: 's', id: s.id }); ping(s.x, s.y); return; }
  clearFocus();
});

canvas.addEventListener('mousemove', (ev) => {
  const { x, y, inside } = worldFromEvent(ev);
  const s = inside ? sim.nearestSettlement(x, y, () => true, Math.max(2.6, 1.2 * (W / cols))) : null;
  hover = s;
  $('hover').textContent = s
    ? `${s.name}: ${TIERS[s.tier].name}, ${num(s.pop)} people, the ${sim.factions[s.faction].name}. click to follow`
    : ' ';
});
canvas.addEventListener('mouseleave', () => { hover = null; $('hover').textContent = ' '; });

// ---------- controls ----------
function setPlaying(p) {
  playing = p;
  const b = $('play');
  b.textContent = p ? '[spc] pause' : '[spc] play';
  b.setAttribute('aria-pressed', String(!p));
  updateLive();
}

function setSpeed(s) {
  speed = s;
  for (const b of document.querySelectorAll('.speed button')) b.classList.toggle('on', Number(b.dataset.speed) === s);
}

function start(seed) {
  sim = new Sim(seed);
  acc = 0; lastYear = -1; logIdx = 0; focus = null; hover = null; pings = []; effects = [];
  $('chronicle').innerHTML = '';
  $('overlay').hidden = true;
  $('follow').hidden = true;
  writeSeed(sim.seed);
  buildCells();
  setPlaying(true);
  updateYearly();
  pumpLog();
}

function newWorld() { start(1 + Math.floor(Math.random() * 999999)); }

function updateYearly() {
  updateOwners();
  drawChart();
  lastYear = sim.year;
}

for (const b of document.querySelectorAll('button')) {
  b.addEventListener('click', (e) => { if (e.detail > 0) b.blur(); });
}
$('play').addEventListener('click', () => { if (!sim.ended) setPlaying(!playing); });
$('new').addEventListener('click', newWorld);
$('overlayNew').addEventListener('click', newWorld);
for (const b of document.querySelectorAll('.speed button')) b.addEventListener('click', () => setSpeed(Number(b.dataset.speed)));

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof HTMLButtonElement && e.code === 'Space') return;
  if (e.code === 'Space') { e.preventDefault(); if (!sim.ended) setPlaying(!playing); }
  else if (e.key === 'n' || e.key === 'N') newWorld();
  else if (e.key >= '1' && e.key <= '4') setSpeed(SPEEDS[+e.key - 1]);
  else if (e.key === 'Escape' && focus) clearFocus();
});
window.addEventListener('hashchange', () => {
  const s = seedFromHash();
  if (s !== null && (!sim || s !== sim.seed)) start(s);
});
window.addEventListener('resize', () => { resize(); if (sim) drawChart(); });

// ---------- main loop ----------
let last = performance.now();
let lastDraw = 0;
function frame(t) {
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  if (playing && !sim.ended) {
    acc += dt * speed * TICKS_PER_YEAR;
    let steps = Math.floor(acc);
    acc -= steps;
    const t0 = performance.now();
    while (steps > 0) {
      sim.step();
      steps--;
      if ((steps & 7) === 0 && performance.now() - t0 > 11) break;
    }
    if (sim.year !== lastYear) updateYearly();
    pumpLog();
    if (sim.ended) { setPlaying(false); $('overlay').hidden = false; }
  }
  if (t - lastUi > 250) { lastUi = t; updateLive(); if (focus) fillFollow(); }
  if (t - lastDraw > 60) { lastDraw = t; draw(t / 1000); }
  requestAnimationFrame(frame);
}

let first = seedFromHash();
if (first === null) first = 1 + Math.floor(Math.random() * 999999);
start(first);
resize();
setSpeed(4);
window.__civ = {
  year: () => sim.year,
  pop: () => sim.totals().pop,
  chronicle: () => $('chronicle').children.length,
  playing: () => playing,
  seed: () => sim.seed,
  grid: () => [cols, rows, fontSize],
  following: () => (focus ? $('follow').textContent : null),
  sim: () => sim,
};
requestAnimationFrame(frame);
