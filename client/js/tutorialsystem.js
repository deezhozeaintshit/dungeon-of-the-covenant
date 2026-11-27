// TutorialSystem.js - Interactive Tutorial & Onboarding System
// [Step 5] The engine was real but never used: zero registerSteps()/start()
// calls anywhere, so a new player got no onboarding at all. Steps are now
// registered (DEFAULT_TUTORIAL_STEPS below) and fire IN CONTEXT, one at a
// time, driven by real game events via emit():
//   dungeon_entered -> move step shows on dungeon entry
//   moved           -> completes move, shows attack
//   attacked        -> completes attack, shows ability
//   ability_used    -> completes ability, shows quest log
//   quest_viewed    -> completes quest log, shows loot
//   loot_picked     -> completes loot, shows potion
//   potion_used     -> completes potion, shows forge/inventory
//   inventory_opened | forge_opened -> completes forge/inventory, shows boss
//   boss_defeated   -> completes the tutorial
// Every step can also be advanced with its Next button, and Skip ends the
// tutorial. Completion (finished OR skipped) is persisted to localStorage
// (`rpg_tutorial_done`) AND the player save (`progress.tutorialCompleted`),
// and a completed tutorial never re-triggers. start() is a no-op when done.
// DESIGN NOTE (headless-verified 2026-11-27): emit() acts ONLY on the
// current step's completeOn (plus the first step's trigger when inactive).
// Events for LATER steps are remembered in _seen and auto-skip that step
// when it is reached — they must NOT fast-forward past the teaching steps.
// The first version fast-forwarded, and the magnetic loot vacuum at spawn
// (gold flies to the player seconds after dungeon entry) jumped a fresh
// tutorial from the move step straight to the potion step, skipping the
// move/attack/ability/quest lessons entirely.
// Potions in this game are floor pickups that heal on walk-over
// (Room.js updateFloorLoot: potion_health heals 50% max HP on pickup), so
// "use a potion" is the potion_health pickup event. The "quest log" is the
// HUD quest banner (#hud-quest-banner) + objective tracker — there is no
// separate quest-log panel in the game.

// [Step 5] Step definitions. `trigger` = event that SHOWS this step;
// `completeOn` = event that auto-advances past it (Next button always works).
export const DEFAULT_TUTORIAL_STEPS = [
  {
    id: 'move', trigger: 'dungeon_entered', completeOn: 'moved',
    title: 'Move', highlight: '#joystick-zone',
    text: 'Move with WASD or the arrow keys — on touch, drag the joystick (bottom left). Walk forward to continue.',
    nextText: 'Got it',
  },
  {
    id: 'attack', trigger: 'moved', completeOn: 'attacked',
    title: 'Attack', highlight: '#btn-attack',
    text: 'Attack with E (or K), or tap the sword button. Hit an enemy to continue.',
    nextText: 'Got it',
  },
  {
    id: 'ability', trigger: 'attacked', completeOn: 'ability_used',
    title: 'Use an Ability', highlight: '#btn-skill-1',
    text: 'Abilities are keys 1, 2 and 3 (3 / R is your strongest). Use any ability to continue.',
    nextText: 'Got it',
  },
  {
    id: 'quest', trigger: 'ability_used', completeOn: 'quest_viewed',
    title: 'Quest Log', highlight: '#hud-quest-banner',
    text: 'Your quest is up here: shatter the Wing Soul-Seals, then face Malakor. Tap the quest banner to continue.',
    nextText: 'Got it',
  },
  {
    id: 'loot', trigger: 'quest_viewed', completeOn: 'loot_picked',
    title: 'Pick Up Loot', highlight: '#game-hud',
    text: 'Walk over gold, elixirs and gear to pick them up — loot flies to you when you get close. Pick something up to continue.',
    nextText: 'Got it',
  },
  {
    id: 'potion', trigger: 'loot_picked', completeOn: 'potion_used',
    title: 'Use a Potion', highlight: '#game-hud',
    text: 'Healing elixirs are floor pickups: walk over one to drink it and restore 50% of your max HP. Pick one up to continue.',
    nextText: 'Got it',
  },
  {
    id: 'forge', trigger: 'potion_used', completeOn: ['inventory_opened', 'forge_opened'],
    title: 'Forge & Inventory', highlight: '#btn-forge-toggle',
    text: 'Press I to open your inventory and equip gear, or tap FORGE to temper weapons and armor for gold. Open either to continue.',
    nextText: 'Got it',
  },
  {
    id: 'boss', trigger: ['inventory_opened', 'forge_opened'], completeOn: 'boss_defeated',
    title: 'Defeat the First Boss', highlight: '#boss-hud-bar',
    text: 'Last lesson: shatter both Wing Soul-Seals, then storm the Soul-Forge and defeat Malakor. Good hunting, hero.',
    nextText: 'To battle!',
  },
];

