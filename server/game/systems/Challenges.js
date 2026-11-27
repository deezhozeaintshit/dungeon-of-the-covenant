// server/game/systems/Challenges.js — STEP 5 (systems): daily / weekly challenges.
//
// A real rotating challenge list: 3 daily + 3 weekly, picked deterministically
// from fixed pools by a sha256 seed of the date / ISO week id (the same
// pattern SeasonService.dailySeedFor uses for the Daily Delve), so every
// player sees the same challenges on the same day/week with no shared state.
//
// Progress is per-player, fed ONLY by the same server-observed event stream
// as the quest chain (Room.js hooks). Rewards use the existing paths via
// QuestChain.grantQuestReward (run XP, run gold, gear bounty) — no new
// currency. State persists to profile.meta.challenges for linked accounts
// (same atomic save as the quest chain); guests mirror to localStorage and
// may restore via `quest_restore` (guest-only, sanitized, ignored for
// accounts). A challenge list whose date/week has rolled over resets to the
// new rotation — expiry is shown to the client as ms until reset.

'use strict';

const crypto = require('crypto');
const authService = require('../../authService');
const QuestChain = require('./QuestChain');
const SeasonService = require('./SeasonService');

const META_KEY = 'challenges';
const SAVE_THROTTLE_MS = 10000;
const DAILY_COUNT = 3;
const WEEKLY_COUNT = 3;

// Covenant timezone matches SeasonService: "today" is the player's wall clock.
const TZ = SeasonService.SEASON_TZ || 'America/Chicago';

// ---------------------------------------------------------------------------
// Pools. Events are the Room.js quest-event names; targets are per period.
// ---------------------------------------------------------------------------
const DAILY_POOL = [
  { id: 'd_slay_20', name: 'Covenant Cull', description: 'Slay 20 foes before the day ends.', event: 'enemy_killed', target: 20, reward: { xp: 250, gold: 100 } },
  { id: 'd_slay_elites', name: 'Elite Hunt', description: 'Slay 3 elite foes.', event: 'enemy_killed', target: 3, eliteOnly: true, reward: { xp: 300, gold: 150 } },
  { id: 'd_chests', name: 'Grave Robber', description: 'Open 2 treasure chests.', event: 'chest_opened', target: 2, reward: { xp: 200, gold: 100 } },
  { id: 'd_warden', name: 'Warden Bounty', description: 'Defeat a Wing Warden.', event: 'warden_slain', target: 1, reward: { xp: 400, gold: 200 } },
  { id: 'd_forge', name: 'Spark of the Forge', description: 'Forge-upgrade your weapon or armor.', event: 'forge_upgrade', target: 1, reward: { xp: 250, gold: 150 } },
  { id: 'd_floor2', name: 'Deeper Still', description: 'Reach floor 2.', event: 'floor_reached', target: 1, floorAtLeast: 2, reward: { xp: 250, gold: 150 } },
  { id: 'd_boss_phase', name: 'Crack the Crown', description: 'Drive a boss into its second phase.', event: 'boss_phase', target: 1, phaseAtLeast: 2, reward: { xp: 400, gold: 200 } },
  { id: 'd_boss', name: 'Kingslayer', description: 'Defeat a boss.', event: 'boss_slain', target: 1, reward: { xp: 600, gold: 300, gear: 'boss' } },
  { id: 'd_slay_50', name: 'Relentless', description: 'Slay 50 foes.', event: 'enemy_killed', target: 50, reward: { xp: 400, gold: 200 } },
  { id: 'd_rift', name: 'Beyond the Veil', description: 'Clear an Endless Rift tier.', event: 'rift_cleared', target: 1, reward: { xp: 500, gold: 250, gear: 'elite' } }
];

