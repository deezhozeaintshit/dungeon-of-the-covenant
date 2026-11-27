// renderer.js - Three.js PBR Graphics, Farther Tactical Camera, Orbit/Zoom Camera Controls & Wing Lighting
import * as THREE from '/vendor/three.module.js';
import { EffectComposer } from '/vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '/vendor/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '/vendor/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '/vendor/addons/postprocessing/OutputPass.js';
import { TraumaShake, HitStop } from './camerashake.js?v=9.1';

export class GameRenderer {
  constructor(container) {
    this.container = container;
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    // 1. Scene & Ultra-Clear Distance Fog (Allows seeing across multi-wing rooms)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x110c1d);
    this.scene.fog = new THREE.FogExp2(0x110c1d, 0.0022);

    // 2. Spherical Orbit Camera Setup (Farther default distance + interactive Zoom & Orbit)
    this.camera = new THREE.PerspectiveCamera(50, this.width / this.height, 0.5, 350);
    this.cameraTarget = new THREE.Vector3(0, 0, 15);

    this.cameraDistance = 24.5; // Farther away by default so players see much more of the level
    this.minDistance = 12.0;
    this.maxDistance = 44.0;
    this.cameraYaw = 0;         // Horizontal orbit angle (radians)
    this.cameraPitch = 0.88;    // Vertical elevation angle (radians, ~50 deg)
    this.isOverviewMode = false;

    this.updateCameraPositionImmediate();

    // 3. WebGL Renderer (PBR & Shadows)
    // Step 2: antialias:false — the composer owns AA (MSAA render target on
    // High/Ultra only). MSAA on the default framebuffer + 4x-MSAA HalfFloat
    // composer target was double anti-aliasing, the #1 fill-rate cost.
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setSize(this.width, this.height);
    this.renderer.setPixelRatio(1); // real ratio applied by _applyQuality() below
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.5;
    this.container.appendChild(this.renderer.domElement);

    // 4. Multi-Wing Lighting Setup
    this.setupLighting();

    // 5. Floating Golden Embers
    this.setupAtmospherics();

    // 6. Camera Feel: trauma-based screen shake + hit-stop timescale
    // (pure logic in camerashake.js; zero allocation in the hot loop)
    this.traumaShake = new TraumaShake();
    this.hitStop = new HitStop();
    this.timeScale = 1; // consumed by the main loop to scale simulation dt
    this._shakeOut = { ox: 0, oy: 0, oz: 0, roll: 0, pitch: 0, yaw: 0 };
    this._desiredCamPos = new THREE.Vector3();

    // 6b. Post-processing: bloom composer + four-tier quality system
    // (Low / Medium / High / Ultra + Auto). See QUALITY_TIERS below.
    // Auto-detect runs on first launch; the choice persists in localStorage.
    this._isPhone = _detectIsPhone();
    const savedMode = _loadSavedQualityMode();
    this.qualityMode = savedMode;                    // 'auto' | 'low' | 'medium' | 'high' | 'ultra'
    this.qualityEffective = savedMode === 'auto' ? detectDeviceTier() : savedMode;
    this.userBloom = 0.8;            // from the settings slider (0..1)
    this.particleDensity = 1.0;      // tier multiplier; read by VFX (see getParticleDensity)
    this._shadowOverride = _loadSavedShadowQuality(); // null = follow tier, else 'low'|'medium'|'high'|'off'
    this._autoTuneTimer = 0;
    this._goodTime = 0;              // sustained >55fps time (resolution/tier recovery)
    this._resScaleIdx = 0;           // index into RES_SCALE_STEPS
    this._composerKey = '';
    this._shadowsEnabled = true;
    this._setupPostProcessing();
    this._applyQuality();

    // 7. Slow-Mo Kill Cam Orbit (Auto-ends after 3.5s so player keeps camera control)
    this.killCamActive = false;
    this.killCamTimer = 0;
    this.killCamCenter = new THREE.Vector3(0, 0, -75);
    this.killCamAngle = 0;

    // 8. Interactive Camera Controls (Mouse Wheel, Right/Middle Drag, Touch Pinch & Orbit, Q/E Keys)
    this.initCameraControls();

    window.addEventListener('resize', () => this.onResize());
  }

