// Unified input: floating virtual joystick + touch-drag camera on phones,
// keyboard + mouse on desktop. Buttons are DOM elements registered by the HUD.

export type ButtonName = 'jump' | 'sprint' | 'action' | 'brake' | 'handbrake' | 'horn' | 'gas' | 'reverse' | 'camera' | 'phone';

export class Input {
  /** Movement / steering vector, x right, y forward, each in [-1, 1]. */
  move = { x: 0, y: 0 };
  /** Accumulated look delta in pixels since last frame. */
  look = { x: 0, y: 0 };
  private held = new Set<ButtonName>();
  private pressed = new Set<ButtonName>();
  private keys = new Set<string>();
  touchActive = false;
  /** Visual state for the joystick overlay. */
  stick = { active: false, ox: 0, oy: 0, x: 0, y: 0, radius: 60 };
  private stickId: number | null = null;
  private lookId: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private mouseDown = false;
  enabled = true;

  constructor(private el: HTMLElement) {
    el.addEventListener('touchstart', (e) => this.onTouchStart(e), { passive: false });
    el.addEventListener('touchmove', (e) => this.onTouchMove(e), { passive: false });
    el.addEventListener('touchend', (e) => this.onTouchEnd(e), { passive: false });
    el.addEventListener('touchcancel', (e) => this.onTouchEnd(e), { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      const b = this.keyToButton(e.code);
      if (b) this.press(b);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      const b = this.keyToButton(e.code);
      if (b) this.release(b);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.held.clear();
    });
    el.addEventListener('mousedown', (e) => {
      if (this.touchActive) return;
      this.mouseDown = true;
      this.lookLast = { x: e.clientX, y: e.clientY };
      if (e.button === 0 && document.pointerLockElement !== el && !matchMedia('(pointer: coarse)').matches) el.requestPointerLock?.();
    });
    window.addEventListener('mouseup', () => (this.mouseDown = false));
    window.addEventListener('mousemove', (e) => {
      if (this.touchActive) return;
      if (document.pointerLockElement === el) {
        this.look.x += e.movementX;
        this.look.y += e.movementY;
      } else if (this.mouseDown) {
        this.look.x += e.clientX - this.lookLast.x;
        this.look.y += e.clientY - this.lookLast.y;
        this.lookLast = { x: e.clientX, y: e.clientY };
      }
    });
  }

  private keyToButton(code: string): ButtonName | null {
    switch (code) {
      case 'Space':
        return 'jump';
      case 'ShiftLeft':
      case 'ShiftRight':
        return 'sprint';
      case 'KeyF':
      case 'KeyE':
      case 'Enter':
        return 'action';
      case 'KeyH':
        return 'horn';
      case 'KeyC':
        return 'camera';
      case 'KeyP':
      case 'Escape':
        return 'phone';
      default:
        return null;
    }
  }

  press(b: ButtonName) {
    if (!this.held.has(b)) this.pressed.add(b);
    this.held.add(b);
  }
  release(b: ButtonName) {
    this.held.delete(b);
  }
  isHeld(b: ButtonName) {
    return this.held.has(b);
  }
  /** True once per press. */
  wasPressed(b: ButtonName) {
    return this.pressed.has(b);
  }

  private onTouchStart(e: TouchEvent) {
    this.touchActive = true;
    e.preventDefault();
    for (const t of Array.from(e.changedTouches)) {
      const leftSide = t.clientX < window.innerWidth * 0.42;
      if (leftSide && this.stickId === null) {
        this.stickId = t.identifier;
        this.stick.active = true;
        this.stick.ox = t.clientX;
        this.stick.oy = t.clientY;
        this.stick.x = t.clientX;
        this.stick.y = t.clientY;
        this.stick.radius = Math.min(70, Math.max(46, window.innerHeight * 0.13));
      } else if (this.lookId === null) {
        this.lookId = t.identifier;
        this.lookLast = { x: t.clientX, y: t.clientY };
      }
    }
  }

  private onTouchMove(e: TouchEvent) {
    e.preventDefault();
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.stickId) {
        this.stick.x = t.clientX;
        this.stick.y = t.clientY;
        // floating stick: drag the origin along when pulled past the rim
        const dx = this.stick.x - this.stick.ox,
          dy = this.stick.y - this.stick.oy;
        const d = Math.hypot(dx, dy);
        const R = this.stick.radius;
        if (d > R * 1.25) {
          this.stick.ox += (dx / d) * (d - R * 1.25);
          this.stick.oy += (dy / d) * (d - R * 1.25);
        }
      } else if (t.identifier === this.lookId) {
        this.look.x += (t.clientX - this.lookLast.x) * 1.35;
        this.look.y += (t.clientY - this.lookLast.y) * 1.35;
        this.lookLast = { x: t.clientX, y: t.clientY };
      }
    }
  }

  private onTouchEnd(e: TouchEvent) {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.stickId) {
        this.stickId = null;
        this.stick.active = false;
      } else if (t.identifier === this.lookId) {
        this.lookId = null;
      }
    }
  }

  /** Call at the start of each frame. */
  update() {
    let x = 0,
      y = 0;
    if (this.stick.active) {
      const R = this.stick.radius;
      x = (this.stick.x - this.stick.ox) / R;
      y = -(this.stick.y - this.stick.oy) / R;
      const l = Math.hypot(x, y);
      if (l > 1) {
        x /= l;
        y /= l;
      }
      // dead zone with rescale
      const m = Math.hypot(x, y);
      const dz = 0.12;
      const k = m < dz ? 0 : (m - dz) / (1 - dz) / Math.max(m, 1e-4);
      x *= k;
      y *= k;
    }
    const K = this.keys;
    if (K.has('KeyW') || K.has('ArrowUp')) y += 1;
    if (K.has('KeyS') || K.has('ArrowDown')) y -= 1;
    if (K.has('KeyD') || K.has('ArrowRight')) x += 1;
    if (K.has('KeyA') || K.has('ArrowLeft')) x -= 1;
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    this.move.x = this.enabled ? x : 0;
    this.move.y = this.enabled ? y : 0;
  }

  /** Call at the end of each frame. */
  endFrame() {
    this.pressed.clear();
    this.look.x = 0;
    this.look.y = 0;
  }

  /** Keyboard throttle/brake for driving (touch uses pedal buttons). */
  get keyThrottle() {
    return this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
  }
  get keyBrake() {
    return this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
  }
  get keySteer() {
    return (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
  }
}
