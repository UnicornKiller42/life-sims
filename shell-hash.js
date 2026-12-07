// Helpers for the switcher address: which world, and which seed, in the hash
// (for example #sim=cells&seed=4242).
export const SIMS = ['civ', 'society', 'cells'];

export function parseHash(hash) {
  const h = String(hash || '').replace(/^#/, '');
  const out = {};
  if (!h) return out;
  for (const part of h.split('&')) {
    const [k, v] = part.split('=');
    if (k) out[k] = v;
  }
  return out;
}

export function makeHash(sim, seed) {
  const name = SIMS.indexOf(sim) >= 0 ? sim : 'civ';
  let h = '#sim=' + name;
  if (seed) h += '&seed=' + seed;
  return h;
}

export function shareUrl(href, sim, seed) {
  const base = String(href || '').replace(/#.*$/, '');
  return base + makeHash(sim, seed);
}