export const TUTORIAL_DONE_KEY = 'rpg_tutorial_done';

export class TutorialSystem {
  constructor(gameApp) {
    this.game = gameApp;
    this.active = false;
    this.currentStep = 0;
    this.steps = [];
    this.completed = false;
    // [Step 5] Events already observed this session (see emit()). A step
    // whose completeOn event is in here is auto-skipped when reached.
    this._seen = new Set();
    this.listeners = {
      onTutorialStart: [],
      onTutorialStep: [],
      onTutorialComplete: [],
      onTutorialSkip: []
    };
    this._loadDone();
  }

  // [Step 5] Persistence: finished OR skipped counts as done.
  _loadDone() {
    try {
      this.completed = localStorage.getItem(TUTORIAL_DONE_KEY) === '1';
    } catch (e) { this.completed = false; }
    // The player save is the second source (loaded by the game app).
    try {
      const save = JSON.parse(localStorage.getItem('rpg_covenant_save') || 'null');
      if (save && save.progress && save.progress.tutorialCompleted) this.completed = true;
    } catch (e) { /* malformed save — localStorage key is authoritative */ }
  }

  _persistDone() {
    this.completed = true;
    try { localStorage.setItem(TUTORIAL_DONE_KEY, '1'); } catch (e) {}
    // Also persist into the player save so it travels with the save file.
    try {
      const raw = localStorage.getItem('rpg_covenant_save');
      if (raw) {
        const save = JSON.parse(raw);
        save.progress = save.progress || {};
        save.progress.tutorialCompleted = true;
        localStorage.setItem('rpg_covenant_save', JSON.stringify(save));
      }
    } catch (e) {}
  }

  isDone() { return this.completed; }

  // Define tutorial steps
  registerSteps(steps) {
    this.steps = steps;
  }

  // [Step 5] Contextual driver. Events arrive from real gameplay (see the
  // header). If the tutorial is done, every emit is a no-op. If it has not
  // started yet, only the first step's trigger starts it. While active, an
  // event matching the CURRENT step's completeOn advances — and nothing
  // else does. Events for later steps are remembered in _seen; showStep()
  // auto-skips a step whose moment already passed when it is reached.
  // (Deliberately no fast-forward: the spawn loot vacuum fires loot_picked
  // seconds after entry, and fast-forwarding on it skipped the move /
  // attack / ability / quest lessons for a brand-new player.)
  emit(eventName) {
    if (this.completed || !this.steps.length) return;
    if (!this.active) {
      // Before the tutorial starts, events are ignored AND forgotten —
      // a 'moved' emitted before dungeon entry must not auto-skip the
      // move step the moment the tutorial starts.
      const first = this.steps[0];
      if (this._matches(first.trigger, eventName)) this.start();
      return;
    }
    this._seen.add(eventName);
    const step = this.steps[this.currentStep];
    if (!step) return;
    if (this._matches(step.completeOn, eventName)) this.next();
  }

  _matches(spec, eventName) {
    if (!spec) return false;
    return Array.isArray(spec) ? spec.includes(eventName) : spec === eventName;
  }

