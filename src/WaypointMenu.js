// WaypointMenu.js - every menu screen (home, navigation, maps, cars, settings, pause, ...).
//
// Pages are plain <section data-page="..."> blocks; buttons say what they do with data attributes:
//   data-go="page"         open another page (data-go="back" returns to the previous one)
//   data-soon="Name"       open the "coming soon" page for a feature that is not built yet
//   data-placeholder="Msg" show a notice; the option does nothing yet
//   data-action="..."      begin | start | resume
// Look and motion live in waypoint-menu.css; the gear decoration is built here (see _buildGears).
import './waypoint-menu.css';
import { drawGear } from './mech.js';
import { enterFullscreen } from './fullscreen.js';

// Pages that suit a portrait phone. Every other page is landscape-only: in portrait, style.css
// rotates the whole interface (the "landscape-interface" class on <body>).
const PORTRAIT_PAGES = new Set(['home', 'credits']);

// Gear decoration. Both gears share the same tooth size, so they mesh when one turns the other.
const BIG_GEAR = { teeth: 28, outer: 150, root: 131, hub: 44, spokes: 6 };
const SMALL_GEAR = { teeth: 14, outer: 79.5, root: 61, hub: 22, spokes: 4 };
const SMALL_GEAR_ANGLE = 225; // direction from the big gear to the small one, in degrees
const TURN_PER_PAGE = 30; // degrees the big gear turns on every page change
const TURN_PER_HOVER = 6; // ...and on every button the pointer touches

const PIPS = 4;

const CAR_ART = `
  <svg class="wp-car-art" viewBox="0 0 160 64" aria-hidden="true">
    <path class="wp-car-body" d="M6 44 L12 34 L42 29 L60 12 L106 12 L128 29 L152 34 L156 44 Z"/>
    <path class="wp-car-glass" d="M62 16 L104 16 L120 29 L50 29 Z M82 16 L82 29"/>
    <g transform="translate(40 46)"><g class="wp-wheel"><circle r="11"/><path d="M-11 0H11M0 -11V11M-7.8 -7.8L7.8 7.8M-7.8 7.8L7.8 -7.8"/></g></g>
    <g transform="translate(122 46)"><g class="wp-wheel"><circle r="11"/><path d="M-11 0H11M0 -11V11M-7.8 -7.8L7.8 7.8M-7.8 7.8L7.8 -7.8"/></g></g>
  </svg>`;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const button = (attrs, label, note) => `
  <button class="wp-btn wp-rise" ${attrs}>
    <span class="wp-lbl">${label}</span>${note ? `<small>${note}</small>` : ''}
    <span class="wp-chev"><i></i><i></i><i></i></span>
  </button>`;

const back = `<button class="wp-btn wp-ghost wp-rise" data-go="back"><span class="wp-lbl">BACK</span></button>`;

const screen = (page, title, body, foot = back, sub = '') => `
  <section class="wp-screen" data-page="${page}">
    <header class="wp-head wp-rise"><h1>${title}</h1>${sub ? `<span class="wp-sub">${sub}</span>` : ''}</header>
    <div class="wp-body">${body}</div>
    <footer class="wp-foot">${foot}</footer>
  </section>`;

const list = (...buttons) => `<nav class="wp-list">${buttons.join('')}</nav>`;

