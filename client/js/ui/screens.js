// ui/screens.js — full-screen flows: loading, pause menu, death/respawn.
// All actions are callback-driven (no game logic inlined); the coordinator
// supplies onRespawn / onQuitToLobby / onOpenSettings.

const $ = (id) => document.getElementById(id);

// Step 4 game feel: every menu button gets an immediate press response.
// Sound goes through the existing audio manager (playSFX('ui_click') — the
// stone-rune click the game already uses); the press visual is a global
// :active brightness lift (style.css already scales .btn on :active).
// playSFX() is a no-op before the audio arm gate, so calling it from any
// handler is safe even before the first user gesture.
function playUiClick() {
  try {
    const aud = window.gameApp && window.gameApp.audio;
    if (aud && typeof aud.playSFX === 'function') aud.playSFX('ui_click');
  } catch (e) { /* press feedback must never break the button */ }
}

// One global <style> + one delegated click-sound listener, installed once
// (DOM-guarded so a duplicate module instance can't double-install).
// Transitions: 150–250 ms fade/slide on screen + panel reveal. They are
// pure CSS animations on :not(.hidden), so they re-run every time a screen
// is unhidden and never block input or trap the player — hiding is instant.
// Reduced motion: OS-level media query disables the motion; the :active
// brightness lift stays (it is a state change, not motion).
function installPressFeedback() {
  if (typeof document === 'undefined') return;
  if (!document.getElementById('cov-press-feedback-styles')) {
    const st = document.createElement('style');
    st.id = 'cov-press-feedback-styles';
    st.textContent = `
    @keyframes cov-screen-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes cov-panel-in { from { opacity: 0; transform: translateY(6px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
    @media (prefers-reduced-motion: no-preference) {
      .ui-screen:not(.hidden), #game-hud:not(.hidden) { animation: cov-screen-in 220ms ease-out; }
      .lobby-panel:not(.hidden) { animation: cov-panel-in 180ms ease-out; }
      .modal-overlay:not(.hidden), .settings-panel:not(.hidden), #forge-panel:not(.hidden),
      #secret-card-panel:not(.hidden), .cov-inv-overlay:not(.hidden), #lb-overlay:not(.hidden) { animation: cov-panel-in 180ms ease-out; }
    }
    button:active, [role="button"]:active { filter: brightness(1.35); }
    `;
    document.head.appendChild(st);
  }
  // Delegated click sound for menu panels this file does NOT own and whose
  // buttons play no sound of their own (inventory.js, settingspanel.js,
  // cosmeticShopUI.js, lobbyBrowser.js wire their buttons silently).
  // Capture phase: main.js handlers call stopPropagation() on several of
  // these buttons, which would swallow a bubble-phase listener.
  // Excluded: buttons main.js already sounds (.btn-cosmetic-buy /
  // .btn-blessing-buy play 'ui_select'; #lb-quickplay re-fires the
  // quickplay button, which plays the war horn) — no double sounds.
  if (!window.__covMenuClickSoundsInstalled) {
    window.__covMenuClickSoundsInstalled = true;
    const SCOPES = ['#settings-panel', '#emporium-modal', '.cov-inv-overlay', '#lb-overlay'];
    const EXCLUDE = '.btn-cosmetic-buy, .btn-blessing-buy, #lb-quickplay';
    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest
        ? e.target.closest('button, [role="button"]') : null;
      if (!btn || btn.disabled) return;
      if (btn.closest(EXCLUDE)) return;
      if (!SCOPES.some((sel) => btn.closest(sel))) return;
      playUiClick();
    }, true);
  }
}

// Real gameplay guidance + dungeon lore drawn from the game's quest,
// classes, and combo systems (Tar Bombs, Wing Wardens, Soul-Forge, relics).
const LORE_TIPS = [
  'Tar Bombs ignite when touched by fire — coat the floor, then burn it.',
  'Slay the West & East Wing Wardens to shatter Malakor’s Soul-Seals.',
  'Frozen enemies shatter for 250% damage under the Juggernaut’s hammer.',
  'The Dreadweaver’s Corpse Explosion turns fallen foes into toxic clouds.',
  'Dash grants invulnerability frames — roll straight through boss slams.',
  'Temper your weapon at the Soul-Forge mid-run for +25% damage.',
  'The Radiant Cleric’s Judgement Brand makes every teammate attack erupt.',
  'Smoke Veil grants 100% evasion — the perfect cover for a clutch revive.',
  'Shadowstep behind a target, then Eviscerate burning foes for 300% bonus.',
  'Wing mini-bosses drop relics. Relics are power you keep for the whole run.',
  'The War Horn freezes time for 10 seconds. Spend them wisely.',
  'AI companion bots fill empty party slots — you are never truly alone down here.',
];

