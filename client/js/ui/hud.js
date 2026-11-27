// ui/hud.js — in-game HUD helpers: player vitals, buff/debuff icons,
// kill feed, and event toasts. DOM lookups are lazy so the module can init
// before #game-hud is shown. Takes the game app as an arg for future hooks.

const $ = (id) => document.getElementById(id);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Step 4 (phone-first readability): the HUD sizes live in style.css,
// which this workstream does not own — enforce the readable-on-a-phone
// floor from here. Before: HUD text ran 8.8–13.6px (skill labels 8.8px,
// vitals 10.6px, quest banner 10.2px, toasts 12.8px), HP bar 20px / mana
// 14px tall. After: no in-play HUD text under 14px, HP 24px / mana 18px,
// boss bar 20px, stronger text shadows so white text survives bright light.
const HUD_READABILITY_STYLE_ID = 'dotc-step4-hud';
const HUD_READABILITY_CSS = [
  '/* Step 4: 14px HUD text floor + larger vitals (phone readability) */',
  '#game-hud .vitals-text{font-size:14px!important;text-shadow:0 1px 3px #000,0 0 8px rgba(0,0,0,.9)!important}',
  '#game-hud .hp-track{height:24px!important}',
  '#game-hud .mana-track{height:18px!important}',
  '#game-hud .boss-hp-text{font-size:14px!important;text-shadow:0 1px 3px #000,0 0 8px rgba(0,0,0,.9)!important}',
  '#game-hud .boss-hp-track{height:20px!important}',
  '#game-hud .phase-tag{font-size:14px!important}',
  '#game-hud .portrait-name{font-size:14px!important}',
  '#game-hud .horn-label{font-size:14px!important}',
  '#game-hud #hero-status-pill{font-size:14px!important}',
  '#game-hud .kill-entry{font-size:14px!important}',
  '#game-hud #hud-quest-banner{font-size:14px!important}',
  '#game-hud #btn-min-quest{font-size:14px!important;min-height:44px!important}',
  '#game-hud .event-toast{font-size:14px!important}',
  '#game-hud .buff-icon{width:44px!important;height:44px!important}',
  '#game-hud .buff-icon .buff-timer{font-size:14px!important}',
  '#game-hud #minimap-zone-label{font-size:14px!important}',
  '#game-hud .cam-controls button{font-size:14px!important}',
  '#game-hud #btn-generate-floor,#game-hud #btn-min-right-stack{font-size:14px!important}',
  '#game-hud #proc-floor-title,#game-hud #proc-biome-name,#game-hud #proc-hex-anomaly,#game-hud #proc-hex-desc,#game-hud #proc-seed-val{font-size:14px!important}',
  '#game-hud #hud-relics-summary{font-size:14px!important}',
  '#game-hud #btn-min-party{font-size:14px!important;min-height:44px!important}',
  '#game-hud .skill-label{font-size:14px!important}',
  '#game-hud .skill-cooldown-overlay{font-size:14px!important}',
  '#game-hud .tac-btn{font-size:14px!important}',
  '#game-hud #btn-min-tactical{font-size:14px!important}',
  '#game-hud .ping-btn{font-size:14px!important}',
  '#game-hud .secret-stamp{font-size:14px!important}',
  '#game-hud .card-blurb{font-size:14px!important}',
  '#game-hud .forge-btn{font-size:14px!important}',
  '#game-hud #secret-desc{font-size:14px!important}',
  '#game-hud .secret-reward{font-size:14px!important}',
  '#game-hud .secret-label{font-size:14px!important}',
  '#game-hud #gamepad-hud-badge{font-size:14px!important}',
  '#game-hud .boss-min-btn{font-size:14px!important}',
  // Minimap must not cover the action: cap it well clear of the
  // bottom-right ability arc and the top bar on narrow phones.
  '#game-hud #dungeon-minimap{max-width:32vw!important;max-height:32vw!important}',
].join('\n');

function injectHudReadability() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(HUD_READABILITY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = HUD_READABILITY_STYLE_ID;
  style.textContent = HUD_READABILITY_CSS;
  document.head.appendChild(style);
}

