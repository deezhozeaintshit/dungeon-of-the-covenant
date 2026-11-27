// SettingsPanel.js - AAA Game Settings UI

export class SettingsPanel {
  constructor(gameApp) {
    this.game = gameApp;
    this.isOpen = false;
    this.currentTab = 'game';
  }

  // Create and append settings panel to DOM
  create() {
    const panel = document.createElement('div');
    panel.id = 'settings-panel';
    panel.className = 'settings-panel hidden';
    // Audio tab reads live values from the AudioManager (persisted across sessions).
    const _aud = this.game.audio;
    const _pct = (v, d) => (_aud && typeof v === 'number') ? Math.round(v * 100) : d;
    const _masterPct = _pct(_aud?.volume, 82);
    const _musicPct = _pct(_aud?.musicVolume, 58);
    const _sfxPct = _pct(_aud?.sfxVolume, 80);
    const _mutedAttr = _aud?.muted ? 'checked' : '';
    panel.innerHTML = `
      <div class="settings-overlay"></div>
      <div class="settings-content">
        <div class="settings-header">
          <h2>SETTINGS</h2>
          <button class="btn-close" id="btn-close-settings">✕</button>
        </div>
        <div class="settings-tabs">
          <button class="tab-btn active" data-tab="game">Gameplay</button>
          <button class="tab-btn" data-tab="audio">Audio</button>
          <button class="tab-btn" data-tab="video">Video</button>
          <button class="tab-btn" data-tab="controls">Controls</button>
          <button class="tab-btn" data-tab="accessibility">Accessibility</button>
        </div>
        <div class="settings-body">
          <!-- Gameplay Settings -->
          <div class="settings-tab active" id="tab-game">
            <div class="setting-row">
              <label>Auto-Pickup Loot</label>
              <input type="checkbox" id="setting-autopickup" ${this.game.qol?.features.autoPickup ? 'checked' : ''}>
            </div>
            <div class="setting-row">
              <label>Show Damage Numbers</label>
              <input type="checkbox" id="setting-damagenumbers" ${this.game.qol?.features.showDamageNumbers !== false ? 'checked' : ''}>
            </div>
            <div class="setting-row">
              <label>Show Path Markers</label>
              <input type="checkbox" id="setting-pathmarkers" ${this.game.qol?.features.showPathMarkers ? 'checked' : ''}>
            </div>
          </div>
          <!-- Audio Settings -->
          <div class="settings-tab" id="tab-audio">
            <div class="setting-row">
              <label for="setting-master-volume">Master Volume</label>
              <input type="range" id="setting-master-volume" min="0" max="100" value="${_masterPct}" aria-describedby="master-volume-value">
              <span id="master-volume-value" aria-live="polite">${_masterPct}%</span>
            </div>
            <div class="setting-row">
              <label for="setting-music-volume">Music Volume</label>
              <input type="range" id="setting-music-volume" min="0" max="100" value="${_musicPct}" aria-describedby="music-volume-value">
              <span id="music-volume-value" aria-live="polite">${_musicPct}%</span>
            </div>
            <div class="setting-row">
              <label for="setting-sfx-volume">SFX Volume</label>
              <input type="range" id="setting-sfx-volume" min="0" max="100" value="${_sfxPct}" aria-describedby="sfx-volume-value">
              <span id="sfx-volume-value" aria-live="polite">${_sfxPct}%</span>
            </div>
            <div class="setting-row">
              <label for="setting-mute">Mute All Audio</label>
              <input type="checkbox" id="setting-mute" ${_mutedAttr}>
            </div>
          </div>
          <!-- Video Settings -->
          <div class="settings-tab" id="tab-video">
            <div class="setting-row">
              <label>Bloom Intensity</label>
              <input type="range" id="setting-bloom" min="0" max="100" value="${Math.round((this.game.renderer?.userBloom ?? 0.8) * 100)}">
              <span id="bloom-value">${(this.game.renderer?.userBloom ?? 0.8).toFixed(1)}</span>
            </div>
            <div class="setting-row">
              <label>Effects Quality</label>
              <select id="setting-fxquality">
                <option value="auto">Auto (Recommended)</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="ultra">Ultra</option>
              </select>
            </div>
            <div class="setting-row">
              <label>Shadow Quality</label>
              <select id="setting-shadows">
                <option value="low">Low (512px)</option>
                <option value="medium">Medium (1024px)</option>
                <option value="high">High (2048px)</option>
              </select>
            </div>
            <div class="setting-row">
              <label>Particle Quality</label>
              <select id="setting-particles">
                <option value="low">Low</option>
                <option value="medium" selected>Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <div class="setting-row">
              <label>Reduced Motion</label>
              <input type="checkbox" id="setting-reducedmotion" ${this.game.qol?.features.reducedMotion ? 'checked' : ''}>
            </div>
          </div>
          <!-- Controls Settings -->
          <div class="settings-tab" id="tab-controls">
            <!-- [Phase4-WS5] Touch controls: Auto (detect) / On / Off -->
            <div class="setting-row">
              <label for="setting-touchcontrols">Touch Controls</label>
              <select id="setting-touchcontrols" aria-label="Touch controls mode">
                <option value="auto">Auto (detect device)</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </div>
            <!-- [Step 5] Live controls display: filled from
                 GameControls.getKeybinds() every time the panel opens, so it
                 shows the player's ACTUAL current bindings — not the static
                 text that used to claim Attack = Space (Space is Jump) and
                 Rotate Camera = Q / E (no such binding exists). -->
            <div id="settings-controls-list" aria-live="polite"></div>
            <div class="setting-row">
              <label>Touch layout</label>
              <span class="key-bind" id="settings-touch-layout">—</span>
            </div>
          </div>
          <!-- Accessibility Settings -->
          <div class="settings-tab" id="tab-accessibility">
            <div class="setting-row">
              <label>High Contrast Mode</label>
              <input type="checkbox" id="setting-highcontrast" ${this.game.qol?.features.highContrast ? 'checked' : ''}>
            </div>
            <div class="setting-row">
              <label>Larger Health Bars</label>
              <input type="checkbox" id="setting-largebars" ${this.game.qol?.features.largeBars ? 'checked' : ''}>
            </div>
            <div class="setting-row">
              <label>Show Enemy Health</label>
              <input type="checkbox" id="setting-enemyhealth" ${this.game.qol?.features.showEnemyHealth !== false ? 'checked' : ''}>
            </div>
            <!-- [Step 5] Colorblind mode + text scaling (were entirely missing). -->
            <div class="setting-row">
              <label for="setting-colorblind">Colorblind Mode</label>
              <select id="setting-colorblind" aria-label="Colorblind mode">
                <option value="off">Off</option>
                <option value="deuteranopia">Deuteranopia (red-green)</option>
                <option value="protanopia">Protanopia (red-blind)</option>
                <option value="tritanopia">Tritanopia (blue-yellow)</option>
              </select>
            </div>
            <div class="setting-row">
              <label for="setting-textscale">Text Size</label>
              <select id="setting-textscale" aria-label="Text size scaling">
                <option value="1">100% (default)</option>
                <option value="1.25">125%</option>
                <option value="1.5">150%</option>
              </select>
            </div>
          </div>
        </div>
        <div class="settings-footer">
          <button class="btn btn-secondary" id="btn-reset-settings">Reset to Defaults</button>
          <button class="btn btn-primary" id="btn-save-settings">Save & Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(panel);
    this.bindEvents();
  }

  // Bind all events
  bindEvents() {
    // Tab switching
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const tab = e.target.dataset.tab;
        this.switchTab(tab);
      });
    });

    // Close button
    document.getElementById('btn-close-settings')?.addEventListener('click', () => {
      this.close();
    });

    // Overlay click to close
    document.querySelector('.settings-overlay')?.addEventListener('click', () => {
      this.close();
    });

    // [Phase4-WS5] Touch controls preference: sync select with live manager state
    // and apply changes immediately (persisted to localStorage by the manager).
    const touchSel = document.getElementById('setting-touchcontrols');
    if (touchSel) {
      const cur = this.game.touchControls?.preference || 'auto';
      touchSel.value = cur;
      touchSel.addEventListener('change', (e) => {
        this.game.touchControls?.setPreference(e.target.value);
      });
    }

    // Save button
    document.getElementById('btn-save-settings')?.addEventListener('click', () => {
      this.saveSettings();
      this.close();
    });

    // Reset button
    document.getElementById('btn-reset-settings')?.addEventListener('click', () => {
      this.resetSettings();
    });

    // Volume sliders
    document.getElementById('setting-master-volume')?.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('master-volume-value').textContent = value + '%';
      if (this.game.audio) {
        this.game.audio.setVolume(value / 100);
      }
    });

    document.getElementById('setting-music-volume')?.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('music-volume-value').textContent = value + '%';
      if (this.game.audio) {
        this.game.audio.setMusicVolume(value / 100);
      }
    });

    document.getElementById('setting-sfx-volume')?.addEventListener('input', (e) => {
      const value = e.target.value;
      document.getElementById('sfx-volume-value').textContent = value + '%';
      if (this.game.audio) {
        this.game.audio.setSfxVolume(value / 100);
      }
    });

    // Mute toggle
    document.getElementById('setting-mute')?.addEventListener('change', (e) => {
      if (this.game.audio) {
        this.game.audio.setMuted(e.target.checked);
      }
    });

    // Bloom slider
    document.getElementById('setting-bloom')?.addEventListener('input', (e) => {
      const value = e.target.value / 100;
      document.getElementById('bloom-value').textContent = value.toFixed(1);
      if (this.game.renderer && typeof this.game.renderer.setBloomIntensity === 'function') {
        this.game.renderer.setBloomIntensity(value);
      }
    });

    // Effects quality: low / medium / high / ultra / auto — applies
    // immediately, no reload. Also syncs the shadow select (tier default)
    // and the particle budget (tier density multiplier).
    document.getElementById('setting-fxquality')?.addEventListener('change', (e) => {
      if (this.game.renderer && typeof this.game.renderer.setQuality === 'function') {
        this.game.renderer.setQuality(e.target.value);
        this._syncVideoControls();
      }
    });

    // Shadow quality: live-resizes the directional light's shadow map
    // (512 / 1024 / 2048). Previously dead UI — no listener existed.
    document.getElementById('setting-shadows')?.addEventListener('change', (e) => {
      if (this.game.renderer && typeof this.game.renderer.setShadowQuality === 'function') {
        this.game.renderer.setShadowQuality(e.target.value);
      }
    });

    // Particle quality: scales the pooled VFX spawn budgets
    document.getElementById('setting-particles')?.addEventListener('change', (e) => {
      if (this.game.feelFX && typeof this.game.feelFX.setParticleBudget === 'function') {
        this.game.feelFX.setParticleBudget(e.target.value);
      }
    });

    // Reduced motion
    document.getElementById('setting-reducedmotion')?.addEventListener('change', (e) => {
      if (this.game.qol) {
        this.game.qol.toggleReducedMotion();
      }
      // Keep the checkbox honest if qol is absent: drive the renderer directly.
      if (!this.game.qol && this.game.renderer && typeof this.game.renderer.setReducedMotion === 'function') {
        this.game.renderer.setReducedMotion(e.target.checked);
      }
    });

    // High contrast
    document.getElementById('setting-highcontrast')?.addEventListener('change', (e) => {
      if (this.game.qol) {
        this.game.qol.toggleHighContrast();
      }
    });

    // [Step 5] Larger health bars — was a dead checkbox (no listener).
    // Enlarges the HUD HP/mana/boss bars (36/27/28px) + overhead 3D bars.
    document.getElementById('setting-largebars')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.setLargeBars(e.target.checked);
    });

    // [Step 5] Show enemy health — was a dead checkbox (no listener).
    // Toggles every hostile overhead HP bar live.
    document.getElementById('setting-enemyhealth')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.setShowEnemyHealth(e.target.checked);
    });

    // [Step 5] Colorblind mode — new. Re-maps the red/green-dependent
    // damage-number + enemy-health-bar colors (see ui/theme.js palettes).
    document.getElementById('setting-colorblind')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.setColorblind(e.target.value);
    });

    // [Step 5] Text scaling — new. 100% / 125% / 150% HUD + damage numbers.
    document.getElementById('setting-textscale')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.setTextScale(Number(e.target.value));
    });

    // Quality of Life toggles
    document.getElementById('setting-autopickup')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.toggleAutoPickup();
    });
    document.getElementById('setting-damagenumbers')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.toggleDamageNumbers();
    });
    document.getElementById('setting-pathmarkers')?.addEventListener('change', (e) => {
      if (this.game.qol) this.game.qol.togglePathMarkers();
    });
  }

  // Switch tab
  switchTab(tabName) {
    this.currentTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.settings-tab').forEach(tab => {
      tab.classList.toggle('active', tab.id === `tab-${tabName}`);
    });
  }

  // Keep the Video tab honest: reflect the live renderer state every time
  // the panel opens (quality mode may have changed via auto-tune, and the
  // shadow select follows the tier default unless the user overrode it).
  _syncVideoControls() {
    const r = this.game.renderer;
    const fxSel = document.getElementById('setting-fxquality');
    if (fxSel && r) fxSel.value = r.qualityMode || 'auto';
    const shSel = document.getElementById('setting-shadows');
    if (shSel && r && typeof r.getShadowQuality === 'function') {
      const sq = r.getShadowQuality();
      shSel.value = sq === 'off' ? 'low' : sq; // select has no Off option
    }
    // Tier particle density -> feelFX budget (low 0.35 / medium 0.7 / high 1.0).
    // The Particle Quality select stays a live override afterwards.
    if (r && this.game.feelFX && typeof this.game.feelFX.setParticleBudget === 'function') {
      const level = r.qualityEffective === 'low' ? 'low'
        : r.qualityEffective === 'medium' ? 'medium' : 'high';
      this.game.feelFX.setParticleBudget(level);
      const pSel = document.getElementById('setting-particles');
      if (pSel) pSel.value = level;
    }
  }

  // [Step 5] Live controls display: rebuild the Controls tab from the
  // actual bindings every time the panel opens, plus the live touch layout.
  _syncControlsDisplay() {
    const list = document.getElementById('settings-controls-list');
    if (list && this.game.controls && typeof this.game.controls.getKeybinds === 'function') {
      const binds = this.game.controls.getKeybinds();
      list.innerHTML = binds.map(b =>
        `<div class="setting-row"><label>${b.action}</label>` +
        `<span class="key-bind">${b.keys}</span></div>`).join('');
    }
    const touchEl = document.getElementById('settings-touch-layout');
    if (touchEl && this.game.controls && typeof this.game.controls.getTouchLayout === 'function') {
      const t = this.game.controls.getTouchLayout();
      touchEl.textContent = `Mode: ${t.preference} (${t.active ? 'active' : 'inactive'}${t.detected ? ', touch detected' : ''}) — ${t.joystick}; ${t.buttons}`;
    }
  }

  // [Step 5] Keep the Accessibility tab honest: re-read live QoL state on open.
  _syncAccessibilityControls() {
    const f = this.game.qol?.features;
    if (!f) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };
    set('setting-highcontrast', f.highContrast);
    set('setting-largebars', f.largeBars);
    set('setting-enemyhealth', f.showEnemyHealth !== false);
    const cb = document.getElementById('setting-colorblind');
    if (cb) cb.value = f.colorblind || 'off';
    const ts = document.getElementById('setting-textscale');
    if (ts) ts.value = String(f.textScale ?? 1);
  }

  // Open settings
  open() {
    this.isOpen = true;
    document.getElementById('settings-panel')?.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    this._syncVideoControls();
    this._syncControlsDisplay();
    this._syncAccessibilityControls();
  }

  // Close settings
  close() {
    this.isOpen = false;
    document.getElementById('settings-panel')?.classList.add('hidden');
    document.body.style.overflow = '';
  }

  // Save settings
  saveSettings() {
    if (this.game.qol) {
      this.game.qol.saveSettings();
    }
    if (this.game.saveSystem) {
      this.game.saveSystem.saveGameProgress();
    }
  }

  // Reset settings
  resetSettings() {
    if (this.game.qol) {
      this.game.qol.resetSettings();
    }
    // Clear the persisted graphics choices too, so Reset returns to the
    // auto-detected default instead of re-applying the saved tier/shadows.
    // (Keys live in renderer.js: dotc_quality_mode / dotc_shadow_quality.)
    try {
      localStorage.removeItem('dotc_quality_mode');
      localStorage.removeItem('dotc_shadow_quality');
    } catch (e) { /* private mode */ }
    if (this.game.renderer && typeof this.game.renderer.clearShadowOverride === 'function') {
      this.game.renderer.clearShadowOverride();
    }
    // Reload page to reset all settings
    setTimeout(() => window.location.reload(), 300);
  }

  // Toggle settings panel
  toggle() {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }
}
