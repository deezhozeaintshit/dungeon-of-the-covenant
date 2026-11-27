// AchievementSystem.js - Achievement & Progress Tracking System
// [Step 5] Content + real rewards. The engine was real but the registry was
// empty at runtime (zero register() calls; only `boss_slayer` was ever
// unlocked, with no reward). This file now ships the definitions, count-based
// progress, and a claim flow whose rewards are granted through existing,
// persistent paths only:
//   - { type: 'shards', amount } -> covenant_profile_v1 shards (the Emporium
//     currency; granted by the game app's reward handler via saveProfile()).
//   - { type: 'title', title }   -> covenant_profile_v1 title (shown on the
//     player in the snapshot `title` field and the lobby).
// In-run gold / XP are server-authoritative and have no client grant
// endpoint, so no achievement mints them — a client-side gold grant would
// be fake (the server would overwrite it on the next tick).
// Trigger sources (all verified real, see ACHIEVEMENT_DEFS[].trigger):
//   kills / boss death / warden combo_alert / loot_collected / gear_equipped
//   / floating_text forge confirms / procedural_floor_generated floorNumber
//   / snapshot gold+level / objective_complete / rift_cleared / boss death
//   (entities.js syncBoss onBossDied) / inventory_update.setBonuses.
//   NOTE: Room.generatePostGameSummary() — the only run_completed
//   broadcaster — has NO caller anywhere in the server, so run_completed
//   never fires live; boss_slayer + survivor therefore trigger off the
//   client-observable boss-death transition, and the run_completed handler
//   is kept only as a belt-and-braces path.
//   Set bonuses are REAL (systems/ItemSets.js, 3-piece sets, computed in
//   Gear._reapplyGear and broadcast in inventory_update.setBonuses) — the
//   set_bonus achievement uses that live list.

export const ACHIEVEMENT_DEFS = [
  {
    id: 'first_blood', name: 'First Blood', icon: '🩸',
    desc: 'Slay your first enemy in the dungeon.',
    target: 1, reward: { type: 'shards', amount: 25 },
    rewardText: '+25 💎 Soul Shards', trigger: 'mob kill (onMobRemoved)',
  },
  {
    id: 'slayer_100', name: 'Slayer of the Covenant', icon: '💀',
    desc: 'Slay 100 enemies across your expeditions.',
    target: 100, reward: { type: 'shards', amount: 150 },
    rewardText: '+150 💎 Soul Shards', trigger: 'mob kills (cumulative)',
  },
  {
    id: 'boss_slayer', name: 'Boss Slayer', icon: '👑',
    desc: 'Land the killing blow on Malakor, Soul-Forge Warden.',
    target: 1, reward: { type: 'shards', amount: 200, title: 'Boss Slayer' },
    rewardText: '+200 💎 Soul Shards + title "Boss Slayer"',
    trigger: 'boss death (onBossDied / run_completed)',
  },
  {
    id: 'warden_breaker', name: 'Warden Breaker', icon: '🔱',
    desc: 'Shatter a Wing Soul-Seal by slaying a Wing Warden.',
    target: 1, reward: { type: 'shards', amount: 100 },
    rewardText: '+100 💎 Soul Shards', trigger: 'combo_alert SOUL-SEAL SHATTERED',
  },
  {
    id: 'rift_walker', name: 'Rift Walker', icon: '🌀',
    desc: 'Clear your first Endless Rift tier.',
    target: 1, reward: { type: 'shards', amount: 150 },
    rewardText: '+150 💎 Soul Shards', trigger: 'rift_cleared broadcast',
  },
  {
    id: 'forge_master', name: 'Forge Master', icon: '⚒️',
    desc: 'Temper a weapon or armor at the Covenant Soul-Forge.',
    target: 1, reward: { type: 'shards', amount: 75 },
    rewardText: '+75 💎 Soul Shards', trigger: 'floating_text WEAPON/ARMOR FORGED',
  },
  {
    id: 'gold_hoarder', name: 'Gold Hoarder', icon: '💰',
    desc: 'Hold 500 gold at once in a single run.',
    target: 500, reward: { type: 'shards', amount: 100 },
    rewardText: '+100 💎 Soul Shards', trigger: 'snapshot player gold (max seen)',
  },
  {
    id: 'treasure_hunter', name: 'Treasure Hunter', icon: '📦',
    desc: 'Pick up 10 loot drops (gold, elixirs, gear, chests).',
    target: 10, reward: { type: 'shards', amount: 75 },
    rewardText: '+75 💎 Soul Shards', trigger: 'loot_collected broadcast',
  },
  {
    id: 'gear_collector', name: 'Geared Up', icon: '⚔️',
    desc: 'Equip your first piece of dungeon gear.',
    target: 1, reward: { type: 'shards', amount: 50 },
    rewardText: '+50 💎 Soul Shards', trigger: 'gear_equipped (local player)',
  },
  {
    id: 'legendary_gear', name: 'Relic-Bearer', icon: '🌟',
    desc: 'Equip a legendary or mythic item.',
    target: 1, reward: { type: 'shards', amount: 150, title: 'Relic-Bearer' },
    rewardText: '+150 💎 Soul Shards + title "Relic-Bearer"',
    trigger: 'gear_equipped legendary/mythic (local player)',
  },
  {
    id: 'set_bonus', name: 'Set in Stone', icon: '💠',
    desc: 'Activate a set bonus by equipping 2+ pieces of one item set (Blood Moon, Frozen Sanctum, or Void Sovereign).',
    target: 1, reward: { type: 'shards', amount: 150 },
    rewardText: '+150 💎 Soul Shards',
    trigger: 'inventory_update with a non-empty setBonuses list (local player)',
  },
  {
    id: 'floor_delver', name: 'Deep Delver', icon: '🗝️',
    desc: 'Reach floor 3 of the dungeon.',
    target: 3, reward: { type: 'shards', amount: 100 },
    rewardText: '+100 💎 Soul Shards', trigger: 'procedural floorNumber >= 3',
  },
  {
    id: 'survivor', name: 'Undying', icon: '🛡️',
    desc: 'Defeat the boss without dying once this run.',
    target: 1, reward: { type: 'shards', amount: 200, title: 'Undying' },
    rewardText: '+200 💎 Soul Shards + title "Undying"',
    trigger: 'boss death with 0 deaths this run (onBossDied; run_completed never broadcasts — generatePostGameSummary has no caller)',
  },
  {
    id: 'level_hero', name: 'Rising Legend', icon: '⬆️',
    desc: 'Reach level 5 in a run.',
    target: 5, reward: { type: 'shards', amount: 100 },
    rewardText: '+100 💎 Soul Shards', trigger: 'snapshot player level >= 5',
  },
  {
    id: 'objective_hero', name: 'Covenant Keeper', icon: '🏆',
    desc: 'Complete a covenant objective.',
    target: 1, reward: { type: 'shards', amount: 75 },
    rewardText: '+75 💎 Soul Shards', trigger: 'objective_complete broadcast',
  },
];