  updateCameraPositionImmediate() {
    const horizDist = this.cameraDistance * Math.cos(this.cameraPitch);
    const vertDist = this.cameraDistance * Math.sin(this.cameraPitch);
    const offsetX = Math.sin(this.cameraYaw) * horizDist;
    const offsetZ = Math.cos(this.cameraYaw) * horizDist;

    this.camera.position.set(
      this.cameraTarget.x + offsetX,
      this.cameraTarget.y + vertDist,
      this.cameraTarget.z + offsetZ
    );
    this.camera.lookAt(this.cameraTarget);
  }

  initCameraControls() {
    const dom = this.renderer.domElement;

    // A. Mouse Wheel Zoom
    window.addEventListener('wheel', (e) => {
      if (document.getElementById('game-hud')?.classList.contains('hidden')) return;
      this.zoomBy(e.deltaY * 0.015);
    }, { passive: true });

    // B. Desktop Mouse Drag Orbit (Right-Click, Middle-Click, or Left-Click on upper screen)
    let isDragging = false;
    let prevX = 0;
    let prevY = 0;

    dom.addEventListener('mousedown', (e) => {
      if (e.button === 2 || e.button === 1 || (e.button === 0 && e.clientY < window.innerHeight * 0.55)) {
        isDragging = true;
        prevX = e.clientX;
        prevY = e.clientY;
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const dx = e.clientX - prevX;
      const dy = e.clientY - prevY;
      prevX = e.clientX;
      prevY = e.clientY;

      this.cameraYaw -= dx * 0.007;
      this.cameraPitch = Math.max(0.45, Math.min(1.35, this.cameraPitch + dy * 0.005));
    });

    window.addEventListener('mouseup', () => {
      isDragging = false;
    });

    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    // C. Mobile Touch Pinch-to-Zoom & Upper-Screen Orbit Drag
    let touchOrbitId = null;
    let touchPrevX = 0;
    let touchPrevY = 0;
    let lastPinchDist = 0;

    dom.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        lastPinchDist = Math.hypot(dx, dy);
        touchOrbitId = null;
      } else if (e.touches.length === 1) {
        const t = e.touches[0];
        // Allow camera drag on upper 60% of screen (away from joystick & skill buttons)
        if (t.clientY < window.innerHeight * 0.6) {
          touchOrbitId = t.identifier;
          touchPrevX = t.clientX;
          touchPrevY = t.clientY;
        }
      }
    }, { passive: true });

    dom.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (lastPinchDist > 0) {
          const delta = (lastPinchDist - dist) * 0.06;
          this.zoomBy(delta);
        }
        lastPinchDist = dist;
      } else if (touchOrbitId !== null) {
        for (let i = 0; i < e.touches.length; i++) {
          const t = e.touches[i];
          if (t.identifier === touchOrbitId) {
            const dx = t.clientX - touchPrevX;
            const dy = t.clientY - touchPrevY;
            touchPrevX = t.clientX;
            touchPrevY = t.clientY;
            this.cameraYaw -= dx * 0.008;
            this.cameraPitch = Math.max(0.45, Math.min(1.35, this.cameraPitch + dy * 0.006));
            break;
          }
        }
      }
    }, { passive: true });

    dom.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) lastPinchDist = 0;
      if (e.touches.length === 0) touchOrbitId = null;
    }, { passive: true });

    // D. Keyboard Q / E Camera Rotate & +/- Zoom
    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (k === 'q') this.rotateBy(-0.35);
      else if (k === 'e') this.rotateBy(0.35);
      else if (k === '=' || k === '+') this.zoomBy(-3.0);
      else if (k === '-' || k === '_') this.zoomBy(3.0);
    });
  }

  zoomBy(delta) {
    this.cameraDistance = Math.max(this.minDistance, Math.min(this.maxDistance, this.cameraDistance + delta));
  }

  rotateBy(deltaYaw) {
    this.cameraYaw += deltaYaw;
  }

  toggleTacticalOverview() {
    this.isOverviewMode = !this.isOverviewMode;
    if (this.isOverviewMode) {
      this.cameraDistance = 38.0;
      this.cameraPitch = 1.15;
      this.cameraYaw = 0;
    } else {
      this.cameraDistance = 24.5;
      this.cameraPitch = 0.88;
      this.cameraYaw = 0;
    }
    return this.isOverviewMode;
  }

  setupLighting() {
    const hemiLight = new THREE.HemisphereLight(0xaabbee, 0x38284c, 1.9);
    this.scene.add(hemiLight);

    const ambientLight = new THREE.AmbientLight(0x4d3f72, 1.75);
    this.scene.add(ambientLight);

    this.dirLight = new THREE.DirectionalLight(0xffe8cc, 2.3);
    this.dirLight.position.set(18, 42, 30);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.width = 1024;
    this.dirLight.shadow.mapSize.height = 1024;
    this.dirLight.shadow.camera.near = 1;
    this.dirLight.shadow.camera.far = 140;
    const d = 55;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.scene.add(this.dirLight);

    // Personal Hero Torch Light (Follows player everywhere)
    this.heroLight = new THREE.PointLight(0xffdd99, 4.2, 26, 1.1);
    this.heroLight.position.set(0, 5.0, 15);
    this.scene.add(this.heroLight);

    // Multi-Wing Ambient Point Lights (Atrium, Crossroads, West Blood Wing, East Arcane Wing, Bridge, Boss Sanctum)
    this.torches = [];
    const wingLightNodes = [
      { x: 0, y: 5.0, z: 19, color: 0xff9944, intensity: 3.0, dist: 28 },    // Atrium
      { x: 0, y: 5.5, z: -14, color: 0xffaa44, intensity: 3.5, dist: 34 },   // Grand Crossroads
      { x: -42, y: 5.5, z: -14, color: 0xff3355, intensity: 3.8, dist: 32 }, // West Blood Reliquary
      { x: 42, y: 5.5, z: -14, color: 0x3399ff, intensity: 3.8, dist: 32 },  // East Alchemist's Vault
      { x: 0, y: 4.5, z: -34, color: 0xff5511, intensity: 3.2, dist: 26 },   // Abyssal Bridge
      { x: 0, y: 5.0, z: -49, color: 0x66aaff, intensity: 3.2, dist: 28 },   // Antechamber of Chains
      { x: 0, y: 6.0, z: -75, color: 0xff4400, intensity: 5.0, dist: 46 }    // Soul-Forge Boss Sanctum
    ];

    wingLightNodes.forEach((node) => {
      const light = new THREE.PointLight(node.color, node.intensity, node.dist, 1.2);
      light.position.set(node.x, node.y, node.z);
      this.scene.add(light);
      this.torches.push({ light, baseIntensity: node.intensity, phase: Math.random() * 10 });
    });
  }

  setupAtmospherics() {
    const particleCount = 240;
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);

    for (let i = 0; i < particleCount; i++) {
      positions[i * 3 + 0] = (Math.random() - 0.5) * 95;
      positions[i * 3 + 1] = Math.random() * 5.0 + 0.3;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 115 - 30;
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.PointsMaterial({
      color: 0xffbb55,
      size: 0.3,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending
    });

    this.emberParticles = new THREE.Points(geometry, material);
    this._emberCount = particleCount;
    this.scene.add(this.emberParticles);
  }

  triggerScreenShake(magnitude = 0.5) {
    this.traumaShake.addTrauma(magnitude);
  }

  addTrauma(amount) {
    this.traumaShake.addTrauma(amount);
  }

  triggerHitStop(ms = 60) {
    this.hitStop.trigger(ms);
  }

  setReducedMotion(enabled) {
    this.traumaShake.setReducedMotion(enabled);
    this.hitStop.setReducedMotion(enabled);
  }

  // ------------------------------------------------------------------
  // Post-processing (UnrealBloomPass) with quality tiers + auto-degrade
  // ------------------------------------------------------------------
  // Builds (or rebuilds) the composer for the effective tier. The render
  // target's MSAA sample count and float type are fixed at creation, so a
  // tier change that alters them needs a fresh composer; passes are reused.
  _setupPostProcessing() {
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.width, this.height),
      this.userBloom, // strength
      0.55,           // radius
      0.82            // threshold
    );
    this.outputPass = new OutputPass();
    this._rebuildComposer();
  }

  _rebuildComposer() {
    const tier = QUALITY_TIERS[this.qualityEffective];
    const pr = this._currentPixelRatio();
    const rt = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(this.width * pr)), Math.max(1, Math.floor(this.height * pr)),
      {
        // Double-AA kill: MSAA lives ONLY in the composer target, and only
        // on High (2x) / Ultra (4x). Low/Medium resolve with 0 samples.
        // UnsignedByteType on Low/Medium halves bandwidth vs HalfFloat.
        type: tier.composerHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: tier.composerSamples,
      }
    );
    if (this.composer) {
      try { this.composer.dispose(); } catch (e) { /* already disposed */ }
    }
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
    this._composerKey = `${tier.composerSamples}:${tier.composerHalfFloat ? 'half' : 'byte'}`;
    this._sizeComposer();
  }

  // composer.setSize() + bloom half-resolution on Low/Medium. UnrealBloomPass
  // already halves internally in setSize(), so feeding it half dimensions
  // quarters the bright/blur targets vs full-res bloom.
  _sizeComposer() {
    if (!this.composer) return;
    this.composer.setSize(this.width, this.height);
    const tier = QUALITY_TIERS[this.qualityEffective];
    if (tier.bloomHalfRes && this.bloomPass) {
      const effW = Math.floor(this.width * this._currentPixelRatio());
      const effH = Math.floor(this.height * this._currentPixelRatio());
      this.bloomPass.setSize(Math.max(1, Math.floor(effW / 2)), Math.max(1, Math.floor(effH / 2)));
    }
  }

  // Tier pixel-ratio cap, before dynamic resolution scaling. Ultra is
  // min(DPR, 2) on desktop but never 2 on phones (1.5 max).
  _tierPixelRatio() {
    const tier = QUALITY_TIERS[this.qualityEffective];
    let cap = tier.pixelRatioCap;
    if (this._isPhone) cap = Math.min(cap, 1.5);
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  // Effective render resolution: tier cap x dynamic-resolution step.
  _currentPixelRatio() {
    return this._tierPixelRatio() * RES_SCALE_STEPS[this._resScaleIdx];
  }

  // Applies only the resolution (renderer + composer pixel ratio). Used by
  // the dynamic-resolution scaler without re-applying the whole tier.
  _applyResolution() {
    const pr = this._currentPixelRatio();
    this.renderer.setPixelRatio(pr);
    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this._sizeComposer(); // setPixelRatio resets bloom size; re-apply half-res
    }
  }

  // The settings slider calls this (previously missing -> runtime crash).
  setBloomIntensity(value) {
    this.userBloom = Math.max(0, Math.min(1, Number(value) || 0));
    this._applyQuality();
  }

  // mode: 'auto' | 'low' | 'medium' | 'high' | 'ultra'
  // ('off' is accepted as a legacy value from the old scheme and maps to Low.)
  setQuality(mode) {
    if (mode === 'off') mode = 'low';
    if (!['auto', 'low', 'medium', 'high', 'ultra'].includes(mode)) return;
    this.qualityMode = mode;
    try { localStorage.setItem(QUALITY_MODE_KEY, mode); } catch (e) { /* private mode */ }
    this.qualityEffective = mode === 'auto' ? detectDeviceTier() : mode;
    this._resScaleIdx = 0;
    this._goodTime = 0;
    this._autoTuneTimer = 0;
    this._applyQuality();
  }

  // Particle-density multiplier for the effective tier (0.35 / 0.7 / 1.0).
  // The settings panel maps this onto feelFX.setParticleBudget(); the ember
  // field is scaled directly in _applyQuality().
  getParticleDensity() {
    return QUALITY_TIERS[this.qualityEffective].particleDensity;
  }

  // Current shadow setting as the settings-panel select value:
  // 'off' when shadows are disabled, else 'low' (512) / 'medium' (1024) /
  // 'high' (2048) by live map size.
  getShadowQuality() {
    if (!this._shadowsEnabled || !this.dirLight || !this.dirLight.castShadow) return 'off';
    const size = this.dirLight.shadow.mapSize.width;
    if (size <= 512) return 'low';
    if (size <= 1024) return 'medium';
    return 'high';
  }

  // Shadow Quality select: 'low' = 512, 'medium' = 1024, 'high' = 2048,
  // 'off' = shadows disabled. Applies live; the choice overrides the tier
  // default until Reset (which clears the override) or a tier change that
  // re-applies the tier default only when no override exists.
  setShadowQuality(level) {
    if (!['low', 'medium', 'high', 'off'].includes(level)) return;
    this._shadowOverride = level;
    try { localStorage.setItem(SHADOW_QUALITY_KEY, level); } catch (e) { /* private mode */ }
    this._applyShadows();
  }

  clearShadowOverride() {
    this._shadowOverride = null;
    try { localStorage.removeItem(SHADOW_QUALITY_KEY); } catch (e) { /* private mode */ }
  }

  _applyShadows() {
    if (!this.dirLight) return;
    const tier = QUALITY_TIERS[this.qualityEffective];
    const overrideSize = this._shadowOverride === 'low' ? 512
      : this._shadowOverride === 'medium' ? 1024
      : this._shadowOverride === 'high' ? 2048 : null;
    const shadowsOn = tier.shadows && this._shadowOverride !== 'off';
    const size = overrideSize || tier.shadowMapSize;

    // Toggling renderer.shadowMap.enabled needs a material recompile.
    if (this.renderer.shadowMap.enabled !== shadowsOn) {
      this.renderer.shadowMap.enabled = shadowsOn;
      this.scene.traverse((obj) => {
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => { m.needsUpdate = true; });
        }
      });
    }
    this._shadowsEnabled = shadowsOn;
    this.dirLight.castShadow = shadowsOn;
    if (shadowsOn && (this.dirLight.shadow.mapSize.width !== size || this.dirLight.shadow.mapSize.height !== size)) {
      // Dispose the old shadow map before resizing, or the GPU texture leaks.
      if (this.dirLight.shadow.map) {
        this.dirLight.shadow.map.dispose();
        this.dirLight.shadow.map = null;
      }
      this.dirLight.shadow.mapSize.set(size, size);
      this.dirLight.shadow.camera.updateProjectionMatrix();
      this.dirLight.shadow.needsUpdate = true;
    }
  }

  _applyQuality() {
    const tier = QUALITY_TIERS[this.qualityEffective];
    this.particleDensity = tier.particleDensity;

    // Composer target (samples / float type) is fixed at creation.
    const key = `${tier.composerSamples}:${tier.composerHalfFloat ? 'half' : 'byte'}`;
    if (this.composer && key !== this._composerKey) this._rebuildComposer();
    this._applyResolution();

    // Bloom: Low has post-processing off entirely (strength 0 + direct
    // render path); Medium runs at 55% strength, half-res; High/Ultra full.
    this.bloomPass.strength = this.userBloom * tier.bloomStrength;
    this.bloomPass.threshold = this.qualityEffective === 'medium' ? 0.88 : 0.82;
    this.bloomPass.radius = 0.55;

    // Shadows: tier default unless the user overrode via the Shadow select.
    this._applyShadows();

    // Fog density + draw distance per tier. NOTE: Atmosphere.applyMood()
    // replaces scene.fog wholesale on biome change, so a mood switch resets
    // density to the template value until the next _applyQuality() call.
    if (this.scene.fog) this.scene.fog.density = tier.fogDensity;
    if (this.camera.far !== tier.drawDistance) {
      this.camera.far = tier.drawDistance;
      this.camera.updateProjectionMatrix();
    }

    // Ember field density follows the tier multiplier.
    if (this.emberParticles) {
      const alive = Math.max(1, Math.floor((this._emberCount || 240) * tier.particleDensity));
      this.emberParticles.geometry.setDrawRange(0, alive);
    }
  }

  // Called every frame from the main loop with PerformanceMonitor's rolling
  // average. Dynamic resolution scaling runs in EVERY mode (fixed tiers keep
  // their caps but still scale render resolution within the tier); tier
  // stepping happens only in 'auto'. Resolution degrades in steps
  // 1.0 -> 0.85 -> 0.7 -> 0.55 on sustained bad frames (<27fps over a 2s
  // window) and recovers upward only after 8s of sustained good frames
  // (>55fps). In auto mode, once resolution is at its floor and frames are
  // still bad, the tier steps down and resolution resets to 1.0.
  autoTuneQuality(avgFps, dt) {
    this._autoTuneTimer += dt;
    if (avgFps > 55) this._goodTime += dt;
    else this._goodTime = 0;
    if (this._autoTuneTimer < 2.0) return;
    this._autoTuneTimer = 0;

    const bad = avgFps < 27;
    const good = this._goodTime >= 8;
    if (bad) {
      this._goodTime = 0;
      if (this._resScaleIdx < RES_SCALE_STEPS.length - 1) {
        this._resScaleIdx++;
        this._applyResolution();
      } else if (this.qualityMode === 'auto') {
        const next = nextQualityTier(this.qualityEffective, avgFps);
        if (next !== this.qualityEffective) {
          this.qualityEffective = next;
          this._resScaleIdx = 0;
          this._applyQuality();
        }
      }
      return;
    }
    if (good) {
      this._goodTime = 0;
      if (this._resScaleIdx > 0) {
        this._resScaleIdx--;
        this._applyResolution();
      } else if (this.qualityMode === 'auto') {
        const next = nextQualityTier(this.qualityEffective, avgFps);
        if (next !== this.qualityEffective) {
          this.qualityEffective = next;
          this._applyQuality();
        }
      }
    }
  }

  startKillCam(x, z) {
    this.killCamActive = true;
    this.killCamTimer = 3.5; // 3.5s dramatic orbit, then returns control to player
    this.killCamCenter.set(x, 1.5, z);
    this.killCamAngle = 0;
  }

  // Called by the main loop before any simulation updates. Advances the
  // hit-stop clock and returns the timescale-scaled dt for the frame.
  beginFrame(rawDt) {
    this.timeScale = this.hitStop.update(rawDt);
    return rawDt * this.timeScale;
  }

  update(dt, followTargetPos = null) {
    // Hit-stop: timescale dips to 0 on heavy hits, then ramps back. The main
    // loop scales simulation dt by this.timeScale (see beginFrame); here we
    // freeze the camera too so the whole frame holds for the stop window.
    if (this.timeScale <= 0.001) return;

    const time = performance.now() * 0.001;

    // 1. Torch Light Flicker
    for (const t of this.torches) {
      const flicker = Math.sin(time * 6 + t.phase) * 0.22;
      t.light.intensity = t.baseIntensity + flicker;
    }

    // 2. Animate Floating Sparks
    if (this.emberParticles) {
      const posAttr = this.emberParticles.geometry.attributes.position;
      for (let i = 0; i < posAttr.count; i++) {
        let y = posAttr.getY(i) + dt * 0.45;
        if (y > 5.5) y = 0.2;
        posAttr.setY(i, y);
      }
      posAttr.needsUpdate = true;
    }

    // 3. Camera Tracking & Orbit Controls
    if (this.killCamActive) {
      this.killCamTimer -= dt;
      this.killCamAngle += dt * 0.85;
      const radius = 15.5;
      const camX = this.killCamCenter.x + Math.sin(this.killCamAngle) * radius;
      const camZ = this.killCamCenter.z + Math.cos(this.killCamAngle) * radius;
      this.camera.position.set(camX, 11.5, camZ);
      this.camera.lookAt(this.killCamCenter);

      if (this.killCamTimer <= 0) {
        this.killCamActive = false;
      }
    } else if (followTargetPos) {
      this.cameraTarget.lerp(followTargetPos, 0.22);

      const horizDist = this.cameraDistance * Math.cos(this.cameraPitch);
      const vertDist = this.cameraDistance * Math.sin(this.cameraPitch);
      const offsetX = Math.sin(this.cameraYaw) * horizDist;
      const offsetZ = Math.cos(this.cameraYaw) * horizDist;

      this._desiredCamPos.set(
        this.cameraTarget.x + offsetX,
        this.cameraTarget.y + vertDist,
        this.cameraTarget.z + offsetZ
      );

      this.camera.position.lerp(this._desiredCamPos, 0.22);
      this.camera.lookAt(this.cameraTarget);

      if (this.heroLight) {
        this.heroLight.position.set(this.cameraTarget.x, 5.0, this.cameraTarget.z + 1.0);
      }
    }

    // 4. Trauma Screen Shake: translational + rotational, magnitude = trauma^2.
    // Zero allocation: writes into _shakeOut, applied via direct components.
    this.traumaShake.update(dt, this._shakeOut);
    const s = this._shakeOut;
    if (s.ox !== 0 || s.oy !== 0 || s.oz !== 0) {
      this.camera.position.x += s.ox;
      this.camera.position.y += s.oy;
      this.camera.position.z += s.oz;
      this.camera.rotation.z += s.roll;
      this.camera.rotation.x += s.pitch;
      this.camera.rotation.y += s.yaw;
    }

    // 5. Render: bloom composer, or direct when the tier has post off (Low).
    if (!QUALITY_TIERS[this.qualityEffective].post) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }

  onResize() {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height);
    if (this.composer) this._sizeComposer();
  }
}