const PAGES = `
  <section class="wp-screen wp-home" data-page="home">
    <div class="wp-brand wp-rise"><span>WAY</span><span>POINT</span></div>
    ${list(button('data-action="begin"', 'BEGIN'), button('data-go="credits"', 'CREDITS'))}
  </section>

  ${screen('navigation', 'WAYPOINT', list(
    button('data-go="races"', 'RACES'),
    button('data-go="missions"', 'MISSIONS'),
    button('data-go="maps"', 'FREE ROAM'),
    button('data-go="settings"', 'SETTINGS'),
  ), back, 'MAIN MENU')}

  ${screen('races', 'RACES', list(
    button('data-soon="Quick Race"', 'QUICK RACE', 'COMING SOON'),
    button('data-soon="Beat Your Best"', 'BEAT YOUR BEST', 'COMING SOON'),
    button('data-race="beat-time"', 'BEAT THE TIME', '1 LAP · TARGET 02:30'),
  ))}

  ${screen('missions', 'MISSIONS', list(
    button('data-soon="Parking"', 'PARKING', 'COMING SOON'),
    button('data-soon="Car Delivery"', 'CAR DELIVERY', 'COMING SOON'),
    button('data-soon="Passenger Transport"', 'PASSENGER TRANSPORT', 'COMING SOON'),
  ))}

  ${screen('maps', 'SELECT MAP', '<div class="wp-map-list"></div>', back, 'FREE ROAM')}

  ${screen('cars', 'SELECT CAR', '<div class="wp-car-list"></div><div class="wp-car-stats wp-rise"></div>',
    `${back}<span class="wp-spacer"></span>${button('data-action="start"', 'START DRIVING')}`, 'FREE ROAM')}

  ${screen('settings', 'SETTINGS', `
    <div class="wp-settings">
      <div class="wp-row wp-rise"><h2>GRAPHICS</h2>
        <div class="wp-row-controls">
          <button class="wp-opt" data-placeholder="Graphics: Low">LOW</button>
          <button class="wp-opt" data-placeholder="Graphics: Mid">MID</button>
          <button class="wp-opt" data-placeholder="Graphics: High">HIGH</button>
        </div>
      </div>
      <div class="wp-row wp-rise"><h2>SOUND</h2>
        <div class="wp-row-controls wp-row-sliders">
          <label>Music Volume <input type="range" disabled></label>
          <label>SFX Volume <input type="range" disabled></label>
        </div>
      </div>
      <div class="wp-row wp-rise"><h2>HUD</h2>
        <div class="wp-row-controls">
          <button class="wp-opt is-active">HUD 01 — SLIDER</button>
          <button class="wp-opt" data-placeholder="HUD 02 — Buttons">HUD 02 — BUTTONS</button>
          <button class="wp-opt" data-placeholder="HUD 03 — Steering">HUD 03 — STEERING</button>
        </div>
      </div>
    </div>`)}

  ${screen('credits', 'CREDITS', `
    <div class="wp-credits">
      <p class="wp-credits-lead wp-rise">Hey, I'm <strong>Ajay</strong> and I created this game.</p>
      <ul class="wp-social-list">
        <li class="wp-social-row wp-rise">
          <span class="wp-social-name">Instagram</span>
          <a class="wp-social-btn is-instagram" href="https://www.instagram.com/theguywho_draws24" target="_blank" rel="noopener noreferrer">
            <svg class="wp-social-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="17.5" cy="6.5" r="1.2" fill="currentColor"/></svg>
            <span>Follow me</span>
          </a>
        </li>
        <li class="wp-social-row wp-rise">
          <span class="wp-social-name">LinkedIn</span>
          <a class="wp-social-btn is-linkedin" href="https://www.linkedin.com/in/ajay-bondar-82246b416" target="_blank" rel="noopener noreferrer">
            <svg class="wp-social-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.94 8.5H3.56V19.5H6.94V8.5ZM5.25 3.5C4.14 3.5 3.25 4.39 3.25 5.5C3.25 6.6 4.14 7.5 5.25 7.5C6.35 7.5 7.25 6.6 7.25 5.5C7.25 4.39 6.35 3.5 5.25 3.5ZM20.44 13.02C20.44 9.88 18.76 8.22 16.22 8.22C14.43 8.22 13.45 9.21 12.99 9.95V8.5H9.62C9.67 9.48 9.62 19.5 9.62 19.5H12.99V13.36C12.99 13.03 13.02 12.7 13.12 12.46C13.38 11.8 13.98 11.12 14.99 11.12C16.31 11.12 17.06 12.13 17.06 13.6V19.5H20.44V13.02Z"/></svg>
            <span>Connect</span>
          </a>
        </li>
        <li class="wp-social-row wp-social-row-note wp-rise">
          <div class="wp-social-top">
            <span class="wp-social-name">GitHub</span>
            <a class="wp-social-btn is-github" href="https://github.com/ajaybondar24-ai" target="_blank" rel="noopener noreferrer">
              <svg class="wp-social-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2C6.48 2 2 6.58 2 12.23C2 16.75 4.87 20.59 8.84 21.94C9.34 22.03 9.52 21.72 9.52 21.45C9.52 21.21 9.51 20.4 9.51 19.55C7 20.02 6.35 18.92 6.15 18.35C6.04 18.06 5.55 17.16 5.12 16.92C4.77 16.73 4.27 16.25 5.11 16.24C5.9 16.23 6.46 16.98 6.65 17.29C7.55 18.84 8.99 18.41 9.56 18.14C9.65 17.47 9.91 17.02 10.2 16.76C7.98 16.5 5.66 15.62 5.66 11.71C5.66 10.6 6.05 9.68 6.69 8.97C6.59 8.71 6.24 7.66 6.79 6.25C6.79 6.25 7.63 5.98 9.54 7.3C10.34 7.07 11.19 6.96 12.04 6.96C12.89 6.96 13.74 7.07 14.54 7.3C16.45 5.97 17.29 6.25 17.29 6.25C17.84 7.66 17.49 8.71 17.39 8.97C18.03 9.68 18.42 10.59 18.42 11.71C18.42 15.63 16.09 16.5 13.86 16.76C14.23 17.08 14.55 17.71 14.55 18.68C14.55 20.07 14.54 21.19 14.54 21.45C14.54 21.72 14.72 22.04 15.23 21.94C19.19 20.59 22.06 16.74 22.06 12.23C22.06 6.58 17.55 2 12 2Z"/></svg>
              <span>View Projects</span>
            </a>
          </div>
          <p class="wp-social-note">— still learning, more stuff coming soon.</p>
        </li>
      </ul>
    </div>`)}

  ${screen('soon', 'COMING SOON', '<p class="wp-text wp-rise wp-soon-label"></p>')}

  ${screen('pause', 'PAUSED', list(
    button('data-action="resume"', 'RESUME'),
    button('data-go="cars"', 'CHANGE CAR'),
    button('data-go="maps"', 'CHANGE MAP'),
    button('data-go="settings"', 'SETTINGS'),
    button('data-go="home"', 'MAIN MENU'),
  ), '')}
`;

