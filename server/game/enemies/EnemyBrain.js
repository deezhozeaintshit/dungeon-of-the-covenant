// ============================================================
// Dungeon of the Covenant — Phase 2
// server/game/enemies/EnemyBrain.js
// SERVER-side enemy state machine. Supersedes src/core/enemy_ai.js
// (single-player, client-ish) for all Phase-2 server mobs.
//
// States: patrol (waypoints) / chase / attack (windup -> resolve) /
//         flee (low-HP casters) / search (lost player)
//
// Multiplayer: target selection supports nearest / lowest-hp /
// highest-threat policies per archetype, plus taunt override.
// All damage is computed server-side and applied through
// ctx.damagePlayer / ctx.spawnProjectile — the brain never trusts
// the client.
//
// Tick: coordinator calls brain.update(dt, ctx) once per mob per
// server tick (dt in SECONDS). The brain is also safe to drive from
// a Room.updateMobs replacement loop.
// ============================================================

'use strict';

// ----------------------------------------------------------------
// ctx contract (provided by the coordinator / Room):
// {
//   players:        { [socketId]: player }  player: {id,x,z,hp,maxHp,
//                    isDowned,isDead,rotation,hasTaunted,stats?}
//   mobs:           Array<mob>              (for caster heals + separation)
//   broadcast:      (msg) => void
//   damagePlayer:   (player, amount, damageType, sourceName) => void
//   healMob:        (mob, amount) => void            (optional)
//   spawnProjectile:(opts) => void                  (optional; ranged/caster)
//   moveEntity:     (mob, dirX, dirZ, speed, dt) => {x,z} (optional;
//                    falls back to direct position integration)
//   hasLineOfSight: (x1,z1,x2,z2) => bool           (optional; default true)
//   nextTelegraphId:() => string                    (optional)
//   time:           number (seconds, optional; Date fallback)
// }
// ----------------------------------------------------------------

const STATES = ['patrol', 'chase', 'attack', 'flee', 'search'];

const SEARCH_LOOK_TIME = 3.0;   // s spent looking at last-known pos
const SEARCH_GIVEUP_TIME = 6.0; // s before returning to patrol
const FLEE_HP_FRACTION = 0.30;  // casters flee below this
const FLEE_DURATION = 3.0;       // s of fleeing before re-engaging
const THREAT_DECAY_PER_SEC = 0.05;
const SEPARATION_RADIUS = 1.6;

// Step 5 (pack AI): flanking / kiting / coordination tuning. Shared with
// Room.js via the exported PACK_AI table (aggro share lives there because
// it needs the room's mob list at damage time).
const PACK_AI = {
  // Flanking: melee engagers spread around the target on a ring, at least
  // 60 deg apart, and strafe toward their slot while attacking.
  FLANK_MIN_ANGLE: Math.PI / 3,  // 60 deg minimum spread between engagers
  FLANK_SLOT_PAD: -0.35,         // slot ring sits just INSIDE attack range,
                                 // so holding a slot still lets the mob hit
  FLANK_SLOT_TOLERANCE: 0.25,    // rad; inside this, the angle counts as held
  FLANK_STRAFE_SPEED: 0.85,      // x mob speed while repositioning in attack
  SLOT_STUCK_TIME: 1.5,          // s of no progress before a slot is dropped
  SLOT_BLOCK_TIME: 4,            // s a walled-off slot stays dropped
  // Kiting: ranged/caster hold their desired range; if the target closes
  // inside the break band while they are attacking, they break off.
  KITE_BACKOFF_BAND: 0.85,       // below this x desiredRange, back away
  KITE_ATTACK_BREAK: 0.55,       // below this x desiredRange in attack, kite
  KITE_STRAFE: 0.6,              // lateral component while backing off
  KITE_DRIFT_SPEED: 0.85,        // x speed while repositioning mid-attack
  // Skirmishers (swarm/assassin): orbit the target instead of charging
  // straight in; the orbit direction flips every few seconds.
  STRAFE_FLIP_MIN: 2.0,
  STRAFE_FLIP_MAX: 3.5,
  STRAFE_ORBIT: 0.65,            // tangential share of the chase vector
  // Aggro share (Room._shareAggro): allies within this radius of an
  // attacked mob join the fight against the same attacker.
  AGGRO_SHARE_RADIUS: 12,
  AGGRO_SHARE_COOLDOWN: 1.0,     // s between shares from the same victim
  AGGRO_SHARE_THREAT: 25,        // threat granted to shared allies
  // Elite war cry: a melee elite with allies nearby telegraphs a rally
  // (gold circle, 0.9 s), then buffs allies in radius for 6 s.
  WARCRY_RADIUS: 10,
  WARCRY_MIN_ALLIES: 2,
  WARCRY_TELEGRAPH_MS: 900,
  WARCRY_COOLDOWN: 14,
  WARCRY_DURATION: 6,
  WARCRY_DMG_MULT: 1.25,         // +25% damage while rallied
  WARCRY_SPEED_MULT: 1.15,       // +15% move speed while rallied
  WARCRY_COLOR: 0xffd700
};

