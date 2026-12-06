//! The world and its little people.

use crate::rng::Rng;
use std::f32::consts::TAU;

pub const W: usize = 220;
pub const H: usize = 140;
pub const CELLS: usize = W * H;
pub const FOOD_CAP: f32 = 1.0;

const START_POP: usize = 210;
const MAX_POP: usize = 520;
const MAX_AGE: f32 = 2600.0;
const BITE: f32 = 0.02;
const BITE_GAIN: f32 = 0.55;
const LIVE_COST: f32 = 0.07;
const FULL: f32 = 30.0; // most energy a body can store
const SPEED: f32 = 0.3;
const REACH: f32 = 2.4; // how close two people must be to share or steal
const TAKE: f32 = 1.1; // energy moved in one share or steal
const CHILD_COST: f32 = 9.0;
const RELATIONS: usize = 120;
const NEAR: f32 = 3.0;
const NEAR_W: usize = 74; // ceil(220 / 3)
const NEAR_H: usize = 47; // ceil(140 / 3)
const SIGHT: f32 = 7.0; // how far people notice each other
const PULL: f32 = 0.45; // how strongly family draws you in
const PUSH: f32 = 1.6; // personal space
const PERSONAL: f32 = 2.6;
const SOCIAL_CAP: f32 = 0.8; // the herd never overrides the search for food completely
const BIRTH_GAP: f32 = 70.0; // ticks before a parent can have another child
const FIGHT: f32 = 0.35; // energy a thief spends on a theft

const STRIDE: usize = 8; // x, y, hue, steal, energy, flash, heading, kin
pub const WINTER_LEN: u32 = 800; // ticks of scarce food (80 days on the status line)
const WINTER_GROW: f32 = 0.02; // fraction of normal growth during winter
const WINTER_CUT: f32 = 0.20; // standing food is cut to this share when winter starts
const WINTER_WITHER: f32 = 0.9985; // standing food slowly dries while winter lasts

#[derive(Clone)]
pub struct Person {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub energy: f32,
    /// 0 = sharer, 1 = stealer
    pub steal: f32,
    /// body color, 0..360 degrees; relatives share similar colors
    pub hue: f32,
    /// how many degrees of color count as "family"
    pub kin: f32,
    pub child_at: f32,
    pub age: f32,
    pub flash: f32, // -1 robbed, +1 received, fades
    pub think: u32,
    pub cooldown: f32,
}

#[derive(Clone, Copy, Default)]
pub struct Totals {
    pub pop: f32,
    pub sharers: f32,
    pub stealers: f32,
    pub groups: f32,
}

pub struct World {
    rng: Rng,
    pub tick: u64,
    pub food: Vec<f32>,
    fertile: Vec<f32>,
    rich: Vec<(f32, f32)>,
    pub people: Vec<Person>,
    pub render_people: Vec<f32>,
    pub relations: Vec<f32>,
    grid: Vec<Vec<u32>>,
    near: Vec<Vec<u32>>,
    groups_cache: f32,
    pub births: u64,
    pub deaths: u64,
    pub shares: u64,
    pub steals: u64,
    pub winter: u32,
    clock: usize,
}

#[inline]
fn wrap(v: f32, m: f32) -> f32 {
    let mut r = v % m;
    if r < 0.0 {
        r += m;
    }
    r
}

#[inline]
fn delta(a: f32, b: f32, m: f32) -> f32 {
    let mut d = b - a;
    if d > m / 2.0 {
        d -= m;
    } else if d < -m / 2.0 {
        d += m;
    }
    d
}

#[inline]
fn hue_dist(a: f32, b: f32) -> f32 {
    let d = (a - b).abs() % 360.0;
    if d > 180.0 {
        360.0 - d
    } else {
        d
    }
}

#[inline]
fn cell_index(x: f32, y: f32) -> usize {
    let cx = (x as usize).min(W - 1);
    let cy = (y as usize).min(H - 1);
    cy * W + cx
}

/// Value noise on a small lattice, tiled so the world wraps.
struct Noise {
    n: usize,
    v: Vec<f32>,
}

impl Noise {
    fn new(n: usize, rng: &mut Rng) -> Self {
        Noise { n, v: (0..n * n).map(|_| rng.f32()).collect() }
    }

