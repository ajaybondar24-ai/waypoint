// ChaseCamera.js - the third-person camera that follows the car.
//
// What it does every frame:
//   * swings round behind the car (yaw follow)
//   * lets the player look around by dragging (orbit) and zoom with the wheel
//   * pulls back and widens the field of view as the car speeds up
//   * shakes a little when the car hits something
//
// The game assigns one camera profile (CAMERA_PROFILE in config.js) at startup.
//
// The camera also keeps a value called `speedFeel` (0..1). It says how "fast" the game
// currently feels. Game.js hands it to the screen-effects pass (blur, speed lines, ...), so the
// wider field of view and the effects always rise and fall together.

import * as THREE from 'three';
import { clamp, damp, wrapAngle } from './math.js';

const LANDSCAPE_DISTANCE_SCALE = 0.68;
const LANDSCAPE_HEIGHT_SCALE = 0.78;
const LANDSCAPE_PULLBACK_SCALE = 0.55;

// Drag stops the car from ever reaching maxSpeed exactly, so "full speed" for the camera and
// the effects means this fraction of maxSpeed (about what the car really tops out at).
const TOP_SPEED_RATIO = 0.9;

// The camera never rolls (tilts) more than this, even in the hardest corner (radians, ~4 degrees).
const MAX_BANK = 0.07;

const RAD_TO_DEG = 180 / Math.PI;
const smooth01 = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

export class ChaseCamera {
  constructor(camera, config, maxSpeed) {
    this.camera = camera;
    this.cfg = config;
    this.maxSpeed = Math.max(1, maxSpeed || 50);

    this.yaw = 0;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.zoom = 1;
    this.idleTime = 0;

    this.distance = config.distance;
    this.height = config.height;
    this.lookAhead = config.lookAhead;
    this.lookHeight = config.lookHeight;
    this.fov = config.baseFov;

    this._driftOffset = 0;
    this._shakeTime = 0;
    this._shakeIntensity = 0;
    this._shakeOffset = new THREE.Vector3();
    this._lookTarget = new THREE.Vector3();
    this._lastImpact = 0;

    // --- Camera profile state ---
    // The baseline profile keeps the camera valid before the game profile is assigned.
    this.profile = this._neutralProfile();
    this.fxProfile = null;
    this._speed = 0; // smoothed speed in m/s (the camera reacts to this, not the raw speed)
    this.speedFrac = 0; // smoothed speed as 0..1 of the car's top speed
    this.speedFeel = 0; // 0..1, read by Game.js to drive the screen effects
    this._bank = 0; // current camera roll in radians
    this._clock = 0; // seconds, used by the steady speed vibration
    this._speedShake = new THREE.Vector3();

    // Smoothed heights. They stop the camera from jittering up and down over bumpy ground.
    this._camY = 0;
    this._lookY = 0;
    this._yReady = false;
  }

  // --- Camera profile ----------------------------------------------------------------------

  /** Baseline values used to initialize the permanent camera profile. */
  _neutralProfile() {
    const c = this.cfg;
    return {
      yawFollowRate: c.yawFollowRate,
      yawErrorBoost: 0,
      distanceRate: c.distanceRate,
      verticalRate: 6,
      speedSmoothing: 60, // so high that the smoothed speed is practically the raw speed
      driftRate: 5.5,
      driftSwing: 1,
      impactShake: 1,
      speedShake: 0,
      bank: 0,
      pullback: 1,
      distanceScale: 1,
      heightScale: 1,
      lookAheadScale: 1,
      lookAheadSpeed: 0,
      fovBoost: c.speedFovBoost,
      fovStart: 0,
      fovCurve: 1,
      fovRate: c.fovRate,
      fovMaxRate: 1000, // degrees per second; so high that it never limits anything
    };
  }

  /**
   * Set the camera behaviour: { camera: {...numbers...}, fx: {...} | null } (see CAMERA_PROFILE).
   * Nothing jumps: distance, height, field of view and effects all glide to their new values.
   */
  setCameraProfile(profile) {
    this.profile = { ...this._neutralProfile(), ...(profile?.camera || {}) };
    this.fxProfile = profile?.fx || null;
  }