export function initHUD({ game } = {}) {
  injectHudReadability();
  const api = {};

  // ---- Player vitals (HP / mana bars, bottom-left) ----
  api.updateVitals = ({ hp = 0, maxHp = 1, mana = 0, maxMana = 1 } = {}) => {
    const hpFill = $('player-hp-fill');
    const hpText = $('player-hp-text');
    const manaFill = $('player-mana-fill');
    const manaText = $('player-mana-text');
    const hpPct = clamp01(hp / Math.max(1, maxHp));
    const manaPct = clamp01(mana / Math.max(1, maxMana));
    if (hpFill) {
      hpFill.style.width = `${hpPct * 100}%`;
      hpFill.classList.toggle('low', hpPct <= 0.3 && hpPct > 0);
    }
    if (hpText) hpText.textContent = `${Math.max(0, Math.ceil(hp))} / ${Math.ceil(maxHp)}`;
    if (manaFill) manaFill.style.width = `${manaPct * 100}%`;
    if (manaText) manaText.textContent = `${Math.max(0, Math.ceil(mana))} / ${Math.ceil(maxMana)}`;
  };

  // ---- Buff / debuff icons ----
  // buffs: [{ icon: '🛡️', name: 'Iron Bastion', remaining: 4.2, debuff: false }]
  api.setBuffs = (buffs = []) => {
    const bar = $('buff-bar');
    if (!bar) return;
    bar.innerHTML = '';
    for (const b of buffs.slice(0, 12)) {
      const el = document.createElement('div');
      el.className = `buff-icon${b.debuff ? ' debuff' : ''}`;
      el.title = b.name || '';
      el.setAttribute('aria-label', b.name || 'effect');
      const secs = b.remaining != null ? Math.ceil(b.remaining) : null;
      el.innerHTML = `<span aria-hidden="true">${b.icon || '✨'}</span>` +
        (secs != null ? `<span class="buff-timer">${secs}s</span>` : '');
      bar.appendChild(el);
    }
  };

  // ---- Kill feed ----
  api.pushKillFeed = ({ killer = '', victim = '', boss = false } = {}) => {
    const feed = $('kill-feed');
    if (!feed) return;
    const entry = document.createElement('div');
    entry.className = `kill-entry${boss ? ' boss' : ''}`;
    const k = document.createElement('span');
    k.className = 'kf-killer';
    k.textContent = killer;
    const v = document.createElement('span');
    v.className = 'kf-victim';
    v.textContent = victim;
    entry.append(k, document.createTextNode(' ⚔️ '), v);
    feed.prepend(entry);
    while (feed.children.length > 6) feed.lastChild.remove();
    setTimeout(() => entry.classList.add('fade'), 4200);
    setTimeout(() => entry.remove(), 5000);
  };

  // ---- Event toasts ----
  // kind: 'info' | 'gold' | 'violet' | 'blood' | 'heal'
  api.toast = (text, kind = 'info') => {
    const box = $('event-toasts');
    if (!box || !text) return;
    const el = document.createElement('div');
    el.className = `event-toast${kind !== 'info' ? ' ' + kind : ''}`;
    el.textContent = text;
    box.prepend(el);
    while (box.children.length > 4) box.lastChild.remove();
    setTimeout(() => el.classList.add('fade'), 2600);
    setTimeout(() => el.remove(), 3200);
  };

  // ---- Boss bar convenience (main.js owns the authoritative updates) ----
  api.setBoss = ({ name, phase, pct } = {}) => {
    if (name != null) { const el = $('boss-name'); if (el) el.textContent = name; }
    if (phase != null) { const el = $('boss-phase-tag'); if (el) el.textContent = phase; }
    if (pct != null) {
      const fill = $('boss-hp-fill');
      const txt = $('boss-hp-text');
      const p = Math.max(0, Math.min(100, pct));
      if (fill) fill.style.width = `${p}%`;
      if (txt) txt.textContent = `${Math.round(p)}%`;
    }
  };

  api.game = game || null;
  return api;
}

export default { initHUD };