    fn at(&self, x: f32, y: f32) -> f32 {
        let fx = x * self.n as f32;
        let fy = y * self.n as f32;
        let x0 = fx.floor();
        let y0 = fy.floor();
        let tx = fx - x0;
        let ty = fy - y0;
        let sx = tx * tx * (3.0 - 2.0 * tx);
        let sy = ty * ty * (3.0 - 2.0 * ty);
        let i0 = (x0 as usize) % self.n;
        let j0 = (y0 as usize) % self.n;
        let i1 = (i0 + 1) % self.n;
        let j1 = (j0 + 1) % self.n;
        let a = self.v[j0 * self.n + i0];
        let b = self.v[j0 * self.n + i1];
        let c = self.v[j1 * self.n + i0];
        let d = self.v[j1 * self.n + i1];
        let top = a + (b - a) * sx;
        let bot = c + (d - c) * sx;
        top + (bot - top) * sy
    }
}

/// Look for the most tempting food around (x, y) within `r` cells.
fn look_for_food(food: &[f32], x: f32, y: f32, r: i32) -> Option<(f32, f32)> {
    let cx = x as i32;
    let cy = y as i32;
    let mut best = 0.0f32;
    let mut bx = 0.0;
    let mut by = 0.0;
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy > r * r {
                continue;
            }
            let gx = (cx + dx).rem_euclid(W as i32) as usize;
            let gy = (cy + dy).rem_euclid(H as i32) as usize;
            let f = food[gy * W + gx];
            if f > 0.1 {
                let d2 = (dx * dx + dy * dy) as f32;
                let score = f / (1.0 + d2 * 0.05);
                if score > best {
                    best = score;
                    bx = gx as f32 + 0.5;
                    by = gy as f32 + 0.5;
                }
            }
        }
    }
    if best > 0.0 {
        Some((bx, by))
    } else {
        None
    }
}

impl World {
    pub fn new(seed: u64) -> World {
        let mut w = World {
            rng: Rng::new(seed),
            tick: 0,
            food: vec![0.0; CELLS],
            fertile: vec![0.0; CELLS],
            rich: Vec::new(),
            people: Vec::new(),
            render_people: Vec::new(),
            relations: Vec::with_capacity(RELATIONS * 5),
            grid: vec![Vec::new(); CELLS],
            near: vec![Vec::new(); NEAR_W * NEAR_H],
            groups_cache: 0.0,
            births: 0,
            deaths: 0,
            shares: 0,
            steals: 0,
            winter: 0,
            clock: 0,
        };
        w.make_land();
        w.seed_people();
        w.rebuild_grid();
        w.groups_cache = w.count_groups() as f32;
        w.pack();
        w
    }

    fn make_land(&mut self) {
        let a = Noise::new(5, &mut self.rng);
        let b = Noise::new(11, &mut self.rng);
        let c = Noise::new(23, &mut self.rng);
        for y in 0..H {
            for x in 0..W {
                let u = x as f32 / W as f32;
                let v = y as f32 / H as f32;
                let n = 0.55 * a.at(u, v) + 0.3 * b.at(u, v) + 0.15 * c.at(u, v);
                let t = ((n - 0.34) / 0.3).clamp(0.0, 1.0);
                let f = t * t * (3.0 - 2.0 * t);
                self.fertile[y * W + x] = f;
                self.food[y * W + x] = f * self.rng.range(0.4, 0.9);
            }
        }
        let mut idx: Vec<usize> = (0..CELLS).collect();
        idx.sort_by(|&i, &j| self.fertile[j].partial_cmp(&self.fertile[i]).unwrap());
        self.rich = idx
            .iter()
            .take(CELLS / 6)
            .map(|&i| ((i % W) as f32 + 0.5, (i / W) as f32 + 0.5))
            .collect();
    }

