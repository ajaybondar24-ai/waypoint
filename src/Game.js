// Game.js - the main game object. It creates every system (graphics, physics, camera, HUD, menu)
// and runs the frame loop that connects them: fixed-step physics, interpolated rendering.
import * as THREE from 'three';
import {
  CAMERA_CONFIG,
  CAMERA_PROFILE,
  CAR_CONFIG,
  FIXED_STEP,
  MAX_STEPS_PER_FRAME,
  QUALITY,
  SPEED_FX,
} from './config.js';
import { ChaseCamera } from './ChaseCamera.js';
import { CarModel } from './CarModel.js';
import { CARS } from './cars.js';
import { createFinishLine } from './FinishLine.js';
import { GroundAlign } from './GroundAlign.js';
import { MAPS, buildMap } from './maps.js';
import { Hud } from './Hud.js';
import { InputManager } from './InputManager.js';
import { LoadingScreen } from './LoadingScreen.js';
import { WaypointMenu } from './WaypointMenu.js';
import { SkyEnvironment } from './SkyEnvironment.js';
import { VehiclePhysics } from './VehiclePhysics.js';
import { setupGraphics } from './graphics.js';

const isTouchDevice = () => !!window.matchMedia?.('(pointer: coarse)').matches;

function detectQuality() {
  const requested = new URLSearchParams(window.location.search).get('q');
  if (requested && QUALITY[requested]) return requested;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent);
  return isTouchDevice() || mobileUA ? 'medium' : 'high';
}

/** Resolves on the next frame, so a "Loading…" message can paint before heavy work starts. */
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

const RACE_TARGET_MS = 150000; // 02:30.000
const CHECKPOINT_BANDS = [
  [0.18, 0.35],
  [0.43, 0.62],
  [0.68, 0.92],
];

function raceStorageKey(mapId) {
  return `waypoint.beatTime.v1.${mapId}`;
}