export class AchievementSystem {
  constructor() {
    this.achievements = new Map();
    this.unlocked = new Set();
    this.claimed = new Set();
    this.progress = new Map(); // id -> 0..100 percent (derived from counts)
    this.counts = new Map(); // id -> raw count towards def.target
    this.listeners = {
      onAchievementUnlocked: [],
      onProgressUpdated: []
    };
    this.rewardHandler = null; // fn(reward, def) — granted by the game app
  }

  // [Step 5] Register every shipped definition. Idempotent.
  registerDefaults() {
    for (const def of ACHIEVEMENT_DEFS) this.register(def);
    return this.achievements.size;
  }

  // Register an achievement
  register(achievement) {
    if (this.achievements.has(achievement.id)) return;
    this.achievements.set(achievement.id, {
      ...achievement,
      unlocked: false,
      unlockedAt: null,
      claimed: false,
    });
    if (!this.progress.has(achievement.id)) this.progress.set(achievement.id, 0);
    if (!this.counts.has(achievement.id)) this.counts.set(achievement.id, 0);
  }

  // The game app grants the reward (shards/title into the profile). Called
  // by claim(); also settable directly for tests.
  setRewardHandler(fn) { this.rewardHandler = typeof fn === 'function' ? fn : null; }

  // Unlock an achievement
  unlock(achievementId) {
    const achievement = this.achievements.get(achievementId);
    if (!achievement || achievement.unlocked) return false;

    achievement.unlocked = true;
    achievement.unlockedAt = Date.now();
    this.unlocked.add(achievementId);
    this.progress.set(achievementId, 100);
    if (achievement.target) this.counts.set(achievementId, achievement.target);

    this.notifyListeners('onAchievementUnlocked', achievement);
    this.saveProgress();
    return true;
  }

  // Update progress towards an achievement (percent-based, legacy API).
  updateProgress(achievementId, amount) {
    const achievement = this.achievements.get(achievementId);
    if (!achievement || achievement.unlocked) return;

    const current = this.progress.get(achievementId) || 0;
    const newValue = Math.min(100, current + amount);
    this.progress.set(achievementId, newValue);

    // Auto-unlock at 100%
    if (newValue >= 100) {
      this.unlock(achievementId);
    } else {
      this.notifyListeners('onProgressUpdated', { id: achievementId, progress: newValue });
    }
  }

