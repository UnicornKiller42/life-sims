// Life Sims: one page, three worlds. Each world is its own small page in a frame
// (civ in plain JavaScript, society in Rust/WebAssembly, cells in C/WebAssembly).
import { SIMS, parseHash, makeHash, shareUrl } from './shell-hash.js';

const HINT = {
  civ: ['civ: peoples settle, trade, go to war, catch plagues and fall apart. tap a town or a traveler to follow it.', '[spc] pause  [1-4] speed  [n] new world'],
  society: ['society: people eat, move, have children, share with kin and steal from strangers. [w] sends a hard winter.', '[spc] pause  [1-4] speed  [w] winter  [n] new'],
  cells: ['cells: colored species live, fight and mutate by Life-like rules. tap the grid to drop in a new species.', '[spc] pause  [.] step  [1-4] speed  [n] new'],
};
const host = document.getElementById('frames');
const frames = {};
const seeds = {};
let current = null;
let copyTimer = 0;

function readHash() {
  return parseHash(location.hash);
}

function writeHash() {
  const h = makeHash(current, seeds[current]);
  if (location.hash !== h) {
    try { history.replaceState(null, '', h); } catch (e) { /* ignore */ }
  }
}

function seedOf(win) {
  try {
    const m = /seed=(\d+)/.exec(win.location.hash);
    return m ? m[1] : null;
  } catch (e) { return null; }
}

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '[' || e.key === ']') {
    e.preventDefault();
    const i = SIMS.indexOf(current);
    show(SIMS[(i + (e.key === ']' ? 1 : SIMS.length - 1)) % SIMS.length]);
    return true;
  }
  return false;
}

function focusFrame() {
  const f = frames[current];
  if (f) { try { f.contentWindow.focus(); } catch (e) { /* ignore */ } }
}

function make(sim) {
  const f = document.createElement('iframe');
  f.title = sim;
  f.src = sim + '/' + (seeds[sim] ? '#seed=' + seeds[sim] : '');
  f.addEventListener('load', () => {
    const w = f.contentWindow;
    w.addEventListener('keydown', onKey);
    if (sim === current) focusFrame();
  });
  host.appendChild(f);
  frames[sim] = f;
  return f;
}

// A world you are not looking at waits for you: pause it on the way out, and
// let it run again when you come back (only if it was running before).
const heldByUs = {};
function playButton(s) {
  try { return frames[s].contentWindow.document.getElementById('play'); } catch (e) { return null; }
}
function hold(s) {
  const b = playButton(s);
  if (b && b.getAttribute('aria-pressed') !== 'true') { b.click(); heldByUs[s] = true; }
}
function release(s) {
  const b = playButton(s);
  if (b && heldByUs[s] && b.getAttribute('aria-pressed') === 'true') b.click();
  heldByUs[s] = false;
}

function show(sim) {
  if (SIMS.indexOf(sim) < 0) sim = 'civ';
  current = sim;
  if (!frames[sim]) make(sim);
  for (const s of SIMS) {
    if (!frames[s]) continue;
    if (s === sim) release(s); else if (!frames[s].hidden) hold(s);
    frames[s].hidden = s !== sim;
  }
  for (const b of document.querySelectorAll('.switch button')) {
    b.setAttribute('aria-current', String(b.dataset.sim === sim));
  }
  const hint = document.getElementById('hint');
  hint.textContent = HINT[sim][0];
  const k = document.createElement('span');
  k.className = 'keys';
  k.textContent = '  ' + HINT[sim][1];
  hint.appendChild(k);
  writeHash();
  focusFrame();
}

async function copyLink() {
  writeHash();
  const url = shareUrl(location.href, current, seeds[current]);
  let ok = false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch (e) { ok = false; }
  }
  if (!ok) {
    try {
      const helper = document.createElement('textarea');
      helper.value = url;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      ok = document.execCommand('copy');
      helper.remove();
    } catch (e) { ok = false; }
  }
  const btn = document.getElementById('copy-link');
  const status = document.getElementById('copy-status');
  if (!btn || !status) return;
  if (ok) {
    btn.textContent = 'copied';
    status.textContent = '';
    status.hidden = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      btn.textContent = 'copy link';
    }, 2000);
  } else {
    btn.textContent = 'copy link';
    status.hidden = false;
    status.textContent = url;
  }
  focusFrame();
}

for (const b of document.querySelectorAll('.switch button')) {
  b.addEventListener('click', () => show(b.dataset.sim));
}

const copyBtn = document.getElementById('copy-link');
if (copyBtn) copyBtn.addEventListener('click', () => { copyLink(); });

// Keys pressed while the frame is not focused still reach the visible world.
window.addEventListener('keydown', (e) => {
  if (onKey(e)) return;
  const f = frames[current];
  if (!f || (e.target instanceof HTMLButtonElement && (e.key === ' ' || e.key === 'Enter'))) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ') e.preventDefault();
  try {
    f.contentWindow.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, bubbles: true, cancelable: true }));
  } catch (err) { /* ignore */ }
});

window.addEventListener('hashchange', () => {
  const h = readHash();
  const sim = SIMS.indexOf(h.sim) >= 0 ? h.sim : current;
  if (h.seed && /^\d+$/.test(h.seed) && h.seed !== seeds[sim]) {
    seeds[sim] = h.seed;
    if (frames[sim]) frames[sim].contentWindow.location.hash = '#seed=' + h.seed;
  }
  if (sim !== current) show(sim);
});

// Keep the address in step with the world on screen, so a link opens the same one.
setInterval(() => {
  for (const s of SIMS) {
    const f = frames[s];
    const sd = f && seedOf(f.contentWindow);
    if (sd) seeds[s] = sd;
  }
  if (current) writeHash();
}, 500);

const start = readHash();
if (start.seed && /^\d+$/.test(start.seed)) seeds[SIMS.indexOf(start.sim) >= 0 ? start.sim : 'civ'] = start.seed;
show(start.sim);
window.__sims = { current: () => current, frame: (s) => frames[s || current], show, shareUrl: () => shareUrl(location.href, current, seeds[current]) };