// ------------------------------------------------------------------
// Four-tier quality system (Step 2). Each tier controls pixel-ratio cap,
// shadows (on/off + map size), MSAA on the composer target, composer float
// type, post-processing on/off, bloom resolution/strength, particle
// density, fog density and draw distance (camera.far).
// ------------------------------------------------------------------
export const QUALITY_MODE_KEY = 'dotc_quality_mode';
export const SHADOW_QUALITY_KEY = 'dotc_shadow_quality';

export const QUALITY_TIERS = {
  low: {
    pixelRatioCap: 1.0, shadows: false, shadowMapSize: 512,
    antialias: false, post: false, particleDensity: 0.35,
    fogDensity: 0.0030, drawDistance: 200,
    bloomStrength: 0, bloomHalfRes: false,
    composerSamples: 0, composerHalfFloat: false,
  },
  medium: {
    pixelRatioCap: 1.25, shadows: true, shadowMapSize: 512,
    antialias: false, post: true, particleDensity: 0.7,
    fogDensity: 0.0026, drawDistance: 260,
    bloomStrength: 0.55, bloomHalfRes: true,
    composerSamples: 0, composerHalfFloat: false,
  },
  high: {
    pixelRatioCap: 1.5, shadows: true, shadowMapSize: 1024,
    antialias: false, post: true, particleDensity: 1.0,
    fogDensity: 0.0022, drawDistance: 350,
    bloomStrength: 1.0, bloomHalfRes: false,
    composerSamples: 2, composerHalfFloat: true,
  },
  ultra: {
    pixelRatioCap: 2.0, shadows: true, shadowMapSize: 2048,
    antialias: false, post: true, particleDensity: 1.0,
    fogDensity: 0.0022, drawDistance: 350,
    bloomStrength: 1.0, bloomHalfRes: false,
    composerSamples: 4, composerHalfFloat: true,
  },
};