class EnemyBrain {
  constructor(mob) {
    this.mob = mob;
    // AI scratch state lives on the mob so it survives room serialization
    // boundaries and so the coordinator can inspect it.
    if (!mob._ai) {
      mob._ai = {
        state: 'patrol',
        stateTime: 0,
        targetId: null,
        lastKnownX: mob.x,
        lastKnownZ: mob.z,
        waypointX: mob.x + (Math.random() - 0.5) * 8,
        waypointZ: mob.z + (Math.random() - 0.5) * 8,
        waypointWait: 0,
        spawnX: mob.x,
        spawnZ: mob.z,
        threat: {},          // playerId -> threat value
        windup: null,        // active attack windup or null
        fleeUntil: 0,
        pounceTimer: 0,
        healTimer: 0,
        slamTimer: 0,
        lostSightTime: 0,
        searchLooked: false,
        stealthed: !!mob.stealth,
        // Step 5 (pack AI): skirmisher orbit direction + flip timer, and
        // the elite war-cry telegraph/cooldown state.
        strafeDir: Math.random() < 0.5 ? -1 : 1,
        strafeTimer: PACK_AI.STRAFE_FLIP_MIN + Math.random() * (PACK_AI.STRAFE_FLIP_MAX - PACK_AI.STRAFE_FLIP_MIN),
        warCry: null,            // { elapsedMs, durationMs } while telegraphing
        warCryCooldownUntil: 0,  // seconds (ctx time); 0 = ready
        // Step 5 (flanking): a slot behind a wall is unreachable — track
        // steering progress so a walled-off slot gets dropped, not
        // pressed against forever.
        slotStuckT: 0,           // s spent slot-steering with no progress
        slotBlockedUntil: 0      // seconds (ctx time); 0 = slots allowed
      };
      mob.stealthed = !!mob.stealth;
    }
    this.ai = mob._ai;
  }

  get state() { return this.ai.state; }

  // -- threat -------------------------------------------------------
  // Coordinator calls this whenever a player damages this mob so the
  // highest_threat policy has real data. Safe to call with any ids.
  registerThreat(playerId, amount) {
    if (!playerId) return;
    this.ai.threat[playerId] = (this.ai.threat[playerId] || 0) + Math.max(0, amount);
  }

  // Step 4 (game feel): a staggered mob cannot act — and the stagger
  // interrupts any windup in progress (no attack resolves out of a
  // stagger). Called by Room when poise breaks.
  interruptForStagger() {
    this.ai.windup = null;
  }

  // -- main tick ----------------------------------------------------
  update(dt, ctx) {
    const mob = this.mob;
    if (!mob || mob.isDead) return;
    if (mob.statuses && mob.statuses.frozen) return; // frozen: no act
    // Step 4: staggered mobs cannot act; a stagger also cancels a live
    // windup so no telegraphed attack resolves out of the stagger.
    if ((mob.staggerT || 0) > 0) {
      if (this.ai.windup) this.ai.windup = null;
      return;
    }
    dt = Math.max(0, Math.min(dt, 0.25)); // clamp runaway ticks

    this.ai.stateTime += dt;
    this._decayThreat(dt);
    // Step 5: expire a rally buff whose duration ran out.
    this._expireWarCryBuff(ctx);

    // Step 5: a war-cry telegraph is a full-body action — the elite
    // stands and cries, it does not move or attack until the buff lands.
    if (this.ai.warCry) {
      this._tickWarCry(dt, ctx);
      return;
    }

    // Resolve an in-progress windup first (telegraphs resolve even if the
    // target moved — the hit test happens at resolve time).
    if (this.ai.windup) {
      this._tickWindup(dt, ctx);
      return;
    }

    const target = this._selectTarget(ctx);

    switch (this.ai.state) {
      case 'patrol': this._tickPatrol(dt, ctx, target); break;
      case 'chase':  this._tickChase(dt, ctx, target); break;
      case 'attack': this._tickAttack(dt, ctx, target); break;
      case 'flee':   this._tickFlee(dt, ctx, target); break;
      case 'search': this._tickSearch(dt, ctx, target); break;
      default: this._setState('patrol');
    }
  }

  // -- target selection ---------------------------------------------
  _alivePlayers(ctx) {
    return Object.values(ctx.players || {}).filter(p => p && !p.isDowned && !p.isDead);
  }

  _distTo(mob, p) {
    return Math.hypot(p.x - mob.x, p.z - mob.z);
  }

  _selectTarget(ctx) {
    const mob = this.mob;
    const players = this._alivePlayers(ctx);
    if (players.length === 0) { this.ai.targetId = null; return null; }

    const inAggro = players.filter(p => this._distTo(mob, p) <= mob.aggroRange);
    if (inAggro.length === 0) { this.ai.targetId = null; return null; }

    // Taunt always wins.
    const taunter = inAggro.find(p => p.hasTaunted);
    if (taunter) { this.ai.targetId = taunter.id; return taunter; }

    // Keep current target while valid (no flapping between frames).
    const current = inAggro.find(p => p.id === this.ai.targetId);
    if (current && this._distTo(mob, current) <= mob.aggroRange * 1.25) return current;

    let pick = null;
    const policy = mob.targetPolicy || 'nearest';
    if (policy === 'lowest_hp') {
      pick = inAggro.reduce((a, b) => (b.hp / b.maxHp) < (a.hp / a.maxHp) ? b : a);
    } else if (policy === 'highest_threat') {
      let best = -1;
      for (const p of inAggro) {
        const t = (this.ai.threat[p.id] || 0) - this._distTo(mob, p) * 2; // distance penalty
        if (t > best) { best = t; pick = p; }
      }
      if (!pick) pick = inAggro.reduce((a, b) => this._distTo(mob, a) < this._distTo(mob, b) ? a : b);
    } else {
      pick = inAggro.reduce((a, b) => this._distTo(mob, a) < this._distTo(mob, b) ? a : b);
    }

    this.ai.targetId = pick.id;
    return pick;
  }