const FRAME = `
  <div class="wp-frame" aria-hidden="true">
    <i class="wp-corner tl"></i><i class="wp-corner tr"></i><i class="wp-corner bl"></i><i class="wp-corner br"></i>
    <svg class="wp-notch top" viewBox="0 0 160 14"><path d="M0 1 L12 13 H148 L160 1"/></svg>
    <svg class="wp-notch bottom" viewBox="0 0 160 14"><path d="M0 13 L12 1 H148 L160 13"/></svg>
    <div class="wp-pips">${'<i></i>'.repeat(PIPS)}</div>
  </div>`;

export class WaypointMenu {
  constructor({ cars, maps, selectedCar, selectedMap, onSelectCar, onSelectMap, onStart, onResume }) {
    this.cars = cars;
    this.maps = maps;
    this.selectedCar = selectedCar;
    this.selectedMap = selectedMap;
    this.onSelectCar = onSelectCar;
    this.onSelectMap = onSelectMap;
    this.onStart = onStart;
    this.onResume = onResume;

    this.page = null;
    this.history = [];
    this.activeMode = 'free-roam';
    this.turn = 0; // total degrees the gears have turned
    this._busy = false; // a map or car is loading
    this._hovered = null;

    this.root = el('main', 'wp-menu');
    this.root.id = 'waypoint-menu';
    this.root.innerHTML = `${FRAME}<div class="wp-gears"></div>${PAGES}`;
    document.body.append(this.root);

    this._buildGears();
    this._numberRiseElements();
    this.renderMaps();
    this.renderCars();

    this.root.addEventListener('click', (e) => this._onClick(e));
    this.root.addEventListener('pointerover', (e) => this._onHover(e));
  }

  // --- Public API -------------------------------------------------------------------------------

  get isOpen() { return this.root.classList.contains('is-open'); }

  /** Show the menu on `page` and forget where the player came from. */
  open(page = 'home') {
    this.history = [];
    this.root.classList.add('is-open');
    this._show(page);
  }

  close() {
    this.root.classList.remove('is-open');
  }

  // --- Navigation -------------------------------------------------------------------------------

