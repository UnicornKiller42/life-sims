// Cell Life: Life-like species that compete for space and mutate.
// Built with clang for wasm32, no libc. See build.sh.

#define MAXW 200
#define MAXH 140
#define MAXS 16            // species slots, slot 0 means empty

typedef unsigned int u32;
typedef unsigned char u8;

typedef struct {
  int alive;      // 1 if the slot is in use
  int pop;        // live cells right now
  int hue;        // 0..359
  int birth;      // bit n set: an empty cell with n neighbours can be born
  int survive;    // bit n set: a cell with n neighbours stays alive
  int parent;     // slot it mutated from, 0 if none
  int since;      // generation it appeared
  int peak;       // highest population so far
} Species;

static u8 grid[MAXW * MAXH];
static u8 next[MAXW * MAXH];
static u8 fresh[MAXW * MAXH];
static u8 age[MAXW * MAXH];
static u8 nage[MAXW * MAXH];
#ifndef OLD
#define OLD 60
#endif
#ifndef MUT
#define MUT 40
#endif
#ifndef FIGHT
#define FIGHT 1
#endif
#ifndef PR
#define PR 6
#endif
   // 1 = born this step, 2 = switched side this step
static Species sp[MAXS];
static int W = 120, H = 80;
static int gen = 0;
static int mutations = 0;
static u32 rng = 1;

static u32 rnd(void) { rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5; return rng; }
static int rndn(int n) { return (int)(rnd() % (u32)n); }

// Starting rules: each one is a known Life-like rule that does something on its own.
static const int START_B[] = { 1<<3, (1<<3)|(1<<6), (1<<3)|(1<<6)|(1<<8), (1<<3)|(1<<4), (1<<3)|(1<<5)|(1<<7) };
static const int START_S[] = { (1<<2)|(1<<3), (1<<2)|(1<<3), (1<<2)|(1<<4)|(1<<5), (1<<3)|(1<<4), (1<<1)|(1<<3)|(1<<5)|(1<<8) };
#define NSTART 5

static int free_slot(void) {
  for (int i = 1; i < MAXS; i++) if (!sp[i].alive) return i;
  return 0;
}

static int hue_gap(int a, int b) { int d = a > b ? a - b : b - a; return d > 180 ? 360 - d : d; }

// Choose the hue near `want` that is farthest from every living species,
// so neighbours on the map never look alike.
static int pick_hue(int want) {
  int best = want, score = -1;
  for (int k = 0; k < 24; k++) {
    int h = (want + k * 15) % 360, near = 999;
    for (int i = 1; i < MAXS; i++) if (sp[i].alive && sp[i].pop) { int g = hue_gap(h, sp[i].hue); if (g < near) near = g; }
    if (near > score) { score = near; best = h; }
  }
  return best;
}

static int new_species(int birth, int survive, int hue, int parent) {
  int s = free_slot();
  if (!s) return 0;
  hue = pick_hue(((hue % 360) + 360) % 360);
  sp[s].alive = 1; sp[s].pop = 0; sp[s].hue = ((hue % 360) + 360) % 360;
  sp[s].birth = birth; sp[s].survive = survive; sp[s].parent = parent;
  sp[s].since = gen; sp[s].peak = 0;
  return s;
}

static int rule_taken(int b, int s) {
  for (int i = 1; i < MAXS; i++) if (sp[i].alive && sp[i].birth == b && sp[i].survive == s) return 1;
  return 0;
}

static int mutate(int from) {
  int b = sp[from].birth, s = sp[from].survive;
  // flip one birth or survive count, trying for a rule no living species has
  for (int t = 0; t < 12; t++) {
    b = sp[from].birth; s = sp[from].survive;
    if (rndn(2)) {
      int bit = 3 + rndn(6);              // birth counts 3..8 only (1 and 2 explode)
      int nb = b ^ (1 << bit);
      if (nb & ((1<<3)|(1<<4)|(1<<5)|(1<<6))) b = nb; // keep at least one low birth count
    } else {
      int bit = 1 + rndn(8);              // survive counts 1..8
      s ^= (1 << bit);
    }
    if (!rule_taken(b, s)) break;
  }
  int hue = sp[from].hue + 40 + rndn(80);
  int n = new_species(b, s, hue, from);
  if (n) mutations++;
  return n;
}

