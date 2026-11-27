// server/game/systems/QuestChain.js — STEP 5 (systems): persistent quest chain.
//
// A real multi-step quest chain that persists across floors AND sessions.
// State lives on the player in-room and is persisted to the server-side
// account record (profile.meta.questChain in server/data/accounts.json,
// atomic save via authService.saveAccounts) for linked accounts. Guests
// have no account record: their state lives in-room and is mirrored to the
// client's localStorage; on rejoin the client may send it back via the
// `quest_restore` ws message (sanitized here, guest-only, never trusted
// for accounts).
//
// SECURITY MODEL (same as MetaProgression): progress is granted ONLY from
// server-observed run events fed by Room.js hooks (kills, chest pickups,
// forge upgrades, floor changes, boss phases, rift clears). No ws message
// and no REST endpoint accepts client-sent progress — `quest_restore`
// only replays a guest's own previously-issued state, clamped to the
// known chain, and is ignored outright for linked accounts.
//
// Rewards use ONLY existing paths: run XP via Progression.grantXP, run
// gold via player.stats.goldCollected, and gear via LootGenerator +
// Room.spawnFloorLoot('gear_drop', ...) — the same bounty pattern
// Objectives.grantReward uses. No new currency is invented.

'use strict';

const authService = require('../../authService');
const Progression = require('./Progression');
const LootGenerator = require('../LootGenerator');

// ---------------------------------------------------------------------------
// The chain — 9 steps that teach the game as it progresses. Sequential:
// only the active step advances. Each step: event type that feeds it,
// target count, and reward (run XP + run gold, optional gear bounty).
// ---------------------------------------------------------------------------
const CHAIN_STEPS = [
  {
    id: 'enter_covenant',
    name: 'Enter the Covenant',
    description: 'Descend into the dungeon and take your first steps in the dark.',
    event: 'enter_dungeon', target: 1,
    reward: { xp: 100, gold: 50 }
  },
  {
    id: 'first_blood',
    name: 'First Blood',
    description: 'Slay 15 foes of the Covenant. Steel answers steel.',
    event: 'enemy_killed', target: 15,
    reward: { xp: 200, gold: 75 }
  },
  {
    id: 'plunder_dark',
    name: 'Plunder the Dark',
    description: 'Open 3 treasure chests hidden across the floors.',
    event: 'chest_opened', target: 3,
    reward: { xp: 200, gold: 100 }
  },
  {
    id: 'warden_slayer',
    name: 'Warden Slayer',
    description: 'Defeat a Wing Warden — Vorgath of the West or Malthor of the East.',
    event: 'warden_slain', target: 1,
    reward: { xp: 350, gold: 150 }
  },
  {
    id: 'floor_survivor',
    name: 'Floor Survivor',
    description: 'Survive a floor and descend to floor 2. The deep only gets darker.',
    event: 'floor_reached', target: 1, floorAtLeast: 2,
    reward: { xp: 300, gold: 150 }
  },
  {
    id: 'tempered_blood',
    name: 'Tempered in Blood',
    description: 'Forge-upgrade your weapon or armor at the Covenant Soul-Forge.',
    event: 'forge_upgrade', target: 1,
    reward: { xp: 350, gold: 200 }
  },
  {
    id: 'break_sovereign',
    name: 'Break the Sovereign',
    description: 'Drive a boss into its second phase — crack its composure.',
    event: 'boss_phase', target: 1, phaseAtLeast: 2,
    reward: { xp: 450, gold: 250 }
  },
  {
    id: 'sovereign_slain',
    name: 'Sovereign Slain',
    description: 'Defeat a boss of the Covenant. The throne room remembers.',
    event: 'boss_slain', target: 1,
    reward: { xp: 700, gold: 300, gear: 'boss' }
  },
  {
    id: 'riftwalker',
    name: 'Riftwalker',
    description: 'Clear an Endless Rift tier. What lies beyond the veil is yours.',
    event: 'rift_cleared', target: 1,
    reward: { xp: 600, gold: 300, gear: 'elite' }
  }
];

const META_KEY = 'questChain';
// Progress writes are throttled (accounts.json is a whole-file atomic
// write); step completions always save immediately.
const SAVE_THROTTLE_MS = 10000;

function _clampInt(v, lo, hi) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function defaultChainState() {
  return { stepIndex: 0, progress: 0, completed: [], chainComplete: false };
}

