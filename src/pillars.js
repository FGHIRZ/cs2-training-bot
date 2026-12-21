// "Pillars" — the user's own one-site map (drawn by the user, 2026-12-18), built on a 64-unit cell grid
// (gridmap.js) of 32-unit cells (the first version, at 64, was far too big). 1 pixel of the drawing ≈ 4 units:
// cell x = (px - 30) / 8, cell z = (py - 110) / 8.
//
//   west:   CT spawn, a narrow corridor into the site room
//   centre: the site room: the bomb site with four pillars and a crate, a wall block on its north wall. Its east
//           side is open onto a gap (with a box) between it and a big central block
//   east:   T spawn (a wide diamond-shaped area). Two lanes go around the central block to the gap: the north lane
//           (wide) and the south lane (narrower)
//
// Timings at rifle speed (215 u/s): see the README (measured on the nav grid).
// The drawing's tilted crate is axis-aligned here, and the round pillars are square (the map is made of boxes).
import { createGrid } from './gridmap.js';

const N = 72;
const G = createGrid(N, N, 32); // 32-unit cells: half the size of the drawing at 8 units a pixel
const { fill, at, rect } = G;

// ---------------------------------------------------------------- CT side (west)
fill(2, 13, 6, 24, '.');            // CT spawn
fill(7, 17, 18, 19, '.');           // CT corridor (3 cells, 96 units wide)

// ---------------------------------------------------------------- site room
fill(19, 7, 35, 28, '.');
fill(16, 20, 18, 28, '.');          // the room's south-west part reaches further west
fill(29, 7, 31, 10, '#');           // wall block on the north wall
fill(23, 13, 24, 14, '#');          // pillars
fill(32, 13, 33, 14, '#');
fill(22, 21, 23, 22, '#');
fill(33, 22, 34, 23, '#');
fill(27, 23, 29, 24, 'o');          // crate on the site (64 high: crouch cover, head-high standing)

// ---------------------------------------------------------------- the gap, the lanes, the central block
fill(36, 6, 39, 34, '.');           // gap between the room and the block (the north wall steps up to the lane)
fill(37, 5, 39, 5, '.');
fill(38, 4, 39, 4, '.');
fill(37, 17, 38, 18, 'O');          // box in the gap (128: full cover)
fill(40, 3, 51, 11, '.');           // north lane
fill(36, 29, 51, 34, '.');          // south lane
fill(40, 21, 40, 28, '.');          // the block's slanted sides: narrower at its south end
fill(51, 21, 51, 28, '.');

// ---------------------------------------------------------------- T side (east): diamond-shaped spawn area
for (let z = 3; z <= 34; z++) {
  const xr = z <= 18 ? Math.floor(57 + 0.53 * (z - 2.25)) : Math.floor(65 - 0.84 * (z - 19.4));
  fill(52, z, Math.max(52, xr), z, '.');
}

const areas = {
  site: { name: 'Bomb site', rects: [rect(22, 12, 35, 24)] },
  ctSpawn: { name: 'CT spawn', rects: [rect(2, 13, 6, 24)] },
  ctCorridor: { name: 'CT corridor', rects: [rect(7, 17, 18, 19)] },
  north: { name: 'North lane', rects: [rect(40, 3, 51, 11)] },
  south: { name: 'South lane', rects: [rect(36, 29, 51, 34)] },
  gap: { name: 'Gap', rects: [rect(36, 3, 39, 28)] },
  room: { name: 'Site room', rects: [rect(16, 7, 35, 28)] },
  tSpawn: { name: 'T spawn', rects: [rect(52, 3, 66, 34)] },
};

export const pillars = {
  id: 'pillars',
  name: 'Pillars',
  sun: [-1400, 2400, 900],
  grid: G.grid,
  boxes: G.toBoxes(),
  areas,
  spawns: { attack: [at(59, 16), at(60, 19), at(58, 22), at(61, 13)], defend: [at(4, 16), at(4, 19), at(4, 22)] },
  sites: { A: 'site' },
  // the site's east side is one long open edge: name its approaches instead (the lane mouths into the gap)
  siteEntries: {
    A: [
      { name: 'North lane', pos: at(39, 8), side: 'T' },
      { name: 'South lane', pos: at(39, 31), side: 'T' },
      { name: 'CT corridor', pos: at(17, 18), side: 'CT' },
    ],
  },
  holdMargin: { A: 400 },
  // duel setups (Duel mode): player.hold / cover on the CT side, the bot's path from the T side
  setups: [
    { id: 'north', name: 'North lane vs site', player: { hold: at(24, 17), cover: at(22, 17) }, bot: { path: [at(47, 7), at(38, 6)] } },
    { id: 'south', name: 'South lane vs pillar', player: { hold: at(34, 24), cover: at(32, 24) }, bot: { path: [at(48, 32), at(37, 31)] } },
  ],
};
