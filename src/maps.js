import * as THREE from './three.js';
import { quarry } from './quarry.js';
import { basin } from './basin.js';

// Original grey-box training maps. Boxes: [minX,minY,minZ, maxX,maxY,maxZ, kind]
// kind: floor | wall | cover | plat | mark (visual only)

const W = 'wall', C = 'cover', P = 'plat', F = 'floor';

const yard = {
  id: 'yard',
  name: 'Yard',
  sun: [900, 1600, 500],
  boxes: [
    [-1232, -64, -1432, 1232, 0, 1432, F],
    // outer walls
    [-1264, 0, -1432, -1200, 320, 1432, W],
    [1200, 0, -1432, 1264, 320, 1432, W],
    [-1264, 0, -1464, 1264, 320, -1400, W],
    [-1264, 0, 1400, 1264, 320, 1464, W],
    // centre block with mid door
    [-600, 0, -350, -80, 224, 350, W],
    [80, 0, -350, 600, 224, 350, W],
    [-80, 176, -350, 80, 224, -310, W], // door lintel (south)
    // left lane
    [-1000, 0, 1000, -640, 192, 1080, W],      // north wall chunk (setup Long)
    [-1050, 0, -1150, -900, 96, -1070, C],     // player cover (Long)
    [-1000, 0, -50, -900, 192, 50, C],         // pillar
    [-760, 0, -900, -660, 96, -860, C],        // player cover (Pillar)
    // right lane
    [600, 0, -900, 900, 192, -860, W],         // close corner wall
    [850, 0, -1080, 950, 96, -1040, C],        // player cover (Close)
    [640, 0, -150, 780, 120, -100, C],         // player cover (Platform)
    // platform (north-east) with parapet, back cover and stairs
    [700, 0, 800, 1200, 112, 1400, P],
    [700, 112, 800, 990, 152, 824, W],
    [700, 112, 1100, 900, 240, 1140, W],
    // mid boxes north side
    [160, 0, 980, 300, 72, 1080, C],
    [-260, 0, 560, -140, 56, 640, C],
  ],
  // duel setups. player.hold = holding an angle; player.cover = hidden, must peek.
  // bot.path: from hidden home to exposed peek spot (last point). Bot "holds" the last point.
  setups: [
    { id: 'long', name: 'Long lane', player: { hold: [-1100, -1250], cover: [-980, -1250] }, bot: { path: [[-820, 1200], [-1080, 1200]] } },
    { id: 'mid', name: 'Mid door', player: { hold: [0, -1200], cover: [200, -1200] }, bot: { path: [[250, 1150], [0, 1150]] } },
    { id: 'close', name: 'Close corner', player: { hold: [1050, -1150], cover: [850, -1150] }, bot: { path: [[750, -700], [1000, -700]] } },
    { id: 'plat', name: 'Platform (head-glitch)', player: { hold: [900, -250], cover: [700, -250] }, bot: { path: [[800, 1250], [960, 1200], [850, 860]] } },
    { id: 'pillar', name: 'Pillar swing', player: { hold: [-950, -850], cover: [-700, -1000] }, bot: { path: [[-950, 120], [-760, 120]] } },
  ],
};
// stairs up to the platform (x 1000..1200, rising toward +z)
for (let i = 0; i < 7; i++) yard.boxes.push([1000, 0, 632 + 24 * i, 1200, 16 * (i + 1), 800, P]);

const range = {
  id: 'range',
  name: 'Range',
  sun: [600, 1400, -300],
  boxes: [
    [-632, -64, -232, 632, 0, 1432, F],
    [-664, 0, -232, -600, 320, 1432, W],
    [600, 0, -232, 664, 320, 1432, W],
    [-664, 0, -264, 664, 320, -200, W],
    [-664, 0, 1400, 664, 320, 1464, W],
    [-500, 0, 1000, 500, 450, 1040, 'spray'],
    // distance markers (5 / 10 / 15 / 20 m from the spray wall)
    [-500, 0, 1000 - 197 - 2, 500, 0.6, 1000 - 197 + 2, 'mark'],
    [-500, 0, 1000 - 394 - 2, 500, 0.6, 1000 - 394 + 2, 'mark'],
    [-500, 0, 1000 - 591 - 2, 500, 0.6, 1000 - 591 + 2, 'mark'],
    [-500, 0, 1000 - 787 - 2, 500, 0.6, 1000 - 787 + 2, 'mark'],
    // low cover for the strafe lane
    [-560, 0, 200, -440, 48, 260, C],
    [440, 0, 200, 560, 48, 260, C],
  ],
  setups: [],
};