// Clamp a stored / client-sent chain state to the known chain. A hand-edited
// state can never grant steps, progress, or rewards it did not earn.
function sanitizeChainState(raw) {
  const fresh = defaultChainState();
  if (!raw || typeof raw !== 'object') return fresh;
  const stepIndex = _clampInt(raw.stepIndex, 0, CHAIN_STEPS.length);
  const knownIds = new Set(CHAIN_STEPS.map(s => s.id));
  const completed = Array.isArray(raw.completed)
    ? [...new Set(raw.completed.filter(id => knownIds.has(id)))] : [];
  // Completed steps must be exactly the prefix before stepIndex — anything
  // else is forged or stale, so rebuild from stepIndex.
  const rebuilt = CHAIN_STEPS.slice(0, stepIndex).map(s => s.id);
  const progress = stepIndex >= CHAIN_STEPS.length
    ? 0
    : _clampInt(raw.progress, 0, CHAIN_STEPS[stepIndex].target);
  return {
    stepIndex,
    progress,
    completed: rebuilt,
    chainComplete: stepIndex >= CHAIN_STEPS.length
  };
}

function _activeStep(state) {
  return state.stepIndex < CHAIN_STEPS.length ? CHAIN_STEPS[state.stepIndex] : null;
}

// ---------------------------------------------------------------------------
// Rewards — existing paths only (see header). Gear bounty drops at the
// player's feet via the same spawnFloorLoot path Objectives uses.
// ---------------------------------------------------------------------------
function grantQuestReward(room, player, reward, reason) {
  if (!room || !player || !reward) return null;
  const granted = { xp: 0, gold: 0, gear: null };
  try {
    if (reward.xp > 0) {
      const r = Progression.grantXP(room, player.id, reward.xp, reason || 'quest');
      granted.xp = r ? r.granted : 0;
    }
  } catch (e) { /* a reward must never break the game loop */ }
  try {
    if (reward.gold > 0 && player.stats) {
      player.stats.goldCollected = (player.stats.goldCollected || 0) + reward.gold;
      granted.gold = reward.gold;
    }
  } catch (e) { /* best-effort */ }
  try {
    if (reward.gear && typeof room.spawnFloorLoot === 'function') {
      const biomeId = (room.proceduralConfig && room.proceduralConfig.biome && room.proceduralConfig.biome.id) || 'ossuary_crypt';
      const item = LootGenerator.generateItem(room.floor || 1, reward.gear, biomeId);
      room.spawnFloorLoot('gear_drop', (player.x || 0) + 1.2, (player.z || 0) + 0.8,
        item.gearScore, item.name, false, item);
      granted.gear = item.name;
    }
  } catch (e) { /* best-effort */ }
  return granted;
}

// ---------------------------------------------------------------------------
// Persistence — account record (profile.meta.questChain). Guests: no-op
// server-side; the client mirrors state to localStorage instead.
// ---------------------------------------------------------------------------
function _profileFor(player) {
  if (!player || !player.accountUsername) return null;
  try { return authService.getProfileByUsername(player.accountUsername); }
  catch (e) { return null; }
}

function _markDirty(player) {
  if (player) player._questDirty = true;
}

function saveForPlayer(player, force = false) {
  if (!player || !player.accountUsername) return false;
  const profile = _profileFor(player);
  if (!profile || !player.questChain) return false;
  const now = Date.now();
  if (!force && player._questLastSave && (now - player._questLastSave) < SAVE_THROTTLE_MS) {
    _markDirty(player);
    return false;
  }
  try {
    if (!profile.meta || typeof profile.meta !== 'object') profile.meta = {};
    profile.meta[META_KEY] = {
      stepIndex: player.questChain.stepIndex,
      progress: player.questChain.progress,
      completed: [...player.questChain.completed],
      chainComplete: player.questChain.chainComplete
    };
    authService.saveAccounts();
    player._questLastSave = now;
    player._questDirty = false;
    return true;
  } catch (e) {
    _markDirty(player);
    return false;
  }
}

// Periodic flush, called from Room.update (cheap dirty-flag check).
function flushDirty(room) {
  if (!room || !room.players) return;
  for (const player of Object.values(room.players)) {
    if (player && player._questDirty && !player.isBot) saveForPlayer(player, false);
  }
}

// Load the persisted chain onto the in-room player. Called from
// Room.addPlayer — before any event can fire for this player.
function loadForPlayer(room, player) {
  if (!player) return defaultChainState();
  let state = defaultChainState();
  if (player.accountUsername) {
    const profile = _profileFor(player);
    if (profile && profile.meta) state = sanitizeChainState(profile.meta[META_KEY]);
  }
  player.questChain = state;
  player._questDirty = false;
  player._questLastSave = 0;
  return state;
}

