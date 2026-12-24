import * as THREE from './three.js';
import { DT, MOVE, WEAPONS, BOT_PRESETS, DEFAULT_SETTINGS, YAW_DEG_PER_COUNT, UNITS_PER_M, AIM_PUNCH, FIRE_RANGE, PENETRATION } from './config.js';
import { World, Body, dirFromAngles, anglesTo } from './physics.js';
import { MAPS, buildMap, validateSetups, moveBox } from './maps.js';
import { dressMap, roomFor } from './rooms.js';
import { Briefing } from './brief.js';
const LANE_APPROACHES = { hold: 'holds deep', offAngle: 'holds an off-angle', tight: 'tight-peeks', wide: 'wide-peeks', bait: 'baits, then peeks the other side', slow: 'clears slowly', fast: 'clears fast' };
import { AimCalibration } from './aimcal.js';
import { DemoRecorder } from './demo.js';
import { AimTest } from './aimtest/drills.js';
import { Drill } from './drills.js';
import { AimCheck } from './aimcheck.js';
import { SensCal } from './senscal.js';
import { FullDrill } from './fulldrill.js';
import { SprayLadder, VIEW_RECOIL } from './sprayladder.js';
import { loadProfile, installProfile } from './aimtest/profile.js';
import { WeaponState, evaluateDamage, addFlinch } from './weapon.js';
import { penetrateSurface } from './ballistics.js';
import { HitboxRig } from './hitboxes.js';
import { Bot } from './bot/index.js';
import { STYLE_NAMES } from './bot/movement.js';
import { NavGrid } from './nav/navgrid.js';
import { Visibility } from './nav/visibility.js';
import { computeGeometry, siteAnalysis } from './meta/geometry.js';
import { HeatMap, LAYERS, ThreatView } from './meta/heatmap.js';
import { inArea } from './meta/geometry.js';
import { Knowledge } from './bot/knowledge.js';
import { siteContext } from './bot/behaviors/site.js';
import { HoldBehavior } from './bot/behaviors/hold.js';
import { ClearBehavior } from './bot/behaviors/clear.js';
import { pickSoft } from './bot/behaviors/site.js';
import { Learner } from './meta/learner.js';
import { MetaLab } from './meta/lab.js';
import { Online, cleanRoom, newRoom } from './net/online.js';
import { Sound } from './audio.js';
import { initMenu, applyCrosshair } from './ui.js';
import { STRETCH } from './cfgimport.js';
import { preloadWeapons, createWeaponMesh, CONV } from './weapons.js';
import { preloadAgents, createAgentFigure, agentForColor } from './agents.js';
import { preloadViewmodel, viewmodelLoaded, createViewmodel, viewmodelClip } from './viewmodel.js';

const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180;
const _vmMuzzle = new THREE.Vector3(); // scratch: CS2 viewmodel gun muzzle position
// CS2 FOVs use Source's convention: horizontal at 4:3, expanding horizontally on wider screens (vertical constant).
// fov 90 (game camera) -> 73.74° vertical; viewmodel_fov 60 (first-person viewmodel) -> 46.83° vertical.
const FOV_V = 2 * Math.atan(Math.tan(45 * D2R) * 0.75) / D2R;
const VM_FOV_V = 2 * Math.atan(Math.tan(30 * D2R) * 0.75) / D2R;
const STORE = 'duelTrainer.settings.v1';
// Side balance in site rounds. The AK-47 kills with one headshot through a helmet (36 x 4 x 0.775 = 111), the
// M4A4 doesn't (33 x 4 x 0.7 = 92), so with full armour on both sides Ts won ~61% (both sides with AKs: ~52%).
// Like a T economy that can't always afford it, each T buys a helmet with this chance: at 0.3 Ts won 49.7% over
// ~700 rounds (Basin 1v1 / 3v3 / 5v5, Quarry 3v3). No helmets at all: Ts ~42%.
const T_HELMET = 0.3;
// Bomb site mode (you vs bots): seconds to plant from the round start, to plant, until it goes off, to defuse
const BOMB = { plantWindow: 60, plant: 3, timer: 30, defuse: 5 };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
// the hold spot closest to a position (post-plant: the planter holds near the bomb)
const nearestSpot = (spots, vis, pos) => {
  let best = spots[0], bd = Infinity;
  for (const s of spots) { const p = vis.pos(s.k), d = (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 + ((p.y - pos.y) * 3) ** 2; if (d < bd) { bd = d; best = s; } }
  return best;
};
const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
const fmtMs = (s) => isNaN(s) ? '—' : Math.round(s * 1000) + ' ms';
const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';

function merge(base, over) {
  for (const k of Object.keys(over || {})) {
    if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) merge(base[k], over[k]);
    else if (k in base) base[k] = over[k];
  }
  return base;
}

function newStats() {
  return {
    duel: { rounds: 0, won: 0, lost: 0, draws: 0, kills: 0, deaths: 0, hsKills: 0, reactions: [], firstShots: 0, firstHits: 0, ttks: [], shots: 0, hits: 0, heads: 0 },
    spray: { groups: [] },
    strafe: { shots: 0, accurate: 0, hits: 0, heads: 0, kills: 0, speeds: [], stops: [] },
  };
}

class Player {
  constructor(world) {
    this.body = new Body(world);
    this.yaw = 180; this.pitch = 0;
    this.aimPunch = 0; // incoming aim punch (degrees of upward pitch kick), decays on its own
    this.alive = true; this.health = 100; this.armor = 100; this.helmet = true;
    this.weapons = {};
    for (const id of Object.keys(WEAPONS)) this.weapons[id] = new WeaponState(WEAPONS[id]);
    this.primary = 'rifle'; this.current = 'rifle'; this.lastWeapon = 'pistol';
    this.eyeSmooth = MOVE.standEye;
    this.rig = new HitboxRig();
  }
  get weapon() { return this.weapons[this.current]; }
  eyePos(out = new THREE.Vector3()) { return out.copy(this.body.pos).setY(this.body.pos.y + this.body.eye); }
  hitRig() { return this.rig.update(this.body.pos, this.yaw); }
  // centre of a CS2 hitbox capsule (0 = head_0, 5 = spine_2)
  capCentre(i, out = new THREE.Vector3()) { const c = this.hitRig().caps[i]; return out.addVectors(c.a, c.b).multiplyScalar(0.5); }
  headPos(out) { return this.capCentre(0, out); }
  chestPos(out) { return this.capCentre(5, out); }
  spawn(x, z, yaw, pitch = 0) {
    this.body.place(x, z);
    this.yaw = yaw; this.pitch = pitch;
    this.aimPunch = 0;
    this.alive = true; this.health = 100; this.armor = 100;
    for (const w of Object.values(this.weapons)) w.reset();
    this.eyeSmooth = MOVE.standEye;
  }
}