function loadSavedRuns(mapId) {
  try {
    const raw = window.localStorage?.getItem(raceStorageKey(mapId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((r) => typeof r?.elapsedMs === 'number') : [];
  } catch {
    return [];
  }
}

function saveRun(mapId, run) {
  const runs = [...loadSavedRuns(mapId), run]
    .sort((a, b) => a.elapsedMs - b.elapsedMs)
    .slice(0, 5);
  try {
    window.localStorage?.setItem(raceStorageKey(mapId), JSON.stringify(runs));
  } catch { /* ignore storage quota or private-mode restrictions */ }
  return runs;
}

export class Game {
  constructor({ canvas }) {
    this.qualityName = detectQuality();
    this.preset = QUALITY[this.qualityName];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isTouchDevice(),
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.3, 1500);

    this.gfx = setupGraphics(this.renderer, this.scene, this.camera, {
      fogHeight: 0,
      shadowArea: this.preset.shadowExtent,
      replaceLights: true,
    });

    // The sky image (public/sky.png). BASE_URL keeps the path right both in `npm run dev` ('/')
    // and in a build hosted in a sub-folder ('./').
    this.sky = new SkyEnvironment(this.renderer, this.scene);
    this._skyReadyPromise = this.sky.load(`${import.meta.env.BASE_URL}sky.png`)
      .then(() => this.gfx.useImageSky()) // hides the procedural sky once the real one is loaded
      .catch((error) => console.warn('Could not load sky.png, keeping the default sky:', error));

    this.mapContext = {
      scene: this.scene,
      renderer: this.renderer,
      camera: this.camera,
      isMobile: isTouchDevice(),
      preset: this.preset,
    };
    this.currentMapId = MAPS[0].id;
    this.currentCarEntry = CARS[0];
    this.mapInstance = buildMap(this.currentMapId, this.mapContext);
    this._finishLine = null;
    this._rebuildFinishLine();

    this.physics = new VehiclePhysics({ ...CAR_CONFIG }, this.mapInstance);

    this.carModel = new CarModel({ glbUrl: '' });
    this.carModel.group.userData.isCar = true;
    this.scene.add(this.carModel.group);

    this.chase = new ChaseCamera(this.camera, CAMERA_CONFIG, CAR_CONFIG.maxSpeed);
    this.chase.setCameraProfile(CAMERA_PROFILE);
    this.gfx.setSpeedFxParams(SPEED_FX);

    // Keeps the visible car on the ground and tilted to the slope.
    this.groundAlign = new GroundAlign();

    this.input = new InputManager({ canvas, controlsRoot: null });
    this.hud = new Hud(document, this.input, () => this._openPause(), {
      onRaceAgain: () => this._startDriving('beat-time'),
      onRaceMenu: () => this._exitRaceToMenu(),
    });

    this._focusPoint = new THREE.Vector3();
    this._pose = { x: 0, y: 0, z: 0, heading: 0 };
    this._look = { dx: 0, dy: 0, zoom: 0 };
    this._accumulator = 0;
    this._lastTime = 0;
    this._elapsed = 0;
    this._race = null;
    this._loading = false;
    this._countdown = null;
    this.loadingScreen = new LoadingScreen(document);
    this._frame = this._frame.bind(this);

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', () => setTimeout(this._onResize, 160));
    this._onResize();

    this.menu = new WaypointMenu({
      cars: CARS,
      maps: MAPS,
      selectedCar: CARS[0].id,
      selectedMap: this.currentMapId,
      onSelectCar: (car) => this._loadCar(car),
      onSelectMap: (id) => this._selectMap(id),
      onStart: (mode) => this._startDriving(mode),
      onResume: () => this.resume(),
    });
    this.menu.open('home');
    this._snapViewToCar();
    this._initialCarPromise = this._loadCar(CARS[0])
      .catch((error) => console.error('Initial vehicle load failed:', error));
  }

  start() {
    requestAnimationFrame(this._frame);
  }

  // --- Menu <-> driving ----------------------------------------------------------------------

  _rebuildFinishLine() {
    if (this._finishLine) {
      this._finishLine.dispose();
      this._finishLine = null;
    }
    if (this.mapInstance.raceTrack) {
      this._finishLine = createFinishLine(this.mapInstance.raceTrack);
      this._finishLine.setVisible(false);
      this.scene.add(this._finishLine.group);
    }
  }

  async _startDriving(mode = 'free-roam') {
    if (this._loading) return;
    this._loading = true;
    this._cancelCountdown();
    this.menu.close();
    this.hud.root.classList.remove('active');

    const isRace = mode === 'beat-time';
    const mapLabel = this.mapInstance.name || 'World';
    this.loadingScreen.open(mode, `Loading ${mapLabel}…`);
    this._onResize();
    await nextFrame();

    try {
      // 1. Wait for sky & environment map.
      this.loadingScreen.setProgress(16, 'Loading sky & lighting…');
      await Promise.race([
        this._skyReadyPromise,
        new Promise((r) => setTimeout(r, 4000)),
      ]);

      // 2. Ensure initial vehicle model is fully loaded.
      this.loadingScreen.setProgress(34, 'Preparing vehicle…');
      await this._initialCarPromise;

      // 3. Configure spawn, physics, ground align, and race state.
      this.loadingScreen.setProgress(52, 'Initializing physics & track…');
      if (isRace) {
        const raceSpawn = this.mapInstance.spawn;
        this.physics.spawn = { x: 0, z: 0, heading: 0, ...raceSpawn };
        this.physics.setRaceConstraint(this.mapInstance.raceTrack ?? { maxClimbGrade: 0.20 });
        this.physics.reset();
        this._accumulator = 0;
        this.groundAlign.reset();

        this._race = this._createTimeAttack();
        // Finish line stays hidden at launch and appears only when returning from the opposite side.
        this._finishLine?.setVisible(false);
        this.hud.setRaceMode(true, this._race.targetMs, this._race.bestMs);
      } else {
        this.physics.spawn = { x: 0, z: 0, heading: 0, ...(this.mapInstance.spawn ?? {}) };
        this.physics.setRaceConstraint(null);
        this._race = null;
        this._finishLine?.setVisible(false);
        this.hud.setRaceMode(false);
        this.hud.resetTimer();
      }
      await nextFrame();

      // 4. Boost texture filtering & pre-compile all shaders for smoother visuals and frame times.
      this.loadingScreen.setProgress(74, 'Compiling shaders & textures…');
      this._warmUpGraphics();
      await nextFrame();

      // 5. Render warm-up frames so shadow maps, LOD chunks, and post-FX are ready before reveal.
      this.loadingScreen.setProgress(92, 'Warming up renderer…');
      this._snapViewToCar();
      this.gfx.setSpeedFx(0);
      this.gfx.render(0.016, this._focusPoint);
      await nextFrame();

      this.loadingScreen.setProgress(100, 'Ready');
      await new Promise((r) => setTimeout(r, 180));
    } finally {
      this.loadingScreen.close();
      this._loading = false;
    }

    this.hud.root.classList.add('active');
    this._onResize();

    if (isRace && this._race) {
      this._startRaceCountdown();
    }
  }

  _warmUpGraphics() {
    // Apply sharper anisotropic filtering (clamped for mobile) across all loaded textures.
    const cap = this.renderer.capabilities?.getMaxAnisotropy?.() ?? 1;
    const maxAniso = Math.min(cap, isTouchDevice() ? 4 : 8);
    this.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat.map && mat.map.anisotropy < maxAniso) {
          mat.map.anisotropy = maxAniso;
          mat.map.needsUpdate = true;
        }
        if (mat.normalMap && mat.normalMap.anisotropy < maxAniso) {
          mat.normalMap.anisotropy = maxAniso;
          mat.normalMap.needsUpdate = true;
        }
      }
    });
    if (typeof this.renderer.compile === 'function') {
      try { this.renderer.compile(this.scene, this.camera); } catch { /* safe fallback */ }
    }
  }

  _startRaceCountdown() {
    if (!this._race) return;
    this._countdown = {
      remaining: 3.0,
      lastShown: 0,
      goTimer: 0,
    };
    const targetText = this.hud._formatTime(this._race.targetMs);
    this.loadingScreen.showCountdown(targetText, 3);
    this._countdown.lastShown = 3;
  }

  _cancelCountdown() {
    this._countdown = null;
    this.loadingScreen.hideCountdown();
  }

  _updateCountdown(dt, paused) {
    const cd = this._countdown;
    if (!cd || paused) return;

    if (cd.remaining > 0) {
      cd.remaining = Math.max(0, cd.remaining - dt);
      if (cd.remaining > 0) {
        const num = Math.ceil(cd.remaining);
        if (num !== cd.lastShown && num >= 1 && num <= 3) {
          cd.lastShown = num;
          this.loadingScreen.showCountdown(this.hud._formatTime(this._race.targetMs), num);
        }
      } else {
        cd.goTimer = 0.72;
        this.loadingScreen.showCountdown(this.hud._formatTime(this._race.targetMs), 'GO!');
      }
    } else if (cd.goTimer > 0) {
      cd.goTimer -= dt;
      if (cd.goTimer <= 0) {
        this._cancelCountdown();
      }
    }
  }

  _exitRaceToMenu() {
    this._cancelCountdown();
    this._race = null;
    this.physics.setRaceConstraint(null);
    this._finishLine?.setVisible(false);
    this.hud.setRaceMode(false);
    this.hud.root.classList.remove('active');
    this.menu.open('races');
  }

  _createTimeAttack() {
    const track = this.mapInstance.raceTrack;
    const finish = track?.finish;
    const start = this.mapInstance.spawn;
    const finishX = finish ? finish.x : start.x;
    const finishZ = finish ? finish.z : start.z;
    const tx = finish ? finish.tx : Math.sin(start.heading);
    const tz = finish ? finish.tz : Math.cos(start.heading);
    const rx = finish ? finish.rx : -tz;
    const rz = finish ? finish.rz : tx;

    const dx0 = this.physics.x - finishX;
    const dz0 = this.physics.z - finishZ;
    const initialAlong = dx0 * tx + dz0 * tz;

    const savedRuns = loadSavedRuns(this.currentMapId);
    const bestMs = savedRuns.length ? savedRuns[0].elapsedMs : null;

    return {
      targetMs: RACE_TARGET_MS,
      elapsedMs: 0,
      bestMs,
      finishX,
      finishZ,
      tx,
      tz,
      rx,
      rz,
      gateHalfWidth: (track?.roadHalfWidth ?? 3.6) + 5.5,
      trackLength: track?.length ?? 1960,
      nextCheckpoint: 0,
      fallbackArmed: false,
      maxSpeedKmh: 0,
      finished: false,
      previousAlong: initialAlong,
    };
  }

  _resetRaceRun() {
    const raceSpawn = this.mapInstance.spawn;
    this.physics.spawn = { x: 0, z: 0, heading: 0, ...raceSpawn };
    this.physics.setRaceConstraint(this.mapInstance.raceTrack ?? { maxClimbGrade: 0.20 });
    this.physics.reset();
    this._accumulator = 0;
    this.groundAlign.reset();
    this._race = this._createTimeAttack();
    this._finishLine?.setVisible(false);
    this.hud.setRaceMode(true, this._race.targetMs, this._race.bestMs);
    this._startRaceCountdown();
  }

  _updateTimeAttack(dt, paused) {
    const race = this._race;
    if (!race || race.finished || paused) return;

    race.elapsedMs += dt * 1000;
    race.maxSpeedKmh = Math.max(race.maxSpeedKmh, Math.abs(this.physics.speedKmh || 0));

    const dx = this._pose.x - race.finishX;
    const dz = this._pose.z - race.finishZ;
    const along = dx * race.tx + dz * race.tz;
    const lateral = dx * race.rx + dz * race.rz;

    const track = this.mapInstance.raceTrack;
    if (track?.getProgress) {
      const prog = track.getProgress(this._pose.x, this._pose.z);
      if (race.nextCheckpoint < CHECKPOINT_BANDS.length && prog.dist <= 65) {
        const [minU, maxU] = CHECKPOINT_BANDS[race.nextCheckpoint];
        if (prog.u >= minU && prog.u <= maxU) {
          race.nextCheckpoint++;
        }
      }
    } else if (along > 35) {
      race.fallbackArmed = true;
    }

    const armed = track?.getProgress
      ? race.nextCheckpoint >= CHECKPOINT_BANDS.length
      : race.fallbackArmed;

    // Reveal the 3D finish line only after the player has looped around and is returning from the other side.
    if (armed && this._finishLine && !this._finishLine.group.visible) {
      this._finishLine.setVisible(true);
    }

    // Cross the finish plane in the forward direction (previousAlong < 0 -> along >= 0).
    const crossedForward = race.previousAlong < 0 && along >= 0 && (along - race.previousAlong) < 40;
    if (armed && crossedForward && Math.abs(lateral) <= race.gateHalfWidth) {
      const span = along - race.previousAlong;
      const frac = span > 1e-4 ? Math.max(0, Math.min(1, -race.previousAlong / span)) : 1;
      const finishMs = Math.max(1, race.elapsedMs - dt * 1000 * (1 - frac));
      race.elapsedMs = finishMs;
      race.finished = true;

      const beaten = finishMs <= race.targetMs;
      const isNewBest = race.bestMs === null || finishMs < race.bestMs;
      const runId = `${Date.now()}-${Math.round(finishMs)}`;
      const runs = saveRun(this.currentMapId, {
        id: runId,
        elapsedMs: finishMs,
        targetMs: race.targetMs,
        beaten,
        carName: this.currentCarEntry?.name ?? 'Vehicle',
      });
      const bestMs = runs.length ? runs[0].elapsedMs : finishMs;
      race.bestMs = bestMs;

      const avgSpeedKmh = Math.round((race.trackLength / 1000) / Math.max(1e-6, finishMs / 3600000));
      this.hud.showRaceScoreboard({
        elapsedMs: finishMs,
        targetMs: race.targetMs,
        bestMs,
        beaten,
        isNewBest,
        topSpeedKmh: Math.round(race.maxSpeedKmh),
        avgSpeedKmh,
        mapName: this.mapInstance.name || 'Mountain World',
        runs,
        currentRunId: runId,
      });
      return;
    }

    race.previousAlong = along;
    this.hud.updateRace(race.elapsedMs);
  }

  _openPause() {
    // Only hide the numbers. The count itself is kept, so pausing cannot skip it.
    this.loadingScreen.hideCountdown();
    this.menu.open('pause');
    this.hud.root.classList.remove('active');
  }

  resume() {
    this.menu.close();
    this.hud.root.classList.add('active');
    const cd = this._countdown;
    if (cd && cd.remaining > 0) {
      this.loadingScreen.showCountdown(this.hud._formatTime(this._race.targetMs), cd.lastShown);
    }
  }

  // --- Maps and cars -------------------------------------------------------------------------

  async _selectMap(mapId) {
    if (mapId === this.currentMapId) return;
    await nextFrame();

    const previousId = this.currentMapId;
    this.mapInstance.dispose();
    try {
      this.mapInstance = buildMap(mapId, this.mapContext);
      this.currentMapId = mapId;
    } catch (error) {
      // Keep the game playable: put the old map back before reporting the failure.
      this.mapInstance = buildMap(previousId, this.mapContext);
      throw error;
    } finally {
      this._rebuildFinishLine();
      this.physics.setWorld(this.mapInstance);
      this._accumulator = 0;
      this._snapViewToCar();
    }
  }

  _loadCar(entry) {
    return new Promise((resolve, reject) => {
      const Model = entry.Model ?? CarModel;
      const next = new Model({
        glbUrl: entry.url,
        glbScale: entry.scale,
        glbYawOffset: entry.yawOffset,
        scale: entry.scale,
        yawOffset: entry.yawOffset,
        enhance: this.gfx.enhance,
        onLoaded: () => queueMicrotask(() => {
          this.currentCarEntry = entry;
          this._swapCar(next);
          resolve();
        }),
        onError: (error) => {
          next.dispose();
          reject(error);
        },
      });
    });
  }

  _swapCar(next) {
    this.scene.remove(this.carModel.group);
    this.carModel.dispose();

    this.carModel = next;
    this.carModel.group.userData.isCar = true;
    this.scene.add(next.group);

    // Apply this vehicle's own physics profile (top speed, acceleration, grip, braking).
    const specs = this.currentCarEntry?.specs ?? {};
    this.physics.cfg = { ...CAR_CONFIG, ...specs };
    if (this.chase) this.chase.maxSpeed = this.physics.cfg.maxSpeed;

    if (this._race) {
      this._resetRaceRun();
    } else {
      this.physics.reset();
      this._accumulator = 0;
    }
    this._snapViewToCar();
  }

  // --- Frame ---------------------------------------------------------------------------------

  _onResize() {
    // In portrait the landscape-only pages are rotated by CSS, so the canvas sizes are swapped.
    const rotated = window.innerHeight > window.innerWidth && document.body.classList.contains('landscape-interface');
    this.gfx.setSize(rotated ? window.innerHeight : window.innerWidth, rotated ? window.innerWidth : window.innerHeight);
  }

  _snapViewToCar() {
    this.physics.getRenderState(1, this._pose);
    this.chase.snapTo(this._pose, this.mapInstance.getGroundHeight);
    this.carModel.update(this._pose, this.physics, { brake: 0 }, 0);
    this.groundAlign.reset(); // jump straight to the slope instead of easing into it
    this.groundAlign.apply(this.carModel.group, this._pose, this.mapInstance.getGroundHeight, 0);
    this.mapInstance.update(0, this._elapsed, this.camera.position);
    this._focusPoint.set(this._pose.x, this._pose.y || 0, this._pose.z);
    this.gfx.render(0.016, this._focusPoint);
  }

  _frame(now) {
    requestAnimationFrame(this._frame);

    const dt = Math.min(this._lastTime ? (now - this._lastTime) / 1000 : 0, 0.1);
    this._lastTime = now;

    const menuPaused = this.menu.isOpen || this.hud.isScoreboardOpen || this._loading;
    this._updateCountdown(dt, menuPaused);
    const holdingForStart = !!(this._countdown && this._countdown.remaining > 0);
    const paused = menuPaused || holdingForStart;
    if (!paused) this._elapsed += dt;

    const resetRequested = this.input.consumeReset();
    if (resetRequested) {
      if (this._race) {
        this._resetRaceRun();
      } else {
        this.physics.reset();
        this._accumulator = 0;
        this.groundAlign.reset();
        this.hud.resetTimer();
      }
    }
    const rawInput = this.input.getState();
    const input = paused
      ? { ...rawInput, throttle: 0, brake: 0, steer: 0, handbrake: false }
      : rawInput;

    this._accumulator += paused ? 0 : dt;
    let steps = 0;
    while (this._accumulator >= FIXED_STEP && steps < MAX_STEPS_PER_FRAME) {
      this.physics.step(FIXED_STEP, input);
      this._accumulator -= FIXED_STEP;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this._accumulator = 0;

    this.physics.getRenderState(this._accumulator / FIXED_STEP, this._pose);
    this._updateTimeAttack(dt, paused);

    // A hard hit also scrubs some speed.
    if (!paused && this.physics.impact > 6) this.physics.vF *= 0.92;

    this.carModel.update(this._pose, this.physics, input, paused ? 0 : dt);
    // Stand the car on the ground and tilt it to the slope (must come right after carModel.update).
    this.groundAlign.apply(this.carModel.group, this._pose, this.mapInstance.getGroundHeight, dt);

    if (resetRequested) {
      this.chase.snapTo(this._pose, this.mapInstance.getGroundHeight);
    } else {
      this.input.consumeLook(this._look);
      this.chase.update(dt, this._pose, this.physics.speed, this._look, this.physics, this.mapInstance.getGroundHeight);
    }

    // Screen effects follow the camera's speed feel; they are off while a menu or scoreboard is open.
    this.gfx.setSpeedFx(paused ? 0 : this.chase.speedFeel);
    this.mapInstance.update(dt, this._elapsed, this.camera.position);
    this._focusPoint.set(this._pose.x, this._pose.y || 0, this._pose.z);
    this.gfx.render(dt || 0.016, this._focusPoint);
    this.hud.update(this.physics, input, this.physics.cfg.maxSpeed, paused);
  }
}
