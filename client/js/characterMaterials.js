// characterMaterials.js — PBR material upgrade pass for Dungeon of the Covenant characters.
//
// The hero/enemy meshes are authored procedurally (entities.js) with flat
// MeshStandardMaterials, and the 20 untextured GLBs are material-color only.
// This module upgrades them in place:
//   1. Procedural micro-detail + cloth-weave normal maps (canvas-generated, tiled)
//      so armor/cloth respond to light with real surface variation.
//   2. Per-role PBR presets (hero / enemy / boss): albedo, roughness,
//      metalness, env-map strength and emissive discipline, so heroes read
//      rich, enemies read as clean silhouettes with hot eyes/runes, and the
//      boss gets a full bronze-obsidian + molten-vein overhaul.
//   3. Geometry repair: meshes with missing or degenerate normals get
//      computeVertexNormals, and vertex-color geometry gets vertexColors
//      switched on (otherwise the colors are silently ignored).
//   4. Default-grey rescue: un-authored materials (the 0x777777 fallback in
//      entities.js, or a stock white/roughness-1/metalness-0 standard
//      material) are retinted to dark covenant steel instead of rendering
//      as flat grey.
//   5. A shared PMREM RoomEnvironment map applied ONLY to character materials
//      (never scene.environment, so the dungeon look is untouched).
//
// Usage (wired by EntityManager):
//   upgradeCharacterMaterials(group, envMap)   // after a character group is built
//   upgradeCharacterMaterials(group, envMap, 'boss')  // explicit role override
//   buildCharacterEnvMap(renderer)            // once, via EntityManager.setRenderer()
//   applyEnvMapToGroup(group, envMap)          // for groups built before renderer known
//
// Role is inferred from group.userData when not passed: userData.mobType ->
// enemy, userData.veinsMat -> boss, userData.classKey -> hero. GLB mounts
// with no marker default to hero tuning (safe: same metal/cloth/glow kinds).

import * as THREE from '/vendor/three.module.js';
import { RoomEnvironment } from '/vendor/addons/environments/RoomEnvironment.js';

let _microNormal = null;
let _clothNormal = null;
let _envMap = null;

// --- Procedural normal-map synthesis ---------------------------------------
// Value-noise heightfield -> Sobel -> tangent-space normal map. Cheap (256px),
// generated once and shared by every character in the scene.

function makeValueNoiseCanvas(size, cells) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  // coarse random grid, drawn upscaled = smooth blotches
  const g = document.createElement('canvas');
  g.width = g.height = cells;
  const gtx = g.getContext('2d');
  const img = gtx.createImageData(cells, cells);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 110 + Math.random() * 90;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  gtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(g, 0, 0, size, size);
  // fine grain pass for micro detail
  const img2 = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < img2.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 26;
    img2.data[i] += n; img2.data[i + 1] += n; img2.data[i + 2] += n;
  }
  ctx.putImageData(img2, 0, 0);
  return c;
}

function makeWeaveCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  const step = 8;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const over = ((x + y) / step) % 2 === 0;
      const grad = ctx.createLinearGradient(x, y, x + step, y + step);
      if (over) { grad.addColorStop(0, '#a8a8a8'); grad.addColorStop(1, '#585858'); }
      else { grad.addColorStop(0, '#585858'); grad.addColorStop(1, '#a8a8a8'); }
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, step, step);
    }
  }
  return c;
}

