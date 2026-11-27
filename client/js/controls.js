// controls.js - Touch Virtual Joystick, Ability Arc & Keyboard Controls
export class GameControls {
  constructor(callbacks = {}) {
    this.callbacks = callbacks; // onInput(vector, rotation), onAction(actionName, targetPos, rotation, targetId), onHorn(), onPing(type, targetPos)

    this.moveVector = { x: 0, z: 0 };
    this.aimRotation = 0;
    this.playerPos = { x: 0, z: 0 };
    this.targetEnemy = null;
    this.keys = {};
    this.joystickActive = false;
    this.touchId = null;
    this.joyOrigin = { x: 0, y: 0 };
    this.maxRadius = 55;

    this.cooldowns = { skill1: 0, skill2: 0, skill3: 0, attack: 0 };

    this.injectPhoneFixes();
    this.initJoystick();
    this.initButtons();
    this.initKeyboard();
  }

  // Step 4 (phone-first): the touch sizes live in style.css, which this
  // workstream does not own — enforce the 56px minimum touch target and
  // undo the phone media-query shrink here so the live sizes are right.
  // Before: .abilities-zone scale(0.86) on <=480px shrank 60px skill
  // buttons to 51.6px and the 52px ping button to 44.7px.
  injectPhoneFixes() {
    if (typeof document === 'undefined') return;
    if (document.getElementById('dotc-step4-touch')) return;
    const style = document.createElement('style');
    style.id = 'dotc-step4-touch';
    style.textContent = [
      '/* Step 4: 56px minimum touch targets, no scale-shrink on phones */',
      '.action-btn{min-width:56px!important;min-height:56px!important}',
      '#btn-open-ping{width:56px!important;height:56px!important}',
      '.action-btn.touch-press{transform:scale(.9);filter:brightness(1.25)}',
      '@media (max-width:480px){',
      '  .abilities-zone{transform:none!important;bottom:calc(84px + var(--safe-b))!important}',
      '}',
      '@media (max-height:500px) and (orientation:landscape){',
      '  .abilities-zone{transform:none!important}',
      '}',
    ].join('\n');
    document.head.appendChild(style);
  }

  setTarget(targetEnemy) {
    this.targetEnemy = targetEnemy;
  }

  setPlayerPos(x, z) {
    this.playerPos.x = x;
    this.playerPos.z = z;
  }

  getAimData() {
    let targetPos = null;
    let rotation = this.aimRotation;

    if (this.targetEnemy) {
      targetPos = { x: this.targetEnemy.x, z: this.targetEnemy.z };
      const dx = this.targetEnemy.x - this.playerPos.x;
      const dz = this.targetEnemy.z - this.playerPos.z;
      if (Math.hypot(dx, dz) > 0.2) {
        rotation = Math.atan2(dx, dz);
        this.aimRotation = rotation;
      }
    } else if (this.moveVector.x !== 0 || this.moveVector.z !== 0) {
      targetPos = {
        x: this.playerPos.x + this.moveVector.x * 7,
        z: this.playerPos.z + this.moveVector.z * 7
      };
      rotation = Math.atan2(this.moveVector.x, this.moveVector.z);
      this.aimRotation = rotation;
    } else {
      targetPos = {
        x: this.playerPos.x + Math.sin(this.aimRotation) * 7,
        z: this.playerPos.z + Math.cos(this.aimRotation) * 7
      };
    }

    return { targetPos, rotation, targetId: this.targetEnemy ? this.targetEnemy.id : null };
  }

