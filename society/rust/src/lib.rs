//! A tiny society in the browser. Small rules, then watch what happens.

mod rng;
mod world;

use world::World;

static mut WORLD: Option<World> = None;

fn world() -> &'static mut World {
    unsafe {
        let p = &raw mut WORLD;
        if (*p).is_none() {
            *p = Some(World::new(1));
        }
        (*p).as_mut().unwrap()
    }
}

/// Start a new world from a seed.
#[no_mangle]
pub extern "C" fn sim_new(seed: u32) {
    unsafe {
        let p = &raw mut WORLD;
        *p = Some(World::new(seed as u64 * 0x9E37_79B1 + 7));
    }
}

/// Advance the world by one tick.
#[no_mangle]
pub extern "C" fn sim_step() {
    let w = world();
    w.step();
    w.pack();
}

/// Start a winter: food grows scarce for a while.
#[no_mangle]
pub extern "C" fn sim_winter() {
    world().start_winter();
}

#[no_mangle]
pub extern "C" fn food_ptr() -> *const f32 {
    world().food.as_ptr()
}

#[no_mangle]
pub extern "C" fn people_ptr() -> *const f32 {
    world().render_people.as_ptr()
}

#[no_mangle]
pub extern "C" fn people_count() -> u32 {
    world().people.len() as u32
}

#[no_mangle]
pub extern "C" fn relations_ptr() -> *const f32 {
    world().relations.as_ptr()
}

#[no_mangle]
pub extern "C" fn relations_count() -> u32 {
    (world().relations.len() / 5) as u32
}

#[no_mangle]
pub extern "C" fn relations_clear() {
    world().relations.clear();
}

static mut STATS: [f32; 13] = [0.0; 13];

#[no_mangle]
pub extern "C" fn stats_ptr() -> *const f32 {
    let w = world();
    let t = w.totals();
    unsafe {
        let p = &raw mut STATS;
        (*p)[0] = t.pop;
        (*p)[1] = t.sharers;
        (*p)[2] = t.stealers;
        (*p)[3] = t.groups;
        (*p)[4] = w.tick as f32;
        (*p)[5] = w.births as f32;
        (*p)[6] = w.deaths as f32;
        (*p)[7] = w.shares as f32;
        (*p)[8] = w.steals as f32;
        (*p)[9] = world::W as f32;
        (*p)[10] = world::H as f32;
        (*p)[11] = 8.0;
        (*p)[12] = w.winter as f32;
        (*p).as_ptr()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balance() {
        for seed in [1u64, 5, 42] {
            let mut w = World::new(seed);
            for t in 0..15000 {
                w.step();
                if t % 1500 == 1499 {
                    let s = w.totals();
                    println!("seed {} t {} pop {} sharers {} stealers {} groups {} shares {} steals {}", seed, t + 1, s.pop, s.sharers, s.stealers, s.groups, w.shares, w.steals);
                }
            }
            assert!(w.people.len() > 20, "population died out");
        }
    }

    #[test]
    fn winter_makes_food_scarce() {
        let mut calm = World::new(42);
        let mut hard = World::new(42);
        let before: f32 = hard.food.iter().sum();
        hard.start_winter();
        assert_eq!(hard.winter, world::WINTER_LEN);
        let after_cut: f32 = hard.food.iter().sum();
        assert!(
            after_cut < before * 0.6,
            "winter should cut standing food: before {before} after {after_cut}"
        );
        for _ in 0..200 {
            calm.step();
            hard.step();
        }
        assert_eq!(hard.winter, world::WINTER_LEN - 200);
        let fa: f32 = calm.food.iter().sum();
        let fb: f32 = hard.food.iter().sum();
        assert!(
            fb < fa * 0.7,
            "winter food should stay scarce: calm {fa} winter {fb}"
        );
        assert!(hard.people.len() > 0, "winter should not wipe everyone at once");
    }
}
