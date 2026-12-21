// Helpers for maps built on a cell grid (see basin.js): rock everywhere, then rooms and lanes carved out with a
// height code per cell, merged into boxes. Same height codes as quarry.js.
export const CELL = 64;
export const S = CELL;
export const ROCK = 288;
export const H = { '#': ROCK, '.': 0, a: 16, b: 32, c: 48, d: 64, e: 80, f: 96, g: 112, h: 128,
  x: 40, o: 64, O: 128, K: 152, k: 176 };
const KIND = (ch) => ch === '#' ? 'wall' : 'oOxkK'.includes(ch) ? 'cover' : 'plat';

// S: cell size in units (64 by default; pillars.js uses 32 for a smaller map with the same layout)
export function createGrid(NX, NZ, S = CELL) {
  const grid = Array.from({ length: NZ }, () => Array(NX).fill('#'));
  // fill cells [x0..x1] x [z0..z1] inclusive
  const fill = (x0, z0, x1, z1, ch) => { for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) grid[z][x] = ch; };
  // stairs: one code per consecutive column (stairsX) or row (stairsZ)
  const stairsX = (x0, z0, z1, codes) => codes.split('').forEach((ch, i) => fill(x0 + i, z0, x0 + i, z1, ch));
  const stairsZ = (x0, x1, z0, codes) => codes.split('').forEach((ch, i) => fill(x0, z0 + i, x1, z0 + i, ch));
  const cx0 = (c) => (c - NX / 2) * S;                         // cell edge -> world (x uses NX, z uses NZ: square grids)
  const at = (cx, cz) => [(cx - NX / 2 + 0.5) * S, (cz - NZ / 2 + 0.5) * S]; // cell centre -> world [x, z]
  const rect = (x0, z0, x1, z1) => [cx0(x0), cx0(z0), cx0(x1 + 1), cx0(z1 + 1)]; // cell rect (inclusive) -> world
  function toBoxes() {
    const used = Array.from({ length: NZ }, () => Array(NX).fill(false));
    const out = [[-NX / 2 * S, -64, -NZ / 2 * S, NX / 2 * S, 0, NZ / 2 * S, 'floor']];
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
  return { grid, fill, stairsX, stairsZ, cx0, at, rect, toBoxes };
}