function heightToNormalTexture(heightCanvas, strength) {
  const size = heightCanvas.width;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, size, size).data;
  const out = document.createElement('canvas');
  out.width = out.height = size;
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(size, size);
  const h = (x, y) => src[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x - 1, y) - h(x + 1, y)) * strength;
      const dy = (h(x, y - 1) - h(x, y + 1)) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      img.data[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(out);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

export function getCharacterDetailTextures() {
  if (!_microNormal) {
    _microNormal = heightToNormalTexture(makeValueNoiseCanvas(256, 24), 2.2);
    _clothNormal = heightToNormalTexture(makeWeaveCanvas(256), 1.6);
    _clothNormal.repeat.set(4, 4);
  }
  return { microNormal: _microNormal, clothNormal: _clothNormal };
}

// --- Material classification -----------------------------------------------
// Procedural heroes tag materials by authored properties:
//   glow  -> strong emissive (runes, visors, cores)
//   metal -> metallic armor / trim
//   cloth -> rough, non-metal fabrics / leather
//   bone  -> pale matte (skeleton parts)

export function classifyCharacterMaterial(mat) {
  if (!mat || !mat.isMeshStandardMaterial) return null;
  if ((mat.emissiveIntensity || 0) >= 1.6) return 'glow';
  // A non-black emissive at intensity >= 1.0 is a glow part authored dim
  // (eye, rune, wisp) — catch it too. Below 1.0 the emissive is a sheen
  // (hero armor 0.22, gold trim 0.45–0.6, boss armor 0.55), not a light.
  if ((mat.emissiveIntensity || 0) >= 1.0 && mat.emissive && mat.emissive.getHex() !== 0x000000) return 'glow';
  if ((mat.metalness || 0) >= 0.5) return 'metal';
  if ((mat.roughness || 0) >= 0.62) return 'cloth';
  // Bone: pale warm white — compare in sRGB via getHex (see isGoldTrim:
  // working-space components are linear and shift every threshold).
  if (mat.color) {
    const hex = mat.color.getHex();
    const r = ((hex >> 16) & 255) / 255;
    const g = ((hex >> 8) & 255) / 255;
    const b = (hex & 255) / 255;
    if (r > 0.8 && g > 0.75 && b > 0.65) return 'bone';
  }
  return 'metal';
}

const KIND_TUNING = {
  metal: { envMapIntensity: 1.15, normalScale: 0.35, normalKind: 'micro', minRough: 0.18 },
  cloth: { envMapIntensity: 0.35, normalScale: 0.55, normalKind: 'cloth', minRough: 0.62 },
  bone:  { envMapIntensity: 0.55, normalScale: 0.30, normalKind: 'micro', minRough: 0.45 },
  glow:  { envMapIntensity: 0.25, normalScale: 0.0,  normalKind: null,   minRough: 0.0 }
};

// Per-role overrides on top of KIND_TUNING. Heroes get the richest finish
// (polished metal, hot gold trim, matte cloth); enemies get duller bodies
// with hotter glow parts so the silhouette + eyes read through fog; the
// boss gets the full overhaul (near-mirror gold, deep bronze-obsidian,
// molten veins at full emissive).
const ROLE_TUNING = {
  hero: {
    metal: { envMapIntensity: 1.25, minRough: 0.22 },
    cloth: { envMapIntensity: 0.30, minRough: 0.72 },
    bone:  { envMapIntensity: 0.50, minRough: 0.45 },
    glow:  { envMapIntensity: 0.20, emissiveMin: 2.4, emissiveMax: 3.4 },
    gold:  { metalness: 0.95, maxRough: 0.16, envMapIntensity: 1.5, emissiveIntensity: 0.5 }
  },
  enemy: {
    metal: { envMapIntensity: 0.70, minRough: 0.45 },
    cloth: { envMapIntensity: 0.25, minRough: 0.80 },
    bone:  { envMapIntensity: 0.40, minRough: 0.55 },
    glow:  { envMapIntensity: 0.20, emissiveMin: 2.6, emissiveMax: 3.4 },
    gold:  { metalness: 0.85, maxRough: 0.30, envMapIntensity: 0.9, emissiveIntensity: 0.3 }
  },
  boss: {
    metal: { envMapIntensity: 1.50, minRough: 0.20, metalnessMin: 0.80 },
    cloth: { envMapIntensity: 0.30, minRough: 0.70 },
    bone:  { envMapIntensity: 0.60, minRough: 0.40 },
    glow:  { envMapIntensity: 0.25, emissiveMin: 3.0, emissiveMax: 3.4 },
    gold:  { metalness: 0.97, maxRough: 0.14, envMapIntensity: 1.7, emissiveIntensity: 0.6 }
  }
};

// Class trim colors (mirrors EntityManager.getClassTrimColor, entities.js):
// used to tint hero gold trim emissive per class so each hero keeps its
// identity after the PBR pass.
const CLASS_TRIM = {
  juggernaut: 0xff6622, cleric: 0xffea00, rogue: 0xaa44ff, mage: 0x33aaff,
  ranger: 0x44ee66, necromancer: 0x00ff88, plaguecaller: 0xaaff33,
  gravewarden: 0x9fb4c8, hexblade: 0xff4d9d
};

// Cinder Thrall lava cracks: entities.js tags them with emissive 0xff5a1a
// at intensity 0.85. They are basalt, not metal — keep them rough and push
// the crack glow up so it reads as lava through the forge fog.
const LAVA_EMISSIVE_HEX = 0xff5a1a;

// Un-authored material signatures. entities.js falls back to 0x777777 when a
// class color is unknown, and a stock MeshStandardMaterial is white with
// roughness 1 / metalness 0. Both render as flat default grey in the dungeon.
const FALLBACK_GREY_HEX = 0x777777;
const DEFAULT_STEEL_HEX = 0x3a3f4a;

function isGoldTrim(mat) {
  if ((mat.metalness || 0) < 0.8 || !mat.color) return false;
  // Compare in sRGB (getHex), NOT the working-space r/g/b components:
  // three r152+ stores colors linear, so 0xc8963e reads back as r≈0.58
  // and a linear-space threshold silently misses real gold.
  const hex = mat.color.getHex();
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  // Warm gold: strong red, mid green, little blue (0xfbbf24, 0xc8963e, 0xd4af37).
  return r > 0.65 && g > 0.45 && b < 0.45;
}

function inferRole(group) {
  const u = (group && group.userData) || {};
  if (u.mobType) return 'enemy';
  if (u.veinsMat || u.bodyGroup) return 'boss';
  return 'hero'; // userData.classKey, GLB mounts, auras: hero tuning is the safe default
}

// Repair missing/degenerate normals (some GLB meshes arrive without a
// usable normal attribute and shade flat/black). One-time, per geometry.
function ensureGeometryNormals(geometry) {
  if (!geometry || !geometry.attributes) return;
  const n = geometry.attributes.normal;
  if (!n) { geometry.computeVertexNormals(); return; }
  const arr = n.array;
  let allZero = true;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] !== 0) { allZero = false; break; }
  }
  if (allZero) geometry.computeVertexNormals();
}

