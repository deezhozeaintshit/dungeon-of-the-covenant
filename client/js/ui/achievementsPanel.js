// ui/achievementsPanel.js — [Step 5] Achievements panel.
// Lists every registered achievement with live progress, unlocked/claimed
// state, and a Claim button that grants the real reward (soul shards and/or
// a title, via the game app's reward handler) exactly once. Display-only
// apart from claiming: progress/unlocks come from the AchievementSystem,
// which the game app feeds from real game events (kills, boss death, loot,
// forge, objectives, rift clears, snapshot gold/level/floor).
// Styling is self-contained (scoped <style> injected once), following the
// inventory.js panel pattern. Keyboard + screen-reader friendly.

import { COVENANT_THEME as T } from './theme.js';

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  const css = `
  .cov-ach-overlay{position:fixed;inset:0;z-index:8800;display:flex;align-items:center;justify-content:center;
    background:rgba(6,3,9,.88);backdrop-filter:blur(2px)}
  .cov-ach-overlay.hidden{display:none}
  .cov-ach-frame{width:min(96vw,860px);max-height:92vh;overflow-y:auto;padding:22px 22px 26px;
    background:${T.panel};border:1px solid ${T.panelLine};border-radius:14px;
    box-shadow:0 0 60px rgba(157,78,221,.3), inset 0 0 40px rgba(0,0,0,.55)}
  .cov-ach-head{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:4px}
  .cov-ach-title{font-family:${T.fontDisplay};color:${T.goldHi};font-size:26px;letter-spacing:3px;margin:0;
    text-shadow:0 0 18px rgba(255,215,0,.4)}
  .cov-ach-count{font-family:${T.fontBody};color:${T.parchment};font-size:14px;letter-spacing:1px}
  .cov-ach-count strong{color:${T.goldHi};font-size:18px}
  .cov-ach-close{margin-left:auto;background:none;border:1px solid ${T.panelLine};color:${T.parchmentDim};
    border-radius:6px;padding:6px 14px;cursor:pointer;font-family:${T.fontBody};font-size:13px;letter-spacing:1px}
  .cov-ach-close:hover,.cov-ach-close:focus-visible{color:${T.goldHi};border-color:${T.gold};outline:none;
    box-shadow:0 0 0 2px ${T.gold}66}
  .cov-ach-sub{font-family:${T.fontBody};color:${T.parchmentDim};font-size:13px;margin:0 0 14px;letter-spacing:1px}
  .cov-ach-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
  .cov-ach-card{padding:12px 12px 10px;border-radius:8px;background:rgba(23,16,38,.85);
    border:1px solid ${T.panelLine};color:${T.parchment};font-family:${T.fontBody}}
  .cov-ach-card.unlocked{border-color:${T.gold}}
  .cov-ach-card.claimed{opacity:.75}
  .cov-ach-name{font-family:${T.fontDisplay};font-size:15px;margin:0 0 2px;line-height:1.3;color:${T.goldHi}}
  .cov-ach-card:not(.unlocked) .cov-ach-name{color:${T.parchmentDim}}
  .cov-ach-desc{font-size:12.5px;color:${T.parchmentDim};line-height:1.45;margin:0 0 8px}
  .cov-ach-reward{font-size:12px;color:${T.goldSoft};margin:0 0 8px}
  .cov-ach-bar{height:8px;border-radius:4px;background:#231b33;overflow:hidden;margin-bottom:6px}
  .cov-ach-fill{height:100%;background:${T.gold};border-radius:4px}
  .cov-ach-card.unlocked .cov-ach-fill{background:${T.heal}}
  .cov-ach-prog{font-size:11.5px;color:${T.parchmentDim};margin-bottom:8px}
  .cov-ach-claim{width:100%;padding:7px 10px;border-radius:6px;cursor:pointer;font-family:${T.fontDisplay};
    letter-spacing:2px;font-size:12px;border:1px solid ${T.gold};color:${T.goldHi};background:rgba(212,175,55,.08)}
  .cov-ach-claim:hover:not(:disabled),.cov-ach-claim:focus-visible:not(:disabled){background:rgba(212,175,55,.22);outline:none;
    box-shadow:0 0 0 2px ${T.gold}66}
  .cov-ach-claim:disabled{opacity:.45;cursor:default;border-color:${T.parchmentDim};color:${T.parchmentDim}}
  .cov-ach-empty{color:${T.parchmentDim};font-size:13px;font-style:italic}
  .cov-ach-live{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
  `;
  const el = document.createElement('style');
  el.id = 'cov-achievements-styles';
  el.textContent = css;
  document.head.appendChild(el);
}

