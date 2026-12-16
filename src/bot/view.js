import * as THREE from '../three.js';
import { MOVE } from '../config.js';
import { dirFromAngles } from '../physics.js';
import { buildCapsuleBody, poseCapsuleBody } from '../hitboxes.js';
import { preloadAgents, agentForColor, createAgentFigure } from '../agents.js';
import { preloadWeapons, weaponLoaded, createWeaponMesh } from '../weapons.js';

// gun mount on the animated `wpn` bone: box-gun axes (x right, y up, -z barrel) -> CS2 model space
const GUN_MOUNT = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0));
// weapon slot ids (config.js WEAPONS) -> extracted weapon skin ids
const WEAPON_SKIN = { rifle: 'ak47', rifle2: 'm4a4', pistol: 'deagle', knife: 'knife' };

// What a bot looks like: the CS2 agent skin (skinned mesh + skeleton driven by the same animation clips as the
// hitbox capsules), or the capsule body until the agent assets are loaded / when they are unavailable. Plus the gun,
// the red hit flash and the spectator overlays (x-ray silhouette, aim line). No behaviour lives here.
export class BotView {
  constructor(game, color) {
    this.game = game;
    this.color = color;
    this.mesh = new THREE.Group();
    this.mats = [];
    this.agent = null; this.ghostColor = null; this.ghosts = null; this.disposed = false;
    this.flash = 0;

    // gun (a box so you can read where the bot is aiming)
    this.gun = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 26), new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.6 }));
    this.gun.position.set(0, 1, -11);
    this.gun.castShadow = true; this.gun.renderOrder = 2;

    // capsule fallback: the same capsules used for hit detection
    const skin = new THREE.MeshStandardMaterial({ color: 0xf0c9a0, roughness: 0.7 });
    const cloth = new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
    const limb = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.7), roughness: 0.8 });
    this.fallbackMats = [skin, cloth, limb];
    this.mats.push(...this.fallbackMats);
    this.figure = buildCapsuleBody(g => (g === 'head' || g === 'neck') ? skin : (g === 'arm' || g === 'legs') ? limb : cloth);
    this.gunPivot = new THREE.Group();
    this.gunPivot.add(this.gun);
    this.mesh.add(this.figure, this.gunPivot);
    this.gunKey = null; this.gunMount = null; this.wpnGun = null; this.lastWid = null;
    game.scene.add(this.mesh);

    preloadAgents().then(() => this.attachAgent());
    preloadWeapons().then(() => { if (!this.disposed) this.setGun(this.lastWid); });
  }

  // Put the right gun in the bot's hands: the AK-47 or M4A4 skin on the animated wpn bone (or the box gun as a
  // fallback on the wpn bone / while following the hand capsule when the agent assets are unavailable).
  setGun(wid) {
    this.lastWid = wid;
    const mode = this.agent ? 'agent' : 'capsule';
    const real = mode === 'agent' && wid && weaponLoaded(wid) ? wid : '';
    const key = mode + ':' + real;
    if (key === this.gunKey) return;
    this.gunKey = key;
    if (this.wpnGun) { this.wpnGun.group.removeFromParent(); this.wpnGun = null; }
    if (this.gun.parent) this.gun.removeFromParent();
    if (mode === 'agent') {
      if (real) { this.gunMount.matrix.identity(); this.wpnGun = createWeaponMesh(real); this.gunMount.add(this.wpnGun.group); }
      else { this.gunMount.matrix.copy(GUN_MOUNT); this.gunMount.add(this.gun); }
      this.gunMount.matrixWorldNeedsUpdate = true;
    } else if (this.gunPivot) {
      this.gunPivot.add(this.gun);
    }
  }

  attachAgent() {
    if (this.disposed || this.agent) return;
    const fig = createAgentFigure(agentForColor(this.color));
    if (!fig) return;
    // drop the capsule fallback
    this.mesh.remove(this.figure);
    this.mesh.remove(this.gunPivot);
    for (const m of this.figure.children) m.geometry.dispose();
    for (const m of this.fallbackMats) m.dispose();
    this.figure = null; this.gunPivot = null;
    this.mats = this.mats.filter(m => !this.fallbackMats.includes(m) && m !== this.capGhostMat);
    this.fallbackMats = [];
    if (this.capGhostMat) { this.capGhostMat.dispose(); this.capGhostMat = null; }
    this.capsuleGhosts = null;
    // agent
    this.agent = fig;
    this.mesh.add(fig.root);
    for (const m of fig.mats) this.mats.push(m);
    // gun on the wpn bone (real weapon mesh or box fallback)
    this.gunMount = new THREE.Group();
    this.gunMount.matrixAutoUpdate = false;
    fig.wpnBone.add(this.gunMount);
    this.gunKey = null;
    this.setGun(this.lastWid);
    if (this.ghostColor !== null) this.makeAgentGhosts(this.ghostColor);
  }

  makeAgentGhosts(color) {
    if (this.ghostMat) { this.mats = this.mats.filter(m => m !== this.ghostMat); this.ghostMat.dispose(); }
    this.ghostMat = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, fog: false });
    this.mats.push(this.ghostMat);
    if (this.ghosts) for (const g of this.ghosts) this.agent.root.remove(g);
    this.ghosts = [];
    for (const m of this.agent.meshes) {
      const g = new THREE.SkinnedMesh(m.geometry, this.ghostMat);
      g.frustumCulled = false; g.renderOrder = 1;
      g.bind(m.skeleton, new THREE.Matrix4());
      this.agent.root.add(g); this.ghosts.push(g);
    }
    for (const g of this.ghosts) g.visible = false;
  }

  render(bot, alpha) {
    const b = bot.body;
    this.mesh.position.lerpVectors(b.prev, b.pos, alpha);
    this.mesh.rotation.y = bot.yaw * Math.PI / 180;
    if (bot.weapon) this.setGun(WEAPON_SKIN[bot.weapon.def.id] || null);
    if (this.agent) {
      this.agent.update(bot.rig.anim, bot.rig.anim.phase, bot.pitch);
    } else if (this.figure) {
      poseCapsuleBody(this.figure, bot.rig.anim);
      // gun follows the right hand capsule (index 14) of the animated pose
      const L = bot.rig.anim.local, o = 14 * 6;
      this.gunPivot.position.set((L[o] + L[o + 3]) / 2, (L[o + 1] + L[o + 4]) / 2, (L[o + 2] + L[o + 5]) / 2);
      this.gunPivot.rotation.x = bot.pitch * Math.PI / 180;
    }
    if (this.flash > 0) {
      this.flash -= 1 / 60;
      for (const m of this.mats) m.emissive?.setRGB(Math.max(0, this.flash) * 3, 0, 0);
    }
  }

  // Spectator overlays (free camera): an x-ray silhouette and an aim line.
  // Draw order does the x-ray: world (0), then the flat silhouette ignoring depth (1), then the real body (2), which
  // covers the silhouette wherever the bot is actually visible. So the silhouette only shows through walls.
  addSpecOverlays(color) {
    this.ghostColor = color;
    if (this.agent) this.makeAgentGhosts(color);
    else {
      const ghostMat = this.capGhostMat = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, fog: false });
      this.mats.push(ghostMat);
      this.capsuleGhosts = [];
      for (const m of this.figure.children) {
        m.renderOrder = 2;
        const g = new THREE.Mesh(m.geometry, ghostMat);
        g.renderOrder = 1;
        m.add(g); this.capsuleGhosts.push(g);
      }
    }
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    this.losMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false, fog: false });
    this.mats.push(this.losMat);
    this.losLine = new THREE.Line(geo, this.losMat);
    this.losLine.renderOrder = 3; this.losLine.frustumCulled = false;
    this.game.scene.add(this.losLine);
  }

  // xray / los: whether to show each overlay this frame
  updateSpecOverlays(bot, xray, los) {
    const ghosts = this.ghosts || this.capsuleGhosts;
    if (ghosts) for (const g of ghosts) g.visible = xray;
    if (!this.losLine) return;
    this.losLine.visible = los && bot.alive && !this.noLos;
    if (!this.losLine.visible) return;
    // from the (interpolated) eye along the view direction, to the first wall
    const eye = this.mesh.position.clone(); eye.y += bot.body.eye;
    const dir = dirFromAngles(bot.yaw, bot.pitch);
    const hit = this.game.world.raycast(eye, dir, 8192);
    const end = eye.clone().addScaledVector(dir, hit ? hit.t : 8192);
    const a = this.losLine.geometry.attributes.position;
    a.setXYZ(0, eye.x, eye.y, eye.z); a.setXYZ(1, end.x, end.y, end.z); a.needsUpdate = true;
    // solid while it can see its target, faint otherwise
    this.losMat.opacity = bot.seenAt !== null ? 1 : 0.35;
  }

  dispose() {
    this.disposed = true;
    if (this.losLine) { this.game.scene.remove(this.losLine); this.losLine.geometry.dispose(); }
    this.losMat?.dispose();
    this.game.scene.remove(this.mesh);
    if (this.agent) {
      // geometry and textures are shared cached assets: only the per-figure materials are ours to dispose
      this.agent.dispose();
      this.ghostMat?.dispose();
    } else {
      this.mesh.traverse(o => { if (o.isMesh) o.geometry?.dispose(); });
      for (const m of this.mats) m.dispose();
    }
    this.gun.geometry.dispose(); this.gun.material.dispose();
  }
}