class Game {
  constructor() {
    this.settings = merge(structuredClone(DEFAULT_SETTINGS), this.loadStored());
    if (this.settings.fullStart === 'B') this.settings.fullStart = 'A'; // a Full drill step that's gone
    if (this.settings.stretch === true) this.settings.stretch = '4:3'; // it was a checkbox
    this.canvas = $('view');
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.autoClear = false;

    this.demo = new DemoRecorder(this); // duel demos (demo.js)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xa9bccd);
    this.scene.fog = new THREE.Fog(0xa9bccd, 3500, 9000);
    // CS2 FOV: 90° horizontal at 4:3 == 73.74° vertical (all modes: duel, spray, strafe, spectate, online)
    this.camera = new THREE.PerspectiveCamera(FOV_V, 1, 2, 12000);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.hemi = new THREE.HemisphereLight(0xe4ecf7, 0x51473b, 1.1)); // both lights: colours set by the room (rooms.js)
    const sun = this.sun = new THREE.DirectionalLight(0xfff1dc, 2.0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -1700, right: 1700, top: 1700, bottom: -1700, near: 10, far: 5000 });
    sun.shadow.bias = -0.0005;
    this.scene.add(sun, sun.target);

    this.world = new World();
    this.player = new Player(this.world);
    this.bots = [];
    this.sound = new Sound();
    this.sound.setVolume(this.settings.volume);
    this.decals = []; this.tracers = [];
    this.keys = new Set();
    this.mouseDown = false; this.clickQueued = false; this.mouseRightDown = false; this.stabQueued = false; this.jumpQueuedAt = -1;
    this.now = 0; this.acc = 0; this.paused = true; this.frozen = false;
    this.stats = newStats();
    this.kick = 0; this.flashT = 0;
    // spectate: camera is 'A' / 'B' (a bot's POV) or 'free'
    this.specView = 'free'; this.slow = false;
    this.xray = true; this.losLines = true; this.showNav = false; // free-camera overlays, toggled with X / L / N
    this.heatLayer = -1; // H cycles the map-metric heat maps (free camera)
    this.threatOf = null; // K: draw this bot's threat map ('A' | 'B' | null)
    this.meta = null; this.metaProgress = 0;
    this.lab = new MetaLab(this);
    this.fc = { pos: new THREE.Vector3(0, 400, 0), yaw: 0, pitch: -30 };

    // online: an invite link (?room=CODE) opens straight on the online mode with that room filled in
    this.net = null; this.netError = '';
    const invited = cleanRoom(new URLSearchParams(location.search).get('room'));
    this.room = invited || newRoom();
    if (invited) this.settings.mode = 'online';
    installProfile(loadProfile()); // your measured aim: the "You" bot level (before the menu reads the presets)
    for (const k of ['botPreset', 'specA', 'specB']) if (this.settings[k] === 'you' && !BOT_PRESETS.you) this.settings[k] = 'medium';
    if (this.settings.specRounds === 'ai') this.settings.specRounds = 'site'; // the trained-AI duel was removed
    delete this.settings.aiOpp;
    try { localStorage.removeItem('duelTrainer.ai.v2'); } catch { /* private mode */ }

    this.buildViewmodel();
    this.bindInput();
    initMenu(this);
    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.startMode(this.settings.mode);
    this.renderMenuStats();
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  }

  // ---------------------------------------------------------------- settings
  loadStored() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
  saveSettings() { try { localStorage.setItem(STORE, JSON.stringify(this.settings)); } catch { /* private mode */ } }
  botParams() {
    const pr = this.settings.botPreset;
    if (pr === 'hardpro') return BOT_PRESETS[this.duelLevel || 'hard']; // Hard / Pro: switches every round (startRound)
    return pr === 'custom' ? this.settings.bot : BOT_PRESETS[pr] || BOT_PRESETS.medium;
  }
  duelLevelName() { const pr = this.settings.botPreset === 'hardpro' ? this.duelLevel || 'hard' : this.settings.botPreset; return pr[0].toUpperCase() + pr.slice(1); }
  applySettings() {
    applyCrosshair(this.settings.crosshair);
    this.sound.setVolume(this.settings.volume);
    if (this.mode === 'duel') for (const b of this.bots) b.p = this.botParams();
    if (this.mode === 'spec') for (const b of this.bots) { b.p = this.specParams(b.team); b.spray.build(b.weapon.def.pattern, b.p); }
    this.drawPattern();
  }
  resetStats() { this.stats = newStats(); }
  duelMap() { return MAPS[this.settings.map]?.setups ? this.settings.map : 'yard'; }
  mapFor(mode) {
    if (mode === 'spec' && this.settings.specRounds === 'aim') return 'aimrange';
    if (mode === 'spec' && this.settings.specRounds === 'lane') return 'lane';
    if (mode === 'aimtest') return 'aimrange';
    if (mode?.startsWith('d-')) return 'drills'; // Exercises (drills.js)
    if (mode === 'bomb') return MAPS[this.settings.bombMap]?.sites ? this.settings.bombMap : 'depot';
    if (mode === 'spec' && this.settings.specRounds === 'site') return MAPS[this.settings.specMap]?.sites ? this.settings.specMap : 'quarry';
    if (mode === 'online') return this.net?.map || (MAPS[this.settings.onlineMap]?.setups?.length ? this.settings.onlineMap : 'yard');
    return mode === 'duel' || mode === 'spec' ? this.duelMap() : 'range';
  }
  specParams(id) {
    const preset = this.settings['spec' + id];
    if (this.labOverride) return { ...(preset === 'custom' ? this.settings['specCustom' + id] : BOT_PRESETS[preset] || BOT_PRESETS.hard), ...this.labOverride };
    if (preset !== 'custom') return BOT_PRESETS[preset] || BOT_PRESETS.hard;
    const c = this.settings['specCustom' + id]; // saved before new sliders existed: fill the gaps (in place: the tuner edits it live)
    for (const k in BOT_PRESETS.hard) if (!(k in c)) c[k] = BOT_PRESETS.hard[k];
    return c;
  }

  play(restart) {
    this.sound.init();
    const wantMap = this.mapFor(this.settings.mode);
    const teamChanged = this.mode === 'spec' && (this.settings.specRounds === 'site' ? Math.max(1, Math.min(5, +this.settings.specTeam || 1)) : 1) !== this.specTeamSize;
    if (this.settings.mode === 'online') { // an unfinished match just goes on
      if (restart || !this.net || this.net.room !== this.room) this.joinRoom();
    } else if (restart || teamChanged || this.settings.mode !== this.mode || this.settings.weapon !== this.player.primary || wantMap !== this.mapId) this.startMode(this.settings.mode);
    this.lock();
  }
  lock() {
    this.lockKeys();
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => this._ptrLock());
    } catch { this._ptrLock(); }
  }
  _ptrLock() {
    try { const q = this.canvas.requestPointerLock(); q?.catch?.(() => {}); } catch { /* pointer lock refused (e.g. embedded browser) */ }
  }
  // Ctrl (crouch) + W (forward) is the browser's close-tab shortcut, and a normal page can't cancel it. While you play,
  // the page asks the browser to confirm leaving instead (beforeunload), so the tab stays open: pick "Stay"/"Cancel".
  lockKeys() {
    this.guardClose = true;
    if (this._guard) return;
    this._guard = (e) => { if (this.guardClose) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', this._guard);
  }
  releaseKeys() { this.guardClose = false; }

  // ---------------------------------------------------------------- online
  joinRoom() {
    this.leaveRoom();
    this.startMode('online');
    this.netError = '';
    this.net = new Online(this, this.room, this.settings.onlineName.trim() || 'Player');
    this.onNet?.();
  }
  leaveRoom() {
    if (!this.net) return;
    this.net.close(); this.net = null; this.bots = [];
    this.onNet?.();
  }
  netClosed(net, why) {
    if (net !== this.net) return;
    this.leaveRoom();
    this.netError = why;
    if (this.mode === 'online') { this.frozen = false; this.setCenter(why, 'Press Esc, then Play to join again', '#ff8a7a'); }
    this.onNet?.();
  }
  netChanged() { this.bots = this.net.remotes(); this.netMap(); this.onNet?.(); }
  // the room's map (the host's choice); our player needs a place on it until the next round starts
  netMap() {
    const id = this.mapFor('online');
    if (id === this.mapId) return;
    this.clearDecals(); this.loadMap(id); this.placeAnywhere();
  }
  placeAnywhere() { const [x, z, yaw] = Online.prototype.spawnPoints.call({ game: this }, 2)[0]; this.player.spawn(x, z, yaw); }

  // ---------------------------------------------------------------- setup
  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    // stretched (settings.stretch, e.g. 4:3): the view is made for that screen shape (same vertical field of view, 90°
    // wide at 4:3 instead of 106°) and drawn across the whole window, so everything looks wider, crosshair included
    const aspect = STRETCH[this.settings?.stretch] || w / h;
    document.documentElement.style.setProperty('--ch-stretch', w / h / aspect);
    this.camera.aspect = aspect; this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = aspect; this.vmCamera.updateProjectionMatrix();
  }

  buildViewmodel() {
    this.vmScene = new THREE.Scene();
    // viewmodel_fov 60 (horizontal at 4:3) == 46.83° vertical
    this.vmCamera = new THREE.PerspectiveCamera(VM_FOV_V, 1, 0.5, 200);
    this.vmScene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.6));
    const dl = new THREE.DirectionalLight(0xffffff, 1.2); dl.position.set(1, 2, 1); this.vmScene.add(dl);
    const g = this.vm = new THREE.Group();
    const dark = new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.6 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.8 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa1a8, roughness: 0.35, metalness: 0.8 });
    const add = (geo, mat, x, y, z, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.x = rx; g.add(m); return m; };
    this.vmParts = {
      rifle: [
        add(new THREE.BoxGeometry(2.2, 3, 26), dark, 0, 0, -8),
        add(new THREE.BoxGeometry(1.2, 1.2, 12), dark, 0, 0.6, -26),
        add(new THREE.BoxGeometry(2.4, 2.6, 9), wood, 0, -0.6, 8),
        add(new THREE.BoxGeometry(2.4, 2.8, 8), wood, 0, -0.4, -15),
        add(new THREE.BoxGeometry(1.8, 7, 3), dark, 0, -4.5, -6, 0.35),
      ],
      pistol: [
        add(new THREE.BoxGeometry(2, 2.6, 11), dark, 0, 0, -6),
        add(new THREE.BoxGeometry(1.8, 6, 2.6), dark, 0, -3.6, -1, -0.25),
      ],
      knife: [
        add(new THREE.BoxGeometry(0.5, 2.2, 11), steel, 0, 0.5, -13),  // blade
        add(new THREE.BoxGeometry(0.85, 1.2, 6), dark, 0, 0, -4.5),    // handle
        add(new THREE.BoxGeometry(1, 2.8, 0.7), dark, 0, 0, -7.7),     // guard
      ],
    };
    this.muzzle = add(new THREE.PlaneGeometry(6, 6), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, depthWrite: false }), 0, 0.5, -33);
    this.muzzle.visible = false;
    g.position.set(7, -7.5, -13); g.scale.setScalar(0.75);
    this.vmScene.add(g);
    // Real AK-47 / M4A4 viewmodels (replace the box rifle once the extracted weapon skins are loaded).
    // vmWeapons: gun only (used if the agent first-person arms are unavailable). vmFp: the first-person arms /
    // sleeves of each agent skinned on the same rifle clips as the bots, holding the gun on its wpn bone; the gun
    // is pinned to the view-model framing (goal) while the hands and sleeves follow the animation.
    this.vmWeapons = {}; this.vmMuzzlePos = {}; this.vmFp = {}; this.vmRigs = {}; this.knifeClip = null;
    this.gunClip = null; this.sfx = []; this.wasReloading = false;
    // muzzle flash for the CS2 viewmodel gun rigs (placed at the weapon skeleton's muzzle bone each frame)
    this.vmFlash = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false }));
    this.vmFlash.visible = false; this.vmFlash.renderOrder = 5; this.vmScene.add(this.vmFlash);
    Promise.all([preloadWeapons(), preloadAgents(), preloadViewmodel()]).then(() => {
      // framing of the weapon bone inside the view-model group (x right, y up, -z forward)
      // (framed for the viewmodel_fov 60 camera; same composition as before at the old wider 60° vertical camera)
      const layout = { ak47: [-0.36, 0.53, -9.78], m4a4: [-0.36, 0.53, -9.78] };
      for (const id of ['ak47', 'm4a4']) {
        const mesh = createWeaponMesh(id); if (!mesh) continue;
        const hp = layout[id] || layout.ak47;
        const holder = new THREE.Group(); holder.visible = false;
        holder.position.set(...hp);
        const conv = new THREE.Group(); conv.quaternion.setFromRotationMatrix(CONV); conv.add(mesh.group);
        holder.add(conv); g.add(holder);
        this.vmWeapons[id] = holder;
        this.vmMuzzlePos[id] = [hp[0] + mesh.info.muzzleLocal.x, hp[1] + mesh.info.muzzleLocal.y, hp[2] + mesh.info.muzzleLocal.z];
        for (const ag of ['ctm_sas', 'tm_phoenix']) {
          const rig = createAgentFigure(ag, 'first'); if (!rig) continue;
          const gun = createWeaponMesh(id); if (!gun) continue;
          rig.wpnBone.add(gun.group);
          rig.root.visible = false; g.add(rig.root);
          const goal = new THREE.Matrix4().copy(CONV).setPosition(hp[0], hp[1], hp[2]);
          this.vmFp[ag + ':' + id] = { rig, gun, goal, inv: new THREE.Matrix4(), muzzle: this.vmMuzzlePos[id] };
        }
      }
      // Knife viewmodels: the same first-person arms holding the default CT knife in the right hand, tilted so the
      // blade shows in view (same framing as the rifle, with a roll/tilt on the weapon-bone goal), or the knife
      // alone if the agent arms are unavailable.
      const knifeMesh = createWeaponMesh('knife');
      if (knifeMesh) {
        const kGoal = new THREE.Matrix4()
          .makeRotationY(0.38).multiply(new THREE.Matrix4().makeRotationX(0.5)).multiply(new THREE.Matrix4().makeRotationZ(-0.35))
          .multiply(CONV).setPosition(-0.75, 0.72, -9.6);
        const holder = new THREE.Group(); holder.visible = false;
        holder.matrixAutoUpdate = false; holder.matrix.copy(kGoal);
        holder.add(knifeMesh.group); g.add(holder);
        this.vmKnifeAlone = holder;
        for (const ag of ['ctm_sas', 'tm_phoenix']) {
          const rig = createAgentFigure(ag, 'first'); if (!rig) continue;
          const knife = createWeaponMesh('knife'); if (!knife) continue;
          rig.wpnBone.add(knife.group);
          rig.root.visible = false; g.add(rig.root);
          this.vmFp[ag + ':knife'] = { rig, gun: knife, goal: kGoal.clone(), inv: new THREE.Matrix4(), muzzle: null };
        }
      }
      // Real CS2 viewmodel rigs (src/viewmodel.js): the agent's first-person arms re-skinned on CS2's viewmodel
      // skeleton, holding the weapon on its `wpn` bone, animated by CS2's own viewmodel clips: knife (idle, draw,
      // slash, stab) and guns (idle, draw, reload with the weapon skeleton's magazine / bolt / slide secondary
      // animation).
      if (viewmodelLoaded()) {
        for (const wid of ['ak47', 'm4a4', 'deagle', 'knife']) for (const ag of ['ctm_sas', 'tm_phoenix']) {
          const fig = createViewmodel(ag, wid); if (!fig) continue;
          fig.holder.visible = false; this.vmScene.add(fig.holder);
          this.vmRigs[ag + ':' + wid] = fig;
        }
      }
    });
  }

  loadMap(id) {
    if (this.mapId === id) return;
    if (this.mapGroup) {
      this.scene.remove(this.mapGroup);
      this.mapGroup.traverse(o => o.geometry?.dispose());
    }
    const def = MAPS[id];
    this.mapGroup = buildMap(def, this.world, this.scene);
    this.mapId = id; this.room = null;
    this.dress(roomFor(this.mode, id));
    this.sun.position.set(...def.sun);
    const errs = validateSetups(def, this.world);
    if (errs.length) console.warn('Setup problems:', errs);
    this.setupErrors = errs;
    const t0 = performance.now();
    // playable-region seeds: site-round spawns, plus every duel position
    const seeds = [];
    const add = (p) => seeds.push({ x: p[0], z: p[1] });
    if (def.spawns) [...def.spawns.attack, ...def.spawns.defend].forEach(add);
    for (const st of def.setups || []) { st.bot.path.forEach(add); add(st.player.hold); add(st.player.cover); }
    this.nav = new NavGrid(this.world).build(seeds);
    this.navMs = performance.now() - t0;
    if (this.navOverlay) { this.scene.remove(this.navOverlay); this.navOverlay.geometry.dispose(); this.navOverlay = null; }
    if (this.mode !== 'online') this.buildMeta(id, def);
    else { this.metaToken = (this.metaToken || 0) + 1; this.meta = null; this.learner = null; this.heat?.setData(null); } // bots only
  }

  // the briefing window before an exercise (brief.js); a headless game goes straight on
  brief(o) { if (this.headless) o.onStart?.(); else this.briefing = new Briefing(this, o); }

  // the look of the place: sky, light, textures, scenery
  dress(id) { if (this.room !== id) { this.room = id; dressMap(this, id); } }

  // Sight lines between spots, then the map metrics and the site analysis. Runs in slices (or loads from the
  // IndexedDB cache) so the page stays responsive; this.meta is null until it's done.
  async buildMeta(id, def) {
    const token = (this.metaToken = (this.metaToken || 0) + 1);
    this.meta = null; this.metaProgress = 0;
    this.heat ||= new HeatMap(this.scene);
    this.heat.setData(null);
    const t0 = performance.now();
    const vis = new Visibility(this.nav, this.world, id);
    await vis.build((p) => { if (token === this.metaToken) this.metaProgress = p; });
    if (token !== this.metaToken) return;
    const geo = computeGeometry(vis);
    const sites = {};
    if (def.sites && def.spawns) for (const k of Object.keys(def.sites)) sites[k] = siteAnalysis(vis, def, k);
    this.meta = { vis, geo, sites, ms: performance.now() - t0, fromCache: !!vis.fromCache };
    // the learned meta for this map (site maps only), from IndexedDB
    this.learner = null;
    if (def.sites && def.spawns) {
      const L = new Learner(this.meta, id);
      await L.load();
      if (token !== this.metaToken) return;
      this.learner = L;
    }
    this.meta.learner = this.learner;
    this.meta.siteCtxFor = (k) => siteContext(this, k);
    this.heat.setData(this.meta);
    this.onMetaReady?.();
  }

  // free-camera debug overlay: walkable nav nodes coloured by height (crouch-only nodes in red) and the bots' nav paths
  updateNavOverlay(show) {
    if (show && !this.navOverlay && this.nav) {
      const n = this.nav, pos = new Float32Array(n.count * 3), col = new Float32Array(n.count * 3);
      let y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < n.count; i++) if (n.main[i]) { y0 = Math.min(y0, n.y[i]); y1 = Math.max(y1, n.y[i]); }
      const c = new THREE.Color();
      for (let i = 0; i < n.count; i++) {
        pos[i * 3] = n.x[i]; pos[i * 3 + 1] = n.main[i] ? n.y[i] + 3 : -1e5; pos[i * 3 + 2] = n.z[i]; // outside the playable region: hidden
        if (n.crouchOnly[i]) c.setRGB(1, 0.2, 0.2);
        else c.setHSL(0.6 - 0.45 * (n.y[i] - y0) / Math.max(1, y1 - y0), 0.9, 0.55);
        col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.navOverlay = new THREE.Points(g, new THREE.PointsMaterial({ size: 5, vertexColors: true, depthTest: true }));
      this.scene.add(this.navOverlay);
    }
    if (this.navOverlay) this.navOverlay.visible = show;
    // paths: any bot with a navPath (array of {x,y,z}) gets a line
    for (const b of this.bots) {
      const path = show ? b.navPath : null;
      if (!path || path.length < 2) { if (b.navLine) b.navLine.visible = false; continue; }
      if (b.navLine?.userData.path !== path) {
        if (b.navLine) { this.scene.remove(b.navLine); b.navLine.geometry.dispose(); }
        const g = new THREE.BufferGeometry().setFromPoints(path.map(p => new THREE.Vector3(p.x, p.y + 6, p.z)));
        b.navLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: b.color ?? 0xffffff, depthTest: false }));
        b.navLine.renderOrder = 3; b.navLine.userData.path = path;
        this.scene.add(b.navLine);
      }
      b.navLine.visible = true;
    }
  }

  clearBots() { for (const b of this.bots) b.dispose(); this.bots = []; }
  clearDecals() { for (const d of this.decals) { this.scene.remove(d); d.material.dispose(); } this.decals = []; }

  startMode(mode) {
    if (mode !== 'online') this.leaveRoom();
    if ((mode === 'online') !== (this.mode === 'online')) this.mapId = null; // online skips the bots' map analysis: load afresh
    this.mode = mode;
    this.briefing?.close(true);
    this.clearBots(); this.clearDecals();
    this.demo.cur = null; this.removeBombMesh(); this.bombUse = null;
    if (this.aimCal) { this.aimCal.dispose(); this.aimCal = null; }
    if (this.aimTest) { this.aimTest.dispose(); this.aimTest = null; }
    if (this.drill) { this.drill.dispose(); this.drill = null; }
    this.lockMove = false;
    this.loadMap(this.mapFor(mode)); this.dress(roomFor(mode, this.mapId));
    const p = this.player;
    p.primary = this.settings.weapon; p.current = p.primary; p.lastWeapon = 'pistol';
    this.sfx = []; this.wasReloading = false; this.gunClip = null; this.knifeClip = null;
    $('killfeed').innerHTML = '';
    this.setCenter('', '');
    this.frozen = false;
    this.round = null;
    if (mode === 'online') {
      this.placeAnywhere();
    } else if (mode === 'duel') {
      this.duel = { phase: 'idle', score: { you: 0, bot: 0 }, round: 0 };
      this.bots.push(new Bot(this, this.botParams()));
      this.startRound();
    } else if (mode === 'bomb') {
      this.bomb = { score: { you: 0, bot: 0 }, round: 0, phase: 'idle' };
      this.startBombRound();
    } else if (mode === 'spec') {
      // two bots fight each other on the duel setups; the player is out of the world
      p.alive = false;
      if (this.settings.specRounds === 'aim') return this.startAimCal();
      // team A = blue (CTs in site rounds, M4A4, Blue preset), team B = orange (Ts, AK-47, Orange preset);
      // site rounds put specTeam bots on each side, duel setups one each
      const mk = (team, i) => {
        const blue = team === 'A';
        const b = new Bot(this, this.specParams(team), blue ? 0x3d7fe0 : 0xd9822b, blue ? 'rifle2' : 'rifle');
        b.team = team; b.specId = i ? team + (i + 1) : team;
        b.specName = (blue ? 'Blue' : 'Orange') + (i ? ' ' + (i + 1) : '');
        b.addSpecOverlays(blue ? 0x5c9dff : 0xffa040);
        return b;
      };
      const site = this.settings.specRounds === 'site' && MAPS[this.mapId].sites;
      const n = site ? Math.max(1, Math.min(5, +this.settings.specTeam || 1)) : 1;
      this.specTeamSize = n;
      const A = [], B = [];
      for (let i = 0; i < n; i++) { A.push(mk('A', i)); B.push(mk('B', i)); }
      for (const b of A) { b.enemies = B; b.allies = A; b.target = B[0]; }
      for (const b of B) { b.enemies = A; b.allies = B; b.target = A[0]; }
      this.bots.push(...A, ...B);
      const ns = () => ({ kills: 0, hsKills: 0, shots: 0, hits: 0, heads: 0, reactions: [] });
      const stats = {}; for (const b of this.bots) stats[b.specId] = ns();
      this.spec = { score: { A: 0, B: 0 }, round: 0, phase: 'idle', stats, lastSetup: null, history: [], styles: {} };
      if (this.specView !== 'free' && !this.specBot(this.specView)) this.specView = 'free';
      if (this.threatOf && !this.specBot(this.threatOf)) this.threatOf = null;
      this.startSpecRound();
    } else if (mode === 'spray') {
      p.spawn(0, 606, 180);
      this.spray = { cur: null, last: null, lastShot: -10 };
    } else if (mode === 'aimtest') {
      this.aimTest = new AimTest(this);
    } else if (mode.startsWith('d-')) {
      this.drill = mode === 'd-check' ? new AimCheck(this) : mode === 'd-sens' ? new SensCal(this) : mode === 'd-full' ? new FullDrill(this) : mode === 'd-ladder' ? new SprayLadder(this) : new Drill(this, mode.slice(2));
    } else if (mode === 'strafe') {
      p.spawn(0, 0, 180);
      this.strafe = { decelStart: null, prevSpeed: 0, log: [], lastStop: NaN, respawn: [] };
      const dummy = { ...BOT_PRESETS.easy };
      for (const z of [620, 780, 940]) {
        const b = new Bot(this, dummy, 0x7a8cff);
        b.spawn(-300 + Math.random() * 600, z, 'strafe', { strafeBounds: [-420, 420], lookAt: p.eyePos() });
        this.bots.push(b);
      }
    }
    if (mode !== 'duel' && mode !== 'bomb') for (const w of Object.values(p.weapons)) w.infinite = true;
    this.drawPattern();
    $('pattern').classList.toggle('show', mode === 'spray' && this.settings.showPattern);
  }

  // ---------------------------------------------------------------- duel
  startRound() {
    const d = this.duel, map = MAPS[this.mapId], p = this.player, bot = this.bots[0];
    const s = map.setups.find(x => x.id === this.settings.setup) || pick(map.setups);
    let role = this.settings.botRole;
    // half the rounds you defend (the bot peeks or jiggles), half you attack (swing out of your cover, or come from
    // the bot's side into the spot you usually hold)
    if (role === 'mix') role = pick(['peek', 'jiggle', 'hold', 'attack']);
    const path = s.bot.path, home = path[0], peek = path[path.length - 1];
    const gy = (x, z) => this.world.groundHeight(x, z);
    const peekEye = new THREE.Vector3(peek[0], gy(...peek) + 64, peek[1]);
    const holdEye = new THREE.Vector3(s.player.hold[0], gy(...s.player.hold) + 64, s.player.hold[1]);
    const FREEZE = 1.2;
    if (this.settings.botPreset === 'hardpro') this.duelLevel = d.round % 2 ? 'pro' : 'hard'; // round 1 Hard, 2 Pro, ...
    bot.p = this.botParams();
    if (role === 'hold') {
      const [x, z] = s.player.cover;
      const a = anglesTo(new THREE.Vector3(x, gy(x, z) + 64, z), peekEye);
      p.spawn(x, z, a.yaw, a.pitch);
      bot.spawn(peek[0], peek[1], 'hold', { path: [peek], lookAt: holdEye });
    } else if (role === 'attack') {
      // sides swapped: you start where the bot usually does and walk its path; it holds your spot, aimed at its peek
      const a = anglesTo(new THREE.Vector3(home[0], gy(...home) + 64, home[1]), peekEye);
      p.spawn(home[0], home[1], a.yaw, a.pitch);
      bot.spawn(s.player.hold[0], s.player.hold[1], 'hold', { path: [s.player.hold], lookAt: peekEye });
    } else {
      const a = anglesTo(holdEye, peekEye);
      p.spawn(s.player.hold[0], s.player.hold[1], a.yaw, a.pitch);
      bot.spawn(home[0], home[1], role, { path, delay: FREEZE + 0.3 + Math.random() * 3.5, lookAt: holdEye });
    }
    d.round++;
    d.phase = 'freeze';
    this.frozen = true;
    this.round = {
      setup: s, role, liveAt: this.now + FREEZE, visibleAt: null, firstShotAt: null, firstShotHit: null,
      dmgGiven: 0, hitsGiven: 0, dmgTaken: 0, hitsTaken: 0, killHead: false,
    };
    if (this.settings.recordDemos) this.demo.begin({
      round: d.round, map: this.mapId, setup: s.id, setupName: s.name, role, liveAt: this.now + FREEZE,
      level: this.settings.botPreset === 'hardpro' ? this.duelLevel : this.settings.botPreset, botParams: { ...bot.p },
      sens: this.settings.sens, setupData: { player: s.player, bot: s.bot },
    });
    else this.demo.cur = null;
    const roleText = { peek: 'Bot will peek you — hold the angle', hold: 'Bot is holding — peek it', jiggle: 'Bot jiggle-peeks — be ready', attack: 'You attack from its side — it holds your spot' }[role];
    this.setCenter(`Round ${d.round}`, `${s.name}\n${roleText}`);
  }

  duelTick() {
    const d = this.duel, r = this.round, bot = this.bots[0], p = this.player;
    if (d.phase === 'freeze' && this.now >= r.liveAt) {
      d.phase = 'live'; this.frozen = false; this.setCenter('', ''); this.sound.roundStart();
    } else if (d.phase === 'live') {
      if (!r.visibleAt && bot.alive && this.playerSees(bot)) { r.visibleAt = this.now; this.demo.event('youSeeFirst'); }
      if (!p.alive) this.endRound('loss');
      else if (!bot.alive) this.endRound('win');
      else if (this.now - r.liveAt > 40) this.endRound('draw');
    } else if (d.phase === 'end' && this.now >= d.nextAt) {
      this.startRound();
    }
    if (d.phase !== 'end') this.demo.tick();
  }

  endRound(result) {
    const d = this.duel, r = this.round, st = this.stats.duel;
    d.phase = 'end'; d.nextAt = this.now + 2.4; this.frozen = true;
    st.rounds++;
    let main = 'Draw', lines = [];
    if (result === 'win') {
      d.score.you++; st.won++; st.kills++; if (r.killHead) st.hsKills++;
      main = r.killHead ? 'Headshot!' : 'Round won';
      if (r.visibleAt) {
        const ttk = this.now - r.visibleAt; st.ttks.push(ttk);
        lines.push(`Time to kill ${fmtMs(ttk)}`);
      }
    } else if (result === 'loss') {
      d.score.bot++; st.lost++; st.deaths++; main = 'Round lost';
    } else st.draws++;
    if (r.visibleAt && r.firstShotAt) {
      const react = r.firstShotAt - r.visibleAt;
      if (react > 0 && react < 1.5) { st.reactions.push(react); lines.push(`First shot ${fmtMs(react)} after the bot appeared`); }
    }
    lines.push(`Dealt ${r.dmgGiven} in ${r.hitsGiven} hit${r.hitsGiven === 1 ? '' : 's'} · Took ${r.dmgTaken} in ${r.hitsTaken}`);
    this.setCenter(main, lines.join('\n'), result === 'win' ? '#6fff8e' : result === 'loss' ? '#ff6b6b' : '#fff');
    this.demo.tick(); // the final tick (the dead player / bot)
    this.demo.end(result, {
      visibleAt: r.visibleAt && r.visibleAt - r.liveAt, firstShotAt: r.firstShotAt && r.firstShotAt - r.liveAt, firstShotHit: r.firstShotHit,
      dmgGiven: r.dmgGiven, hitsGiven: r.hitsGiven, dmgTaken: r.dmgTaken, hitsTaken: r.hitsTaken, killHead: r.killHead,
      duration: this.now - r.liveAt,
    });
  }

  // ---------------------------------------------------------------- bomb site (you vs bots)
  // You against 1-3 bots on a site map. Ts have BOMB.plantWindow s to plant: hold E standing in the site for
  // BOMB.plant s. Then the bomb goes off after BOMB.timer s unless a CT holds E on it for BOMB.defuse s. Planting
  // and defusing lock your movement, and getting shot or shooting starts them over. Side: T, CT, or switching every
  // round. The bots play the site-round behaviours (spectate): Ts clear or rush through an entry, CTs hold a spot,
  // then the Ts hold around the bomb or the CTs retake it.
  startBombRound() {
    const B = this.bomb, def = MAPS[this.mapId], s = this.settings, p = this.player;
    this.removeBombMesh(); this.lockMove = false; this.bombUse = null;
    if (!this.meta) { // sight lines still computing (once per map, then cached): wait for them
      B.phase = 'wait'; this.frozen = true; this.round = { type: 'bomb', waiting: true };
      this.setCenter('Analysing the map…', 'computing sight lines (only the first time on this map)'); return;
    }
    B.round++;
    const side = s.bombSide === 'switch' ? (B.round % 2 ? 'T' : 'CT') : s.bombSide === 'CT' ? 'CT' : 'T';
    // Hard / Pro switches every 2 rounds when you switch sides (so you meet both levels on both sides)
    if (s.botPreset === 'hardpro') this.duelLevel = Math.floor((B.round - 1) / (s.bombSide === 'switch' ? 2 : 1)) % 2 ? 'pro' : 'hard';
    const P = this.botParams(), n = Math.max(1, Math.min(3, +s.bombEnemies || 1));
    const botsT = side === 'CT';
    this.clearBots();
    for (let i = 0; i < n; i++) {
      const b = new Bot(this, P, botsT ? 0xd9822b : 0x3d7fe0, botsT ? 'rifle' : 'rifle2');
      b.side = botsT ? 'T' : 'CT';
      this.bots.push(b);
    }
    for (const b of this.bots) b.allies = this.bots;
    const siteKey = pick(Object.keys(def.sites));
    const site = siteContext(this, siteKey), ctx = { game: this, nav: this.nav, vis: this.meta.vis, site };
    const FREEZE = 2, liveAt = this.now + FREEZE;
    const g = this.nav.pos(site.goal), look = new THREE.Vector3(g.x, g.y + MOVE.standEye, g.z);
    // you
    const [px, pz] = this.spawnSlots(side === 'T' ? def.spawns.attack : def.spawns.defend, 1)[0];
    const a = anglesTo(new THREE.Vector3(px, this.world.groundHeight(px, pz) + 64, pz), look);
    p.spawn(px, pz, a.yaw, 0);
    // the bots
    const slots = this.spawnSlots(botsT ? def.spawns.attack : def.spawns.defend, n);
    const L = this.learner;
    if (botsT) {
      const rush = Math.random() < 0.5;
      let entry = null;
      this.bots.forEach((b, i) => {
        const k = new Knowledge(this.meta); k.setStatic(L ? L.attackPrior(site, P.metaKnowledge ?? 0) : site.holdPrior);
        b.spawn(slots[i][0], slots[i][1], 'nav', { know: k, lookAt: look });
        let e = entry;
        if (i > 0 && site.atkEntries.length > 1 && Math.random() < 0.3) e = pick(site.atkEntries.filter(x => x.index !== entry)).index;
        b.behavior = new ClearBehavior(b, ctx, { rush, entry: e, startAt: liveAt });
        if (i === 0) entry = b.behavior.entry;
      });
    } else {
      const spots = [];
      const far = (sp) => spots.every(o => Math.hypot(this.nav.x[o.node] - this.nav.x[sp.node], this.nav.z[o.node] - this.nav.z[sp.node]) > 300);
      this.bots.forEach((b, i) => {
        let spot = null;
        for (let t = 0; t < 25 && !spot; t++) { const c = pickSoft(site.spots); if (c && far(c)) spot = c; }
        spot ||= site.spots.find(far) || site.spots[0];
        spots.push(spot);
        const k = new Knowledge(this.meta); k.setFronts(site.routes.map(r => ({ ...r, w: 1 })), liveAt);
        b.spawn(slots[i][0], slots[i][1], 'nav', { know: k, lookAt: look });
        b.behavior = new HoldBehavior(b, ctx, { spot });
      });
    }
    for (const b of this.bots) b.helmet = true;
    this.round = {
      type: 'bomb', side, siteKey, site, ctx, liveAt, endAt: liveAt + BOMB.plantWindow,
      planted: false, plant: 0, defuse: 0, bombAt: 0, bombPos: null, kills: [],
      dmgGiven: 0, hitsGiven: 0, dmgTaken: 0, hitsTaken: 0,
    };
    B.phase = 'freeze'; this.frozen = true;
    if (s.recordDemos) this.demo.begin({
      round: B.round, map: this.mapId, setup: 'bomb-' + siteKey, setupName: `${siteKey} site`, role: 'bomb-' + side, liveAt,
      level: s.botPreset === 'hardpro' ? this.duelLevel : s.botPreset, botParams: { ...P }, sens: s.sens, enemies: n,
    });
    this.setCenter(`Round ${B.round} · you are ${side === 'T' ? 'T (attack)' : 'CT (defend)'}${n > 1 ? ` · 1v${n}` : ''}`,
      side === 'T' ? `Plant within ${BOMB.plantWindow} s: hold E standing in the ${siteKey} site (${BOMB.plant} s)`
        : `Stop the plant. If they plant: hold E on the bomb (${BOMB.defuse} s) before it goes off (${BOMB.timer} s)`,
      side === 'T' ? '#ffb26b' : '#7fb2ff');
  }

  bombTick() {
    const B = this.bomb, r = this.round, p = this.player, now = this.now;
    if (r.waiting) { if (this.meta) this.startBombRound(); return; }
    if (B.phase === 'freeze' && now >= r.liveAt) {
      B.phase = 'live'; this.frozen = false; this.setCenter('', ''); this.sound.roundStart();
    } else if (B.phase === 'live') {
      const bots = this.bots.filter(b => b.alive), youT = r.side === 'T';
      const holdE = p.alive && this.keys.has('KeyE') && p.body.onGround;
      const calm = (who) => now - (who.lastHurtAt ?? -9) > 0.05; // shot this tick: start over
      const notFiring = now - p.weapon.lastShot > 0.15;
      let end = null;
      this.lockMove = false; this.bombUse = null;
      for (const b of this.bots) b.usingBomb = false;
      if (!r.planted) {
        if (!p.alive) end = [youT ? 'CT' : 'T', 'kill'];
        else if (!bots.length) end = [youT ? 'T' : 'CT', 'kill'];
        else {
          let planter = null;
          if (youT) {
            const ok = holdE && inArea(r.site.area, p.body.pos.x, p.body.pos.z) && calm(p) && notFiring;
            if (ok && r.plant === 0) this.bombSound('plantStart', p); // once per attempt: let go early and it was a fake
            r.plant = ok ? r.plant + DT : 0;
            this.lockMove = ok;
            this.bombUse = ok ? { kind: 'plant', k: r.plant / BOMB.plant } : null;
            if (ok) planter = p;
          } else {
            let best = 0;
            for (const b of bots) {
              const inSite = inArea(r.site.area, b.body.pos.x, b.body.pos.z);
              const was = b.plantProg;
              if (!inSite || !calm(b)) b.plantProg = 0; else if (b.seenAt === null) b.plantProg += DT;
              if (!was && b.plantProg > 0) this.bombSound('plantStart', b);
              b.usingBomb = b.plantProg > 0;
              if (b.plantProg > best) { best = b.plantProg; planter = b; }
            }
            r.plant = best;
          }
          if (r.plant >= BOMB.plant) this.bombPlanted(planter);
          else if (now >= r.endAt) end = ['CT', 'time'];
        }
      } else {
        const onBomb = (who) => Math.hypot(who.body.pos.x - r.bombPos.x, who.body.pos.z - r.bombPos.z) < 70 && Math.abs(who.body.pos.y - r.bombPos.y) < 50;
        const ctsAlive = youT ? bots.length : (p.alive ? 1 : 0);
        if (!ctsAlive) end = ['T', 'kill'];
        else if (now >= r.bombAt) end = ['T', 'bomb'];
        else {
          if (!youT) {
            const ok = holdE && onBomb(p) && calm(p) && notFiring;
            if (ok && r.defuse === 0) this.bombSound('defuseStart', p); // a tap on the bomb is a fake defuse
            r.defuse = ok ? r.defuse + DT : 0;
            this.lockMove = ok;
            this.bombUse = ok ? { kind: 'defuse', k: r.defuse / BOMB.defuse } : null;
          } else {
            let best = 0;
            for (const b of bots) {
              const was = b.plantProg;
              if (!onBomb(b) || !calm(b)) b.plantProg = 0; else if (b.seenAt === null) b.plantProg += DT;
              if (!was && b.plantProg > 0) this.bombSound('defuseStart', b);
              b.usingBomb = b.plantProg > 0;
              best = Math.max(best, b.plantProg);
            }
            r.defuse = best;
          }
          if (r.defuse >= BOMB.defuse) { end = ['CT', 'defuse']; if (!this.headless) this.sound.defused(r.bombPos); }
          // the timer beep, faster and faster: once a second at the plant, about 8 a second at the end
          if (!end && now >= r.nextBeep) {
            const f = Math.max(0, (r.bombAt - now) / BOMB.timer);
            r.nextBeep = now + 0.12 + 0.88 * f ** 1.4;
            r.beepAt = now;
            if (!this.headless) this.sound.bombBeep(r.bombPos, f < 0.1);
          }
          if (this.bombMesh) this.bombMesh.material.emissiveIntensity = now - (r.beepAt ?? -9) < 0.06 ? 2.5 : 0.25;
        }
      }
      if (end) this.endBombRound(...end);
    } else if (B.phase === 'end' && now >= B.nextAt) {
      this.startBombRound();
    }
    if (B.phase !== 'end') this.demo.tick();
  }

  bombPlanted(planter) {
    const r = this.round, vis = r.ctx.vis;
    r.planted = true; r.bombAt = this.now + BOMB.timer; r.bombPos = planter.body.pos.clone(); r.plant = BOMB.plant;
    r.nextBeep = this.now + 1;
    this.lockMove = false; this.bombUse = null;
    if (!this.headless) this.sound.planted(r.bombPos);
    const bombNode = this.nav.nearest(r.bombPos);
    for (const b of this.bots) b.plantProg = 0;
    if (r.side === 'CT') { // bot Ts hold around the site, each on its own spot near where it stands
      const taken = [], d2 = (a, c) => (a.x - c.x) ** 2 + (a.z - c.z) ** 2;
      for (const b of this.bots) {
        if (!b.alive) continue;
        const spot = [...r.site.spots].filter(sp => taken.every(t => Math.hypot(vis.pos(t.k).x - vis.pos(sp.k).x, vis.pos(t.k).z - vis.pos(sp.k).z) > 200))
          .sort((a, c) => d2(vis.pos(a.k), b.body.pos) - d2(vis.pos(c.k), b.body.pos))[0] || r.site.spots[0];
        taken.push(spot);
        b.behavior = new HoldBehavior(b, r.ctx, { spot });
      }
    } else { // bot CTs know where the bomb is and come for it
      r.retake = Math.random() < 0.5 ? 'clear' : 'rush';
      for (const b of this.bots) {
        if (!b.alive) continue;
        b.know.contactSpots(r.site.inside);
        b.behavior = new ClearBehavior(b, r.ctx, { rush: r.retake === 'rush', entry: -1, goal: bombNode });
      }
    }
    // the bomb: a small red box with a blinking light
    const m = this.bombMesh = new THREE.Mesh(new THREE.BoxGeometry(14, 7, 10), new THREE.MeshStandardMaterial({ color: 0x6b1d1d, emissive: 0xff2020, emissiveIntensity: 0.4 }));
    m.position.set(r.bombPos.x, r.bombPos.y + 3.5, r.bombPos.z);
    this.scene.add(m);
    this.demo.event('planted', { by: planter === this.player ? 'you' : 'bot', x: Math.round(r.bombPos.x), z: Math.round(r.bombPos.z) });
    if (!this.headless) this.sound.roundStart?.();
    this.setCenter('Bomb planted', r.side === 'T' ? `Hold the site: it goes off in ${BOMB.timer} s` : `Defuse it: hold E on the bomb for ${BOMB.defuse} s (${BOMB.timer} s left)`, '#ff6b6b');
    if (!this.headless) setTimeout(() => { if (this.round === r && this.bomb.phase === 'live') this.setCenter('', ''); }, 1800);
  }

  // A bomb sound (plant or defuse starting) from `who` (you or a bot). Everyone hears it: you through the speakers,
  // the bots as a noise to turn to (Bot.notice). What the bots make of the start of a plant / defuse they can't see:
  //  - bot CTs hearing a plant start: most rush the site to stop it (so a let-go plant is a fake that pulls them in)
  //  - bot Ts hearing a defuse start: most leave their spot and rush the bomb (a tap on the bomb baits them)
  bombSound(kind, who) {
    const r = this.round, pos = who.body.pos.clone().setY(who.body.pos.y + 20);
    if (!this.headless) this.sound[kind](pos);
    this.demo.event(kind, { by: who === this.player ? 'you' : 'bot' });
    if (who !== this.player) return;
    for (const b of this.bots) {
      if (!b.alive) continue;
      b.notice('bomb', pos, this.now);
      if (b.seenAt !== null || b.pushedOnSound || Math.random() > (kind === 'plantStart' ? 0.65 : 0.75)) continue;
      b.pushedOnSound = true;
      const goal = kind === 'plantStart' ? r.site.goal : this.nav.nearest(r.bombPos);
      b.behavior = new ClearBehavior(b, r.ctx, { rush: true, entry: -1, goal });
    }
  }

  removeBombMesh() {
    if (!this.bombMesh) return;
    this.scene.remove(this.bombMesh); this.bombMesh.geometry.dispose(); this.bombMesh.material.dispose(); this.bombMesh = null;
  }

  endBombRound(winner, why) {
    const B = this.bomb, r = this.round, won = winner === r.side;
    B.phase = 'end'; B.nextAt = this.now + 3; this.frozen = true; this.lockMove = false;
    if (won) B.score.you++; else B.score.bot++;
    r.winner = winner; r.why = why;
    const text = {
      kill: winner === 'CT' ? 'all Ts down' : 'all CTs down', time: 'time ran out, no plant',
      bomb: 'the bomb went off', defuse: 'bomb defused',
    }[why];
    this.demo.tick();
    this.demo.end(won ? 'win' : 'loss', { side: r.side, winner, why, planted: r.planted, duration: this.now - r.liveAt, dmgGiven: r.dmgGiven, dmgTaken: r.dmgTaken });
    if (why === 'bomb' && !this.headless) this.sound.explode(r.bombPos);
    this.bombUse = null; for (const b of this.bots) b.usingBomb = false;
    this.setCenter(won ? 'Round won' : 'Round lost', `${winner === 'CT' ? 'CTs' : 'Ts'} win: ${text}`, won ? '#6fff8e' : '#ff6b6b');
  }

  // ---------------------------------------------------------------- spectate
  // aim calibration: one shooter, a row of targets (aimcal.js)
  startAimCal() {
    this.specTeamSize = 1;
    this.aimCal = new AimCalibration(this);
    const stats = {}; for (const b of this.bots) stats[b.specId] = { kills: 0, hsKills: 0, shots: 0, hits: 0, heads: 0, reactions: [] };
    this.spec = { score: { A: 0, B: 0 }, round: 0, phase: 'live', stats, lastSetup: null, history: [] };
    if (this.specView !== 'free') this.specView = 'A';
    if (!this.aimCamSet) { // free camera: above and behind the shooter
      this.fc.pos.set(0, 300, -1380); const a = anglesTo(this.fc.pos, new THREE.Vector3(0, 0, -100));
      this.fc.yaw = a.yaw; this.fc.pitch = a.pitch; this.aimCamSet = true;
    }
    this.threatOf = null;
    $('pattern').classList.remove('show');
  }

  specBot(id) { return this.bots.find(b => b.specId === id); }

  // Same setups as duel: one bot holds the player's spot, the other walks the bot path and peeks.
  // The peeker alternates every round so both bots get to peek and to hold.
  startSpecRound() {
    if (this.settings.specRounds === 'site' && MAPS[this.mapId].sites) return this.startSiteRound();
    if (this.mapId === 'lane') return this.startLaneRound();
    const sp = this.spec, map = MAPS[this.mapId];
    const s = map.setups.find(x => x.id === this.settings.setup) || pick(map.setups);
    let role = this.settings.botRole;
    if (role === 'mix') role = pick(['peek', 'peek', 'jiggle']);
    if (role === 'hold' || role === 'attack') role = 'peek'; // someone has to move: "bot holds" becomes a plain peek here
    sp.round++;
    const peeker = this.specBot(sp.round % 2 ? 'B' : 'A'), holder = peeker.target;
    for (const b of this.bots) b.p = this.specParams(b.team);
    const path = s.bot.path, home = path[0], peek = path[path.length - 1], hold = s.player.hold;
    const gy = (x, z) => this.world.groundHeight(x, z);
    const peekEye = new THREE.Vector3(peek[0], gy(...peek) + MOVE.standEye, peek[1]);
    const holdEye = new THREE.Vector3(hold[0], gy(...hold) + MOVE.standEye, hold[1]);
    const FREEZE = 1.2;
    holder.spawn(hold[0], hold[1], 'hold', { path: [hold], lookAt: peekEye });
    peeker.spawn(home[0], home[1], role, { path, delay: FREEZE + 0.3 + Math.random() * 2.5, lookAt: holdEye });
    sp.phase = 'freeze';
    this.frozen = true;
    this.round = { setup: s, role, liveAt: this.now + FREEZE, firstShot: {} };
    // new spot: move the free camera to an overview of it (keeps your camera if the setup didn't change)
    if (sp.lastSetup !== s.id) {
      const mid = holdEye.clone().add(peekEye).multiplyScalar(0.5);
      const d = new THREE.Vector3().subVectors(peekEye, holdEye); d.y = 0;
      const len = d.length(), perp = new THREE.Vector3(-d.z, 0, d.x).normalize();
      // first spot that sees both bots' bodies (not just heads): above and to the side, lower first, else over the
      // holder's shoulder (Quarry's lanes are deep canyons and some are roofed)
      const low = (v) => v.clone().setY(v.y - 30);
      const sees = (c) => !this.world.overlaps(c.x - 4, c.y - 4, c.z - 4, c.x + 4, c.y + 4, c.z + 4) &&
        this.world.los(c, low(holdEye)) && this.world.los(c, low(peekEye));
      const cands = [];
      for (const h of [420, 600, 850]) for (const k of [0.45, -0.45, 0.25, -0.25, 0])
        cands.push(mid.clone().addScaledVector(perp, Math.max(200, len) * k).setY(Math.max(mid.y, 0) + h));
      const back = d.clone().normalize().negate();
      for (const [b, h] of [[160, 60], [110, 40], [70, 25]]) cands.push(holdEye.clone().addScaledVector(back, b).setY(holdEye.y + h));
      const best = cands.find(sees) || holdEye.clone().addScaledVector(back, 40).setY(holdEye.y + 20);
      this.fc.pos.copy(best);
      const a = anglesTo(this.fc.pos, mid);
      this.fc.yaw = a.yaw; this.fc.pitch = a.pitch;
      sp.lastSetup = s.id;
    }
    const how = role === 'jiggle' ? 'jiggle-peeks' : 'peeks';
    this.setCenter(`Round ${sp.round}`, `${s.name}\n${peeker.specName} ${how}, ${holder.specName} holds`);
  }

  // Corridor duel: each bot starts hidden behind its own cover wall (moved every round); the walls are a distance in
  // the chosen range band apart (close / mid / long, the FIRE_RANGE bands), with up to two crates in the open
  // between them. Each bot picks an approach (LANE_APPROACHES):
  //   hold        deep behind one edge of its wall (far from the corner it watches: it sees a peeker before much of
  //               itself shows), holding the edges of the enemy's wall, a step from cover
  //   tight peek  from deep behind its wall, shift-walks (silent) just past the edge and stops
  //   wide peek   hugs its wall's edge, then runs out very wide without slowing: off the holder's pre-aim
  //   slow clear  shift-walks crate to crate toward the enemy's wall, waiting 1-1.5 s behind each (gives the enemy
  //               the chance to peek it), then swings around the enemy's wall
  //   fast clear  the same route, running, no stops
  // Peekers that find nothing go back and peek the other side. Both holding: the first to run out of patience
  // (2-7 s) peeks. Neither knows where the other is: its crosshair only moves by sweeping its watch spots, getting
  // shot at or hearing it (bot/index.js attention). In a fight each decides fight / hide / dodge (bot/movement.js
  // decide), then fights with its fight movement. Sides swap every round.
  startLaneRound() {
    const sp = this.spec;
    sp.round++;
    for (const b of this.bots) b.p = this.specParams(b.team);
    const bands = { close: [5, FIRE_RANGE.spray - 1], mid: [FIRE_RANGE.spray + 1, FIRE_RANGE.tap - 1], long: [FIRE_RANGE.tap + 1, 50] };
    const band = bands[this.settings.specRange] ? this.settings.specRange : pick(Object.keys(bands));
    const [lo, hi] = bands[band], d = (lo + Math.random() * (hi - lo)) * UNITS_PER_M;
    const [A, B] = sp.round % 2 ? this.bots : [this.bots[1], this.bots[0]];
    const FREEZE = 1.2, live = this.now + FREEZE;
    const pts = (b) => [b.headPos(), b.chestPos()];
    const hidden = () => pts(A).every(p => pts(B).every(q => !this.world.los(p, q)));
    for (let k = 0; k < 30; k++) {
      const xa = (Math.random() - 0.5) * 500, xb = Math.max(-280, Math.min(280, xa + (Math.random() - 0.5) * 400));
      moveBox(this.mapGroup, 'coverA', xa, -d / 2);
      moveBox(this.mapGroup, 'coverB', xb, d / 2);
      // crates in the open: only with room between the walls (over ~12 m)
      const crates = [];
      const room = d - 2 * 140;
      for (const [tag, f] of [['crate1', 0.3 + Math.random() * 0.1], ['crate2', 0.6 + Math.random() * 0.1]]) {
        if (room < 330) { moveBox(this.mapGroup, tag, -3000, 0); continue; }
        const cz = -d / 2 + 140 + room * f, cx = (Math.random() - 0.5) * 700;
        moveBox(this.mapGroup, tag, cx, cz); crates.push([cx, cz]);
      }
      this.laneSetUp(A, -1, xa, d, xb, crates, live);
      this.laneSetUp(B, 1, xb, d, xa, crates, live);
      if (hidden()) break;
    }
    sp.phase = 'freeze'; this.frozen = true;
    const how = (b) => `${b.specName} ${LANE_APPROACHES[b.lane.type]}`;
    this.round = { type: 'lane', band, setup: { name: `Corridor ${Math.round(d / UNITS_PER_M)} m (${band})` }, liveAt: live, firstShot: {} };
    if (!this.laneCamSet) { // free camera: high, to the side of the corridor's middle
      this.fc.pos.set(-470, 1350, 0); const a = anglesTo(this.fc.pos, new THREE.Vector3(60, 0, 0));
      this.fc.yaw = a.yaw; this.fc.pitch = a.pitch; this.laneCamSet = true;
    }
    this.setCenter(`Round ${sp.round}`, `${this.round.setup.name}\n${how(A)}, ${how(B)}`);
  }
  // one bot's approach for the round. s = its side (-1: negative z, facing +z); its wall is centred on (x, s·d/2),
  // 240 wide; the enemy's on (fx, -s·d/2)
  // By the doctrine (bot.p.doctrine: the chance this round, docs/GAME_THEORY.md section 9):
  //   hold      deep (220-320 u behind its wall); half the time an off-angle (wider: 190-250 u out from its wall's
  //             centre, not where a peeker pre-aims); crosshair on the peeker's STOP point: the line from its eye past
  //             the enemy wall's edge, at a peeker's depth, plus one body width (law 3); after a contact it moves
  //   peek      pre-aims the enemy's standard hold spot; tight peeks run from deep (never a slow peek from close);
  //             wide swings only when the walls are under 9 m apart; or baits: shows on one side, then peeks the other
  //   clear     only the fast one
  laneSetUp(bot, s, x, d, fx, crates, live) {
    const wz = s * d / 2, fz = -wz, r = Math.random;
    const doc = r() < (bot.p.doctrine ?? 0.5), close = d < 9 * UNITS_PER_M;
    const type = doc ? pick(close ? ['hold', 'offAngle', 'tight', 'wide', 'bait'] : ['hold', 'offAngle', 'tight', 'bait', 'fast'])
      : pick(['hold', 'hold', 'tight', 'wide', 'slow', 'fast']);
    const side = r() < 0.5 ? -1 : 1;
    const e = (sd) => new THREE.Vector3(fx + sd * 150, MOVE.standEye, fz);
    // the enemy's standard hold spot (where a doctrine peeker pre-aims): just out past its wall's edge, 230 u deep
    const std = (sd) => new THREE.Vector3(this.laneClampX(fx + sd * 145), MOVE.standEye, fz - s * 230);
    const watch = doc ? (r() < 0.5 ? [std(-1), std(1)] : [std(1), std(-1)]) : r() < 0.5 ? [e(-1), e(1)] : [e(1), e(-1)];
    const lane = { type, start: type, doc, d, side, s, wall: [x, wz], foeWall: [fx, fz], crates, peeks: 0, patience: live + 2 + r() * 5, relocAt: this.now };
    const delay = 1.2 + 0.3 + r() * 1.5;
    bot.peekWalk = false; bot.noSlow = false;
    if (type === 'hold' || type === 'offAngle') {
      const h = this.laneHold(lane, side);
      bot.spawn(h.pos[0], h.pos[1], 'hold', { watch: h.watch || watch, lane });
      if (doc) bot.cornerDone = true; // its spot is chosen on purpose (an off-angle may be two steps from cover)
    } else if (type === 'tight' || type === 'wide' || type === 'bait') {
      const path = this.lanePeekPath(lane, side);
      bot.spawn(path[0][0], path[0][1], 'peek', { path, delay, watch, lane });
    } else {
      const home = [x + side * (40 + r() * 40), wz + s * (60 + r() * 40)];
      bot.spawn(home[0], home[1], 'clear', { path: [home, ...this.laneClearPath(lane)], delay, watch, lane });
    }
    bot.peekWalk = !doc && (type === 'tight' || type === 'slow');
    bot.noSlow = type === 'wide' || type === 'fast';
  }
  // a hold spot behind its wall's `side` edge; doctrine holds also get their watch points (the stop points)
  laneHold(L, side) {
    const [x, wz] = L.wall, s = L.s, r = Math.random;
    if (!L.doc) return { pos: [x + side * (130 + r() * 30), wz + s * (170 + r() * 120)] };
    const off = L.type === 'offAngle';
    const pos = [this.laneClampX(x + side * (off ? 190 + r() * 60 : 130 + r() * 30)), wz + s * (220 + r() * 100)];
    const watch = r() < 0.5 ? [this.laneStopPoint(L, pos, -1), this.laneStopPoint(L, pos, 1)] : [this.laneStopPoint(L, pos, 1), this.laneStopPoint(L, pos, -1)];
    return { pos, watch };
  }
  // where a peeker coming out past the enemy wall's `sd` edge (from ~200 u behind it) stops, seen from `pos`: on the
  // line from the eye past the edge, one body width (40 u) further out
  laneStopPoint(L, pos, sd) {
    const [fx, fz] = L.foeWall, s = L.s, ex = fx + sd * 120, zp = fz - s * 200;
    const t = (zp - pos[1]) / (fz - pos[1]);
    return new THREE.Vector3(this.laneClampX(pos[0] + t * (ex - pos[0]) + sd * 40), MOVE.standEye, zp);
  }
  // a peek's full path from behind its wall: tight / wide (lanePeek), or bait: run out just past the `side` edge and
  // straight back (a jiggle that drags the holder's crosshair there), wait, then peek the other side tight
  lanePeekPath(L, side) {
    if (L.type !== 'bait') return this.lanePeek(L, side);
    const [x, wz] = L.wall, s = L.s, r = Math.random, z = wz + s * (150 + r() * 100);
    const home = [x + side * (40 + r() * 40), z];
    return [home, [this.laneClampX(x + side * (150 + r() * 20)), z], [home[0], home[1], 0.3 + r() * 0.6], ...this.lanePeek({ ...L, type: 'tight' }, -side)];
  }
  // clear: out around its wall, crate to crate (closest to its side first), around the enemy's wall wide
  laneClearPath(L) {
    const [x, wz] = L.wall, [fx, fz] = L.foeWall, s = L.s, r = Math.random;
    const stop = () => (L.type === 'slow' ? 1 + r() * 0.5 : 0);
    const path = [[this.laneClampX(x + L.side * 175), wz - s * 40]];
    for (const [cx, cz] of L.crates.slice().sort((a, b) => s * (b[1] - a[1]))) {
      // wait behind the crate, then round it (never through it)
      const out = Math.abs(cx + 100) > 470 ? 1 : Math.abs(cx - 100) > 470 ? -1 : r() < 0.5 ? -1 : 1;
      path.push([this.laneClampX(cx + (r() - 0.5) * 40), cz + s * 70, stop()], [cx + out * 100, cz + s * 40], [cx + out * 100, cz - s * 50]);
    }
    const fs = r() < 0.5 ? -1 : 1;
    path.push([this.laneClampX(fx + fs * 300), fz + s * 90], [this.laneClampX(fx + fs * 200), fz - s * 150]);
    return path;
  }
  laneClampX(x) { return Math.max(-470, Math.min(470, x)); }
  // tight: from deep behind the wall (150-250 u) to just past the edge (30-80 u); wide: from hugging the edge (just
  // inside it, 40-60 u behind the wall) out 210-310 u past it
  lanePeek(L, side) {
    const [x, wz] = L.wall, s = L.s, r = Math.random;
    if (L.type === 'wide') return [[x + side * (95 + r() * 10), wz + s * (40 + r() * 20)], [this.laneClampX(x + side * (330 + r() * 100)), wz + s * 50]];
    const z = wz + s * (L.doc ? 200 + r() * 100 : 150 + r() * 100); // doctrine: from deep
    return [[x + side * (40 + r() * 40), z], [this.laneClampX(x + side * (150 + r() * 50)), z]];
  }
  // corridor duel, every tick: holders run out of patience, peekers that found nothing peek the other side
  laneTick() {
    for (const b of this.bots) {
      const L = b.lane;
      if (!b.alive || !L || b.seenAt !== null || this.now - b.lastSeen < 1.5) continue; // fighting, or just lost it
      const other = b.target;
      if (b.role === 'hold' && L.doc && b.lastSeen > L.relocAt) {
        // doctrine: a contact gave its spot away: hold from the other side of its wall
        L.relocAt = this.now; L.side *= -1;
        const h = this.laneHold(L, L.side);
        b.path = [h.pos]; b.cornerDone = true;
        b.watch = h.watch; b.preaimPoint = h.watch[0].clone(); b.basePreaim = h.watch[0].clone(); b.preaimOff = { y: 0, p: 0 };
      } else if (b.role === 'hold' && this.now >= L.patience && other?.role === 'hold') {
        L.type = L.doc ? pick(L.d < 9 * UNITS_PER_M ? ['tight', 'wide', 'bait'] : ['tight', 'bait']) : Math.random() < 0.5 ? 'tight' : 'wide';
        const path = this.lanePeekPath(L, L.side);
        b.role = 'peek'; b.path = [[b.body.pos.x, b.body.pos.z], ...path]; b.pathIdx = 0;
        b.peekWalk = !L.doc && L.type === 'tight'; b.noSlow = L.type === 'wide'; b.moveStart = this.now;
      } else if (b.role === 'peek' && b.pathIdx === b.path.length - 1) {
        const [px, pz] = b.path[b.pathIdx];
        if (Math.hypot(px - b.body.pos.x, pz - b.body.pos.z) >= 10) { L.arrived = null; continue; }
        L.arrived ??= this.now;
        if (this.now - L.arrived > 1 + Math.random() * 0.6 && L.peeks >= 2) { // third empty peek: go and clear
          L.type = L.doc ? 'fast' : Math.random() < 0.5 ? 'slow' : 'fast'; L.arrived = null;
          b.role = 'clear'; b.path = [[px, pz], ...this.laneClearPath(L)]; b.pathIdx = 0;
          b.peekWalk = L.type === 'slow'; b.noSlow = L.type === 'fast';
        } else if (this.now - L.arrived > 1 + Math.random() * 0.6) { // nobody there: back behind the wall, out the other side
          L.side *= -1; L.peeks++; L.arrived = null;
          const [home, spot] = this.lanePeek(L, L.side);
          b.path = [[px, pz], home, spot]; b.pathIdx = 0;
        }
      }
    }
  }

  // corridor duel: which fight styles each bot used this round, and whether it won (shown in the spectate panel)
  laneRecord(winner) {
    const sp = this.spec, band = this.round.band;
    for (const b of this.bots) {
      const ap = (sp.approaches ||= {})[b.lane.start] ||= { n: 0, w: 0 }; // the approach it started the round with
      ap.n++; if (winner === b) ap.w++;
      for (const pl of new Set(b.plans)) { const e = (sp.plans ||= {})[pl] ||= { n: 0, w: 0 }; e.n++; if (winner === b) e.w++; }
      for (const st of b.stylesUsed || []) {
        const k = `${band}:${st}`, e = sp.styles[k] ||= { band, style: st, n: 0, w: 0 };
        e.n++; if (winner === b) e.w++;
      }
    }
  }

  specTick() {
    if (this.aimCal) return this.aimCal.tick();
    if (this.round?.type === 'site') return this.siteTick();
    const sp = this.spec, r = this.round, [A, B] = this.bots;
    if (sp.phase === 'freeze' && this.now >= r.liveAt) {
      sp.phase = 'live'; this.frozen = false; this.setCenter('', '');
    } else if (sp.phase === 'live') {
      if (r.type === 'lane') this.laneTick();
      if (!A.alive || !B.alive || this.now - r.liveAt > 40) {
        const w = A.alive && !B.alive ? A : B.alive && !A.alive ? B : null;
        sp.phase = 'end'; sp.nextAt = this.now + 2.4; this.frozen = true;
        if (w) sp.score[w.specId]++;
        if (r.type === 'lane') this.laneRecord(w);
        this.setCenter(w ? `${w.specName} wins` : 'Draw', w ? `${w.target.specName} down` : '', w ? (w.specId === 'A' ? '#7fb2ff' : '#ffb26b') : '#fff');
      }
    } else if (sp.phase === 'end' && this.now >= sp.nextAt) {
      this.startSpecRound();
    }
  }

  // ---------------------------------------------------------------- site rounds (spectate)
  // Team vs team (specTeam bots a side; blue = CTs with M4A4 and the Blue preset, orange = Ts with AK-47 and the
  // Orange preset). Ts spawn at T spawn and take the site with one plan (entry + clear / rush, from the learner),
  // some of them splitting through another entry; CTs spawn at CT spawn and each holds a different spot.
  // A T plants by staying 3 s in the site without being shot or fighting. Then the Ts hold around the site and the
  // CTs retake: one of them must stay 5 s on the bomb (defuse) before it goes off (30 s).
  // Ts win: all CTs dead, or the bomb goes off. CTs win: all Ts dead before a plant, the defuse, or the timer
  // (75 s) running out with no plant.
  startSiteRound() {
    const sp = this.spec, def = MAPS[this.mapId];
    if (!this.meta) { // sight lines still computing: wait for them
      sp.phase = 'wait'; this.frozen = true; this.round = { type: 'site', waiting: true };
      this.setCenter('Analysing the map…', 'computing sight lines'); return;
    }
    const siteKey = def.sites[this.settings.specSite] ? this.settings.specSite : pick(Object.keys(def.sites));
    sp.round++;
    const cts = this.bots.filter(b => b.team === 'A'), ts = this.bots.filter(b => b.team === 'B');
    for (const b of this.bots) b.p = this.specParams(b.team);
    const site = siteContext(this, siteKey);
    const ctx = { game: this, nav: this.nav, vis: this.meta.vis, site };
    const FREEZE = 1.2, liveAt = this.now + FREEZE;
    // optional per-map head start for the CTs (def.tHold, seconds): none of the maps uses one (balance comes from T_HELMET, top of the file)
    const tStart = liveAt + (def.tHold ?? 0);
    // choices: from the learned meta (Thompson sampling) with chance metaKnowledge, else from geometry alone
    const L = this.learner, mA = ts[0].p.metaKnowledge ?? 0, mD = cts[0].p.metaKnowledge ?? 0;
    const plan = L && Math.random() < mA ? L.pickAttack(site) : null;
    const style = plan?.style ?? (Math.random() < 0.5 ? 'clear' : 'rush');
    const rw = L ? L.routeWeights(site, mD) : null;
    const g = this.nav.pos(site.goal), look = new THREE.Vector3(g.x, g.y + MOVE.standEye, g.z);
    const slotsT = this.spawnSlots(def.spawns.attack, ts.length), slotsCT = this.spawnSlots(def.spawns.defend, cts.length);
    // Ts: one plan; beyond the first, each may split off through another entry
    let entryIdx = plan?.entry;
    ts.forEach((b, i) => {
      // belief: what the meta says the defenders usually do, blended in by metaKnowledge
      const k = new Knowledge(this.meta); k.setStatic(L ? L.attackPrior(site, mA) : site.holdPrior);
      b.spawn(slotsT[i][0], slotsT[i][1], 'nav', { know: k, lookAt: look });
      b.helmet = Math.random() < T_HELMET;
      let entry = entryIdx;
      if (i > 0 && site.atkEntries.length > 1 && Math.random() < 0.3) entry = pick(site.atkEntries.filter(e => e.index !== entryIdx)).index;
      b.behavior = new ClearBehavior(b, ctx, { rush: style === 'rush', entry, startAt: tStart });
      if (i === 0) entryIdx = b.behavior.entry;
      b.side = 'T';
    });
    // CTs: each on a different spot (at least 300 u apart)
    const spots = [];
    const far = (s) => spots.every(o => Math.hypot(this.nav.x[o.node] - this.nav.x[s.node], this.nav.z[o.node] - this.nav.z[s.node]) > 300);
    cts.forEach((b, i) => {
      let spot = null;
      for (let t = 0; t < 25 && !spot; t++) {
        const c = L ? (Math.random() < mD ? L.pickSpot(site) : pickSoft(L.candidates(site))) : pickSoft(site.spots);
        if (c && far(c)) spot = c;
      }
      spot ||= site.spots.find(far) || site.spots[0];
      spots.push(spot);
      const k = new Knowledge(this.meta); k.setFronts(site.routes.map((r, j) => ({ ...r, w: rw ? rw[j] : 1 })), tStart);
      b.spawn(slotsCT[i][0], slotsCT[i][1], 'nav', { know: k, lookAt: look });
      b.helmet = true;
      b.behavior = new HoldBehavior(b, ctx, { spot });
      b.side = 'CT';
    });
    const entry = site.atkEntries.find(e => e.index === entryIdx);
    this.round = {
      type: 'site', siteKey, site, ctx, ts, cts, attacker: ts[0], defender: cts[0], style, entry: entry?.name || '?',
      spot: spots[0], spots, entryIdx, learned: { atk: !!plan, def: mD > 0 },
      liveAt, tStart, endAt: liveAt + 75, plant: 0, planted: false, defuse: 0, firstShot: {}, kills: [],
    };
    sp.phase = 'freeze'; this.frozen = true;
    // free camera: above the site, looking down at it
    if (sp.lastSetup !== 'site' + siteKey) {
      this.fc.pos.set(g.x + 250, g.y + 1500, g.z + 900);
      const a = anglesTo(this.fc.pos, new THREE.Vector3(g.x, g.y, g.z));
      this.fc.yaw = a.yaw; this.fc.pitch = a.pitch;
      sp.lastSetup = 'site' + siteKey;
    }
    const n = ts.length;
    this.setCenter(`Round ${sp.round} · ${siteKey} site · ${n}v${cts.length}`, `Ts (orange) ${style} via ${this.round.entry}, CTs (blue) defend`);
  }

  // n spawn positions near the map's spawn points: walkable nav nodes, at least 72 u apart
  spawnSlots(points, n) {
    const nav = this.nav, out = [];
    const cand = [];
    for (let i = 0; i < nav.count; i++) {
      if (!nav.main[i] || nav.crouchOnly[i]) continue;
      for (const [x, z] of points) if (Math.hypot(nav.x[i] - x, nav.z[i] - z) < 200 && Math.abs(nav.y[i] - this.world.groundHeight(x, z)) < 20) { cand.push(i); break; }
    }
    const order = points.map(p => p);
    for (let k = 0; out.length < n && k < 200; k++) {
      const [px, pz] = order[k % order.length];
      // nearest free candidate to this spawn point
      let best = -1, bd = Infinity;
      for (const i of cand) {
        if (out.some(([x, z]) => Math.hypot(nav.x[i] - x, nav.z[i] - z) < 72)) continue;
        const d = Math.hypot(nav.x[i] - px, nav.z[i] - pz) + Math.random() * 40;
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) out.push([nav.x[best], nav.z[best]]);
    }
    while (out.length < n) out.push(pick(points)); // tiny spawn area: stack them
    return out.sort(() => Math.random() - 0.5);
  }

  siteTick() {
    const sp = this.spec, r = this.round;
    if (r.waiting) { if (this.meta) this.startSiteRound(); return; }
    const now = this.now;
    if (sp.phase === 'freeze' && now >= r.liveAt) {
      sp.phase = 'live'; this.frozen = false; this.setCenter('', '');
    } else if (sp.phase === 'live') {
      const tAlive = r.ts.filter(b => b.alive), ctAlive = r.cts.filter(b => b.alive);
      let winner = null, why = null;
      if (!r.planted) {
        if (!tAlive.length) { winner = 'CT'; why = 'kill'; }
        else if (!ctAlive.length) { winner = 'T'; why = 'kill'; }
        else {
          // planting: in the site, not fighting; getting shot or leaving resets it
          let planter = null;
          for (const b of tAlive) {
            const inSite = inArea(r.site.area, b.body.pos.x, b.body.pos.z);
            if (!inSite || now - b.lastHurtAt < 0.05) b.plantProg = 0;
            else if (b.seenAt === null) b.plantProg += DT;
            if (!planter || b.plantProg > planter.plantProg) planter = b;
          }
          r.plant = planter.plantProg;
          if (r.plant >= 3) this.plantBomb(planter);
          else if (now >= r.endAt) { winner = 'CT'; why = 'time'; }
        }
      } else {
        if (!ctAlive.length) { winner = 'T'; why = 'kill'; }
        else {
          // defusing: a CT on the bomb, not fighting; getting shot or stepping off resets it
          let best = 0;
          for (const b of ctAlive) {
            const on = Math.hypot(b.body.pos.x - r.bombPos.x, b.body.pos.z - r.bombPos.z) < 60 && Math.abs(b.body.pos.y - r.bombPos.y) < 40;
            if (!on || now - b.lastHurtAt < 0.05) b.plantProg = 0;
            else if (b.seenAt === null) b.plantProg += DT;
            best = Math.max(best, b.plantProg);
          }
          r.defuse = best;
          if (best >= 5) { winner = 'CT'; why = 'defuse'; }
          else if (now >= r.bombAt) { winner = 'T'; why = 'bomb'; }
        }
      }
      if (why) {
        sp.phase = 'end'; sp.nextAt = now + 2.4; this.frozen = true;
        const team = winner === 'CT' ? 'A' : 'B';
        sp.score[team]++;
        r.winner = winner; r.why = why;
        sp.history.push({ site: r.siteKey, style: r.style, entry: r.entry, spot: r.spot?.k, planted: r.planted, retake: r.retakeStyle, winner, why, t: now - r.liveAt, size: r.ts.length });
        if (sp.history.length > 5000) sp.history.splice(0, 1000);
        if (this.learner) {
          this.learner.record(r.site, { spotK: r.spot?.k, spotKs: r.spots.map(s => s?.k), entry: r.entryIdx, style: r.style, winner, kills: r.kills });
          if (!this.headless && this.learner.rounds % 10 === 0) this.learner.save();
        }
        const text = { kill: winner === 'CT' ? 'all Ts down' : 'all CTs down', time: 'time ran out, no plant', bomb: 'the bomb went off', defuse: 'bomb defused' }[why];
        this.setCenter(winner === 'CT' ? 'CTs win (blue)' : 'Ts win (orange)', text, winner === 'CT' ? '#7fb2ff' : '#ffb26b');
      }
    } else if (sp.phase === 'end' && now >= sp.nextAt) {
      this.startSpecRound();
    }
  }

  plantBomb(planter) {
    const r = this.round, vis = r.ctx.vis;
    r.planted = true; r.bombAt = this.now + 30; r.bombPos = planter.body.pos.clone(); r.planter = planter;
    const bombNode = this.nav.nearest(r.bombPos);
    for (const b of this.bots) b.plantProg = 0;
    // Ts hold around the site, each on a different spot near where they stand
    const taken = [], d2 = (p, q) => (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
    for (const b of r.ts) {
      if (!b.alive) continue;
      const spot = [...r.site.spots].filter(s => taken.every(t => Math.hypot(vis.pos(t.k).x - vis.pos(s.k).x, vis.pos(t.k).z - vis.pos(s.k).z) > 200))
        .sort((a, c) => d2(vis.pos(a.k), b.body.pos) - d2(vis.pos(c.k), b.body.pos))[0] || nearestSpot(r.site.spots, vis, b.body.pos);
      taken.push(spot);
      b.behavior = new HoldBehavior(b, r.ctx, { spot });
    }
    // CTs know where the bomb is and come back for it
    r.retakeStyle = Math.random() < 0.5 ? 'clear' : 'rush';
    for (const b of r.cts) {
      if (!b.alive) continue;
      b.know.contactSpots(r.site.inside);
      b.behavior = new ClearBehavior(b, r.ctx, { rush: r.retakeStyle === 'rush', entry: -1, goal: bombNode });
    }
    if (!this.headless) this.sound.roundStart?.();
    this.setCenter('Bomb planted', `CTs must defuse within 30 s (${r.retakeStyle} retake)`);
    if (!this.headless) setTimeout(() => { if (this.round === r && r.planted && this.spec.phase === 'live') this.setCenter('', ''); }, 1500);
  }

  // bot bullet hitting another bot (spectate)
  botHitsBot(shooter, hit, now) {
    const v = hit.bot, head = hit.group === 'head', st = this.spec.stats[shooter.specId];
    const def = shooter.weapon.def;
    const preArmor = v.armor > 0, preHelmet = v.helmet;
    addFlinch(v, def, hit.group, hit.t, preArmor, preHelmet, def.damage, hit.damage);
    v.takeHit(def, hit.group, hit.damage);
    v.body.tag(hit.group);
    this.aimCal?.onHit(shooter, v, head, now);
    st.hits++; if (head) st.heads++;
    if (this.specView === shooter.specId) { this.hitmarker(head); this.sound.hit(head, preArmor, preHelmet); }
    if (!v.alive) {
      st.kills++; if (head) st.hsKills++;
      if (this.round?.type === 'site') this.round.kills?.push({ killer: shooter.body.pos.clone(), victim: v.body.pos.clone() });
      if (!this.headless) this.sound.kill();
      this.killfeed(`${shooter.specName} ⟶ ${v.specName}${head ? ' ⊕' : ''}`, this.specView === shooter.specId);
    }
  }

  playerSees(bot) {
    const eye = this.player.eyePos();
    const fwd = dirFromAngles(this.player.yaw, 0);
    for (const h of [64, 50]) {
      const pt = bot.body.pos.clone(); pt.y += h;
      const to = pt.clone().sub(eye);
      const flat = new THREE.Vector3(to.x, 0, to.z).normalize();
      if (flat.dot(fwd) < Math.cos(55 * D2R)) continue;
      if (this.world.los(eye, pt)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- simulation
  tick() {
    const p = this.player, b = p.body, now = this.now, k = this.keys;
    if (p.alive) {
      b.duckTick(k.has('KeyC') || k.has('ControlLeft'), DT);
      let fm = 0, sm = 0;
      if (!this.frozen && !this.lockMove) {
        if (k.has('KeyW')) fm += 1;
        if (k.has('KeyS')) fm -= 1;
        if (k.has('KeyD')) sm += 1;
        if (k.has('KeyA')) sm -= 1;
      }
      const y = p.yaw * D2R;
      let wx = -Math.sin(y) * fm + Math.cos(y) * sm;
      let wz = -Math.cos(y) * fm - Math.sin(y) * sm;
      const len = Math.hypot(wx, wz);
      if (len > 0) { wx /= len; wz /= len; }
      let speed = p.weapon.def.maxSpeed;
      b.walking = k.has('ShiftLeft') || k.has('ShiftRight');
      // Stance speed caps as in CS2: the crouch modifier (0.34 at full crouch) blends with the duck amount, and
      // the walk key (0.52) is ignored while ducking, so crouch-walking is 0.34 × weapon speed, never compounded.
      if (b.duck > 0.001 || b.duckWant) speed *= 1 + (MOVE.crouchScale - 1) * b.duck;
      else if (b.walking) speed *= MOVE.walkScale;
      const jump = !this.frozen && !this.lockMove && now - this.jumpQueuedAt < 0.12;
      if (jump && b.onGround) this.jumpQueuedAt = -1;
      b.simulate(wx, wz, speed, jump, DT);
      if (b.justLanded) p.weapon.onLand();
      p.rig.anim.step(DT, b.vel, p.yaw, b.duck, b.onGround, p.pitch + p.aimPunch);
      p.aimPunch *= Math.exp(-AIM_PUNCH.decay * DT);
      if (p.aimPunch < 0.001) p.aimPunch = 0;
      p.weapon.update(DT, now, b, { yaw: p.yaw, pitch: p.pitch });
      if (p.weapon.infinite && p.weapon.ammo === 0 && !p.weapon.reloading) p.weapon.startReload(now);
      // a reload started (R key, empty-mag auto reload, dry fire): play the CS2 reload viewmodel clip + sounds
      const rl = p.weapon.reloading;
      if (rl !== this.wasReloading) { this.wasReloading = rl; if (rl && !p.weapon.def.melee) this.onReloadStart(); }
    } else {
      b.prev.copy(b.pos);
    }

    for (const bot of this.bots) {
      bot.tick(DT, now);
      // footsteps: an important audio cue
      if (bot.alive && bot.body.onGround && bot.body.speed2d > 0.55 * bot.weapon.def.maxSpeed) {
        bot.stepAcc = (bot.stepAcc || 0) + bot.body.speed2d * DT;
        if (bot.stepAcc > 75) { bot.stepAcc = 0; if (!this.headless) this.sound.step(bot.body.pos); }
      }
    }
    // scheduled viewmodel SoundEvents (draw / reload clip timings, game time) in clip order
    for (let i = 0; i < this.sfx.length;) {
      if (this.sfx[i].at <= now) { const ev = this.sfx[i].name; this.sfx.splice(i, 1); if (!this.headless) this.sound.event(ev); }
      else i++;
    }

    if (this.mode === 'duel') this.duelTick();
    else if (this.mode === 'bomb') this.bombTick();
    else if (this.mode === 'spray') this.sprayTick();
    else if (this.mode === 'strafe') this.strafeTick();
    else if (this.mode === 'aimtest') this.aimTest?.tick();
    else if (this.briefing) this.briefing.tick();
    else if (this.drill) this.drill.tick();
    else if (this.mode === 'spec') this.specTick();
    else if (this.mode === 'online') this.net?.tick();
  }

  frame(t) {
    requestAnimationFrame((tt) => this.frame(tt));
    const real = Math.min((t - this.last) / 1000, 0.1);
    this.last = t;
    const running = !this.paused || !!this.net; // an online match doesn't stop for the menu
    if (running) {
      this.acc += this.mode === 'spec' && this.slow ? real * 0.25 : real;
      while (this.acc >= DT) { this.now += DT; this.tick(); this.acc -= DT; }
    }
    const alpha = this.acc / DT;
    const p = this.player, b = p.body, w = p.weapon;

    const freeCam = this.mode === 'spec' && this.specView === 'free';
    for (const bot of this.bots) {
      bot.render(alpha); bot.mesh.updateMatrixWorld(true);
      bot.updateSpecOverlays(freeCam && this.xray, freeCam && this.losLines);
    }
    this.updateNavOverlay(freeCam && this.showNav);
    this.aimCal?.render();
    if (this.heat) this.heat.show(freeCam && this.meta ? this.heatLayer : -1);
    if (this.meta) {
      this.threatView ||= new ThreatView(this.scene);
      const tb = freeCam && this.threatOf ? this.specBot(this.threatOf) : null;
      this.threatView.show(tb?.know && tb.alive ? tb : null, this.meta.vis);
    }
    if (running) this.handleFire(this.now + this.acc);
    w.updatePunch(this.now + this.acc);

    // camera
    let povBot = null;
    if (this.mode === 'spec') povBot = this.specCamera(real, alpha);
    else {
      p.eyeSmooth -= b.originShift; b.originShift = 0; // keep the view still when the hull shifts in the air
      p.eyeSmooth += (b.eye - p.eyeSmooth) * Math.min(1, real * 14);
      this.camera.position.lerpVectors(b.prev, b.pos, alpha);
      this.camera.position.y += p.eyeSmooth;
      this.camera.rotation.set((p.pitch + p.aimPunch + w.punch.p * VIEW_RECOIL) * D2R, (p.yaw - w.punch.y * VIEW_RECOIL) * D2R, 0);
      const watch = this.net?.watching();
      if (watch) { // online, dead: look out of the eyes of someone still playing
        povBot = watch;
        this.camera.position.lerpVectors(watch.body.prev, watch.body.pos, alpha);
        this.camera.position.y += watch.body.eye;
        this.camera.rotation.set(watch.pitch * D2R, watch.yaw * D2R, 0);
      }
    }

    const cine = this.briefing?.camera(this.camera);
    this.updateViewmodel(real);
    this.updateEffects(real);
    this.updateHud();
    this.sound.setListener(this.camera.position, this.camera.getWorldDirection(this._camDir ||= new THREE.Vector3()));

    this.renderer.clear();
    if (povBot) povBot.mesh.visible = false; // don't render the body we're looking out of
    this.renderer.render(this.scene, this.camera);
    if (povBot) povBot.mesh.visible = povBot.alive;
    const subj = this.viewSubject();
    if (subj?.alive && !cine) { this.renderer.clearDepth(); this.renderer.render(this.vmScene, this.vmCamera); }
  }

  // who the first-person view belongs to: the player, a spectated bot, or nobody (free camera)
  viewSubject() {
    if (this.mode !== 'spec') return this.player;
    return this.specView === 'free' ? null : this.specBot(this.specView);
  }

  // spectate: open the bot sliders beside the running round (frees the mouse), and go back
  openTuner() {
    if (this.mode !== 'spec') return;
    $('tunB-sec').classList.toggle('hidden', !!this.aimCal);
    $('tunA-title').textContent = this.aimCal ? 'Shooter · AK-47' : 'Blue · M4A4';
    $('tuner').classList.toggle('single', !!this.aimCal);
    this.specTuners?.[0].setSimple(!!this.aimCal);
    this.tuning = true;
    document.exitPointerLock(); // pointerlockchange shows the panel
  }
  closeTuner(toMenu = false) {
    if (!toMenu) { this.lock(); return; } // the panel closes once the mouse is captured again (pointerlockchange)
    this.releaseKeys();
    $('tuner').classList.add('hidden');
    this.tuning = false; this.paused = true;
    $('menu').classList.remove('hidden'); this.renderMenuStats();
  }

  // next / previous camera: free camera, then each live bot (only one team's with `team`)
  cycleSpecView(dir, team = null) {
    const ids = this.bots.filter(b => b.alive && (!team || b.team === team)).map(b => b.specId);
    if (!team) ids.unshift('free');
    if (!ids.length) return;
    const i = ids.indexOf(this.specView);
    this.setSpecView(ids[(i + dir + ids.length) % ids.length] ?? ids[0]);
  }

  setSpecView(v) {
    if (v === this.specView) return;
    if (v === 'free' && this.specView !== 'free') { // start the free camera where the POV was
      const bot = this.specBot(this.specView);
      this.fc.pos.copy(this.camera.position); this.fc.yaw = bot.yaw; this.fc.pitch = bot.pitch;
    }
    this.specView = v;
    this.keys.clear();
  }

  // spectator camera: fly freely (noclip, real time even in slow motion) or look out of a bot's eyes
  specCamera(real, alpha) {
    const cam = this.camera;
    if (this.specView === 'free') {
      const fc = this.fc, k = this.keys;
      const f = dirFromAngles(fc.yaw, fc.pitch), r = dirFromAngles(fc.yaw - 90, 0);
      const mv = new THREE.Vector3();
      if (k.has('KeyW')) mv.add(f);
      if (k.has('KeyS')) mv.sub(f);
      if (k.has('KeyD')) mv.add(r);
      if (k.has('KeyA')) mv.sub(r);
      if (k.has('Space')) mv.y += 1;
      if (k.has('ControlLeft') || k.has('KeyC')) mv.y -= 1;
      if (mv.lengthSq() > 0) {
        const speed = (k.has('ShiftLeft') || k.has('ShiftRight')) ? 1600 : 550;
        fc.pos.addScaledVector(mv.normalize(), speed * real);
      }
      cam.position.copy(fc.pos);
      cam.rotation.set(fc.pitch * D2R, fc.yaw * D2R, 0);
      return null;
    }
    const bot = this.specBot(this.specView), w = bot.weapon;
    w.updatePunch(this.now + this.acc);
    cam.position.lerpVectors(bot.body.prev, bot.body.pos, alpha);
    cam.position.y += bot.body.eye;
    cam.rotation.set((bot.pitch + bot.aimPunch + w.punch.p * VIEW_RECOIL) * D2R, (bot.yaw - w.punch.y * VIEW_RECOIL) * D2R, 0);
    return bot;
  }

  // ---------------------------------------------------------------- shooting
  handleFire(now) {
    const p = this.player, w = p.weapon;
    if (!p.alive || this.frozen || this.bombUse) { this.clickQueued = this.stabQueued = false; return; } // bombUse: planting / defusing
    if (w.def.melee) {
      // knife: Mouse2 stabs (takes priority), Mouse1 slashes; both repeat while held
      if (this.mouseRightDown && w.canFire(now, true)) this.playerMelee(now, true);
      else if (this.mouseDown && w.canFire(now, false)) this.playerMelee(now, false);
      this.clickQueued = false; this.stabQueued = false;
      return;
    }
    if (w.def.automatic) {
      let n = 0;
      while (this.mouseDown && w.canFire(now) && n++ < 3) this.playerShoot(now);
    } else if (this.clickQueued && w.canFire(now)) {
      this.playerShoot(now);
    }
    if ((this.clickQueued || (this.mouseDown && w.def.automatic)) && w.ammo === 0 && !w.reloading) {
      this.sound.dry(w.def.id === 'pistol'); w.startReload(now);
    }
    this.clickQueued = false;
  }

  // a shot draws the enemy bots' attention (bot/index.js notice): the ones it hit or passed close to (80 u) know
  // where it came from; the others within earshot (3000 u) hear it
  shotNoise(shooter, origin, dir, hit) {
    for (const b of this.bots) {
      if (!b.alive || b === shooter || !(b.enemies ? b.enemies.includes(shooter) : b.foe() === shooter)) continue;
      const c = b.chestPos(), t = Math.max(0, Math.min(hit.t, c.clone().sub(origin).dot(dir)));
      if (hit.bot === b || origin.clone().addScaledVector(dir, t).distanceTo(c) < 80) b.notice('shot', origin, this.now);
      else if (origin.distanceTo(c) < 3000) b.notice('gun', origin, this.now);
    }
  }

  // team: bullets pass through that team's bots (no friendly fire between spectated bots)
  trace(origin, dir, { bots = false, player = false, skip = null, team = null } = {}) {
    const wh = this.world.raycast(origin, dir, 8192);
    let best = wh ? { t: wh.t, world: wh } : { t: 8192 };
    if (bots) {
      for (const b of this.bots) {
        if (!b.alive || b === skip || (team && b.team === team)) continue;
        const h = b.hitRig().trace(origin, dir, best.t);
        if (h) best = { t: h.t, bot: b, group: h.group };
      }
    }
    if (player && this.player.alive) {
      const p = this.player;
      const h = p.hitRig().trace(origin, dir, best.t);
      if (h) best = { t: h.t, player: true, group: h.group };
    }
    best.point = origin.clone().addScaledVector(dir, best.t);
    return best;
  }

  // CS2 bullet trace with air distance falloff (rangeModifier^(d/500)) and material penetration
  // (server.dll EvaluateBulletPenetration). Entities behind penetrable walls can be hit; `damage` on the
  // returned hit is the post-wall, post-distance-falloff damage before hitgroup / armor scaling.
  traceShot(origin, dir, { bots = false, player = false, skip = null, team = null, def = null, baseDamage = def?.damage ?? 0 } = {}) {
    const maxT = def?.maxRange ?? 8192;
    const rangeMod = def?.rangeMod ?? 1;
    const penPower = def?.penPower ?? 1;
    const intervals = this.world.raycastIntervals(origin, dir, maxT);
    const entities = [];
    if (bots) {
      for (const b of this.bots) {
        if (!b.alive || b === skip || (team && b.team === team)) continue;
        const h = b.hitRig().trace(origin, dir, maxT);
        if (h) entities.push({ t: h.t, bot: b, group: h.group });
      }
    }
    if (player && this.player.alive) {
      const p = this.player;
      const h = p.hitRig().trace(origin, dir, maxT);
      if (h) entities.push({ t: h.t, player: true, group: h.group });
    }
    entities.sort((a, b) => a.t - b.t);
    const pointAt = (t) => origin.clone().addScaledVector(dir, t);
    let damage = baseDamage;
    let cursor = 0, wi = 0, ei = 0, penLeft = PENETRATION.count;
    const wallHits = [], impacts = [];
    while (wi < intervals.length || ei < entities.length) {
      const w = intervals[wi], e = entities[ei];
      const tw = w ? w.tmin : Infinity, te = e ? e.t : Infinity;
      if (te <= tw && te <= maxT) {
        if (te > cursor) damage *= Math.pow(rangeMod, (te - cursor) / 500);
        return {
          t: te, bot: e.bot, player: e.player, group: e.group, point: pointAt(te),
          damage, wallHits, impacts, penetrated: wallHits.length > 0,
        };
      }
      if (!w) {
        return { t: maxT, point: pointAt(maxT), damage: 0, wallHits, impacts, penetrated: wallHits.length > 0 };
      }
      if (tw > cursor) damage *= Math.pow(rangeMod, (tw - cursor) / 500);
      const thickness = w.tmax - w.tmin;
      const material = w.box.material || 'concrete';
      const entryPoint = pointAt(w.tmin);
      const entryWorld = { t: w.tmin, axis: w.axis, sign: w.sign, box: w.box };
      const entry = { point: entryPoint, world: entryWorld, surface: material };
      if (penLeft <= 0 || w.tmax > PENETRATION.maxDistance) {
        impacts.push({ ...entry, stopped: true });
        wallHits.push({ ...entry, thickness, stopped: true, lost: 0, damageAfter: 0 });
        return { t: w.tmin, world: entryWorld, point: entryPoint, damage: 0, wallHits, impacts, penetrated: wallHits.length > 1, stopped: true };
      }
      const pen = penetrateSurface(damage, thickness, penPower, material);
      if (pen.stopped) {
        impacts.push({ ...entry, stopped: true });
        wallHits.push({ ...entry, thickness, stopped: true, lost: pen.lost, damageAfter: 0 });
        return { t: w.tmin, world: entryWorld, point: entryPoint, damage: 0, wallHits, impacts, penetrated: wallHits.length > 1, stopped: true };
      }
      damage = pen.damage;
      penLeft--;
      impacts.push({ ...entry, penetrated: true });
      wallHits.push({ ...entry, thickness, stopped: false, lost: pen.lost, damageAfter: damage, pen });
      const exitWorld = { t: w.tmax, axis: w.exitAxis, sign: w.exitSign, box: w.box };
      impacts.push({ point: pointAt(w.tmax), world: exitWorld, surface: material, exit: true, penetrated: true });
      cursor = w.tmax;
      wi++;
    }
    return { t: maxT, point: pointAt(maxT), damage: 0, wallHits, impacts, penetrated: wallHits.length > 0 };
  }

  // wall bullet holes for a shot: one hole per wall entry / exit it reached
  addShotDecals(hit, sprayIndex = -1) {
    if (!hit || !hit.impacts) return;
    for (const im of hit.impacts) {
      const idx = (sprayIndex >= 0 && im.world?.box?.kind === 'spray') ? sprayIndex : -1;
      this.addDecal(im.point, im.world, idx);
    }
  }

  // knife attack (CKnife::SwingOrStab): stab = Mouse2 (32 u reach), otherwise slash (48 u reach); backstab when the
  // victim faces away (dot > 0.475), first slash 40 / quick follow-up 25 / back 90, stab 65 / back 180.
  playerMelee(now, stab) {
    const p = this.player, w = p.weapon, b = p.body, m = w.def.melee;
    const spec = stab ? m.stab : m.slash;
    const first = !stab && w.knifeFirstSwing(now);
    const origin = p.eyePos();
    const dir = dirFromAngles(p.yaw, p.pitch + p.aimPunch);
    const tr = this.trace(origin, dir, { bots: true });
    const hit = tr.t <= spec.range ? tr : { point: origin.clone().addScaledVector(dir, spec.range), world: null, bot: null };
    let didHit = false, back = false, dmg = 0;
    const meleeKind = stab ? 2 : 1;
    if (hit.bot) {
      didHit = true;
      const bot = hit.bot;
      const f = dirFromAngles(bot.yaw, 0); // victim's facing
      const tx = bot.body.pos.x - b.pos.x, tz = bot.body.pos.z - b.pos.z, tl = Math.hypot(tx, tz) || 1;
      back = (tx * f.x + tz * f.z) / tl > m.backstabDot;
      const base = stab ? (back ? spec.backstab : spec.damage) : (back ? spec.backstab : first ? spec.damage : spec.followUp);
      const distDmg = base * Math.pow(w.def.rangeMod, hit.t / 500);
      const preArmor = bot.armor > 0, preHelmet = bot.helmet;
      addFlinch(bot, w.def, hit.group, hit.t, preArmor, preHelmet, base, distDmg);
      const hitRes = bot.takeHit(w.def, hit.group, distDmg);
      dmg = hitRes.healthLost;
      if (!this.net) bot.body.tag(hit.group);
      this.net?.shot(hit, dmg, meleeKind, hitRes.armorLost);
      this.hitmarker(hit.group === 'head');
      if (!this.headless) this.sound.knife(stab ? 'stab' : 'hit');
      if (!bot.alive) this.onBotKilled(bot, hit.group === 'head');
      if (this.mode === 'duel') {
        const r = this.round;
        r.dmgGiven += Math.min(dmg, dmg + bot.health); r.hitsGiven++;
        if (r.visibleAt && !r.firstShotAt) { r.firstShotAt = now; r.firstShotHit = true; this.stats.duel.firstShots++; this.stats.duel.firstHits++; }
      }
    } else if (hit.world) {
      didHit = true;
      if (!this.headless) this.sound.knife('hitWall', hit.point);
      this.net?.shot(hit, 0, meleeKind);
    } else {
      if (!this.headless) this.sound.knife('slash');
      this.net?.shot(hit, 0, meleeKind);
    }
    w.knifeAttack(now, stab, didHit);
    this.vmKnifeSwing = { t: 0, dur: stab ? 0.38 : 0.26, stab, back, dir: this.vmKnifeDir = -(this.vmKnifeDir || 1) };
    // CS2 viewmodel clip for this attack: light = slash, heavy = stab; miss / hit / backstab variants (1 and 2 alternate)
    const v = this.knifeVariant = ((this.knifeVariant || 0) + 1) & 1;
    this.knifePlay(stab
      ? (back ? 'heavy_backstab_knife' : didHit ? 'heavy_hit1_knife' : 'heavy_miss1_knife')
      : (back ? (v ? 'light_backstab2_knife' : 'light_backstab_knife') : didHit ? (v ? 'light_hit2_knife' : 'light_hit1_knife') : (v ? 'light_miss2_knife' : 'light_miss1_knife')));
  }

  // The bomb in first person while planting / defusing: an original block-built charge (olive case, keypad, a small
  // screen that fills with the progress, two wires). Plant: held in front, then set down as the code is typed (a
  // finger pressing keys). Defuse: on the ground ahead, a cutter working at the wires.
  updateVmBomb(use, dt) {
    if (!this.vmBomb) {
      const g = this.vmBomb = new THREE.Group(), M = (c, e = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, emissive: e ? c : 0, emissiveIntensity: e });
      const box = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); return o; };
      box(10, 3.2, 6, M(0x4b5530), 0, 0, 0);                         // case
      box(10.4, 0.6, 6.4, M(0x2c311f), 0, -1.4, 0);                  // base plate
      box(4.2, 0.3, 2.6, M(0x15171a), -1.8, 1.7, -0.6);              // panel
      this.vmBombBar = box(3.6, 0.32, 0.7, M(0x40ff70, 1.4), -1.8, 1.75, -1.2); // progress screen
      this.vmBombLed = box(0.5, 0.4, 0.5, M(0xff3030, 1.5), 3.6, 1.8, -2);
      for (let i = 0; i < 6; i++) box(0.7, 0.3, 0.6, M(0xb9b9b0), -3.1 + (i % 3) * 1.3, 1.75, 0.5 + Math.floor(i / 3) * 0.9); // keys
      const wire = (c, x) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 6.6, 6), M(c)); o.rotation.x = Math.PI / 2; o.position.set(x, 1.7, 0.2); g.add(o); };
      wire(0xd02020, 2.2); wire(0x2050d0, 3.0);
      this.vmBombHand = box(1.1, 3, 1.1, M(0x6b5a48), -1.8, 3.5, 0.6); // fingertip / cutter
      g.scale.setScalar(0.6); g.visible = false; this.vmScene.add(g);
    }
    const g = this.vmBomb;
    g.visible = !!use || this.vmUse > 0.05;
    if (!g.visible) return;
    const k = use?.k ?? 1, t = this.now;
    const up = this.vmUse; // 0..1 as it comes into view
    if ((use?.kind ?? this.vmBombKind) === 'defuse') {
      this.vmBombKind = 'defuse';
      g.position.set(0, -4.8 - (1 - up) * 8, -16); g.rotation.set(0.95, 0, 0);
      this.vmBombHand.position.set(2.6 + Math.sin(t * 9) * 0.6, 2.6 + Math.abs(Math.sin(t * 6)) * 0.6, 0.2);
      this.vmBombHand.material.color.setHex(0x8a8f96);
    } else {
      this.vmBombKind = 'plant';
      // held at chest height, set down over the plant
      g.position.set(0, -3.2 - k * 1.8 - (1 - up) * 8, -14 - k * 1.5); g.rotation.set(0.6 + k * 0.35, 0, 0);
      const key = Math.floor(t * 4) % 6;
      this.vmBombHand.position.set(-3.1 + (key % 3) * 1.3, 2.2 + Math.max(0, Math.sin(t * 25)) * 0.9, 0.5 + Math.floor(key / 3) * 0.9);
      this.vmBombHand.material.color.setHex(0x6b5a48);
    }
    this.vmBombBar.scale.x = Math.max(0.02, Math.min(1, k));
    this.vmBombBar.position.x = -1.8 - 1.8 * (1 - this.vmBombBar.scale.x);
    this.vmBombLed.material.emissiveIntensity = (t * 3) % 1 < 0.5 ? 2 : 0.2;
  }

  // start a CS2 knife viewmodel clip (one-shot clips fall back to the idle loop when they finish)
  knifePlay(name) {
    if (!name) return;
    this.knifeClip = { name, t: 0, loop: name === 'idle_knife' };
  }

  toggleKnife() {
    const p = this.player;
    if (p.current === 'knife') this.switchWeapon(p.lastWeapon && p.lastWeapon !== 'knife' ? p.lastWeapon : p.primary);
    else this.switchWeapon('knife');
  }

  playerShoot(now) {
    const p = this.player, w = p.weapon, b = p.body;
    const accurate = w.isAccurate(b), speed = b.speed2d;
    const view = { yaw: p.yaw, pitch: p.pitch };
    const res = w.fire(now, b, view);
    this.sound.shot(null, w.def.id);
    this.kick = 1; this.flashT = 0.04;
    const origin = p.eyePos();
    const dir = dirFromAngles(p.yaw - res.dy, p.pitch + p.aimPunch + res.dp);
    const hit = this.traceShot(origin, dir, { bots: true, def: w.def });
    if (hit.impacts?.length) this.addShotDecals(hit, this.mode === 'spray' ? res.index : -1);
    if (this.drill?.onShot(now, hit, { accurate, speed })) { // Exercises: the drill decides what this shot did
      if (hit.bot) { this.hitmarker(hit.group === 'head'); this.sound.hit(hit.group === 'head', true, true); }
      return;
    }
    if (this.aimTest) { // aim test: targets don't take damage, the test decides what a hit does
      if (hit.bot) { this.hitmarker(hit.group === 'head'); this.sound.hit(hit.group === 'head', true, true); }
      this.aimTest.onShot(now, res.punch, hit); // recoil of this bullet: aim point without spread
      return;
    }
    this.shotNoise(p, origin, dir, hit);

    if (hit.bot) {
      const bot = hit.bot;
      const preArmor = bot.armor > 0, preHelmet = bot.helmet;
      addFlinch(bot, w.def, hit.group, hit.t, preArmor, preHelmet, w.def.damage, hit.damage);
      const hitRes = bot.takeHit
        ? bot.takeHit(w.def, hit.group, hit.damage)
        : evaluateDamage(w.def, hit.group, hit.damage, bot.armor, bot.helmet);
      if (!bot.takeHit) bot.damage?.(hitRes.healthLost);
      const dmg = hitRes.healthLost;
      if (!this.net) bot.body.tag(hit.group);
      this.net?.shot(hit, dmg, 0, hitRes.armorLost);
      this.hitmarker(hit.group === 'head');
      this.sound.hit(hit.group === 'head', preArmor, preHelmet);
      if (!bot.alive) this.onBotKilled(bot, hit.group === 'head');
      if (this.mode === 'duel') { this.round.dmgGiven += Math.min(dmg, dmg + bot.health); this.round.hitsGiven++; }
      this.demo.shot('you', p, res, hit, dmg);
    } else if (hit.world) {
      this.demo.shot('you', p, res, hit, 0);
      this.net?.shot(hit, 0);
    } else { this.demo.shot('you', p, res, hit, 0); this.net?.shot(hit, 0); }

    if (this.mode === 'duel') {
      const st = this.stats.duel, r = this.round;
      st.shots++; if (hit.bot) { st.hits++; if (hit.group === 'head') st.heads++; }
      if (r.visibleAt && !r.firstShotAt) {
        r.firstShotAt = now; r.firstShotHit = !!hit.bot;
        st.firstShots++; if (hit.bot) st.firstHits++;
      }
    } else if (this.mode === 'spray') {
      const s = this.spray;
      if (now - s.lastShot > 0.5 || !s.cur) s.cur = { pts: [], dist: 0 };
      s.lastShot = now;
      if (hit.world?.box.kind === 'spray') { s.cur.pts.push([hit.point.x, hit.point.y]); s.cur.dist = hit.t; }
      s.cur.count = (s.cur.count || 0) + 1;
    } else if (this.mode === 'strafe') {
      const st = this.stats.strafe, s = this.strafe;
      st.shots++; if (accurate) st.accurate++;
      st.speeds.push(speed);
      if (hit.bot) { st.hits++; if (hit.group === 'head') st.heads++; }
      s.log.unshift({ speed, accurate, hit: !!hit.bot, head: hit.group === 'head' });
      s.log.length = Math.min(s.log.length, 8);
    }
  }

  onBotKilled(bot, head) {
    this.sound.kill();
    this.killfeed(`You ⟶ ${this.mode === 'duel' ? 'Bot' : 'Dummy'}${head ? ' ⊕' : ''}`, true);
    if (this.mode === 'duel') this.round.killHead = head;
    this.drill?.onKill(bot, head);
    if (this.mode === 'strafe') {
      this.stats.strafe.kills++;
      this.strafe.respawn.push({ bot, at: this.now + 0.7 });
    }
  }

  botFire(bot, now) {
    const def = bot.weapon.def;
    const res = bot.weapon.fire(now, bot.body, { yaw: bot.yaw, pitch: bot.pitch });
    bot.lastShotAt = now; // heard by the other bot's threat map
    const origin = bot.eyePos();
    const dir = dirFromAngles(bot.yaw - res.dy, bot.pitch + bot.aimPunch + res.dp);
    const spec = this.mode === 'spec';
    const hit = this.traceShot(origin, dir, { player: !spec, bots: spec, skip: bot, team: spec ? bot.team : null, def });
    if (hit.impacts?.length) this.addShotDecals(hit, -1);
    this.shotNoise(bot, origin, dir, hit);
    this.drill?.onBotShot(bot, hit);
    const pov = spec && this.specView === bot.specId;
    if (!this.headless) this.sound.shot(pov ? null : origin, bot.weapon.def.id);
    if (pov) { this.kick = 1; this.flashT = 0.04; }
    if (spec) {
      this.aimCal?.onFire(bot, now);
      this.spec.stats[bot.specId].shots++;
      // reaction: from the moment it saw the other bot to its first shot this round
      const fs = this.round.firstShot;
      if (!fs[bot.specId] && bot.seenAt !== null) { fs[bot.specId] = true; this.spec.stats[bot.specId].reactions.push(now - bot.seenAt); }
    }
    if (this.settings.showTracers) {
      const from = origin.clone().addScaledVector(dir, 20); from.y -= 8;
      this.addTracer(from, hit.point);
    }
    if (hit.bot) {
      this.botHitsBot(bot, hit, now);
    } else if (hit.player) {
      const p = this.player;
      const hitRes = evaluateDamage(def, hit.group, hit.damage, p.armor, p.helmet);
      this.demo.shot('bot', bot, res, hit, hitRes.healthLost);
      this.hurtPlayer(hitRes.healthLost, hit.group, def, hit.t, hitRes.armorLost, hit.damage);
      if (!p.alive) this.killfeed(`Bot ⟶ You${hit.group === 'head' ? ' ⊕' : ''}`, false);
    } else {
      this.demo.shot('bot', bot, res, hit, 0);
    }
  }

  // we got shot (by a bot, or by someone online); def / dist of the shooter's weapon give the CS2 aim punch.
  // armorLost is the exact durability loss computed by the CS2 armor formula (fallback to the old approximation
  // for older online peers that only send dmg).
  hurtPlayer(dmg, group, def = null, dist = 0, armorLost = null, distanceDamage = null) {
    const p = this.player;
    const preArmor = p.armor > 0, preHelmet = p.helmet;
    // aim punch (flinch) when tagged: kevlar cuts body kick 20×, a helmet cancels headshot kick, arms/legs none
    if (def) addFlinch(p, def, group, dist, preArmor, preHelmet, def.damage, distanceDamage);
    p.health -= dmg; p.lastHurtAt = this.now;
    p.body.tag(group);
    const arLoss = armorLost != null ? armorLost : Math.floor(dmg * 0.4);
    p.armor = Math.max(0, p.armor - arLoss);
    this.sound.hurt();
    $('damage-flash').classList.add('show');
    setTimeout(() => $('damage-flash').classList.remove('show'), 60);
    if (this.round) { this.round.dmgTaken += dmg + Math.min(0, p.health); this.round.hitsTaken++; }
    if (p.health <= 0) { p.health = 0; p.alive = false; }
  }

  // ---------------------------------------------------------------- drills
  sprayTick() {
    const s = this.spray;
    if (s.cur && this.now - s.lastShot > 0.5) {
      const pts = s.cur.pts;
      if (pts.length >= 3) {
        const cx = avg(pts.map(q => q[0])), cy = avg(pts.map(q => q[1]));
        const rms = Math.sqrt(avg(pts.map(q => (q[0] - cx) ** 2 + (q[1] - cy) ** 2)));
        s.last = { n: s.cur.count, onWall: pts.length, rmsCm: rms * 2.54, distM: s.cur.dist / UNITS_PER_M };
        this.stats.spray.groups.push(s.last);
      }
      s.cur = null;
    }
  }

  strafeTick() {
    const s = this.strafe, b = this.player.body;
    const thr = this.player.weapon.def.maxSpeed * MOVE.accurateFraction;
    const sp = b.onGround ? b.speed2d : 999;
    if (sp > thr) {
      if (sp < s.prevSpeed - 0.5) { if (s.decelStart === null) s.decelStart = this.now - DT; }
      else s.decelStart = null;
    } else if (s.prevSpeed > thr && s.decelStart !== null) {
      s.lastStop = this.now - s.decelStart;
      if (s.lastStop < 0.6) this.stats.strafe.stops.push(s.lastStop);
      s.decelStart = null;
    }
    s.prevSpeed = sp;
    for (const r of s.respawn) {
      if (this.now >= r.at) {
        r.bot.spawn(-350 + Math.random() * 700, r.bot.body.pos.z, 'strafe', { strafeBounds: [-420, 420], lookAt: this.player.eyePos() });
        r.done = true;
      }
    }
    s.respawn = s.respawn.filter(r => !r.done);
  }

  // ---------------------------------------------------------------- effects
  addDecal(point, hit, index) {
    const n = new THREE.Vector3(); n.setComponent(hit.axis, hit.sign);
    const spray = index >= 0;
    const color = spray ? new THREE.Color().setHSL(0.15 - Math.min(index, 29) / 29 * 0.15, 1, index === 0 ? 0.95 : 0.5) : new THREE.Color(0x15171a);
    const m = new THREE.Mesh(this.decalGeo ||= new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
    const size = spray ? 4 : 2.5;
    m.scale.set(size, size, 1);
    m.position.copy(point).addScaledVector(n, 0.2);
    m.lookAt(point.clone().addScaledVector(n, 10));
    this.scene.add(m);
    this.decals.push(m);
    if (this.decals.length > 400) { const o = this.decals.shift(); this.scene.remove(o); o.material.dispose(); }
  }

  addTracer(a, b) {
    if (this.headless) return;
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.8 }));
    line.userData.life = 0.12;
    this.scene.add(line);
    this.tracers.push(line);
  }

  updateEffects(dt) {
    for (const t of this.tracers) {
      t.userData.life -= dt;
      t.material.opacity = Math.max(0, t.userData.life / 0.12) * 0.8;
      if (t.userData.life <= 0) { this.scene.remove(t); t.geometry.dispose(); t.material.dispose(); }
    }
    this.tracers = this.tracers.filter(t => t.userData.life > 0);
  }

  updateViewmodel(dt) {
    const p = this.viewSubject() || this.player, wid = p.weapon.def.id;
    const isPistol = wid === 'pistol', isKnife = wid === 'knife';
    const rifleId = wid === 'rifle2' ? 'm4a4' : 'ak47';
    const rigId = isKnife ? 'knife' : isPistol ? 'deagle' : rifleId;
    // first-person arms of the agent we are looking out of (player: SAS; a spectated bot: its own agent)
    const fpAgent = p.color !== undefined ? agentForColor(p.color) : 'ctm_sas';
    const rig = this.vmRigs[fpAgent + ':' + rigId] || null; // CS2 viewmodel rig (preferred)
    // fallbacks if the CS2 viewmodel assets are missing: old arms-on-rifle-clips rig / box weapons
    const fpKey = isKnife ? 'knife' : rifleId;
    const fp = rig ? null : (isKnife || !isPistol) ? this.vmFp[fpAgent + ':' + fpKey] : null;
    const oldRifle = !rig && !isPistol && !isKnife && !fp && this.vmWeapons[rifleId];
    const oldKnife = !rig && isKnife && !fp && this.vmKnifeAlone;
    for (const m of this.vmParts.rifle) m.visible = !rig && !isPistol && !isKnife && !oldRifle && !fp;
    for (const m of this.vmParts.pistol) m.visible = !rig && isPistol;
    for (const m of this.vmParts.knife) m.visible = !rig && isKnife && !fp && !oldKnife;
    for (const id of Object.keys(this.vmWeapons)) this.vmWeapons[id].visible = !!oldRifle && id === rifleId;
    if (this.vmKnifeAlone) this.vmKnifeAlone.visible = !!oldKnife;
    for (const k of Object.keys(this.vmFp)) this.vmFp[k].rig.root.visible = this.vmFp[k] === fp;
    for (const k of Object.keys(this.vmRigs)) this.vmRigs[k].holder.visible = this.vmRigs[k] === rig;
    let flashRig = false;
    if (rig) {
      // CS2 viewmodel clips: knife idle/draw/attacks; guns idle/draw/reload (+ reload_empty for the Deagle)
      if (isKnife) {
        const C = this.knifeClip || (this.knifeClip = { name: 'idle_knife', t: 0 });
        C.t += dt;
        const info = viewmodelClip('knife', C.name) || viewmodelClip('knife', 'idle_knife');
        if (info && !info.loop && C.t >= info.duration) { C.name = 'idle_knife'; C.t = 0; }
        rig.update(C.name, C.t);
      } else {
        let C = this.gunClip;
        if (!C || C.wid !== rigId) C = this.gunClip = { wid: rigId, name: 'idle', t: 0 };
        const info = viewmodelClip(rigId, C.name) || viewmodelClip(rigId, 'idle');
        C.t += dt;
        if (info && C.name !== 'idle' && !info.loop) {
          if (C.name === 'draw') { if (C.t >= info.duration) { C.name = 'idle'; C.t = 0; } }
          else if (C.name === 'reload' || C.name === 'reload_empty') {
            if (!p.weapon.reloading) { C.name = 'idle'; C.t = 0; }
            else if (C.t >= info.duration) C.t = info.duration - 1e-4; // hold the last frame until the mag is full
          }
        }
        rig.update(C.name, C.t);
      }
      // light view bob + recoil kick on top of the clips (simulator view space: x right, y up, -z forward)
      const kb = p.body.onGround ? Math.min(1, p.body.speed2d / 250) : 0, tt = this.now * 9;
      rig.holder.position.set(Math.sin(tt) * 0.45 * kb, Math.abs(Math.cos(tt)) * 0.35 * kb, isKnife ? 0 : this.kick * 1.1);
      rig.holder.rotation.set(isKnife ? 0 : this.kick * 0.05, 0, Math.sin(tt * 0.5) * 0.012 * kb);
      if (!isKnife && this.flashT > 0 && rig.getMuzzle(_vmMuzzle)) {
        this.vmFlash.position.copy(_vmMuzzle); this.vmFlash.rotation.z = Math.random() * Math.PI; this.vmFlash.visible = true; flashRig = true;
      }
    } else if (fp) {
      // fallback: pose the arms on the same clips + aim pitch as the hitbox rig, then pin the weapon (wpn bone) to the framing
      fp.rig.update(p.rig.anim, p.rig.anim.phase, p.pitch || 0);
      fp.rig.root.matrix.multiplyMatrices(fp.goal, fp.inv.copy(fp.rig.wpnWorld).invert());
      fp.rig.root.matrixWorldNeedsUpdate = true;
    }
    if (!flashRig) this.vmFlash.visible = false;
    this.kick = Math.max(0, this.kick - dt * 12);
    const sp = p.body.speed2d / 250, t = this.now * 9;
    const bob = p.body.onGround ? sp : 0;
    const rel = p.weapon.reloading ? 1 : 0;
    this.vmReload = (this.vmReload || 0) + (rel - (this.vmReload || 0)) * Math.min(1, dt * 10);
    this.vm.position.set(7 + Math.sin(t) * 0.5 * bob, -7.5 + Math.abs(Math.cos(t)) * 0.4 * bob - this.vmReload * 6, -13 + this.kick * 1.6);
    this.vm.rotation.set(this.kick * 0.06 - this.vmReload * 0.5, 0, 0);
    // fallback box-knife swing: sideways slash (alternating sides) or a forward stab
    const sw = this.vmKnifeSwing;
    if (sw && (sw.t += dt) >= sw.dur) this.vmKnifeSwing = null;
    if (isKnife && this.vmKnifeSwing) {
      const s = this.vmKnifeSwing, e = Math.sin(Math.min(1, s.t / s.dur) * Math.PI);
      if (s.stab) { this.vm.position.z -= e * 5; this.vm.position.y += e * 1.4; this.vm.rotation.x -= e * 0.22; }
      else {
        this.vm.position.x += s.dir * e * 2.4; this.vm.position.z -= e * 2.4; this.vm.position.y += e * 0.6;
        this.vm.rotation.y += s.dir * e * 0.5; this.vm.rotation.z += s.dir * e * 0.35; this.vm.rotation.x -= e * 0.12;
      }
    }
    // planting / defusing (Bomb site): the gun drops out of view and the bomb comes up in the hands
    const use = p === this.player ? this.bombUse : null;
    this.vmUse = (this.vmUse || 0) + ((use ? 1 : 0) - (this.vmUse || 0)) * Math.min(1, dt * 10);
    if (this.vmUse > 0.001) {
      this.vm.position.y -= this.vmUse * 22;
      if (rig) rig.holder.position.y -= this.vmUse * 22;
    }
    this.updateVmBomb(use, dt);
    this.flashT -= dt;
    this.muzzle.visible = !rig && this.flashT > 0 && !isKnife;
    if (!isKnife) {
      if (isPistol) this.muzzle.position.set(0, 0.5, -13);
      else if (fp) this.muzzle.position.set(...fp.muzzle);
      else if (oldRifle) this.muzzle.position.set(...this.vmMuzzlePos[rifleId]);
      else this.muzzle.position.set(0, 0.5, -33);
    }
    this.muzzle.rotation.z = Math.random() * Math.PI;
  }

  // ---------------------------------------------------------------- HUD
  setCenter(main, sub, color = '#fff') {
    if (this.headless) return;
    $('center-msg').textContent = main; $('center-msg').style.color = color;
    $('sub-msg').textContent = sub;
  }
  killfeed(text, you) {
    if (this.headless) return;
    const el = document.createElement('div');
    el.textContent = text; if (you) el.className = 'you';
    $('killfeed').prepend(el);
    setTimeout(() => el.remove(), 5000);
  }
  hitmarker(head) {
    const el = $('hitmarker');
    el.classList.toggle('head', head);
    el.classList.add('show');
    clearTimeout(this.hmTimer);
    this.hmTimer = setTimeout(() => el.classList.remove('show'), 70);
  }

  updateHud() {
    const p = this.viewSubject(), free = !p;
    for (const id of ['vitals', 'ammo', 'crosshair']) $(id).style.display = free ? 'none' : '';
    if (free) $('speedo').classList.add('hidden');
    if (!free) this.updateVitals(p);
    this.updateHudPanels();
  }

  updateVitals(p) {
    const w = p.weapon, b = p.body;
    $('hp').textContent = Math.max(0, Math.ceil(p.health));
    $('ar').textContent = p.armor;
    $('weapon-name').textContent = w.reloading ? 'Reloading…' : w.def.name;
    if (w.def.melee) { $('mag').textContent = '—'; $('reserve').textContent = ''; }
    else { $('mag').textContent = w.ammo; $('reserve').textContent = w.infinite ? '/ ∞' : '/ ' + w.reserve; }

    const sp = $('speedo');
    sp.classList.toggle('hidden', !this.settings.showSpeed);
    if (this.settings.showSpeed) {
      const speed = b.speed2d, max = 260, thr = w.def.maxSpeed * MOVE.accurateFraction;
      $('speed-val').textContent = Math.round(speed);
      $('speed-fill').style.width = Math.min(speed / max, 1) * 100 + '%';
      $('speed-thr').style.left = thr / max * 100 + '%';
      const acc = w.isAccurate(b);
      sp.classList.toggle('accurate', acc);
      $('speed-tag').textContent = !b.onGround ? 'AIRBORNE' : acc ? 'ACCURATE' : 'MOVING';
    }
  }

  updateHudPanels() {
    let score = '', timer = '', drill = '';
    if (this.mode === 'duel') {
      const d = this.duel;
      score = `<span class="you">${d.score.you}</span> : <span class="them">${d.score.bot}</span>`;
      timer = `${this.round.setup.name} · ${this.duelLevelName()} bot${this.demo.cur ? ' · ● REC' : ''}`;
    } else if (this.mode === 'bomb') {
      const B = this.bomb, r = this.round, p = this.player;
      score = `<span class="you">${B.score.you}</span> : <span class="them">${B.score.bot}</span>`;
      if (r?.waiting) timer = `Analysing the map… ${Math.round((this.metaProgress || 0) * 100)}%`;
      else if (r) {
        const left = Math.max(0, (r.planted ? r.bombAt : r.endAt) - Math.max(this.now, r.liveAt));
        const mmss = `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`;
        timer = `${r.side === 'T' ? 'T' : 'CT'} · ${r.planted ? `💣 ${left.toFixed(1)} s` : `plant ${mmss}`} · ${this.duelLevelName()} bot${this.bots.length > 1 ? 's' : ''}${this.demo.cur ? ' · ● REC' : ''}`;
        const bar = (v, max, label, col) => `<div style="margin-top:4px">${label} <span style="display:inline-block;width:120px;height:8px;background:#333;vertical-align:middle"><span style="display:block;height:8px;width:${Math.round(120 * Math.min(1, v / max))}px;background:${col}"></span></span> ${v.toFixed(1)} / ${max} s</div>`;
        const inSite = r.site && inArea(r.site.area, p.body.pos.x, p.body.pos.z);
        const nearBomb = r.planted && Math.hypot(p.body.pos.x - r.bombPos.x, p.body.pos.z - r.bombPos.z) < 70;
        drill = `<h4>Bomb site ${r.siteKey}</h4>
          <div><span class="k">You:</span> <b>${r.side === 'T' ? 'T, plant the bomb' : 'CT, defend the site'}</b> · <span class="k">bots alive:</span> ${this.bots.filter(b => b.alive).length}/${this.bots.length}</div>
          ${!r.planted && r.plant > 0 ? bar(r.plant, BOMB.plant, r.side === 'T' ? 'Planting' : 'Bot planting', '#ffb26b') : ''}
          ${r.planted ? `<div style="color:#ff6b6b"><b>Bomb planted</b></div>` : ''}
          ${r.planted && r.defuse > 0 ? bar(r.defuse, BOMB.defuse, r.side === 'CT' ? 'Defusing' : 'Bot defusing', '#7fb2ff') : ''}
          ${r.side === 'T' && !r.planted && inSite && p.alive ? '<div class="k">Hold <kbd>E</kbd> to plant (stand still, don\'t shoot)</div>' : ''}
          ${r.side === 'CT' && nearBomb && p.alive ? '<div class="k">Hold <kbd>E</kbd> to defuse</div>' : ''}`;
      }
    } else if (this.mode === 'online') {
      score = this.net ? this.net.scoreHtml() : 'Online';
      timer = this.net ? this.net.timerText() : this.netError || 'Press Play to join the room';
    } else if (this.mode === 'spray') {
      score = 'Spray lab';
      const s = this.spray, last = s.last;
      drill = `<h4>Spray</h4>
        <div><span class="k">This spray:</span> ${s.cur ? s.cur.count : 0} bullets</div>
        ${last ? `<div><span class="k">Last spray:</span> ${last.n} bullets at ${last.distM.toFixed(1)} m</div>
        <div><span class="k">Group radius:</span> <b>${last.rmsCm.toFixed(0)} cm</b></div>` : ''}
        <div><span class="k">Best (10+ bullets):</span> ${this.bestGroup()}</div>
        <div class="k" style="margin-top:6px">R clears the wall. Yellow lines on the floor = 5/10/15/20 m.</div>`;
    } else if (this.mode === 'spec' && this.aimCal) {
      score = 'Aim calibration';
      timer = `${this.settings.specA[0].toUpperCase() + this.settings.specA.slice(1)} shooter (AK-47)${this.slow ? ' · slow motion 0.25×' : ''}`;
      drill = this.aimCal.hud();
    } else if (this.mode === 'spec') {
      const sp = this.spec, P = this.settings, bots = this.bots;
      const cap = (s) => s[0].toUpperCase() + s.slice(1);
      const col = (b) => b.team === 'A' ? '#7fb2ff' : '#ffb26b';
      const r = this.round, site = r?.type === 'site' && !r.waiting;
      score = site
        ? `<span style="color:#7fb2ff">CT ${sp.score.A}</span> : <span style="color:#ffb26b">${sp.score.B} T</span>`
        : `<span style="color:#7fb2ff">Blue ${sp.score.A}</span> : <span style="color:#ffb26b">${sp.score.B} Orange</span>`;
      timer = `${site ? `${r.siteKey} site · ${r.ts.length}v${r.cts.length}` : r?.setup?.name ?? ''} · ${cap(P.specA)} vs ${cap(P.specB)}${this.slow ? ' · slow motion 0.25×' : ''}`;
      let siteInfo = '';
      if (site) {
        const left = Math.max(0, (r.planted ? r.bombAt : r.endAt) - Math.max(this.now, r.liveAt));
        siteInfo = `<div><span class="k">Round:</span> Ts take <b>${r.siteKey}</b> (${r.style} via ${r.entry})
          · ${r.planted ? `<b style="color:#ff6b6b">bomb planted</b>, CTs retake (${r.retakeStyle}) · defuse ${r.defuse.toFixed(1)} / 5 s` : `plant ${r.plant.toFixed(1)} / 3 s`}
          · <b>${left.toFixed(0)} s</b></div>`;
      }
      const pov = this.specView === 'free' ? null : this.specBot(this.specView);
      const view = pov ? `<span style="color:${col(pov)}">${pov.specName}</span> POV (${pov.weapon.def.name})` : 'Free camera';
      const row = (b) => {
        const st = sp.stats[b.specId];
        const doing = site ? (b.alive ? (b.seenAt !== null ? '<b>fighting</b>' : b.behavior?.describe() ?? '') : '') : '';
        return `<tr><td style="color:${col(b)}">${b.specName}${site ? ` <span class="k">${b.side}</span>` : ''}</td><td>${b.alive ? Math.max(0, Math.ceil(b.health)) : '✗'}</td>
          <td>${st.kills}</td><td>${pct(st.hsKills, st.kills)}</td><td>${pct(st.hits, st.shots)}</td><td>${fmtMs(avg(st.reactions))}</td>${site ? `<td class="k">${doing}</td>` : ''}</tr>`;
      };
      const aims = (site ? (pov ? [pov] : []) : bots).map(b => `<div><span class="k">${b.specName} aims:</span> ${b.seenAt === null ? '—' : `<b>${b.aimPart === 'head' ? 'head' : 'body'}</b>${b.intent === 'head' && b.aimPart !== 'head' ? ' (target too jumpy)' : b.intent !== 'head' ? ' (playing safe)' : ''}`}
          <span class="k">· target movement</span> ${b.perception.complexity.toFixed(2)}</div>`).join('');
      const tb = this.threatOf ? this.specBot(this.threatOf) : null;
      let laneInfo = '';
      if (r?.type === 'lane') {
        const bar = (v) => `<span style="display:inline-block;width:60px;height:7px;background:#333;vertical-align:middle"><span style="display:block;height:7px;width:${Math.round(v * 60)}px;background:${v > 0.6 ? '#ff5a5a' : '#ffcf5a'}"></span></span>`;
        laneInfo = bots.map(b => `<div><span style="color:${col(b)}">${b.specName}:</span> ${b.lane ? LANE_APPROACHES[b.lane.type] : ''} · ${b.combat ? `${b.combat.plan === 'hide' ? '<b>hides</b> (behind in the duel)' : `${b.combat.plan === 'dodge' ? 'dodges: ' : ''}<b>${STYLE_NAMES[b.combat.style]}</b>`}${b.combat.style === 'sideCrouch' && b.combat.phase === 'adad' ? ' → ADAD' : ''}` : `<span class="k">crosshair:</span> ${b.attn}`}
          <span class="k">· aimed at</span> ${bar(b.threat)}${b.body.crouched ? ' <span class="k">crouched</span>' : ''}</div>`).join('');
        const ap = Object.entries(sp.approaches || {}), pl = Object.entries(sp.plans || {});
        if (ap.length) laneInfo += `<table class="spec" style="margin-top:4px"><tr class="k"><td>Approach</td><td>Rounds</td><td>Won</td><td></td><td>When surprised</td><td>Rounds</td><td>Won</td></tr>
          ${Array.from({ length: Math.max(ap.length, pl.length) }, (_, i) => `<tr>${ap[i] ? `<td>${LANE_APPROACHES[ap[i][0]]}</td><td>${ap[i][1].n}</td><td>${pct(ap[i][1].w, ap[i][1].n)}</td>` : '<td></td><td></td><td></td>'}<td></td>${pl[i] ? `<td>${pl[i][0]}</td><td>${pl[i][1].n}</td><td>${pct(pl[i][1].w, pl[i][1].n)}</td>` : '<td></td><td></td><td></td>'}</tr>`).join('')}</table>`;
        const rows = Object.values(sp.styles).sort((a, b) => a.band.localeCompare(b.band) || b.n - a.n);
        if (rows.length) laneInfo += `<table class="spec" style="margin-top:4px"><tr class="k"><td>Range</td><td>Style</td><td>Rounds</td><td>Won</td></tr>
          ${rows.map(e => `<tr><td class="k">${e.band}</td><td>${STYLE_NAMES[e.style]}</td><td>${e.n}</td><td>${pct(e.w, e.n)}</td></tr>`).join('')}</table>`;
      }
      drill = `<h4>Spectate</h4>
        <div><span class="k">Camera:</span> <b>${view}</b></div>${siteInfo}
        <table class="spec"><tr class="k"><td></td><td>HP</td><td>K</td><td>HS</td><td>Acc</td><td>React</td>${site ? '<td></td>' : ''}</tr>${bots.map(row).join('')}</table>
        ${aims}${laneInfo}
        <div class="k" style="margin-top:6px">1 / 2 ${site ? 'next blue / orange bot' : 'bot'} POV · 3 free cam · Mouse1 / Mouse2 next / previous camera · T slow motion</div>
        ${this.specView === 'free' ? `<div class="k">Fly: WASD, Space up, Ctrl down, Shift fast</div>
        <div class="k">X x-ray: <b>${this.xray ? 'on' : 'off'}</b> · L aim lines: <b>${this.losLines ? 'on' : 'off'}</b> (solid = sees an enemy) · N nav grid: <b>${this.showNav ? 'on' : 'off'}</b></div>
        ${site ? `<div class="k">K threat map: <b>${tb ? `<span style="color:${col(tb)}">${tb.specName}</span>'s belief` : 'off'}</b> (where it thinks the enemy is; K for the next bot)</div>` : ''}
        <div class="k">H heat map: <b>${!this.meta ? `computing sight lines ${Math.round(this.metaProgress * 100)}%` : this.heatLayer < 0 ? 'off' : LAYERS[this.heatLayer].name}</b>${this.meta && this.heatLayer >= 0 ? ` <span class="k">(${LAYERS[this.heatLayer].help})</span>` : ''}</div>` : ''}`;
    } else if (this.drill) {
      ({ score, timer, drill } = this.drill.hud());
    } else if (this.mode === 'aimtest' && this.aimTest) {
      score = 'Aim test';
      timer = 'Measuring your aim';
      drill = this.aimTest.hud();
    } else if (this.mode === 'strafe') {
      score = 'Counter-strafe';
      const st = this.stats.strafe, s = this.strafe;
      drill = `<h4>Counter-strafe</h4>
        <div><span class="k">Accurate shots:</span> <b>${pct(st.accurate, st.shots)}</b> (${st.accurate}/${st.shots})</div>
        <div><span class="k">Avg speed at shot:</span> ${st.speeds.length ? Math.round(avg(st.speeds)) : '—'} u/s</div>
        <div><span class="k">Last stop:</span> ${fmtMs(s.lastStop)} · <span class="k">avg</span> ${fmtMs(avg(st.stops.slice(-20)))}</div>
        <div><span class="k">Kills:</span> ${st.kills} · <span class="k">HS:</span> ${pct(st.heads, st.hits)}</div>
        <div style="margin-top:6px">${s.log.map(l => `<div class="${l.accurate ? 'ok' : 'no'}">${l.accurate ? '✓' : '✗'} ${Math.round(l.speed)} u/s${l.hit ? (l.head ? ' · head' : ' · hit') : ''}</div>`).join('')}</div>`;
    }
    if (score !== this._score) { $('score').innerHTML = score; this._score = score; }
    if (timer !== this._timer) { $('timer').textContent = timer; this._timer = timer; }
    if (drill !== this._drill) { $('drill').innerHTML = drill; this._drill = drill; }
  }

  bestGroup() {
    const g = this.stats.spray.groups.filter(x => x.onWall >= 10);
    if (!g.length) return '—';
    const best = g.reduce((a, b) => (b.rmsCm < a.rmsCm ? b : a));
    return `${best.rmsCm.toFixed(0)} cm @ ${best.distM.toFixed(0)} m`;
  }

  drawPattern() {
    const c = $('pattern'), g = c.getContext('2d');
    const pat = WEAPONS[this.settings.weapon].pattern;
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = '#f0a63a'; g.font = '600 11px Segoe UI, sans-serif';
    g.fillText('SPRAY PATTERN (no compensation)', 8, 16);
    g.fillStyle = '#8b94a3';
    g.fillText('pull the mouse the opposite way', 8, 30);
    // fit the pattern to the canvas (leaving room for the header), same scale on both axes
    const top = Math.max(...pat.map(([pp]) => pp)), side = Math.max(...pat.map(([, yy]) => Math.abs(yy)));
    const sc = Math.min(22, (c.height - 62) / (top || 1), (c.width / 2 - 20) / (side || 1));
    const cx = c.width / 2, by = c.height - 14;
    pat.forEach(([pp, yy], i) => {
      g.fillStyle = `hsl(${54 - (i / 29) * 54}, 100%, ${i === 0 ? 95 : 55}%)`;
      g.beginPath(); g.arc(cx + yy * sc, by - pp * sc, 3, 0, Math.PI * 2); g.fill();
      if (i % 5 === 4) { g.fillStyle = '#ccc'; g.fillText(i + 1, cx + yy * sc + 6, by - pp * sc + 4); }
    });
  }

  statsHtml() {
    const d = this.stats.duel, s = this.stats.strafe;
    const rows = (pairs) => pairs.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
    return `<div class="stats"><h3>Duel session</h3><table>${rows([
      ['Rounds (W / L / D)', `${d.won} / ${d.lost} / ${d.draws}`],
      ['K / D', `${d.kills} / ${d.deaths}`],
      ['Headshot kills', pct(d.hsKills, d.kills)],
      ['Avg reaction (bot visible → first shot)', fmtMs(avg(d.reactions))],
      ['First-bullet hit rate', pct(d.firstHits, d.firstShots)],
      ['Avg time to kill', fmtMs(avg(d.ttks))],
      ['Accuracy', pct(d.hits, d.shots)],
      ['Hits on head', pct(d.heads, d.hits)],
      ...(this.demo.saved || this.demo.kept.length ? [['Demos', `${this.demo.saved} saved to research/demos/${this.demo.session}${this.demo.kept.length ? ` · ${this.demo.kept.length} not saved <a href="#" id="demo-dl">download</a>` : ''}`]] : []),
    ])}</table>
    <h3 style="margin-top:14px">Counter-strafe</h3><table>${rows([
      ['Accurate shots', `${pct(s.accurate, s.shots)} of ${s.shots}`],
      ['Avg stop time', fmtMs(avg(s.stops))],
    ])}</table>
    <h3 style="margin-top:14px">Spray lab</h3><table>${rows([
      ['Sprays recorded', this.stats.spray.groups.length],
      ['Best group (10+ bullets)', this.bestGroup()],
    ])}</table></div>`;
  }
  renderMenuStats() {
    $('menu-stats').innerHTML = this.statsHtml();
    $('demo-dl')?.addEventListener('click', (e) => { e.preventDefault(); this.demo.download(); });
  }

  // ---------------------------------------------------------------- input
  bindInput() {
    const c = this.canvas;
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === c;
      if (!locked && this.tuning) { // spectate tuning panel: free mouse, game keeps running, no menu
        this.keys.clear(); this.mouseDown = false; this.mouseRightDown = false;
        $('tuner').classList.remove('hidden');
        this.specTuners?.forEach(t => t.refresh());
        return;
      }
      if (!locked) this.releaseKeys(); // back to the menu: give the browser its shortcuts (and window) back
      $('tuner').classList.add('hidden'); this.tuning = false;
      this.paused = !locked;
      $('menu').classList.toggle('hidden', locked);
      $('hud').classList.toggle('hidden', !locked && !this.everPlayed);
      if (locked) { this.everPlayed = true; $('hud').classList.remove('hidden'); }
      else { this.keys.clear(); this.mouseDown = false; this.mouseRightDown = false; $('stats-overlay').classList.add('hidden'); this.renderMenuStats(); }
    });
    document.addEventListener('mousemove', (e) => {
      if (this.paused || this.tuning) return;
      const k = this.settings.sens * (this.sensMul || 1) * YAW_DEG_PER_COUNT; // sensMul: the sensitivity finder's trial (senscal.js)
      const kv = k * (this.settings.pitchRatio || 1); // up/down
      if (this.mode === 'spec') { // only the free camera looks around; POV follows the bot
        if (this.specView !== 'free') return;
        this.fc.yaw -= e.movementX * k;
        this.fc.pitch = Math.max(-89, Math.min(89, this.fc.pitch - e.movementY * kv));
        return;
      }
      const p = this.player;
      p.yaw -= e.movementX * k;
      p.pitch = Math.max(-89, Math.min(89, p.pitch - e.movementY * kv));
    });
    document.addEventListener('mousedown', (e) => {
      if (this.paused || this.tuning) return;
      if (this.mode === 'spec') { // Mouse1 next camera, Mouse2 previous
        if (e.button === 0) this.cycleSpecView(1);
        else if (e.button === 2) this.cycleSpecView(-1);
        return;
      }
      if (e.button === 0) { this.mouseDown = true; this.clickQueued = true; }
      else if (e.button === 2) { this.mouseRightDown = true; this.stabQueued = true; }
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      else if (e.button === 2) this.mouseRightDown = false;
    });
    // Keyboard layout (settings.keyLayout). 'auto': keys by position (e.code), so the key under your left middle finger
    // moves you forward whatever the keyboard (W on QWERTY, Z on AZERTY). 'wasd' / 'zqsd': by the letter it types
    // (e.key); with ZQSD, Z/Q swap with W/A, so Z Q S D move you and A switches weapon (Q's job on QWERTY).
    const keyCode = (e) => {
      const L = this.settings.keyLayout || 'auto', k = e.key?.length === 1 ? e.key.toLowerCase() : '';
      if (L === 'auto' || !/^[a-z]$/.test(k)) return e.code;
      const c = 'Key' + k.toUpperCase();
      if (L !== 'zqsd') return c;
      return { KeyZ: 'KeyW', KeyW: 'KeyZ', KeyQ: 'KeyA', KeyA: 'KeyQ' }[c] || c;
    };
    const held = new Map(); // physical key -> what it meant when pressed (so its release matches)
    document.addEventListener('keydown', (ev) => {
      if (this.paused) return;
      const code = keyCode(ev); held.set(ev.code, code);
      const e = { code, repeat: ev.repeat, preventDefault: () => ev.preventDefault() };
      if (this.tuning) { // panel open: only B (back) and Esc (menu); other keys work normally on the sliders
        if (e.code === 'KeyB') { e.preventDefault(); this.closeTuner(); }
        else if (e.code === 'Escape') this.closeTuner(true);
        return;
      }
      // while playing, keys don't reach the browser (Ctrl+D bookmark, Ctrl+S/F, Alt, F5...). Chrome still keeps
      // Ctrl+W / Ctrl+T / Ctrl+N for itself: pages can't cancel those.
      e.preventDefault();
      if (e.repeat) return;
      if (this.briefing && ['Space', 'Enter', 'NumpadEnter'].includes(e.code)) { this.briefing.key(e.code); return; }
      this.keys.add(e.code);
      if (this.mode === 'spec') {
        if (e.code === 'Digit1') this.cycleSpecView(1, 'A');
        else if (e.code === 'Digit2') this.cycleSpecView(1, 'B');
        else if (e.code === 'Digit3') this.setSpecView('free');
        else if (e.code === 'KeyT') this.slow = !this.slow;
        else if (e.code === 'KeyM' && this.aimCal) this.aimCal.marks = (this.aimCal.marks + 1) % 3;
        else if (e.code === 'KeyR' && this.aimCal) this.aimCal.reset();
        else if (e.code === 'KeyB') this.openTuner();
        else if (e.code === 'KeyX') this.xray = !this.xray;
        else if (e.code === 'KeyL') this.losLines = !this.losLines;
        else if (e.code === 'KeyN') this.showNav = !this.showNav;
        else if (e.code === 'KeyK') { // off -> each live bot -> off
          const ids = this.bots.filter(b => b.alive && b.know).map(b => b.specId);
          const i = ids.indexOf(this.threatOf);
          this.threatOf = i < 0 ? (this.threatOf === null ? ids[0] ?? null : null) : ids[i + 1] ?? null;
        }
        else if (e.code === 'KeyH') {
          // cycle off -> each layer -> off; site layers only on maps with sites
          const ok = (i) => {
            if (i < 0) return true;
            const id = LAYERS[i].id;
            if (id.startsWith('site')) return !!this.meta?.sites[id.slice(-1)];
            if (id.startsWith('learn') || id === 'fights') return !!this.learner?.rounds;
            return true;
          };
          do { this.heatLayer = this.heatLayer + 1 >= LAYERS.length ? -1 : this.heatLayer + 1; } while (!ok(this.heatLayer));
        }
        return;
      }
      const p = this.player;
      switch (e.code) {
        case 'Space': this.jumpQueuedAt = this.now; break;
        case 'KeyR':
          if (this.mode === 'aimtest') break; // the aim test keeps your magazine full
          if (this.mode === 'spray') this.clearDecals();
          p.weapon.startReload(this.now);
          break;
        case 'Digit1': this.switchWeapon(p.primary); break;
        case 'Digit2': this.switchWeapon('pistol'); break;
        case 'Digit3': this.switchWeapon('knife'); break;
        case 'KeyV': this.toggleKnife(); break;
        case 'KeyQ': this.switchWeapon(p.lastWeapon); break;
        case 'Tab': $('stats-overlay').innerHTML = this.net ? this.net.tableHtml() : this.statsHtml(); $('stats-overlay').classList.remove('hidden'); break;
      }
    });
    document.addEventListener('keyup', (ev) => {
      if (!this.paused) ev.preventDefault(); // e.g. a lone Alt release would focus the browser menu
      const e = { code: held.get(ev.code) ?? keyCode(ev) }; held.delete(ev.code);
      this.keys.delete(e.code); this.keys.delete(ev.code);
      if (e.code === 'Tab') $('stats-overlay').classList.add('hidden');
    });
    // mouse wheel jump (bind like many players do)
    document.addEventListener('wheel', (e) => {
      if (this.paused || this.tuning) return;
      e.preventDefault(); // no Ctrl+wheel zoom
      if (e.deltaY > 0) this.jumpQueuedAt = this.now;
    }, { passive: false });
    // mouse side buttons would navigate back/forward, middle button would start autoscroll
    const swallow = (e) => { if (!this.paused && !this.tuning && e.button !== 0) e.preventDefault(); };
    document.addEventListener('mousedown', swallow);
    document.addEventListener('mouseup', swallow);
    document.addEventListener('auxclick', swallow);
    document.addEventListener('contextmenu', (e) => { if (!this.paused && !this.tuning) e.preventDefault(); });
  }

  // weapon slot id (config.js WEAPONS) -> viewmodel asset id (src/assets/weapons/<id>/vm.json + model.json)
  viewmodelIdFor(id) {
    return id === 'rifle' ? 'ak47' : id === 'rifle2' ? 'm4a4' : id === 'pistol' ? 'deagle' : id === 'knife' ? 'knife' : null;
  }
  // queue the SoundEvents of a draw/reload clip at their CS2 clip times (played by tick in game time)
  queueClipSounds(rid, clipName) {
    if (this.headless) return;
    const info = viewmodelClip(rid, clipName); if (!info || !info.sounds) return;
    for (const [t, name] of info.sounds) this.sfx.push({ at: this.now + t, name });
  }
  // a player reload started: play the gun's CS2 reload viewmodel clip (empty variant for the Deagle at 0 ammo) + sounds
  onReloadStart() {
    const p = this.player, w = p.weapon, rid = this.viewmodelIdFor(w.def.id);
    if (!rid || rid === 'knife') return;
    const empty = rid === 'deagle' && w.ammo === 0 && viewmodelClip(rid, 'reload_empty');
    const clipName = empty ? 'reload_empty' : 'reload';
    if (!viewmodelClip(rid, clipName)) return;
    this.gunClip = { wid: rid, name: clipName, t: 0 };
    this.queueClipSounds(rid, clipName);
  }

  switchWeapon(id) {
    const p = this.player;
    if (!id || id === p.current) return;
    p.lastWeapon = p.current;
    p.current = id;
    const w = p.weapon;
    w.reloadEnd = 0;
    const draw = w.def.deployTime ?? 0.4; // draw time (CS2 m_flDeployDuration)
    w.nextFire = Math.max(w.nextFire, this.now + draw);
    this.vmKnifeSwing = null;
    this.sfx = []; this.wasReloading = false; // drop pending reload sounds
    if (w.def.melee) {
      w.nextStab = Math.max(w.nextStab, this.now + draw);
      this.knifePlay('draw_knife');
      if (!this.headless) this.sound.knife('deploy');
    } else {
      // CS2 draw clip for the gun being pulled out + its sounds (bolt pull, draw...)
      const rid = this.viewmodelIdFor(id);
      this.gunClip = { wid: rid, name: 'draw', t: 0 };
      this.queueClipSounds(rid, 'draw');
    }
  }
}

window.game = new Game();
