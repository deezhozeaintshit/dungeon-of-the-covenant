// ui/questLog.js — STEP 5 (systems): quest log panel (quest chain +
// daily/weekly challenges).
//
// Renders the server-authoritative quest state pushed over the room socket
// (quest_chain_update / challenges_update, filtered by playerId — the
// established inventory_update pattern). One tap from the HUD: the QUESTS
// button in the top action row (#btn-quest-log, thumb-sized like the other
// secret-tab buttons). Panel docks left, below the party frames, and is
// height-capped so it never covers the bottom control zones (joystick /
// ability arc). All body text is 14px or larger (Step 4 readability floor).
//
// Guests have no account record: the last server state is mirrored to
// localStorage (dotc_quest_state_v1) so the log still reads after a logout,
// and the mirror is offered back to the server via `quest_restore` when the
// server's own chain is still empty (see server QuestChain.restoreGuest).

import { COVENANT_THEME } from './theme.js?v=5.0';

const T = COVENANT_THEME;
const MIRROR_KEY = 'dotc_quest_state_v1';

// Step 4 game feel: click sound through the existing audio manager.
function playUiClick() {
  try {
    const aud = window.gameApp && window.gameApp.audio;
    if (aud && typeof aud.playSFX === 'function') aud.playSFX('ui_click');
  } catch (e) { /* press feedback must never break the toggle */ }
}

