// QualityOfLife.js - Quality of Life Features for AAA Experience

export class QualityOfLife {
  constructor(gameApp) {
    this.game = gameApp;
    this.features = {
      autoPickup: false,
      showDamageNumbers: true,
      showPathMarkers: false,
      reducedMotion: false,
      highContrast: false,
      // [Step 5] Previously dead settings-panel checkboxes / missing options.
      largeBars: false, // Larger Health Bars — enlarges HUD + overhead bars
      showEnemyHealth: true, // Show Enemy Health — overhead mob HP bars
      colorblind: 'off', // off | deuteranopia | protanopia | tritanopia
      textScale: 1, // 1 | 1.25 | 1.5 — HUD text scaling
    };
    this.listeners = {
      onFeatureToggle: []
    };
  }

  // Toggle auto-pickup (collect nearby loot automatically)
  toggleAutoPickup() {
    this.features.autoPickup = !this.features.autoPickup;
    this.saveSettings();
    this.notifyListeners('onFeatureToggle', { feature: 'autoPickup', value: this.features.autoPickup });
    return this.features.autoPickup;
  }

  // Toggle damage numbers visibility
  toggleDamageNumbers() {
    this.features.showDamageNumbers = !this.features.showDamageNumbers;
    this.saveSettings();
    this.notifyListeners('onFeatureToggle', { feature: 'showDamageNumbers', value: this.features.showDamageNumbers });
    return this.features.showDamageNumbers;
  }

  // Toggle path markers (show waypoint to objective)
  togglePathMarkers() {
    this.features.showPathMarkers = !this.features.showPathMarkers;
    this.saveSettings();
    this.notifyListeners('onFeatureToggle', { feature: 'showPathMarkers', value: this.features.showPathMarkers });
    return this.features.showPathMarkers;
  }

  // Toggle reduced motion (minimize camera shake, animations)
  toggleReducedMotion() {
    this.features.reducedMotion = !this.features.reducedMotion;
    this.saveSettings();
    // Phase 3 game feel: hard-disable trauma shake + hit-stop on the renderer.
    if (this.game.renderer && typeof this.game.renderer.setReducedMotion === 'function') {
      this.game.renderer.setReducedMotion(this.features.reducedMotion);
    }
    this.notifyListeners('onFeatureToggle', { feature: 'reducedMotion', value: this.features.reducedMotion });
    return this.features.reducedMotion;
  }

  // Toggle high contrast mode
  toggleHighContrast() {
    this.features.highContrast = !this.features.highContrast;
    this.saveSettings();
    this.applyHighContrast();
    this.notifyListeners('onFeatureToggle', { feature: 'highContrast', value: this.features.highContrast });
    return this.features.highContrast;
  }

  // Apply high contrast visual changes
  applyHighContrast() {
    const body = document.body;
    if (this.features.highContrast) {
      body.style.filter = 'contrast(1.3) saturate(1.2)';
    } else {
      body.style.filter = 'none';
    }
  }

  // ---- [Step 5] Large health bars -------------------------------------
  // HUD: overrides the Step 4 readability heights (HP 24px / mana 18px /
  // boss 20px) with 36px / 27px / 28px. The injected <style> is appended
  // AFTER hud.js's readability style, so equal-specificity !important rules
  // win by document order. Overhead 3D bars scale via EntityManager.
  toggleLargeBars() {
    return this.setLargeBars(!this.features.largeBars);
  }

  // Checkbox-safe setter (the panel calls this with the checkbox state).
  setLargeBars(v) {
    this.features.largeBars = !!v;
    this.saveSettings();
    this.applyLargeBars();
    this.notifyListeners('onFeatureToggle', { feature: 'largeBars', value: this.features.largeBars });
    return this.features.largeBars;
  }