    fn seed_people(&mut self) {
        let tribes = 7;
        // a spread of natures: some tribes share, some steal, some are mixed
        let natures = [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92];
        let mut centers = Vec::new();
        for t in 0..tribes {
            let mut best = (0.0, 0.0);
            let mut best_d = -1.0;
            for _ in 0..30 {
                let k = self.rng.usize(self.rich.len());
                let c = self.rich[k];
                let d = centers
                    .iter()
                    .map(|&(o, _, _): &((f32, f32), f32, f32)| {
                        let dx = delta(c.0, o.0, W as f32);
                        let dy = delta(c.1, o.1, H as f32);
                        dx * dx + dy * dy
                    })
                    .fold(f32::MAX, f32::min);
                if centers.is_empty() || d > best_d {
                    best_d = d;
                    best = c;
                }
            }
            centers.push((best, t as f32 * 360.0 / tribes as f32 + 15.0, natures[t]));
        }
        for i in 0..START_POP {
            let (pos, hue, steal) = centers[i % tribes];
            let ang = self.rng.f32() * TAU;
            let r = self.rng.f32().sqrt() * 7.0;
            let x = wrap(pos.0 + ang.cos() * r, W as f32);
            let y = wrap(pos.1 + ang.sin() * r, H as f32);
            let steal = (steal + self.rng.bell() * 0.05).clamp(0.0, 1.0);
            let p = self.make_person(x, y, steal, hue);
            self.people.push(p);
        }
    }

    fn make_person(&mut self, x: f32, y: f32, steal: f32, hue: f32) -> Person {
        let ang = self.rng.f32() * TAU;
        Person {
            x,
            y,
            vx: ang.cos() * SPEED,
            vy: ang.sin() * SPEED,
            energy: 12.0,
            steal,
            hue: wrap(hue, 360.0),
            kin: 22.0,
            child_at: self.rng.range(21.0, 27.0),
            age: 0.0,
            flash: 0.0,
            think: (self.rng.next_u64() % 3) as u32,
            cooldown: 0.0,
        }
    }

    /// Start a winter: standing food is cut and growth stays low for a while.
    pub fn start_winter(&mut self) {
        if self.winter == 0 {
            for f in self.food.iter_mut() {
                *f *= WINTER_CUT;
            }
        }
        self.winter = WINTER_LEN;
    }

    fn regrow(&mut self) {
        self.clock += 1;
        let winter = self.winter > 0;
        if winter {
            self.winter -= 1;
        }
        let do_smear = self.clock % 10 == 0;
        for y in 0..H {
            for x in 0..W {
                let i = y * W + x;
                let f = self.fertile[i];
                let mut g = 0.0012 + 0.0060 * f * f;
                if winter {
                    g *= WINTER_GROW;
                }
                if do_smear {
                    let l = self.food[y * W + (x + W - 1) % W];
                    let r = self.food[y * W + (x + 1) % W];
                    let u = self.food[((y + H - 1) % H) * W + x];
                    let d = self.food[((y + 1) % H) * W + x];
                    self.food[i] += 0.05 * ((l + r + u + d) * 0.25 - self.food[i]);
                }
                // grazed ground recovers slowly
                g *= 0.5 + 0.5 * self.food[i];
                self.food[i] = (self.food[i] + g * (1.0 - self.food[i])).min(FOOD_CAP);
                if winter {
                    self.food[i] *= WINTER_WITHER;
                }
            }
        }
    }

    fn rebuild_grid(&mut self) {
        for c in self.grid.iter_mut() {
            c.clear();
        }
        for c in self.near.iter_mut() {
            c.clear();
        }
        for (i, p) in self.people.iter().enumerate() {
            self.grid[cell_index(p.x, p.y)].push(i as u32);
            let gx = ((p.x / NEAR) as usize).min(NEAR_W - 1);
            let gy = ((p.y / NEAR) as usize).min(NEAR_H - 1);
            self.near[gy * NEAR_W + gx].push(i as u32);
        }
    }

