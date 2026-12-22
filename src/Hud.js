// Hud.js - the Slider HUD: an SVG overlay (slider-hud.svg) connected to the vehicle state and to
// the input manager (pedals, steering slider, reset, pause and fullscreen buttons).
import './slider-hud.css';
import './race-hud.css';
// Load slider-hud.svg safely (case-insensitive) via import.meta.glob so deploys never fail
// if the file is named differently on Linux hosts or intentionally omitted.
const _svgModules = import.meta.glob('./*.svg', { query: '?raw', import: 'default', eager: true });
const _svgKey = Object.keys(_svgModules).find((k) => k.toLowerCase().endsWith('/slider-hud.svg'));
const sliderSvg = _svgKey ? _svgModules[_svgKey] : '';
import { drawGear } from './mech.js';
import { isFullscreen, onFullscreenChange, toggleFullscreen } from './fullscreen.js';

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const EMPTY_TIME = '--:--.---';
const STEER_CENTER_X = 440; // centre of the steering slider in SVG units
const STEER_TRAVEL = 180; // knob travel from the centre to either end
const GEAR_SLOT = 74; // distance between the R / N / D positions of the gear highlight

// Tachometer geometry (SVG units) and the idle / redline of the RPM estimate.
const RPM = { cx: 1580, cy: 445, radius: 255, startDeg: -136, sweepDeg: 92, idle: 900, redline: 8000 };

const GEARS = [
  ['steer-knob-gear', { teeth: 16, outer: 29.5, root: 25, hub: 12.5, spokes: 4 }, 'steer-gear-accent'],
  ['steer-gear-l1', { teeth: 12, outer: 18.2, root: 13.8, hub: 5.5, spokes: 3 }, 'steer-gear'],
  ['steer-gear-l2', { teeth: 10, outer: 15.5, root: 11.2, hub: 4.5, spokes: 3 }, 'steer-gear'],
  ['steer-gear-r1', { teeth: 12, outer: 18.2, root: 13.8, hub: 5.5, spokes: 3 }, 'steer-gear'],
  ['steer-gear-r2', { teeth: 10, outer: 15.5, root: 11.2, hub: 4.5, spokes: 3 }, 'steer-gear'],
];

const SVG_NS = 'http://www.w3.org/2000/svg';

export class Hud {
  constructor(doc = document, input = null, onPause = () => {}, raceCallbacks = {}) {
    this.input = input;
    this.onPause = onPause;
    this.onRaceAgain = raceCallbacks.onRaceAgain ?? (() => {});
    this.onRaceMenu = raceCallbacks.onRaceMenu ?? (() => {});

    this.root = doc.createElement('div');
    this.root.id = 'hud-slider';
    this.root.innerHTML = `<div class="viewport"><div class="hud-layer">${sliderSvg}</div></div>`;
    doc.body.append(this.root);

    this.$ = (id) => this.root.querySelector(`#${id}`);
    this.svg = this.$('hudSvg');
    this.speedMain = this.$('speed-main');
    this.speedDim = this.$('speed-dim');
    this.gear = this.$('gear-value');
    this.rpmArc = this.$('rpm-active-arc');
    this.rpmNeedle = this.$('rpm-needle');
    this.timeEl = this.$('current-time');
    this.bestEl = this.$('best-time');
    this.lastEl = this.$('last-time');
    this.posEl = this.$('pos-value');
    this.lapEl = this.$('lap-value');
    if (this.posEl) this.posEl.textContent = '--';
    if (this.lapEl) this.lapEl.textContent = '--';

    this._svgLabels = this._findSvgLabels();
    this._buildScoreboard(doc);

    this.elapsedMs = 0;
    this.bestMs = null;
    this.lastMs = null;
    this.lastFrame = 0;

    this.raceMode = false;
    this.raceTargetMs = 150000;
    this.raceElapsedMs = 0;
    this.raceBestMs = null;

    this.heldPointers = new Map(); // pointerId -> pedal control
    this.steerPointer = null;
    this.steerValue = 0; // slider position the player is asking for, -1..1
    this.steerView = 0; // spring-smoothed position that is actually drawn
    this.steerVelocity = 0;

    this._buildMechanics();
    this._bindControls();
    this._renderSteering();
    this._syncFullscreen();
  }