// Dynamic-resolution steps applied on top of the tier pixel ratio
// (1.0 -> 0.85 -> 0.7 -> 0.55). Runs in Auto AND in fixed tiers.
export const RES_SCALE_STEPS = [1.0, 0.85, 0.7, 0.55];

function _detectIsPhone() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const mobileUA = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
  const smallScreen = typeof window !== 'undefined'
    && Math.min(window.screen.width, window.screen.height) < 820;
  return mobileUA || ((typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) && smallScreen);
}

// Auto-detect the sensible default tier on first launch: phones default to
// Medium, low-end devices (few cores, little RAM, small screen) to Low.
export function detectDeviceTier() {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  const memGB = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 4;
  const smallScreen = typeof window !== 'undefined'
    && Math.min(window.screen.width, window.screen.height) < 820;
  if (_detectIsPhone()) {
    if (cores <= 4 || memGB <= 4 || smallScreen) return 'low';
    return 'medium';
  }
  if (cores <= 2 || memGB <= 2) return 'low';
  if (cores <= 4 || memGB <= 4) return 'medium';
  return 'high';
}

function _loadSavedQualityMode() {
  try {
    const saved = localStorage.getItem(QUALITY_MODE_KEY);
    if (saved === 'off') return 'low'; // legacy value from the old scheme
    if (['auto', 'low', 'medium', 'high', 'ultra'].includes(saved)) return saved;
  } catch (e) { /* private mode / no storage */ }
  return 'auto';
}

function _loadSavedShadowQuality() {
  try {
    const saved = localStorage.getItem(SHADOW_QUALITY_KEY);
    if (['low', 'medium', 'high', 'off'].includes(saved)) return saved;
  } catch (e) { /* private mode / no storage */ }
  return null; // null = follow the tier default
}

// Pure auto-degrade decision: exported for headless testing.
export function nextQualityTier(current, avgFps) {
  const order = ['low', 'medium', 'high', 'ultra'];
  const idx = order.indexOf(current);
  if (avgFps < 27 && idx > 0) return order[idx - 1];        // degrade fast
  if (avgFps > 55 && idx < order.length - 1) return order[idx + 1]; // recover slowly
  return current;
}
