// AudioManager.js - Studio-Grade Web Audio Orchestral Soundtrack & Physical-Modeling Object SFX Engine
// Every weapon, spell, material, loot item, creature, and environment has a custom physical-modeling sound recipe.
// Phase 3 (Audio Engine): per-biome dark-ambient beds (crypt / cavern / forge / throne_room, instrumental only,
// never vocals), distance-attenuated positional SFX, master/music/SFX volume buses, mute toggle, settings
// persistence, visibility-change auto-suspend, and a boss stinger. Zero audio assets - everything is synthesized.
// [Step 3] Added: synthesized stone footsteps driven by the local player's real movement
// (entities.playerMeshes via window.gameApp - no new movement system), distance low-pass on
// positional SFX (volume + air-absorption filter), a combat-intensity layer on the dungeon
// sequencer (exploration <-> combat, auto-decays after 6 s of quiet), and a movement watcher
// that keeps the listener position fresh and repairs missed lobby/dungeon/boss music-mode
// transitions. Footsteps route through the SFX bus; the drone rides the music bus.

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.reverbNode = null;
    this.initialized = false;
    // [Step 2] Lazy-audio gate: the AudioContext + the heavy reverb-impulse
    // and noise-buffer build in init() must not run before the main menu is
    // interactive. main.js calls arm() at lobby reveal; until then init()
    // is a no-op (first-gesture unlocks and NarratorSystem's one-shot
    // unlock both route through init(), so they are gated too).
    this._armed = false;
    this.muted = false;
    this.volume = 0.82;      // master
    this.sfxVolume = 0.80;   // sfx bus
    this.musicVolume = 0.58; // music bus
    this.noiseBuffer = null;

    // Per-call SFX bus (used for distance attenuation); falls back to sfxGain.
    this._bus = null;

    // [Step 3] Footsteps / listener / combat-intensity state.
    this._listener = null;          // { x, z } world pos of the local player, refreshed by the movement watcher
    this._combatIntensity = false;  // dungeon combat layer: exploration <-> combat
    this._lastCombatAt = 0;         // _now() timestamp of the last combat SFX
    this._footstepAccum = 0;        // world units travelled since the last footstep
    this._lastFootstepAt = 0;
    this._lastStepPos = null;       // { x, z } local-player pos at the last watcher tick
    this._movementTimer = null;
    this._leftFoot = false;         // alternate feet for a subtle stereo sway
    // Debug counters (headless-verifiable state; no audio output needed to inspect).
    this.debugStats = { footsteps: 0, positionalPlayed: 0 };
    this._lastDistanceFilterFreq = null;

    // Orchestral Sequencer State
    this.musicPlaying = false;
    this.musicTimer = null;
    this.musicStep = 0;
    this.musicMode = 'lobby'; // 'lobby', 'dungeon', 'boss'
    this.biome = 'crypt';     // 'crypt', 'cavern', 'forge', 'throne_room'
    this.ambientNodes = [];
    this._suspendedForHidden = false;

    this._loadSettings();
    this.setupAutoUnlock();
  }

  // ------------------------------------------------------------------
  // Settings persistence (localStorage, best-effort)
  // ------------------------------------------------------------------
  _loadSettings() {
    try {
      const raw = localStorage.getItem('dotc_audio');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (typeof s.volume === 'number') this.volume = Math.max(0, Math.min(1, s.volume));
      if (typeof s.sfxVolume === 'number') this.sfxVolume = Math.max(0, Math.min(1, s.sfxVolume));
      if (typeof s.musicVolume === 'number') this.musicVolume = Math.max(0, Math.min(1, s.musicVolume));
      if (typeof s.muted === 'boolean') this.muted = s.muted;
    } catch (_) { /* storage unavailable - keep defaults */ }
  }

  _saveSettings() {
    try {
      localStorage.setItem('dotc_audio', JSON.stringify({
        volume: this.volume,
        sfxVolume: this.sfxVolume,
        musicVolume: this.musicVolume,
        muted: this.muted
      }));
    } catch (_) { /* storage unavailable - ignore */ }
  }

  setupAutoUnlock() {
    // MUST NOT autoplay-block: the AudioContext is created lazily on the first
    // real user gesture, then the ambient bed starts. [Step 2] init() is
    // arm-gated, so gestures before the menu is interactive do nothing here.
    const unlock = () => {
      this.init();
      this.resume();
      if (!this.musicPlaying) {
        this.startAmbient();
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('gamepadconnected', unlock, { passive: true });

    // Auto-degrade: suspend audio processing cleanly when the tab is hidden,
    // resume when the player comes back (unless muted).
    this._visibilityHandler = () => this.handleVisibilityChange();
    document.addEventListener('visibilitychange', this._visibilityHandler);
  }

  handleVisibilityChange() {
    if (!this.ctx) return;
    if (document.hidden) {
      if (this.ctx.state === 'running') {
        this._suspendedForHidden = true;
        this.ctx.suspend().catch(() => {});
      }
    } else if (this._suspendedForHidden && !this.muted) {
      this._suspendedForHidden = false;
      this.resume();
    }
  }

  // [Step 2] Arm the audio engine for lazy init. Called by main.js when
  // the lobby becomes interactive. Until armed, init() is a no-op, so no
  // AudioContext, reverb impulse, or noise buffer is built during boot or
  // while the loading screen is up — audio starts on the first gesture
  // after the menu is interactive (or on dungeon entry via startAmbient).
  arm() {
    this._armed = true;
  }

  init() {
    if (!this._armed) return; // lazy: no AudioContext before menu interactive
    if (this.initialized) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      // Master Dynamics Compressor so heavy explosions + music never clip
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, this.ctx.currentTime);
      compressor.knee.setValueAtTime(18, this.ctx.currentTime);
      compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
      compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
      compressor.release.setValueAtTime(0.22, this.ctx.currentTime);
      compressor.connect(this.ctx.destination);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(compressor);

      // Cathedral Convolution Reverb for lush orchestral music & dungeon acoustics
      this.reverbNode = this.createCathedralReverb(2.2, 2.8);
      const reverbReturn = this.ctx.createGain();
      reverbReturn.gain.value = 0.36;
      this.reverbNode.connect(reverbReturn);
      reverbReturn.connect(this.masterGain);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;
      this.sfxGain.connect(this.masterGain);
      this.sfxGain.connect(this.reverbNode);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicVolume;
      this.musicGain.connect(this.masterGain);
      this.musicGain.connect(this.reverbNode);

      // Pre-generate white noise buffer for physical-modeling percussion, fire, wind & metal
      this.noiseBuffer = this.createNoiseBuffer(2.5);

      this.initialized = true;

      // [Step 3] Start the movement watcher: footsteps, listener tracking,
      // combat-intensity decay, and music-mode repair. Cheap (one 100 ms
      // interval, a few property reads) - far under the 2 ms/frame budget.
      this._startMovementWatcher();
    } catch (e) {
      console.error('AudioManager initialization error:', e);
    }
  }

  createCathedralReverb(duration = 2.2, decay = 2.8) {
    const rate = this.ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = this.ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const channel = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        channel[i] = (Math.random() * 2 - 1) * env * 0.5;
      }
    }
    const convolver = this.ctx.createConvolver();
    convolver.buffer = impulse;
    return convolver;
  }

  createNoiseBuffer(duration = 2.0) {
    const rate = this.ctx.sampleRate;
    const len = Math.floor(rate * duration);
    const buf = this.ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  // ------------------------------------------------------------------
  // Volume / mute API (wired to the settings panel + HUD audio toggle)
  // ------------------------------------------------------------------
  setMuted(muted) {
    this.muted = !!muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
    }
    this._saveSettings();
  }

  // Returns the new enabled state (true = audio on). Used by the HUD audio toggle.
  toggle() {
    this.init();
    this.setMuted(!this.muted);
    return !this.muted;
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && !this.muted && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
    this._saveSettings();
  }

  setSfxVolume(vol) {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume, this.ctx.currentTime, 0.05);
    }
    this._saveSettings();
  }

  setMusicVolume(vol) {
    this.musicVolume = Math.max(0, Math.min(1, vol));
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.05);
    }
    this._saveSettings();
  }

  setMusicMode(mode) {
    this.musicMode = mode || 'dungeon';
  }

  // ------------------------------------------------------------------
  // [Step 3] Combat-intensity layer + listener tracking + movement watcher
  // ------------------------------------------------------------------
  _now() {
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }

  // Explicit combat-intensity switch (for a future main.js call site).
  // Also driven automatically: any combat SFX while in dungeon mode raises
  // it, and the movement watcher drops it after 6 s without combat audio.
  setCombatIntensity(active) {
    this._combatIntensity = !!active;
    if (active) this._lastCombatAt = this._now();
  }

  // Listener position (world x/z of the local player). Refreshed every
  // 100 ms by the movement watcher; playSFXAt() attenuates against it.
  setListenerPosition(x, z) {
    if (typeof x === 'number' && typeof z === 'number') this._listener = { x, z };
  }

  // Positional SFX from world coordinates, attenuated against the tracked
  // listener. Falls back to full-volume non-positional playback until the
  // listener is known (e.g. before first dungeon entry).
  playSFXAt(type, sx, sz, extraOptions = {}) {
    if (this._listener) {
      const d = Math.hypot((sx || 0) - this._listener.x, (sz || 0) - this._listener.z);
      this.playSFX(type, { ...extraOptions, distance: d, maxDistance: extraOptions.maxDistance || 40 });
    } else {
      this.playSFX(type, extraOptions);
    }
  }

  _startMovementWatcher() {
    if (this._movementTimer) return;
    this._movementTimer = setInterval(() => {
      try { this._movementTick(); } catch (_) { /* watcher must never throw into the game loop */ }
    }, 100);
  }

  // Repairs music-mode transitions main.js sometimes misses, without
  // fighting the transitions it does drive:
  // - lobby/in_room -> 'lobby' (enterDungeon() never sets a mode; the
  //   dungeon_started handler only restarts the ambient bed).
  // - dungeon + mode still 'lobby' -> 'dungeon' (procedural_floor_generated
  //   usually does this, but not on every entry path).
  // - victory/defeat + mode 'boss' -> 'dungeon' (boss music must not keep
  //   pounding over the victory podium).
  // Boss mode while in the dungeon is left alone - main.js drives it
  // per-frame from the live boss HUD.
  _syncMusicModeToGameState(gs) {
    if (gs === 'lobby' || gs === 'in_room') {
      if (this.musicMode !== 'lobby') this.musicMode = 'lobby';
    } else if (gs === 'dungeon') {
      if (this.musicMode === 'lobby') this.musicMode = 'dungeon';
    } else if (gs === 'victory' || gs === 'defeat') {
      if (this.musicMode === 'boss') this.musicMode = 'dungeon';
    }
  }

  // 100 ms poll of the live game object. Reads only - no movement system
  // is invented here. Player group: entities.playerMeshes (Map, id ->
  // THREE.Group), local id: gameApp.localPlayerId, movement flag:
  // group.userData.isMoving (set by entities.syncPlayers per network
  // tick), airborne height: group.userData.jumpHeight.
  _movementTick() {
    const app = (typeof window !== 'undefined' && window.gameApp) || null;
    if (!app) return;
    const gs = app.gameState;
    this._syncMusicModeToGameState(gs);

    // Combat layer decays after 6 s without a combat sound.
    if (this._combatIntensity && this._now() - this._lastCombatAt > 6000) {
      this._combatIntensity = false;
    }

    if (gs !== 'dungeon') {
      this._lastStepPos = null;
      this._footstepAccum = 0;
      return;
    }

    let group = null;
    try {
      group = app.entities && app.entities.playerMeshes
        ? app.entities.playerMeshes.get(app.localPlayerId)
        : null;
    } catch (_) { group = null; }
    if (!group || !group.position) return;

    // Keep the positional-SFX listener glued to the local player.
    this._listener = { x: group.position.x, z: group.position.z };

    const px = group.position.x;
    const pz = group.position.z;
    if (!this._lastStepPos) {
      this._lastStepPos = { x: px, z: pz };
      return;
    }
    // Clamp per-tick delta so a lerp snap / teleport / dash never dumps a
    // burst of steps at once. Fastest legit speed is ~9.3 u/s
    // (rogue 5.8 x overdrive 1.22 x airborne 1.32) = <1 u per 100 ms tick.
    const d = Math.min(Math.hypot(px - this._lastStepPos.x, pz - this._lastStepPos.z), 1.2);
    this._lastStepPos = { x: px, z: pz };

    const moving = !!(group.userData && group.userData.isMoving);
    const airborne = (group.userData && group.userData.jumpHeight) > 0.3;
    if (!moving || airborne) {
      this._footstepAccum = 0;
      return;
    }
    this._footstepAccum += d;

    // One step per ~2.0 world units. At the 4.5-5.8 u/s walk speeds
    // (server/game/Room.js CLASS_CONFIGS) that is ~2.3-2.9 steps/s, with a
    // 300 ms floor so network jitter can never machine-gun footsteps.
    const STRIDE = 2.0;
    const MIN_GAP_MS = 300;
    if (this._footstepAccum >= STRIDE && this._now() - this._lastFootstepAt >= MIN_GAP_MS) {
      this._footstepAccum -= STRIDE;
      this._lastFootstepAt = this._now();
      this.playFootstepSFX();
    }
  }

  // ------------------------------------------------------------------
  // Per-biome ambient beds. Accepts canonical ids (crypt/cavern/forge/throne_room)
  // or legacy server biome ids (mapped like client/js/biomes.js LEGACY_BIOME_MAP).
  // ------------------------------------------------------------------
  _normalizeBiome(id) {
    const legacy = {
      ossuary_crypt: 'crypt',
      glacial_sanctum: 'cavern',
      blood_citadel: 'forge',
      void_nexus: 'throne_room',
      blight_catacombs: 'cavern'
    };
    const key = String(id || 'crypt').toLowerCase();
    if (this._biomePalettes[key]) return key;
    return legacy[key] || 'crypt';
  }

  setBiome(id) {
    const norm = this._normalizeBiome(id);
    if (norm === this.biome) return;
    this.biome = norm;
    // Hot-swap the ambient bed under the running sequencer (boss keeps its intensity).
    if (this.musicPlaying && this.musicMode !== 'boss' && this.ctx) {
      this._stopAmbientBed();
      this._startAmbientBed();
    }
  }

  // Dark-ambient palette per biome. All instrumental - no vocals, ever.
  _biomePalettes = {
    crypt: {
      drone: [36.71, 55.00, 73.42], droneGains: [0.14, 0.06, 0.06], droneTypes: ['sine', 'sawtooth', 'sawtooth'],
      bed: 'choir',
      bass: [73.42,73.42,73.42,73.42, 73.42,73.42,87.31,82.41,
             58.27,58.27,58.27,58.27, 65.41,65.41,73.42,73.42,
             49.00,49.00,49.00,49.00, 58.27,58.27,55.00,55.00,
             55.00,55.00,69.30,69.30, 73.42,73.42,55.00,73.42],
      chords: {
        0:  [146.83, 174.61, 220.00, 293.66],
        8:  [116.54, 174.61, 233.08, 293.66],
        16: [98.00, 146.83, 196.00, 233.08],
        24: [110.00, 164.81, 220.00, 277.18]
      },
      melody: [293.66,0,349.23,440.00, 466.16,440.00,349.23,293.66,
               233.08,293.66,349.23,0, 392.00,349.23,293.66,261.63,
               196.00,233.08,293.66,392.00, 349.23,293.66,233.08,220.00,
               220.00,277.18,329.63,440.00, 554.37,440.00,293.66,0],
      drumEvery: 4, tomEvery: 4, taikoGain: 0.24, bassGain: 0.16, bassDur: 0.38,
      padGain: 0.065, arpGain: 0.11, extras: null
    },
    cavern: {
      drone: [32.70, 49.00, 65.41], droneGains: [0.15, 0.05, 0.05], droneTypes: ['sine', 'sine', 'triangle'],
      bed: 'wind',
      bass: [65.41,65.41,65.41,65.41, 65.41,65.41,77.78,73.42,
             51.91,51.91,51.91,51.91, 58.27,58.27,65.41,65.41,
             43.65,43.65,43.65,43.65, 51.91,51.91,49.00,49.00,
             49.00,49.00,58.27,58.27, 65.41,65.41,49.00,65.41],
      chords: {
        0:  [130.81, 155.56, 196.00, 261.63],
        8:  [103.83, 155.56, 207.65, 261.63],
        16: [87.31, 130.81, 174.61, 207.65],
        24: [98.00, 146.83, 196.00, 246.94]
      },
      melody: [261.63,0,311.13,392.00, 415.30,392.00,311.13,261.63,
               246.94,261.63,311.13,0, 349.23,311.13,261.63,277.18,
               196.00,207.65,261.63,349.23, 311.13,261.63,246.94,196.00,
               196.00,246.94,293.66,392.00, 493.88,392.00,261.63,0],
      drumEvery: 8, tomEvery: null, taikoGain: 0.20, bassGain: 0.13, bassDur: 0.44,
      padGain: 0.05, arpGain: 0.08, extras: 'droplets'
    },
    forge: {
      drone: [41.20, 61.74, 82.41], droneGains: [0.13, 0.07, 0.06], droneTypes: ['sine', 'sawtooth', 'square'],
      bed: 'furnace',
      bass: [82.41,82.41,82.41,82.41, 82.41,82.41,98.00,87.31,
             65.41,65.41,65.41,65.41, 73.42,73.42,82.41,82.41,
             55.00,55.00,55.00,55.00, 65.41,65.41,61.74,61.74,
             61.74,61.74,65.41,73.42, 82.41,82.41,61.74,82.41],
      chords: {
        0:  [164.81, 207.65, 246.94, 329.63],
        8:  [130.81, 164.81, 196.00, 261.63],
        16: [174.61, 220.00, 261.63, 349.23],
        24: [123.47, 155.56, 185.00, 220.00]
      },
      melody: [329.63,0,415.30,493.88, 523.25,493.88,415.30,329.63,
               293.66,329.63,415.30,0, 440.00,415.30,329.63,311.13,
               246.94,293.66,329.63,440.00, 415.30,329.63,293.66,246.94,
               246.94,311.13,369.99,493.88, 659.26,493.88,329.63,0],
      drumEvery: 4, tomEvery: 4, taikoGain: 0.27, bassGain: 0.17, bassDur: 0.30,
      padGain: 0.055, arpGain: 0.10, extras: 'anvil'
    },
    throne_room: {
      drone: [36.71, 55.00, 73.42, 110.00], droneGains: [0.13, 0.06, 0.06, 0.04],
      droneTypes: ['sine', 'sawtooth', 'sawtooth', 'triangle'],
      bed: 'brass',
      bass: [73.42,73.42,73.42,73.42, 73.42,73.42,87.31,82.41,
             58.27,58.27,58.27,58.27, 65.41,65.41,69.30,73.42,
             49.00,49.00,49.00,49.00, 58.27,58.27,55.00,55.00,
             55.00,55.00,65.41,69.30, 73.42,73.42,65.41,73.42],
      chords: {
        0:  [146.83, 174.61, 220.00, 293.66],
        8:  [98.00, 146.83, 196.00, 233.08],
        16: [116.54, 146.83, 174.61, 233.08],
        24: [110.00, 138.59, 164.81, 220.00]
      },
      melody: [293.66,0,349.23,440.00, 523.25,440.00,349.23,293.66,
               261.63,293.66,349.23,0, 392.00,349.23,293.66,329.63,
               220.00,261.63,293.66,392.00, 349.23,293.66,261.63,220.00,
               220.00,277.18,349.23,440.00, 587.33,440.00,293.66,0],
      drumEvery: 8, tomEvery: 4, taikoGain: 0.28, bassGain: 0.17, bassDur: 0.42,
      padGain: 0.075, arpGain: 0.10, extras: null
    }
  };

  // ============================================================================
  // 1. CONTINUOUS DARK-FANTASY AMBIENT SOUNDTRACK ENGINE
  // ============================================================================
  startAmbient() {
    this.init();
    this.resume();
    if (!this.initialized || !this.ctx) return;

    this.stopAmbient();
    this.musicPlaying = true;
    this.musicStep = 0;

    this._startAmbientBed();

    // 32-Step Polyphonic Sequencer (~130 BPM feel -> 230ms per step)
    const stepMs = 230;
    this.musicTimer = setInterval(() => {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      this.tickMusicSequencer(this.musicStep);
      this.musicStep = (this.musicStep + 1) % 32;
    }, stepMs);
  }

  _startAmbientBed() {
    if (!this.ctx) return;
    this._stopAmbientBed();
    const pal = this._biomePalettes[this.biome] || this._biomePalettes.crypt;

    // Continuous biome drone (organ pedal stack)
    pal.drone.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = pal.droneTypes[idx] || 'sawtooth';
      osc.frequency.value = f;
      osc.detune.value = (idx - 1) * 6;

      filter.type = 'lowpass';
      filter.frequency.value = 180;

      gain.gain.value = pal.droneGains[idx] || 0.05;

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicGain);
      osc.start();
      this.ambientNodes.push({ stop: () => { try { osc.stop(); } catch (_) {} }, nodes: [osc, filter, gain] });
    });

    // Continuous biome noise bed (cavern wind / forge furnace roar / throne brass air)
    if (pal.bed === 'wind' || pal.bed === 'furnace') {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      if (pal.bed === 'wind') {
        filter.type = 'bandpass'; filter.frequency.value = 420; filter.Q.value = 0.7;
        gain.gain.value = 0.035;
        lfo.frequency.value = 0.07; lfoGain.gain.value = 0.02;
      } else {
        filter.type = 'lowpass'; filter.frequency.value = 130; filter.Q.value = 0.5;
        gain.gain.value = 0.085;
        lfo.frequency.value = 0.11; lfoGain.gain.value = 0.03;
      }
      lfo.type = 'sine';
      lfo.connect(lfoGain); lfoGain.connect(gain.gain);
      src.connect(filter); filter.connect(gain); gain.connect(this.musicGain);
      src.start(); lfo.start();
      this.ambientNodes.push({ stop: () => { try { src.stop(); lfo.stop(); } catch (_) {} }, nodes: [src, filter, gain, lfo, lfoGain] });
    } else if (pal.bed === 'brass') {
      // Low sustained brass fifth under the throne room
      [73.42, 110.00, 146.83].forEach((f) => {
        const osc = this.ctx.createOscillator();
        const filter = this.ctx.createBiquadFilter();
        const gain = this.ctx.createGain();
        osc.type = 'sawtooth'; osc.frequency.value = f;
        filter.type = 'lowpass'; filter.frequency.value = 520;
        gain.gain.value = 0.035;
        osc.connect(filter); filter.connect(gain); gain.connect(this.musicGain);
        osc.start();
        this.ambientNodes.push({ stop: () => { try { osc.stop(); } catch (_) {} }, nodes: [osc, filter, gain] });
      });
    }
  }

  _stopAmbientBed() {
    this.ambientNodes.forEach(entry => {
      try { entry.stop(); } catch (_) {}
      (entry.nodes || []).forEach(n => { try { n.disconnect(); } catch (_) {} });
    });
    this.ambientNodes = [];
  }

  tickMusicSequencer(step) {
    const now = this.ctx.currentTime;
    const isBoss = this.musicMode === 'boss';
    // [Step 3] Combat layer: dungeon combat is boss-lite — denser bass,
    // extra toms, louder everything — but below boss intensity. Lobby and
    // boss modes are untouched (boss is already the max layer).
    const inCombat = !isBoss && this._combatIntensity && this.musicMode === 'dungeon';
    const pal = this._biomePalettes[this.biome] || this._biomePalettes.crypt;
    const s = step % 32;
    const intensity = isBoss ? 1.25 : (inCombat ? 1.15 : 1.0);

    // 1. Cello / Contrabass Driving Ostinato
    if (s % 2 === 0 || isBoss || inCombat) {
      this.playCelloNote(pal.bass[s], now, isBoss ? 0.20 : pal.bassDur, (isBoss ? 0.22 : pal.bassGain) * intensity);
    }

    // 2. Gothic Pipe Organ & Choir Pad Chords (every 8 steps)
    if (s % 8 === 0) {
      const chord = pal.chords[s] || pal.chords[0];
      chord.forEach(freq => this.playChoirPadNote(freq, now, 1.75, pal.padGain * intensity));
    }

    // 3. Celestial Lute / Harp Arpeggio Melody
    const melFreq = pal.melody[s];
    if (melFreq > 0) {
      this.playPluckedHarpNote(melFreq, now, 0.55, pal.arpGain * intensity);
    }

    // 4. Cinematic War-Drums & Taiko Percussion
    if (s % pal.drumEvery === 0) {
      this.playTaikoDrum(now, pal.taikoGain * (isBoss ? 1.2 : 1));
    } else if (pal.tomEvery && s % pal.tomEvery === pal.tomEvery / 2 && (this.musicMode === 'dungeon' || isBoss)) {
      this.playWarTom(now, 115, 0.14);
    }
    if (isBoss && s % 2 === 1) {
      this.playWarTom(now, 90, 0.12);
    }
    // [Step 3] Combat layer: off-beat toms while fighting (below boss density).
    if (inCombat && s % 2 === 1) {
      this.playWarTom(now, 100, 0.09);
    }

    // 5. Biome signature extras (cavern drips / forge anvil ticks)
    if (pal.extras === 'droplets' && (s === 6 || s === 22)) {
      this.playMusicPartial(2500 + Math.random() * 900, 0.55, 0.04);
    } else if (pal.extras === 'anvil' && s % 2 === 1) {
      this.playMusicPartial(1568, 0.10, 0.045);
      this.playMusicPartial(2093, 0.08, 0.028);
    }
  }

  // Music-bus one-shot partial (for sequencer extras)
  playMusicPartial(freq, duration, peakGain) {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * 0.94), now + duration);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.musicGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playCelloNote(freq, time, dur, gainVal) {
    const osc = this.ctx.createOscillator();
    const sub = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq * 0.5, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq * 3.8, time);
    filter.frequency.exponentialRampToValueAtTime(freq * 1.4, time + dur);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainVal, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);

    osc.start(time);
    sub.start(time);
    osc.stop(time + dur + 0.02);
    sub.stop(time + dur + 0.02);
  }

  playChoirPadNote(freq, time, dur, gainVal) {
    [-5, 5].forEach(detune => {
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.setValueAtTime(detune, time);

      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(freq * 2.0, time);
      filter.Q.value = 1.8;

      gain.gain.setValueAtTime(0.001, time);
      gain.gain.linearRampToValueAtTime(gainVal, time + 0.28);
      gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.musicGain);

      osc.start(time);
      osc.stop(time + dur + 0.05);
    });
  }

  playPluckedHarpNote(freq, time, dur, gainVal) {
    const osc = this.ctx.createOscillator();
    const overtone = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2.0, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2800, time);
    filter.frequency.exponentialRampToValueAtTime(450, time + dur);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(gainVal, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    overtone.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);

    osc.start(time);
    overtone.start(time);
    osc.stop(time + dur + 0.02);
    overtone.stop(time + dur + 0.02);
  }

  playTaikoDrum(time, gainVal = 0.25) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118, time);
    osc.frequency.exponentialRampToValueAtTime(38, time + 0.28);

    gain.gain.setValueAtTime(gainVal, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.34);

    osc.connect(gain);
    gain.connect(this.musicGain);
    osc.start(time);
    osc.stop(time + 0.35);
  }

  playWarTom(time, startFreq = 130, gainVal = 0.14) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(startFreq, time);
    osc.frequency.exponentialRampToValueAtTime(52, time + 0.16);

    gain.gain.setValueAtTime(gainVal, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);

    osc.connect(gain);
    gain.connect(this.musicGain);
    osc.start(time);
    osc.stop(time + 0.19);
  }

  stopAmbient() {
    this.musicPlaying = false;
    if (this.musicTimer) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
    this._stopAmbientBed();
  }

  // ============================================================================
  // 2. OBJECT-MATCHED PHYSICAL-MODELING SOUND EFFECTS
  // ============================================================================

  // Per-call SFX bus (distance-attenuated when options carry a distance).
  _sfxBus() {
    return this._bus || this.sfxGain;
  }

  // Distance attenuation curve: 1 at the listener, 0 at maxDistance.
  _attenuation(distance, maxDistance = 40) {
    if (!(distance > 0)) return 1;
    if (distance >= maxDistance) return 0;
    const t = 1 - distance / maxDistance;
    return Math.pow(t, 1.5);
  }

  // Positional world sound: volume falls off with distance from the listener.
  // (sx, sz) = sound source world pos, (lx, lz) = listener world pos.
  playPositional(type, sx, sz, lx, lz, maxDistance = 40, extraOptions = {}) {
    const d = Math.hypot((sx || 0) - (lx || 0), (sz || 0) - (lz || 0));
    this.playSFX(type, { ...extraOptions, distance: d, maxDistance });
  }

  playSFX(type, options = {}) {
    this.init();
    this.resume();
    if (!this.initialized || this.muted || !this.ctx) return;

    // Distance attenuation: sounds far from the listener get quieter AND
    // duller (air absorbs highs), and sounds beyond maxDistance are
    // skipped entirely. [Step 3] The low-pass is new - before this, only
    // the gain fell off, so a distant explosion still sounded close.
    this._bus = this.sfxGain;
    let attenuationBus = null;
    let attenuationFilter = null;
    if (options && typeof options.distance === 'number') {
      const maxD = options.maxDistance || 40;
      const scalar = this._attenuation(options.distance, maxD);
      if (scalar <= 0.001) { this._bus = null; return; }
      attenuationBus = this.ctx.createGain();
      attenuationBus.gain.value = scalar;
      attenuationFilter = this.ctx.createBiquadFilter();
      attenuationFilter.type = 'lowpass';
      // 16 kHz up close, ~500 Hz at max range (exponential air-absorption curve).
      attenuationFilter.frequency.value = this._distanceFilterFreq(options.distance, maxD);
      this._lastDistanceFilterFreq = attenuationFilter.frequency.value;
      this.debugStats.positionalPlayed++;
      attenuationBus.connect(attenuationFilter);
      attenuationFilter.connect(this.sfxGain);
      this._bus = attenuationBus;
    }

    // [Step 3] Combat SFX marks combat activity: the dungeon sequencer
    // raises its combat layer, which decays after 6 s of quiet.
    const COMBAT_SFX = ['attack', 'hit', 'hurt', 'kill', 'spell', 'explosion', 'fireball', 'frost', 'bone', 'jump_slam'];
    if (COMBAT_SFX.indexOf(type) !== -1) {
      this._lastCombatAt = this._now();
      if (this.musicMode === 'dungeon') this._combatIntensity = true;
    }

    const now = this.ctx.currentTime;
    const classKey = options.classKey || window.game?.selectedClass || 'juggernaut';

    switch (type) {
      case 'attack':
        this.playWeaponAttackSFX(classKey, now);
        break;
      case 'jump':
        this.playJumpSFX(now);
        break;
      case 'jump_slam':
        this.playJumpSlamSFX(now);
        break;
      case 'dash':
        this.playDashWhooshSFX(now);
        break;
      case 'footstep':
        this.playFootstepSFX();
        break;
      case 'hit':
        this.playMeatArmorHitSFX(now);
        break;
      case 'kill':
        this.playEnemyVanquishedSFX(now);
        break;
      case 'hurt':
        this.playHeroArmorImpactSFX(now);
        break;
      case 'heal':
        this.playHolyElixirChimeSFX(now);
        break;
      case 'loot':
      case 'gold':
        this.playGoldCoinsClinkSFX(now);
        break;
      case 'chest':
      case 'powerup':
        this.playTreasureChestOpenSFX(now);
        break;
      case 'forge':
        this.playBlacksmithAnvilSFX(now);
        break;
      case 'levelup':
        this.playHeroicFanfareSFX(now);
        break;
      case 'explosion':
      case 'fireball':
        this.playFireballDetonationSFX(now);
        break;
      case 'frost':
      case 'ice':
        this.playCrystallineIceShatterSFX(now);
        break;
      case 'bone':
        this.playBoneSpikesEruptSFX(now);
        break;
      case 'spell':
        this.playClassSpellCastSFX(classKey, now);
        break;
      case 'war_horn':
        this.playBrazenWarHornSFX(now);
        break;
      case 'boss_stinger':
        this.playBossStinger();
        break;
      case 'ui_click':
        this.playStoneRuneClickSFX(now);
        break;
      case 'ui_select':
        this.playMetallicSheathSelectSFX(now);
        break;
      case 'ui_deny':
        this.playDenyThudSFX(now);
        break;
      default:
        this.playStoneRuneClickSFX(now);
        break;
    }

    // All recipe nodes connected synchronously above; release the per-call bus
    // so a later direct recipe call can't inherit stale attenuation.
    this._bus = null;
    if (attenuationBus) {
      setTimeout(() => {
        try { attenuationBus.disconnect(); } catch (_) {}
        try { if (attenuationFilter) attenuationFilter.disconnect(); } catch (_) {}
      }, 3000);
    }
  }

  // [Step 3] Distance low-pass curve: 16 kHz at the listener, ~500 Hz at
  // maxDistance. Kept as a method so headless probes can verify the curve
  // without audio output.
  _distanceFilterFreq(distance, maxDistance = 40) {
    const t = Math.min(1, Math.max(0, (distance || 0) / maxDistance));
    return 16000 * Math.pow(500 / 16000, t);
  }

  // Boss stinger: sub drop + dissonant brass cluster swell + war drums + dark choir.
  playBossStinger() {
    this.init();
    this.resume();
    if (!this.initialized || this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const bus = this._sfxBus();

    // Seismic sub drop
    this.playPartial(95, 27, now, 1.15, 'sine', 0.50);

    // Dissonant low-brass cluster swell (D2 + Eb2 + A2 + Bb2)
    [73.42, 77.78, 110.00, 116.54].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f * 0.94, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.5);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(240, now);
      filter.frequency.exponentialRampToValueAtTime(1200, now + 0.9);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(idx < 2 ? 0.20 : 0.14, now + 0.35);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 2.1);
      osc.connect(filter); filter.connect(gain); gain.connect(bus);
      osc.start(now); osc.stop(now + 2.15);
    });

    // War-drum hits
    this.playTaikoDrum(now, 0.30);
    this.playTaikoDrum(now + 0.30, 0.34);
    this.playWarTom(now + 0.15, 100, 0.16);

    // Dark choir swell (minor second rub)
    [146.83, 155.56, 220.00].forEach(f => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.10, now + 0.5);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
      osc.connect(gain); gain.connect(bus);
      osc.start(now); osc.stop(now + 2.05);
    });
  }

  // Helper: Filtered Noise Burst (for wind whooshes, fire roar, blade slices, shatter debris)
  playFilteredNoise(time, duration, filterType, startFreq, endFreq, Q, peakGain) {
    if (!this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(startFreq, time);
    if (endFreq && endFreq !== startFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), time + duration);
    }
    filter.Q.value = Q || 1.5;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + Math.min(0.02, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this._sfxBus());

    src.start(time);
    src.stop(time + duration + 0.02);
  }

  // Helper: Metallic / Bell / String Partial
  playPartial(freq, endFreq, time, duration, type = 'sine', peakGain = 0.2) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), time + duration);
    }
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    osc.connect(gain);
    gain.connect(this._sfxBus());
    osc.start(time);
    osc.stop(time + duration + 0.01);
  }

  // 1. WEAPON-MATCHED BASIC ATTACK SOUNDS
  playWeaponAttackSFX(classKey, now) {
    if (classKey === 'juggernaut') {
      // Colossal Warhammer: Deep heavy air-whoosh + low iron maul thud + metallic anvil overtone
      this.playFilteredNoise(now, 0.26, 'bandpass', 240, 65, 1.8, 0.45);
      this.playPartial(135, 42, now + 0.04, 0.24, 'triangle', 0.38);
      this.playPartial(420, 390, now + 0.05, 0.18, 'sine', 0.14);
    } else if (classKey === 'rogue') {
      // Dual Plasma Kris Daggers: Twin ultra-fast razor steel slices ("shhhk-zing!")
      this.playFilteredNoise(now, 0.11, 'highpass', 1800, 4200, 2.5, 0.32);
      this.playPartial(1950, 880, now, 0.09, 'sawtooth', 0.12);
      this.playFilteredNoise(now + 0.08, 0.12, 'highpass', 2200, 4800, 2.5, 0.34);
      this.playPartial(2350, 1050, now + 0.08, 0.10, 'sawtooth', 0.14);
    } else if (classKey === 'ranger') {
      // Recurve Starlight Greatbow: Plucked taut bowstring twang + high-speed arrow fletching whistle
      this.playPartial(165, 92, now, 0.18, 'sawtooth', 0.25);
      this.playFilteredNoise(now + 0.02, 0.18, 'bandpass', 2800, 1100, 4.0, 0.32);
    } else if (classKey === 'mage') {
      // Dragon-Skull Ignis Fire Staff: Whooshing flame burst + crackling ember discharge
      this.playFilteredNoise(now, 0.25, 'bandpass', 580, 180, 1.4, 0.40);
      this.playPartial(320, 140, now, 0.22, 'sawtooth', 0.18);
    } else if (classKey === 'cleric') {
      // Solar Sunburst Scepter: Radiant golden bell chime + warm light whoosh
      this.playFilteredNoise(now, 0.18, 'bandpass', 900, 1800, 2.0, 0.22);
      this.playPartial(880, 880, now, 0.28, 'sine', 0.18);
      this.playPartial(1318.5, 1318.5, now + 0.02, 0.32, 'sine', 0.14);
    } else {
      // Dreadweaver 6-Foot Bone Scythe: Sweeping curved reaper blade slice + spectral air tear
      this.playFilteredNoise(now, 0.24, 'bandpass', 1400, 280, 2.8, 0.38);
      this.playPartial(620, 210, now, 0.22, 'sawtooth', 0.16);
    }
  }

  // 2. CLASS SPELL & ELEMENTAL ABILITY SOUNDS
  playClassSpellCastSFX(classKey, now) {
    if (classKey === 'mage') {
      this.playFireballDetonationSFX(now);
    } else if (classKey === 'cleric') {
      this.playHolyElixirChimeSFX(now);
    } else if (classKey === 'necromancer') {
      this.playBoneSpikesEruptSFX(now);
    } else if (classKey === 'juggernaut') {
      this.playBlacksmithAnvilSFX(now);
    } else if (classKey === 'ranger') {
      this.playWeaponAttackSFX('ranger', now);
      this.playWeaponAttackSFX('ranger', now + 0.06);
      this.playWeaponAttackSFX('ranger', now + 0.12);
    } else {
      this.playDashWhooshSFX(now);
    }
  }

  // 3. JUMP, SLAM & DASH TRAVERSAL SOUNDS
  playJumpSFX(now) {
    // Boot push-off stone thud + upward cloth/air whoosh
    this.playPartial(95, 48, now, 0.09, 'sine', 0.30);
    this.playFilteredNoise(now + 0.02, 0.18, 'bandpass', 350, 1100, 1.8, 0.26);
  }

  playJumpSlamSFX(now) {
    // Heavy stone ground impact + shockwave rumble
    this.playPartial(110, 32, now, 0.32, 'triangle', 0.45);
    this.playFilteredNoise(now, 0.28, 'lowpass', 480, 90, 1.2, 0.42);
  }

  playDashWhooshSFX(now) {
    // High-velocity wind rush + phase blink
    this.playFilteredNoise(now, 0.22, 'bandpass', 2400, 260, 2.2, 0.38);
    this.playPartial(540, 180, now, 0.18, 'sine', 0.20);
  }

  // [Step 3] FOOTSTEPS — synthesized stone boot-fall. No surface system
  // exists in the dungeon (no floor-material data anywhere in client/ or
  // server/), so there is one stone recipe: low boot thud + short low-pass
  // grit burst + faint scuff, with per-step pitch/volume randomization and
  // alternating left/right stereo sway. The forge biome adds a faint iron
  // ring (stone + metal floor). Routes through the SFX bus, so the SFX
  // slider and mute toggle govern it; silent when idle because the
  // movement watcher only calls it while group.userData.isMoving is true.
  // Cadence comes from real distance travelled (~2.0 world units/step),
  // not a timer, so walk speed changes (class speeds 4.5-5.8 u/s, oath /
  // overdrive multipliers) change the step rate naturally.
  playFootstepSFX() {
    if (!this.initialized || this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    this._leftFoot = !this._leftFoot;
    const pitch = 0.90 + Math.random() * 0.20; // +/-10% per step
    const vol = 0.85 + Math.random() * 0.30;   // +/-15% per step

    // Alternate feet across the stereo field, quietly.
    let panner = null;
    if (typeof this.ctx.createStereoPanner === 'function') {
      panner = this.ctx.createStereoPanner();
      panner.pan.value = this._leftFoot ? -0.14 : 0.14;
      panner.connect(this.sfxGain);
      this._bus = panner;
    }
    try {
      // Boot thud on cold stone
      this.playPartial(95 * pitch, 42, now, 0.09, 'sine', 0.20 * vol);
      // Short grit burst as the sole scrapes stone
      this.playFilteredNoise(now, 0.08, 'lowpass', 320 * pitch, 120, 1.0, 0.22 * vol);
      // Faint high scuff transient
      this.playFilteredNoise(now, 0.03, 'bandpass', 1700 * pitch, 1700 * pitch, 1.5, 0.05 * vol);
      // Forge floors ring faintly of iron
      if (this.biome === 'forge') {
        this.playPartial(1240 * pitch, 1180, now, 0.06, 'sine', 0.045 * vol);
      }
    } finally {
      this._bus = null;
      if (panner) {
        setTimeout(() => { try { panner.disconnect(); } catch (_) {} }, 500);
      }
    }
    this.debugStats.footsteps++;
  }

  // 4. MEAT / BONE / ARMOR IMPACT & KILL SOUNDS
  playMeatArmorHitSFX(now) {
    // Visceral weapon-on-armor/flesh impact crunch (NO sine beep!)
    this.playPartial(145, 44, now, 0.12, 'triangle', 0.36);
    this.playFilteredNoise(now, 0.10, 'bandpass', 1100, 380, 1.6, 0.35);
  }

  playEnemyVanquishedSFX(now) {
    // Bone/Armor collapse + low sub-drop + dark soul release
    this.playPartial(160, 35, now, 0.35, 'sawtooth', 0.34);
    this.playFilteredNoise(now, 0.32, 'bandpass', 950, 180, 1.8, 0.36);
    this.playPartial(587.33, 293.66, now + 0.06, 0.35, 'triangle', 0.16);
  }

  playHeroArmorImpactSFX(now) {
    // Heavy metallic plate crunch + low grunt thud
    this.playPartial(120, 40, now, 0.20, 'sawtooth', 0.35);
    this.playFilteredNoise(now, 0.16, 'bandpass', 800, 250, 2.0, 0.32);
  }

  // 5. GOLD COINS, TREASURE CHESTS, ELIXIRS & FORGE ANVIL
  playGoldCoinsClinkSFX(now) {
    // 4 staggered real silver/gold coin resonant frequencies clinking on stone
    const coinFreqs = [2637, 3136, 3520, 3951];
    coinFreqs.forEach((freq, idx) => {
      const t = now + idx * 0.048;
      this.playPartial(freq, freq * 0.995, t, 0.16, 'sine', 0.18);
      this.playPartial(freq * 1.414, freq * 1.41, t, 0.09, 'sine', 0.08);
    });
  }

  playTreasureChestOpenSFX(now) {
    // Heavy wooden/iron lid creak + cascading gold coins + triumphant D-Major brass chord
    this.playPartial(110, 165, now, 0.22, 'sawtooth', 0.20);
    this.playGoldCoinsClinkSFX(now + 0.12);
    [293.66, 369.99, 440.00, 587.33].forEach((f, idx) => {
      this.playPartial(f, f, now + 0.15 + idx * 0.04, 0.55, 'triangle', 0.15);
    });
  }

  playHolyElixirChimeSFX(now) {
    // Glass potion cork pop + ascending celestial harp shimmer
    this.playPartial(420, 980, now, 0.06, 'sine', 0.22);
    const notes = [587.33, 739.99, 880.00, 1174.66, 1479.98];
    notes.forEach((f, idx) => {
      this.playPartial(f, f, now + 0.04 + idx * 0.05, 0.42, 'sine', 0.15);
    });
  }

  playBlacksmithAnvilSFX(now) {
    // Ringing steel hammer on iron anvil + hot steam quench hiss
    this.playPartial(1046.5, 1040, now, 0.38, 'sine', 0.26);
    this.playPartial(1661.2, 1650, now, 0.24, 'triangle', 0.18);
    this.playFilteredNoise(now + 0.08, 0.35, 'highpass', 2500, 4500, 1.2, 0.22);
  }

  // 6. ELEMENTAL DETONATIONS (FIREBALL, ICE SHATTER, BONE SPIKES, WAR HORN)
  playFireballDetonationSFX(now) {
    // Deep sub-bass concussion + roaring low-pass combustion flame
    this.playPartial(125, 26, now, 0.55, 'sine', 0.48);
    this.playFilteredNoise(now, 0.58, 'lowpass', 850, 110, 1.4, 0.46);
  }

  playCrystallineIceShatterSFX(now) {
    // Brittle high-frequency crystal glass pings + frost crack
    this.playFilteredNoise(now, 0.24, 'highpass', 2200, 5200, 3.0, 0.32);
    [2093, 2793, 3520, 4186].forEach((f, idx) => {
      this.playPartial(f, f * 0.96, now + idx * 0.03, 0.22, 'sine', 0.16);
    });
  }

  playBoneSpikesEruptSFX(now) {
    // Stone earth rupture + dry rattling bone xylophone transients
    this.playFilteredNoise(now, 0.22, 'lowpass', 520, 140, 1.5, 0.35);
    [480, 690, 920, 610].forEach((f, idx) => {
      this.playPartial(f, f * 0.85, now + idx * 0.035, 0.09, 'triangle', 0.24);
    });
  }

  playBrazenWarHornSFX(now) {
    // Rich Viking/Covenant Brass Horn Fifth (D3 + A3 + D4) with warm brass filter swell
    const bus = this._sfxBus();
    const freqs = [146.83, 220.00, 293.66];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f * 0.97, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.18);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(320, now);
      filter.frequency.exponentialRampToValueAtTime(1450, now + 0.45);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(idx === 0 ? 0.24 : 0.16, now + 0.22);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.65);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(bus);

      osc.start(now);
      osc.stop(now + 1.7);
    });
  }

  playHeroicFanfareSFX(now) {
    // Triumphant D-Major Royal Brass Fanfare (D4 -> F#4 -> A4 -> D5)
    const fanfare = [293.66, 369.99, 440.00, 587.33];
    fanfare.forEach((f, idx) => {
      const t = now + idx * 0.11;
      this.playPartial(f, f, t, 0.55, 'sawtooth', 0.18);
      this.playPartial(f * 0.5, f * 0.5, t, 0.55, 'triangle', 0.16);
    });
  }

  playStoneRuneClickSFX(now) {
    // Crisp tactile gothic stone-tablet click
    this.playPartial(380, 140, now, 0.045, 'triangle', 0.18);
  }

  playMetallicSheathSelectSFX(now) {
    // Crisp sword-in-scabbard steel ring
    this.playFilteredNoise(now, 0.09, 'highpass', 2400, 4800, 3.0, 0.18);
    this.playPartial(1174.66, 1760, now, 0.14, 'sine', 0.15);
  }

  playDenyThudSFX(now) {
    // Low muted double-thud: locked / denied
    this.playPartial(160, 70, now, 0.09, 'sine', 0.22);
    this.playPartial(140, 60, now + 0.11, 0.12, 'sine', 0.20);
  }

  destroy() {
    this.stopAmbient();
    if (this._movementTimer) {
      clearInterval(this._movementTimer);
      this._movementTimer = null;
    }
    if (this._visibilityHandler && typeof document !== 'undefined' && document.removeEventListener) {
      try { document.removeEventListener('visibilitychange', this._visibilityHandler); } catch (_) {}
      this._visibilityHandler = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.initialized = false;
    }
  }
}