  go(page) {
    if (page === 'back') {
      this._show(this.history.pop() ?? 'home');
      return;
    }
    if (page === 'home') this.history = [];
    else if (this.page) this.history.push(this.page);
    this._show(page);
  }

  _show(page) {
    this.page = page;
    this.root.dataset.page = page;
    this.root.querySelectorAll('.wp-screen').forEach((s) => s.classList.toggle('active', s.dataset.page === page));

    // Gears turn, the rack under the title slides one tooth pitch, and the pips show how deep we are.
    this._turnGears(TURN_PER_PAGE);
    this.root.style.setProperty('--rack', `${(this.history.length * 10) % 100}px`);
    this.root.querySelectorAll('.wp-pips i').forEach((pip, i) => pip.classList.toggle('on', i <= this.history.length));

    document.body.classList.toggle('landscape-interface', !PORTRAIT_PAGES.has(page));
    window.dispatchEvent(new Event('resize')); // the canvas size depends on the rotation above
  }

  _onClick(e) {
    const target = e.target.closest('button');
    if (!target || target.disabled || this._busy) return;
    const { go, soon, placeholder, action, car, map, race } = target.dataset;

    if (go) {
      if (go === 'maps') this.activeMode = 'free-roam';
      this.go(go);
    } else if (race === 'beat-time') this._startBeatTime();
    else if (soon) {
      this.root.querySelector('.wp-soon-label').textContent = soon;
      this.go('soon');
    } else if (placeholder) this.notice(`${placeholder} is not available yet.`);
    else if (action === 'begin') {
      enterFullscreen(); // needs this click as its user gesture
      this.go('navigation');
    } else if (action === 'start') this.onStart?.(this.activeMode);
    else if (action === 'resume') this.onResume?.();
    else if (car) this._chooseCar(car);
    else if (map) this._chooseMap(map);
  }

  async _startBeatTime() {
    const raceMap = this.maps.find((m) => m.id === 'mountain-1km');
    if (!raceMap) return this.notice('The Mountain World map is unavailable.');
    const loaded = await this._load('Preparing Mountain World…', 'Could not load Mountain World.', async () => {
      if (raceMap.id !== this.selectedMap) await this.onSelectMap(raceMap.id);
      this.selectedMap = raceMap.id;
      this.renderMaps();
    });
    if (loaded) {
      this.activeMode = 'beat-time';
      this.onStart?.('beat-time');
    }
  }

  // --- Maps and cars ----------------------------------------------------------------------------

  renderMaps() {
    const box = this.root.querySelector('.wp-map-list');
    box.replaceChildren(...this.maps.map((map, i) => {
      const card = el('button', 'wp-card wp-rise');
      card.dataset.map = map.id;
      card.classList.toggle('is-selected', map.id === this.selectedMap);
      card.append(el('b', 'wp-idx', String(i + 1).padStart(2, '0')), el('strong', '', map.name), el('small', '', map.detail), ...this._clamps());
      return card;
    }));
    this._numberRiseElements(box);
  }

  renderCars() {
    const box = this.root.querySelector('.wp-car-list');
    box.replaceChildren(...this.cars.map((car) => {
      const card = el('button', 'wp-card wp-car-card wp-rise');
      card.dataset.car = car.id;
      card.classList.toggle('is-selected', car.id === this.selectedCar);
      card.innerHTML = CAR_ART;
      card.append(el('strong', '', car.name), el('small', '', 'SELECT VEHICLE'), ...this._clamps());
      return card;
    }));
    this._numberRiseElements(box);
    this._renderStats();
  }

  _renderStats() {
    const car = this.cars.find((c) => c.id === this.selectedCar);
    const box = this.root.querySelector('.wp-car-stats');
    if (!car) return;
    const specs = car.specs ?? {};
    const rows = [
      ['TOP SPEED', `${Math.round((specs.maxSpeed ?? 50) * 3.6)} km/h`],
      ['ACCELERATION', `${specs.engineAccel ?? 9} m/s²`],
      ['HANDLING', `${specs.lateralGrip ?? 22} m/s² grip`],
    ];
    box.replaceChildren(...rows.map(([label, value]) => {
      const row = el('div');
      row.append(el('small', '', label), el('b', '', value));
      return row;
    }));
  }

  _clamps() {
    return [el('i', 'wp-clamp l'), el('i', 'wp-clamp r')];
  }

