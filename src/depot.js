// "Depot" — an original one-site map for the Bomb site mode (not based on any existing map), small like Pillars:
// 60 x 60 cells of 32 units (gridmap.js). North (-z) is the CT side, south (+z) the T side.
//
//   CT spawn (north-west). Two ways onto the site: the CT hall (straight in, west side) and the back alley (drops
//            in from the north, behind the platform: a second way in for retakes).
//   The site (north-east, 16 x 14 cells): a big double box in the middle (the default plant), a small box by the
//            short entrance, a box on the long side, a corner box, and a raised platform in the back with a parapet
//            (a head-glitch: only the head shows over it).
//   Three T routes from T spawn (south):
//     Long   (east)   a long straight lane with a car halfway, into the site through the long doors. Rifle range;
//                     the lane runs on past the doors into a dead-end pocket (a close off-angle for a CT).
//     Short  (centre) a tight tunnel with a dog-leg, a small pit room, then a 3-wide choke straight into the site.
//                     The fastest way in and the most dangerous: close fights, crouch boxes.
//     Mid    (west)   lower mid, a courtyard with a ledge, then the connector up into the CT hall: a flank behind the
//                     CTs on the site. The connector looks straight down mid: crossing the bottom of mid is a duel
//                     (or a smoke-free gamble). A side link joins the courtyard to the pit, so mid can also split
//                     into short.
//
// Timings at rifle speed: see the README (measured on the nav grid). The CTs reach the site before the Ts reach any
// entrance; the connector is a CT's to take early, and lost if the Ts win mid.
import { createGrid } from './gridmap.js';

const N = 60;
const G = createGrid(N, N, 32);
const { fill, stairsX, at, rect } = G;

// ---------------------------------------------------------------- CT side
fill(14, 1, 21, 10, '.');           // CT spawn
fill(14, 1, 14, 1, 'o'); fill(21, 10, 21, 10, 'o');
fill(22, 6, 31, 9, '.');            // CT hall (4 wide) into the site's west side
fill(22, 1, 37, 3, '.');            // back alley
fill(35, 4, 37, 5, '.');            // ...dropping into the site's north side

// ---------------------------------------------------------------- the site
fill(32, 6, 47, 19, '.');
fill(38, 12, 39, 13, 'O');          // default: the big double box (128, full cover)
fill(40, 12, 40, 13, 'o');          // its step (64: jumpable, crouch cover)
fill(34, 16, 35, 16, 'o');          // short box, by the short entrance
fill(43, 15, 44, 15, 'o');          // long box, facing the long doors
fill(46, 10, 47, 11, 'x');          // corner box (40: low, crouch cover)
fill(32, 13, 32, 14, '#');          // a pier in the west wall: an off-angle for the hall
// the platform: back of the site, 32 up, stairs on its west end, a parapet (80) on its south edge. Standing on it
// you see over the parapet with your head only (eye at 96, parapet at 80): a head-glitch on the whole site.
stairsX(41, 6, 8, 'ab');
fill(43, 6, 47, 8, 'b');
fill(43, 9, 47, 9, 'e');

// ---------------------------------------------------------------- long
fill(48, 15, 49, 17, '.');          // the long doors (3 wide)
fill(50, 12, 54, 41, '.');          // the lane (5 wide); z 12-14 is the pocket past the doors
fill(51, 27, 52, 28, 'O');          // the car
fill(54, 34, 54, 35, 'o');          // a crate against the east wall near the bottom
fill(47, 38, 49, 41, '.');          // the lane's mouth from T spawn

// ---------------------------------------------------------------- short
fill(36, 20, 38, 22, '.');          // the choke into the site (3 wide)
fill(32, 23, 40, 29, '.');          // the pit
fill(39, 27, 40, 28, 'o');          // a crate in the pit
fill(37, 30, 39, 30, '.');          // the pit's south door...
fill(31, 31, 39, 33, '.');          // ...the dog-leg (hides the pit and the site from T spawn)...
fill(31, 34, 33, 37, '.');          // ...and the tunnel, north from T spawn
fill(28, 24, 31, 26, '.');          // the link: courtyard <-> pit (3 wide)

// ---------------------------------------------------------------- mid
fill(22, 10, 24, 21, '.');          // the connector, from the CT hall down to the courtyard
fill(18, 22, 27, 33, '.');          // the courtyard
fill(21, 27, 22, 28, 'O');          // a block in the courtyard (breaks the long mid line)
fill(25, 22, 27, 23, 'b');          // the ledge (32 up) in the courtyard's north-east corner
fill(25, 24, 27, 24, 'a');          // ...its steps
fill(22, 34, 25, 43, '.');          // lower mid (south to T spawn)
fill(26, 41, 29, 43, '.');          // the cross: lower mid <-> T spawn (seen from the connector top)

// ---------------------------------------------------------------- T side
fill(30, 38, 46, 50, '.');          // T spawn
fill(37, 42, 38, 43, 'O');

const areas = {
  site: { name: 'Bomb site', rects: [rect(33, 6, 47, 19)] },
  ctSpawn: { name: 'CT spawn', rects: [rect(14, 1, 21, 10)] },
  hall: { name: 'CT hall', rects: [rect(22, 6, 31, 9)] },
  alley: { name: 'Back alley', rects: [rect(22, 1, 37, 5)] },
  long: { name: 'Long', rects: [rect(48, 12, 54, 41)] },
  short: { name: 'Short', rects: [rect(36, 20, 38, 22)] },
  pit: { name: 'Pit', rects: [rect(32, 23, 40, 29), rect(28, 24, 31, 26)] },
  tunnel: { name: 'Tunnel', rects: [rect(31, 30, 39, 33), rect(31, 34, 33, 37)] },
  connector: { name: 'Connector', rects: [rect(22, 10, 24, 21)] },
  mid: { name: 'Mid', rects: [rect(18, 22, 27, 33)] },
  lowerMid: { name: 'Lower mid', rects: [rect(22, 34, 29, 43)] },
  tSpawn: { name: 'T spawn', rects: [rect(30, 38, 46, 50), rect(47, 38, 49, 41)] },
};

export const depot = {
  id: 'depot',
  name: 'Depot',
  sun: [1600, 2600, -1100],
  grid: G.grid,
  boxes: G.toBoxes(),
  areas,
  spawns: { attack: [at(36, 49), at(40, 49), at(43, 48), at(33, 48)], defend: [at(20, 4), at(20, 7), at(19, 2)] },
  sites: { A: 'site' },
  siteEntries: {
    A: [
      { name: 'Long doors', pos: at(48, 16), side: 'T' },
      { name: 'Short', pos: at(37, 21), side: 'T' },
      { name: 'CT hall', pos: at(31, 8), side: 'CT' },
      { name: 'Back alley', pos: at(36, 5), side: 'CT' },
    ],
  },
  // duel setups (Duel mode): player.hold / cover on the CT side, the bot's path from the T side
  setups: [
    { id: 'long', name: 'Long doors', player: { hold: at(45, 13), cover: at(45, 17) }, bot: { path: [at(52, 30), at(51, 18)] } },
    { id: 'short', name: 'Short choke', player: { hold: at(36, 13), cover: at(33, 17) }, bot: { path: [at(33, 26), at(37, 23)] } },
    { id: 'mid', name: 'Connector vs mid', player: { hold: at(23, 11), cover: at(26, 8) }, bot: { path: [at(19, 30), at(23, 25)] } },
  ],
};