  applyLargeBars() {
    if (typeof document === 'undefined') return;
    const on = !!this.features.largeBars;
    document.body.classList.toggle('dotc-large-bars', on);
    let style = document.getElementById('dotc-large-bars');
    if (on) {
      if (!style) {
        style = document.createElement('style');
        style.id = 'dotc-large-bars';
        style.textContent = [
          '/* Step 5: larger health bars (HUD + boss) */',
          '#game-hud .hp-track{height:36px!important}',
          '#game-hud .mana-track{height:27px!important}',
          '#game-hud .boss-hp-track{height:28px!important}',
          '#game-hud .portrait-hp-track{height:12px!important}',
        ].join('\n');
        document.head.appendChild(style);
      }
    } else if (style) {
      style.remove();
    }
    if (this.game.entities && typeof this.game.entities.setLargeBars === 'function') {
      this.game.entities.setLargeBars(on);
    }
  }

  // ---- [Step 5] Enemy health bars --------------------------------------
  toggleEnemyHealth() {
    return this.setShowEnemyHealth(!this.features.showEnemyHealth);
  }

  // Checkbox-safe setter (the panel calls this with the checkbox state).
  setShowEnemyHealth(v) {
    this.features.showEnemyHealth = !!v;
    this.saveSettings();
    this.applyEnemyHealth();
    this.notifyListeners('onFeatureToggle', { feature: 'showEnemyHealth', value: this.features.showEnemyHealth });
    return this.features.showEnemyHealth;
  }

  applyEnemyHealth() {
    if (this.game.entities && typeof this.game.entities.setShowEnemyHealth === 'function') {
      this.game.entities.setShowEnemyHealth(!!this.features.showEnemyHealth);
    }
  }

  // ---- [Step 5] Colorblind mode ----------------------------------------
  // Palette shift (palettes in ui/theme.js COLORBLIND_PALETTES): the
  // red/green distinction in damage numbers (heal/poison) and overhead
  // enemy health bars (hostile red vs ally green) is re-mapped per mode.
  setColorblind(mode) {
    const valid = ['off', 'deuteranopia', 'protanopia', 'tritanopia'];
    this.features.colorblind = valid.includes(mode) ? mode : 'off';
    this.saveSettings();
    this.applyColorblind();
    this.notifyListeners('onFeatureToggle', { feature: 'colorblind', value: this.features.colorblind });
    return this.features.colorblind;
  }

