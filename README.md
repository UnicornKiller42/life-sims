# Life Sims

Three tiny worlds that run themselves in your browser, all drawn with plain text characters. Pick one at the top of the page: `[ civ | society | cells ]`. Tap a name, or press `[` and `]` to cycle. The address remembers which world and which seed you are on (for example `#sim=cells&seed=4242`), so a link opens the same world. Tap `copy link` to put that address on the clipboard.

- **civ** (JavaScript): a small map where peoples set up camps that grow into villages, towns and cities. They trade along roads, go to war, catch plagues, starve in droughts and collapse. Click or tap a town or a traveler to follow it and read its story in the chronicle.
- **society** (Rust compiled to WebAssembly): people eat, move toward food, have children who inherit their nature, share with kin and sometimes steal from strangers. Press `[w]` for a hard winter where food runs short for a while.
- **cells** (C compiled to WebAssembly): colored species of cells live by Life-like rules, fight for space, grow old and mutate into new species. Tap the grid to drop in a new species.

Keys inside every world: `space` pause, `1`-`4` speed, `n` new world. `[` and `]` switch worlds. In cells, `.` steps one generation (and pauses if it is running).

A world you switch away from waits for you: it pauses and picks up again when you come back.

## Run it

It is a static page with no build step. Serve the folder with any static web server and open it:

```sh
python3 -m http.server
```

## Layout

- `index.html`, `shell.css`, `shell.js`, `shell-hash.js`: the switcher page
- `civ/`: the civilization, plain JavaScript (`node --test civ/test/*.mjs` runs its checks)
- `test/`: checks for the switcher address and the copy-link helper (`node --test test/*.mjs`)
- `society/`: the society page and its Rust source in `society/rust/` (`society.wasm` is committed)
- `cells/`: the cells page and its C source in `cells/c/` (`life.wasm` is committed, `cells/build.sh` rebuilds it with clang and lld)

To rebuild the society module (Rust with the `wasm32-unknown-unknown` target):

```sh
cd society/rust
cargo build --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/society.wasm ../society.wasm
```

## License

MIT
