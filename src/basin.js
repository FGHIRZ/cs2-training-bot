// "Basin" — an original one-site map (not based on any existing map): an open plain with the bomb site on it.
// 64 x 64 cells of 64 units, rock everywhere, carved out with per-cell heights (gridmap.js).
//
//   north (-z): CT spawn. Two exits (CT ramp, west lane) reach the plain in 5.5-7 s.
//   centre:     the plain (36 x 19 cells, about 2300 x 1200 units), bomb site on its east half. Cover of every kind:
//               crates, stacks, low walls (crouch cover), a boulder, a hut with doors and a window, a tower with a
//               head-glitch parapet, a hill, a small platform on the site.
//   south (+z): T spawn. Three routes reach the plain through chokepoints:
//               Gate (centre-west, zig-zag)  Canyon (west, long lane)  East ledge (stairs up, drop down)
//
// Timings at rifle speed (215 u/s), measured on the nav grid: CTs reach the plain in 5.5 s and the site in 6.4 s,
// so they're always first on the plain. Rushing Ts come out at 8-12 s depending on spawn and route (Gate ~8 s from
// any spawn): before the CTs can set up on the forward spots (tower 9.3 s, hill 9.4 s, T-side chokes 10-11 s).
import { createGrid } from './gridmap.js';

const NX = 64, NZ = 64;
const G = createGrid(NX, NZ);
const { fill, stairsX, stairsZ, cx0, at, rect } = G;

// ---------------------------------------------------------------- CT side (north)
fill(26, 2, 40, 7, '.');            // CT spawn
fill(28, 3, 28, 3, 'o'); fill(40, 7, 40, 7, 'o');
fill(36, 8, 39, 16, '.');           // CT ramp: straight down onto the plain, near the site
fill(17, 3, 25, 5, '.');            // west lane
fill(17, 6, 19, 16, '.');

// ---------------------------------------------------------------- the plain (cells x 14-49, z 17-35)
fill(14, 17, 49, 35, '.');
// bomb site (cells x 35-44, z 21-28)
fill(37, 28, 40, 28, 'x');          // low wall facing the T side (crouch cover)
fill(36, 22, 37, 22, 'o');          // crates
fill(42, 24, 42, 24, 'o');
fill(44, 25, 44, 26, 'O');          // stack
stairsX(41, 21, 22, 'abc');         // small platform in the site's north-east corner (64)
fill(44, 21, 45, 22, 'd');
fill(47, 22, 47, 25, 'x');          // low wall east of the site
// tower (north-west): platform at 112 with stairs from the west, head-glitch parapet on its south side
stairsX(19, 18, 19, 'abcdef');
fill(25, 18, 27, 20, 'g');
fill(25, 21, 27, 21, 'K');
// hut (south-west): rock walls, two doors, a window on the south side; roof added below
fill(14, 26, 18, 31, '#');
fill(15, 27, 17, 30, '.');
fill(18, 28, 18, 29, '.');          // east door
fill(16, 26, 16, 26, '.');          // north door
fill(16, 31, 16, 31, 'x');          // window sill (lintel below)
// hill (south-east): three terraces of 16
fill(42, 30, 48, 34, 'a'); fill(43, 31, 47, 33, 'b'); fill(44, 32, 46, 32, 'c');
// the rest of the cover
fill(29, 26, 30, 28, '#');          // boulder
fill(22, 24, 22, 24, 'O');          // stacks
fill(48, 19, 48, 19, 'O');
fill(21, 31, 24, 31, 'x');          // low walls
fill(30, 33, 33, 33, 'x');
fill(20, 26, 20, 26, 'o');          // crates
fill(27, 23, 28, 23, 'o');
fill(34, 34, 34, 34, 'o');