function tuneMaterial(mat, kind, textures, envMap, role, classKey) {
  const t = KIND_TUNING[kind];
  const rt = (ROLE_TUNING[role] && ROLE_TUNING[role][kind]) || {};
  mat.envMapIntensity = rt.envMapIntensity !== undefined ? rt.envMapIntensity : t.envMapIntensity;
  if (envMap) mat.envMap = envMap;

  // Default-grey rescue, before any kind tuning (a rescued material is
  // treated as dark steel, not as whatever kind the grey classified as).
  const hex = mat.color ? mat.color.getHex() : -1;
  const isStockDefault = hex === 0xffffff && mat.roughness === 1 && mat.metalness === 0 &&
    !mat.map && !mat.emissiveMap && (mat.emissiveIntensity === 1 || mat.emissive.getHex() === 0x000000);
  if (hex === FALLBACK_GREY_HEX || isStockDefault) {
    mat.color.setHex(DEFAULT_STEEL_HEX);
    mat.metalness = 0.7;
    mat.roughness = 0.4;
  }

  if (kind !== 'glow') {
    mat.roughness = Math.max(mat.roughness, rt.minRough !== undefined ? rt.minRough : t.minRough);
    if (rt.metalnessMin !== undefined) mat.metalness = Math.max(mat.metalness, rt.metalnessMin);
    const ntex = t.normalKind === 'cloth' ? textures.clothNormal : textures.microNormal;
    if (ntex && !mat.normalMap) {
      mat.normalMap = ntex;
      mat.normalScale = new THREE.Vector2(t.normalScale, t.normalScale);
    }
    // Gold trim: near-mirror polish + class-tinted emissive, per role.
    if (isGoldTrim(mat)) {
      const g = (ROLE_TUNING[role] && ROLE_TUNING[role].gold) || {};
      if (g.metalness !== undefined) mat.metalness = g.metalness;
      if (g.maxRough !== undefined) mat.roughness = Math.min(mat.roughness, g.maxRough);
      if (g.envMapIntensity !== undefined) mat.envMapIntensity = g.envMapIntensity;
      const trim = CLASS_TRIM[classKey] || 0xfbbf24;
      mat.emissive.setHex(trim);
      mat.emissiveIntensity = g.emissiveIntensity !== undefined ? g.emissiveIntensity : 0.5;
    }
  } else {
    // Glow parts (eyes, runes, lava cracks, cores): keep them hot but stop
    // them blowing out under the env map. Enemies/boss get a floor so eyes
    // stay readable through fog; the boss floor is the hottest.
    const lo = rt.emissiveMin !== undefined ? rt.emissiveMin : 0;
    const hi = rt.emissiveMax !== undefined ? rt.emissiveMax : 3.4;
    mat.emissiveIntensity = Math.min(Math.max(mat.emissiveIntensity, lo), hi);
  }
  // Cinder lava cracks (entities.js tags them emissive 0xff5a1a at 0.85,
  // which classifies as metal, not glow): basalt body, brighter crack
  // glow. Applied after kind tuning so it wins over the metal defaults.
  if (mat.emissive && mat.emissive.getHex() === LAVA_EMISSIVE_HEX) {
    mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 1.4);
    mat.roughness = Math.max(mat.roughness, 0.5);
    mat.metalness = Math.min(mat.metalness, 0.15);
  }
  mat.needsUpdate = true;
  return kind;
}

