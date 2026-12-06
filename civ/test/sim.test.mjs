import test from 'node:test';
import assert from 'node:assert/strict';
import { Sim, TICKS_PER_YEAR, MAX_PEOPLE } from '../js/sim.js';
import { generateWorld, W, H, WATER } from '../js/world.js';

function run(sim, years) {
  for (let k = 0; k < years * TICKS_PER_YEAR && !sim.ended; k++) sim.step();
}

function checkInvariants(sim) {
  assert.ok(sim.n <= MAX_PEOPLE + 600, 'population within cap');
  for (let i = 0; i < sim.n; i++) {
    assert.ok(Number.isFinite(sim.px[i]) && Number.isFinite(sim.py[i]), 'finite position');
    assert.ok(sim.px[i] >= 0 && sim.px[i] < W && sim.py[i] >= 0 && sim.py[i] < H, 'inside the world');
    assert.ok(sim.settlements[sim.home[i]].alive, 'every person belongs to a living settlement');
  }
}

test('worlds have water, land and one big continent', () => {
  for (const seed of [1, 7, 2026, 424242]) {
    const w = generateWorld(seed);
    const water = w.type.filter((t) => t === WATER).length / (W * H);
    assert.ok(water > 0.35 && water < 0.7, `water share ${water}`);
    assert.ok(Math.max(...w.compSize) > 1500, 'a big land mass');
  }
});

test('the same seed gives the same history', () => {
  const a = new Sim(99), b = new Sim(99);
  run(a, 120); run(b, 120);
  assert.deepEqual(a.log, b.log);
  assert.equal(a.n, b.n);
});

test('a world runs for centuries without breaking', () => {
  for (const seed of [3, 11, 2026]) {
    const sim = new Sim(seed);
    for (let y = 0; y < 300; y++) {
      run(sim, 1);
      if (y % 25 === 0) checkInvariants(sim);
    }
    checkInvariants(sim);
    const kinds = new Set(sim.log.map((e) => e.kind));
    for (const k of ['found', 'trade', 'tier']) assert.ok(kinds.has(k), `seed ${seed} has ${k} events`);
    assert.ok(sim.totals().pop > 300, 'the population grows');
  }
});

test('over a few worlds, wars and collapses happen', () => {
  const kinds = new Set();
  for (const seed of [1, 2, 3, 4]) {
    const sim = new Sim(seed);
    run(sim, 350);
    for (const e of sim.log) kinds.add(e.kind);
  }
  for (const k of ['war', 'plague', 'merge', 'tech']) assert.ok(kinds.has(k), `saw ${k}`);
});

test('a person can still be found after others die', () => {
  const sim = new Sim(2026);
  const uid = sim.uid[0];
  const x = sim.px[0], y = sim.py[0];
  for (let i = 1; i < sim.n; i++) sim.killPerson(i);
  sim.compact();
  assert.equal(sim.n, 1);
  assert.equal(sim.personByUid(uid), 0);
  assert.equal(sim.uid[0], uid);
  assert.ok(Math.hypot(sim.px[0] - x, sim.py[0] - y) < 1e-6);
});

test('travelerAt ignores townsfolk and finds a traveler', () => {
  const sim = new Sim(7);
  const i = 0;
  const x = sim.px[i], y = sim.py[i];
  assert.equal(sim.travelerAt(x, y, 2), -1, 'a resident is not a traveler');
  const dest = sim.settlements.find((s) => s.id !== sim.home[i]) || sim.settlements[0];
  sim.sendTo(i, dest.id, 1);
  assert.equal(sim.travelerAt(sim.px[i], sim.py[i], 2), i);
});