// Guest restore: the client sends back its own localStorage mirror after
// joining. Accepted ONLY for guests (no accountUsername) and only after
// sanitizing; the further-along of the two states wins so a rejoin to a
// live room never rewinds in-room progress.
function restoreGuest(room, player, rawChain) {
  if (!room || !player || player.isBot || player.accountUsername) return false;
  const incoming = sanitizeChainState(rawChain);
  const current = player.questChain || defaultChainState();
  const incomingAhead = incoming.stepIndex > current.stepIndex ||
    (incoming.stepIndex === current.stepIndex && incoming.progress > current.progress);
  if (!incomingAhead) return false;
  player.questChain = incoming;
  pushState(room, player);
  return true;
}

// Flush a leaving player's chain to disk before the room drops them.
function onPlayerLeft(room, playerId) {
  const player = room && room.players ? room.players[playerId] : null;
  if (player && player._questDirty) saveForPlayer(player, true);
}

// ---------------------------------------------------------------------------
// Snapshot + network push (broadcast carries playerId; clients filter on
// their own localPlayerId — the established inventory_update pattern).
// ---------------------------------------------------------------------------
function snapshot(player) {
  const state = (player && player.questChain) || defaultChainState();
  const steps = CHAIN_STEPS.map((s, i) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    target: s.target,
    reward: { ...s.reward },
    state: i < state.stepIndex ? 'complete' : (i === state.stepIndex ? 'active' : 'locked'),
    progress: i === state.stepIndex ? state.progress : (i < state.stepIndex ? s.target : 0)
  }));
  return {
    stepIndex: state.stepIndex,
    progress: state.progress,
    completed: [...state.completed],
    chainComplete: state.chainComplete,
    steps,
    activeStep: _activeStep(state) ? { ..._activeStep(state) } : null
  };
}

function pushState(room, player) {
  if (!room || !player || typeof room.broadcast !== 'function') return;
  room.broadcast({ type: 'quest_chain_update', playerId: player.id, chain: snapshot(player) });
}

// ---------------------------------------------------------------------------
// Events — fed ONLY by Room.js hooks on server-observed events.
// ---------------------------------------------------------------------------
function onEvent(room, player, type, data = {}) {
  if (!room || !player || player.isBot) return false;
  if (!player.questChain) loadForPlayer(room, player);
  const state = player.questChain;
  if (state.chainComplete) return false;
  const step = _activeStep(state);
  if (!step || step.event !== type) return false;

  let advanced = false;
  if (type === 'floor_reached') {
    if (step.floorAtLeast && (data.floor || 0) >= step.floorAtLeast) {
      state.progress = step.target;
      advanced = true;
    }
  } else if (type === 'boss_phase') {
    if (step.phaseAtLeast && (data.phase || 0) >= step.phaseAtLeast) {
      state.progress = step.target;
      advanced = true;
    }
  } else {
    state.progress = Math.min(step.target, state.progress + 1);
    advanced = true;
  }
  if (!advanced) return false;

  if (state.progress >= step.target) {
    _completeStep(room, player, step);
  } else {
    _markDirty(player);
    pushState(room, player);
  }
  return true;
}

function _completeStep(room, player, step) {
  const state = player.questChain;
  state.completed.push(step.id);
  state.stepIndex += 1;
  state.progress = 0;
  const finished = state.stepIndex >= CHAIN_STEPS.length;
  state.chainComplete = finished;

  const granted = grantQuestReward(room, player, step.reward, `quest:${step.id}`);
  // Completion is a durable milestone: persist immediately, not on throttle.
  saveForPlayer(player, true);
  pushState(room, player);

  if (typeof room.broadcast === 'function') {
    const rewardText = [
      granted && granted.xp ? `+${granted.xp} XP` : null,
      granted && granted.gold ? `+${granted.gold} gold` : null,
      granted && granted.gear ? `+ ${granted.gear}` : null
    ].filter(Boolean).join(' · ');
    room.broadcast({
      type: 'quest_step_complete',
      playerId: player.id,
      playerName: player.name,
      step: { id: step.id, name: step.name },
      reward: granted,
      chainComplete: finished
    });
    room.broadcast({
      type: 'narrator_announcement',
      text: finished
        ? `🏆 ${player.name} completed the COVENANT QUEST CHAIN — ${step.name}! ${rewardText}`
        : `📜 QUEST COMPLETE: ${step.name}! ${rewardText}`,
      tone: 'hype'
    });
    if (finished) {
      room.broadcast({
        type: 'combo_alert',
        comboName: '🏆 COVENANT QUEST CHAIN COMPLETE!'
      });
    }
  }
}

module.exports = {
  CHAIN_STEPS,
  defaultChainState,
  sanitizeChainState,
  grantQuestReward,
  loadForPlayer,
  saveForPlayer,
  flushDirty,
  restoreGuest,
  onPlayerLeft,
  snapshot,
  pushState,
  onEvent
};