const WEEKLY_POOL = [
  { id: 'w_slay_150', name: 'War of Attrition', description: 'Slay 150 foes this week.', event: 'enemy_killed', target: 150, reward: { xp: 800, gold: 400 } },
  { id: 'w_wardens_5', name: 'Warden Exterminator', description: 'Defeat 5 Wing Wardens this week.', event: 'warden_slain', target: 5, reward: { xp: 900, gold: 400, gear: 'elite' } },
  { id: 'w_chests_10', name: 'Tomb Raider', description: 'Open 10 treasure chests this week.', event: 'chest_opened', target: 10, reward: { xp: 700, gold: 350 } },
  { id: 'w_floors_10', name: 'Descent', description: 'Descend 10 floors this week.', event: 'floor_reached', target: 10, reward: { xp: 800, gold: 400 } },
  { id: 'w_bosses_3', name: 'Thronebreaker', description: 'Defeat 3 bosses this week.', event: 'boss_slain', target: 3, reward: { xp: 1200, gold: 500, gear: 'boss' } },
  { id: 'w_forge_5', name: 'Master Smith', description: 'Forge-upgrade 5 times this week.', event: 'forge_upgrade', target: 5, reward: { xp: 700, gold: 350 } },
  { id: 'w_rifts_3', name: 'Riftmaster', description: 'Clear 3 Endless Rift tiers this week.', event: 'rift_cleared', target: 3, reward: { xp: 1000, gold: 500, gear: 'boss' } },
  { id: 'w_elites_15', name: 'Elite Eradication', description: 'Slay 15 elite foes this week.', event: 'enemy_killed', target: 15, eliteOnly: true, reward: { xp: 900, gold: 400, gear: 'elite' } }
];

// ---------------------------------------------------------------------------
// Deterministic rotation — same seed, same picks, every machine, no state.
// ---------------------------------------------------------------------------
function mulberry32(seedInt) {
  let a = seedInt >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededPick(seedStr, pool, count) {
  const hash = crypto.createHash('sha256').update(seedStr).digest();
  const rng = mulberry32(hash.readUInt32BE(0));
  const idxs = pool.map((_, i) => i);
  const picked = [];
  for (let n = 0; n < count && idxs.length > 0; n++) {
    const j = Math.floor(rng() * idxs.length);
    picked.push(pool[idxs.splice(j, 1)[0]]);
  }
  return picked;
}

function dailyDefsFor(dateStr) {
  return seededPick(`covenant-daily-challenge|${dateStr}`, DAILY_POOL, DAILY_COUNT);
}

function weeklyDefsFor(weekId) {
  return seededPick(`covenant-weekly-challenge|${weekId}`, WEEKLY_POOL, WEEKLY_COUNT);
}

// ---------------------------------------------------------------------------
// Expiry — ms until the next covenant-midnight (daily) / Monday midnight
// (weekly), computed from the wall clock in the covenant timezone.
// ---------------------------------------------------------------------------
function _tzParts(date, tz = TZ) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour: 'numeric', minute: 'numeric', second: 'numeric',
    weekday: 'short', hourCycle: 'h23'
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return parts;
}

function msUntilDailyReset(now = new Date()) {
  const p = _tzParts(now);
  const h = Number(p.hour) || 0, m = Number(p.minute) || 0, s = Number(p.second) || 0;
  return ((23 - h) * 3600 + (59 - m) * 60 + (60 - s)) * 1000;
}

function msUntilWeeklyReset(now = new Date()) {
  const p = _tzParts(now);
  const dayNum = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday] || 1;
  let days = (8 - dayNum) % 7;
  if (days === 0) days = 7;
  return (days - 1) * 86400000 + msUntilDailyReset(now);
}

// ---------------------------------------------------------------------------
// Per-player state. A list is fresh for exactly one period; on rollover the
// stored list is replaced by the new rotation (progress does not carry).
// ---------------------------------------------------------------------------
function _freshList(defs) {
  return defs.map(d => ({ id: d.id, progress: 0, state: 'active' }));
}

function defaultChallengesState(now = new Date()) {
  const date = SeasonService.dateStrFor(now);
  const weekId = SeasonService.weekIdFor(now);
  return {
    daily: { date, items: _freshList(dailyDefsFor(date)) },
    weekly: { weekId, items: _freshList(weeklyDefsFor(weekId)) }
  };
}

function _poolById(pool) {
  const m = {};
  for (const d of pool) m[d.id] = d;
  return m;
}

