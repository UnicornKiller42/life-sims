import { makeRng } from './rng.js';
import { W, H, WATER, PLAINS, FOREST, MOUNTAIN, generateWorld, pickStartSites } from './world.js';
import { makeNamer, makePeopleNamer } from './names.js';

export const TICKS_PER_YEAR = 24;
export const MAX_PEOPLE = 4500;
export const TIERS = [
  { name: 'camp', min: 0, r: 4 },
  { name: 'village', min: 15, r: 5 },
  { name: 'town', min: 45, r: 7 },
  { name: 'city', min: 100, r: 9 },
];
export const PALETTE = ['#ff4d4d', '#ffb21f', '#b863ff', '#2fd0ff', '#ff6fb5', '#f4f4f4', '#ff8a3d', '#d6ff4a'];
export const ROLE = { RESIDENT: 0, TRADER: 1, SOLDIER: 2, SETTLER: 3, RETURNING: 4 };

const TECHS = {
  irrigation: { at: 45, text: 'learned to irrigate their fields. Harvests grew.' },
  bronze: { at: 90, text: 'learned to forge bronze weapons.' },
  roads: { at: 130, text: 'built long roads. Trade now reaches farther.' },
  walls: { at: 190, text: 'raised stone walls around their towns.' },
  writing: { at: 280, text: 'invented writing. Their stores and farms run smarter.' },
};
const LOG_LIMITS = { found: 3, trade: 1, tier: 3, plague: 2, famine: 2, merge: 3 };
const WAR_REASONS = ['over fertile farmland', 'after a border dispute', 'after a raid on a caravan',
  'over a stolen harvest', 'over a hunting ground', 'after an insult at a market'];
const TILE_COST = [99, 1, 1.35, 4];
const warKey = (a, b) => (a < b ? a * 64 + b : b * 64 + a);

export class Sim {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.world = generateWorld(this.seed);
    this.rng = makeRng(this.seed ^ 0x9e3779b9);
    this.nameSettlement = makeNamer(this.rng);
    this.namePeople = makePeopleNamer(this.rng);

    const cap = MAX_PEOPLE + 600;
    this.cap = cap;
    this.n = 0;
    this.deadCount = 0;
    this.px = new Float32Array(cap); this.py = new Float32Array(cap);
    this.ox = new Float32Array(cap); this.oy = new Float32Array(cap);
    this.tx = new Float32Array(cap); this.ty = new Float32Array(cap);
    this.jx = new Float32Array(cap); this.jy = new Float32Array(cap);
    this.home = new Int16Array(cap); this.tgt = new Int16Array(cap);
    this.wait = new Int16Array(cap); this.pi = new Int32Array(cap);
    this.role = new Uint8Array(cap); this.leg = new Uint8Array(cap);
    this.age = new Uint8Array(cap); this.dead = new Uint8Array(cap);
    this.uid = new Int32Array(cap); this.nextUid = 1;
    this.path = new Array(cap).fill(null);
    this._soa = [this.px, this.py, this.ox, this.oy, this.tx, this.ty, this.jx, this.jy, this.home,
      this.tgt, this.wait, this.pi, this.role, this.leg, this.age, this.dead, this.uid];

    this.settlements = [];
    this.factions = [];
    this.routes = [];
    this.wars = new Map();
    this.peaceUntil = new Map();
    this.droughts = [];
    this.year = 0;
    this.tick = 0;
    this.log = [];
    this.fx = [];
    this.history = [];
    this.ended = false;
    this.owner = new Int16Array(W * H).fill(-1);
    this._score = new Float32Array(W * H);
    this._ksum = [];
    this.territoryVersion = 0;

    this._pathCache = new Map();
    this._g = new Float32Array(W * H);
    this._parent = new Int32Array(W * H);
    this._stamp = new Int32Array(W * H);
    this._gen = 0;
    this._yc = {};
    this._sup = {};
    this.byHome = [];