static void blob(int cx, int cy, int r, int s) {
  for (int dy = -r; dy <= r; dy++)
    for (int dx = -r; dx <= r; dx++) {
      if (dx*dx + dy*dy > r*r) continue;
      int x = ((cx + dx) % W + W) % W, y = ((cy + dy) % H + H) % H;
      if (rndn(100) < 45) grid[y*W + x] = (u8)s;
    }
}

static void count(void) {
  for (int i = 0; i < MAXS; i++) sp[i].pop = 0;
  for (int i = 0; i < W*H; i++) if (grid[i]) sp[grid[i]].pop++;
  for (int i = 1; i < MAXS; i++) {
    if (!sp[i].alive) continue;
    if (sp[i].pop > sp[i].peak) sp[i].peak = sp[i].pop;
    if (sp[i].pop == 0 && gen > sp[i].since + 2) sp[i].alive = 0;   // extinct, slot freed
  }
}

__attribute__((export_name("sim_new")))
void sim_new(u32 seed, int w, int h) {
  if (w < 16) w = 16; if (w > MAXW) w = MAXW;
  if (h < 16) h = 16; if (h > MAXH) h = MAXH;
  W = w; H = h; gen = 0; mutations = 0;
  rng = seed * 2654435761u + 12345u; if (!rng) rng = 1;
  for (int i = 0; i < 20; i++) rnd();
  for (int i = 0; i < MAXS; i++) sp[i].alive = 0;
  for (int i = 0; i < W*H; i++) { grid[i] = 0; fresh[i] = 0; age[i] = 0; }
  int base = rndn(360);
  int n = 4;
  for (int k = 0; k < n; k++) {
    int pick = (k + (int)(seed % NSTART)) % NSTART;
    int s = new_species(START_B[pick], START_S[pick], base + k * 90, 0);
    // each species starts as a few patches in its own quarter
    int qx = (k % 2) * W / 2 + W / 4, qy = (k / 2) * H / 2 + H / 4;
    for (int j = 0; j < 4; j++)
      blob(qx + rndn(W/4) - W/8, qy + rndn(H/4) - H/8, 3 + rndn(4), s);
  }
  count();
}

