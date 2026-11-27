// decals.js — Pooled blood / scorch decals that persist after combat.
//
// Budget: max 24 decals, one shared CircleGeometry, two shared materials
// (blood, scorch), zero allocation after construction. The pool is a ring
// buffer: the oldest decal is reused when the pool is full. Decals are flat
// meshes laid on the floor (y ~0.02, polygonOffset to kill z-fighting),
// slightly elliptical + randomly rotated so no two read as the same stamp.
//
// Wiring (call sites live outside this file's scope — see window.__dotcDecals):
//   main.js _wireFeelHooks: entities.onMobRemoved  -> spawnBlood(x, z)
//                           entities.onBossDied     -> spawnBlood(x, z, 2.2) + spawnScorch(x, z, 2.0)
//   enhancedcombatvfx.js deathBurst / grandBurst (fire + explosion impacts)
//                           -> spawnScorch(x, z) for fire/explosion kills
//   combat.js meteor / fire impacts -> spawnScorch(x, z)
// The global `window.__dotcDecals` (set by Atmosphere) exposes
// { spawnBlood, spawnScorch, clear, count } so those call sites can fire
// decals without importing this module.

import * as THREE from '/vendor/three.module.js';

export const MAX_DECALS = 24;

export class DecalPool {
  constructor(scene, maxDecals = MAX_DECALS) {
    this.scene = scene;
    this.maxDecals = maxDecals;
    this.cursor = 0;
    this.alive = 0;

    // One shared geometry + one shared material per kind. No per-decal
    // texture, no per-decal material: the whole pool costs 2 draw calls.
    this.geometry = new THREE.CircleGeometry(1, 20);
    this.bloodMaterial = new THREE.MeshBasicMaterial({
      color: 0x4a0505, // dried blood: near-black crimson, never cartoon red
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this.scorchMaterial = new THREE.MeshBasicMaterial({
      color: 0x070403, // charred stone: almost black, warm undertone
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });

    this.pool = [];
    for (let i = 0; i < maxDecals; i++) {
      const mesh = new THREE.Mesh(this.geometry, this.bloodMaterial);
      mesh.rotation.x = -Math.PI / 2;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.visible = false;
      // Stacked y offsets (0.02 + slot * 0.0004) keep overlapping decals
      // from z-fighting each other; polygonOffset handles the floor.
      mesh.userData.decalY = 0.02 + i * 0.0004;
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      this.pool.push(mesh);
    }
  }

  _spawn(material, x, z, scale = 1) {
    const mesh = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxDecals;
    if (this.alive < this.maxDecals) this.alive++;
    mesh.material = material;
    mesh.position.set(x, mesh.userData.decalY, z);
    mesh.rotation.z = Math.random() * Math.PI * 2;
    // Elliptical, irregular blotch: never a perfect circle.
    const s = scale * (0.7 + Math.random() * 0.6);
    mesh.scale.set(s * (1.1 + Math.random() * 0.4), s * (0.8 + Math.random() * 0.4), 1);
    mesh.visible = true;
    return mesh;
  }

  // Blood pool under a kill. scale ~1 for mobs, ~2.2 for the boss.
  spawnBlood(x, z, scale = 1) {
    return this._spawn(this.bloodMaterial, x, z, scale);
  }

  // Scorch mark under a fire / explosion impact.
  spawnScorch(x, z, scale = 1) {
    return this._spawn(this.scorchMaterial, x, z, scale);
  }

  clear() {
    for (const mesh of this.pool) mesh.visible = false;
    this.alive = 0;
    this.cursor = 0;
  }

  dispose() {
    for (const mesh of this.pool) {
      if (mesh.parent) mesh.parent.remove(mesh);
    }
    this.geometry.dispose();
    this.bloodMaterial.dispose();
    this.scorchMaterial.dispose();
    this.pool = [];
    this.alive = 0;
  }
}