// ---------------------------------------------------------------- T side (south)
fill(22, 55, 41, 61, '.');          // T spawn
fill(25, 59, 26, 59, 'o'); fill(38, 60, 38, 60, 'O');
// Gate: out of spawn north, west along a corridor, north again through a 2-cell choke onto the plain
fill(30, 50, 33, 54, '.');
fill(22, 47, 33, 49, '.');
fill(22, 36, 25, 46, '.');
fill(22, 37, 22, 37, '#'); fill(25, 37, 25, 37, '#');
fill(31, 48, 31, 48, 'o');
// Canyon: out of spawn west, a long lane north, a 2-cell mouth onto the plain's south-west
fill(16, 52, 23, 54, '.');
fill(16, 38, 19, 51, '.');
fill(17, 36, 18, 37, '.');
fill(17, 45, 17, 45, 'o');
// East ledge: out of spawn east, north, stairs up to a ledge at 96 above the plain, drop down onto it
fill(42, 55, 49, 58, '.');
fill(46, 47, 49, 54, '.');
stairsZ(46, 49, 41, 'fedcba');      // rows 41 (96) .. 46 (16)
fill(46, 36, 49, 40, 'f');
fill(46, 36, 46, 36, 'h');          // lip on the ledge (cover for whoever is about to drop)

const free = [
  // hut roof (cells x 14-18, z 26-31) at 192..208
  [cx0(14), 192, cx0(26), cx0(19), 208, cx0(32), 'wall'],
  // hut window lintel (cell 16, 31): opening from the sill (40) to 104
  [cx0(16), 104, cx0(31), cx0(17), 192, cx0(32), 'wall'],
];

// areas (first match wins in areaAt: specific ones first)
const areas = {
  site: { name: 'Bomb site', rects: [rect(35, 21, 44, 28)] },
  tower: { name: 'Tower', rects: [rect(19, 18, 27, 21)] },
  hut: { name: 'Hut', rects: [rect(14, 26, 18, 31)] },
  hill: { name: 'Hill', rects: [rect(42, 30, 48, 34)] },
  plain: { name: 'Plain', rects: [rect(14, 17, 49, 35)] },
  ctSpawn: { name: 'CT spawn', rects: [rect(26, 2, 40, 7)] },
  ctRamp: { name: 'CT ramp', rects: [rect(36, 8, 39, 16)] },
  ctWest: { name: 'CT west lane', rects: [rect(17, 3, 25, 5), rect(17, 6, 19, 16)] },
  tSpawn: { name: 'T spawn', rects: [rect(22, 55, 41, 61)] },
  gate: { name: 'Gate', rects: [rect(22, 36, 25, 46), rect(22, 47, 33, 49), rect(30, 50, 33, 54)] },
  canyon: { name: 'Canyon', rects: [rect(17, 36, 18, 37), rect(16, 38, 19, 51), rect(16, 52, 23, 54)] },
  ledge: { name: 'East ledge', rects: [rect(46, 36, 49, 54), rect(42, 55, 49, 58)] },
};

// world position of a cell coordinate (fractional cells allowed)
const w = (cx, cz) => [(cx - NX / 2 + 0.5) * 64, (cz - NZ / 2 + 0.5) * 64];

export const basin = {
  id: 'basin',
  name: 'Basin',
  sun: [1600, 2400, 1100],
  grid: G.grid,
  boxes: [...G.toBoxes(), ...free],
  areas,
  spawns: { attack: [at(26, 58), at(31, 59), at(36, 57), at(40, 60)], defend: [at(29, 4), at(33, 6), at(38, 3)] },
  sites: { A: 'site' },
  // The site sits in the open, so its own edge says nothing about how attackers come in: the entries are the
  // plain's chokepoints instead (T side: where the attackers sweep; CT side: where defenders come from).
  siteEntries: {
    A: [
      { name: 'Gate', pos: w(23.5, 36), side: 'T' },
      { name: 'Canyon', pos: w(17.5, 36), side: 'T' },
      { name: 'East ledge', pos: w(47.5, 36), side: 'T' },
      { name: 'CT ramp', pos: w(37.5, 17), side: 'CT' },
      { name: 'CT west lane', pos: w(18, 17), side: 'CT' },
    ],
  },
  // hold spots: anywhere on the plain within this distance of the site (the far ones are only good if you get there)
  holdMargin: { A: 800 },
  setups: [
    { id: 'gate', name: 'Gate choke vs site wall', player: { hold: at(38, 30), cover: at(30, 25) }, bot: { path: [at(23, 42), at(23, 37), at(24, 34)] } },
    { id: 'ledge', name: 'East ledge drop', player: { hold: at(44, 29), cover: at(48, 18) }, bot: { path: [at(48, 42), at(47, 37)] } },
    { id: 'canyon', name: 'Canyon mouth vs hut', player: { hold: at(22, 28), cover: at(17, 27) }, bot: { path: [at(17, 41), at(17, 36)] } },
  ],
};
