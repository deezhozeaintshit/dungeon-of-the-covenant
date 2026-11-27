// systems/Crafting.js — THE COVENANT SOUL-FORGE, crafting station (Step 5).
// ============================================================================
// Turns the Forge from a flat gold sink into real crafting. One material:
//
//   Covenant Shards — the ONLY crafting material. Single source: salvaging
//   unwanted gear (rarity + gearScore scaled, set pieces pay +50%).
//   Single sinks: the three recipes below. No free recipes, no placeholder
//   outputs. Shards + gold are both charged server-side, before the output
//   is granted; a failed validation charges nothing.
//
// Recipes:
//   temper_weapon — equipped weapon +10% Attack Power, +1 Forge Rank (max 5).
//   brew_elixir  — craft 1 Elixir of Mending (usable consumable, heals 50%
//                  max HP, cap 5 carried). Use via craftAction 'use_elixir'.
//   reroll_affix — re-roll ONE random affix on the equipped weapon from the
//                  real prefix/suffix pools, scaled like a fresh drop.
//
// Shards and elixirs are run currencies (like expedition gold): they live on
// the player object for the run and ride the tick snapshot via
// snapshotFields() so the Forge panel can display them. They are NOT
// persisted to the account — the account-persistent store is the stash
// (systems/Stash.js). The old flat forgeUpgrade handler in Room.js is left
// untouched for backward compatibility; the new panel no longer calls it.

'use strict';

const Health = require('./Health');
const Gear = require('./Gear');
const LootGenerator = require('../LootGenerator');

const MATERIAL_NAME = 'Covenant Shards';
const MATERIAL_ID = 'covenant_shard';

const SALVAGE_BASE = { common: 2, uncommon: 4, rare: 8, epic: 15, legendary: 25, mythic: 40 };
const ELIXIR_CAP = 5;
const TEMPER_MAX_RANK = 5;

// Every recipe costs shards AND gold. Nothing is free.
const RECIPES = {
  temper_weapon: {
    id: 'temper_weapon',
    name: 'Temper Weapon',
    desc: 'Equipped weapon: +10% Attack Power, +1 Forge Rank (max 5).',
    shards: 40,
    gold: 100
  },
  brew_elixir: {
    id: 'brew_elixir',
    name: 'Brew Elixir of Mending',
    desc: 'Craft 1 Elixir of Mending — heals 50% max HP when used (carry max 5).',
    shards: 15,
    gold: 40
  },
  reroll_affix: {
    id: 'reroll_affix',
    name: "Re-roll Weapon Affix",
    desc: 'Re-roll one random affix on the equipped weapon from the true affix pools.',
    shards: 25,
    gold: 60
  }
};

function ensureCrafting(player) {
  if (!player || typeof player !== 'object') return null;
  if (typeof player.craftShards !== 'number' || player.craftShards < 0) player.craftShards = 0;
  if (!player.consumables || typeof player.consumables !== 'object') player.consumables = { elixirs: 0 };
  if (typeof player.consumables.elixirs !== 'number' || player.consumables.elixirs < 0) {
    player.consumables.elixirs = 0;
  }
  return player;
}

function snapshotFields(player) {
  ensureCrafting(player);
  return {
    craftShards: player.craftShards || 0,
    elixirs: (player.consumables && player.consumables.elixirs) || 0
  };
}

function _error(room, player, message) {
  room.broadcast({ type: 'gear_error', playerId: player.id, message });
  return { ok: false, reason: message };
}

function _float(room, player, text, style = 'combo') {
  room.broadcast({ type: 'floating_text', text, x: player.x, z: player.z, style });
}

function sendCraftUpdate(room, player, message) {
  if (!room || !player) return;
  ensureCrafting(player);
  room.broadcast({
    type: 'craft_update',
    playerId: player.id,
    craftShards: player.craftShards,
    elixirs: player.consumables.elixirs,
    gold: (player.stats && player.stats.goldCollected) || 0,
    message: message || null
  });
}

// Salvage yield: rarity base + 1 per 150 gearScore, set pieces pay +50%.
// Pure function of the item — harness-testable without a room.
function salvageYield(item) {
  if (!item || typeof item !== 'object') return 0;
  const base = SALVAGE_BASE[item.rarity] || SALVAGE_BASE.common;
  const gsBonus = Math.floor((Number(item.gearScore) || 0) / 150);
  let yield_ = base + gsBonus;
  if (item.setId) yield_ = Math.round(yield_ * 1.5);
  return Math.max(1, yield_);
}

