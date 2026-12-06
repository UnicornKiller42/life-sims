const PREFIX = ['Ash', 'Bren', 'Cold', 'Dun', 'Elm', 'Fair', 'Glen', 'Hol', 'Iron', 'Kes', 'Lor', 'Mar',
  'Nor', 'Oak', 'Pine', 'Quill', 'Raven', 'Stone', 'Thorn', 'Vale', 'Wick', 'Yar', 'Amber', 'Bright',
  'Crow', 'Dawn', 'Eld', 'Frost', 'Grey', 'High', 'Ivy', 'Jade', 'Kings', 'Low', 'Mist', 'New', 'Old',
  'Red', 'Sun', 'Tall', 'Wolf', 'Wild', 'Moss', 'Salt', 'Silver', 'Barley', 'Hazel', 'Rook'];
const SUFFIX = ['ford', 'moor', 'wick', 'stead', 'burg', 'ton', 'hollow', 'gate', 'field', 'crest',
  'dale', 'brook', 'hill', 'wood', 'cross', 'ham', 'fell', 'bury', 'hurst', 'worth'];
const COAST = ['haven', 'port', 'mere', 'bay', 'cove', 'harbor', 'shore', 'strand'];

export const PEOPLE_NAMES = ['Kethari', 'Orlan', 'Velmar', 'Tarsi', 'Dunmori', 'Aurel', 'Sunnar', 'Brakka',
  'Ilvane', 'Moru', 'Zephyri', 'Calderi', 'Nordhan', 'Esperi', 'Quillon', 'Rasha'];

export function makeNamer(rng) {
  const used = new Set();
  return function name(coastal) {
    for (let k = 0; k < 60; k++) {
      const suf = coastal && rng.chance(0.45) ? rng.pick(COAST) : rng.pick(SUFFIX);
      const n = rng.pick(PREFIX) + suf;
      if (!used.has(n)) { used.add(n); return n; }
    }
    const n = rng.pick(PREFIX) + rng.pick(SUFFIX) + ' ' + (used.size + 1);
    used.add(n);
    return n;
  };
}

export function makePeopleNamer(rng) {
  const pool = PEOPLE_NAMES.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const roman = ['', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX', ' X'];
  let i = 0;
  return () => {
    const k = i++;
    return pool[k % pool.length] + (roman[Math.floor(k / pool.length)] ?? ` ${Math.floor(k / pool.length) + 1}`);
  };
}