function el(tag, cls, html) {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (html != null) d.innerHTML = html;
  return d;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// achievements: AchievementSystem instance. onClaim(id) is called AFTER a
// successful claim (reward already granted) so the app can toast/announce.
export function initAchievementsPanel({ achievements, onClaim } = {}) {
  injectStyles();

  const overlay = el('div', 'cov-ach-overlay hidden');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Achievements');

  const frame = el('div', 'cov-ach-frame');
  const head = el('div', 'cov-ach-head');
  const title = el('h2', 'cov-ach-title', '🏆 ACHIEVEMENTS');
  const countLine = el('div', 'cov-ach-count', '');
  const closeBtn = el('button', 'cov-ach-close', 'Close (Esc)');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close achievements');
  head.append(title, countLine, closeBtn);

  const sub = el('p', 'cov-ach-sub',
    'Deeds earn real rewards: soul shards for the Emporium, and titles worn before the covenant. Claim each reward once.');
  const live = el('div', 'cov-ach-live');
  live.setAttribute('aria-live', 'polite');
  const grid = el('div', 'cov-ach-grid');

  frame.append(head, sub, live, grid);
  overlay.append(frame);
  document.body.appendChild(overlay);

  const api = {
    isOpen: false,
    open() {
      this.render();
      overlay.classList.remove('hidden');
      this.isOpen = true;
    },
    close() {
      overlay.classList.add('hidden');
      this.isOpen = false;
    },
    toggle() { if (this.isOpen) this.close(); else this.open(); },
    render() {
      if (!achievements) return;
      const all = achievements.getAll();
      const unlocked = achievements.getTotalUnlocked();
      countLine.innerHTML = `<strong>${unlocked}</strong> / ${all.length} unlocked &nbsp;·&nbsp; ` +
        `<strong>${achievements.getUnclaimed().length}</strong> reward${achievements.getUnclaimed().length === 1 ? '' : 's'} waiting`;
      grid.innerHTML = '';
      if (!all.length) {
        grid.append(el('p', 'cov-ach-empty', 'No achievements registered.'));
        return;
      }
      for (const a of all) {
        const card = el('div', `cov-ach-card${a.unlocked ? ' unlocked' : ''}${a.claimed ? ' claimed' : ''}`);
        const count = achievements.getCount(a.id);
        const target = a.target || 1;
        const pct = achievements.getProgress(a.id);
        const stateLabel = a.claimed ? '✅ Claimed' : a.unlocked ? '🔓 Unlocked — claim your reward!' : '🔒 Locked';
        card.innerHTML =
          `<h3 class="cov-ach-name">${esc(a.icon || '🏆')} ${esc(a.name)}</h3>` +
          `<p class="cov-ach-desc">${esc(a.desc || '')}</p>` +
          `<p class="cov-ach-reward">Reward: ${esc(a.rewardText || '—')}</p>` +
          `<div class="cov-ach-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(a.name)} progress">` +
          `<div class="cov-ach-fill" style="width:${pct}%"></div></div>` +
          `<div class="cov-ach-prog">${a.unlocked ? stateLabel : `${count} / ${target} — ${pct}%`}</div>`;
        const claimBtn = el('button', 'cov-ach-claim',
          a.claimed ? '✅ Claimed' : a.unlocked ? 'Claim Reward' : 'Locked');
        claimBtn.type = 'button';
        claimBtn.disabled = !a.unlocked || a.claimed;
        claimBtn.setAttribute('aria-label', `Claim reward for ${a.name}`);
        claimBtn.addEventListener('click', () => {
          const reward = achievements.claim(a.id);
          if (reward) {
            live.textContent = `${a.name} reward claimed: ${a.rewardText}`;
            if (typeof onClaim === 'function') onClaim(a.id, reward);
            this.render();
          }
        });
        card.append(claimBtn);
        grid.append(card);
      }
    },
  };

  closeBtn.addEventListener('click', () => api.close());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) api.close(); });

  // Keep the panel live: re-render when an achievement unlocks or progresses.
  if (achievements && typeof achievements.on === 'function') {
    achievements.on('onAchievementUnlocked', () => { if (api.isOpen) api.render(); });
    achievements.on('onProgressUpdated', () => { if (api.isOpen) api.render(); });
  }

  return api;
}

export default { initAchievementsPanel };