// Traverse a finished character group and upgrade every MeshStandardMaterial.
// Records the upgraded materials on group.userData.pbrMats so a later env map
// (once the renderer is known) can be applied without another traversal.
// role: 'hero' | 'enemy' | 'boss' — inferred from group.userData when omitted.
// Also repairs missing normals and switches vertexColors on where the
// geometry carries a color attribute (GLB vertex-color tints).
export function upgradeCharacterMaterials(group, envMap = null, role = null) {
  const textures = getCharacterDetailTextures();
  const u = group.userData;
  if (!u.pbrMats) u.pbrMats = [];
  const seen = new Set(u.pbrMats.map(r => r.mat));
  const resolvedRole = role || inferRole(group);
  const classKey = u.classKey || null;
  group.traverse((o) => {
    if (!o.isMesh) return;
    if (o.geometry) {
      ensureGeometryNormals(o.geometry);
      // Vertex-color-aware tints: a color attribute is ignored unless the
      // material opts in — switch it on so GLB vertex colors actually show.
      if (o.geometry.attributes && o.geometry.attributes.color) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m && m.isMeshStandardMaterial && !m.vertexColors) {
            m.vertexColors = true;
            m.needsUpdate = true;
          }
        }
      }
    }
    if (o.material && o.material.isMeshStandardMaterial) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (seen.has(mat)) continue;
        seen.add(mat);
        const kind = classifyCharacterMaterial(mat) || 'metal';
        tuneMaterial(mat, kind, textures, envMap, resolvedRole, classKey);
        u.pbrMats.push({ mat, kind, role: resolvedRole });
      }
    }
  });
  return u.pbrMats.length;
}

export function applyEnvMapToGroup(group, envMap) {
  const u = group.userData;
  if (!u.pbrMats) return 0;
  let n = 0;
  for (const rec of u.pbrMats) {
    if (rec.mat.envMap !== envMap) {
      rec.mat.envMap = envMap;
      rec.mat.needsUpdate = true;
      n++;
    }
  }
  return n;
}

// One shared PMREM environment for all character materials. Built lazily from
// the real WebGLRenderer so the coordinator can call it during init.
export function buildCharacterEnvMap(renderer) {
  if (_envMap) return _envMap;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  _envMap = pmrem.fromScene(envScene, 0.06).texture;
  pmrem.dispose();
  return _envMap;
}

export function getCharacterEnvMap() {
  return _envMap;
}

// Role inference (hero / enemy / boss) from group.userData, for tests and
// for callers that want to check what upgradeCharacterMaterials will do.
export { inferRole };