  // -- state ticks ----------------------------------------------------
  _tickPatrol(dt, ctx, target) {
    const mob = this.mob;
    if (target) { this._setState('chase'); this.ai.lostSightTime = 0; return; }

    // Stealth resets out of combat for assassins.
    if (mob.stealth && !this.ai.stealthed) {
      this.ai.stealthed = true;
      mob.stealthed = true;
    }

    if (this.ai.waypointWait > 0) {
      this.ai.waypointWait -= dt;
    } else {
      const dx = this.ai.waypointX - mob.x;
      const dz = this.ai.waypointZ - mob.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) {
        this.ai.waypointWait = 1.0 + Math.random() * 2.0;
        this.ai.waypointX = this.ai.spawnX + (Math.random() - 0.5) * 10;
        this.ai.waypointZ = this.ai.spawnZ + (Math.random() - 0.5) * 10;
      } else {
        this._move(mob, dx / d, dz / d, mob.speed * 0.35, dt, ctx);
        mob.rotation = Math.atan2(dx, dz);
      }
    }
  }

  _tickChase(dt, ctx, target) {
    const mob = this.mob;
    if (!target) { this._setState('search'); return; }

    const d = this._distTo(mob, target);
    const seen = this._canSee(ctx, mob, target);
    if (!seen) {
      this.ai.lostSightTime += dt;
      if (this.ai.lostSightTime > 4.0) { this._setState('search'); return; }
    } else {
      this.ai.lostSightTime = 0;
      this.ai.lastKnownX = target.x;
      this.ai.lastKnownZ = target.z;
    }

    // Assassin stealth breaks when close.
    if (mob.stealth && this.ai.stealthed && d <= (mob.stealthBreakRange || 6)) {
      this.ai.stealthed = false;
      mob.stealthed = false;
    }

    // Low-HP casters break off to flee.
    if (mob.canFlee && mob.hp <= mob.maxHp * FLEE_HP_FRACTION) {
      this._setState('flee');
      this.ai.fleeUntil = this.ai.stateTime + FLEE_DURATION;
      return;
    }

    // Assassin pounce: blink behind the target, next hit crits.
    if (mob.pounce) {
      this.ai.pounceTimer -= dt;
      if (this.ai.pounceTimer <= 0 && d > 2.5 && d <= (mob.pounceRange || 14)) {
        this.ai.pounceTimer = mob.pounceCooldown || 4.8;
        const behindX = target.x - Math.sin(target.rotation || 0) * 1.4;
        const behindZ = target.z - Math.cos(target.rotation || 0) * 1.4;
        mob.x = behindX;
        mob.z = behindZ;
        mob._pounceCrit = true;
        this.ai.stealthed = false;
        mob.stealthed = false;
        ctx.broadcast({
          type: 'floating_text',
          text: 'SHADOW AMBUSH!',
          x: mob.x, z: mob.z,
          style: 'crit'
        });
        this._beginWindup(ctx, target, { forceMelee: true });
        return;
      }
    }

    // Elite slam: telegraphed AoE when the pack is close.
    if (mob.slamAttack) {
      this.ai.slamTimer -= dt;
      if (this.ai.slamTimer <= 0 && d <= mob.slamAttack.radius + 2.5) {
        this.ai.slamTimer = mob.slamAttack.cooldown;
        this._beginWindup(ctx, target, { slam: true });
        return;
      }
    }

    // Step 5: melee elites rally their pack — telegraphed, on cooldown,
    // only when allies are actually nearby to buff.
    if (this._tryWarCry(ctx, target)) return;

    // Step 5 (flanking): melee engagers take spread slots on a ring
    // around the target instead of piling onto the same point. The slot
    // assignment is deterministic (sorted by mob id) so slots don't flap
    // between ticks; the mob steers to its slot while closing in.
    const slot = this._flankSlot(ctx, target);
    const isMelee = this._isMeleeEngager(this.mob);
    const isSkirmisher = mob.role === 'swarm' || mob.role === 'assassin';
    const isKiter = mob.role === 'ranged' || mob.role === 'caster' || (mob.role === 'elite' && !!mob.volley);
    // Step 5 (kiting): a kiter with the target right on top of it stays
    // in chase and backs off — it must not bounce straight back to
    // attack state while the target is inside the kite band (that made
    // the attack-state kite break a no-op: chase instantly re-entered
    // attack because d <= attackRange).
    const tooCloseToKite = isKiter && mob.desiredRange && d < mob.desiredRange * PACK_AI.KITE_BACKOFF_BAND;

    if (!tooCloseToKite && d <= mob.attackRange) {
      this._setState('attack');
      return;
    }

    // Ranged/caster kiters hold their desired range: back off (with a
    // lateral strafe, so they don't run in a straight line into a wall)
    // when the target closes inside the band, approach otherwise.
    // Melee engagers steer to their flank slot; skirmishers orbit.
    let mx = (target.x - mob.x) / (d || 1);
    let mz = (target.z - mob.z) / (d || 1);
    let slotSteering = false;
    if (isKiter && mob.desiredRange && d < mob.desiredRange * PACK_AI.KITE_BACKOFF_BAND) {
      this._flipStrafe(dt);
      const px = -mz * this.ai.strafeDir;
      const pz = mx * this.ai.strafeDir;
      const kx = -mx + px * PACK_AI.KITE_STRAFE;
      const kz = -mz + pz * PACK_AI.KITE_STRAFE;
      const kl = Math.hypot(kx, kz) || 1;
      mx = kx / kl; mz = kz / kl;
    } else if (slot && isMelee) {
      // Flank steering: head for the slot position on the ring, not for
      // the target's exact position.
      const s = this._slotSteer(target, slot);
      mx = s.x; mz = s.z;
      slotSteering = true;
    } else if (isSkirmisher) {
      // Skirmishers circle the target instead of charging straight in:
      // mostly radial approach, part tangential orbit.
      this._flipStrafe(dt);
      const tx = -mz * this.ai.strafeDir;
      const tz = mx * this.ai.strafeDir;
      const ox = mx * (1 - PACK_AI.STRAFE_ORBIT) + tx * PACK_AI.STRAFE_ORBIT;
      const oz = mz * (1 - PACK_AI.STRAFE_ORBIT) + tz * PACK_AI.STRAFE_ORBIT;
      const ol = Math.hypot(ox, oz) || 1;
      mx = ox / ol; mz = oz / ol;
    }
    const slowed = this._isSlowed(mob) ? 0.4 : 1.0;
    const preX = mob.x, preZ = mob.z;
    this._move(mob, mx, mz, mob.speed * slowed, dt, ctx);
    mob.rotation = Math.atan2(target.x - mob.x, target.z - mob.z);
    // Slot positions already guarantee spacing (adjacent slots sit >2.5u
    // apart), so separation is skipped while slot-steering — otherwise
    // the separation shove fights the steering and stacked mobs stall
    // in place instead of spreading.
    if (!slotSteering) this._separate(mob, ctx, dt);
    // A flank slot behind a wall is unreachable: if slot-steering makes
    // no progress for 1.5 s, drop the slot for 4 s and just close in
    // directly (the mob slides around the obstacle instead of pressing
    // into it forever). Only counts when steering actually commanded
    // movement — a mob already sitting on its slot is not "stuck".
    if (slotSteering && (mx !== 0 || mz !== 0)) {
      const moved = Math.hypot(mob.x - preX, mob.z - preZ);
      if (moved < 0.02) {
        this.ai.slotStuckT = (this.ai.slotStuckT || 0) + dt;
        if (this.ai.slotStuckT > PACK_AI.SLOT_STUCK_TIME) {
          this.ai.slotBlockedUntil = this._now(ctx) + PACK_AI.SLOT_BLOCK_TIME;
          this.ai.slotStuckT = 0;
        }
      } else {
        this.ai.slotStuckT = 0;
      }
    }
  }

  _tickAttack(dt, ctx, target) {
    const mob = this.mob;
    if (!target) { this._setState('search'); return; }
    const d = this._distTo(mob, target);
    // Drift out of attack if the target escaped well beyond range.
    if (d > mob.attackRange * 1.6 && mob.role !== 'ranged' && mob.role !== 'caster') {
      this._setState('chase');
      return;
    }
    // Step 5 (kiting): a ranged/caster whose target closed right in on
    // them breaks off to re-establish range instead of standing still.
    if ((mob.role === 'ranged' || mob.role === 'caster' || (mob.role === 'elite' && !!mob.volley))
      && mob.desiredRange && d < mob.desiredRange * PACK_AI.KITE_ATTACK_BREAK) {
      this._setState('chase');
      return;
    }
    // Step 5: melee elites rally their pack (telegraphed, on cooldown).
    if (this._tryWarCry(ctx, target)) return;

    mob.rotation = Math.atan2(target.x - mob.x, target.z - mob.z);
    mob.attackTimer = (mob.attackTimer || 0) - dt;

    // Step 5 (kiting): while the attack cools down, a kiter that is too
    // close keeps drifting away (with a lateral component) instead of
    // standing still for the whole attack cycle — otherwise a sprinting
    // player closes the entire gap during one stationary volley.
    if (mob.attackTimer > 0
      && (mob.role === 'ranged' || mob.role === 'caster' || (mob.role === 'elite' && !!mob.volley))
      && mob.desiredRange && d < mob.desiredRange) {
      this._flipStrafe(dt);
      const rx = (target.x - mob.x) / (d || 1);
      const rz = (target.z - mob.z) / (d || 1);
      const px = -rz * this.ai.strafeDir;
      const pz = rx * this.ai.strafeDir;
      const kx = -rx + px * PACK_AI.KITE_STRAFE;
      const kz = -rz + pz * PACK_AI.KITE_STRAFE;
      const kl = Math.hypot(kx, kz) || 1;
      this._move(mob, kx / kl, kz / kl, mob.speed * PACK_AI.KITE_DRIFT_SPEED, dt, ctx);
    }

    // Step 5 (flanking): while the attack is cooling down, melee engagers
    // strafe toward their ring slot instead of standing on one spot, and
    // skirmishers keep orbiting. The attack still fires on schedule —
    // repositioning never delays a windup.
    if (mob.attackTimer > 0 && d <= mob.attackRange * 1.6) {
      const slot = this._flankSlot(ctx, target);
      const isSkirmisher = mob.role === 'swarm' || mob.role === 'assassin';
      if (slot && this._isMeleeEngager(mob) && !this._slotHeld(target, slot)) {
        const s = this._slotSteer(target, slot);
        this._move(mob, s.x, s.z, mob.speed * PACK_AI.FLANK_STRAFE_SPEED, dt, ctx);
      } else if (isSkirmisher) {
        this._flipStrafe(dt);
        const rx = (target.x - mob.x) / (d || 1);
        const rz = (target.z - mob.z) / (d || 1);
        const tx = -rz * this.ai.strafeDir;
        const tz = rx * this.ai.strafeDir;
        // Hold the ring: correct radius while orbiting.
        const radial = (d - mob.attackRange) * 0.8;
        const ox = tx + rx * radial;
        const oz = tz + rz * radial;
        const ol = Math.hypot(ox, oz) || 1;
        this._move(mob, ox / ol, oz / ol, mob.speed * 0.6, dt, ctx);
      }
      this._separate(mob, ctx, dt);
    }

    if (mob.attackTimer <= 0) {
      mob.attackTimer = mob.attackCooldown;
      this._beginWindup(ctx, target, {});
    }
  }

  _tickFlee(dt, ctx, target) {
    const mob = this.mob;
    // Keep casting while fleeing, at a slower cadence.
    mob.attackTimer = (mob.attackTimer || 0) - dt;
    if (target && mob.attackTimer <= 0 && this._distTo(mob, target) <= mob.attackRange) {
      mob.attackTimer = mob.attackCooldown * 1.5;
      this._beginWindup(ctx, target, {});
    }
    if (this.ai.stateTime >= this.ai.fleeUntil || mob.hp > mob.maxHp * FLEE_HP_FRACTION * 1.5) {
      this._setState(target ? 'chase' : 'search');
      return;
    }
    if (target) {
      const d = this._distTo(mob, target) || 1;
      this._move(mob, (mob.x - target.x) / d, (mob.z - target.z) / d, mob.speed * 0.9, dt, ctx);
    }
  }

  _tickSearch(dt, ctx, target) {
    const mob = this.mob;
    if (target) { this._setState('chase'); this.ai.lostSightTime = 0; return; }
    if (this.ai.stateTime > SEARCH_GIVEUP_TIME) {
      this.ai.targetId = null;
      this._setState('patrol');
      return;
    }
    const dx = this.ai.lastKnownX - mob.x;
    const dz = this.ai.lastKnownZ - mob.z;
    const d = Math.hypot(dx, dz);
    if (d > 1.0) {
      this._move(mob, dx / d, dz / d, mob.speed * 0.7, dt, ctx);
    } else if (!this.ai.searchLooked && this.ai.stateTime > SEARCH_LOOK_TIME) {
      this.ai.searchLooked = true;
      mob.rotation = (mob.rotation || 0) + Math.PI; // look around
    }
  }

  // -- Step 5: pack AI (flanking / kiting / war cry) -------------------
  // Time source: the coordinator passes ctx.time (seconds); fall back to
  // wall clock so the brain also works standalone in a harness.
  _now(ctx) {
    return (ctx && typeof ctx.time === 'number') ? ctx.time : Date.now() / 1000;
  }

  // A melee engager fights up close: melee / swarm / assassin roles, plus
  // melee elites (elite role without a volley — the lich kites instead).
  _isMeleeEngager(mob) {
    if (!mob) return false;
    if (mob.role === 'melee' || mob.role === 'swarm' || mob.role === 'assassin') return true;
    return mob.role === 'elite' && !mob.volley;
  }

  // Flank slot for this mob against `target`: when 2+ melee engagers
  // fight the same target they spread on a ring around it, at least
  // 60 deg apart (slots are evenly spaced, so the minimum gap is
  // 360/count, which is >= 60 deg for up to 6 engagers). The assignment
  // is deterministic (sorted by mob id) so slots don't flap. Returns
  // { angle, count, index } or null when flanking doesn't apply.
  _flankSlot(ctx, target) {
    if (!target || !Array.isArray(ctx.mobs)) return null;
    // A slot that proved unreachable (walled off) stays dropped until the
    // block expires; the mob closes in directly in the meantime.
    if (this._now(ctx) < (this.ai.slotBlockedUntil || 0)) return null;
    const engagers = ctx.mobs.filter(o =>
      o && !o.isDead && this._isMeleeEngager(o) &&
      o._ai && o._ai.targetId === target.id);
    if (!engagers.includes(this.mob)) engagers.push(this.mob);
    if (engagers.length < 2) return null;
    engagers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const index = engagers.indexOf(this.mob);
    const count = engagers.length;
    return { angle: index * (Math.PI * 2 / count), count, index };
  }

  // Angle of the mob around the target, in the same convention as the
  // slot angle (atan2(dx, dz), matching mob.rotation = atan2(dx, dz)).
  _angleAround(mob, target) {
    return Math.atan2(mob.x - target.x, mob.z - target.z);
  }

  // True when the mob already holds its flank slot (within tolerance).
  _slotHeld(target, slot) {
    let diff = this._angleAround(this.mob, target) - slot.angle;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    return Math.abs(diff) <= PACK_AI.FLANK_SLOT_TOLERANCE;
  }

  // Steering direction toward the mob's slot position: a point on the
  // ring around the target at (attackRange + pad) on the slot angle.
  // The heading blends a seek toward the slot point with a tangential
  // orbit component that grows with the angular error and fades as the
  // mob aligns, so it slides around the target instead of cutting
  // through it. Near +/-PI the angular-error sign is ambiguous (tiny
  // jitter flips it every tick), so the mob's stable strafe direction
  // breaks the tie instead of sign(diff).
  _slotSteer(target, slot) {
    const mob = this.mob;
    const ringR = Math.max(1.2, mob.attackRange + PACK_AI.FLANK_SLOT_PAD);
    const sx = target.x + Math.sin(slot.angle) * ringR;
    const sz = target.z + Math.cos(slot.angle) * ringR;
    const dx = sx - mob.x;
    const dz = sz - mob.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) {
      // On the slot: hold position (attack state will strafe if needed).
      return { x: 0, z: 0 };
    }
    let diff = slot.angle - this._angleAround(mob, target);
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    const dirSign = Math.abs(diff) > Math.PI - 0.15 ? (this.ai.strafeDir || 1) : Math.sign(diff || 1);
    const wT = Math.min(1, Math.abs(diff) / (Math.PI / 2)) * 0.7;
    const cur = this._angleAround(mob, target);
    const tx = Math.cos(cur) * dirSign;
    const tz = -Math.sin(cur) * dirSign;
    const bx = (dx / d) * (1 - wT * 0.5) + tx * wT;
    const bz = (dz / d) * (1 - wT * 0.5) + tz * wT;
    const bl = Math.hypot(bx, bz) || 1;
    return { x: bx / bl, z: bz / bl };
  }

  // Skirmisher / kiter strafe direction flips every few seconds so the
  // orbit doesn't walk the mob into a wall forever.
  _flipStrafe(dt) {
    this.ai.strafeTimer -= dt;
    if (this.ai.strafeTimer <= 0) {
      this.ai.strafeDir = -this.ai.strafeDir;
      this.ai.strafeTimer = PACK_AI.STRAFE_FLIP_MIN +
        Math.random() * (PACK_AI.STRAFE_FLIP_MAX - PACK_AI.STRAFE_FLIP_MIN);
    }
  }

  // -- elite war cry ---------------------------------------------------
  // A melee elite with at least WARCRY_MIN_ALLIES allies in radius
  // telegraphs a rally, then buffs those allies. Fair by construction:
  // the 0.9 s gold-circle telegraph shows the radius before anything
  // lands, the buff is small (+25% dmg / +15% speed, 6 s), and the
  // cooldown is 14 s. Staggered/frozen elites never get here (update()
  // returns early), and a cry never interrupts a live windup.
  _tryWarCry(ctx, target) {
    const mob = this.mob;
    if (mob.role !== 'elite' || mob.volley) return false; // melee elites only
    if (this.ai.windup || this.ai.warCry) return false;
    if (!target) return false;
    const now = this._now(ctx);
    if (now < (this.ai.warCryCooldownUntil || 0)) return false;
    if (!Array.isArray(ctx.mobs)) return false;
    let allies = 0;
    for (const o of ctx.mobs) {
      if (o === mob || o.isDead) continue;
      if (Math.hypot(o.x - mob.x, o.z - mob.z) <= PACK_AI.WARCRY_RADIUS) allies++;
    }
    if (allies < PACK_AI.WARCRY_MIN_ALLIES) return false;

    this.ai.warCry = { elapsedMs: 0, durationMs: PACK_AI.WARCRY_TELEGRAPH_MS };
    const telId = ctx.nextTelegraphId ? ctx.nextTelegraphId() : `wcry_${mob.id}_${Date.now()}`;
    ctx.broadcast({
      type: 'enemy_telegraph',
      enemyId: mob.id,
      telegraph: {
        id: telId,
        shape: 'circle',
        x: +mob.x.toFixed(2),
        z: +mob.z.toFixed(2),
        radius: PACK_AI.WARCRY_RADIUS,
        angle: +(mob.rotation || 0).toFixed(3),
        duration: +(PACK_AI.WARCRY_TELEGRAPH_MS / 1000).toFixed(3),
        color: PACK_AI.WARCRY_COLOR
      },
      windupMs: PACK_AI.WARCRY_TELEGRAPH_MS,
      kind: 'war_cry'
    });
    ctx.broadcast({
      type: 'floating_text',
      text: 'WAR CRY!',
      x: mob.x, z: mob.z,
      style: 'buff'
    });
    return true;
  }

  _tickWarCry(dt, ctx) {
    const w = this.ai.warCry;
    if (!w) return;
    w.elapsedMs += dt * 1000;
    if (w.elapsedMs < w.durationMs) return;
    this.ai.warCry = null;
    this.ai.warCryCooldownUntil = this._now(ctx) + PACK_AI.WARCRY_COOLDOWN;
    this._applyWarCry(ctx);
  }

  _applyWarCry(ctx) {
    const mob = this.mob;
    const until = this._now(ctx) + PACK_AI.WARCRY_DURATION;
    let buffed = 0;
    for (const o of ctx.mobs || []) {
      if (o === mob || o.isDead) continue;
      if (Math.hypot(o.x - mob.x, o.z - mob.z) > PACK_AI.WARCRY_RADIUS) continue;
      o._warCryDmgMult = PACK_AI.WARCRY_DMG_MULT;
      o._warCrySpeedMult = PACK_AI.WARCRY_SPEED_MULT;
      o._warCryUntil = until;
      buffed++;
    }
    ctx.broadcast({
      type: 'floating_text',
      text: buffed > 0 ? `RALLY! +${Math.round((PACK_AI.WARCRY_DMG_MULT - 1) * 100)}% DAMAGE` : 'WAR CRY!',
      x: mob.x, z: mob.z,
      style: 'buff'
    });
  }

  // Clear an expired rally buff. Returns the live multipliers.
  _warCryMults(mob, ctx) {
    const until = mob._warCryUntil || 0;
    if (!until) return { dmg: 1, speed: 1 };
    if (this._now(ctx) >= until) {
      mob._warCryDmgMult = 1;
      mob._warCrySpeedMult = 1;
      mob._warCryUntil = 0;
      return { dmg: 1, speed: 1 };
    }
    return { dmg: mob._warCryDmgMult || 1, speed: mob._warCrySpeedMult || 1 };
  }

  _expireWarCryBuff(ctx) {
    this._warCryMults(this.mob, ctx);
  }

  // Effective damage after the rally buff (applied at resolve time, so a
  // buff landing mid-windup still counts and an expired one doesn't).
  _effDamage(mob, ctx) {
    return Math.round(mob.damage * this._warCryMults(mob, ctx).dmg);
  }

  // -- windup / telegraph ---------------------------------------------
  // Every attack announces itself first: the server broadcasts an
  // enemy_telegraph, waits telegraphMs, then resolves damage
  // server-side. Nothing about the hit is decided on the client.
  _beginWindup(ctx, target, opts) {
    const mob = this.mob;
    const telId = ctx.nextTelegraphId ? ctx.nextTelegraphId() : `etel_${mob.id}_${Date.now()}`;

    let shape = 'circle';
    let tx = mob.x, tz = mob.z;
    let radius = 2.3;
    let color = 0xff2222;
    let kind = 'melee';

    if (opts.slam && mob.slamAttack) {
      kind = 'slam';
      tx = target.x; tz = target.z;
      radius = mob.slamAttack.radius;
      color = mob.slamAttack.color || 0xff1133;
    } else if (mob.role === 'ranged' || mob.role === 'caster' || (mob.role === 'elite' && mob.volley)) {
      kind = 'ranged';
      shape = 'point';
      radius = 0.9;
      color = mob.role === 'caster' ? 0xb845ff : 0x44ff66;
    } else if (mob.role === 'assassin' && opts.forceMelee) {
      kind = 'pounce';
      tx = target.x; tz = target.z;
      radius = 2.0;
      color = 0xaa33ff;
    }

    const windupMs = mob.telegraphMs || 600;
    this.ai.windup = {
      id: telId,
      kind,
      targetId: target ? target.id : null,
      x: tx, z: tz,
      radius,
      elapsedMs: 0,
      windupMs,
      crit: !!mob._pounceCrit
    };
    mob._pounceCrit = false;

    ctx.broadcast({
      type: 'enemy_telegraph',
      enemyId: mob.id,
      telegraph: {
        id: telId,
        shape,
        x: +tx.toFixed(2),
        z: +tz.toFixed(2),
        radius,
        angle: +(mob.rotation || 0).toFixed(3),
        duration: +(windupMs / 1000).toFixed(3),
        color
      },
      windupMs,
      kind
    });

    this._setState('attack');
  }

  _tickWindup(dt, ctx) {
    const mob = this.mob;
    const w = this.ai.windup;
    w.elapsedMs += dt * 1000;
    if (w.elapsedMs < w.windupMs) return;

    // Windup complete: resolve server-side.
    this.ai.windup = null;
    const target = w.targetId ? (ctx.players || {})[w.targetId] : null;
    const alive = target && !target.isDowned && !target.isDead;

    if (w.kind === 'ranged') {
      if (alive && ctx.spawnProjectile && mob.projectile) {
        const dx = target.x - mob.x;
        const dz = target.z - mob.z;
        const d = Math.hypot(dx, dz) || 1;
        const proj = mob.projectile;
        if (mob.volley) {
          const baseAngle = Math.atan2(dx, dz);
          for (const off of [-mob.volley.spread, 0, mob.volley.spread]) {
            const ang = baseAngle + off;
            ctx.spawnProjectile({
              isEnemy: true, sourceName: mob.name,
              x: mob.x + Math.sin(ang) * 0.9, y: 1.2, z: mob.z + Math.cos(ang) * 0.9,
              vx: Math.sin(ang) * mob.volley.speed, vz: Math.cos(ang) * mob.volley.speed,
              radius: mob.volley.radius, damage: this._effDamage(mob, ctx),
              damageType: mob.damageType, color: mob.volley.color, life: 2.2
            });
          }
        } else {
          ctx.spawnProjectile({
            isEnemy: true, sourceName: mob.name,
            x: mob.x + (dx / d) * 0.8, y: 1.1, z: mob.z + (dz / d) * 0.8,
            vx: (dx / d) * proj.speed, vz: (dz / d) * proj.speed,
            radius: proj.radius, damage: this._effDamage(mob, ctx),
            damageType: mob.damageType, color: proj.color, life: proj.life
          });
        }
      }
    } else {
      // Melee / slam / pounce: radial hit test at resolve time.
      const cx = w.kind === 'melee' ? mob.x : w.x;
      const cz = w.kind === 'melee' ? mob.z : w.z;
      // Step 5: rally damage buff applies at resolve time.
      let dmg = this._effDamage(mob, ctx);
      if (w.kind === 'slam' && mob.slamAttack) dmg = Math.round(mob.damage * mob.slamAttack.damageMult);
      if (w.crit) dmg = Math.round(dmg * (mob.pounceCritMult || 1.5));
      for (const p of this._alivePlayers(ctx)) {
        const d = Math.hypot(p.x - cx, p.z - cz);
        if (d <= w.radius + 0.4) {
          // Phase 2: pass mob as 5th arg so Room.damagePlayer can apply
          // oath thorns reflect + nemesis grudge modifiers.
          ctx.damagePlayer(p, dmg, mob.damageType, mob.name, mob);
          if (w.crit) {
            ctx.broadcast({ type: 'floating_text', text: `CRIT -${dmg}`, x: p.x, z: p.z, style: 'crit' });
          }
        }
      }
      if (w.kind === 'slam') {
        ctx.broadcast({ type: 'screen_shake', magnitude: 0.35, duration: 0.3 });
      }
    }

    // Re-acquire after the swing.
    const next = this._selectTarget(ctx);
    this._setState(next ? 'chase' : 'search');
  }

  // -- helpers ---------------------------------------------------------
  _setState(s) {
    if (!STATES.includes(s)) s = 'patrol';
    this.ai.state = s;
    this.ai.stateTime = 0;
    this.ai.searchLooked = false;
    if (s === 'chase') this.ai.lostSightTime = 0;
  }

  _canSee(ctx, mob, target) {
    if (typeof ctx.hasLineOfSight === 'function') {
      return ctx.hasLineOfSight(mob.x, mob.z, target.x, target.z);
    }
    return true;
  }

  _isSlowed(mob) {
    return !!(mob.statuses && (mob.statuses.tar || mob.statuses.slow));
  }

  _move(mob, dirX, dirZ, speed, dt, ctx) {
    // Step 5: rally speed buff rides on every move (expiry-checked).
    speed = speed * this._warCryMults(mob, ctx).speed;
    if (typeof ctx.moveEntity === 'function') {
      const np = ctx.moveEntity(mob, dirX, dirZ, speed, dt);
      if (np) { mob.x = np.x; mob.z = np.z; }
      return;
    }
    mob.x += dirX * speed * dt;
    mob.z += dirZ * speed * dt;
  }

  _separate(mob, ctx, dt) {
    if (!Array.isArray(ctx.mobs)) return;
    for (const other of ctx.mobs) {
      if (other === mob || other.isDead) continue;
      const dx = mob.x - other.x;
      const dz = mob.z - other.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < SEPARATION_RADIUS) {
        const push = (SEPARATION_RADIUS - d) * 2.0 * dt;
        mob.x += (dx / d) * push;
        mob.z += (dz / d) * push;
      }
    }
  }

  _decayThreat(dt) {
    const mult = Math.max(0, 1 - THREAT_DECAY_PER_SEC * dt);
    for (const k of Object.keys(this.ai.threat)) {
      this.ai.threat[k] *= mult;
      if (this.ai.threat[k] < 1) delete this.ai.threat[k];
    }
  }

  // Snapshot for debugging / admin tooling.
  getDebug() {
    return {
      id: this.mob.id,
      type: this.mob.type,
      state: this.ai.state,
      stateTime: +this.ai.stateTime.toFixed(2),
      targetId: this.ai.targetId,
      stealthed: !!this.ai.stealthed,
      windingUp: !!this.ai.windup,
      threat: { ...this.ai.threat }
    };
  }
}

module.exports = { EnemyBrain, STATES, PACK_AI };