// Salvage an INVENTORY item (never an equipped one — unequip it first).
// Validates ownership server-side; the client sends only an itemId.
function salvageItem(room, playerId, itemId) {
  const player = room && room.players ? room.players[playerId] : null;
  if (!player) return { ok: false, reason: 'Player not found.' };
  if (player.isDead) return _error(room, player, 'Cannot salvage while dead.');
  Gear.initPlayer(player);
  ensureCrafting(player);
  const idx = player.inventory.findIndex(i => i.id === String(itemId || ''));
  if (idx < 0) {
    const equipped = Object.values(player.equipped || {}).some(i => i && i.id === String(itemId || ''));
    if (equipped) return _error(room, player, 'Unequip it first — equipped gear cannot be salvaged.');
    return _error(room, player, 'Item not in your backpack.');
  }
  const item = player.inventory[idx];
  const gained = salvageYield(item);
  player.inventory.splice(idx, 1);
  player.craftShards += gained;
  Gear.sendInventoryUpdate(room, player);
  _float(room, player, `🔷 Salvaged ${item.name} → +${gained} ${MATERIAL_NAME}`, 'info');
  sendCraftUpdate(room, player, `Salvaged ${item.name} for +${gained} ${MATERIAL_NAME}.`);
  return { ok: true, item, gained };
}

// Re-roll value for one stat, from the real affix pools, scaled exactly like
// a fresh LootGenerator drop of the same rarity/floor.
function _rerollValue(item, statKey) {
  const pools = [...(LootGenerator.PREFIXES || []), ...(LootGenerator.SUFFIXES || [])]
    .filter(a => a.stat === statKey);
  if (!pools.length) return null;
  const affix = pools[Math.floor(Math.random() * pools.length)];
  const rarityRec = (LootGenerator.RARITIES || []).find(r => r.id === item.rarity);
  const mult = (rarityRec && rarityRec.mult) || 1;
  const floor = Math.max(1, Math.floor(Number(item.floor) || 1));
  const scale = mult * (1 + (floor - 1) * 0.18);
  const sqrtScale = Math.sqrt(scale);
  const flatStats = new Set(['damageBuff', 'maxHp', 'armor']);
  const raw = affix.val * (flatStats.has(statKey) ? scale : sqrtScale);
  return statKey === 'maxHp' || statKey === 'armor' ? Math.round(raw) : +raw.toFixed(2);
}

function _charge(room, player, recipe) {
  const gold = (player.stats && player.stats.goldCollected) || 0;
  if (player.craftShards < recipe.shards) {
    return _error(room, player, `Need ${recipe.shards} ${MATERIAL_NAME} (have ${player.craftShards}). Salvage unwanted gear.`);
  }
  if (gold < recipe.gold) {
    return _error(room, player, `Need ${recipe.gold} gold (have ${gold}).`);
  }
  player.craftShards -= recipe.shards;
  player.stats.goldCollected -= recipe.gold;
  return { ok: true };
}

// --- Recipes ---------------------------------------------------------------

function _temperWeapon(room, player) {
  const weapon = player.equipped && player.equipped.weapon;
  if (!weapon) return _error(room, player, 'No weapon equipped to temper.');
  const rank = Number(weapon.forgeLevel || 0);
  if (rank >= TEMPER_MAX_RANK) return _error(room, player, `Weapon is already at max Forge Rank ${TEMPER_MAX_RANK}.`);
  const paid = _charge(room, player, RECIPES.temper_weapon);
  if (!paid.ok) return paid;
  weapon.stats.damageBuff = +((Number(weapon.stats.damageBuff) || 0) + 0.10).toFixed(2);
  weapon.forgeLevel = rank + 1;
  weapon.gearScore = LootGenerator.gearScoreFor(weapon.stats);
  weapon.summary = Gear.summarizeStats(weapon.stats);
  Gear.reapplyGear(room, player);
  Gear.sendInventoryUpdate(room, player);
  _float(room, player, `⚒️ ${weapon.name} tempered to Rank ${weapon.forgeLevel} (+10% DMG)`);
  sendCraftUpdate(room, player, `${weapon.name} tempered to Forge Rank ${weapon.forgeLevel}.`);
  return { ok: true, item: weapon };
}

