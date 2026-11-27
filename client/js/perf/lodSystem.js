// lodSystem.js - Phase 4 (workstream 6: PERFORMANCE PASS)
//
// Distance-based LOD tiers for enemies with hysteresis to avoid popping
// flicker. Two entry kinds:
//
//   'mob'    - procedural Phase-2 mob groups. Tiers operate on the bodyRoot
//              subtree only (rings, overhead bars, blob shadows, auras and
//              veils live on the group root and are never touched). Meshes
//              are auto-classified by size at registration time:
//                core  - always visible (torso, head, shield...)
//                decor - hidden at FAR  (pauldrons, quivers, orbiters...)
//                fine  - hidden at MID+ (eyes, arrows, spikes, teeth...)
//              Late-added bodyRoot children are classified lazily.
//   'cinder' - the Cinder Thrall elite (12k-tri GLB after decimation).
//              Tiers, driven by a real THREE.LOD object
//              (renderer-switched, no manual visibility toggling for
//              the model):
//                LOD0 (< 40) - full GLB + ember wisps
//                LOD1 (40-70) - decimated GLB (~3.8k tris), wisps off
//                LOD2 (70-90) - low-poly impostor (~250 tris), wisps off
//                LOD3 (> 90)  - hidden entirely
//              The LODManager still evaluates the thrall each tick so the
//              wisps follow the same tiers (wisps on only at LOD0).
//   'prop'   - instanced static props: the PropInstancer's decor gating
//              (PROP_DECOR_DIST below) is driven from LODManager.update()
//              via registerPropInstancer(), so mobs, thralls and props
//              share one LOD driver and one set of tier constants.
//
// Distances are tuned for the game's camera (default distance ~24.5 from
// the follow target, fog density ~0.03): tier switches happen deep enough
// in the fog that they are visually seamless at normal play distance.
//
// Usage (see main.js):
//   const lod = new LODManager();
//   entities.setLodManager(lod);          // createMobMesh registers each mob
//   // per frame:
//   lod.update(camera);

import * as THREE from '/vendor/three.module.js';
import { buildCinderImpostor } from './cinderImpostor.js';

// Tier boundaries (world units, camera -> mob root).
export const LOD_NEAR_DIST = 30;  // < 30 : full detail
export const LOD_MID_DIST = 70;   // 30..70 : fine detail hidden
// > 70 : decor + fine hidden (or impostor for cinder)
export const LOD_HYSTERESIS = 4;
// Cinder Thrall THREE.LOD switch distances: decimated GLB at MID,
// impostor at LOD_MID_DIST, hidden past 90.
export const CINDER_MID_DIST = 40;
export const CINDER_IMPOSTOR_DIST = LOD_MID_DIST;
export const CINDER_HIDE_DIST = 90;
// Shared prop-decor tier (single source of truth; propInstancer.js
// imports these so prop decor gating uses the same tiers as mobs).
export const PROP_DECOR_DIST = 55;
export const PROP_DECOR_HYST = 8;

// Prop instancers registered here are driven from LODManager.update(),
// the same per-frame call that evaluates mobs. Registration is also
// available through the instance method below; the module registry is
// what lets PropPlacer wire itself in without a main.js edit (the
// LODManager instance is created in main.js, the instancer in
// PropPlacer.decorateZones — neither can see the other directly).
const _propInstancers = new Set();
export function registerPropInstancer(instancer) {
  if (instancer) _propInstancers.add(instancer);
  return instancer;
}
export function unregisterPropInstancer(instancer) {
  _propInstancers.delete(instancer);
}

// Size classification thresholds (local units, before group scale).
const FINE_MAX_R = 0.20;
const DECOR_MAX_R = 0.55;

const TIER_CORE = 0;
const TIER_DECOR = 1;
const TIER_FINE = 2;

