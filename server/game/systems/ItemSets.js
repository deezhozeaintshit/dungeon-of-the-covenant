// systems/ItemSets.js — ITEM SET BONUSES (Step 5, loot depth).
// ============================================================================
// Three 3-piece sets. A set piece is a normal generated item (LootGenerator
// rolls it) that also carries setId/setName. Bonuses are computed purely from
// the currently equipped items, so they apply on equip and vanish on unequip
// with no stored state — Gear._reapplyGear folds them into gearBonus, which
// is exactly subtracted before the next reapply (no stat creep, no drift).
//
// All bonus stats use the existing STAT_KEYS paths (damageBuff, maxHp,
// critChance, lifesteal, cooldownHaste, armor, resistAll), so they flow
// through the same combat/stat code as affixes.

'use strict';

const STAT_KEYS = ['damageBuff', 'maxHp', 'critChance', 'lifesteal', 'cooldownHaste', 'armor', 'resistAll'];

const ITEM_SETS = {
  blood_moon: {
    id: 'blood_moon',
    name: 'Covenant of the Blood Moon',
    color: '#c0392b',
    pieces: {
      weapon: 'Blood Moon Greatreaver',
      armor: 'Blood Moon Dreadplate',
      relic: 'Blood Moon Signet'
    },
    bonus2: { lifesteal: 0.10 },
    bonus2Desc: '2 pieces: +10% Lifesteal',
    bonus3: { damageBuff: 0.25, maxHp: 150 },
    bonus3Desc: '3 pieces: +25% Attack Power, +150 Max HP'
  },
  frozen_sanctum: {
    id: 'frozen_sanctum',
    name: 'Vestments of the Frozen Sanctum',
    color: '#7fd4ff',
    pieces: {
      weapon: 'Rimebound Sanctum Staff',
      armor: 'Sanctum Frostplate',
      relic: 'Sanctum Glacial Sigil'
    },
    bonus2: { armor: 20, resistAll: 0.05 },
    bonus2Desc: '2 pieces: +20 Armor, +5% All Resist',
    bonus3: { cooldownHaste: 0.30, maxHp: 200 },
    bonus3Desc: '3 pieces: +30% Cooldown Haste, +200 Max HP'
  },
  void_sovereign: {
    id: 'void_sovereign',
    name: 'Regalia of the Void Sovereign',
    color: '#b845ff',
    pieces: {
      weapon: 'Void Sovereign Blade',
      armor: 'Void Sovereign Mantle',
      relic: 'Void Sovereign Crown'
    },
    bonus2: { critChance: 0.10 },
    bonus2Desc: '2 pieces: +10% Crit Chance',
    bonus3: { damageBuff: 0.20, cooldownHaste: 0.15 },
    bonus3Desc: '3 pieces: +20% Attack Power, +15% Cooldown Haste'
  }
};

const SET_IDS = new Set(Object.keys(ITEM_SETS));
const SET_PIECE_COUNT = 3;

function isSetId(id) {
  return typeof id === 'string' && SET_IDS.has(id);
}

function getSet(id) {
  return isSetId(id) ? ITEM_SETS[id] : null;
}

// Piece display name for a set + slot (used by LootGenerator).
function pieceNameFor(setId, slot) {
  const set = getSet(setId);
  if (!set) return null;
  return set.pieces[slot] || null;
}

// Count equipped pieces per set and sum the active bonuses.
// equipped: { weapon, armor, relic } of item objects (or nulls).
// Returns { bonus: {stat: value}, active: [{ setId, name, color, pieces,
// total, bonuses: [desc, ...] }] } — active only lists sets with >= 2.
function computeSetBonuses(equipped) {
  const bonus = {};
  for (const k of STAT_KEYS) bonus[k] = 0;
  const counts = {};
  const owned = equipped || {};
  for (const slot of ['weapon', 'armor', 'relic']) {
    const item = owned[slot];
    if (item && isSetId(item.setId)) counts[item.setId] = (counts[item.setId] || 0) + 1;
  }
  const active = [];
  for (const [setId, n] of Object.entries(counts)) {
    if (n < 2) continue;
    const set = ITEM_SETS[setId];
    const descs = [];
    const apply = (src) => {
      for (const k of STAT_KEYS) {
        if (src[k]) bonus[k] += src[k];
      }
    };
    apply(set.bonus2);
    descs.push(set.bonus2Desc);
    if (n >= SET_PIECE_COUNT) {
      apply(set.bonus3);
      descs.push(set.bonus3Desc);
    }
    active.push({ setId, name: set.name, color: set.color, pieces: n, total: SET_PIECE_COUNT, bonuses: descs });
  }
  for (const k of STAT_KEYS) {
    bonus[k] = (k === 'maxHp' || k === 'armor') ? Math.round(bonus[k]) : +bonus[k].toFixed(2);
  }
  return { bonus, active };
}

// Pieces owned (equipped + backpack) per set, for the item UI count display.
// items: array of item objects (inventory + equipped values).
function ownedCounts(items) {
  const counts = {};
  for (const it of items || []) {
    if (it && isSetId(it.setId)) counts[it.setId] = (counts[it.setId] || 0) + 1;
  }
  return counts;
}

module.exports = {
  ITEM_SETS,
  SET_IDS,
  SET_PIECE_COUNT,
  STAT_KEYS,
  isSetId,
  getSet,
  pieceNameFor,
  computeSetBonuses,
  ownedCounts
};
