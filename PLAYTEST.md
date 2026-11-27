# PLAYTEST.md — Dungeon of the Covenant, AURA overhaul (Steps 1–5)

**Date:** 2026-11-27. **Working copy:** `phase4-work/` (branch `phase-4`, uncommitted).
**Target device:** Samsung Galaxy S21 (Snapdragon 888, Adreno 660, 1080×2400). Goal: locked 60fps on Medium.
**All numbers below are headless** (Chromium 1248 + SwiftShader WebGL2 or Firefox DOM-only on a GPU-less VM)
unless marked otherwise. **No Galaxy S21 numbers exist yet** — real-device FPS is the owner's verification step.

## What changed

### Step 2 — Performance
- 4 quality tiers (Low / Medium / High / Ultra) + Auto with device auto-detect (phones → Medium, low-end → Low), persisted in localStorage. Double-AA killed (canvas AA off, MSAA 0 Low/Medium, UnsignedByte target Low/Medium, HalfFloat High/Ultra, bloom half-res Low/Medium, 0 on Low). Pixel-ratio caps: Low 1.0, Medium min(DPR,1.25), High min(DPR,1.5), Ultra min(DPR,2)/1.5 phones. Dynamic resolution scaling in every mode (2s windows, <27fps steps 1.0→0.85→0.7→0.55, >55fps 8s recovers). Shadow Quality select wired (live resize + dispose).
- Lights: duplicate ambient/hemi merged; sconce cap 8→4; wing/sconce lights distance-culled beyond 40u (nearest 4); oath-shrine lights capped at nearest 2; shadow ortho ±55→±35 following the player. Live: 18 lights in scene, 11 visible (was ~20+N); worst case 15.
- THREE.LOD for Cinder Thrall (LOD0 GLB, LOD1 impostor 70u, LOD2 hidden 90u; LOD1 mid tier at 40u). GLB props instanced: 7 types added; prop group children 97→42, meshes 74→20. `castShadow` stripped from meshes radius <0.5.
- `combat.js` GPU-memory leak closed (10 shared geometries, 20 `dispose()` call sites; 65/65 harness checks). Hot-loop churn fixed (scratch vectors, ringBatcher dirty flag, clipRecorder throttled every 3rd frame Low/Medium). Two real bugs fixed: `spawnDashFX` called nonexistent functions; `spawnLevelUpFX` + `main.js:1508` swapped `spawnFloatingText` args.
- `cinder_thrall.glb` 2,407,204 B → 648,640 B (−73%), 49,548 → 12,382 tris, textures all 512², GPU mem ~12.6 MB → ~4.2 MB. New `cinder_thrall_lod1.glb` 247,464 B, 3,830 tris. Cover/promo images ~1 MB each → 210–241 KB. three.js minified via importmap: 1,272,972 → 670,681 B (−47%). Total saving ~4.6 MB per load. KTX2/Basis NOT done (no encoder on VM).
- Real loading screen with staged progress + real filenames; lobby reveals only when boot + assets + server link done (or 15s fallback). Audio lazy-gated. Favicon 404 silenced.

### Step 3 — Visuals
- Audio: footsteps added (synthesized stone boot-falls, distance-based cadence, stereo sway, forge iron ring, silent idle/airborne). Positional SFX real (distance low-pass 16 kHz → 500 Hz, listener tracking) — call sites wired in Step 4. Music transitions fixed (entering dungeon never switched off lobby music); combat intensity layer added (boss-lite, war-toms, 6s decay). Ambient drone verified.
- Materials/environment: PBR role tuning (hero gold trim metalness 0.95, enemy bodies dulled, boss overhaul with vein emissive), Cinder lava special-case, default-grey rescue, normals repair, vertex colors enabled. Fog fix: in-dungeon fog 0.022 → 0.0026 (tier value preserved across `applyMood`). Sky dome (1 draw call). Torch flames rebuilt; crypt torches fixed from invisible blue to warm amber. Wet-stone floor sheen per biome. Pooled `decals.js` (24 max, blood + scorch) — wired to mob/boss death in Step 4.
- Animation/VFX: FBX 404s 66 → 0 (shipped-files manifest + clip cache). **Real bug found: Mixamo clips never played at all** — `AnimationStates.setClips()` gates on `clip.isAnimationClip`, which doesn't exist in three r160; every clip was silently dropped and heroes always ran procedural fallback. Fixed by stamping the flag in `loadState()`; all 8 states now play in clip mode. Attack lunge (windup/strike/settle), heavy attack timing, hurt pose, enemy attack heuristic. Hit-stop verified (70ms heavy, 130ms boss kill). Weapon trails built from a stub (pooled, 10 trails × 14 segments, priority steal). Low-health vignette + kill flash added; blood flecks in hitSparks.