function ensureStyles() {
  if (document.getElementById('quest-log-styles')) return;
  const st = document.createElement('style');
  st.id = 'quest-log-styles';
  st.textContent = `
    #quest-log {
      position: fixed; left: 12px; top: 210px; z-index: 5200;
      width: 340px; max-width: 88vw;
      max-height: 44vh; max-height: calc(100dvh - 320px);
      display: flex; flex-direction: column;
      background: ${T.panel};
      border: 1px solid ${T.panelLine};
      border-radius: 12px;
      box-shadow: 0 0 24px rgba(0, 0, 0, 0.6);
      color: ${T.parchment}; font-family: ${T.fontBody};
      overflow: hidden;
    }
    #quest-log.hidden { display: none; }
    #quest-log .ql-head {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 12px;
      background: linear-gradient(180deg, rgba(212,175,55,0.14), transparent);
      border-bottom: 1px solid ${T.panelLine};
      flex: 0 0 auto;
    }
    #quest-log .ql-head h3 {
      margin: 0; flex: 1;
      font-family: ${T.fontDisplay}; font-size: 15px; letter-spacing: 2px;
      color: ${T.gold};
    }
    #quest-log .ql-close {
      background: none; border: 1px solid ${T.panelLine}; border-radius: 6px;
      color: ${T.gold}; font-size: 15px; cursor: pointer;
      min-width: 44px; min-height: 44px; padding: 4px 10px;
    }
    #quest-log .ql-tabs {
      display: flex; gap: 6px; padding: 8px 10px 0; flex: 0 0 auto;
    }
    #quest-log .ql-tab {
      flex: 1; padding: 10px 6px; min-height: 44px;
      background: rgba(23, 16, 38, 0.75); color: ${T.parchmentDim};
      border: 1px solid rgba(212, 175, 55, 0.22); border-radius: 8px;
      font-family: ${T.fontDisplay}; font-size: 14px; letter-spacing: 1px;
      cursor: pointer;
    }
    #quest-log .ql-tab.active {
      color: #1a1005; font-weight: 700;
      background: linear-gradient(180deg, ${T.goldHi}, ${T.goldDim});
      border-color: ${T.gold};
    }
    #quest-log .ql-body {
      padding: 10px; overflow-y: auto; -webkit-overflow-scrolling: touch;
      display: flex; flex-direction: column; gap: 8px;
    }
    #quest-log .ql-section {
      font-family: ${T.fontDisplay}; font-size: 14px; letter-spacing: 2px;
      color: ${T.gold}; margin: 4px 0 0;
      display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
    }
    #quest-log .ql-reset {
      font-family: ${T.fontBody}; font-size: 14px; letter-spacing: 0;
      color: ${T.violetHi};
    }
    #quest-log .ql-empty {
      font-size: 14px; color: ${T.parchmentDim}; line-height: 1.5;
      padding: 6px 2px;
    }
    .ql-step {
      border: 1px solid rgba(212, 175, 55, 0.22);
      border-radius: 8px; padding: 10px 12px;
      background: rgba(23, 16, 38, 0.75);
    }
    .ql-step.active {
      border: 1px solid ${T.gold};
      box-shadow: 0 0 14px rgba(212, 175, 55, 0.35), inset 0 0 18px rgba(212,175,55,0.08);
      background: rgba(35, 24, 12, 0.85);
    }
    .ql-step.complete { border-color: ${T.heal}; opacity: 0.85; }
    .ql-step.locked { opacity: 0.55; }
    .ql-name {
      font-family: ${T.fontDisplay}; font-size: 15px; font-weight: 700;
      color: ${T.parchment}; display: flex; align-items: center; gap: 6px;
    }
    .ql-step.active .ql-name { color: ${T.goldHi}; }
    .ql-step.complete .ql-name { color: ${T.heal}; }
    .ql-tag {
      font-size: 11px; letter-spacing: 1px; border-radius: 4px;
      padding: 2px 6px; margin-left: auto; font-weight: 700; white-space: nowrap;
    }
    .ql-step.active .ql-tag { color: #1a1005; background: linear-gradient(180deg, ${T.goldHi}, ${T.goldDim}); }
    .ql-step.complete .ql-tag { color: #062b1a; background: ${T.heal}; }
    .ql-step.locked .ql-tag { color: ${T.parchmentDim}; background: rgba(212,175,55,0.12); }
    .ql-desc { font-size: 14px; color: ${T.parchmentDim}; margin: 6px 0 8px; line-height: 1.5; }
    .ql-step.complete .ql-desc { text-decoration: line-through; }
    .ql-bar-track {
      height: 10px; border-radius: 6px; overflow: hidden;
      background: rgba(6, 3, 9, 0.9);
      border: 1px solid rgba(212, 175, 55, 0.25);
    }
    .ql-bar-fill {
      height: 100%; width: 0%;
      background: linear-gradient(90deg, ${T.goldDim}, ${T.goldHi});
      box-shadow: 0 0 8px rgba(255, 215, 0, 0.5);
      transition: width 0.4s ease;
    }
    .ql-step.complete .ql-bar-fill { background: linear-gradient(90deg, #0f7a4d, ${T.heal}); }
    .ql-count {
      font-size: 14px; color: ${T.goldSoft}; margin-top: 5px;
      display: flex; justify-content: space-between; gap: 8px;
    }
    .ql-reward { color: ${T.parchmentDim}; }
    .ql-foot {
      font-size: 14px; color: ${T.parchmentDim}; line-height: 1.5;
      text-align: center; padding: 2px 4px 4px;
    }
    /* HUD button: thumb-sized like the other secret-tab buttons. */
    #btn-quest-log { min-width: 56px; min-height: 56px; }
    #btn-quest-log .secret-label { font-size: 14px; }
  `;
  document.head.appendChild(st);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function rewardText(r) {
  if (!r) return '';
  const parts = [];
  if (r.xp) parts.push(`+${r.xp} XP`);
  if (r.gold) parts.push(`+${r.gold} gold`);
  if (r.gear) parts.push('+ gear bounty');
  return parts.join(' · ');
}

function formatReset(ms) {
  if (ms == null || ms < 0) return '';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `Resets in ${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  return `Resets in ${days}d ${hours % 24}h`;
}

export function initQuestLog({ game, network } = {}) {
  ensureStyles();
  const app = game || window.gameApp;
  const state = {
    tab: 'quests',
    chain: null,       // last server quest_chain_update.chain
    daily: null,       // last server challenges_update.daily
    weekly: null,      // last server challenges_update.weekly
    open: false,
    restoreSent: false,
    mirror: null
  };

  // ---------- guest mirror (localStorage) ----------
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        state.mirror = parsed;
        if (parsed.chain) state.chain = parsed.chain;
        if (parsed.daily) state.daily = parsed.daily;
        if (parsed.weekly) state.weekly = parsed.weekly;
      }
    }
  } catch (e) { /* a stale mirror must never break the log */ }

  function saveMirror() {
    try {
      localStorage.setItem(MIRROR_KEY, JSON.stringify({
        chain: state.chain, daily: state.daily, weekly: state.weekly,
        savedAt: Date.now()
      }));
    } catch (e) { /* mirror is best-effort */ }
  }

  function isMine(msg) {
    if (!msg || msg.playerId == null) return true;
    const mine = app && app.localPlayerId;
    return !mine || msg.playerId === mine;
  }

  // ---------- panel ----------
  let panel = document.getElementById('quest-log');
  if (!panel) {
    panel = document.createElement('section');
    panel.id = 'quest-log';
    panel.className = 'hidden';
    panel.setAttribute('aria-label', 'Quest log: covenant quest chain and challenges');
    panel.innerHTML = `
      <div class="ql-head">
        <h3>📜 QUEST LOG</h3>
        <button class="ql-close" id="ql-close" title="Close quest log" aria-label="Close quest log">✖</button>
      </div>
      <div class="ql-tabs" role="tablist">
        <button class="ql-tab active" id="ql-tab-quests" role="tab" aria-selected="true">QUESTS</button>
        <button class="ql-tab" id="ql-tab-challenges" role="tab" aria-selected="false">CHALLENGES</button>
      </div>
      <div class="ql-body" id="ql-body"></div>`;
    document.body.appendChild(panel);
    document.getElementById('ql-close').addEventListener('click', () => { playUiClick(); close(); });
    document.getElementById('ql-tab-quests').addEventListener('click', () => { playUiClick(); setTab('quests'); });
    document.getElementById('ql-tab-challenges').addEventListener('click', () => { playUiClick(); setTab('challenges'); });
  }

  function toast(text, kind = 'gold') {
    const hudToast = app && app.ui && app.ui.hud && app.ui.hud.toast;
    if (typeof hudToast === 'function') { hudToast(text, kind); return; }
    const box = document.getElementById('event-toasts');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `event-toast ${kind}`;
    el.textContent = text;
    box.prepend(el);
    while (box.children.length > 4) box.lastChild.remove();
    setTimeout(() => el.classList.add('fade'), 2600);
    setTimeout(() => el.remove(), 3200);
  }

  function stepRow(s) {
    const pct = s.target > 0 ? Math.max(0, Math.min(100, (s.progress / s.target) * 100)) : 0;
    const tag = s.state === 'active' ? '<span class="ql-tag">ACTIVE</span>'
      : s.state === 'complete' ? '<span class="ql-tag">✓ DONE</span>'
        : '<span class="ql-tag">🔒 LOCKED</span>';
    const icon = s.state === 'complete' ? '✅' : s.state === 'active' ? '⚔️' : '🔒';
    return `<div class="ql-step ${s.state}">
      <div class="ql-name"><span aria-hidden="true">${icon}</span> ${escapeHtml(s.name)} ${tag}</div>
      <div class="ql-desc">${escapeHtml(s.description)}</div>
      <div class="ql-bar-track"><div class="ql-bar-fill" style="width:${pct}%"></div></div>
      <div class="ql-count"><span>${s.progress} / ${s.target}</span><span class="ql-reward">${escapeHtml(rewardText(s.reward))}</span></div>
    </div>`;
  }

  function challengeRow(c) {
    const pct = c.target > 0 ? Math.max(0, Math.min(100, (c.progress / c.target) * 100)) : 0;
    const tag = c.state === 'complete' ? '<span class="ql-tag">✓ DONE</span>' : '<span class="ql-tag">ACTIVE</span>';
    const icon = c.state === 'complete' ? '✅' : '🎯';
    return `<div class="ql-step ${c.state === 'complete' ? 'complete' : 'active'}">
      <div class="ql-name"><span aria-hidden="true">${icon}</span> ${escapeHtml(c.name)} ${tag}</div>
      <div class="ql-desc">${escapeHtml(c.description)}</div>
      <div class="ql-bar-track"><div class="ql-bar-fill" style="width:${pct}%"></div></div>
      <div class="ql-count"><span>${c.progress} / ${c.target}</span><span class="ql-reward">${escapeHtml(rewardText(c.reward))}</span></div>
    </div>`;
  }

  function render() {
    const body = document.getElementById('ql-body');
    if (!body) return;
    document.getElementById('ql-tab-quests')?.classList.toggle('active', state.tab === 'quests');
    document.getElementById('ql-tab-quests')?.setAttribute('aria-selected', String(state.tab === 'quests'));
    document.getElementById('ql-tab-challenges')?.classList.toggle('active', state.tab === 'challenges');
    document.getElementById('ql-tab-challenges')?.setAttribute('aria-selected', String(state.tab === 'challenges'));

    let html = '';
    if (state.tab === 'quests') {
      const chain = state.chain;
      if (!chain || !Array.isArray(chain.steps) || chain.steps.length === 0) {
        html = `<div class="ql-empty">No quest chain yet — descend into the dungeon and the Covenant will set your first task.</div>`;
      } else {
        if (chain.chainComplete) {
          html += `<div class="ql-section"><span>🏆 CHAIN COMPLETE</span></div>`;
        }
        html += chain.steps.map(stepRow).join('');
        html += `<div class="ql-foot">Progress is tracked by the Covenant — it survives floors and logouts.</div>`;
      }
    } else {
      const d = state.daily, w = state.weekly;
      if (!d && !w) {
        html = `<div class="ql-empty">No challenges yet — descend into the dungeon and today's challenges will appear.</div>`;
      } else {
        if (d) {
          html += `<div class="ql-section"><span>☀️ DAILY — ${escapeHtml(d.date || '')}</span><span class="ql-reset">${escapeHtml(formatReset(d.resetInMs))}</span></div>`;
          html += (d.items || []).map(challengeRow).join('');
        }
        if (w) {
          html += `<div class="ql-section"><span>🌙 WEEKLY — ${escapeHtml(w.weekId || '')}</span><span class="ql-reset">${escapeHtml(formatReset(w.resetInMs))}</span></div>`;
          html += (w.items || []).map(challengeRow).join('');
        }
        html += `<div class="ql-foot">Daily challenges reset at midnight, weekly on Monday. Rewards are paid the moment a challenge completes.</div>`;
      }
    }
    body.innerHTML = html;
  }

  function open() {
    state.open = true;
    panel.classList.remove('hidden');
    render();
  }
  function close() {
    state.open = false;
    panel.classList.add('hidden');
  }
  function toggle() {
    if (state.open) close(); else open();
  }
  function setTab(tab) {
    state.tab = tab;
    render();
  }

  // ---------- HUD button (one tap, thumb-sized) ----------
  const hudBtn = document.getElementById('btn-quest-log');
  if (hudBtn && !hudBtn._questLogWired) {
    hudBtn._questLogWired = true;
    hudBtn.addEventListener('click', () => { playUiClick(); toggle(); });
  }

  // ---------- network subscriptions ----------
  function requestState() {
    try {
      if (network && typeof network.send === 'function') {
        network.send({ type: 'quest_request_state' });
      } else if (app && app.network && app.network.ws && app.network.ws.readyState === 1) {
        app.network.ws.send(JSON.stringify({ type: 'quest_request_state' }));
      }
    } catch (e) { /* state request is best-effort; the log renders the mirror meanwhile */ }
  }

  function maybeRestoreGuest() {
    // Offer the guest mirror back only when the server's own chain is still
    // empty (fresh session) and the mirror has real progress. Accounts
    // ignore this server-side; the server state always wins on display.
    if (state.restoreSent) return;
    const mirror = state.mirror;
    if (!mirror || !mirror.chain) return;
    const serverChain = state.chain;
    const serverEmpty = !serverChain || !Array.isArray(serverChain.steps) ||
      (serverChain.stepIndex === 0 && serverChain.progress === 0 &&
        (!serverChain.completed || serverChain.completed.length === 0));
    const mirrorHasProgress = mirror.chain.stepIndex > 0 || mirror.chain.progress > 0 ||
      (Array.isArray(mirror.chain.completed) && mirror.chain.completed.length > 0);
    if (!serverEmpty || !mirrorHasProgress) return;
    state.restoreSent = true;
    try {
      const payload = { type: 'quest_restore', questChain: mirror.chain, challenges: mirror.challenges || null };
      if (network && typeof network.send === 'function') network.send(payload);
      else if (app && app.network && app.network.ws && app.network.ws.readyState === 1) {
        app.network.ws.send(JSON.stringify(payload));
      }
    } catch (e) { /* restore is best-effort */ }
  }

  if (network && typeof network.on === 'function') {
    network.on('quest_chain_update', (msg) => {
      if (!isMine(msg) || !msg.chain) return;
      state.chain = msg.chain;
      saveMirror();
      maybeRestoreGuest();
      if (state.open) render();
    });
    network.on('challenges_update', (msg) => {
      if (!isMine(msg)) return;
      if (msg.daily) state.daily = msg.daily;
      if (msg.weekly) state.weekly = msg.weekly;
      saveMirror();
      if (state.open) render();
    });
    network.on('quest_step_complete', (msg) => {
      if (!isMine(msg) || !msg.step) return;
      const reward = msg.reward || {};
      const bits = [
        reward.xp ? `+${reward.xp} XP` : null,
        reward.gold ? `+${reward.gold} gold` : null,
        reward.gear ? `+ ${reward.gear}` : null
      ].filter(Boolean).join(' · ');
      toast(`📜 Quest complete: ${msg.step.name}${bits ? ` (${bits})` : ''}`, 'gold');
      if (msg.chainComplete) toast('🏆 Covenant quest chain complete!', 'gold');
      if (state.open) render();
      try { if (app && app.audio && typeof app.audio.playSFX === 'function') app.audio.playSFX('powerup'); } catch (e) { /* best effort */ }
    });
    network.on('challenge_complete', (msg) => {
      if (!isMine(msg) || !msg.challenge) return;
      const reward = msg.reward || {};
      const bits = [
        reward.xp ? `+${reward.xp} XP` : null,
        reward.gold ? `+${reward.gold} gold` : null,
        reward.gear ? `+${reward.gear}` : null
      ].filter(Boolean).join(' · ');
      toast(`🎯 ${msg.period === 'daily' ? 'Daily' : 'Weekly'} challenge complete: ${msg.challenge.name}${bits ? ` (${bits})` : ''}`, 'gold');
      if (state.open) render();
    });
    // Joining (or rejoining) a room: pull the authoritative state, then
    // offer the guest mirror back if the server has nothing yet.
    network.on('room_joined', () => { state.restoreSent = false; requestState(); });
    network.on('dungeon_started', () => { state.restoreSent = false; requestState(); });
  }

  // Hide when leaving the dungeon (game-hud hidden = lobby/menu).
  const hudEl = document.getElementById('game-hud');
  if (hudEl && window.MutationObserver) {
    new MutationObserver(() => {
      if (hudEl.classList.contains('hidden')) close();
    }).observe(hudEl, { attributes: true, attributeFilter: ['class'] });
  }

  render();
  return { open, close, toggle, setTab, render, requestState };
}

export default { initQuestLog };