  initJoystick() {
    const zone = document.getElementById('joystick-zone');
    const base = document.getElementById('joystick-base');
    const knob = document.getElementById('joystick-knob');

    if (!zone || !base || !knob) return;

    // Make joystick always visible at default resting spot
    base.classList.remove('hidden');
    base.style.left = '95px';
    base.style.top = 'auto';
    base.style.bottom = '25px';

    // Step 4: 3px dead zone (was 6px) with rescaled magnitude so full
    // deflection is still reached exactly at the stick edge — no dead
    // band at the rim, no jump just outside the dead zone.
    const STICK_DEAD_ZONE = 3;

    const updateStick = (clientX, clientY) => {
      const dx = clientX - this.joyOrigin.x;
      const dy = clientY - this.joyOrigin.y;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      const clampedDist = Math.min(dist, this.maxRadius);
      const knobX = Math.cos(angle) * clampedDist;
      const knobY = Math.sin(angle) * clampedDist;
      // Keep the knob's own -50% centering: the CSS translate(-50%,-50%)
      // is overwritten by this inline transform, so re-apply it here.
      // (Before: the knob sat 27px down-right of the stick centre.)
      knob.style.transform = `translate(${knobX}px, ${knobY}px) translate(-50%, -50%)`;

      if (dist > STICK_DEAD_ZONE) {
        const mag = Math.min(1, (dist - STICK_DEAD_ZONE) / (this.maxRadius - STICK_DEAD_ZONE));
        this.rawStick = {
          x: Math.cos(angle) * mag,
          z: Math.sin(angle) * mag
        };
      } else {
        this.rawStick = { x: 0, z: 0 };
      }
    };

    const resetStick = () => {
      this.joystickActive = false;
      this.touchId = null;
      base.style.left = '95px';
      base.style.top = 'auto';
      base.style.bottom = '25px';
      knob.style.transform = `translate(-50%, -50%)`;
      this.rawStick = { x: 0, z: 0 };
      this.moveVector.x = 0;
      this.moveVector.z = 0;
    };

    // TOUCH EVENTS
    zone.addEventListener('touchstart', (e) => {
      e.preventDefault();
      // Step 4: a second finger landing in the zone while steering must
      // not steal the stick origin (and lifting it must not kill the
      // stick while the first finger still steers).
      if (this.joystickActive) return;
      const touch = e.changedTouches[0];
      this.touchId = touch.identifier;
      this.joystickActive = true;
      const rect = zone.getBoundingClientRect();
      this.joyOrigin = { x: touch.clientX, y: touch.clientY };

      base.style.bottom = 'auto';
      base.style.left = `${touch.clientX - rect.left}px`;
      base.style.top = `${touch.clientY - rect.top}px`;
      knob.style.transform = `translate(-50%, -50%)`;
    }, { passive: false });

    zone.addEventListener('touchmove', (e) => {
      e.preventDefault();
      if (!this.joystickActive) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === this.touchId) {
          updateStick(touch.clientX, touch.clientY);
          break;
        }
      }
    }, { passive: false });

    const endJoystickTouch = (e) => {
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.touchId) {
          resetStick();
          break;
        }
      }
    };
    zone.addEventListener('touchend', endJoystickTouch);
    zone.addEventListener('touchcancel', endJoystickTouch);

    // MOUSE DRAG EVENTS (For Desktop / Laptop Testing of Mobile Controls)
    let mouseDragging = false;
    zone.addEventListener('mousedown', (e) => {
      e.preventDefault();
      mouseDragging = true;
      this.joystickActive = true;
      const rect = zone.getBoundingClientRect();
      this.joyOrigin = { x: e.clientX, y: e.clientY };

      base.style.bottom = 'auto';
      base.style.left = `${e.clientX - rect.left}px`;
      base.style.top = `${e.clientY - rect.top}px`;
      knob.style.transform = `translate(-50%, -50%)`;
    });

    window.addEventListener('mousemove', (e) => {
      if (!mouseDragging) return;
      updateStick(e.clientX, e.clientY);
    });

    window.addEventListener('mouseup', () => {
      if (mouseDragging) {
        mouseDragging = false;
        resetStick();
      }
    });
  }

  initButtons() {
    const bindBtn = (id, actionName) => {
      const btn = document.getElementById(id);
      if (!btn) return;

      const fire = () => {
        if (navigator.vibrate) navigator.vibrate(20);
        const aim = this.getAimData();
        if (this.callbacks.onAction) {
          this.callbacks.onAction(actionName, aim.targetPos, aim.rotation, aim.targetId);
        }
      };

      // Step 4 — no accidental taps: a touch fires ONLY on touchend, and
      // only if the finger lifted within 12px of where it landed and is
      // still over the button. A swipe that starts on a button (e.g. a
      // camera-drag thumb landing on a skill) or slides across one no
      // longer fires it. touchstart preventDefault still blocks the
      // synthetic mouse event, so there is no double-fire.
      // Mouse keeps the old immediate mousedown behaviour (no swipe
      // ambiguity with a mouse press).
      let pending = null; // { id, x, y }
      btn.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const t = e.changedTouches[0];
        pending = { id: t.identifier, x: t.clientX, y: t.clientY };
        btn.classList.add('touch-press');
      }, { passive: false });
      btn.addEventListener('touchmove', (e) => {
        if (!pending) return;
        for (const t of e.changedTouches) {
          if (t.identifier === pending.id) {
            if (Math.hypot(t.clientX - pending.x, t.clientY - pending.y) > 12) {
              pending = null;
              btn.classList.remove('touch-press');
            }
            break;
          }
        }
      }, { passive: true });
      const endTouch = (e) => {
        if (!pending) return;
        for (const t of e.changedTouches) {
          if (t.identifier === pending.id) {
            const r = btn.getBoundingClientRect();
            const inside = t.clientX >= r.left && t.clientX <= r.right &&
              t.clientY >= r.top && t.clientY <= r.bottom;
            const moved = Math.hypot(t.clientX - pending.x, t.clientY - pending.y);
            pending = null;
            btn.classList.remove('touch-press');
            if (inside && moved <= 12) {
              e.preventDefault();
              e.stopPropagation();
              fire();
            }
            break;
          }
        }
      };
      btn.addEventListener('touchend', endTouch, { passive: false });
      btn.addEventListener('touchcancel', () => {
        pending = null;
        btn.classList.remove('touch-press');
      });
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fire();
      });
    };

    bindBtn('btn-attack', 'attack');
    bindBtn('btn-skill-1', 'skill1');
    bindBtn('btn-skill-2', 'skill2');
    bindBtn('btn-skill-3', 'skill3');
    bindBtn('btn-dash', 'dash');
    bindBtn('btn-jump', 'jump');

    this.prevPadButtons = {};
    this.attackHoldTimer = 0;
    this.initGamepadEvents();

    // War Horn
    const hornBtn = document.getElementById('btn-war-horn');
    if (hornBtn) {
      hornBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (navigator.vibrate) navigator.vibrate(50);
        this.triggerGamepadRumble(160, 0.7, 0.9);
        if (this.callbacks.onHorn) this.callbacks.onHorn();
      });
    }

    // Ping Trigger Button & Wheel
    const pingTrigger = document.getElementById('btn-open-ping');
    const pingWheel = document.getElementById('ping-wheel');
    if (pingTrigger && pingWheel) {
      pingTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        pingWheel.classList.toggle('hidden');
      });

      pingWheel.querySelectorAll('.ping-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const pingType = btn.getAttribute('data-ping');
          pingWheel.classList.add('hidden');
          const aim = this.getAimData();
          if (this.callbacks.onPing) {
            this.callbacks.onPing(pingType, aim.targetPos);
          }
        });
      });
    }

    // Secret Tab Toggle
    const secretBtn = document.getElementById('btn-secret-toggle');
    const secretCard = document.getElementById('secret-card-panel');
    const closeSecret = document.getElementById('btn-close-secret');
    if (secretBtn && secretCard) {
      secretBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        secretCard.classList.toggle('hidden');
      });
      if (closeSecret) {
        closeSecret.addEventListener('click', () => secretCard.classList.add('hidden'));
      }
    }
  }

  initGamepadEvents() {
    window.addEventListener('gamepadconnected', (e) => {
      const txt = document.getElementById('gamepad-status-text');
      const badge = document.getElementById('gamepad-hud-badge');
      if (txt) txt.innerText = 'PAD ACTIVE';
      if (badge) {
        badge.style.background = 'rgba(16, 185, 129, 0.35)';
        badge.style.borderColor = '#34d399';
      }
      this.triggerGamepadRumble(140, 0.5, 0.8);
    });
    window.addEventListener('gamepaddisconnected', () => {
      const txt = document.getElementById('gamepad-status-text');
      if (txt) txt.innerText = 'PAD READY';
    });
  }

  triggerGamepadRumble(durationMs = 80, weakMagnitude = 0.4, strongMagnitude = 0.6) {
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (const pad of pads) {
        if (pad && pad.vibrationActuator && typeof pad.vibrationActuator.playEffect === 'function') {
          pad.vibrationActuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: durationMs,
            weakMagnitude,
            strongMagnitude
          }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  initKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (['input', 'textarea'].includes(document.activeElement.tagName.toLowerCase())) return;
      this.keys[e.code] = true;

      const aim = this.getAimData();

      if (e.code === 'Space' || e.code === 'KeyJ') {
        e.preventDefault();
        if (this.callbacks.onAction) this.callbacks.onAction('jump', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'KeyE' || e.code === 'KeyK') {
        e.preventDefault();
        if (this.callbacks.onAction) this.callbacks.onAction('attack', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        e.preventDefault();
        if (this.callbacks.onAction) this.callbacks.onAction('dash', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'Digit1') {
        if (this.callbacks.onAction) this.callbacks.onAction('skill1', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'Digit2') {
        if (this.callbacks.onAction) this.callbacks.onAction('skill2', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'Digit3' || e.code === 'KeyR') {
        if (this.callbacks.onAction) this.callbacks.onAction('skill3', aim.targetPos, aim.rotation, aim.targetId);
      } else if (e.code === 'KeyF') {
        if (this.callbacks.onAction) this.callbacks.onAction('loot', aim.targetPos, aim.rotation, aim.targetId);
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
    });
  }

  // [Step 5] Live keybind table — the single source of truth for the
  // settings Controls tab. These are the bindings initKeyboard() and
  // main.js's HUD shortcuts actually implement. NOTE the old static panel
  // text was wrong in two places: it said Attack = Space (Space is Jump;
  // attack is E / K) and Rotate Camera = Q / E (no keyboard binding exists
  // for camera rotate — on-screen buttons / gamepad right stick only, and
  // E is attack). War Horn likewise has no key — HUD button only.
  getKeybinds() {
    return [
      { action: 'Move', keys: 'W A S D / Arrow keys', source: 'keyboard' },
      { action: 'Jump', keys: 'Space / J', source: 'keyboard' },
      { action: 'Attack', keys: 'E / K', source: 'keyboard' },
      { action: 'Skill 1', keys: '1', source: 'keyboard' },
      { action: 'Skill 2', keys: '2', source: 'keyboard' },
      { action: 'Skill 3', keys: '3 / R', source: 'keyboard' },
      { action: 'Dash', keys: 'Shift', source: 'keyboard' },
      { action: 'Loot (vacuum)', keys: 'F', source: 'keyboard' },
      { action: 'Inventory', keys: 'I', source: 'keyboard' },
      { action: 'Clean HUD', keys: 'H', source: 'keyboard' },
      { action: 'Minimap', keys: 'G', source: 'keyboard' },
      { action: 'Audio on/off', keys: 'M', source: 'keyboard' },
      { action: 'Close panels', keys: 'Esc', source: 'keyboard' },
      { action: 'Rotate camera', keys: 'On-screen ◀ ▶ buttons / gamepad right stick', source: 'button' },
      { action: 'War Horn', keys: 'HUD 📯 button', source: 'button' },
    ];
  }

  // [Step 5] Live touch layout for the settings Controls tab: the touch
  // preference (Auto/On/Off), whether touch controls are currently active,
  // and where the touch controls live on screen.
  getTouchLayout() {
    const tc = (typeof window !== 'undefined' && window.gameApp && window.gameApp.touchControls) || null;
    return {
      preference: tc ? tc.preference : 'auto',
      active: tc ? !!tc.active : false,
      detected: tc ? !!tc.detected : false,
      joystick: 'Floating joystick — bottom-left zone (appears where the thumb lands)',
      buttons: 'Attack / Skills / Dash / Jump — bottom-right ability arc (56px targets)',
    };
  }

  setCameraYaw(yaw) {
    this.cameraYaw = yaw || 0;
  }

  update(dt) {
    let rx = 0;
    let rz = 0;

    // 1. Poll Connected HTML5 Gamepad Controller (Xbox / PlayStation / USB / Bluetooth)
    let padStickUsed = false;
    const pads = (typeof navigator !== 'undefined' && navigator.getGamepads) ? navigator.getGamepads() : [];
    const activePad = Array.from(pads || []).find(p => p && p.connected);

    if (activePad) {
      const txt = document.getElementById('gamepad-status-text');
      if (txt && txt.innerText !== 'PAD ACTIVE') txt.innerText = 'PAD ACTIVE';

      // Left Thumbstick (Axes 0 & 1): 360° Analog Movement
      const lx = activePad.axes[0] || 0;
      const ly = activePad.axes[1] || 0;
      if (Math.hypot(lx, ly) > 0.16) {
        rx = lx;
        rz = ly;
        padStickUsed = true;
        const knob = document.getElementById('joystick-knob');
        if (knob) {
          knob.style.transform = `translate(${Math.round(lx * 42)}px, ${Math.round(ly * 42)}px) translate(-50%, -50%)`;
        }
      }

      // Right Thumbstick (Axes 2 & 3): 3D Camera Rotation & Zoom
      const rStickX = activePad.axes[2] || 0;
      const rStickY = activePad.axes[3] || 0;
      if (Math.abs(rStickX) > 0.22 && window.game?.renderer) {
        window.game.renderer.rotateBy(rStickX * dt * 2.3);
      }
      if (Math.abs(rStickY) > 0.28 && window.game?.renderer) {
        window.game.renderer.zoomBy(rStickY * dt * 14.0);
      }

      // Helper for edge-triggered button press
      const isPressed = (idx) => Boolean(activePad.buttons[idx]?.pressed || (activePad.buttons[idx]?.value || 0) > 0.55);
      const justPressed = (idx) => {
        const cur = isPressed(idx);
        const prev = Boolean(this.prevPadButtons[idx]);
        this.prevPadButtons[idx] = cur;
        return cur && !prev;
      };

      const aim = this.getAimData();

      // A / Cross (0): Jump Over Ledges & Pull Loot (or Start Quickplay if on Lobby screen)
      if (justPressed(0)) {
        const lobbyScreen = document.getElementById('lobby-screen');
        if (lobbyScreen && !lobbyScreen.classList.contains('hidden')) {
          document.getElementById('btn-quickplay')?.click();
        } else {
          this.triggerGamepadRumble(60, 0.3, 0.5);
          if (this.callbacks.onAction) this.callbacks.onAction('jump', aim.targetPos, aim.rotation, aim.targetId);
        }
      }

      // B / Circle (1): Tactical Dash (or close open modals)
      if (justPressed(1)) {
        this.triggerGamepadRumble(75, 0.4, 0.6);
        if (this.callbacks.onAction) this.callbacks.onAction('dash', aim.targetPos, aim.rotation, aim.targetId);
      }

      // X / Square (2) or RT / R2 (7): Primary Attack (supports tap OR hold!)
      const holdingAttack = isPressed(2) || isPressed(7);
      if (justPressed(2) || justPressed(7)) {
        this.triggerGamepadRumble(55, 0.35, 0.55);
        if (this.callbacks.onAction) this.callbacks.onAction('attack', aim.targetPos, aim.rotation, aim.targetId);
        this.attackHoldTimer = 0.28;
      } else if (holdingAttack) {
        this.attackHoldTimer -= dt;
        if (this.attackHoldTimer <= 0) {
          this.attackHoldTimer = 0.32;
          this.triggerGamepadRumble(40, 0.25, 0.4);
          if (this.callbacks.onAction) this.callbacks.onAction('attack', aim.targetPos, aim.rotation, aim.targetId);
        }
      }

      // Y / Triangle (3): Skill 1
      if (justPressed(3)) {
        this.triggerGamepadRumble(95, 0.5, 0.75);
        if (this.callbacks.onAction) this.callbacks.onAction('skill1', aim.targetPos, aim.rotation, aim.targetId);
      }

      // LB / L1 (4): Skill 2
      if (justPressed(4)) {
        this.triggerGamepadRumble(95, 0.5, 0.75);
        if (this.callbacks.onAction) this.callbacks.onAction('skill2', aim.targetPos, aim.rotation, aim.targetId);
      }

      // RB / R1 (5): Skill 3 (Ultimate)
      if (justPressed(5)) {
        this.triggerGamepadRumble(140, 0.7, 0.95);
        if (this.callbacks.onAction) this.callbacks.onAction('skill3', aim.targetPos, aim.rotation, aim.targetId);
      }

      // LT / L2 (6): War Horn & Vacuum Loot
      if (justPressed(6)) {
        this.triggerGamepadRumble(120, 0.6, 0.85);
        if (this.callbacks.onAction) this.callbacks.onAction('loot', aim.targetPos, aim.rotation, aim.targetId);
        if (this.callbacks.onHorn) this.callbacks.onHorn();
      }

      // Back / Select (8): Toggle Clean HUD [H]
      if (justPressed(8)) {
        document.getElementById('btn-clean-hud')?.click();
      }

      // Start / Options (9): Generate Next Procedural Floor [N]
      if (justPressed(9)) {
        document.getElementById('btn-generate-floor')?.click();
      }

      // D-Pad (12=Up, 13=Down, 14=Left, 15=Right): Tactical Party Commands
      if (justPressed(12)) document.getElementById('btn-tac-attack')?.click();
      if (justPressed(13)) document.getElementById('btn-tac-regroup')?.click();
      if (justPressed(14)) document.getElementById('btn-tac-loot')?.click();
      if (justPressed(15)) document.getElementById('btn-tac-heal')?.click();
    }

    if (!padStickUsed) {
      if (this.joystickActive && this.rawStick) {
        rx = this.rawStick.x;
        rz = this.rawStick.z;
      } else {
        if (this.keys['KeyW'] || this.keys['ArrowUp']) rz -= 1;
        if (this.keys['KeyS'] || this.keys['ArrowDown']) rz += 1;
        if (this.keys['KeyA'] || this.keys['ArrowLeft']) rx -= 1;
        if (this.keys['KeyD'] || this.keys['ArrowRight']) rx += 1;

        const len = Math.hypot(rx, rz);
        if (len > 0) {
          rx /= len;
          rz /= len;
        }
      }
    }

    if (Math.hypot(rx, rz) > 0.01) {
      const cos = Math.cos(this.cameraYaw || 0);
      const sin = Math.sin(this.cameraYaw || 0);
      this.moveVector.x = rx * cos + rz * sin;
      this.moveVector.z = -rx * sin + rz * cos;
      this.aimRotation = Math.atan2(this.moveVector.x, this.moveVector.z);
    } else {
      this.moveVector.x = 0;
      this.moveVector.z = 0;
    }

    if (this.callbacks.onInput) {
      this.callbacks.onInput(this.moveVector, this.aimRotation);
    }
  }

  setSkillInfo(skills) {
    // skills = [{ name, icon }, { name, icon }, { name, icon }]
    if (!skills) return;
    skills.forEach((s, idx) => {
      const num = idx + 1;
      const iconEl = document.getElementById(`skill-${num}-icon`);
      const labelEl = document.getElementById(`skill-${num}-label`);
      if (iconEl && s.icon) iconEl.innerText = s.icon;
      if (labelEl && s.name) labelEl.innerText = s.name;
    });
  }
}
