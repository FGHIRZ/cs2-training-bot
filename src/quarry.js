// "Quarry" — an original two-site defusal-style map (not based on any existing map).
// Built on a 64-unit grid: rock everywhere, then rooms and lanes are carved out with per-cell heights,
// plus a few free boxes for things a heightfield can't express (door frames, a bridge, tunnel roofs).
//
//   north (-z): CT spawn        A site (west)  ·  B site (east)
//   south (+z): T spawn         long (far west) · mid (centre) · tunnels (east)
//
// Heights follow CS scale: step 16 (max step 18), crate 64 (crouch-jump), stack 128, platform 112,
// parapet 152 (head-glitch for a player standing on a 112 platform), rock 288.

const S = 64, NX = 64, NZ = 64;
const ROCK = 288;
// cell height codes
const H = { '#': ROCK, '.': 0, a: 16, b: 32, c: 48, d: 64, e: 80, f: 96, g: 112, h: 128,
  x: 40, o: 64, O: 128, K: 152, k: 176 };
const KIND = (ch) => ch === '#' ? 'wall' : 'oOxkK'.includes(ch) ? 'cover' : 'plat';

const grid = Array.from({ length: NZ }, () => Array(NX).fill('#'));
// fill cells [x0..x1] x [z0..z1] inclusive
const fill = (x0, z0, x1, z1, ch) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) grid[z][x] = ch; };
// stairs along an axis: heights stepping by 16 from `from` to `to` (codes), over consecutive rows/cols
const stairsX = (x0, z0, z1, codes) => codes.split('').forEach((ch, i) => fill(x0 + i, z0, x0 + i, z1, ch));
const stairsZ = (x0, x1, z0, codes) => codes.split('').forEach((ch, i) => fill(x0, z0 + i, x1, z0 + i, ch));

// ---------------------------------------------------------------- spawns
fill(24, 2, 39, 8, '.');            // CT spawn
stairsZ(36, 37, 2, 'abcdefg');      // CT spawn stairs up to the east bridge platform (rows 2-8)
fill(20, 52, 44, 62, '.');          // T spawn
fill(24, 56, 25, 57, 'o'); fill(38, 58, 39, 58, 'o'); fill(31, 60, 32, 61, 'O'); // T spawn crates

// ---------------------------------------------------------------- A site (north-west)
fill(3, 4, 23, 7, '.');             // CT -> A
fill(3, 8, 19, 21, '.');            // site floor
fill(3, 8, 6, 10, 'g');             // raised corner platform
stairsX(7, 9, 10, 'fedcba');        // its stairs: x=7 f .. x=12 a (rows 9-10)
fill(10, 12, 11, 13, 'o');          // 2x2 crate
fill(14, 9, 15, 10, 'O');           // double stack
fill(6, 16, 6, 16, 'x');            // low box
fill(15, 15, 16, 15, 'o');          // box under the catwalk ledge

// ---------------------------------------------------------------- A long (west lane)
fill(2, 22, 7, 51, '.');
fill(3, 21, 7, 21, '.');            // opens into A site
fill(8, 30, 10, 33, '.');           // corner pocket
fill(2, 29, 2, 29, 'o');            // crate against the long wall
fill(2, 40, 7, 41, '#'); fill(4, 40, 5, 41, '.'); // long doors (2-cell gap, lintel added below)
fill(2, 47, 3, 48, 'o');            // crates outside long doors
fill(8, 50, 20, 53, '.');           // T spawn -> long

// ---------------------------------------------------------------- mid
fill(29, 9, 34, 51, '.');
fill(29, 22, 34, 23, '#'); fill(31, 22, 32, 23, '.'); // mid doors
fill(31, 33, 31, 33, 'o');          // mid box
fill(29, 46, 30, 47, 'O');          // T-side mid stack
// CT bridge over mid: 112 platforms on both sides, deck is a free box at 112..128 (rows 11-12)
fill(24, 9, 28, 14, 'g');
stairsZ(24, 28, 15, 'fedcba');      // west platform stairs down into mid (rows 15-20)
fill(35, 9, 39, 14, 'g');           // east platform (reached from CT spawn stairs)

// ---------------------------------------------------------------- A short (catwalk from mid)
fill(22, 28, 28, 31, '.');
stairsX(22, 28, 31, 'fedcba');     // x=22 f .. x=27 a, x=28 floor (rows 28-31)
fill(18, 16, 21, 31, 'g');          // catwalk deck at 112, x 18-21, overlooks A site at its north end
stairsX(12, 18, 19, 'abcdef');      // site stairs up to the catwalk: x=12 a .. x=17 f (rows 18-19)

// ---------------------------------------------------------------- B site (north-east)
fill(40, 4, 51, 7, '.');            // CT -> B
fill(44, 8, 60, 21, '.');
fill(47, 12, 47, 12, 'O'); fill(55, 15, 55, 15, 'O'); // pillars
fill(50, 16, 51, 17, 'o');          // site crate
fill(57, 8, 60, 11, 'g');           // back platform
fill(57, 12, 60, 12, 'K');          // parapet (head-glitch)
fill(59, 12, 59, 12, 'g');          // gap in the parapet to step down
stairsZ(59, 59, 13, 'fedcba');      // stairs down (rows 13-18)
fill(35, 16, 43, 18, '.');          // mid -> B connector
fill(39, 17, 39, 17, 'x');

// ---------------------------------------------------------------- B tunnels (east), with roof
fill(44, 54, 50, 57, '.');          // T spawn -> tunnels
fill(50, 30, 55, 57, '.');          // tunnel lane
fill(50, 26, 55, 29, '.');          // tunnel exit room
fill(52, 22, 53, 25, '.');          // choke into B
fill(54, 27, 55, 28, 'o');
fill(35, 37, 49, 39, '.');          // lower underpass: mid <-> tunnels

