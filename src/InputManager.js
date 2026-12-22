// Collects keyboard, on-screen touch buttons and canvas drag/wheel input.
// It produces plain numbers; it knows nothing about cars or cameras.

/** Physical key positions (KeyboardEvent.code), so WASD works on any keyboard layout. */
const KEY_BINDINGS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
};
const RESET_KEY = 'KeyR';

const HOLD_CONTROLS = ['throttle', 'brake', 'left', 'right', 'handbrake'];

const CODE_TO_CONTROL = new Map();
for (const [control, codes] of Object.entries(KEY_BINDINGS)) {
  for (const code of codes) CODE_TO_CONTROL.set(code, control);
}

export class InputManager {
  /**
   * @param {object} options
   * @param {HTMLElement} options.canvas        receives drag-to-orbit and wheel-to-zoom
   * @param {HTMLElement} options.controlsRoot  contains buttons with a data-control attribute
   */
  constructor({ canvas, controlsRoot }) {
    this._keysDown = new Set();
    this._touchHeld = { throttle: 0, brake: 0, left: 0, right: 0, handbrake: 0 };
    this._pointerControl = new Map(); // pointerId -> control name, for held on-screen buttons
    this._buttons = new Map(); // control name -> [elements]
    this._resetRequested = false;

    this._look = { dx: 0, dy: 0, zoom: 0 };
    this._lookPointerId = null;
    this._lastX = 0;
    this._lastY = 0;

    this._externalHeld = new Map();
    this._externalSteer = 0;
    this._state = { throttle: 0, brake: 0, steer: 0, handbrake: false };

    this._bindKeyboard();
    this._bindButtons(controlsRoot);
    this._bindLook(canvas);
    this._bindGlobalRelease();
    this._bindFullscreenState();
  }

  // --- Public API ---------------------------------------------------------------


  setExternalControl(control, pointerId, down) {
    if (!['throttle','brake','handbrake'].includes(control)) return;
    let ids=this._externalHeld.get(control); if(!ids){ids=new Set();this._externalHeld.set(control,ids);}
    down?ids.add(pointerId):ids.delete(pointerId); if(!ids.size)this._externalHeld.delete(control);
  }
  setExternalSteer(value) { this._externalSteer=Math.max(-1,Math.min(1,Number(value)||0)); }
  requestReset() { this._resetRequested=true; }

  /** Current driving input. The returned object is reused every call. */
  getState() {
    const s = this._state;
    s.throttle = (this._isDown('throttle') || this._externalHeld.has('throttle')) ? 1 : 0;
    s.brake = (this._isDown('brake') || this._externalHeld.has('brake')) ? 1 : 0;
    s.steer = this._externalSteer || ((this._isDown('left') ? 1 : 0) - (this._isDown('right') ? 1 : 0));
    s.handbrake = this._isDown('handbrake') || this._externalHeld.has('handbrake');
    return s;
  }

  /** True once per press of R / the on-screen reset button. */
  consumeReset() {
    const requested = this._resetRequested;
    this._resetRequested = false;
    return requested;
  }

  /** Pointer drag (pixels) and wheel movement since the last call, written into `out`. */
  consumeLook(out) {
    out.dx = this._look.dx;
    out.dy = this._look.dy;
    out.zoom = this._look.zoom;
    this._look.dx = 0;
    this._look.dy = 0;
    this._look.zoom = 0;
    return out;
  }

  // --- Internals ------------------------------------------------------------------

  _isDown(control) {
    if (this._touchHeld[control] > 0) return true;
    return KEY_BINDINGS[control].some((code) => this._keysDown.has(code));
  }

  _toggleFullscreen() {
    const doc = document;
    const root = doc.documentElement;
    const fsEl = doc.fullscreenElement || doc.webkitFullscreenElement;
    if (fsEl) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      exit?.call(doc)?.catch?.(() => {});
    } else {
      const req = root.requestFullscreen || root.webkitRequestFullscreen;
      req?.call(root)?.catch?.(() => {});
    }
  }

  _bindFullscreenState() {
    const sync = () => {
      const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
      for (const button of this._buttons.get('fullscreen') ?? []) {
        button.classList.toggle('active-fs', active);
      }
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts alone
      if (e.code === RESET_KEY) {
        if (!e.repeat) this._resetRequested = true;
        e.preventDefault();
        return;
      }
      if (CODE_TO_CONTROL.has(e.code)) {
        this._keysDown.add(e.code);
        e.preventDefault(); // stop Space / arrows from scrolling the page
      }
    });
    window.addEventListener('keyup', (e) => {
      this._keysDown.delete(e.code);
    });
    // Never leave a key "stuck" when the window loses focus.
    const releaseAll = () => this._releaseEverything();
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
  }

  _bindButtons(root) {
    const buttons = root ? root.querySelectorAll('[data-control]') : [];
    for (const button of buttons) {
      const control = button.dataset.control;
      if (!this._buttons.has(control)) this._buttons.set(control, []);
      this._buttons.get(control).push(button);

      button.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { button.setPointerCapture(e.pointerId); } catch { /* not fatal: the global release below covers it */ }
        if (control === 'fullscreen') {
          this._toggleFullscreen();
          button.classList.add('active');
          return;
        }
        if (control === 'reset') {
          this._resetRequested = true;
          button.classList.add('active');
          return;
        }
        if (!HOLD_CONTROLS.includes(control)) return;
        this._pointerControl.set(e.pointerId, control);
        this._touchHeld[control]++;
        this._refreshButton(control);
      });
    }
  }

  _bindLook(canvas) {
    canvas.addEventListener('pointerdown', (e) => {
      if (this._lookPointerId !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._lookPointerId = e.pointerId;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._lookPointerId) return;
      this._look.dx += e.clientX - this._lastX;
      this._look.dy += e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._look.zoom += e.deltaY;
    }, { passive: false });
  }

  /** pointerup/cancel anywhere releases whatever that pointer was holding. */
  _bindGlobalRelease() {
    const release = (e) => {
      if (e.pointerId === this._lookPointerId) this._lookPointerId = null;
      const control = this._pointerControl.get(e.pointerId);
      if (control) {
        this._pointerControl.delete(e.pointerId);
        this._touchHeld[control] = Math.max(0, this._touchHeld[control] - 1);
        this._refreshButton(control);
      }
      for (const button of this._buttons.get('reset') ?? []) button.classList.remove('active');
      for (const button of this._buttons.get('fullscreen') ?? []) button.classList.remove('active');
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    // Long-press menus on mobile would otherwise interrupt driving.
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    // iOS Safari pinch-zoom.
    document.addEventListener('gesturestart', (e) => e.preventDefault());
  }

  _releaseEverything() {
    this._keysDown.clear();
    this._pointerControl.clear();
    this._externalHeld.clear();
    this._externalSteer = 0;
    for (const control of HOLD_CONTROLS) {
      this._touchHeld[control] = 0;
      this._refreshButton(control);
    }
    this._lookPointerId = null;
  }

  _refreshButton(control) {
    const active = this._touchHeld[control] > 0;
    for (const button of this._buttons.get(control) ?? []) button.classList.toggle('active', active);
  }
}