  async _chooseCar(id) {
    if (id === this.selectedCar) return;
    const car = this.cars.find((c) => c.id === id);
    if (!car) return;
    await this._load(`Loading ${car.name}…`, `Could not load ${car.name}.`, async () => {
      await this.onSelectCar(car);
      this.selectedCar = id;
      this.renderCars();
    });
  }

  async _chooseMap(id) {
    const map = this.maps.find((m) => m.id === id);
    if (!map) return;
    const loaded = await this._load(`Loading ${map.name}…`, `Could not load ${map.name}.`, async () => {
      if (id !== this.selectedMap) await this.onSelectMap(id);
      this.selectedMap = id;
      this.renderMaps();
    });
    if (loaded) {
      this.activeMode = 'free-roam';
      this.go('cars');
    }
  }

  /** Run a slow task with a notice, ignoring clicks meanwhile. Returns true when it worked. */
  async _load(loadingText, failText, task) {
    this._busy = true;
    this.root.classList.add('is-busy');
    const loading = this.notice(loadingText, 60000);
    try {
      await task();
      return true;
    } catch (error) {
      console.error(error);
      this.notice(failText);
      return false;
    } finally {
      this._busy = false;
      this.root.classList.remove('is-busy');
      loading.remove();
    }
  }

  /** Show a short message in the corner. A new message replaces the old one. */
  notice(message, duration = 1800) {
    this.root.querySelectorAll('.wp-notice').forEach((old) => old.remove());
    const note = el('div', 'wp-notice', message);
    this.root.append(note);
    setTimeout(() => note.remove(), duration);
    return note;
  }

  // --- Mechanical decoration ---------------------------------------------------------------------

  /** Two meshing gears and a ring of ticks, drawn once; CSS turns them via the --turn variable. */
  _buildGears() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-250 -250 500 500');
    svg.setAttribute('aria-hidden', 'true');

    const group = (className, x = 0, y = 0) => {
      const outer = document.createElementNS(NS, 'g');
      outer.setAttribute('transform', `translate(${x} ${y})`);
      const inner = document.createElementNS(NS, 'g');
      inner.setAttribute('class', className);
      outer.append(inner);
      svg.append(outer);
      return inner;
    };

    const ring = document.createElementNS(NS, 'circle');
    ring.setAttribute('r', 172);
    ring.setAttribute('class', 'wp-ring');
    const ringGroup = group('wp-ring-spin');
    ringGroup.append(ring);

    const distance = (BIG_GEAR.outer + BIG_GEAR.root + SMALL_GEAR.outer + SMALL_GEAR.root) / 2;
    const angle = (SMALL_GEAR_ANGLE * Math.PI) / 180;
    drawGear(group('wp-gear-a'), BIG_GEAR, 'wp-gear-body');
    drawGear(group('wp-gear-b', Math.cos(angle) * distance, Math.sin(angle) * distance), SMALL_GEAR, 'wp-gear-body');

    // The small gear needs a phase offset so its teeth fall into the gaps of the big one.
    const toothStep = 360 / SMALL_GEAR.teeth;
    const phase = 3 * SMALL_GEAR_ANGLE + 180 - toothStep / 2;
    this.root.style.setProperty('--gear-phase', `${phase.toFixed(3)}deg`);
    this.root.querySelector('.wp-gears').append(svg);
  }

  _turnGears(degrees) {
    this.turn += degrees;
    this.root.style.setProperty('--turn', this.turn);
  }

  /** A small ratchet tick every time the pointer moves onto a different button. */
  _onHover(e) {
    const target = e.target.closest('.wp-btn, .wp-card, .wp-social-btn');
    if (target === this._hovered) return;
    this._hovered = target;
    if (target) this._turnGears(TURN_PER_HOVER);
  }

  /** Give every .wp-rise element its place in the entrance stagger (--n). */
  _numberRiseElements(scope = this.root) {
    const groups = scope === this.root
      ? [...this.root.querySelectorAll('.wp-screen')]
      : [scope.closest('.wp-screen')];
    for (const screenEl of groups) {
      screenEl.querySelectorAll('.wp-rise').forEach((node, i) => node.style.setProperty('--n', i));
    }
  }
}