    fn move_people(&mut self) {
        let food = &self.food;
        let rich = &self.rich;
        let rng = &mut self.rng;
        let people: &[Person] = &self.people;
        let near = &self.near;
        let mut steer = vec![(0.0f32, 0.0f32); people.len()];
        for (i, p) in people.iter().enumerate() {
            let gx = ((p.x / NEAR) as usize).min(NEAR_W - 1) as i32;
            let gy = ((p.y / NEAR) as usize).min(NEAR_H - 1) as i32;
            let (mut sx, mut sy) = (0.0f32, 0.0f32);
            for oy in -3..=3 {
                for ox in -3..=3 {
                    let nx = (gx + ox).rem_euclid(NEAR_W as i32) as usize;
                    let ny = (gy + oy).rem_euclid(NEAR_H as i32) as usize;
                    for &j in &near[ny * NEAR_W + nx] {
                        let j = j as usize;
                        if j == i {
                            continue;
                        }
                        let q = &people[j];
                        let dx = delta(p.x, q.x, W as f32);
                        let dy = delta(p.y, q.y, H as f32);
                        let d2 = dx * dx + dy * dy;
                        if d2 > SIGHT * SIGHT || d2 < 1e-4 {
                            continue;
                        }
                        let d = d2.sqrt();
                        let (ux, uy) = (dx / d, dy / d);
                        if d < PERSONAL {
                            // personal space
                            sx -= ux * PUSH * (PERSONAL - d);
                            sy -= uy * PUSH * (PERSONAL - d);
                        }
                        let kin = hue_dist(p.hue, q.hue) < p.kin.min(q.kin);
                        if kin {
                            // family draws you in, more so if you are a sharer
                            let w = PULL * (1.0 - 0.6 * p.steal) * (1.0 - d / SIGHT);
                            sx += ux * w;
                            sy += uy * w;
                        } else if q.steal > 0.5 && p.steal < 0.5 && d < SIGHT * 0.7 {
                            // strangers who steal are best avoided
                            let w = 0.35 * q.steal * (1.0 - d / (SIGHT * 0.7));
                            sx -= ux * w;
                            sy -= uy * w;
                        }
                    }
                }
            }
            steer[i] = (sx, sy);
        }
        for (i, p) in self.people.iter_mut().enumerate() {
            let here = food[cell_index(p.x, p.y)];
            let hungry = p.energy < 20.0;
            let mut tx = 0.0;
            let mut ty = 0.0;
            let mut found = false;
            // stay put while standing on good food; otherwise look around
            if here < 0.3 {
                let far = p.think % 7 == 0;
                let r = if far { 18 } else { 6 };
                if let Some((fx, fy)) = look_for_food(food, p.x, p.y, r) {
                    tx = delta(p.x, fx, W as f32);
                    ty = delta(p.y, fy, H as f32);
                    found = true;
                } else if far && hungry {
                    // nothing in sight: head for a patch that is usually rich
                    let k = rng.usize(rich.len());
                    let (rx, ry) = rich[k];
                    tx = delta(p.x, rx, W as f32);
                    ty = delta(p.y, ry, H as f32);
                    found = true;
                }
            }
            p.think = p.think.wrapping_add(1);
            let len = (tx * tx + ty * ty).sqrt();
            let (mut dx, mut dy);
            if found && len > 0.01 {
                dx = tx / len;
                dy = ty / len;
            } else {
                // drift and graze
                let a = rng.bell() * 0.7;
                let (s, c) = a.sin_cos();
                dx = p.vx * c - p.vy * s;
                dy = p.vx * s + p.vy * c;
                let l = (dx * dx + dy * dy).sqrt().max(1e-4);
                dx /= l;
                dy /= l;
            }
            // social pull and push
            let (mut sx, mut sy) = steer[i];
            let sl = (sx * sx + sy * sy).sqrt();
            if sl > SOCIAL_CAP {
                sx *= SOCIAL_CAP / sl;
                sy *= SOCIAL_CAP / sl;
            }
            let hunger_focus = if hungry && found { 1.0 } else { 0.7 };
            dx = dx * hunger_focus + sx;
            dy = dy * hunger_focus + sy;
            let dl = (dx * dx + dy * dy).sqrt();
            if dl > 1e-4 {
                dx /= dl;
                dy /= dl;
            }
            // smooth turning
            p.vx = p.vx * 0.65 + dx * SPEED * 0.35;
            p.vy = p.vy * 0.65 + dy * SPEED * 0.35;
            let l = (p.vx * p.vx + p.vy * p.vy).sqrt().max(1e-4);
            let sp = if here > 0.3 { SPEED * 0.45 } else { SPEED };
            p.vx = p.vx / l * sp;
            p.vy = p.vy / l * sp;
            p.x = wrap(p.x + p.vx, W as f32);
            p.y = wrap(p.y + p.vy, H as f32);
        }
    }

    fn eat(&mut self) {
        for p in self.people.iter_mut() {
            let i = cell_index(p.x, p.y);
            if p.energy < 32.0 && self.food[i] > 0.02 {
                let bite = BITE.min(self.food[i]);
                self.food[i] -= bite;
                p.energy = (p.energy + bite * (BITE_GAIN / BITE)).min(FULL);
            }
            p.energy -= LIVE_COST;
            p.age += 1.0;
            p.cooldown -= 1.0;
            p.flash *= 0.93;
        }
    }