  addShake(intensity = 0.25, duration = 0.22) {
    this._shakeIntensity = Math.min(0.85, Math.max(this._shakeIntensity, intensity));
    this._shakeTime = Math.max(this._shakeTime, duration);
  }

  // --- Placing the camera -----------------------------------------------------------------

  /** Jump straight to the ideal position (used on spawn, reset, car or map change). */
  snapTo(pose, getGroundHeight = null) {
    const p = this.profile;
    this.yaw = pose.heading;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.idleTime = 0;
    this._driftOffset = 0;
    this._shakeTime = 0;
    this._shakeIntensity = 0;
    this._shakeOffset.set(0, 0, 0);
    this._speedShake.set(0, 0, 0);
    this._lastImpact = 0;
    this._speed = 0;
    this.speedFrac = 0;
    this.speedFeel = 0;
    this._bank = 0;
    this._yReady = false;

    const isLandscape = this.camera.aspect > 1;
    const distScale = isLandscape ? LANDSCAPE_DISTANCE_SCALE : 1;

    this.distance = this.cfg.distance * distScale * this.zoom * p.distanceScale;
    this.height = (isLandscape ? this.cfg.height * LANDSCAPE_HEIGHT_SCALE : this.cfg.height) * p.heightScale;
    this.lookAhead = this.cfg.lookAhead * p.lookAheadScale;
    this.lookHeight = this.cfg.lookHeight;
    this.fov = this._targetFov(0);
    this._apply(pose, this.cfg.minHeight, getGroundHeight, 0);
  }