function cycleTips(tipEl, state) {
  if (!tipEl) return;
  state.tipIdx = (state.tipIdx + 1) % LORE_TIPS.length;
  tipEl.textContent = LORE_TIPS[state.tipIdx];
}

// ---------------- loading ----------------
export function initLoadingScreen() {
  const screen = $('loading-screen');
  const fill = $('loading-progress-fill');
  const pct = $('loading-progress-text');
  const tipEl = $('loading-lore-tip');
  const state = { tipIdx: Math.floor(Math.random() * LORE_TIPS.length), tipTimer: null };
  if (tipEl) tipEl.textContent = LORE_TIPS[state.tipIdx];

  return {
    show() { screen?.classList.remove('hidden'); screen?.classList.add('active'); },
    hide() {
      screen?.classList.add('hidden');
      screen?.classList.remove('active');
      if (state.tipTimer) { clearInterval(state.tipTimer); state.tipTimer = null; }
    },
    setProgress(p, label) {
      const v = Math.max(0, Math.min(100, p));
      if (fill) fill.style.width = `${v}%`;
      if (pct) pct.textContent = label || `${Math.round(v)}%`;
    },
    startTips(intervalMs = 5000) {
      if (state.tipTimer || !tipEl) return;
      state.tipTimer = setInterval(() => cycleTips(tipEl, state), intervalMs);
    },
    nextTip() { cycleTips(tipEl, state); },
  };
}

// ---------------- pause ----------------
export function initPauseScreen({ onOpenSettings, onQuitToLobby } = {}) {
  const screen = $('pause-screen');
  const api = {
    isOpen: false,
    show() {
      if (!screen) return;
      screen.classList.remove('hidden');
      api.isOpen = true;
    },
    hide() {
      if (!screen) return;
      screen.classList.add('hidden');
      api.isOpen = false;
    },
    toggle() { api.isOpen ? api.hide() : api.show(); },
  };

  $('btn-resume')?.addEventListener('click', () => { playUiClick(); api.hide(); });
  $('btn-pause-settings')?.addEventListener('click', () => {
    playUiClick();
    api.hide();
    if (typeof onOpenSettings === 'function') onOpenSettings();
  });
  $('btn-pause-quit')?.addEventListener('click', () => {
    playUiClick();
    api.hide();
    if (typeof onQuitToLobby === 'function') onQuitToLobby();
  });
  $('btn-pause-open')?.addEventListener('click', () => { playUiClick(); api.show(); });

  // Escape toggles pause only when no modal/drawer is already open
  // (main.js owns Escape-to-close for popups; this runs alongside it).
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'p' && e.key !== 'P') return;
    if (e.key === 'Escape') {
      const popupOpen =
        document.querySelector('.modal-overlay:not(.hidden)') ||
        document.querySelector('.secret-card:not(.hidden)') ||
        document.querySelector('#settings-panel:not(.hidden)');
      if (popupOpen) return;
    }
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    api.toggle();
  });

  return api;
}

// ---------------- death / respawn ----------------
export function initDeathScreen({ onRespawn, onQuitToLobby } = {}) {
  const screen = $('death-screen');
  const statsEl = $('death-stats');
  const api = {
    isOpen: false,
    // stats: { damageDealt, kills, goldCollected, floor }
    show(stats = {}) {
      if (statsEl) {
        const rows = [];
        if (stats.damageDealt != null) rows.push(`<span>⚔️ Damage <strong>${Number(stats.damageDealt).toLocaleString()}</strong></span>`);
        if (stats.kills != null) rows.push(`<span>💀 Kills <strong>${Number(stats.kills).toLocaleString()}</strong></span>`);
        if (stats.goldCollected != null) rows.push(`<span>💰 Gold <strong>${Number(stats.goldCollected).toLocaleString()}</strong></span>`);
        if (stats.floor != null) rows.push(`<span>🏰 Floor <strong>${stats.floor}</strong></span>`);
        statsEl.innerHTML = rows.join('');
        statsEl.style.display = rows.length ? '' : 'none';
      }
      screen?.classList.remove('hidden');
      api.isOpen = true;
    },
    hide() {
      screen?.classList.add('hidden');
      api.isOpen = false;
    },
  };

  $('btn-respawn')?.addEventListener('click', () => {
    playUiClick();
    api.hide();
    if (typeof onRespawn === 'function') onRespawn();
  });
  $('btn-death-lobby')?.addEventListener('click', () => {
    playUiClick();
    api.hide();
    if (typeof onQuitToLobby === 'function') onQuitToLobby();
  });

  return api;
}

export function initScreens(opts = {}) {
  installPressFeedback();
  return {
    loading: initLoadingScreen(),
    pause: initPauseScreen(opts),
    death: initDeathScreen(opts),
  };
}

export default { initLoadingScreen, initPauseScreen, initDeathScreen, initScreens };