    fn record(&mut self, fx: f32, fy: f32, tx: f32, ty: f32, kind: f32) {
        self.relations.push(fx);
        self.relations.push(fy);
        self.relations.push(tx);
        self.relations.push(ty);
        self.relations.push(kind);
    }

    fn meet(&mut self) {
        let n = self.people.len();
        let mut ev = Vec::new();
        for i in 0..n {
            let a = &self.people[i];
            let cx = a.x as i32;
            let cy = a.y as i32;
            let mut best: Option<(usize, f32)> = None;
            for dy in -3..=3 {
                for dx in -3..=3 {
                    let gx = (cx + dx).rem_euclid(W as i32) as usize;
                    let gy = (cy + dy).rem_euclid(H as i32) as usize;
                    for &j in &self.grid[gy * W + gx] {
                        let j = j as usize;
                        if j <= i {
                            continue;
                        }
                        let b = &self.people[j];
                        let ddx = delta(a.x, b.x, W as f32);
                        let ddy = delta(a.y, b.y, H as f32);
                        let d2 = ddx * ddx + ddy * ddy;
                        if d2 < REACH * REACH && best.map_or(true, |(_, bd)| d2 < bd) {
                            best = Some((j, d2));
                        }
                    }
                }
            }
            if let Some((j, _)) = best {
                ev.push((i, j));
            }
        }
        let mut links = Vec::new();
        for (i, j) in ev {
            let (lo, hi) = (i.min(j), i.max(j));
            let (l, r) = self.people.split_at_mut(hi);
            let a = &mut l[lo];
            let b = &mut r[0];
            if a.energy <= 0.0 || b.energy <= 0.0 {
                continue;
            }
            let same_color = hue_dist(a.hue, b.hue);
            let a_sees_kin = same_color < a.kin;
            let b_sees_kin = same_color < b.kin;
            // each person acts by its own nature, one after the other
            let order = if self.rng.f32() < 0.5 { [0, 1] } else { [1, 0] };
            for who in order {
                let (me, other, me_kin) = if who == 0 {
                    (&mut *a, &mut *b, a_sees_kin)
                } else {
                    (&mut *b, &mut *a, b_sees_kin)
                };
                let roll = self.rng.f32();
                if me_kin {
                    // family: sharers give to a hungrier relative
                    if roll < (1.0 - me.steal) * 0.5 && me.energy > other.energy + 2.0 {
                        let amt = TAKE.min((me.energy - other.energy) * 0.5);
                        me.energy -= amt;
                        other.energy = (other.energy + amt).min(FULL);
                        me.flash = 0.5;
                        other.flash = 1.0;
                        self.shares += 1;
                        links.push((me.x, me.y, other.x, other.y, 1.0));
                        break;
                    }
                } else if roll < me.steal * 0.35 && other.energy > 1.5 {
                    // stranger: stealers take
                    let amt = TAKE.min(other.energy);
                    other.energy -= amt;
                    me.energy = (me.energy + amt - FIGHT).min(FULL);
                    other.flash = -1.0;
                    me.flash = 0.4;
                    self.steals += 1;
                    links.push((me.x, me.y, other.x, other.y, -1.0));
                    break;
                }
            }
        }
        for (fx, fy, tx, ty, k) in links {
            self.record(fx, fy, tx, ty, k);
        }
        if self.relations.len() > RELATIONS * 5 {
            let drop = self.relations.len() - RELATIONS * 5;
            self.relations.drain(0..drop);
        }
    }

