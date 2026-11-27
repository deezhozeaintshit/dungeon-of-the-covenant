// atmosphere.js - Per-biome atmosphere: exponential fog, particle systems,
// torch flame sprites with flicker, and emissive pulse animation.
//
// Perf budget (mobile-sane, Step 2 light budget):
//   - ONE ambient + ONE hemisphere light total: the renderer's pair
//     (renderer.js setupLighting), adopted here — the old second
//     atmosphere-owned pair is REMOVED. applyMood() drives the adopted
//     pair with base + mood intensity so total light energy is unchanged.
//   - Real PointLights capped at MAX_TORCH_LIGHTS (4). Everything else is
//     emissive materials + additive sprites (no light cost).
//   - One THREE.Points system per zone, ~130-190 points each.
//   - Geometries/materials for sprites are shared; particle positions are
//     the only per-frame CPU write (~1.2k floats total).
//   - Light-budget culling (updateLightBudget, driven from update()):
//     wing + sconce points beyond ~40u from the player are disabled, at
//     most 4 wing / 4 sconce / 2 oath-shrine points live at once; the
//     shadow-casting directional light's ortho box is tightened to ±35u
//     and follows the player. No light is created per frame; the pool is
//     discovered by a throttled scene scan and reused.
//
// Step 3 (AAA visuals) additions — all inside the 2ms Medium budget:
//   - FOG FIX: applyMood() no longer overwrites scene.fog wholesale. The
//     mood sets fog COLOR from the biome template; fog DENSITY always comes
//     from the quality tier (read live from window.gameApp.renderer when
//     exposed, else the last density set via setTierFogDensity(), else the
//     density the renderer already applied). A throttled re-assert in
//     update() heals any drift.
//   - Sky dome: one cheap gradient dome (BackSide shader, no texture,
//     1 draw call) + scene.background matched to the fog color, so no edge
//     of the world is ever visible. The dome follows the player on XZ so
//     it stays inside the tier camera-far on every tier.
//   - Wet-stone floor: applyMood() retints the canvas-textured floor
//     material per biome floorSheen (roughness / metalness / env intensity).
//   - Fire flicker: torch sprites + lights lerp between a hot yellow and a
//     deep-orange gutter color, with a slow gust term — reads as flame,
//     warm orange against the cold blue fog.
//   - Ember twinkle: ember particle systems pulse opacity (no allocation).
//   - Decals: a pooled blood/scorch DecalPool (decals.js, max 24), exposed
//     as window.__dotcDecals for the combat call sites in main.js /
//     enhancedcombatvfx.js (outside this file's scope — see decals.js).
//   - No new vignette: enhancedcombatvfx.js already owns the damage
//     vignette (#damage-vignette); a second full-screen overlay would stack
//     on it. Bloom behavior is untouched (tier system owns it).

import * as THREE from '/vendor/three.module.js';
import { DecalPool } from './decals.js';

// Tier fog densities (mirrors QUALITY_TIERS in renderer.js — the renderer
// is the authority; this table is only the read-only lookup used when the
// live renderer instance is reachable via window.gameApp.renderer).
const TIER_FOG_DENSITY = { low: 0.0030, medium: 0.0026, high: 0.0022, ultra: 0.0022 };

// Sky dome radius: inside the smallest tier camera-far (Low = 200) while
// the dome follows the player, so it can never clip out of view.
const SKY_DOME_RADIUS = 190;

function makeFlameTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  // Teardrop flame: hot white-yellow core low, orange body, deep-red edge.
  // Core sits slightly below center so the sprite reads as a rising tongue.
  const g = ctx.createRadialGradient(32, 38, 1, 32, 36, 30);
  g.addColorStop(0, 'rgba(255,252,235,1)');
  g.addColorStop(0.22, 'rgba(255,226,150,0.95)');
  g.addColorStop(0.5, 'rgba(255,166,60,0.5)');
  g.addColorStop(0.78, 'rgba(255,110,25,0.16)');
  g.addColorStop(1, 'rgba(255,90,10,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  // Bright tongue: a second, tighter core stretched upward.
  const g2 = ctx.createRadialGradient(32, 30, 1, 32, 28, 14);
  g2.addColorStop(0, 'rgba(255,255,240,0.9)');
  g2.addColorStop(0.6, 'rgba(255,210,120,0.35)');
  g2.addColorStop(1, 'rgba(255,180,60,0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeSoftDotTexture() {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

// Step 2 light budget: distance culling + shadow frustum.
const LIGHT_CULL_DIST = 40;   // wing/sconce points beyond this (from player) go dark
const MAX_WING_LIGHTS = 4;    // at most 4 wing points live at once
const MAX_OATH_LIGHTS = 2;    // at most 2 oath-shrine points live at once
const SHADOW_FRUSTUM = 35;    // dir-light shadow ortho half-extent (was ±55)
const SHADOW_FOLLOW_MIN_MOVE = 2; // only re-aim the shadow rig after 2u of travel
const OATH_LIGHT_COLOR = 0x9d4edd; // ui/oathModal.js shrine light
const HERO_LIGHT_COLOR = 0xffdd99; // renderer.js hero torch (follows the player)

export class Atmosphere {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group(); // biome-owned props (particles, torch lights)
    this.scene.add(this.group);

    // Step 2: NO second ambient/hemi pair here. Adopt the renderer's pair
    // (created in GameRenderer.setupLighting before DungeonBuilder runs)
    // so the scene has exactly 1 ambient + 1 hemi. applyMood() drives the
    // adopted lights with base + mood intensity, folding the old pair's
    // values in instead of stacking a second pair on top.
    this.ambient = null;
    this.hemi = null;
    this._baseAmbient = 0;
    this._baseHemi = 0;
    this._adoptBaseLights();

    this.flameTexture = makeFlameTexture();
    this.dotTexture = makeSoftDotTexture();

    this.flickerLights = []; // {light, base, amp, speed, phase} — all, incl. persistent
    this.flickerSprites = []; // {sprite, ...} — biome pass only (cleared per floor)
    this.persistentSprites = []; // {sprite, ...} — citadel torches (never cleared)
    this.pulses = []; // {mat, base, amp, speed, phase}
    this.particleSystems = []; // {points, data:Float32Array meta, cfg}
    this.torchLights = []; // biome-pass torch lights (cleared per floor)
    this.persistentLights = []; // citadel torch lights (never cleared)
    this.MAX_TORCH_LIGHTS = 4;

    // Step 3: tier fog density bookkeeping (see applyMood / setTierFogDensity).
    // null = never told by the renderer; applyMood then preserves whatever
    // density the renderer already applied to scene.fog.
    this._tierFogDensity = null;
    this._fogReassertFrame = 0;

    // Step 3: gradient sky dome (one draw call, no texture) + decal pool.
    this.skyDome = this._buildSkyDome();
    this.decals = new DecalPool(this.scene);
    if (typeof window !== 'undefined') {
      // Combat call sites (main.js _wireFeelHooks, enhancedcombatvfx.js)
      // live outside this file's scope — they spawn decals through here.
      window.__dotcDecals = {
        spawnBlood: (x, z, scale) => this.decals.spawnBlood(x, z, scale),
        spawnScorch: (x, z, scale) => this.decals.spawnScorch(x, z, scale),
        clear: () => this.decals.clear(),
        count: () => this.decals.alive
      };
    }

    // Step 2 light-budget culling state. Pools are discovered by a
    // throttled scene scan (no per-frame allocation, no per-frame lights).
    this._lb = {
      frame: 0,
      scanned: false,
      lastCull: -1000,
      wing: [],    // renderer wing points (not atmosphere-owned)
      sconce: [],  // atmosphere-owned torch points (persistent + biome)
      oath: [],    // oath-shrine points (ui/oathModal.js)
      hero: null,  // renderer hero torch — the player-position proxy
      shadow: null, // shadow-casting directional light
      player: new THREE.Vector3(),
      tmp: new THREE.Vector3(),
      chosen: [],  // scratch: lights selected live by _cullPool
      shadowX: 0,
      shadowZ: 0,
      shadowInit: false
    };
  }

  // Find the renderer's ambient + hemisphere lights already in the scene
  // and adopt them. Called once at construction; the renderer is built
  // before DungeonBuilder, so the pair is always present in practice.
  _adoptBaseLights() {
    let ambient = null;
    let hemi = null;
    this.scene.traverse((o) => {
      if (o.isAmbientLight && !ambient) ambient = o;
      else if (o.isHemisphereLight && !hemi) hemi = o;
    });
    this.ambient = ambient;
    this.hemi = hemi;
    this._baseAmbient = ambient ? ambient.intensity : 0;
    this._baseHemi = hemi ? hemi.intensity : 0;
  }

  // ---- sky dome ----------------------------------------------------------
  // Cheap gradient backdrop (BackSide sphere, shader, no texture, fog:false)
  // so the player never sees the edge of the world. Horizon blends into the
  // fog color; the top is near-black. The dome follows the player on XZ
  // (see update()) so it stays inside the tier camera-far on every tier,
  // and scene.background is matched to the fog color as a backstop for any
  // direction the dome does not cover.
  _buildSkyDome() {
    const geo = new THREE.SphereGeometry(SKY_DOME_RADIUS, 24, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x050308) },
        horizonColor: { value: new THREE.Color(0x110c1d) }
      },
      vertexShader:
        'varying vec3 vPos;\n' +
        'void main() { vPos = position;\n' +
        '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader:
        'uniform vec3 topColor;\n' +
        'uniform vec3 horizonColor;\n' +
        'varying vec3 vPos;\n' +
        'void main() {\n' +
        '  float h = clamp(normalize(vPos).y * 0.5 + 0.5, 0.0, 1.0);\n' +
        '  vec3 c = mix(horizonColor, topColor, pow(h, 1.6));\n' +
        '  gl_FragColor = vec4(c, 1.0);\n' +
        '}'
    });
    const dome = new THREE.Mesh(geo, mat);
    dome.name = 'dotc-sky-dome';
    dome.frustumCulled = false;
    dome.renderOrder = -1;
    this.scene.add(dome);
    return dome;
  }

  // ---- biome mood -------------------------------------------------------
  // Drives the ADOPTED renderer pair: mood color + (renderer base +
  // mood) intensity, so removing the old second pair changes the light
  // count (2 -> 1 pair) without changing total light energy.
  //
  // FOG FIX (Step 3, AUDIT §5.3/§5.4 open item): the old code replaced
  // scene.fog wholesale with `new FogExp2(template.fog.color,
  // template.fog.density)`, resetting the tier density (Low 0.0030) to the
  // template value (e.g. throne_room 0.022 — ~7x denser; observed live
  // in-dungeon as 0.022 on Low). Now the mood sets fog COLOR from the
  // template and density ALWAYS comes from the quality tier: read live
  // from the renderer when reachable, else the last density set via
  // setTierFogDensity(), else the density already on scene.fog.
  // Live tier density straight from the renderer instance, or null when
  // the renderer is not reachable (lobby, tests, headless without gameApp).
  // Split out so the fog guard can re-read the CURRENT tier on every check
  // instead of trusting a stored value that a tier change may have stale-d.
  _readLiveTierFogDensity() {
    try {
      const gr = (typeof window !== 'undefined' && window.gameApp && window.gameApp.renderer) || null;
      if (gr && gr.qualityEffective && TIER_FOG_DENSITY[gr.qualityEffective] !== undefined) {
        return TIER_FOG_DENSITY[gr.qualityEffective];
      }
    } catch (e) { /* renderer probe is best-effort; fall through */ }
    return null;
  }

  _readTierFogDensity() {
    const live = this._readLiveTierFogDensity();
    if (live !== null) return live;
    if (this._tierFogDensity !== null && this._tierFogDensity !== undefined) return this._tierFogDensity;
    if (this.scene.fog && this.scene.fog.isFogExp2) return this.scene.fog.density;
    return null;
  }

  // The renderer (or settingspanel tier switch) tells Atmosphere the tier
  // density directly; Atmosphere stores it and re-applies it after every
  // mood change. Safe to call any time; no-op when fog is absent.
  setTierFogDensity(density) {
    if (typeof density !== 'number' || !Number.isFinite(density) || density <= 0) return;
    this._tierFogDensity = density;
    if (this.scene.fog && this.scene.fog.isFogExp2) this.scene.fog.density = density;
  }

  getFogDensity() {
    return this.scene.fog && this.scene.fog.isFogExp2 ? this.scene.fog.density : null;
  }

  applyMood(template) {
    const m = template.mood;
    const density = this._readTierFogDensity();
    if (this.scene.fog && this.scene.fog.isFogExp2) {
      // Keep the existing FogExp2 object: only the color changes, the tier
      // density survives the mood switch.
      this.scene.fog.color.setHex(template.fog.color);
      if (density !== null) this.scene.fog.density = density;
    } else {
      this.scene.fog = new THREE.FogExp2(
        template.fog.color,
        density !== null ? density : template.fog.density
      );
    }
    if (this._tierFogDensity === null && density !== null) this._tierFogDensity = density;
    // Backdrop: background matches the fog color, dome horizon matches it
    // too, dome top comes from the template — no visible world edge.
    if (this.scene.background && this.scene.background.isColor) {
      this.scene.background.setHex(template.fog.color);
    } else {
      this.scene.background = new THREE.Color(template.fog.color);
    }
    if (this.skyDome) {
      this.skyDome.material.uniforms.horizonColor.value.setHex(template.fog.color);
      this.skyDome.material.uniforms.topColor.value.setHex(template.skyTop || 0x050308);
    }
    // Wet-stone floor sheen for this biome (see _applyFloorSheen).
    this._applyFloorSheen(template);
    if (this.ambient) {
      this.ambient.color.setHex(m.ambient);
      this.ambient.intensity = this._baseAmbient + m.ambientIntensity;
    }
    if (this.hemi) {
      this.hemi.color.setHex(m.hemiSky);
      this.hemi.groundColor.setHex(m.hemiGround);
      this.hemi.intensity = this._baseHemi + m.hemiIntensity;
    }
  }

  // Wet-stone floor feel, no new textures: the dungeon floor is the only
  // material with a canvas texture map (dungeon.js generateBiomeFloorTexture),
  // so it can be found by that signature even after the static batcher
  // merges the architecture. Per-biome roughness / metalness / env-map
  // intensity from template.floorSheen (throne marble most polished).
  // Runs once per mood change, not per frame.
  _applyFloorSheen(template) {
    const sheen = template.floorSheen || { roughness: 0.5, metalness: 0.22, envMapIntensity: 0.7 };
    const seen = new Set();
    this.scene.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (!mat || !mat.isMeshStandardMaterial || seen.has(mat)) continue;
        seen.add(mat);
        if (mat.map && mat.map.isCanvasTexture) {
          let changed = false;
          if (mat.roughness !== sheen.roughness) { mat.roughness = sheen.roughness; changed = true; }
          if (mat.metalness !== sheen.metalness) { mat.metalness = sheen.metalness; changed = true; }
          if (mat.envMapIntensity !== sheen.envMapIntensity) { mat.envMapIntensity = sheen.envMapIntensity; changed = true; }
          if (changed) mat.needsUpdate = true;
        }
      }
    });
  }

  // ---- flames -----------------------------------------------------------
  // persistent=true: citadel torches that survive biome switches.
  // Each sprite stores a hot (bright yellow) and cool (deep orange) tint
  // around its biome flame color; update() lerps between them so the
  // flame breathes in color as well as scale — warm fire, not a pulsing bulb.
  makeFlameSprite(colorHex, scale = 0.9, persistent = false) {
    const mat = new THREE.SpriteMaterial({
      map: this.flameTexture,
      color: colorHex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(scale * 0.75, scale, 1);
    const base = new THREE.Color(colorHex);
    const hot = base.clone().offsetHSL(0.01, 0, 0.18);
    const cool = base.clone().offsetHSL(-0.015, -0.05, -0.20);
    const entry = {
      sprite,
      baseScale: scale,
      speed: 9 + Math.random() * 5,
      phase: Math.random() * Math.PI * 2,
      hot,
      cool
    };
    if (persistent) this.persistentSprites.push(entry);
    else this.flickerSprites.push(entry);
    return sprite;
  }

  // Registers a real point light for a torch; returns null once capped.
  // The caller parents the light (scene for citadel torches, prop group for
  // biome props) so local coordinates stay correct.
  // persistent=true: citadel torches that survive biome switches.
  // The light stores hot/cool colors around its base color so the flicker
  // shifts color temperature (bright yellow-white peaks, deep-orange
  // gutters) instead of only dimming.
  registerTorchLight(x, y, z, colorHex, intensity = 1.6, distance = 11, persistent = false) {
    if (this.torchLights.length + this.persistentLights.length >= this.MAX_TORCH_LIGHTS) return null;
    const light = new THREE.PointLight(colorHex, intensity, distance, 1.6);
    light.position.set(x, y, z);
    const base = new THREE.Color(colorHex);
    this.flickerLights.push({
      light,
      base: intensity,
      amp: 0.36,
      speed: 11 + Math.random() * 6,
      phase: Math.random() * Math.PI * 2,
      hot: base.clone().offsetHSL(0.01, -0.05, 0.14),
      cool: base.clone().offsetHSL(-0.02, 0.05, -0.22)
    });
    if (persistent) this.persistentLights.push(light);
    else this.torchLights.push(light);
    return light;
  }

  // Emissive pulse for lava channels / ember vents / rune inlays.
  registerPulse(material, base = 2.0, amp = 0.7, speed = 2.2) {
    this.pulses.push({ mat: material, base, amp, speed, phase: Math.random() * Math.PI * 2 });
  }

  // ---- particles ---------------------------------------------------------
  buildParticles(zone, template) {
    const cfg = template.particles;
    const b = zone.bounds;
    const count = cfg.count;
    const positions = new Float32Array(count * 3);
    const meta = new Float32Array(count * 3); // phase, speedMul, swayAmp
    for (let i = 0; i < count; i++) {
      positions[i * 3] = b.minX + Math.random() * (b.maxX - b.minX);
      positions[i * 3 + 1] = Math.random() * 6;
      positions[i * 3 + 2] = b.minZ + Math.random() * (b.maxZ - b.minZ);
      meta[i * 3] = Math.random() * Math.PI * 2;
      meta[i * 3 + 1] = 0.6 + Math.random() * 0.8;
      meta[i * 3 + 2] = 0.2 + Math.random() * 0.6;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      map: this.dotTexture,
      color: cfg.color,
      size: cfg.size,
      transparent: true,
      opacity: cfg.kind === 'embers' ? 0.85 : 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    this.group.add(points);
    this.particleSystems.push({
      points,
      meta,
      kind: cfg.kind,
      speed: cfg.speed,
      rise: cfg.rise,
      bounds: b,
      count,
      // Ember twinkle: ember systems pulse opacity (one scalar per system,
      // no allocation). Dust / ash / motes hold steady.
      twinkle: cfg.kind === 'embers',
      baseOpacity: mat.opacity,
      phase: Math.random() * Math.PI * 2
    });
  }

  // ---- lifecycle ----------------------------------------------------------
  clearBiome() {
    // Remove particles + biome torch lights; persistent citadel torches stay.
    for (const ps of this.particleSystems) {
      this.group.remove(ps.points);
      ps.points.geometry.dispose();
      ps.points.material.dispose();
    }
    for (const l of this.torchLights) {
      if (l.parent) l.parent.remove(l);
      const fi = this.flickerLights.findIndex((f) => f.light === l);
      if (fi >= 0) this.flickerLights.splice(fi, 1);
    }
    for (const s of this.flickerSprites) {
      if (s.sprite.parent) s.sprite.parent.remove(s.sprite);
      s.sprite.material.dispose();
    }
    this.particleSystems = [];
    this.torchLights = [];
    this.flickerSprites = [];
    this.pulses = [];
    // New floor, fresh stone: combat decals from the previous floor do not
    // carry over (they persist after combat within a floor, not across it).
    if (this.decals) this.decals.clear();
  }

  // ---- Step 2 light budget ---------------------------------------------
  // Discovers the live light pool by scanning the scene (throttled; the
  // wing / oath / shadow lights live in renderer.js and ui/oathModal.js,
  // which are outside this file's edit scope). Pools are reused arrays —
  // no light is ever created here, per frame or otherwise.
  _scanLights() {
    const lb = this._lb;
    lb.wing.length = 0;
    lb.sconce.length = 0;
    lb.oath.length = 0;
    lb.hero = null;
    lb.shadow = null;
    // Sconce pool: atmosphere-owned lights (identity check first, so a
    // biome torch that happens to share a wing color is never misfiled).
    for (const l of this.persistentLights) lb.sconce.push(l);
    for (const l of this.torchLights) lb.sconce.push(l);
    this.scene.traverse((o) => {
      if (o.isDirectionalLight) {
        // The single shadow caster; the layer-1 character rim light
        // (castShadow false) is skipped and left alone.
        if (o.castShadow && !lb.shadow) lb.shadow = o;
        return;
      }
      if (!o.isPointLight) return;
      if (lb.sconce.indexOf(o) !== -1) return;
      const hex = o.color ? o.color.getHex() : 0;
      if (hex === OATH_LIGHT_COLOR) { lb.oath.push(o); return; }
      if (hex === HERO_LIGHT_COLOR) { lb.hero = o; return; }
      lb.wing.push(o);
    });
    lb.scanned = true;
  }

  // Keep at most maxLive lights of a pool on: nearest to the player first.
  // With useDist, lights beyond LIGHT_CULL_DIST are off even if the pool
  // has a free slot. Allocation-free selection (reused `chosen` scratch).
  _cullPool(pool, maxLive, useDist) {
    const lb = this._lb;
    const chosen = lb.chosen;
    chosen.length = 0;
    const tmp = lb.tmp;
    const maxD2 = LIGHT_CULL_DIST * LIGHT_CULL_DIST;
    for (let k = 0; k < maxLive; k++) {
      let best = null;
      let bestD2 = Infinity;
      for (const l of pool) {
        if (chosen.indexOf(l) !== -1) continue;
        l.getWorldPosition(tmp);
        const dx = tmp.x - lb.player.x;
        const dz = tmp.z - lb.player.z;
        const d2 = dx * dx + dz * dz;
        if (useDist && d2 > maxD2) continue;
        if (d2 < bestD2) { bestD2 = d2; best = l; }
      }
      if (!best) break;
      chosen.push(best);
    }
    for (const l of pool) l.visible = chosen.indexOf(l) !== -1;
  }

  // Tighten the shadow ortho box to ±35u and keep it centered on the
  // player. Re-aims only after 2u of travel; reuses scratch vectors.
  _followShadow() {
    const dir = this._lb.shadow;
    if (!dir) return;
    const cam = dir.shadow.camera;
    if (cam.left !== -SHADOW_FRUSTUM) {
      cam.left = -SHADOW_FRUSTUM;
      cam.right = SHADOW_FRUSTUM;
      cam.top = SHADOW_FRUSTUM;
      cam.bottom = -SHADOW_FRUSTUM;
      cam.updateProjectionMatrix();
    }
    const lb = this._lb;
    const dx = lb.player.x - lb.shadowX;
    const dz = lb.player.z - lb.shadowZ;
    if (lb.shadowInit && dx * dx + dz * dz < SHADOW_FOLLOW_MIN_MOVE * SHADOW_FOLLOW_MIN_MOVE) return;
    lb.shadowX = lb.player.x;
    lb.shadowZ = lb.player.z;
    lb.shadowInit = true;
    if (dir.target.parent !== this.scene) this.scene.add(dir.target);
    // Keep the original sun angle: same (18, 42, 30) offset, now relative
    // to the player instead of the origin.
    dir.target.position.set(lb.player.x, 0, lb.player.z);
    dir.position.set(lb.player.x + 18, 42, lb.player.z + 30);
  }

  // Per-frame driver (throttled internally): rescan the pool every ~90
  // frames (lights spawn/despawn with floors and oath shrines), cull
  // every ~12 frames. Player position comes from the hero torch, which
  // the renderer parks on the player every frame (renderer.js).
  updateLightBudget() {
    const lb = this._lb;
    lb.frame++;
    if (!lb.scanned || lb.frame % 90 === 0) this._scanLights();
    if (lb.frame - lb.lastCull < 12) return;
    lb.lastCull = lb.frame;
    if (!lb.hero) return; // no player proxy yet: leave the pool alone
    lb.player.set(lb.hero.position.x, 0, lb.hero.position.z - 1);
    this._cullPool(lb.wing, MAX_WING_LIGHTS, true);
    this._cullPool(lb.sconce, this.MAX_TORCH_LIGHTS, true);
    this._cullPool(lb.oath, MAX_OATH_LIGHTS, false);
    this._followShadow();
  }

  // ---- per-frame -----------------------------------------------------------
  update(dt, t) {
    const dtc = Math.min(dt, 0.05);

    // Torch light flicker: layered sines read as flame turbulence, with a
    // slow gust term (occasional deep gutter, then a flare back up) and a
    // color-temperature swing between the stored hot/cool tints — warm
    // orange fire against the cold blue fog. lerpColors allocates nothing.
    for (const f of this.flickerLights) {
      const n =
        Math.sin(t * f.speed + f.phase) * 0.5 +
        Math.sin(t * f.speed * 2.7 + f.phase * 1.7) * 0.3 +
        Math.sin(t * f.speed * 6.1 + f.phase * 0.6) * 0.2;
      const gust = 0.85 + 0.3 * (0.5 + 0.5 * Math.sin(t * 1.3 + f.phase * 2.7));
      f.light.intensity = f.base * (1 + f.amp * n) * gust;
      if (f.hot && f.cool) f.light.color.lerpColors(f.cool, f.hot, 0.5 + 0.5 * n);
    }

    // Flame sprite flicker (scale + color; cheap). Biome + persistent torches.
    // (Two loops, not flickerSprites.concat(persistentSprites): the old
    // concat allocated a fresh array every frame.)
    for (const f of this.flickerSprites) {
      const n = Math.sin(t * f.speed + f.phase) * 0.5 + Math.sin(t * f.speed * 2.3 + f.phase) * 0.5;
      const s = f.baseScale * (1 + 0.16 * n);
      f.sprite.scale.set(s * 0.75, s * (1 + 0.1 * n), 1);
      if (f.hot && f.cool) f.sprite.material.color.lerpColors(f.cool, f.hot, 0.5 + 0.5 * n);
    }
    for (const f of this.persistentSprites) {
      const n = Math.sin(t * f.speed + f.phase) * 0.5 + Math.sin(t * f.speed * 2.3 + f.phase) * 0.5;
      const s = f.baseScale * (1 + 0.16 * n);
      f.sprite.scale.set(s * 0.75, s * (1 + 0.1 * n), 1);
      if (f.hot && f.cool) f.sprite.material.color.lerpColors(f.cool, f.hot, 0.5 + 0.5 * n);
    }

    // Emissive pulses (lava, ember vents).
    for (const p of this.pulses) {
      p.mat.emissiveIntensity = p.base + p.amp * (0.5 + 0.5 * Math.sin(t * p.speed + p.phase));
    }

    // Particle drift.
    for (const ps of this.particleSystems) {
      // Ember twinkle: one opacity scalar per system, no allocation.
      if (ps.twinkle) {
        ps.points.material.opacity = ps.baseOpacity * (0.78 + 0.22 * Math.sin(t * 2.3 + ps.phase));
      }
      const pos = ps.points.geometry.attributes.position;
      const arr = pos.array;
      const b = ps.bounds;
      for (let i = 0; i < ps.count; i++) {
        const ph = ps.meta[i * 3];
        const sm = ps.meta[i * 3 + 1];
        const sa = ps.meta[i * 3 + 2];
        let y = arr[i * 3 + 1] + (ps.rise ? ps.speed : -ps.speed * 0.25) * sm * dtc;
        if (y > 6.5) y = 0.1;
        if (y < 0) y = 6.4;
        arr[i * 3 + 1] = y;
        arr[i * 3] += Math.sin(t * 0.9 + ph) * sa * dtc;
        // soft horizontal wrap
        if (arr[i * 3] < b.minX) arr[i * 3] = b.maxX;
        if (arr[i * 3] > b.maxX) arr[i * 3] = b.minX;
      }
      pos.needsUpdate = true;
    }

    // Step 2 light budget: distance culling + shadow-frustum follow.
    // Throttled internally; safe to call every frame.
    this.updateLightBudget();

    // Step 3 fog guard: re-read the CURRENT tier density live (a tier
    // change must win over any stored value) and heal drift. Falls back to
    // the stored density only when the renderer is unreachable; no-op when
    // no tier density is known at all, so it can never fight a legitimate
    // tier change.
    this._fogReassertFrame++;
    if (this._fogReassertFrame >= 120) {
      this._fogReassertFrame = 0;
      const live = this._readLiveTierFogDensity();
      if (live !== null) this._tierFogDensity = live;
      const target = live !== null ? live : this._tierFogDensity;
      if (target !== null && this.scene.fog && this.scene.fog.isFogExp2 &&
          Math.abs(this.scene.fog.density - target) > 1e-9) {
        this.scene.fog.density = target;
      }
    }

    // Sky dome follows the player on XZ so it stays inside the tier
    // camera-far (Low far = 200, dome radius = 190) from anywhere in the
    // dungeon. Y stays 0 — the dome is a backdrop, not a ceiling.
    if (this.skyDome && this._lb.hero) {
      this.skyDome.position.set(this._lb.player.x, 0, this._lb.player.z);
    }
  }
}
