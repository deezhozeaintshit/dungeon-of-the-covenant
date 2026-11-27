// systems/Stash.js — ACCOUNT STASH (Step 5, loot depth).
// ============================================================================
// Finishes the half-built stash: MetaProgression already sells stash tabs
// (+24 slots each, up to 4 tabs) and getStashCapacity() sizes them — but no
// code ever stored or retrieved an item. This module is that code.
//
// Storage model:
//   - In-run: player.stash (array of sanitized items) on the Room player.
//   - Persistent: profile.meta.stashItems on the SERVER-SIDE account record
//     (server/data/accounts.json), written atomically via
//     authService.saveAccounts() on every mutation. The client never sends
//     stash contents — only itemIds — so forged items cannot enter the stash.
//   - Guests (no accountUsername) get a session-only stash: it works
//     in-run and is lost on disconnect. Capacity for guests is the base
//     1-tab size (24 slots).
//   - Capacity follows the account's purchased tabs: 24 slots base,
//     +24 per purchased tab (max 96).
//
// Protocol (via Room wrappers + server.js cases):
//   C->S: { type: 'stash_store', itemId }     backpack -> stash
//   C->S: { type: 'stash_retrieve', itemId }  stash -> backpack
//   S->C: { type: 'stash_update', playerId, stash, capacity, tabs }

'use strict';

const authService = require('../../authService');
const MetaProgression = require('./MetaProgression');
const Gear = require('./Gear');

function _profileFor(player) {
  if (!player || !player.accountUsername) return null;
  try {
    return authService.getProfileByUsername(player.accountUsername) || null;
  } catch (e) {
    return null;
  }
}

function _capacityFor(player) {
  const profile = _profileFor(player);
  const meta = profile ? MetaProgression.ensureMeta(profile) : null;
  return MetaProgression.getStashCapacity(meta);
}

function ensureStash(player) {
  if (!player || typeof player !== 'object') return [];
  if (!Array.isArray(player.stash)) player.stash = [];
  return player.stash;
}

// Load the persisted stash onto a freshly joined player. Called from
// Room.addPlayer with the server-resolved profile (never client data).
// Returns the number of items loaded.
function loadForPlayer(player, serverProfile) {
  ensureStash(player);
  player.stash = [];
  if (!serverProfile || !serverProfile.meta || !Array.isArray(serverProfile.meta.stashItems)) {
    return 0;
  }
  const cap = MetaProgression.getStashCapacity(MetaProgression.ensureMeta(serverProfile));
  for (const raw of serverProfile.meta.stashItems) {
    if (player.stash.length >= cap.totalSlots) break;
    const item = Gear.sanitizeItem(raw);
    if (item) player.stash.push(item);
  }
  return player.stash.length;
}

// Write the in-run stash back to the account record (atomic file write).
// No-op for guests. Called on every stash mutation.
function persist(player) {
  if (!player || !player.accountUsername) return false;
  const profile = _profileFor(player);
  if (!profile) return false;
  const meta = MetaProgression.ensureMeta(profile);
  if (!meta) return false;
  meta.stashItems = ensureStash(player).map(i => Gear.sanitizeItem(i)).filter(Boolean);
  try {
    authService.saveAccounts();
    return true;
  } catch (e) {
    return false;
  }
}

function sendStashUpdate(room, player) {
  if (!room || !player) return;
  const cap = _capacityFor(player);
  room.broadcast({
    type: 'stash_update',
    playerId: player.id,
    stash: ensureStash(player).map(i => ({ ...i, stats: { ...i.stats } })),
    capacity: cap,
    tabs: cap.tabs
  });
}

function _error(room, player, message) {
  room.broadcast({ type: 'gear_error', playerId: player.id, message });
  return { ok: false, reason: message };
}

// Backpack -> stash.
function store(room, playerId, itemId) {
  const player = room && room.players ? room.players[playerId] : null;
  if (!player) return { ok: false, reason: 'Player not found.' };
  if (player.isDead) return _error(room, player, 'Cannot stash while dead.');
  Gear.initPlayer(player);
  ensureStash(player);
  const cap = _capacityFor(player);
  if (player.stash.length >= cap.totalSlots) {
    return _error(room, player, `Stash full (${player.stash.length}/${cap.totalSlots}). Claim another tab in the Covenant Vault.`);
  }
  const idx = player.inventory.findIndex(i => i.id === String(itemId || ''));
  if (idx < 0) {
    const equipped = Object.values(player.equipped || {}).some(i => i && i.id === String(itemId || ''));
    if (equipped) return _error(room, player, 'Unequip it first — equipped gear cannot be stashed.');
    return _error(room, player, 'Item not in your backpack.');
  }
  const item = player.inventory[idx];
  player.inventory.splice(idx, 1);
  player.stash.push(item);
  persist(player);
  Gear.sendInventoryUpdate(room, player);
  sendStashUpdate(room, player);
  room.broadcast({
    type: 'floating_text',
    text: `📦 Stashed ${item.name} (${player.stash.length}/${cap.totalSlots})`,
    x: player.x, z: player.z, style: 'info'
  });
  return { ok: true, item };
}

// Stash -> backpack (40-cap inventory enforced by Gear).
function retrieve(room, playerId, itemId) {
  const player = room && room.players ? room.players[playerId] : null;
  if (!player) return { ok: false, reason: 'Player not found.' };
  if (player.isDead) return _error(room, player, 'Cannot retrieve while dead.');
  Gear.initPlayer(player);
  ensureStash(player);
  if (player.inventory.length >= Gear.INVENTORY_CAP) {
    return _error(room, player, `Backpack full (${Gear.INVENTORY_CAP}). Equip or salvage something first.`);
  }
  const idx = player.stash.findIndex(i => i.id === String(itemId || ''));
  if (idx < 0) return _error(room, player, 'Item not in your stash.');
  const item = player.stash[idx];
  player.stash.splice(idx, 1);
  player.inventory.push(item);
  persist(player);
  Gear.sendInventoryUpdate(room, player);
  sendStashUpdate(room, player);
  room.broadcast({
    type: 'floating_text',
    text: `📦 Retrieved ${item.name}`,
    x: player.x, z: player.z, style: 'info'
  });
  return { ok: true, item };
}

module.exports = {
  ensureStash,
  loadForPlayer,
  persist,
  sendStashUpdate,
  store,
  retrieve,
  capacityFor: _capacityFor
};