    fn life_and_death(&mut self) {
        let mut kids = Vec::new();
        let old = std::mem::take(&mut self.people);
        let mut alive = Vec::with_capacity(old.len());
        let room = old.len() < MAX_POP;
        let rng = &mut self.rng;
        let mut left = old.len();
        for mut p in old {
            left -= 1;
            if p.energy <= 0.0 || p.age > MAX_AGE + rng.f32() * 900.0 {
                self.deaths += 1;
                continue;
            }
            // everyone still waiting in line counts toward the cap
            if room && p.cooldown <= 0.0 && p.energy >= p.child_at && alive.len() + kids.len() + left + 2 <= MAX_POP {
                p.energy -= CHILD_COST / 2.0;
                p.cooldown = BIRTH_GAP;
                let ang = rng.f32() * TAU;
                let x = wrap(p.x + ang.cos() * 1.2, W as f32);
                let y = wrap(p.y + ang.sin() * 1.2, H as f32);
                let steal = (p.steal + rng.bell() * 0.05).clamp(0.0, 1.0);
                let hue = p.hue + rng.bell() * 6.0;
                let cang = rng.f32() * TAU;
                kids.push(Person {
                    x,
                    y,
                    vx: cang.cos() * SPEED,
                    vy: cang.sin() * SPEED,
                    energy: CHILD_COST / 2.0,
                    steal,
                    hue: wrap(hue, 360.0),
                    kin: (p.kin + rng.bell() * 1.5).clamp(8.0, 50.0),
                    child_at: (p.child_at + rng.bell() * 0.8).clamp(19.0, 30.0),
                    age: 0.0,
                    flash: 0.0,
                    think: (rng.next_u64() % 3) as u32,
                    cooldown: 300.0,
                });
                self.births += 1;
            }
            alive.push(p);
        }
        self.people = alive;
        self.people.extend(kids);
    }

    pub fn step(&mut self) {
        self.regrow();
        self.rebuild_grid();
        self.move_people();
        self.eat();
        self.rebuild_grid();
        self.meet();
        self.life_and_death();
        self.tick += 1;
        if self.tick % 20 == 0 {
            self.rebuild_grid();
            self.groups_cache = self.count_groups() as f32;
        }
    }

    /// Groups: clusters of people close together who see each other as family.
    fn count_groups(&mut self) -> usize {
        let n = self.people.len();
        let cell = NEAR;
        let gw = NEAR_W;
        let gh = NEAR_H;
        let mut parent: Vec<u32> = (0..n as u32).collect();
        fn find(parent: &mut [u32], mut i: u32) -> u32 {
            while parent[i as usize] != i {
                parent[i as usize] = parent[parent[i as usize] as usize];
                i = parent[i as usize];
            }
            i
        }
        let mut pairs = Vec::new();
        for gy in 0..gh as i32 {
            for gx in 0..gw as i32 {
                for oy in 0..=1i32 {
                    for ox in -1..=1i32 {
                        if oy == 0 && ox < 0 {
                            continue;
                        }
                        let nx = (gx + ox).rem_euclid(gw as i32) as usize;
                        let ny = (gy + oy).rem_euclid(gh as i32) as usize;
                        for &a in &self.near[gy as usize * gw + gx as usize] {
                            for &b in &self.near[ny * gw + nx] {
                                if b <= a {
                                    continue;
                                }
                                let pa = &self.people[a as usize];
                                let pb = &self.people[b as usize];
                                let dx = delta(pa.x, pb.x, W as f32);
                                let dy = delta(pa.y, pb.y, H as f32);
                                if dx * dx + dy * dy < cell * cell
                                    && hue_dist(pa.hue, pb.hue) < pa.kin.max(pb.kin)
                                {
                                    pairs.push((a, b));
                                }
                            }
                        }
                    }
                }
            }
        }
        for (a, b) in pairs {
            let ra = find(&mut parent, a);
            let rb = find(&mut parent, b);
            if ra != rb {
                parent[ra as usize] = rb;
            }
        }
        let mut sizes = vec![0u32; n];
        for i in 0..n as u32 {
            let r = find(&mut parent, i);
            sizes[r as usize] += 1;
        }
        sizes.iter().filter(|&&s| s >= 6).count()
    }

    pub fn pack(&mut self) {
        self.render_people.clear();
        for p in &self.people {
            self.render_people.push(p.x);
            self.render_people.push(p.y);
            self.render_people.push(p.hue);
            self.render_people.push(p.steal);
            self.render_people.push(p.energy);
            self.render_people.push(p.flash);
            self.render_people.push(p.vy.atan2(p.vx));
            self.render_people.push(p.kin);
        }
        debug_assert_eq!(self.render_people.len(), self.people.len() * STRIDE);
    }

    pub fn totals(&self) -> Totals {
        let n = self.people.len() as f32;
        let stealers = self.people.iter().filter(|p| p.steal >= 0.5).count() as f32;
        Totals { pop: n, sharers: n - stealers, stealers, groups: self.groups_cache }
    }
}