  /**
   * Called once per frame.
   * @param {number} dt        seconds since the last frame
   * @param {object} pose      car position/heading {x, y, z, heading}
   * @param {number} speed     car speed in m/s
   * @param {object} look      drag / zoom input {dx, dy, zoom}
   * @param {object} telemetry the physics object (slip angle, lateral acceleration, impact)
   * @param {Function} getGroundHeight (x, z) => ground height, so the camera stays above hills
   */
  update(dt, pose, speed, look, telemetry = null, getGroundHeight = null) {
    const cfg = this.cfg;
    const p = this.profile;
    const isLandscape = this.camera.aspect > 1;
    this._clock += dt;

    // ---- Speed, smoothed -------------------------------------------------------------------
    // The camera reacts to a smoothed speed. A sudden stop (hitting a wall) or a burst of
    // acceleration therefore changes the camera gradually instead of snapping it.
    this._speed += (speed - this._speed) * damp(p.speedSmoothing, dt);
    const frac = clamp(this._speed / (this.maxSpeed * TOP_SPEED_RATIO), 0, 1);
    this.speedFrac = frac;

    // "Speed feel" drives the screen effects. It fades in after fx.start and fades out
    // smoothly toward the configured profile target.
    const fx = this.fxProfile;
    const feelTarget = fx ? smooth01((frac - fx.start) / Math.max(0.01, 1 - fx.start)) * (fx.max ?? 1) : 0;
    this.speedFeel += (feelTarget - this.speedFeel) * damp(fx?.rate ?? 2.5, dt);
    if (this.speedFeel < 0.002) this.speedFeel = 0;

    // ---- Follow the car's heading ----------------------------------------------------------
    // The follow rate grows a little when the car is far off-centre, so in a tight turn the
    // camera still catches up while small movements stay calm.
    const headingError = wrapAngle(pose.heading - this.yaw);
    const followRate = p.yawFollowRate * (1 + p.yawErrorBoost * Math.abs(headingError));
    this.yaw += headingError * damp(followRate, dt);

    // ---- Free look (drag to orbit, wheel to zoom) -------------------------------------------
    if (look && (look.dx !== 0 || look.dy !== 0)) {
      this.orbitYaw = wrapAngle(this.orbitYaw - look.dx * cfg.orbitSensitivity);
      this.orbitPitch = clamp(
        this.orbitPitch + look.dy * cfg.orbitSensitivity,
        cfg.orbitPitchMin,
        cfg.orbitPitchMax,
      );
      this.idleTime = 0;
    } else {
      this.idleTime += dt;
      if (this.idleTime > cfg.orbitReturnDelay) {
        const decay = Math.exp(-cfg.orbitReturnRate * dt);
        this.orbitYaw *= decay;
        this.orbitPitch *= decay;
      }
    }

    if (look && look.zoom !== 0) {
      this.zoom = clamp(this.zoom * Math.exp(look.zoom * 0.001), cfg.zoomMin, cfg.zoomMax);
    }

    // ---- Corner / drift swing --------------------------------------------------------------
    // In corners the camera slides a little to the outside. The permanent camera profile controls the amount of corner swing.
    const slipDeg = telemetry?.slipAngleDeg || 0;
    const latG = (telemetry?.latAccel || 0) / 9.81;
    const rawDrift =
      speed < 4
        ? 0
        : clamp(-latG * 0.22 + (slipDeg > 12 ? -Math.sign(latG || 1) * 0.25 : 0), -0.65, 0.65);
    const targetDrift = rawDrift * p.driftSwing;
    this._driftOffset += (targetDrift - this._driftOffset) * damp(p.driftRate, dt);

    // ---- Camera roll into corners (controlled by the permanent camera profile) ------------------------
    const bankTarget = p.bank ? clamp(latG * p.bank * clamp(speed / 10, 0, 1), -MAX_BANK, MAX_BANK) : 0;
    this._bank += (bankTarget - this._bank) * damp(6, dt);
    if (Math.abs(this._bank) < 1e-4) this._bank = 0;

    // ---- Impact shake ----------------------------------------------------------------------
    const impact = telemetry?.impact || 0;
    if (impact > 1.2 && impact > this._lastImpact + 0.5 && p.impactShake > 0) {
      const strength = clamp((impact - 1.2) / 18, 0.06, 0.55) * p.impactShake;
      this.addShake(strength, 0.24);
    }
    this._lastImpact = impact * 0.85;

    if (this._shakeTime > 0 && this._shakeIntensity > 0.001) {
      this._shakeTime = Math.max(0, this._shakeTime - dt);
      this._shakeIntensity *= Math.exp(-14 * dt);
      const t = performance.now() * 0.045;
      const amp = this._shakeIntensity;
      this._shakeOffset.set(
        Math.sin(t * 1.7) * amp,
        Math.cos(t * 2.3) * amp * 0.7,
        Math.sin(t * 1.3) * amp * 0.5,
      );
    } else {
      this._shakeIntensity = 0;
      this._shakeOffset.set(0, 0, 0);
    }

    // ---- Steady vibration at high speed (controlled by the permanent camera profile) -----------------------------------------
    // Smooth sine waves (not random noise), tiny, and it grows with speedFeel squared so it is
    // invisible until you are really flying.
    if (p.speedShake > 0 && this.speedFeel > 0.05) {
      const amp = p.speedShake * this.speedFeel * this.speedFeel;
      const t = this._clock;
      this._speedShake.set(
        Math.sin(t * 23.1) * amp,
        Math.sin(t * 29.7 + 1.3) * amp * 0.8,
        Math.sin(t * 17.3 + 2.1) * amp * 0.5,
      );
    } else {
      this._speedShake.set(0, 0, 0);
    }

    // ---- Distance, height, look-ahead, field of view --------------------------------------------
    const distScale = isLandscape ? LANDSCAPE_DISTANCE_SCALE : 1;
    const pullbackScale = isLandscape ? LANDSCAPE_PULLBACK_SCALE : 1;
    const targetDistance =
      cfg.distance * distScale * this.zoom * p.distanceScale +
      this._speed * cfg.speedPullback * p.pullback * pullbackScale;

    const targetHeight = (isLandscape ? cfg.height * LANDSCAPE_HEIGHT_SCALE : cfg.height) * p.heightScale;
    const targetLookAhead = cfg.lookAhead * p.lookAheadScale + frac * p.lookAheadSpeed;
    const targetLookHeight = cfg.lookHeight;

    this.distance += (targetDistance - this.distance) * damp(p.distanceRate, dt);
    this.height += (targetHeight - this.height) * damp(6, dt);
    this.lookAhead += (targetLookAhead - this.lookAhead) * damp(6, dt);
    this.lookHeight += (targetLookHeight - this.lookHeight) * damp(6, dt);
    // The FOV eases towards its target, and never changes faster than fovMaxRate degrees per
    // second. That keeps a sudden stop from "zooming" abruptly.
    const fovStep = (this._targetFov(frac) - this.fov) * damp(p.fovRate, dt);
    const fovLimit = p.fovMaxRate * dt;
    this.fov += clamp(fovStep, -fovLimit, fovLimit);

    this._apply(pose, cfg.minHeight, getGroundHeight, dt);
  }