// ---------------------------------------------------------------- merge cells into boxes
function cellsToBoxes() {
  const used = Array.from({ length: NZ }, () => Array(NX).fill(false));
  const out = [];
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) {
    const ch = grid[z][x];
    if (used[z][x] || H[ch] === 0) continue;
    let w = 1;
    while (x + w < NX && grid[z][x + w] === ch && !used[z][x + w]) w++;
    let d = 1;
    outer: while (z + d < NZ) {
      for (let i = 0; i < w; i++) if (grid[z + d][x + i] !== ch || used[z + d][x + i]) break outer;
      d++;
    }
    for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) used[z + j][x + i] = true;
    out.push([(x - NX / 2) * S, 0, (z - NZ / 2) * S, (x + w - NX / 2) * S, H[ch], (z + d - NZ / 2) * S, KIND(ch)]);
  }
  return out;
}
// cell centre -> world [x, z]
export const at = (cx, cz) => [(cx - NX / 2 + 0.5) * S, (cz - NZ / 2 + 0.5) * S];
const cx0 = (c) => (c - NX / 2) * S;

const free = [
  // long doors lintel over the 2-cell gap (x 4-5, rows 40-41)
  [cx0(4), 144, cx0(40), cx0(6), ROCK, cx0(42), 'wall'],
  // mid doors lintel (x 31-32, rows 22-23)
  [cx0(31), 160, cx0(22), cx0(33), ROCK, cx0(24), 'wall'],
  // CT bridge deck over mid at 112..128 (x 29-34, rows 11-12)
  [cx0(29), 112, cx0(11), cx0(35), 128, cx0(13), 'plat'],
  // tunnel roof over the lane (x 50-55, rows 31-57)
  [cx0(50), 168, cx0(31), cx0(56), ROCK, cx0(58), 'wall'],
  // underpass roof (x 36-49, rows 37-39)
  [cx0(36), 152, cx0(37), cx0(50), ROCK, cx0(40), 'wall'],
];

// cell rectangle (inclusive) -> world [x0, z0, x1, z1]
const rect = (x0, z0, x1, z1) => [cx0(x0), cx0(z0), cx0(x1 + 1), cx0(z1 + 1)];

// Named areas (for site rounds, bot knowledge and the meta). Each is a list of world rectangles.
const areas = {
  ctSpawn: { name: 'CT spawn', rects: [rect(24, 2, 39, 8)] },
  tSpawn: { name: 'T spawn', rects: [rect(20, 52, 44, 62)] },
  aSite: { name: 'A site', rects: [rect(3, 8, 19, 21)] },
  long: { name: 'Long', rects: [rect(2, 22, 7, 51), rect(8, 50, 20, 53)] },
  catwalk: { name: 'Catwalk / short', rects: [rect(18, 16, 21, 31), rect(22, 28, 28, 31)] },
  mid: { name: 'Mid', rects: [rect(29, 9, 34, 51)] },
  bridge: { name: 'CT bridge', rects: [rect(24, 9, 28, 20), rect(35, 9, 39, 14)] },
  bSite: { name: 'B site', rects: [rect(44, 8, 60, 21)] },
  connector: { name: 'Mid-B connector', rects: [rect(35, 16, 43, 18)] },
  tunnels: { name: 'B tunnels', rects: [rect(50, 22, 55, 57), rect(44, 54, 50, 57)] },
  underpass: { name: 'Underpass', rects: [rect(35, 37, 49, 39)] },
};

export const quarry = {
  id: 'quarry',
  name: 'Quarry',
  sun: [1400, 2600, 900],
  grid,
  boxes: [[-NX / 2 * S, -64, -NZ / 2 * S, NX / 2 * S, 0, NZ / 2 * S, 'floor'], ...cellsToBoxes(), ...free],
  areas,
  // site rounds: attackers start at T spawn, defenders at CT spawn; the goal is one of the sites
  // (off mid's line: mid runs spawn to spawn, and no spawn may see the other side's)
  spawns: { attack: [at(24, 54), at(27, 59), at(37, 59), at(40, 54)], defend: [at(26, 4), at(26, 7), at(35, 3)] },
  sites: { A: 'aSite', B: 'bSite' },
  // duel setups (cells -> world via at()). Avoid spawn points under the bridge deck (x 29-34, rows 11-12).
  setups: [
    { id: 'long', name: 'Long doors', player: { hold: at(5, 23), cover: at(10, 20) }, bot: { path: [at(7, 44), at(5, 44), at(5, 37)] } },
    { id: 'middoors', name: 'Mid doors cross', player: { hold: at(32, 13), cover: at(39, 7) }, bot: { path: [at(29, 28), at(32, 28)] } },
    { id: 'catwalk', name: 'Catwalk onto A (platform)', player: { hold: at(4, 9), cover: at(22, 5) }, bot: { path: [at(20, 27), at(20, 18)] } },
    { id: 'bchoke', name: 'B choke vs parapet (head-glitch)', player: { hold: at(58, 10), cover: at(41, 5) }, bot: { path: [at(53, 29), at(53, 22)] } },
    { id: 'connector', name: 'Mid-B connector', player: { hold: at(57, 18), cover: at(49, 6) }, bot: { path: [at(31, 19), at(33, 17), at(38, 17)] } },
    { id: 'underpass', name: 'Underpass to tunnels', player: { hold: at(53, 38), cover: at(53, 45) }, bot: { path: [at(31, 35), at(33, 38), at(40, 38)] } },
    { id: 'bridge', name: 'Bridge over mid', player: { hold: at(31, 40), cover: at(29, 49) }, bot: { path: [at(26, 10), at(31, 11)] } },
  ],
};