  applyColorblind() {
    const mode = this.features.colorblind || 'off';
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('dotc-colorblind', mode !== 'off');
      document.body.dataset.colorblind = mode;
    }
    if (this.game.ui && this.game.ui.damageNumbers &&
        typeof this.game.ui.damageNumbers.setColorblind === 'function') {
      this.game.ui.damageNumbers.setColorblind(mode);
    }
    if (this.game.entities && typeof this.game.entities.setColorblindMode === 'function') {
      this.game.entities.setColorblindMode(mode);
    }
  }

  // ---- [Step 5] Text scaling -------------------------------------------
  // Scales HUD DOM text (base 14px floor from hud.js) by 100/125/150%.
  // Injected after hud.js's readability style so the calc() rules win.
  // Damage numbers scale via the damageNumbers module (canvas-drawn).
  setTextScale(scale) {
    const valid = [1, 1.25, 1.5];
    const v = Number(scale);
    this.features.textScale = valid.includes(v) ? v : 1;
    this.saveSettings();
    this.applyTextScale();
    this.notifyListeners('onFeatureToggle', { feature: 'textScale', value: this.features.textScale });
    return this.features.textScale;
  }

  applyTextScale() {
    const scale = Number(this.features.textScale) || 1;
    if (typeof document !== 'undefined') {
      document.documentElement.style.setProperty('--dotc-text-scale', String(scale));
      let style = document.getElementById('dotc-text-scale');
      if (scale !== 1) {
        const selectors = [
          '#game-hud .vitals-text', '#game-hud .boss-hp-text', '#game-hud .phase-tag',
          '#game-hud .portrait-name', '#game-hud .horn-label', '#game-hud #hero-status-pill',
          '#game-hud .kill-entry', '#game-hud #hud-quest-banner', '#game-hud #btn-min-quest',
          '#game-hud .event-toast', '#game-hud .buff-icon .buff-timer',
          '#game-hud #minimap-zone-label', '#game-hud .cam-controls button',
          '#game-hud #btn-generate-floor', '#game-hud #btn-min-right-stack',
          '#game-hud #proc-floor-title', '#game-hud #proc-biome-name',
          '#game-hud #proc-hex-anomaly', '#game-hud #proc-hex-desc', '#game-hud #proc-seed-val',
          '#game-hud #hud-relics-summary', '#game-hud #btn-min-party',
          '#game-hud .skill-label', '#game-hud .skill-cooldown-overlay',
          '#game-hud .tac-btn', '#game-hud #btn-min-tactical', '#game-hud .ping-btn',
          '#game-hud .secret-stamp', '#game-hud .card-blurb', '#game-hud .forge-btn',
          '#game-hud #secret-desc', '#game-hud .secret-reward', '#game-hud .secret-label',
          '#game-hud #gamepad-hud-badge', '#game-hud .boss-min-btn',
        ];
        if (!style) {
          style = document.createElement('style');
          style.id = 'dotc-text-scale';
          document.head.appendChild(style);
        }
        style.textContent = '/* Step 5: HUD text scaling ' + scale + 'x */\n' +
          selectors.map(s => `${s}{font-size:calc(14px * ${scale})!important}`).join('\n');
      } else if (style) {
        style.remove();
      }
    }
    if (this.game.ui && this.game.ui.damageNumbers &&
        typeof this.game.ui.damageNumbers.setTextScale === 'function') {
      this.game.ui.damageNumbers.setTextScale(scale);
    }
  }

  // Re-apply every visual feature (used after load + after boot, when the
  // entities/damageNumbers instances exist for sure).
  applyAll() {
    this.applyHighContrast();
    this.applyLargeBars();
    this.applyEnemyHealth();
    this.applyColorblind();
    this.applyTextScale();
  }

  // Get all settings
  getSettings() {
    return { ...this.features };
  }

  // Load settings from localStorage
  loadSettings() {
    try {
      const raw = localStorage.getItem('rpg_qol_settings');
      if (raw) {
        const settings = JSON.parse(raw);
        Object.assign(this.features, settings);
        // Guard persisted values (older saves / hand-edited storage).
        if (!['off', 'deuteranopia', 'protanopia', 'tritanopia'].includes(this.features.colorblind)) {
          this.features.colorblind = 'off';
        }
        if (![1, 1.25, 1.5].includes(Number(this.features.textScale))) {
          this.features.textScale = 1;
        }
        this.features.textScale = Number(this.features.textScale);
        this.features.largeBars = !!this.features.largeBars;
        if (typeof this.features.showEnemyHealth !== 'boolean') this.features.showEnemyHealth = true;
        this.applyAll();
      } else if (typeof window !== 'undefined' && window.matchMedia &&
                 window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Phase 3 (WCAG 2.1 AA): no saved choice yet — honor the OS signal.
        this.features.reducedMotion = true;
      }
    } catch (e) {
      console.warn('QualityOfLife: Failed to load settings:', e);
    }
  }

  // Save settings to localStorage
  saveSettings() {
    try {
      localStorage.setItem('rpg_qol_settings', JSON.stringify(this.features));
    } catch (e) {
      console.warn('QualityOfLife: Failed to save settings:', e);
    }
  }

  // Reset all settings to defaults
  resetSettings() {
    this.features = {
      autoPickup: false,
      showDamageNumbers: true,
      showPathMarkers: false,
      reducedMotion: false,
      highContrast: false,
      largeBars: false,
      showEnemyHealth: true,
      colorblind: 'off',
      textScale: 1
    };
    this.saveSettings();
    this.applyAll();
  }

  // Register event listener
  on(event, callback) {
    if (this.listeners[event]) {
      this.listeners[event].push(callback);
    }
  }

  // Remove event listener
  off(event, callback) {
    if (this.listeners[event]) {
      const idx = this.listeners[event].indexOf(callback);
      if (idx !== -1) {
        this.listeners[event].splice(idx, 1);
      }
    }
  }

  // Notify all listeners
  notifyListeners(event, data) {
    const callbacks = this.listeners[event];
    if (callbacks) {
      for (const callback of callbacks) {
        try {
          callback(data);
        } catch (error) {
          console.error('QualityOfLife: Listener error:', error);
        }
      }
    }
  }
}