// Aim range: one shooter at the south end, targets spread in front of it (all inside its view cone, 8 to 40 m away,
// some up on platforms, some strafing). Used by spectate "Aim calibration" (aimcal.js).
const aimrange = {
  id: 'aimrange',
  name: 'Aim range',
  sun: [700, 1600, -500],
  boxes: [
    [-1500, -64, -1400, 1500, 0, 800, F],
    [-1532, 0, -1400, -1468, 320, 800, W],
    [1468, 0, -1400, 1532, 320, 800, W],
    [-1532, 0, -1432, 1532, 320, -1368, W],
    [-1532, 0, 768, 1532, 420, 832, W],
    // shooter's spot: a low step to stand on
    [-80, 0, -1180, 80, 8, -1020, P],
    // platforms for raised targets
    [300, 0, -560, 420, 64, -440, P],
    [-780, 0, 120, -620, 160, 280, P],
    [880, 0, 220, 1040, 112, 380, P],
    // strafe lanes (visual) and low crates that don't block the view
    [-560, 0, -220, -40, 0.6, -180, 'mark'],
    [-320, 0, 580, 320, 0.6, 620, 'mark'],
    [-1000, 0, -470, -440, 0.6, -430, 'mark'],
    [460, 0, -60, 960, 0.6, -20, 'mark'],
    [-160, 0, -300, -100, 32, -240, C],
    [520, 0, 300, 600, 40, 360, C],
    [-1100, 0, 450, -1000, 48, 520, C],
  ],
  setups: [],
  // the shooter and its targets: still ones stand at [x, z]; moving ones strafe along x between x0 and x1 at z
  aim: {
    shooter: [0, -1100],
    targets: [
      { name: 'Near left', at: [-320, -760] },
      { name: 'Crate right', at: [360, -500] },
      { name: 'Strafer mid', strafe: [-540, -60, -200] },
      { name: 'Far right', at: [620, 420] },
      { name: 'Platform left', at: [-700, 200] },
      { name: 'Strafer left', strafe: [-980, -460, -450] },
      { name: 'Platform right', at: [960, 300] },
      { name: 'Strafer far', strafe: [-300, 300, 600] },
      { name: 'Wide right', at: [1100, -700] },
      { name: 'Strafer right', strafe: [480, 940, -40] },
    ],
  },
};

// Lane: a straight open corridor for AI duels (ai/). Two bots spawn facing each other on the centre line, 5 to 40 m
// apart (aiDuel.spawn), and fight; nothing to hide behind, 25 m wide so there's room to strafe.
const lane = {
  id: 'lane',
  name: 'Lane',
  sun: [600, 1500, -400],
  boxes: [
    [-500, -64, -1100, 500, 0, 1100, F],
    [-532, 0, -1132, -500, 256, 1132, W],
    [500, 0, -1132, 532, 256, 1132, W],
    [-532, 0, -1132, 532, 256, -1100, W],
    [-532, 0, 1100, 532, 256, 1132, W],
    // distance marks every 5 m from the centre (visual only)
    ...[-4, -3, -2, -1, 0, 1, 2, 3, 4].map(i => [-500, 0, i * 197 - 2, 500, 0.6, i * 197 + 2, 'mark']),
  ],
  setups: [],
};

export const MAPS = { yard, quarry, basin, range, aimrange, lane };
export const DUEL_MAPS = ['yard', 'quarry', 'basin'];

const COLORS = {
  floor: 0x5d6672, wall: 0xb9ab8f, cover: 0x9a6b3f, plat: 0x7d8691, spray: 0xe8e8e4, mark: 0xffd34d,
};

let gridTex = null;
function gridTexture() {
  if (gridTex) return gridTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,0,0,0.10)'; g.lineWidth = 2;
  for (let i = 64; i < 256; i += 64) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
  }
  g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 4;
  g.strokeRect(0, 0, 256, 256);
  gridTex = new THREE.CanvasTexture(c);
  gridTex.wrapS = gridTex.wrapT = THREE.RepeatWrapping;
  gridTex.colorSpace = THREE.SRGBColorSpace;
  gridTex.anisotropy = 8;
  return gridTex;
}

function boxGeometry(sx, sy, sz) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  const uv = g.attributes.uv;
  const dims = [[sz, sy], [sz, sy], [sx, sz], [sx, sz], [sx, sy], [sx, sy]]; // px nx py ny pz nz
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] / 128, uv.getY(i) * dims[f][1] / 128);
    }
  }
  return g;
}

export function buildMap(def, world, scene) {
  world.clear();
  const group = new THREE.Group();
  const mats = {};
  const mat = (kind) => mats[kind] ||= new THREE.MeshStandardMaterial({
    color: COLORS[kind] ?? 0x999999, map: kind === 'mark' ? null : gridTexture(), roughness: 0.92, metalness: 0,
  });
  for (const [x0, y0, z0, x1, y1, z1, kind] of def.boxes) {
    if (kind !== 'mark') world.add([x0, y0, z0], [x1, y1, z1], { kind });
    const m = new THREE.Mesh(boxGeometry(x1 - x0, y1 - y0, z1 - z0), mat(kind));
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    m.castShadow = kind !== F && kind !== 'mark';
    m.receiveShadow = true;
    group.add(m);
  }
  scene.add(group);
  return group;
}

// Checks that each duel setup behaves as intended (bot hidden at home, visible at peek, etc).
export function validateSetups(def, world) {
  const eye = (x, z) => new THREE.Vector3(x, world.groundHeight(x, z) + 64, z);
  const out = [];
  for (const s of def.setups) {
    const home = s.bot.path[0], peek = s.bot.path[s.bot.path.length - 1];
    const ph = eye(...s.player.hold), pc = eye(...s.player.cover);
    const checks = {
      'hold sees peek': world.los(ph, eye(...peek)),
      'hold blind to home': !world.los(ph, eye(...home)),
      'cover blind to peek': !world.los(pc, eye(...peek)),
    };
    for (const [k, ok] of Object.entries(checks)) if (!ok) out.push(`${s.id}: ${k} FAILED`);
  }
  // site-round spawns: neither side may see the other's spawn
  if (def.spawns) for (const a of def.spawns.attack) for (const d of def.spawns.defend)
    if (world.los(eye(...a), eye(...d))) out.push(`spawns ${a} and ${d} see each other`);
  return out;
}