  /**
   * The vertical field of view (degrees) the camera is heading towards.
   * base + phone-portrait boost + a speed-based widening that starts at
   * `fovStart` and is shaped by `fovCurve` (so it widens gradually, not suddenly).
   */
  _targetFov(frac) {
    const cfg = this.cfg;
    const p = this.profile;
    const aspect = this.camera.aspect;
    const portrait = aspect < 1 ? (1 - aspect) * cfg.portraitFovBoost : 0;

    const widen = clamp((frac - p.fovStart) / Math.max(0.01, 1 - p.fovStart), 0, 1);
    const speedBoost = p.fovBoost * Math.pow(widen, p.fovCurve);

    const withoutSpeed = cfg.baseFov + portrait;
    return Math.min(withoutSpeed + speedBoost, Math.max(this._fovCap(), withoutSpeed));
  }

  /**
   * Largest vertical FOV we allow for the current screen shape. A vertical FOV that looks fine
   * on a square screen turns into an extreme horizontal FOV on a wide phone, so we keep the
   * horizontal FOV under cfg.maxHorizontalFov as well.
   */
  _fovCap() {
    const aspect = Math.max(0.2, this.camera.aspect || 1);
    const maxH = (this.cfg.maxHorizontalFov ?? 125) / RAD_TO_DEG;
    const verticalFromHorizontal = 2 * Math.atan(Math.tan(maxH / 2) / aspect) * RAD_TO_DEG;
    return Math.min(this.cfg.maxVerticalFov ?? 105, verticalFromHorizontal);
  }

  /** Place the camera, aim it, and apply the field of view. `dt` = 0 means "no smoothing". */
  _apply(pose, minHeight, getGroundHeight, dt = 0) {
    const p = this.profile;
    const groundY = pose.y ?? 0;
    const angle = this.yaw + this.orbitYaw + this._driftOffset;
    const horizontal = this.distance * Math.cos(this.orbitPitch);
    const desiredHeight = groundY + this.height + Math.sin(this.orbitPitch) * this.distance;

    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);
    const shake = this._shakeOffset;
    const vib = this._speedShake;

    const camX = pose.x - sinA * horizontal + shake.x + vib.x;
    const camZ = pose.z - cosA * horizontal + shake.z + vib.z;
    const localGroundY = typeof getGroundHeight === 'function' ? getGroundHeight(camX, camZ) : groundY;

    // Smooth the camera height so it does not bounce over small bumps on hilly maps.
    // The ground clearance below is NOT smoothed, so the camera can never dip into a hill.
    if (dt > 0 && this._yReady) {
      this._camY += (desiredHeight - this._camY) * damp(p.verticalRate, dt);
    } else {
      this._camY = desiredHeight;
    }
    const camY = Math.max(this._camY, localGroundY + minHeight) + shake.y + vib.y;

    const camera = this.camera;
    camera.position.set(camX, camY, camZ);

    // Where the camera looks: a point ahead of the car (also smoothed vertically).
    const ahead = this.lookAhead * Math.max(0.15, Math.cos(this.orbitYaw));
    const lookX = pose.x + sinA * ahead;
    const lookZ = pose.z + cosA * ahead;
    const lookGroundY = typeof getGroundHeight === 'function' ? getGroundHeight(lookX, lookZ) : groundY;
    const desiredLookY = Math.max(groundY + this.lookHeight, lookGroundY + 0.5);
    if (dt > 0 && this._yReady) {
      this._lookY += (desiredLookY - this._lookY) * damp(p.verticalRate, dt);
    } else {
      this._lookY = desiredLookY;
    }
    this._yReady = true;

    this._lookTarget.set(lookX, this._lookY, lookZ);
    camera.lookAt(this._lookTarget);
    if (this._bank !== 0) camera.rotateZ(this._bank); // lean into the corner

    if (Math.abs(camera.fov - this.fov) > 0.02) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }
}