function sanitizeChallengesState(raw, now = new Date()) {
  const fresh = defaultChallengesState(now);
  if (!raw || typeof raw !== 'object') return fresh;
  const out = { daily: fresh.daily, weekly: fresh.weekly };
  const date = SeasonService.dateStrFor(now);
  const weekId = SeasonService.weekIdFor(now);
  if (raw.daily && raw.daily.date === date && Array.isArray(raw.daily.items)) {
    const defs = _poolById(dailyDefsFor(date));
    const items = raw.daily.items
      .filter(it => it && defs[it.id])
      .map(it => ({
        id: it.id,
        progress: Math.floor(Math.max(0, Math.min(defs[it.id].target, Number(it.progress) || 0))),
        state: it.state === 'complete' ? 'complete' : 'active'
      }));
    if (items.length === DAILY_COUNT) out.daily = { date, items };
  }
  if (raw.weekly && raw.weekly.weekId === weekId && Array.isArray(raw.weekly.items)) {
    const defs = _poolById(weeklyDefsFor(weekId));
    const items = raw.weekly.items
      .filter(it => it && defs[it.id])
      .map(it => ({
        id: it.id,
        progress: Math.floor(Math.max(0, Math.min(defs[it.id].target, Number(it.progress) || 0))),
        state: it.state === 'complete' ? 'complete' : 'active'
      }));
    if (items.length === WEEKLY_COUNT) out.weekly = { weekId, items };
  }
  return out;
}

// Roll a stored state forward to the current period (no-op when current).
function ensureCurrent(state, now = new Date()) {
  if (!state || typeof state !== 'object') return defaultChallengesState(now);
  const date = SeasonService.dateStrFor(now);
  const weekId = SeasonService.weekIdFor(now);
  let changed = false;
  if (!state.daily || state.daily.date !== date) {
    state.daily = { date, items: _freshList(dailyDefsFor(date)) };
    changed = true;
  }
  if (!state.weekly || state.weekly.weekId !== weekId) {
    state.weekly = { weekId, items: _freshList(weeklyDefsFor(weekId)) };
    changed = true;
  }
  state._rolled = changed;
  return state;
}

// ---------------------------------------------------------------------------
// Persistence — same pattern as QuestChain (profile.meta.challenges).
// ---------------------------------------------------------------------------
function _profileFor(player) {
  if (!player || !player.accountUsername) return null;
  try { return authService.getProfileByUsername(player.accountUsername); }
  catch (e) { return null; }
}

function _markDirty(player) {
  if (player) player._challengesDirty = true;
}

function saveForPlayer(player, force = false) {
  if (!player || !player.accountUsername) return false;
  const profile = _profileFor(player);
  if (!profile || !player.challenges) return false;
  const now = Date.now();
  if (!force && player._challengesLastSave && (now - player._challengesLastSave) < SAVE_THROTTLE_MS) {
    _markDirty(player);
    return false;
  }
  try {
    if (!profile.meta || typeof profile.meta !== 'object') profile.meta = {};
    const clean = JSON.parse(JSON.stringify(player.challenges));
    delete clean._rolled; // internal rollover flag, never persisted
    profile.meta[META_KEY] = clean;
    authService.saveAccounts();
    player._challengesLastSave = now;
    player._challengesDirty = false;
    return true;
  } catch (e) {
    _markDirty(player);
    return false;
  }
}

function flushDirty(room) {
  if (!room || !room.players) return;
  for (const player of Object.values(room.players)) {
    if (player && player._challengesDirty && !player.isBot) saveForPlayer(player, false);
  }
}

function loadForPlayer(room, player) {
  if (!player) return defaultChallengesState();
  let state = defaultChallengesState();
  if (player.accountUsername) {
    const profile = _profileFor(player);
    if (profile && profile.meta) state = sanitizeChallengesState(profile.meta[META_KEY]);
  }
  player.challenges = ensureCurrent(state);
  player._challengesDirty = false;
  player._challengesLastSave = 0;
  return player.challenges;
}

function restoreGuest(room, player, rawChallenges) {
  if (!room || !player || player.isBot || player.accountUsername) return false;
  const incoming = sanitizeChallengesState(rawChallenges);
  const current = ensureCurrent(player.challenges || defaultChallengesState());
  // Guest restore only fills progress the live room has not already earned
  // (a rejoin must never rewind in-room progress).
  let changed = false;
  for (const key of ['daily', 'weekly']) {
    if (key === 'daily' && incoming.daily.date !== current.daily.date) continue;
    if (key === 'weekly' && incoming.weekly.weekId !== current.weekly.weekId) continue;
    for (const inc of incoming[key].items) {
      const cur = current[key].items.find(i => i.id === inc.id);
      if (!cur) continue;
      if (inc.state === 'complete' && cur.state !== 'complete') {
        cur.progress = inc.progress; cur.state = 'complete'; changed = true;
      } else if (inc.progress > cur.progress && cur.state === 'active') {
        cur.progress = inc.progress; changed = true;
      }
    }
  }
  if (changed) pushState(room, player);
  return changed;
}

