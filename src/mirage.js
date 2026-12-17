// "Mirage" — a grey-boxed de_mirage built from the real map data in your CS2 install
// (maps/de_mirage/world_physics.vmdl_c collision mesh + maps/de_mirage.nav navmesh, see tools/extract_mirage.py).
// Only original boxes are drawn (no Valve map assets). Coordinates are Source's x / -y / z, shifted so the floors
// sit near 0: game X = source X, game Z = -source Y, game Y = source Z + 110.
// Same orientation as Mirage's radar: T Spawn right-middle, CT Spawn bottom-left, A Site bottom-centre (Palace
// top-right, A Ramp / T Roof above it, Connector to its left), B Site top-left (Market below, B Apartments / T
// Apartments around it), Mid in the centre (Top Mid right, Catwalk / Window / Underpass left), Back Alley along the
// top. Floors, walls and cover boxes come from the map's collision/nav data; areas, spawns, sites and the duel
// setups below are placed on the real callouts.
import { mirageBoxes } from './mirage_data.js';

export const mirage = {
  id: 'mirage',
  name: 'Mirage (greybox)',
  sun: [900, 2200, 800],
  boxes: mirageBoxes,
  // named areas (game X/Z rectangles: [minX, minZ, maxX, maxZ]; specific callouts first where they overlap)
  areas: {
    ticket: { name: 'Ticket Booth', rects: [[-660, 2020, -430, 2250]] },
    triple: { name: 'Triple Box', rects: [[-620, 1980, -380, 2200]] },
    firebox: { name: 'Firebox', rects: [[-380, 2060, -150, 2300]] },
    connector: { name: 'Connector', rects: [[-900, 880, -500, 1350]] },
    window: { name: "Window / Sniper's Nest", rects: [[-1350, 550, -1000, 900]] },
    market: { name: 'Market', rects: [[-2300, 250, -1700, 800]] },
    catwalk: { name: 'Catwalk', rects: [[-1400, -500, -950, 50]] },
    underpass: { name: 'Underpass', rects: [[-1300, -150, -800, 120]] },
    jungle: { name: 'Jungle / Stairs', rects: [[-1150, 1150, -40, 1500]] },
    arches: { name: 'B Short / Arches', rects: [[-1700, -700, -1200, 250]] },
    bApartments: { name: 'B Apartments', rects: [[-2600, -1000, -1600, -650], [-2900, -650, -2480, 800]] },
    palace: { name: 'Palace', rects: [[600, 1950, 1150, 2500]] },
    aRamp: { name: 'A Ramp / T Roof', rects: [[-40, 1200, 1050, 2050]] },
    topMid: { name: 'Top Mid', rects: [[0, 200, 500, 700]] },
    mid: { name: 'Mid', rects: [[-1150, 150, 350, 750]] },
    ctSpawn: { name: 'CT spawn', rects: [[-1950, 1150, -1400, 2050]] },
    tApts: { name: 'T Apartments', rects: [[-20, -900, 600, -500]] },
    tSpawn: { name: 'T spawn', rects: [[1050, 150, 1460, 820]] },
    aSite: { name: 'A site', rects: [[-820, 1500, -40, 2450]] },
    ctRamp: { name: 'CT Ramp', rects: [[-1400, 2200, -40, 2700]] },
    bSite: { name: 'B site', rects: [[-2480, -650, -1700, 150]] },
  },
  spawns: {
    attack: [[1248, 512], [1312, 576], [1184, 576], [1152, 480], [1120, 544]],
    defend: [[-1568, 1760], [-1632, 1824], [-1504, 1728], [-1664, 1920], [-1760, 1856]],
  },
  sites: { A: 'aSite', B: 'bSite' },
  // duel setups: player.hold = holding an angle, player.cover = hidden behind cover; bot.path = hidden home -> peek.
  setups: [
    { id: 'aramp', name: 'A Ramp into A', player: { hold: [-432, 2032], cover: [-592, 2224] }, bot: { path: [[596, 1488], [532, 1552], [432, 1584], [212, 1580], [172, 1584], [44, 1712], [44, 1836]] } },
    { id: 'palace', name: 'Palace onto A', player: { hold: [-364, 1900], cover: [-592, 1808] }, bot: { path: [[688, 2288], [144, 2260], [108, 2256], [108, 2224]] } },
    { id: 'connector', name: 'Connector onto A', player: { hold: [-84, 2128], cover: [-236, 2192] }, bot: { path: [[-656, 1132], [-596, 1584], [-592, 1620]] } },
    { id: 'mid', name: 'Mid (Top Mid peek)', player: { hold: [-688, 876], cover: [-560, 1004] }, bot: { path: [[528, -468], [492, -464], [364, -336], [304, 108], [172, 428]] } },
    { id: 'bapps', name: 'B Apartments exit', player: { hold: [-1776, -592], cover: [-1648, -464] }, bot: { path: [[-2384, 84], [-2348, 80], [-2260, -144]] } },
    { id: 'bmarket', name: 'Market onto B', player: { hold: [-1836, -624], cover: [-1584, -624] }, bot: { path: [[-2224, 468], [-2260, 464], [-2324, 336], [-2324, 240], [-2096, -144]] } },
  ],
};

export const at = (x, z) => [x, z];