  // --- Setup -----------------------------------------------------------------------------------

  _findSvgLabels() {
    const labels = { best: null, bestText: null, last: null, lastText: null };
    if (!this.svg) return labels;
    for (const node of this.svg.querySelectorAll('text')) {
      if (node.id === 'best-time' || node.id === 'last-time' || node.id === 'current-time') continue;
      const text = (node.textContent || '').trim().toUpperCase();
      if (!labels.best && (text === 'BEST' || text === 'BEST TIME')) {
        labels.best = node;
        labels.bestText = node.textContent;
      } else if (!labels.last && (text === 'LAST' || text === 'LAST TIME')) {
        labels.last = node;
        labels.lastText = node.textContent;
      }
    }
    return labels;
  }

  _buildScoreboard(doc) {
    this.scoreboard = doc.createElement('section');
    this.scoreboard.className = 'race-scoreboard';
    this.scoreboard.setAttribute('role', 'dialog');
    this.scoreboard.setAttribute('aria-modal', 'true');
    this.scoreboard.setAttribute('aria-label', 'Race Scoreboard');
    this.scoreboard.innerHTML = `
      <div class="rs-card">
        <div class="rs-head">
          <div>
            <div class="rs-kicker">WAYPOINT // BEAT THE TIME</div>
            <h2 class="rs-verdict">FINISH</h2>
          </div>
          <span class="rs-badge" hidden>NEW BEST</span>
        </div>
        <div class="rs-hero">
          <div class="rs-time">00:00.000</div>
          <div class="rs-delta"></div>
        </div>
        <div class="rs-stats">
          <div class="rs-stat"><small>TARGET TIME</small><strong data-rs="target">--:--.---</strong></div>
          <div class="rs-stat"><small>PERSONAL BEST</small><strong data-rs="best">--:--.---</strong></div>
          <div class="rs-stat"><small>TOP SPEED</small><strong data-rs="top-speed">0 KM/H</strong></div>
          <div class="rs-stat"><small>AVG SPEED</small><strong data-rs="avg-speed">0 KM/H</strong></div>
        </div>
        <h3 class="rs-board-title">BEST RUNS</h3>
        <table class="rs-table">
          <thead>
            <tr><th>#</th><th>TIME</th><th>VS TARGET</th><th>VEHICLE</th><th>RESULT</th></tr>
          </thead>
          <tbody class="rs-rows"></tbody>
        </table>
        <div class="rs-actions">
          <button type="button" class="rs-btn" data-rs-action="menu">MAIN MENU</button>
          <button type="button" class="rs-btn rs-btn-primary" data-rs-action="again">RACE AGAIN</button>
        </div>
      </div>`;
    this.root.append(this.scoreboard);

    this.scoreboard.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-rs-action]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const action = btn.dataset.rsAction;
      this.hideScoreboard();
      if (action === 'again') this.onRaceAgain();
      else if (action === 'menu') this.onRaceMenu();
    });
  }

  get isScoreboardOpen() {
    return this.scoreboard.classList.contains('is-open');
  }

  _buildMechanics() {
    if (!this.svg) return;
    for (const [id, spec, cls] of GEARS) {
      const node = this.$(id);
      if (node) drawGear(node, spec, cls);
    }

    for (const [id, y] of [['steer-rack-teeth-top', 589], ['steer-rack-teeth-bot', 699]]) {
      const group = this.$(id);
      if (!group) continue;
      for (let x = 302; x <= 578; x += 10) {
        const tooth = document.createElementNS(SVG_NS, 'line');
        tooth.setAttribute('x1', x);
        tooth.setAttribute('x2', x);
        tooth.setAttribute('y1', y);
        tooth.setAttribute('y2', y + 4);
        group.append(tooth);
      }
    }
  }

  _bindControls() {
    const bindPedal = (id, control) => {
      const el = this.$(id);
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { el.setPointerCapture(e.pointerId); } catch { /* the global release covers it */ }
        this.heldPointers.set(e.pointerId, control);
        this.input?.setExternalControl(control, e.pointerId, true);
        el.classList.add('pressed');
      });
      const release = (e) => {
        if (!this.heldPointers.has(e.pointerId)) return;
        this.heldPointers.delete(e.pointerId);
        this.input?.setExternalControl(control, e.pointerId, false);
        if (![...this.heldPointers.values()].includes(control)) el.classList.remove('pressed');
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
    };
    bindPedal('pedal-gas', 'throttle');
    bindPedal('pedal-brake', 'brake');
    bindPedal('pedal-handbrake', 'handbrake');

    const steer = this.$('steering-widget');
    if (steer) steer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.steerPointer = e.pointerId;
      try { steer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      steer.classList.add('pressed');
      this._readSteer(e);
    });
    if (steer) steer.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.steerPointer) this._readSteer(e);
    });
    const steerEnd = (e) => {
      if (e.pointerId !== this.steerPointer) return;
      this._releaseSteer();
    };
    if (steer) {
      steer.addEventListener('pointerup', steerEnd);
      steer.addEventListener('pointercancel', steerEnd);
      steer.addEventListener('lostpointercapture', steerEnd);
    }

    const onClick = (id, handler) => this.$(id)?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handler();
    });
    onClick('btn-pause', () => {
      if (!this.isScoreboardOpen) this.onPause();
    });
    onClick('btn-fullscreen', () => toggleFullscreen().then(() => this._syncFullscreen()));
    onClick('btn-reset', () => {
      const rotor = this.$('reset-rotor');
      rotor.classList.remove('mech-spin');
      void rotor.getBoundingClientRect(); // restart the CSS animation
      rotor.classList.add('mech-spin');
      this.resetTimer();
      this.input?.requestReset();
    });

    this._offFullscreen = onFullscreenChange(() => this._syncFullscreen());
    this._onKeyDown = (e) => {
      if (e.code === 'KeyP' && !e.repeat && this.root.classList.contains('active') && !this.isScoreboardOpen) {
        e.preventDefault();
        this.onPause();
      }
    };
    this._onRelease = () => this._releasePointers();
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('blur', this._onRelease);
    document.addEventListener('visibilitychange', this._onRelease);
  }

  // --- Input -----------------------------------------------------------------------------------

  _readSteer(e) {
    const point = this.svg.createSVGPoint();
    point.x = e.clientX;
    point.y = e.clientY;
    const matrix = this.$('steering-widget').getScreenCTM();
    if (!matrix) return;
    const local = point.matrixTransform(matrix.inverse());
    this.steerValue = clamp((local.x - STEER_CENTER_X) / STEER_TRAVEL, -1, 1);
    // The game uses positive steering for LEFT, so invert the slider displacement.
    this.input?.setExternalSteer(-this.steerValue);
  }

  _releaseSteer() {
    this.steerPointer = null;
    this.steerValue = 0;
    this.input?.setExternalSteer(0);
    this.$('steering-widget').classList.remove('pressed');
  }

  _releasePointers() {
    for (const [pointerId, control] of this.heldPointers) {
      this.input?.setExternalControl(control, pointerId, false);
    }
    this.heldPointers.clear();
    for (const id of ['pedal-gas', 'pedal-brake', 'pedal-handbrake']) this.$(id).classList.remove('pressed');
    this._releaseSteer();
  }

  _syncFullscreen() {
    const on = isFullscreen();
    const enter = this.$('icon-fs-enter');
    const exit = this.$('icon-fs-exit');
    if (enter) enter.style.display = on ? 'none' : '';
    if (exit) exit.style.display = on ? '' : 'none';
  }

  // --- Drawing ---------------------------------------------------------------------------------

  /**
   * Animate the steering slider. The knob follows the finger through a spring, and the housing
   * stretches, shifts and tilts a little with it.
   */
  _renderSteering(dt = 0.016) {
    const target = clamp(this.steerValue, -1, 1);
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    for (let i = 0; i < steps; i++) {
      const h = dt / steps;
      this.steerVelocity += ((target - this.steerView) * 380 - this.steerVelocity * 20) * h;
      this.steerView += this.steerVelocity * h;
      if (Math.abs(this.steerView) > 1) {
        this.steerView = Math.sign(this.steerView);
        this.steerVelocity *= -0.3;
      }
    }

    const v = this.steerView;
    const stretchL = v * (v < 0 ? 7 : 0);
    const stretchR = v * (v > 0 ? 7 : 0);
    const shift = (x) => (x < STEER_CENTER_X ? x + stretchL : x + stretchR);

    const body = this.$('steer-body');
    if (!body) return;
    if (!body._basePolys) {
      // Remember the original geometry once, then re-derive the stretched shape from it each frame.
      body._basePolys = [...body.querySelectorAll('polygon, polyline:not([class*="steer-chev"])')]
        .filter((el) => !el.closest('.solid') && !el.closest('#steer-chev-l,#steer-chev-r'))
        .map((el) => ({
          el,
          pts: (el.getAttribute('points') || '').trim().split(/\s+/).map((p) => p.split(',').map(Number)),
        }));
      body._baseLines = [...body.querySelectorAll('line')]
        .filter((el) => {
          const x = +el.getAttribute('x1');
          return (x > 180 && x < 280) || (x > 600 && x < 690);
        })
        .filter((el) => !el.id && !el.closest('#steer-knob,#steer-chev-l,#steer-chev-r'))
        .map((el) => ({ el, x1: +el.getAttribute('x1'), x2: +el.getAttribute('x2') }));
    }
    for (const { el, pts } of body._basePolys) {
      el.setAttribute('points', pts.map(([x, y]) => `${shift(x).toFixed(1)},${y}`).join(' '));
    }
    for (const { el, x1, x2 } of body._baseLines) {
      el.setAttribute('x1', shift(x1));
      el.setAttribute('x2', shift(x2));
    }

    this.$('steer-chev-l').parentNode.setAttribute('transform', `translate(${232 + stretchL},646)`);
    this.$('steer-chev-r').parentNode.setAttribute('transform', `translate(${648 + stretchR},646)`);
    body.setAttribute('transform', `translate(${(v * 2).toFixed(1)},0) rotate(${(v * 1.4).toFixed(2)} 440 646)`);

    const knobX = STEER_CENTER_X + v * STEER_TRAVEL;
    const reach = 59;
    this.$('steer-knob').setAttribute('transform', `translate(${knobX.toFixed(1)},646)`);
    this.$('steer-line-left').setAttribute('x2', Math.max(290 + stretchL, knobX - reach));
    this.$('steer-line-right').setAttribute('x1', Math.min(590 + stretchR, knobX + reach));
    this.$('steer-gear-l1').setAttribute('transform', `translate(${268 + stretchL},628) rotate(${v * 360})`);
    this.$('steer-gear-r1').setAttribute('transform', `translate(${612 + stretchR},628) rotate(${v * 360})`);
    this.$('steer-chev-l').classList.toggle('active', v < -0.04);
    this.$('steer-chev-r').classList.toggle('active', v > 0.04);
  }

  // --- Integrated Race Mode & Scoreboard -------------------------------------------------------

  setRaceMode(enabled, targetMs = 150000, bestMs = null) {
    this.raceMode = !!enabled;
    this.raceTargetMs = targetMs;
    this.raceBestMs = bestMs;
    this.raceElapsedMs = 0;
    this.root.classList.toggle('race-mode', this.raceMode);
    this.hideScoreboard();

    if (this.raceMode) {
      if (this._svgLabels.best) this._svgLabels.best.textContent = 'TARGET';
      if (this._svgLabels.last) this._svgLabels.last.textContent = 'BEST';
      if (this.timeEl) {
        this.timeEl.textContent = this._formatTime(0);
        this.timeEl.classList.remove('race-over-target');
      }
      if (this.bestEl) this.bestEl.textContent = this._formatTime(this.raceTargetMs);
      if (this.lastEl) this.lastEl.textContent = this.raceBestMs === null ? EMPTY_TIME : this._formatTime(this.raceBestMs);
      if (this.lapEl) this.lapEl.textContent = '1/1';
      if (this.posEl) this.posEl.textContent = '--';
    } else {
      if (this._svgLabels.best && this._svgLabels.bestText !== null) {
        this._svgLabels.best.textContent = this._svgLabels.bestText;
      }
      if (this._svgLabels.last && this._svgLabels.lastText !== null) {
        this._svgLabels.last.textContent = this._svgLabels.lastText;
      }
      if (this.timeEl) this.timeEl.classList.remove('race-over-target');
      if (this.lapEl) this.lapEl.textContent = '--';
      if (this.posEl) this.posEl.textContent = '--';
    }
  }

  updateRace(elapsedMs) {
    if (!this.raceMode) return;
    this.raceElapsedMs = elapsedMs;
    if (this.timeEl) {
      this.timeEl.textContent = this._formatTime(elapsedMs);
      this.timeEl.classList.toggle('race-over-target', elapsedMs > this.raceTargetMs);
    }
    if (this.bestEl) this.bestEl.textContent = this._formatTime(this.raceTargetMs);
    if (this.lastEl) this.lastEl.textContent = this.raceBestMs === null ? EMPTY_TIME : this._formatTime(this.raceBestMs);
  }

  showRaceScoreboard(result) {
    if (!this.raceMode || !result) return;
    const {
      elapsedMs,
      targetMs,
      bestMs,
      beaten,
      isNewBest,
      topSpeedKmh = 0,
      avgSpeedKmh = 0,
      mapName = 'Mountain World',
      runs = [],
      currentRunId = null,
    } = result;

    this.raceElapsedMs = elapsedMs;
    this.raceBestMs = bestMs;
    this.updateRace(elapsedMs);
    this._releasePointers();

    const deltaMs = elapsedMs - targetMs;
    const deltaSign = deltaMs <= 0 ? '-' : '+';
    const deltaText = `${deltaSign}${this._formatTime(Math.abs(deltaMs))} ${deltaMs <= 0 ? 'UNDER TARGET' : 'OVER TARGET'}`;

    this.scoreboard.classList.toggle('is-pass', !!beaten);
    this.scoreboard.classList.toggle('is-miss', !beaten);
    this.scoreboard.querySelector('.rs-kicker').textContent = `WAYPOINT // BEAT THE TIME · ${mapName.toUpperCase()}`;
    this.scoreboard.querySelector('.rs-verdict').textContent = beaten ? 'TARGET BEATEN' : 'TARGET MISSED';
    const badge = this.scoreboard.querySelector('.rs-badge');
    badge.hidden = !isNewBest;

    this.scoreboard.querySelector('.rs-time').textContent = this._formatTime(elapsedMs);
    this.scoreboard.querySelector('.rs-delta').textContent = deltaText;
    this.scoreboard.querySelector('[data-rs="target"]').textContent = this._formatTime(targetMs);
    this.scoreboard.querySelector('[data-rs="best"]').textContent = bestMs === null ? EMPTY_TIME : this._formatTime(bestMs);
    this.scoreboard.querySelector('[data-rs="top-speed"]').textContent = `${topSpeedKmh} KM/H`;
    this.scoreboard.querySelector('[data-rs="avg-speed"]').textContent = `${avgSpeedKmh} KM/H`;

    const tbody = this.scoreboard.querySelector('.rs-rows');
    tbody.replaceChildren(...runs.map((run, idx) => {
      const tr = document.createElement('tr');
      if (run.id === currentRunId) tr.className = 'is-current';
      const d = run.elapsedMs - run.targetMs;
      const dStr = `${d <= 0 ? '-' : '+'}${this._formatTime(Math.abs(d))}`;
      const cells = [
        { text: String(idx + 1).padStart(2, '0') },
        { text: this._formatTime(run.elapsedMs) },
        { text: dStr },
        { text: run.carName || 'Vehicle' },
        { text: run.beaten ? 'BEATEN' : 'MISSED', cls: `rs-col-status ${run.beaten ? 'pass' : 'miss'}` },
      ];
      for (const c of cells) {
        const td = document.createElement('td');
        td.textContent = c.text;
        if (c.cls) td.className = c.cls;
        tr.append(td);
      }
      return tr;
    }));

    this.scoreboard.classList.add('is-open');
  }

  hideScoreboard() {
    this.scoreboard?.classList.remove('is-open', 'is-pass', 'is-miss');
  }

  resetTimer() {
    this.elapsedMs = 0;
    this.raceElapsedMs = 0;
    if (this.timeEl) {
      this.timeEl.textContent = this._formatTime(0);
      this.timeEl.classList.remove('race-over-target');
    }
    this.hideScoreboard();
  }

  _formatTime(ms) {
    const t = Math.max(0, Math.floor(ms));
    const minutes = String(Math.floor(t / 60000)).padStart(2, '0');
    const seconds = String(Math.floor(t / 1000) % 60).padStart(2, '0');
    const millis = String(t % 1000).padStart(3, '0');
    return `${minutes}:${seconds}.${millis}`;
  }

  /** Called every frame by Game.js. */
  update(physics, input, maxSpeed, paused = false) {
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(0.05, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;

    if (!this.raceMode) {
      if (!paused) this.elapsedMs += dt * 1000;
      if (this.timeEl) this.timeEl.textContent = this._formatTime(this.elapsedMs);
      if (this.bestEl) this.bestEl.textContent = this.bestMs === null ? EMPTY_TIME : this._formatTime(this.bestMs);
      if (this.lastEl) this.lastEl.textContent = this.lastMs === null ? EMPTY_TIME : this._formatTime(this.lastMs);
    }

    // Speed as three digits; leading zeros are drawn dimmer.
    const padded = String(Math.round(Math.abs(physics.speedKmh || 0))).padStart(3, '0');
    const zeros = Math.min(2, padded.match(/^0*/)[0].length);
    if (this.speedDim) this.speedDim.textContent = padded.slice(0, zeros);
    if (this.speedMain) this.speedMain.textContent = padded.slice(zeros);

    const gear = physics.gear || 'N';
    if (this.gear) this.gear.textContent = gear;
    const highlight = this.$('gear-mode-highlight');
    if (highlight) highlight.style.transform = `translate(${{ R: -GEAR_SLOT, N: 0, D: GEAR_SLOT }[gear] ?? 0}px,0)`;
    for (const mode of ['R', 'N', 'D']) this.$(`mode-${mode.toLowerCase()}`)?.classList.toggle('active', mode === gear);

    this._renderTachometer(physics, input, maxSpeed);
    this._renderSteering(dt || 0.016);
  }

  /** Physics exposes speed but not engine RPM, so this is a visual estimate, not telemetry. */
  _renderTachometer(physics, input, maxSpeed) {
    if (!this.rpmArc || !this.rpmNeedle) return;
    const { cx, cy, radius: r, startDeg, sweepDeg, idle, redline } = RPM;
    const limit = Math.max(1, maxSpeed || 50);
    const rpm = clamp(idle + (Math.abs(physics.vF || 0) / limit) * 6200 + (input?.throttle ? 500 : 0), idle, redline);
    const toRad = (deg) => (deg * Math.PI) / 180;
    const at = (rad, radius) => [cx + Math.cos(rad) * radius, cy + Math.sin(rad) * radius];

    const angle = toRad(startDeg + (rpm / redline) * sweepDeg);
    const [sx, sy] = at(toRad(startDeg), r);
    const [x, y] = at(angle, r);
    this.rpmArc.setAttribute('d', rpm < idle + 40 ? '' : `M ${sx.toFixed(1)},${sy.toFixed(1)} A ${r},${r} 0 0,1 ${x.toFixed(1)},${y.toFixed(1)}`);

    const [x1, y1] = at(angle, r + 12);
    const [x2, y2] = at(angle, r - 12);
    this.rpmNeedle.setAttribute('x1', x1.toFixed(1));
    this.rpmNeedle.setAttribute('y1', y1.toFixed(1));
    this.rpmNeedle.setAttribute('x2', x2.toFixed(1));
    this.rpmNeedle.setAttribute('y2', y2.toFixed(1));
  }

  dispose() {
    this._releasePointers();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('blur', this._onRelease);
    document.removeEventListener('visibilitychange', this._onRelease);
    this._offFullscreen();
    this.root.remove();
  }
}