function onPlayerLeft(room, playerId) {
  const player = room && room.players ? room.players[playerId] : null;
  if (player && player._challengesDirty) saveForPlayer(player, true);
}

// ---------------------------------------------------------------------------
// Snapshot + network push.
// ---------------------------------------------------------------------------
function snapshot(player) {
  const state = ensureCurrent((player && player.challenges) || defaultChallengesState());
  delete state._rolled; // rollover flag is internal; never persist or send it
  const build = (list, defs) => {
    const byId = _poolById(defs);
    return list.items.map(it => {
      const d = byId[it.id];
      return {
        id: it.id, name: d.name, description: d.description, event: d.event,
        target: d.target, progress: it.progress, state: it.state,
        reward: { ...d.reward }
      };
    });
  };
  return {
    daily: {
      date: state.daily.date,
      resetInMs: msUntilDailyReset(),
      items: build(state.daily, dailyDefsFor(state.daily.date))
    },
    weekly: {
      weekId: state.weekly.weekId,
      resetInMs: msUntilWeeklyReset(),
      items: build(state.weekly, weeklyDefsFor(state.weekly.weekId))
    }
  };
}

function pushState(room, player) {
  if (!room || !player || typeof room.broadcast !== 'function') return;
  room.broadcast({ type: 'challenges_update', playerId: player.id, ...snapshot(player) });
}

// ---------------------------------------------------------------------------
// Events — same server-observed stream as the quest chain.
// ---------------------------------------------------------------------------
function onEvent(room, player, type, data = {}) {
  if (!room || !player || player.isBot) return false;
  if (!player.challenges) loadForPlayer(room, player);
  const state = ensureCurrent(player.challenges);
  let changed = false;
  let rolled = state._rolled;
  delete state._rolled;

  for (const key of ['daily', 'weekly']) {
    const defs = _poolById(key === 'daily' ? DAILY_POOL : WEEKLY_POOL);
    for (const item of state[key].items) {
      if (item.state !== 'active') continue;
      const def = defs[item.id];
      if (!def || def.event !== type) continue;
      if (def.eliteOnly && !data.isElite && type === 'enemy_killed') continue;
      if (def.floorAtLeast && (data.floor || 0) < def.floorAtLeast) continue;
      if (def.phaseAtLeast && (data.phase || 0) < def.phaseAtLeast) continue;
      item.progress = Math.min(def.target, item.progress + 1);
      changed = true;
      if (item.progress >= def.target) _completeChallenge(room, player, key, item, def);
    }
  }
  if (changed || rolled) {
    _markDirty(player);
    pushState(room, player);
  }
  return changed;
}

function _completeChallenge(room, player, period, item, def) {
  item.state = 'complete';
  const granted = QuestChain.grantQuestReward(room, player, def.reward, `challenge:${period}:${def.id}`);
  // Completion is a durable milestone: persist immediately.
  saveForPlayer(player, true);
  if (typeof room.broadcast === 'function') {
    const rewardText = [
      granted && granted.xp ? `+${granted.xp} XP` : null,
      granted && granted.gold ? `+${granted.gold} gold` : null,
      granted && granted.gear ? `+ ${granted.gear}` : null
    ].filter(Boolean).join(' · ');
    room.broadcast({
      type: 'challenge_complete',
      playerId: player.id,
      playerName: player.name,
      period,
      challenge: { id: def.id, name: def.name },
      reward: granted
    });
    room.broadcast({
      type: 'narrator_announcement',
      text: `🎯 ${period === 'daily' ? 'DAILY' : 'WEEKLY'} CHALLENGE COMPLETE: ${def.name}! ${rewardText}`,
      tone: 'hype'
    });
  }
}

module.exports = {
  DAILY_POOL,
  WEEKLY_POOL,
  DAILY_COUNT,
  WEEKLY_COUNT,
  dailyDefsFor,
  weeklyDefsFor,
  msUntilDailyReset,
  msUntilWeeklyReset,
  defaultChallengesState,
  sanitizeChallengesState,
  ensureCurrent,
  loadForPlayer,
  saveForPlayer,
  flushDirty,
  restoreGuest,
  onPlayerLeft,
  snapshot,
  pushState,
  onEvent
};