### Step 4 — Game feel and controls
- Knockback + stagger (server-authoritative): light ~0.55u, heavy ~1.6u, wall-blocked via `moveAndSlide`; poise normal 100 / elite 220 / boss 600 (heavy only); mob stagger 0.8s, boss 1.0s, phase-break 1.2s; diminishing returns (×0.85 duration, +50% poise bar, cap 3×, 1.0s immunity); staggered targets take ×1.25 damage; player stagger 0.35s on ≥50 damage, movement ×0.45. Client flinch (lean −0.28 rad + roll shake, violet hit sparks).
- Step 3 follow-ups wired in `main.js`: heavy attacks, `spawnHeavySlash`, VFX/decal/positional-SFX call sites, `setFeelFX`.
- Touch: joystick dead zone 6px → 3px; knob-centering bug fixed (was 27px off during drags); second-finger stick-steal fixed; buttons no longer fire on swipe-over (verified: 60px slide 1 fire → 0, clean tap exactly 1). Buttons: skills 60×60px, attack 84×84px, ping 56×56px. HUD 14px floor (28 selectors), HP 24px / mana 18px / boss 20px bars, minimap capped 32vw. Damage numbers phys 15 → 18px with size-scaled outlines.
- Feel polish: button press feedback (sound + brightness) on all menu/pause/level-up/tracker buttons + delegated coverage for settings/emporium/inventory/lobby-browser; 180–220ms screen/panel transitions (never block input); loot pickup feedback (pooled burst + gold label + clink, only near local hero); level-up slam banner + gold flash + 130ms hit-stop; boss intro banner verified firing on awakening.

### Step 5 — Systems
- Enemy AI: flanking (melee slots ≥60° apart, measured 72.6° min gap), kiting (archer retreats 2 → 8.45u in 3s), aggro share (12u, +25 threat, last-known hunting), elite war cry (+25% dmg / +15% speed 6s, 0.9s gold telegraph, 14s cooldown), movement variety per archetype. Stagger-respecting.
- Quest chain: 9 persistent steps (enter the covenant → riftwalker) with XP/gold/gear rewards on existing paths; persists in `profile.meta.questChain`. Daily (10-pool) + weekly (8-pool) challenges, deterministic sha256 rotation, covenant-midnight America/Chicago resets. Quest log UI with QUESTS/CHALLENGES tabs.
- Achievements: 15 defs with real triggers and rewards (shards + titles via existing paths), panel with claim buttons. Tutorial: 8 contextual steps, skippable, persisted. Settings wired: large bars, enemy health bars, live keybind display (also fixed two wrong static labels). Accessibility: colorblind palettes (deuteranopia/protanopia/tritanopia) + text scaling 100/125/150%, persisted.
- Loot/crafting: 3 item sets (Blood Moon, Frozen Sanctum, Void Sovereign) with real 2pc/3pc bonuses; stash finished (24 slots base, +24/tab to 96, persists in `accounts.json`); visible gear (weapon mesh swaps per type/rarity, armor tint); Forge is a real crafting station — salvage to Covenant Shards (common 2 → mythic 40, set +50%), Temper Weapon (40 shards + 100g), Brew Elixir of Mending (15 + 40g), Re-roll Weapon Affix (25 + 60g).

## Before / after — headless numbers

| Metric | Before (AUDIT §1/§5.4) | After (final verification 2026-11-27) |
|---|---|---|
| Load event | 26,274 / 20,861 ms (pre-Step-2, Fonts hang) → 1,178 ms (§5.4) | **2,022 ms** (within §5.2 run-to-run variance 799–2,398 ms DCL) |
| DCL | 2,126 / 1,479 ms → 1,061 ms (§5.4) | **1,697 ms** |
| Lobby visible | never in 20s → 3,841 ms (§5.4) | **3,101 ms** |
| Dungeon entry (headless) | — | 75,270 ms from nav start (SwiftShader shader compile + starved main thread) |
| Lobby renderer.info (Low) | — | 37 calls / 12,998 tris (§5.4, n=15) |
| Lobby renderer.info (Medium) | — | **38 calls / 13,718 tris** (final, n=6) |
| Dungeon renderer.info (Low) | — | 408 calls / 55,216 tris (§5.4, n=3) → **402 calls / 50,660 tris** (final, n=8) |
| Dungeon renderer.info (Medium) | — | **505 calls / 49,314 tris** (final, n=5) |
| Dungeon renderer.info (High) | — | **418 calls / 43,953 tris** (final, n=4) |
| Dungeon renderer.info (Ultra) | — | **343 calls / 40,902 tris** (final, n=6) |
| Console errors (dungeon run) | 460 / 503 (§1 baseline) | **1** (Google Fonts tunnel only) |
| Page errors (dungeon run) | 1 (§1 baseline) | **0** |
| FBX 404s on dungeon entry | 66–68 | **0** |
| cinder_thrall.glb | 2,407,204 B / 49,548 tris | **648,640 B / 12,382 tris** |
| three.js fetched | 1,272,972 B unminified | **670,681 B minified** |
| Total per-load saving | — | **~4.6 MB** |