  // Start tutorial
  start() {
    if (this.completed) return;
    if (!this.active && this.steps.length > 0) {
      this.active = true;
      this.currentStep = 0;
      this.showStep();
      this.notifyListeners('onTutorialStart');
    }
  }

  // Show current step
  showStep() {
    // [Step 5] Auto-skip steps whose completion already happened (e.g. the
    // player picked up loot before reaching the loot step, or the boss died
    // before the boss step) — never show a stale step.
    while (this.currentStep < this.steps.length) {
      const s = this.steps[this.currentStep];
      const done = s.completeOn &&
        (Array.isArray(s.completeOn)
          ? s.completeOn.some(e => this._seen.has(e))
          : this._seen.has(s.completeOn));
      if (!done) break;
      this.currentStep++;
    }
    if (this.currentStep >= this.steps.length) {
      this.complete();
      return;
    }

    const step = this.steps[this.currentStep];
    this.notifyListeners('onTutorialStep', { step: this.currentStep, total: this.steps.length, data: step });

    // Highlight target element
    if (step.highlight) {
      const el = document.querySelector(step.highlight);
      if (el) {
        el.classList.add('tutorial-highlight');
        step.highlightElement = el;
      }
    }

    // Show tooltip
    this.showTooltip(step);
  }

  // Show tooltip
  showTooltip(step) {
    // Remove existing tooltip
    const existing = document.querySelector('.tutorial-tooltip');
    if (existing) existing.remove();

    const tooltip = document.createElement('div');
    tooltip.className = 'tutorial-tooltip';
    tooltip.setAttribute('role', 'dialog');
    tooltip.setAttribute('aria-label', `Tutorial step: ${step.title || ''}`);
    tooltip.innerHTML = `
      <div class="tooltip-content">
        <span class="tooltip-title">${step.title || ''}</span>
        <p class="tooltip-text">${step.text || ''}</p>
        <div class="tooltip-actions">
          <button class="btn-tutorial-next">${step.nextText || 'Next'}</button>
          <button class="btn-tutorial-skip">Skip</button>
        </div>
      </div>
    `;

    // Position tooltip
    if (step.highlightElement) {
      const rect = step.highlightElement.getBoundingClientRect();
      tooltip.style.position = 'fixed';
      tooltip.style.left = `${rect.right + 10}px`;
      tooltip.style.top = `${rect.top}px`;
    } else {
      tooltip.style.position = 'fixed';
      tooltip.style.bottom = '20px';
      tooltip.style.left = '50%';
      tooltip.style.transform = 'translateX(-50%)';
    }

    document.body.appendChild(tooltip);

    // Bind buttons
    tooltip.querySelector('.btn-tutorial-next').addEventListener('click', () => this.next());
    tooltip.querySelector('.btn-tutorial-skip').addEventListener('click', () => this.skip());
  }

  _clearCurrentHighlight() {
    const step = this.steps[this.currentStep];
    if (step && step.highlightElement) {
      step.highlightElement.classList.remove('tutorial-highlight');
      step.highlightElement = null;
    }
  }

  // Go to next step
  next() {
    // Clear highlight
    this._clearCurrentHighlight();

    this.currentStep++;
    this.showStep();
  }

  // Skip tutorial
  skip() {
    this.notifyListeners('onTutorialSkip');
    this.complete();
  }

  // Complete tutorial
  complete() {
    this.active = false;
    this.currentStep = 0;

    // Clear all highlights
    document.querySelectorAll('.tutorial-highlight').forEach(el => {
      el.classList.remove('tutorial-highlight');
    });

    // Remove tooltip
    const tooltip = document.querySelector('.tutorial-tooltip');
    if (tooltip) tooltip.remove();

    // [Step 5] Persist completion — never re-triggers after this.
    this._persistDone();
    this.notifyListeners('onTutorialComplete');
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
          console.error('TutorialSystem: Listener error:', error);
        }
      }
    }
  }
}