function _brewElixir(room, player) {
  if (player.consumables.elixirs >= ELIXIR_CAP) {
    return _error(room, player, `Already carrying the max ${ELIXIR_CAP} Elixirs of Mending.`);
  }
  const paid = _charge(room, player, RECIPES.brew_elixir);
  if (!paid.ok) return paid;
  player.consumables.elixirs += 1;
  _float(room, player, `🧪 Brewed an Elixir of Mending (${player.consumables.elixirs}/${ELIXIR_CAP})`, 'heal');
  sendCraftUpdate(room, player, `Brewed an Elixir of Mending (${player.consumables.elixirs}/${ELIXIR_CAP} carried).`);
  return { ok: true, elixirs: player.consumables.elixirs };
}

function _rerollAffix(room, player) {
  const weapon = player.equipped && player.equipped.weapon;
  if (!weapon) return _error(room, player, 'No weapon equipped to re-roll.');
  const rollable = Gear.STAT_KEYS.filter(k => (Number(weapon.stats[k]) || 0) > 0);
  if (!rollable.length) return _error(room, player, 'Weapon has no affix to re-roll.');
  const paid = _charge(room, player, RECIPES.reroll_affix);
  if (!paid.ok) return paid;
  const statKey = rollable[Math.floor(Math.random() * rollable.length)];
  const oldVal = weapon.stats[statKey];
  const newVal = _rerollValue(weapon, statKey);
  if (newVal === null) {
    // Refund — the roll pool failed, the player pays nothing.
    player.craftShards += RECIPES.reroll_affix.shards;
    player.stats.goldCollected += RECIPES.reroll_affix.gold;
    return _error(room, player, 'The forge sputters — no affix pool for that stat. Costs refunded.');
  }
  weapon.stats[statKey] = newVal;
  weapon.gearScore = LootGenerator.gearScoreFor(weapon.stats);
  weapon.summary = Gear.summarizeStats(weapon.stats);
  Gear.reapplyGear(room, player);
  Gear.sendInventoryUpdate(room, player);
  _float(room, player, `🎲 Re-rolled ${statKey} on ${weapon.name}: ${oldVal} → ${newVal}`);
  sendCraftUpdate(room, player, `Re-rolled ${statKey} on ${weapon.name} (${oldVal} → ${newVal}).`);
  return { ok: true, item: weapon, statKey, oldVal, newVal };
}

function _useElixir(room, player) {
  if (player.consumables.elixirs <= 0) {
    return _error(room, player, 'No Elixir of Mending carried. Brew one at the Forge.');
  }
  if (player.hp >= player.maxHp) {
    return _error(room, player, 'Already at full health — save the elixir.');
  }
  player.consumables.elixirs -= 1;
  const amount = Math.round(player.maxHp * 0.5);
  Health.healPlayer(room, player.id, amount, 'Elixir of Mending');
  _float(room, player, `🧪 Elixir of Mending: +${amount} HP`, 'heal');
  sendCraftUpdate(room, player, `Drank an Elixir of Mending (+${amount} HP, ${player.consumables.elixirs} left).`);
  return { ok: true, healed: amount };
}

// Entry point from Room.handleInput: inputData.craftAction.
// action: 'temper_weapon' | 'brew_elixir' | 'reroll_affix' | 'use_elixir'.
function handleCraftAction(room, player, action) {
  if (!room || !player) return { ok: false, reason: 'No player.' };
  if (player.isDead) return _error(room, player, 'The dead cannot work the forge.');
  Gear.initPlayer(player);
  ensureCrafting(player);
  switch (String(action || '')) {
    case 'temper_weapon': return _temperWeapon(room, player);
    case 'brew_elixir': return _brewElixir(room, player);
    case 'reroll_affix': return _rerollAffix(room, player);
    case 'use_elixir': return _useElixir(room, player);
    default: return _error(room, player, 'Unknown forge working.');
  }
}

module.exports = {
  MATERIAL_NAME,
  MATERIAL_ID,
  SALVAGE_BASE,
  ELIXIR_CAP,
  TEMPER_MAX_RANK,
  RECIPES,
  ensureCrafting,
  snapshotFields,
  salvageYield,
  salvageItem,
  handleCraftAction,
  sendCraftUpdate
};