    this.setup();
  }

  // ---------- setup ----------
  setup() {
    const sites = pickStartSites(this.world, this.rng, 4);
    for (const tile of sites) {
      const f = this.newFaction();
      const s = this.foundSettlement(tile, f.id);
      for (let k = 0; k < 14; k++) {
        this.addPerson(s.x + this.rng.range(-1.2, 1.2), s.y + this.rng.range(-1.2, 1.2), s.id, 16 + this.rng.int(22));
      }
      this.say('found', `The ${f.name} set up camp at ${s.name}.`, { f: f.id, x: s.x, y: s.y, force: true });
    }
    this.computeTerritory();
    this.countPops();
    this.record();
  }

  newFaction() {
    const used = new Set(this.factions.filter((f) => f.alive).map((f) => f.color));
    const color = PALETTE.find((c) => !used.has(c));
    if (!color) return null;
    const f = {
      id: this.factions.length, name: this.namePeople(), color, alive: true,
      techs: new Set(), temper: 0.5 + this.rng.next() * 1.2, pop: 0, towns: 0,
    };
    this.factions.push(f);
    return f;
  }

  foundSettlement(tile, factionId) {
    const x = tile % W, y = (tile / W) | 0;
    const t = this.world.type;
    let coastal = false;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = x + ox, ny = y + oy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H && t[ny * W + nx] === WATER) coastal = true;
      }
    }
    const s = {
      id: this.settlements.length, name: this.nameSettlement(coastal), x: x + 0.5, y: y + 0.5, tile,
      faction: factionId, pop: 0, tier: 0, maxTier: 0, alive: true, born: this.year, K: 20, routes: 0, starved: 0,
    };
    this.settlements.push(s);
    return s;
  }

  addPerson(x, y, home, age) {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    this.px[i] = this.ox[i] = this.tx[i] = x;
    this.py[i] = this.oy[i] = this.ty[i] = y;
    this.home[i] = home; this.role[i] = 0; this.leg[i] = 0; this.age[i] = age;
    this.dead[i] = 0; this.tgt[i] = -1; this.wait[i] = this.rng.int(30); this.pi[i] = 0;
    this.uid[i] = this.nextUid++;
    this.path[i] = null; this.jx[i] = this.jy[i] = 0;
    return i;
  }

  // ---------- helpers ----------
  tileAt(x, y) { return (y | 0) * W + (x | 0); }
  isLand(x, y) {
    return x >= 0 && y >= 0 && x < W && y < H && this.world.type[(y | 0) * W + (x | 0)] !== WATER;
  }
  factionOf(i) { return this.settlements[this.home[i]].faction; }
  atWar(a, b) { return a !== b && this.wars.has(warKey(a, b)); }
  hasTech(f, t) { return this.factions[f].techs.has(t) ? 1 : 0; }
  killPerson(i) { if (!this.dead[i]) { this.dead[i] = 1; this.deadCount++; } }

  nearestSettlement(x, y, pred, maxD = 1e9) {
    let best = null, bd = maxD;
    for (const s of this.settlements) {
      if (!s.alive || !pred(s)) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  say(kind, text, o = {}) {
    const limit = LOG_LIMITS[kind] ?? 99;
    const c = (this._yc[kind] = (this._yc[kind] || 0) + 1);
    if (c > limit && !o.force) { this._sup[kind] = (this._sup[kind] || 0) + 1; return; }
    this.log.push({ year: this.year, kind, text, f: o.f ?? -1, x: o.x, y: o.y });
  }

  // ---------- pathfinding (A*) ----------
  findPath(from, to) {
    const key = from * 16384 + to;
    const hit = this._pathCache.get(key);
    if (hit !== undefined) return hit;
    const w = this.world;
    if (w.comp[from] !== w.comp[to]) return null;
    if (this._pathCache.size > 4000) this._pathCache.clear();
    const gen = ++this._gen;
    const g = this._g, parent = this._parent, stamp = this._stamp;
    const hf = [], hi = [];
    const push = (f, i) => {
      let k = hf.length; hf.push(f); hi.push(i);
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (hf[p] <= f) break;
        hf[k] = hf[p]; hi[k] = hi[p]; k = p;
      }
      hf[k] = f; hi[k] = i;
    };
    const pop = () => {
      const top = hi[0];
      const lf = hf.pop(), li = hi.pop();
      const len = hf.length;
      if (len) {
        let k = 0;
        for (;;) {
          let c = 2 * k + 1;
          if (c >= len) break;
          if (c + 1 < len && hf[c + 1] < hf[c]) c++;
          if (hf[c] >= lf) break;
          hf[k] = hf[c]; hi[k] = hi[c]; k = c;
        }
        hf[k] = lf; hi[k] = li;
      }
      return top;
    };
    const tx = to % W, ty = (to / W) | 0;
    stamp[from] = gen; g[from] = 0; parent[from] = -1;
    push(Math.hypot((from % W) - tx, ((from / W) | 0) - ty), from);
    const type = w.type;
    let found = false;
    while (hf.length) {
      const c = pop();
      if (c === to) { found = true; break; }
      const cx = c % W, cy = (c / W) | 0;
      const gc = g[c];
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (!ox && !oy) continue;
          const nx = cx + ox, ny = cy + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (type[ni] === WATER) continue;
          if (ox && oy && (type[cy * W + nx] === WATER || type[ny * W + cx] === WATER)) continue;
          const ng = gc + (ox && oy ? 1.414 : 1) * TILE_COST[type[ni]];
          if (stamp[ni] === gen && g[ni] <= ng) continue;
          stamp[ni] = gen; g[ni] = ng; parent[ni] = c;
          push(ng + Math.hypot(nx - tx, ny - ty), ni);
        }
      }
    }
    if (!found) { this._pathCache.set(key, null); return null; }
    const out = [];
    for (let c = to; c !== -1; c = parent[c]) out.push(c);
    out.reverse();
    const p = { t: Int32Array.from(out), rev: null };
    this._pathCache.set(key, p);
    return p;
  }
  reversed(p) {
    if (!p.rev) {
      const r = { t: Int32Array.from(p.t).reverse(), rev: p };
      p.rev = r;
    }
    return p.rev;
  }

  // Send person i to a settlement on foot.
  sendTo(i, destId, role) {
    const d = this.settlements[destId];
    const p = this.findPath(this.tileAt(this.px[i], this.py[i]), d.tile);
    this.role[i] = role; this.tgt[i] = destId; this.leg[i] = 0; this.wait[i] = 0;
    if (!p) { this.px[i] = d.x; this.py[i] = d.y; this.role[i] = 0; this.home[i] = destId; return; }
    this.path[i] = p; this.pi[i] = 0;
    this.jx[i] = (this.rng.next() - 0.5) * 0.6; this.jy[i] = (this.rng.next() - 0.5) * 0.6;
  }
  startTrip(i, p, role, destId) {
    this.path[i] = p; this.pi[i] = 0; this.role[i] = role; this.tgt[i] = destId; this.leg[i] = 0;
    this.jx[i] = (this.rng.next() - 0.5) * 0.6; this.jy[i] = (this.rng.next() - 0.5) * 0.6;
    const s = this.settlements[this.home[i]];
    this.px[i] = this.ox[i] = s.x; this.py[i] = this.oy[i] = s.y;
  }

  // ---------- per-tick movement ----------
  step() {
    if (this.ended) return;
    this.tickPeople();
    this.compact();
    this.tick++;
    if (this.tick % TICKS_PER_YEAR === 0) this.endYear();
  }

  get yearFrac() { return (this.tick % TICKS_PER_YEAR) / TICKS_PER_YEAR; }

  tickPeople() {
    const n = this.n, dead = this.dead, role = this.role;
    for (let i = 0; i < n; i++) {
      if (dead[i]) continue;
      this.ox[i] = this.px[i]; this.oy[i] = this.py[i];
      switch (role[i]) {
        case 0: this.wander(i); break;
        case 1: if (this.follow(i, 0.1)) this.arriveTrader(i); break;
        case 2:
          if (this.leg[i] === 1) this.fight(i);
          else if (this.follow(i, 0.085)) { this.leg[i] = 1; this.path[i] = null; }
          break;
        case 3: if (this.follow(i, 0.075)) this.arriveSettler(i); break;
        case 4: if (this.follow(i, 0.095)) { role[i] = 0; this.wait[i] = 0; this.path[i] = null; } break;
        default: break;
      }
    }
  }

  follow(i, speed) {
    const p = this.path[i];
    if (!p) return true;
    const t = p.t, k = this.pi[i];
    const tx = (t[k] % W) + 0.5 + this.jx[i], ty = ((t[k] / W) | 0) + 0.5 + this.jy[i];
    const dx = tx - this.px[i], dy = ty - this.py[i];
    const d = Math.hypot(dx, dy);
    if (d <= speed) {
      this.px[i] = tx; this.py[i] = ty;
      if (k + 1 >= t.length) return true;
      this.pi[i] = k + 1;
    } else {
      this.px[i] += (dx / d) * speed; this.py[i] += (dy / d) * speed;
    }
    return false;
  }

  wander(i) {
    if (this.wait[i] > 0) { this.wait[i]--; return; }
    const s = this.settlements[this.home[i]];
    const r = TIERS[s.tier].r * 0.8;
    const dxh = this.px[i] - s.x, dyh = this.py[i] - s.y;
    if (dxh * dxh + dyh * dyh > (r + 4) * (r + 4)) { this.sendTo(i, s.id, 4); return; }
    const dx = this.tx[i] - this.px[i], dy = this.ty[i] - this.py[i];
    const d = Math.hypot(dx, dy);
    if (d < 0.06) {
      for (let k = 0; k < 6; k++) {
        const a = this.rng.next() * 6.2832, rad = Math.sqrt(this.rng.next()) * r;
        const x = s.x + Math.cos(a) * rad, y = s.y + Math.sin(a) * rad;
        if (this.isLand(x, y) && this.world.comp[this.tileAt(x, y)] === this.world.comp[s.tile]) {
          this.tx[i] = x; this.ty[i] = y; break;
        }
      }
      this.wait[i] = 8 + this.rng.int(50);
      return;
    }
    const sp = 0.032;
    const nx = this.px[i] + (dx / d) * Math.min(sp, d), ny = this.py[i] + (dy / d) * Math.min(sp, d);
    if (!this.isLand(nx, ny)) { this.tx[i] = this.px[i]; this.ty[i] = this.py[i]; return; }
    this.px[i] = nx; this.py[i] = ny;
  }

  arriveTrader(i) {
    if (this.leg[i] === 0) {
      this.leg[i] = 1;
      const p = this.path[i];
      this.path[i] = p ? this.reversed(p) : null;
      this.pi[i] = 0;
    } else {
      this.role[i] = 0; this.path[i] = null; this.wait[i] = 0;
    }
  }

  arriveSettler(i) {
    const p = this.path[i];
    this.path[i] = null;
    const x = this.px[i], y = this.py[i];
    const near = this.nearestSettlement(x, y, () => true, 3.6);
    this.role[i] = 0; this.wait[i] = 0;
    if (near) { this.home[i] = near.id; return; }
    const f = this.factionOf(i);
    const tile = p ? p.t[p.t.length - 1] : this.tileAt(x, y);
    const s = this.foundSettlement(tile, f);
    this.home[i] = s.id;
    this.fx.push({ k: 'found', x: s.x, y: s.y });
    this.say('found', `The ${this.factions[f].name} founded a new camp, ${s.name}.`, { f, x: s.x, y: s.y });
  }

  findDefender(sid) {
    const n = this.n;
    if (!n) return -1;
    const start = this.rng.int(n);
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      if (this.dead[i] || this.home[i] !== sid) continue;
      const r = this.role[i];
      if (r === 0 || r === 1 || r === 4) return i;
    }
    return -1;
  }

  fight(i) {
    const s = this.settlements[this.tgt[i]];
    const myF = this.factionOf(i);
    if (!s.alive || !this.atWar(myF, s.faction)) { this.sendTo(i, this.home[i], 4); return; }
    if (this.rng.next() > 0.1) return;
    const d = this.findDefender(s.id);
    if (d < 0) { this.capture(s, i); return; }
    const A = 1 + 0.3 * this.hasTech(myF, 'bronze');
    const D = 1.15 + 0.12 * s.tier + 0.3 * this.hasTech(s.faction, 'walls');
    this.fx.push({ k: 'fight', x: s.x + (this.rng.next() - 0.5) * 2.4, y: s.y + (this.rng.next() - 0.5) * 2.4 });
    if (this.rng.next() < A / (A + D)) {
      this.killPerson(d);
      if (this.findDefender(s.id) < 0) this.capture(s, i);
    } else {
      this.killPerson(i);
    }
  }

  capture(s, i) {
    const F = this.factionOf(i);
    const oldF = s.faction;
    const attackers = [];
    for (let k = 0; k < this.n; k++) {
      if (!this.dead[k] && this.role[k] === 2 && this.leg[k] === 1 && this.tgt[k] === s.id) attackers.push(k);
    }
    const f = this.factions[F], of = this.factions[oldF];
    if (this.rng.next() < 0.25) {
      this.destroy(s, oldF);
      for (const k of attackers) this.sendTo(k, this.home[k], 4);
      this.say('war', `${s.name} was burned to the ground by the ${f.name}.`, { f: F, x: s.x, y: s.y, force: true });
      this.fx.push({ k: 'fire', x: s.x, y: s.y });
      return;
    }
    this.rehomeOrphans(s, oldF);
    s.faction = F;
    for (const k of attackers) { this.home[k] = s.id; this.role[k] = 0; this.leg[k] = 0; this.path[k] = null; this.wait[k] = 0; }
    this.fx.push({ k: 'capture', x: s.x, y: s.y, f: F });
    this.say('war', `${s.name} fell to the ${f.name}. It once belonged to the ${of.name}.`, { f: F, x: s.x, y: s.y, force: true });
  }

  rehomeOrphans(s, faction) {
    const dest = this.nearestSettlement(s.x, s.y, (o) => o.id !== s.id && o.faction === faction, 45);
    for (let i = 0; i < this.n; i++) {
      if (this.dead[i] || this.home[i] !== s.id) continue;
      if (!dest) { this.killPerson(i); continue; }
      this.home[i] = dest.id;
      if (this.role[i] === 0) this.sendTo(i, dest.id, 4);
    }
  }

  destroy(s, faction) {
    s.alive = false;
    this.rehomeOrphans(s, faction);
    this.routes = this.routes.filter((r) => r.a !== s.id && r.b !== s.id);
  }

  compact() {
    if (!this.deadCount) return;
    let j = 0;
    const n = this.n, soa = this._soa, dead = this.dead;
    for (let i = 0; i < n; i++) {
      if (dead[i]) continue;
      if (i !== j) {
        for (let a = 0; a < soa.length; a++) soa[a][j] = soa[a][i];
        this.path[j] = this.path[i];
      }
      j++;
    }
    for (let k = j; k < n; k++) { dead[k] = 0; this.path[k] = null; }
    this.n = j;
    this.deadCount = 0;
  }

  // ---------- yearly world update ----------
  endYear() {
    this._yc = {}; this._sup = {};
    this.year++;
    this.computeTerritory();
    this.countPops();
    this.demographics();
    this.compact();
    this.countPops();
    this.buildIndex();

    this.updateTiers();
    this.disasters();
    this.techs();
    this.trade();
    this.expand();
    this.wars_();
    this.rebellions();
    this.merges();
    this.abandonments();
    this.compact();

    this.computeTerritory();
    this.countPops();
    this.extinctions();
    if (this._sup.found) this.say('found', `Elsewhere, ${this._sup.found} more camps appeared.`, { force: true });
    if (this._sup.trade) this.say('trade', `${this._sup.trade} more trade routes opened.`, { force: true });
    this.record();
    this.territoryVersion++;
  }

  computeTerritory() {
    const owner = this.owner, score = this._score, w = this.world;
    owner.fill(-1); score.fill(9);
    for (const s of this.settlements) {
      if (!s.alive) continue;
      const R = TIERS[s.tier].r;
      const cx = s.tile % W, cy = (s.tile / W) | 0, c = w.comp[s.tile];
      for (let y = Math.max(0, cy - R); y <= Math.min(H - 1, cy + R); y++) {
        for (let x = Math.max(0, cx - R); x <= Math.min(W - 1, cx + R); x++) {
          const t = y * W + x;
          if (w.comp[t] !== c) continue;
          const sc = Math.hypot(x - cx, y - cy) / R;
          if (sc <= 1 && sc < score[t]) { score[t] = sc; owner[t] = s.id; }
        }
      }
    }
    const ks = this._ksum;
    ks.length = this.settlements.length; ks.fill(0);
    for (let t = 0; t < W * H; t++) if (owner[t] >= 0) ks[owner[t]] += w.fert[t];
    for (const s of this.settlements) {
      if (!s.alive) continue;
      const f = this.factions[s.faction];
      const tech = 1 + 0.25 * (f.techs.has('irrigation') ? 1 : 0) + 0.15 * (f.techs.has('writing') ? 1 : 0);
      const trade = 1 + 0.1 * Math.min(3, s.routes);
      let dry = 1;
      for (const d of this.droughts) if (Math.hypot(d.x - s.x, d.y - s.y) < d.r) dry = 0.55;
      s.K = Math.max(8, ks[s.id] * 0.95 * tech * trade * dry);
    }
  }

  countPops() {
    for (const s of this.settlements) s.pop = 0;
    for (const f of this.factions) { f.pop = 0; f.towns = 0; }
    for (let i = 0; i < this.n; i++) if (!this.dead[i]) this.settlements[this.home[i]].pop++;
    for (const s of this.settlements) {
      if (!s.alive) continue;
      this.factions[s.faction].pop += s.pop;
      this.factions[s.faction].towns++;
    }
  }

  buildIndex() {
    this.byHome = this.settlements.map(() => []);
    for (let i = 0; i < this.n; i++) if (!this.dead[i]) this.byHome[this.home[i]].push(i);
  }

  pickResident(s, minAge, maxAge) {
    const list = this.byHome[s.id];
    if (!list || !list.length) return -1;
    const start = this.rng.int(list.length);
    for (let k = 0; k < list.length; k++) {
      const i = list[(start + k) % list.length];
      if (!this.dead[i] && this.home[i] === s.id && this.role[i] === 0 && this.age[i] >= minAge && this.age[i] <= maxAge) return i;
    }
    return -1;
  }

  demographics() {
    const rng = this.rng;
    for (const s of this.settlements) s.starved = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.dead[i]) continue;
      if (this.age[i] < 255) this.age[i]++;
      const a = this.age[i];
      let h = a < 3 ? 0.03 : a < 45 ? 0.006 : Math.min(0.6, 0.02 + (a - 45) * 0.02);
      const s = this.settlements[this.home[i]];
      let starving = 0;
      if (s.pop > s.K) { starving = Math.min(0.35, ((s.pop - s.K) / s.pop) * 0.8); h += starving; }
      if (rng.next() < h) {
        this.killPerson(i);
        if (starving > 0) s.starved++;
      }
    }
    for (const s of this.settlements) {
      if (s.alive && s.starved >= Math.max(6, s.pop * 0.18)) {
        this.say('famine', `Famine in ${s.name}: ${s.starved} people starved.`, { f: s.faction, x: s.x, y: s.y });
      }
    }
    this.compact();
    this.countPops();
    for (const s of this.settlements) {
      if (!s.alive || s.pop < 2 || this.n >= MAX_PEOPLE) continue;
      const expect = s.pop * 0.11 * Math.max(0, 1 - s.pop / s.K);
      let b = Math.floor(expect);
      if (rng.next() < expect - b) b++;
      for (let k = 0; k < b; k++) {
        this.addPerson(s.x + rng.range(-1, 1), s.y + rng.range(-1, 1), s.id, 0);
      }
    }
  }

  updateTiers() {
    for (const s of this.settlements) {
      if (!s.alive) continue;
      const old = s.tier;
      let t = old;
      while (t < 3 && s.pop >= TIERS[t + 1].min) t++;
      while (t > 0 && s.pop < TIERS[t].min * 0.8) t--;
      if (t === old) continue;
      s.tier = t;
      const f = this.factions[s.faction];
      const opt = { f: s.faction, x: s.x, y: s.y };
      if (t > old) {
        if (t > s.maxTier) {
          s.maxTier = t;
          if (t >= 2 || this.year < 100) {
            const extra = t === 3 ? ` of ${s.pop} people` : '';
            this.say('tier', `${s.name} grew into ${t === 1 ? 'a village' : t === 2 ? 'a town' : 'a great city'}${extra}.`, opt);
          }
        }
      } else if (old >= 2) {
        const text = old - t >= 2
          ? `${s.name}, once a ${TIERS[old].name}, collapsed to a ${TIERS[t].name}.`
          : `${s.name} shrank from a ${TIERS[old].name} to a ${TIERS[t].name}.`;
        this.say('tier', text, { ...opt, force: old === 3 });
      }
      void f;
    }
  }

  disasters() {
    const rng = this.rng;
    this.droughts = this.droughts.filter((d) => d.end > this.year);
    if (this.year < 15) return;
    for (const s of this.settlements) {
      if (!s.alive || s.pop < 30) continue;
      const p = 0.0035 * (s.pop / 30) * (1 + 0.3 * s.routes);
      if (rng.next() >= p) continue;
      const frac = 0.15 + rng.next() * 0.3;
      let killed = 0;
      for (const i of this.byHome[s.id]) {
        if (!this.dead[i] && this.home[i] === s.id && rng.next() < frac) { this.killPerson(i); killed++; }
      }
      this.fx.push({ k: 'plague', x: s.x, y: s.y });
      this.say('plague', `A plague swept through ${s.name}, killing ${killed}.`, { f: s.faction, x: s.x, y: s.y });
    }
    for (const s of this.settlements) {
      if (!s.alive || s.pop < 100 || rng.next() >= 0.012) continue;
      let killed = 0;
      for (const i of this.byHome[s.id]) {
        if (!this.dead[i] && this.home[i] === s.id && rng.next() < 0.35) { this.killPerson(i); killed++; }
      }
      this.fx.push({ k: 'fire', x: s.x, y: s.y });
      this.say('collapse', `Riots broke out in ${s.name}. ${killed} people died or fled.`, { f: s.faction, x: s.x, y: s.y, force: true });
    }
    if (this.year >= 60 && rng.next() < 0.011) {
      let killed = 0, hit = 0;
      for (const s of this.settlements) {
        if (!s.alive || s.pop < 25) continue;
        const frac = (0.1 + rng.next() * 0.25) * (s.routes > 0 ? 1.4 : 0.7);
        for (const i of this.byHome[s.id]) {
          if (!this.dead[i] && this.home[i] === s.id && rng.next() < frac) { this.killPerson(i); killed++; }
        }
        if (hit++ < 25) this.fx.push({ k: 'plague', x: s.x, y: s.y });
      }
      this.say('plague', `The Great Plague spread along the trade roads and killed ${killed} people.`, { force: true });
    }
    if (this.year >= 20 && rng.next() < 0.018) {
      const alive = this.settlements.filter((s) => s.alive);
      if (alive.length) {
        const s = rng.pick(alive);
        const len = 4 + rng.int(4);
        this.droughts.push({ x: s.x, y: s.y, r: 17, end: this.year + len });
        this.say('drought', `A drought dried out the fields around ${s.name}.`, { f: s.faction, x: s.x, y: s.y });
      }
    }
  }

  techs() {
    for (const f of this.factions) {
      if (!f.alive) continue;
      for (const [key, t] of Object.entries(TECHS)) {
        if (f.techs.has(key) || f.pop < t.at || this.rng.next() >= 0.1) continue;
        f.techs.add(key);
        const cap = this.settlements.find((s) => s.alive && s.faction === f.id);
        this.say('tech', `The ${f.name} ${t.text}`, { f: f.id, x: cap?.x, y: cap?.y, force: true });
        break;
      }
    }
  }

  trade() {
    const rng = this.rng;
    // routes that broke
    const keep = [];
    for (const r of this.routes) {
      const a = this.settlements[r.a], b = this.settlements[r.b];
      if (!a.alive || !b.alive) continue;
      if (this.atWar(a.faction, b.faction)) {
        this.say('trade', `War cut the trade route between ${a.name} and ${b.name}.`, { f: a.faction, x: a.x, y: a.y });
        continue;
      }
      keep.push(r);
    }
    this.routes = keep;
    for (const s of this.settlements) s.routes = 0;
    for (const r of this.routes) { this.settlements[r.a].routes++; this.settlements[r.b].routes++; }

    const live = this.settlements.filter((s) => s.alive);
    for (const s of live) {
      if (s.pop < 10 || s.routes >= 3 || rng.next() >= 0.1) continue;
      const reach = 24 * (1 + 0.5 * this.hasTech(s.faction, 'roads'));
      const have = new Set(this.routes.filter((r) => r.a === s.id || r.b === s.id).map((r) => (r.a === s.id ? r.b : r.a)));
      const cands = live.filter((o) => o !== s && o.pop >= 10 && o.routes < 3 && !have.has(o.id) &&
        this.world.comp[o.tile] === this.world.comp[s.tile] && !this.atWar(s.faction, o.faction) &&
        Math.hypot(o.x - s.x, o.y - s.y) <= reach)
        .sort((p, q) => Math.hypot(p.x - s.x, p.y - s.y) - Math.hypot(q.x - s.x, q.y - s.y));
      if (!cands.length) continue;
      const o = cands[rng.int(Math.min(3, cands.length))];
      const path = this.findPath(s.tile, o.tile);
      if (!path) continue;
      this.routes.push({ a: s.id, b: o.id, since: this.year, path });
      s.routes++; o.routes++;
      const cross = s.faction !== o.faction;
      this.say('trade', cross
        ? `${s.name} and ${o.name} began trading across the border (${this.factions[s.faction].name} and ${this.factions[o.faction].name}).`
        : `${s.name} and ${o.name} opened a trade route.`, { f: s.faction, x: s.x, y: s.y });
    }
    // caravans
    let traders = 0;
    for (let i = 0; i < this.n; i++) if (this.role[i] === 1 && !this.dead[i]) traders++;
    for (const r of this.routes) {
      if (traders > 140) break;
      for (const [from, to, path] of [[r.a, r.b, r.path], [r.b, r.a, this.reversed(r.path)]]) {
        if (rng.next() > 0.55) continue;
        const i = this.pickResident(this.settlements[from], 15, 50);
        if (i < 0) continue;
        this.startTrip(i, path, 1, to);
        traders++;
      }
    }
  }

  findSite(s) {
    const rng = this.rng, w = this.world;
    let best = -1, bestScore = 0;
    for (let k = 0; k < 30; k++) {
      const a = rng.next() * 6.2832, dist = rng.range(7, 17);
      const x = Math.round(s.x + Math.cos(a) * dist), y = Math.round(s.y + Math.sin(a) * dist);
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
      const t = y * W + x;
      if (w.type[t] === WATER || w.type[t] === MOUNTAIN || w.comp[t] !== w.comp[s.tile]) continue;
      const o = this.owner[t];
      if (o >= 0 && this.settlements[o].faction !== s.faction) continue;
      let ok = true;
      for (const o2 of this.settlements) {
        if (o2.alive && Math.hypot(o2.x - x - 0.5, o2.y - y - 0.5) < 6.5) { ok = false; break; }
      }
      if (!ok) continue;
      let score = 0;
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < W && ny < H) score += w.fert[ny * W + nx] * (this.owner[ny * W + nx] < 0 ? 1.2 : 0.7);
        }
      }
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  expand() {
    const rng = this.rng;
    const live = this.settlements.filter((s) => s.alive);
    if (live.length >= 70 || this.n > MAX_PEOPLE * 0.92) return;
    for (const s of live) {
      if (s.pop < Math.max(15, 0.72 * s.K) || rng.next() >= 0.3) continue;
      const m = Math.max(4, Math.min(16, Math.round(s.pop * 0.2)));
      if (s.pop - m < 8) continue;
      const site = this.findSite(s);
      if (site < 0) continue;
      const path = this.findPath(s.tile, site);
      if (!path) continue;
      let sent = 0;
      for (let k = 0; k < m; k++) {
        const i = this.pickResident(s, 14, 45);
        if (i < 0) break;
        this.startTrip(i, path, 3, -1);
        sent++;
      }
      if (sent && live.length < 6) this.say('found', `Settlers left ${s.name} to look for new land.`, { f: s.faction, x: s.x, y: s.y });
    }
  }

  wars_() {
    const rng = this.rng, year = this.year;
    const live = this.settlements.filter((s) => s.alive);
    const fs = this.factions.filter((f) => f.alive);
    const contact = new Map();
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        if (a.faction === b.faction || this.world.comp[a.tile] !== this.world.comp[b.tile]) continue;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const k = warKey(a.faction, b.faction);
        if (d < (contact.get(k) ?? 99)) contact.set(k, d);
      }
    }
    // end wars
    for (const [k, w] of [...this.wars]) {
      const A = this.factions[w.a], B = this.factions[w.b];
      const dur = year - w.start;
      if (!A.alive || !B.alive || rng.next() < Math.min(0.7, 0.12 + 0.02 * dur)) {
        this.wars.delete(k);
        this.peaceUntil.set(k, year + 12);
        if (A.alive && B.alive) {
          this.say('war', `Peace between the ${A.name} and the ${B.name} after ${Math.max(1, dur)} years of war.`, { f: A.id, force: true });
        }
      }
    }
    // declare wars
    if (year >= 22) {
      for (let i = 0; i < fs.length; i++) {
        for (let j = i + 1; j < fs.length; j++) {
          const A = fs[i], B = fs[j], k = warKey(A.id, B.id);
          if (this.wars.has(k) || (this.peaceUntil.get(k) ?? 0) > year) continue;
          const d = contact.get(k);
          if (d === undefined || d > 28) continue;
          let p = 0.032 * ((A.temper + B.temper) / 2) * (d < 12 ? 1.8 : 1);
          if (this.routes.some((r) => {
            const fa = this.settlements[r.a].faction, fb = this.settlements[r.b].faction;
            return (fa === A.id && fb === B.id) || (fa === B.id && fb === A.id);
          })) p *= 0.35;
          if (rng.next() < p) {
            this.wars.set(k, { a: A.id, b: B.id, start: year });
            this.say('war', `War! The ${A.name} and the ${B.name} went to war ${rng.pick(WAR_REASONS)}.`, { f: A.id, force: true });
          }
        }
      }
    }
    // send soldiers
    for (const w of this.wars.values()) {
      for (const [af, df] of [[w.a, w.b], [w.b, w.a]]) {
        for (const s of live) {
          if (s.faction !== af || !s.alive || s.pop < 12 || rng.next() >= 0.5) continue;
          if (this.byHome[s.id].some((i) => !this.dead[i] && this.role[i] === 2 && this.home[i] === s.id)) continue;
          const target = this.nearestSettlement(s.x, s.y, (o) => o.faction === df && this.world.comp[o.tile] === this.world.comp[s.tile], 30);
          if (!target) continue;
          const path = this.findPath(s.tile, target.tile);
          if (!path) continue;
          const m = Math.max(3, Math.min(45, Math.round(s.pop * 0.32)));
          if (s.pop - m < 6) continue;
          for (let k = 0; k < m; k++) {
            const i = this.pickResident(s, 15, 45);
            if (i < 0) break;
            this.startTrip(i, path, 2, target.id);
          }
        }
      }
    }
  }

  rebellions() {
    const rng = this.rng;
    for (const s of this.settlements) {
      if (!s.alive || s.tier < 1 || s.pop < 35 || rng.next() >= 0.012) continue;
      const old = this.factions[s.faction];
      const mine = this.settlements.filter((o) => o.alive && o.faction === old.id);
      if (mine.length < 4) continue;
      const cap = mine.reduce((p, q) => (q.pop > p.pop ? q : p));
      if (cap === s || Math.hypot(cap.x - s.x, cap.y - s.y) < 14) continue;
      const nf = this.newFaction();
      if (!nf) return;
      s.faction = nf.id;
      this.fx.push({ k: 'capture', x: s.x, y: s.y, f: nf.id });
      this.say('revolt', `Revolt! ${s.name} broke away from the ${old.name} and became the ${nf.name}.`, { f: nf.id, x: s.x, y: s.y, force: true });
      if (rng.next() < 0.6) {
        this.wars.set(warKey(old.id, nf.id), { a: old.id, b: nf.id, start: this.year });
      }
    }
  }

  merges() {
    const rng = this.rng;
    const live = this.settlements.filter((s) => s.alive);
    for (let i = 0; i < live.length; i++) {
      const a = live[i];
      if (!a.alive || a.pop < 14) continue;
      for (let j = i + 1; j < live.length; j++) {
        const b = live[j];
        if (!b.alive || b.pop < 14 || a.faction !== b.faction) continue;
        if (Math.hypot(a.x - b.x, a.y - b.y) > 8 || rng.next() >= 0.06) continue;
        const [big, small] = a.pop >= b.pop ? [a, b] : [b, a];
        const ta = TIERS[big.tier].name, tb = TIERS[small.tier].name;
        small.alive = false;
        for (let k = 0; k < this.n; k++) {
          if (this.dead[k] || this.home[k] !== small.id) continue;
          this.home[k] = big.id;
          if (this.role[k] === 0) this.sendTo(k, big.id, 4);
        }
        this.routes = this.routes.filter((r) => r.a !== small.id && r.b !== small.id);
        const total = big.pop + small.pop;
        const merged = TIERS.reduce((t, T, idx) => (total >= T.min ? idx : t), 0);
        const mname = TIERS[merged].name;
        const text = ta === tb
          ? `Two ${ta}s, ${big.name} and ${small.name}, merged into ${/^[aeiou]/.test(mname) ? 'an' : 'a'} ${mname}.`
          : `The ${tb} of ${small.name} joined the ${ta} of ${big.name}.`;
        this.say('merge', text, { f: big.faction, x: big.x, y: big.y });
        break;
      }
    }
  }

  abandonments() {
    for (const s of this.settlements) {
      if (!s.alive) continue;
      const age = this.year - s.born;
      let count = 0;
      for (let i = 0; i < this.n; i++) if (!this.dead[i] && this.home[i] === s.id) count++;
      if (count > 2 || age < 3) continue;
      const oldF = s.faction;
      const label = s.maxTier >= 2 ? 'The ' + TIERS[s.maxTier].name + ' of ' + s.name : s.name;
      this.destroy(s, oldF);
      this.say('collapse', `${label} was abandoned.`, { f: oldF, x: s.x, y: s.y, force: s.maxTier >= 1 });
    }
  }

  extinctions() {
    for (const f of this.factions) {
      if (!f.alive || f.towns > 0) continue;
      f.alive = false;
      for (const k of [...this.wars.keys()]) {
        const w = this.wars.get(k);
        if (w.a === f.id || w.b === f.id) this.wars.delete(k);
      }
      this.say('collapse', `The ${f.name} vanished from the world.`, { f: f.id, force: true });
    }
    if (!this.settlements.some((s) => s.alive) && !this.ended) {
      this.ended = true;
      this.say('collapse', 'The last settlement fell silent. The world is empty.', { force: true });
    }
  }

  record() {
    const row = this.factions.map((f) => f.pop);
    this.history.push(row);
  }

  // ---------- read-only helpers for the UI ----------
  totals() {
    let pop = 0, towns = 0, biggest = null;
    for (const s of this.settlements) {
      if (!s.alive) continue;
      towns++;
      if (!biggest || s.pop > biggest.pop) biggest = s;
    }
    for (let i = 0; i < this.n; i++) if (!this.dead[i]) pop++;
    return {
      pop, towns, biggest,
      peoples: this.factions.filter((f) => f.alive).length,
      wars: this.wars.size,
    };
  }

  personByUid(uid) {
    if (!uid) return -1;
    for (let i = 0; i < this.n; i++) if (this.uid[i] === uid) return i;
    return -1;
  }

  // Travelers only: residents sit in the settlement, so a click there picks the town.
  travelerAt(x, y, maxD = 1.2) {
    let best = -1, bd = maxD;
    for (let i = 0; i < this.n; i++) {
      if (this.dead[i] || this.role[i] === 0) continue;
      const d = Math.hypot(this.px[i] - x, this.py[i] - y);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
}