__attribute__((export_name("sim_step")))
void sim_step(void) {
  for (int y = 0; y < H; y++) {
    int ym = (y + H - 1) % H, yp = (y + 1) % H;
    for (int x = 0; x < W; x++) {
      int xm = (x + W - 1) % W, xp = (x + 1) % W;
      u8 nb[8] = { grid[ym*W+xm], grid[ym*W+x], grid[ym*W+xp], grid[y*W+xm],
                   grid[y*W+xp], grid[yp*W+xm], grid[yp*W+x], grid[yp*W+xp] };
      int cnt[MAXS];
      for (int i = 0; i < MAXS; i++) cnt[i] = 0;
      int n = 0;
      for (int i = 0; i < 8; i++) if (nb[i]) { cnt[nb[i]]++; n++; }
      int me = grid[y*W + x];
      int out = 0; u8 f = 0;
      if (!me) {
        // Rule 1: born. Most common neighbour species whose birth set has n wins.
        int best = 0, bc = 0;
        for (int s = 1; s < MAXS; s++) {
          if (!cnt[s] || !(sp[s].birth & (1 << n))) continue;
          if (cnt[s] > bc || (cnt[s] == bc && rndn(2))) { best = s; bc = cnt[s]; }
        }
        if (best) { out = best; f = 1; }
      } else {
        // Rule 2: live if n is in its survive set.
        if (sp[me].survive & (1 << n)) out = me;
        // Rule 3: fight. A species with more cells around than my own kin takes me over.
        int top = 0, tc = 0;
        for (int s = 1; s < MAXS; s++) if (s != me && cnt[s] > tc) { top = s; tc = cnt[s]; }
        if (top && tc > cnt[me] + FIGHT) { out = top; f = 2; }
        // Rule 4: old. A cell dies after OLD generations.
        if (out == me && age[y*W + x] >= OLD) out = 0;
      }
      next[y*W + x] = (u8)out;
      nage[y*W + x] = (u8)((out && out == me) ? age[y*W + x] + 1 : 0);
      fresh[y*W + x] = f;
    }
  }
  for (int i = 0; i < W*H; i++) { grid[i] = next[i]; age[i] = nage[i]; }
  gen++;
  // Rule 5: mutate. Now and then a patch of one species becomes a new species
  // with one rule changed.
  if (gen % MUT == 0) {
    for (int t = 0; t < 40; t++) {
      int i = rndn(W*H);
      if (!grid[i] || sp[grid[i]].pop < 40) continue;
      int from = grid[i], m = mutate(from);
      if (!m) break;
      int cx = i % W, cy = i / W;
      for (int dy = -PR; dy <= PR; dy++) for (int dx = -PR; dx <= PR; dx++) {
        int j = ((cy+dy+H)%H)*W + (cx+dx+W)%W;
        if (grid[j] == from) { grid[j] = (u8)m; fresh[j] = 2; }
      }
      break;
    }
  }
  // Rule 6: spark. A quiet world gets a fresh patch now and then.
  int total = 0;
  for (int i = 0; i < W*H; i++) if (grid[i]) total++;
  if (gen % 120 == 0 || total < (W*H) / 200) {
    int s = 0;
    for (int t = 0; t < 8 && !s; t++) { int c = 1 + rndn(MAXS-1); if (sp[c].alive) s = c; }
    if (!s) { int pick = rndn(NSTART); s = new_species(START_B[pick], START_S[pick], rndn(360), 0); }
    if (s) blob(rndn(W), rndn(H), 3 + rndn(3), s);
  }
  count();
}

// Click or tap: drop a patch of a brand new species with a random rule.
__attribute__((export_name("sim_drop")))
int sim_drop(int x, int y) {
  int b = 1 << 3, s = 0;
  for (int i = 4; i <= 8; i++) if (rndn(4) == 0) b |= 1 << i;
  for (int i = 1; i <= 8; i++) if (rndn(3) == 0) s |= 1 << i;
  if (!(s & ((1<<2)|(1<<3)))) s |= 1 << (2 + rndn(2));
  int k = new_species(b, s, rndn(360), 0);
  if (!k) {
    // all slots taken: reuse the smallest species
    int lo = 1;
    for (int i = 2; i < MAXS; i++) if (sp[i].pop < sp[lo].pop) lo = i;
    for (int i = 0; i < W*H; i++) if (grid[i] == lo) grid[i] = 0;
    sp[lo].alive = 0;
    k = new_species(b, s, rndn(360), 0);
  }
  blob(x, y, 4, k);
  count();
  return k;
}

__attribute__((export_name("grid_ptr")))    u8* grid_ptr(void) { return grid; }
__attribute__((export_name("fresh_ptr")))   u8* fresh_ptr(void) { return fresh; }
__attribute__((export_name("species_ptr"))) Species* species_ptr(void) { return sp; }
__attribute__((export_name("species_max"))) int species_max(void) { return MAXS; }
__attribute__((export_name("width")))       int width(void) { return W; }
__attribute__((export_name("height")))      int height(void) { return H; }
__attribute__((export_name("generation")))  int generation(void) { return gen; }
__attribute__((export_name("mutation_count"))) int mutation_count(void) { return mutations; }