export class LODManager {
  constructor() {
    this.entries = [];
    this._byRoot = new Map();
    this._cursor = 0;
    this._tmp = new THREE.Vector3();
    this.enabled = true;
    this.stats = { evaluated: 0, switches: 0 };
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) {
      // Restore full detail everywhere so disabling never leaves a mob stuck
      // in a reduced tier.
      for (const e of this.entries) this._apply(e, 0, true);
    }
  }

  // Register a mob group (called from EntityManager.createMobMesh).
  registerMob(root) {
    if (!root || this._byRoot.has(root)) return this._byRoot.get(root) || null;
    const isCinder = !!(root.userData && root.userData.cinder);
    const entry = {
      root,
      kind: isCinder ? 'cinder' : 'mob',
      level: 0,
      bodyRoot: root.userData ? root.userData.bodyRoot || null : null,
      tiers: new Map() // mesh -> TIER_*
    };
    this.entries.push(entry);
    this._byRoot.set(root, entry);
    return entry;
  }

  // Register a PropInstancer so LODManager.update() drives its decor
  // gating on the same per-frame call (and tier constants) as the mobs.
  // Safe to call repeatedly for the same instancer; unregister on clear.
  registerPropInstancer(instancer) {
    return registerPropInstancer(instancer);
  }

  unregisterPropInstancer(instancer) {
    unregisterPropInstancer(instancer);
  }

  // Attach the far-tier impostor to a cinder thrall group. Called from
  // EntityManager._mountCinderThrall once the GLB clone is mounted.
  // Builds a real THREE.LOD: LOD0 full GLB, LOD1 decimated GLB at
  // CINDER_MID_DIST (40, if already loaded — see addCinderMidLevel for
  // the async case), LOD2 impostor at CINDER_IMPOSTOR_DIST (70),
  // LOD3 empty (hidden) past CINDER_HIDE_DIST (90). The renderer
  // switches THREE.LOD levels itself every frame, so the manager never
  // toggles model/impostor visibility by hand any more — it only follows
  // the tiers for the ember wisps (see _applyCinder).
  registerCinder(root) {
    let entry = this._byRoot.get(root);
    if (!entry) entry = this.registerMob(root);
    if (!entry) return;
    const c = root.userData ? root.userData.cinder : null;
    if (!c || !c.model || c.impostor) return;
    const imp = buildCinderImpostor();
    imp.scale.copy(c.model.scale);
    imp.visible = false; // LOD0 is current until the first render switches
    c.impostor = imp;
    entry.kind = 'cinder';
    entry.cinder = c;
    // Reparent model + impostor under one THREE.LOD inside cinderRoot.
    // (Both were direct children of c.root; local transforms are
    // unchanged by the reparent, so the procedural pose profile that
    // drives cinderRoot keeps working.)
    const lod = new THREE.LOD();
    c.root.remove(c.model);
    lod.addLevel(c.model, 0);
    if (c.modelLod1 && !c.modelLod1Added) {
      lod.addLevel(c.modelLod1, CINDER_MID_DIST);
      c.modelLod1Added = true;
    }
    lod.addLevel(imp, CINDER_IMPOSTOR_DIST);
    lod.addLevel(new THREE.Object3D(), CINDER_HIDE_DIST);
    c.root.add(lod);
    c.lod = lod;
    entry.lod = lod;
    // Apply the current tier immediately so a far thrall never flashes
    // the full GLB for a frame.
    this._apply(entry, entry.level, true);
  }

  // Insert the decimated LOD1 GLB (~3.8k tris) as the mid tier of an
  // already-built Cinder THREE.LOD. Called from EntityManager once the
  // LOD1 GLB finishes loading (it loads async alongside the LOD0 GLB).
  // No-op if there is no LOD yet, no LOD1 clone, or the level is
  // already present.
  addCinderMidLevel(root) {
    const entry = this._byRoot.get(root);
    if (!entry || !entry.lod) return;
    const c = root.userData ? root.userData.cinder : null;
    if (!c || !c.modelLod1 || c.modelLod1Added) return;
    entry.lod.addLevel(c.modelLod1, CINDER_MID_DIST);
    c.modelLod1Added = true;
  }

  unregister(root) {
    const entry = this._byRoot.get(root);
    if (!entry) return;
    this._byRoot.delete(root);
    const i = this.entries.indexOf(entry);
    if (i >= 0) this.entries.splice(i, 1);
  }

  // Classify a mesh by its effective radius. Non-mesh objects (sprites,
  // points) and anything we can't measure are 'core' = never hidden.
  _classify(mesh) {
    if (!mesh || !mesh.isMesh || !mesh.geometry) return TIER_CORE;
    let r = 0.3;
    try {
      const g = mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const s = mesh.scale;
      const maxS = Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z), 1e-6);
      r = g.boundingSphere.radius * maxS;
    } catch (e) { /* keep default */ }
    // Mob groups are scaled ~1.22x; fold that in so thresholds stay in
    // authoring units.
    return r < FINE_MAX_R ? TIER_FINE : (r < DECOR_MAX_R ? TIER_DECOR : TIER_CORE);
  }

  _tierOf(entry, mesh) {
    let t = entry.tiers.get(mesh);
    if (t === undefined) {
      t = this._classify(mesh);
      entry.tiers.set(mesh, t);
    }
    return t;
  }

  _pickLevel(dist, cur) {
    const h = LOD_HYSTERESIS;
    if (cur === 0) return dist > LOD_NEAR_DIST + h ? 1 : 0;
    if (cur === 1) {
      if (dist > LOD_MID_DIST + h) return 2;
      if (dist < LOD_NEAR_DIST - h) return 0;
      return 1;
    }
    // cur === 2
    return dist < LOD_MID_DIST - h ? 1 : 2;
  }

  _evaluate(entry, camera) {
    entry.root.getWorldPosition(this._tmp);
    const d = camera.position.distanceTo(this._tmp);
    const next = this._pickLevel(d, entry.level);
    this.stats.evaluated++;
    if (next !== entry.level) {
      entry.level = next;
      this.stats.switches++;
      this._apply(entry, next, false);
    }
  }

  _apply(entry, level, force) {
    if (entry.kind === 'cinder') { this._applyCinder(entry, level); return; }
    const body = entry.bodyRoot;
    if (!body) return;
    body.traverse((o) => {
      if (!o.isMesh) return;
      const t = this._tierOf(entry, o);
      const vis = level === 0 || (level === 1 ? t !== TIER_FINE : t === TIER_CORE);
      if (force || o.visible !== vis) o.visible = vis;
    });
  }

  _applyCinder(entry, level) {
    const c = entry.cinder || (entry.root.userData ? entry.root.userData.cinder : null);
    if (!c || !c.loaded || !c.model) return;
    // With a THREE.LOD object the renderer owns model/impostor/hidden
    // switching (levels 0 / 70 / 90) — never fight it by setting their
    // visibility here. The manager only follows the same tiers for the
    // ember wisps, which live outside the LOD object: on at LOD0 only.
    // (Wisps are created by _initCinderWisps after registerCinder, so
    // read c.wisps live on every apply.)
    if (c.lod || entry.lod) {
      if (c.wisps) c.wisps.visible = level === 0;
      return;
    }
    // Fallback (no THREE.LOD built, e.g. registerCinder never ran):
    // manual swap with the same distances — hidden past CINDER_HIDE_DIST.
    const model = c.model;
    const imp = c.impostor;
    const wisps = c.wisps;
    if (level === 0) {
      model.visible = true;
      if (imp) imp.visible = false;
      if (wisps) wisps.visible = true;
    } else if (level === 1) {
      model.visible = true;
      if (imp) imp.visible = false;
      if (wisps) wisps.visible = false;
    } else {
      model.visible = false;
      if (imp) imp.visible = false;
      if (wisps) wisps.visible = false;
    }
  }

  // Per-frame update. Evaluates ~1/4 of entries per frame (round-robin) so
  // the LOD pass itself stays off the hot path with 24+ mobs. Also drives
  // every registered prop instancer's decor gating on the same call, so
  // mobs, thralls and props share one LOD driver (the instancer throttles
  // its own distance checks internally).
  update(camera) {
    if (!this.enabled || !camera) return;
    for (const instancer of _propInstancers) {
      try { instancer.updateLOD(camera); } catch (e) { /* instancer mid-reset */ }
    }
    const n = this.entries.length;
    if (n === 0) return;
    const slice = Math.max(1, Math.ceil(n / 4));
    for (let i = 0; i < slice; i++) {
      this._evaluate(this.entries[(this._cursor + i) % n], camera);
    }
    this._cursor = (this._cursor + slice) % n;
  }

  // Test/debug helper: evaluate every entry immediately.
  updateAll(camera) {
    if (!camera) return;
    for (const e of this.entries) this._evaluate(e, camera);
  }
}
