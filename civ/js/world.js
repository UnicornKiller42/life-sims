import { makeNoise } from './noise.js';

export const W = 160;
export const H = 100;
export const WATER = 0, PLAINS = 1, FOREST = 2, MOUNTAIN = 3;

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function build(seed) {
  const nElev = makeNoise(seed * 3 + 1);
  const nMoist = makeNoise(seed * 5 + 2);
  const nRidge = makeNoise(seed * 11 + 5);
  const N = W * H;
  const elev = new Float32Array(N);
  const moist = new Float32Array(N);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x / W - 0.5) * 2, dy = (y / H - 0.5) * 2;
      const d = Math.pow(Math.pow(Math.abs(dx), 3) + Math.pow(Math.abs(dy), 3), 1 / 3);
      let e = nElev.fbm(x * 0.036 + 17.3, y * 0.045 + 4.1, 6) * 0.5 + 0.5;
      e -= Math.pow(d, 2.4) * 0.36;
      const ridge = 1 - Math.abs(nRidge.fbm(x * 0.04 + 300, y * 0.05 + 70, 4)) * 2.2;
      const r = Math.max(0, ridge - 0.45) * 1.8;
      e += r * r * 0.34 * Math.min(1, Math.max(0, (e - 0.3) * 5));
      elev[y * W + x] = e;
      moist[y * W + x] = nMoist.fbm(x * 0.045 + 90, y * 0.045 + 40, 4) * 0.5 + 0.5;
    }
  }

  const sortedE = Float32Array.from(elev).sort();
  const sea = quantile(sortedE, 0.56);
  const landE = [];
  for (let i = 0; i < N; i++) if (elev[i] >= sea) landE.push(elev[i]);
  landE.sort((a, b) => a - b);
  const mtn = quantile(landE, 0.9);
  const dry = [];
  for (let i = 0; i < N; i++) if (elev[i] >= sea && elev[i] < mtn) dry.push(moist[i]);
  dry.sort((a, b) => a - b);
  const forestThr = quantile(dry, 0.62);

  const type = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (elev[i] < sea) type[i] = WATER;
    else if (elev[i] >= mtn) type[i] = MOUNTAIN;
    else type[i] = moist[i] >= forestThr ? FOREST : PLAINS;
  }

  // Fertility: how much food a tile can support
  const fert = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const t = type[i];
      if (t === WATER) continue;
      let f = t === PLAINS ? 0.62 + 0.38 * moist[i] : t === FOREST ? 0.5 : 0.08;
      if (t !== MOUNTAIN) {
        const coast = (x > 0 && type[i - 1] === WATER) || (x < W - 1 && type[i + 1] === WATER) ||
          (y > 0 && type[i - W] === WATER) || (y < H - 1 && type[i + W] === WATER);
        if (coast) f += 0.25;
      }
      fert[i] = f;
    }
  }

  // Land masses (8-connected, no squeezing diagonally between two water tiles)
  const comp = new Int16Array(N).fill(-1);
  const compSize = [];
  const queue = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (type[s] === WATER || comp[s] !== -1) continue;
    const id = compSize.length;
    let head = 0, tail = 0, size = 0;
    queue[tail++] = s;
    comp[s] = id;
    while (head < tail) {
      const c = queue[head++];
      size++;
      const cx = c % W, cy = (c / W) | 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (!ox && !oy) continue;
          const nx = cx + ox, ny = cy + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (type[ni] === WATER || comp[ni] !== -1) continue;
          if (ox && oy && (type[cy * W + nx] === WATER || type[ny * W + cx] === WATER)) continue;
          comp[ni] = id;
          queue[tail++] = ni;
        }
      }
    }
    compSize.push(size);
  }
  return { seed, elev, moist, type, fert, comp, compSize, sea, mtn, forestThr };
}

export function generateWorld(seed) {
  let world;
  for (let attempt = 0; attempt < 12; attempt++) {
    world = build(seed + attempt * 7919);
    const land = world.compSize.reduce((a, b) => a + b, 0);
    const biggest = Math.max(...world.compSize);
    if (biggest >= 1500 && biggest >= land * 0.4) break;
  }
  return world;
}

// Choose well-spaced, fertile starting places. Most go on the biggest land mass.
export function pickStartSites(world, rng, count) {
  const { type, comp, compSize, fert } = world;
  const order = compSize.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).map((a) => a[1]);
  const slots = [];
  for (let i = 0; i < count; i++) {
    slots.push(i === count - 1 && order.length > 1 && compSize[order[1]] >= 400 ? order[1] : order[0]);
  }
  const chosen = [];
  for (const c of slots) {
    const cands = [];
    for (let i = 0; i < W * H; i++) {
      if (comp[i] === c && type[i] !== MOUNTAIN && fert[i] >= 0.75) cands.push(i);
    }
    if (!cands.length) continue;
    let best = -1, bestD = -1;
    for (let k = 0; k < 80; k++) {
      const t = cands[rng.int(cands.length)];
      let d = 1e9;
      for (const o of chosen) d = Math.min(d, Math.hypot((t % W) - (o % W), ((t / W) | 0) - ((o / W) | 0)));
      if (d > bestD) { bestD = d; best = t; }
    }
    chosen.push(best);
  }
  return chosen;
}