  // [Step 5] Count-based progress: add n towards def.target. Unlocks at target.
  addCount(achievementId, n = 1) {
    const achievement = this.achievements.get(achievementId);
    if (!achievement || achievement.unlocked) return false;
    const target = achievement.target || 1;
    const next = Math.min(target, (this.counts.get(achievementId) || 0) + n);
    return this.setCount(achievementId, next);
  }

  // [Step 5] Set the raw count (used for max-seen values: gold, level, floor).
  setCount(achievementId, n) {
    const achievement = this.achievements.get(achievementId);
    if (!achievement || achievement.unlocked) return false;
    const target = achievement.target || 1;
    const clamped = Math.max(0, Math.min(target, n));
    this.counts.set(achievementId, clamped);
    // Floor, not round: 499/500 must show 99%, never 100% while locked.
    const pct = clamped >= target ? 100 : Math.floor((clamped / target) * 100);
    this.progress.set(achievementId, pct);
    if (clamped >= target) {
      this.unlock(achievementId);
      return true;
    }
    this.notifyListeners('onProgressUpdated', { id: achievementId, progress: pct });
    this.saveProgress();
    return false;
  }

  // [Step 5] Claim an unlocked reward. Grants exactly once: the reward
  // handler runs (shards/title into the persistent profile) and only then
  // is the achievement marked claimed + persisted. Returns the reward or null.
  claim(achievementId) {
    const achievement = this.achievements.get(achievementId);
    if (!achievement || !achievement.unlocked || achievement.claimed) return null;
    const reward = achievement.reward || null;
    if (this.rewardHandler) {
      try { this.rewardHandler(reward, achievement); }
      catch (e) { console.error('AchievementSystem: reward handler threw:', e); return null; }
    }
    achievement.claimed = true;
    this.claimed.add(achievementId);
    this.saveProgress();
    return reward;
  }

  isClaimed(achievementId) { return this.claimed.has(achievementId); }
  getCount(achievementId) { return this.counts.get(achievementId) || 0; }

  // Get achievement by ID
  get(achievementId) {
    return this.achievements.get(achievementId);
  }

  // Get all achievements
  getAll() {
    return Array.from(this.achievements.values());
  }

  // Get unlocked achievements
  getUnlocked() {
    return Array.from(this.unlocked);
  }

  // Unclaimed-but-unlocked achievements (reward waiting in the panel).
  getUnclaimed() {
    return this.getAll().filter(a => a.unlocked && !a.claimed);
  }

  // Get progress percentage
  getProgress(achievementId) {
    return this.progress.get(achievementId) || 0;
  }

  // Get total achievements unlocked
  getTotalUnlocked() {
    return this.unlocked.size;
  }

  // Get total achievements
  getTotal() {
    return this.achievements.size;
  }

  // Calculate completion percentage
  getCompletionPercentage() {
    if (this.achievements.size === 0) return 0;
    return (this.unlocked.size / this.achievements.size) * 100;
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
          console.error('AchievementSystem: Listener error:', error);
        }
      }
    }
  }

  // Save progress to localStorage
  saveProgress() {
    try {
      const data = {
        unlocked: Array.from(this.unlocked),
        claimed: Array.from(this.claimed),
        progress: Object.fromEntries(this.progress),
        counts: Object.fromEntries(this.counts),
        timestamp: Date.now()
      };
      localStorage.setItem('rpg_achievements', JSON.stringify(data));
    } catch (e) {
      console.warn('AchievementSystem: Failed to save progress:', e);
    }
  }

  // Load progress from localStorage
  loadProgress() {
    try {
      const raw = localStorage.getItem('rpg_achievements');
      if (!raw) return;

      const data = JSON.parse(raw);
      this.unlocked = new Set(data.unlocked || []);
      this.claimed = new Set(data.claimed || []);

      for (const [id, progress] of Object.entries(data.progress || {})) {
        this.progress.set(id, progress);
        if (progress >= 100) {
          const achievement = this.achievements.get(id);
          if (achievement) {
            achievement.unlocked = true;
            achievement.unlockedAt = data.timestamp;
          }
        }
      }
      for (const [id, count] of Object.entries(data.counts || {})) {
        this.counts.set(id, count);
      }
      for (const id of this.claimed) {
        const achievement = this.achievements.get(id);
        if (achievement) achievement.claimed = true;
      }
    } catch (e) {
      console.warn('AchievementSystem: Failed to load progress:', e);
    }
  }

  // Reset all progress
  reset() {
    this.unlocked.clear();
    this.claimed.clear();
    this.progress.clear();
    this.counts.clear();
    for (const [id, achievement] of this.achievements) {
      achievement.unlocked = false;
      achievement.unlockedAt = null;
      achievement.claimed = false;
      this.progress.set(id, 0);
      this.counts.set(id, 0);
    }
    this.saveProgress();
  }
}