**Frame rates per quality tier: NOT measured.** Headless SwiftShader runs at ~0.07–0.2 fps in-dungeon — that is a software-rendering artifact, not a game measurement. Do not quote it as phone FPS. Real-device FPS per tier is the owner's step (Galaxy S21).

**Tier-vs-tier draw-call deltas are NOT established:** calls/tris decrease with tier in the final run (Low 402 → Ultra 343), which is scene drift over a ~17-minute live-dungeon sample (n=4–8 frames), not a tier effect.

**Auto-detect is not stable headless:** final run auto-detected Medium; §5.4 observed Low on the same 4-vCPU VM. Medium-on-S21 (8 cores) remains unconfirmed.

## Pass / fail checklist

- [x] Lobby loads, dungeon entered, boss present (headless)
- [x] 0 page errors, 1 console error (fonts tunnel only) in final run
- [x] 0 FBX 404s
- [x] All 4 quality tiers switch live and report correct `qualityEffective`
- [x] Quest log: 9 steps, step 1 DONE, step 2 ACTIVE; Challenges tab: 6 rows, populated promptly on entry
- [x] Achievements panel: 15 cards; Claim grants shards live
- [x] Forge panel: Temper / Brew / Re-roll + Use Elixir; Inventory STASH section (0/24)
- [x] Knockback/stagger harness 33/33; pack-AI harness 43/43; systems harness 74/74; quest harness 69/69; loot harness 70/70; gear-smoke: ALL PASSED
- [x] `node --check` passes on all edited files
- [ ] **Real-device FPS per tier on the Galaxy S21** — owner step, not done
- [ ] **Real-device listening check** (footsteps/music/drone loudness, cadence) — owner step, not done
- [ ] **Touch-control feel on the phone** — owner step, not done
- [ ] **15-minute thermal/session soak** — owner step, not done
- [ ] **Fresh Android APK** — BLOCKED: wrapper source not in workspace (see AUDIT.md §10). The installed app bundles the pre-AURA game; a Fly deploy does not update it.

## Known open items (not fixed)

- `run_completed` / victory podium never fires live: `Room.generatePostGameSummary()` has NO caller; `checkEndConditions()` only handles defeat. Boss-slayer/survivor achievements trigger off client-observable boss death instead.
- Nemesis flee double-handling: a warden can both flee (`nemesis_fled`) AND die (seal shatters) on one lethal blow (45% random flee can fire on the lethal hit and consumes the one lethal-escape arc). First warden flee is not deterministic.
- `on_connect` (`main.js:1527`) never rejoins the room after a WS drop — a dropped socket silently loses its server session.
- Intermittent `ReferenceError: step is not defined` (1 of ~7 headless runs, never reproduced, no undeclared bare `step` in the client tree) — sourceless, not fixed.
- Cosmetic 6×20px overlap sliver: procedural-floor panel corner sits behind skill-3's top edge (button renders above, no input blocked) — left deliberately.
- Animator quirk: `jump` can't interrupt `cast` (priority 45 < 50).
- `hero_death_alt_swordshield.fbx` and `hero_idle_alt03.fbx` ship on disk but no state maps to them.
- Still open from Step 2: renderer.js ember drift per-frame buffer upload; FBXLoader.js eager (99 KB); true dungeon-zone chunking (needs dungeon.js refactor); KTX2/Basis (no encoder on VM); wing-light source cleanup; oath-shrine light creation in ui/oathModal.js:71; legacy server/game/Boss.js dead code; first-frame shader compile ~6.2s under SwiftShader.
- Still open from Step 3: `AnimationStates.js` `setClips()` `clip.isAnimationClip` gate is still a silent-drop trap for future clip producers (the stamp in `MixamoRig.js` covers current clips).
- No caller passes `{heavy}` to `triggerAttackAnimation` from a server heavy swing yet — `player_attack_fx` passes `{heavy: msg.heavy === true}` and the server only broadcasts basic attacks there today.
- `gear_pickup` not converted to positional audio (server message carries no x/z).
