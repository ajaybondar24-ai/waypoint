import { clamp, wrapAngle, lerpAngle, damp, approachZero, moveToward } from './math.js';

const STOP_EPS = 0.25;
const GRID_CELL = 12;
const EMPTY = [];

// Uniform grid over the colliders so maps with thousands of obstacles
// (trees, rocks, guard rails) only test the few that are near the car.
function buildColliderGrid(colliders, radius) {
  const cells = new Map();
  colliders.forEach((col, i) => {
    const reach = col.br + radius;
    const x0 = Math.floor((col.bx - reach) / GRID_CELL);
    const x1 = Math.floor((col.bx + reach) / GRID_CELL);
    const z0 = Math.floor((col.bz - reach) / GRID_CELL);
    const z1 = Math.floor((col.bz + reach) / GRID_CELL);
    for (let gz = z0; gz <= z1; gz++) {
      for (let gx = x0; gx <= x1; gx++) {
        const key = gx + ',' + gz;
        let list = cells.get(key);
        if (!list) cells.set(key, list = []);
        list.push(col);
      }
    }
  });
  return cells;
}

function prepareCollider(c) {
  if (c.type === 'circle') {
    return { type: 'circle', x: c.x, z: c.z, r: c.r, bx: c.x, bz: c.z, br: c.r };
  }
  return {
    type: 'box',
    minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ,
    bx: (c.minX + c.maxX) / 2,
    bz: (c.minZ + c.maxZ) / 2,
    br: Math.hypot(c.maxX - c.minX, c.maxZ - c.minZ) / 2,
  };
}

function circleContact(col, cx, cz, r, out) {
  const dx = cx - col.x;
  const dz = cz - col.z;
  const reach = r + col.r;
  const dist2 = dx * dx + dz * dz;
  if (dist2 >= reach * reach) return false;
  const dist = Math.sqrt(dist2);
  if (dist < 1e-6) {
    out.nx = 0; out.nz = 1; out.pen = reach;
  } else {
    out.nx = dx / dist; out.nz = dz / dist; out.pen = reach - dist;
  }
  return true;
}

function boxContact(col, cx, cz, r, out) {
  const px = clamp(cx, col.minX, col.maxX);
  const pz = clamp(cz, col.minZ, col.maxZ);
  const dx = cx - px;
  const dz = cz - pz;
  const dist2 = dx * dx + dz * dz;

  if (dist2 === 0) {
    const toMinX = cx - col.minX;
    const toMaxX = col.maxX - cx;
    const toMinZ = cz - col.minZ;
    const toMaxZ = col.maxZ - cz;
    const m = Math.min(toMinX, toMaxX, toMinZ, toMaxZ);
    out.nx = 0; out.nz = 0;
    if (m === toMinX) out.nx = -1;
    else if (m === toMaxX) out.nx = 1;
    else if (m === toMinZ) out.nz = -1;
    else out.nz = 1;
    out.pen = m + r;
    return true;
  }
  if (dist2 >= r * r) return false;
  const dist = Math.sqrt(dist2);
  out.nx = dx / dist; out.nz = dz / dist; out.pen = r - dist;
  return true;
}

export class VehiclePhysics {
  constructor(config, world = {}) {
    this.cfg = config;
    this.colliders = (world.colliders ?? []).map(prepareCollider);
    this._grid = buildColliderGrid(this.colliders, config.collisionRadius);
    this.bound = world.bound ?? Infinity;
    this.spawn = { x: 0, z: 0, heading: 0, ...(world.spawn ?? {}) };
    this.getGroundHeight = world.getGroundHeight ?? (() => 0);
    this.raceConstraint = null;
    this._hit = { nx: 0, nz: 0, pen: 0 };
    this.reset();
  }

  setWorld(world = {}) {
    this.colliders = (world.colliders ?? []).map(prepareCollider);
    this._grid = buildColliderGrid(this.colliders, this.cfg.collisionRadius);
    this.bound = world.bound ?? Infinity;
    this.spawn = { x: 0, z: 0, heading: 0, ...(world.spawn ?? {}) };
    this.getGroundHeight = world.getGroundHeight ?? (() => 0);
    this.raceConstraint = null;
    this.reset();
  }

  /** Enable or disable race-mode road corridor & mountain-climb blocking. */
  setRaceConstraint(constraint) {
    this.raceConstraint = constraint || null;
  }

  reset() {
    const s = this.spawn;
    this.x = s.x;
    this.z = s.z;
    this.y = this.getGroundHeight(s.x, s.z);
    this.heading = s.heading;
    this.prevX = s.x;
    this.prevZ = s.z;
    this.prevY = this.y;
    this.prevHeading = s.heading;

    this.vF = 0;
    this.vL = 0;
    this.yawRate = 0;
    this.steerAngle = 0;

    this.lonAccel = 0;
    this.latAccel = 0;
    this.impact = 0;
    this.gear = 'N';
    this.handbrakeOn = false;
  }

  get speed() { return Math.hypot(this.vF, this.vL); }
  get speedKmh() { return this.speed * 3.6; }

  get slipAngleDeg() {
    if (this.speed < 3) return 0;
    return Math.abs(Math.atan2(this.vL, Math.abs(this.vF))) * (180 / Math.PI);
  }

  maxSteerAt(speed) {
    const cfg = this.cfg;
    const v = Math.max(Math.abs(speed), 0.5);
    const gripLimited = Math.atan((cfg.lateralGrip * cfg.steerGripFactor * cfg.wheelbase) / (v * v));
    return clamp(gripLimited, cfg.minSteerAngle, cfg.maxSteerAngle);
  }

  getRenderState(alpha, out) {
    out.x = this.prevX + (this.x - this.prevX) * alpha;
    out.z = this.prevZ + (this.z - this.prevZ) * alpha;
    out.y = (this.prevY ?? this.y) + (this.y - (this.prevY ?? this.y)) * alpha;
    out.heading = lerpAngle(this.prevHeading, this.heading, alpha);
    return out;
  }

  step(dt, input) {
    const cfg = this.cfg;

    this.prevX = this.x;
    this.prevZ = this.z;
    this.prevY = this.y;
    this.prevHeading = this.heading;

    const throttle = clamp(input.throttle || 0, 0, 1);
    const brake = clamp(input.brake || 0, 0, 1);
    const steerInput = clamp(input.steer || 0, -1, 1);
    const handbrake = !!input.handbrake;
    this.handbrakeOn = handbrake;

    const forwardSpeedAtStart = this.vF;

    this._updateSteering(dt, steerInput);

    let targetYawRate = (this.vF * Math.tan(this.steerAngle)) / cfg.wheelbase;
    if (handbrake && Math.abs(this.vF) > 3) targetYawRate *= cfg.handbrakeYawBoost;
    this.yawRate += (targetYawRate - this.yawRate) * damp(cfg.yawResponse, dt);

    const dPsi = this.yawRate * dt;
    this.heading = wrapAngle(this.heading + dPsi);

    const cos = Math.cos(dPsi);
    const sin = Math.sin(dPsi);
    let vF = this.vF * cos + this.vL * sin;
    let vL = this.vL * cos - this.vF * sin;

    let drive = 0;
    let brakeForce = 0;

    if (throttle > 0) {
      if (vF < -STOP_EPS) {
        brakeForce += cfg.brakeDecel * throttle;
      } else {
        const ratio = vF / cfg.maxSpeed;
        drive += cfg.engineAccel * throttle * Math.max(0, 1 - ratio * ratio);
      }
    }
    if (brake > 0) {
      if (vF > STOP_EPS) {
        brakeForce += cfg.brakeDecel * brake;
      } else {
        drive -= cfg.reverseAccel * brake * clamp(1 - -vF / cfg.maxReverseSpeed, 0, 1);
      }
    }
    if (handbrake) {
      drive *= cfg.handbrakeDriveCut;
      brakeForce += cfg.handbrakeDecel;
    }

    vF += drive * dt;
    vF = approachZero(vF, brakeForce * dt);

    const coasting = throttle === 0 && brake === 0;
    const resistance = cfg.rollingResistance + cfg.aeroDrag * vF * vF + (coasting ? cfg.coastDecel : 0);
    vF = approachZero(vF, resistance * dt);
    vF = clamp(vF, -cfg.maxReverseSpeed, cfg.maxSpeed);

    const gripScale = handbrake ? cfg.handbrakeGripScale : 1;
    const wanted = -vL * damp(cfg.gripRate * gripScale, dt);
    const limit = cfg.lateralGrip * gripScale * dt;
    vL += clamp(wanted, -limit, limit);

    if (coasting && Math.abs(vF) < 0.15) vF = 0;
    if (Math.abs(vL) < 0.02) vL = 0;
    if (vF === 0 && Math.abs(this.yawRate) < 1e-3) this.yawRate = 0;

    this.vF = vF;
    this.vL = vL;

    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    this.x += (vF * sinH + vL * cosH) * dt;
    this.z += (vF * cosH - vL * sinH) * dt;

    this.impact = 0;
    this._resolveCollisions();
    this._applyRaceDrivingEffects(dt, steerInput, handbrake);
    this._applyRaceConstraint(dt);
    this._applyWorldBounds();
    this.y = this.getGroundHeight(this.x, this.z);

    const lonNow = (this.vF - forwardSpeedAtStart) / dt;
    const latNow = this.yawRate * this.vF;
    const smooth = damp(8, dt);
    this.lonAccel += (lonNow - this.lonAccel) * smooth;
    this.latAccel += (latNow - this.latAccel) * smooth;

    if (this.vF < -0.2 || (brake > 0 && this.vF < 0.2 && throttle === 0)) this.gear = 'R';
    else if (Math.abs(this.vF) < 0.2 && throttle === 0 && brake === 0) this.gear = 'N';
    else this.gear = 'D';
  }

  _updateSteering(dt, steerInput) {
    const cfg = this.cfg;
    const speed = Math.abs(this.vF);
    const target = steerInput * this.maxSteerAt(speed);
    const rate = steerInput === 0 ? cfg.steerReturnRate * (1 + speed * 0.03) : cfg.steerRate;
    this.steerAngle = moveToward(this.steerAngle, target, rate * dt);
  }

  _resolveCollisions() {
    if (this.colliders.length === 0) return;
    for (let pass = 0; pass < 2; pass++) {
      if (!this._collisionPass()) break;
    }
  }

  _collisionPass() {
    const cfg = this.cfg;
    const hit = this._hit;
    const radius = cfg.collisionRadius;
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    let touched = false;

    for (const offset of cfg.collisionOffsets) {
      let cx = this.x + sinH * offset;
      let cz = this.z + cosH * offset;

      const cell = this._grid.get(Math.floor(cx / GRID_CELL) + ',' + Math.floor(cz / GRID_CELL)) ?? EMPTY;
      for (let k = 0; k < cell.length; k++) {
        const col = cell[k];
        const reach = col.br + radius;
        if (Math.abs(cx - col.bx) > reach || Math.abs(cz - col.bz) > reach) continue;

        const touching = col.type === 'circle'
          ? circleContact(col, cx, cz, radius, hit)
          : boxContact(col, cx, cz, radius, hit);
        if (!touching) continue;

        touched = true;
        const pushX = hit.nx * hit.pen;
        const pushZ = hit.nz * hit.pen;
        this.x += pushX;
        this.z += pushZ;
        cx += pushX;
        cz += pushZ;
        this._applyImpulse(hit.nx, hit.nz, cfg.restitution, offset);
      }
    }
    return touched;
  }

  _applyImpulse(nx, nz, restitution, contactOffset) {
    const cfg = this.cfg;
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    let wx = this.vF * sinH + this.vL * cosH;
    let wz = this.vF * cosH - this.vL * sinH;

    const vn = wx * nx + wz * nz;
    if (vn >= 0) return;

    const j = -(1 + restitution) * vn;
    wx += j * nx;
    wz += j * nz;

    const tx = -nz;
    const tz = nx;
    const vt = wx * tx + wz * tz;
    wx -= vt * tx * cfg.collisionFriction;
    wz -= vt * tz * cfg.collisionFriction;

    this.vF = wx * sinH + wz * cosH;
    this.vL = wx * cosH - wz * sinH;

    const nLeft = nx * cosH - nz * sinH;
    this.yawRate = clamp(this.yawRate + cfg.collisionSpin * contactOffset * j * nLeft, -3, 3);
    this.impact = Math.max(this.impact, -vn);
  }

  /**
   * Race-mode driving feel:
   *  1. Mild off-road slowdown on the 3–6 m drivable ground beside the asphalt (never gets stuck).
   *  2. Subtle high-speed stability & gentle road-curve assistance above ~65 km/h.
   */
  _applyRaceDrivingEffects(dt, steerInput, handbrake) {
    const rc = this.raceConstraint;
    if (!rc || typeof rc.getRoadBoundary !== 'function') return;

    const rb = rc.getRoadBoundary(this.x, this.z);
    const roadHalfW = rc.roadHalfWidth ?? 3.6;
    const maxLat = rc.maxRaceLateral ?? (roadHalfW + 5.5);

    // 1. Off-road ground (0..5.5 m past asphalt edge): fully drivable, gently slows speed.
    if (rb.dist > roadHalfW) {
      const offDist = rb.dist - roadHalfW;
      const offFrac = clamp(offDist / Math.max(1, maxLat - roadHalfW), 0, 1);
      // Gentle extra rolling drag + mild soft speed ceiling (~76% of top speed at outer verge).
      const extraDrag = (1.6 + 2.6 * offFrac) * dt;
      this.vF = approachZero(this.vF, extraDrag);
      const softCap = this.cfg.maxSpeed * (0.86 - 0.12 * offFrac);
      if (this.vF > softCap) {
        this.vF -= (this.vF - softCap) * damp(2.2, dt);
      }
    }

    // 2. Subtle high-speed driving assistance in race mode (stability + gentle curve alignment).
    if (!handbrake && this.vF > 18) {
      const speedBlend = clamp((this.vF - 18) / 22, 0, 1);
      const assist = speedBlend * speedBlend * (3 - 2 * speedBlend); // smoothstep 65..144 km/h

      // Subtle ESC: damp excess lateral slip at high speed for planted cornering.
      this.vL *= 1 - damp(2.4 * assist, dt);

      // Gentle road-curve alignment when travelling forward along the track.
      if (typeof rb.tx === 'number' && typeof rb.tz === 'number') {
        const roadHeading = Math.atan2(rb.tx, rb.tz);
        const headingErr = wrapAngle(roadHeading - this.heading);
        if (Math.abs(headingErr) < 0.62) { // within ~35 deg of road tangent
          // Yield smoothly when player is deliberately steering strongly.
          const playerOverride = 1 - 0.55 * Math.min(1, Math.abs(steerInput));
          // Slight inward nudge if drifting past the asphalt edge at high speed.
          const edgeFrac = clamp((rb.dist - roadHalfW * 0.78) / 3.0, 0, 1);
          const edgeBias = -Math.sign(rb.signedLateral) * edgeFrac * 0.10;
          const desiredErr = clamp(headingErr + edgeBias, -0.45, 0.45);
          const assistYaw = clamp(desiredErr * 0.85, -0.28, 0.28) * assist * playerOverride;
          this.heading = wrapAngle(this.heading + assistYaw * dt);
        }
      }
    }
  }

  /**
   * In race mode, smoothly contain the car within the road + 3–6 m drivable verge so
   * climbing mountains is impossible while the car can always glide and steer back freely.
   */
  _applyRaceConstraint(dt = 1 / 120) {
    const rc = this.raceConstraint;
    if (!rc || typeof rc.getRoadBoundary !== 'function') return;

    const rb = rc.getRoadBoundary(this.x, this.z);
    const roadHalfW = rc.roadHalfWidth ?? 3.6;
    const maxLat = rc.maxRaceLateral ?? (roadHalfW + 5.5);

    if (Math.abs(rb.signedLateral) > maxLat) {
      const sign = Math.sign(rb.signedLateral);
      const pen = Math.abs(rb.signedLateral) - maxLat;
      const nx = -sign * rb.rx;
      const nz = -sign * rb.rz;
      this.x += nx * pen;
      this.z += nz * pen;
      const contactOffset = this.vF >= 0 ? 1.15 : -1.15;
      this._applyImpulse(nx, nz, 0.08, contactOffset);

      // Smoothly deflect the nose parallel to the verge so the car glides and never pins.
      if (typeof rb.tx === 'number' && typeof rb.tz === 'number') {
        const sinH = Math.sin(this.heading);
        const cosH = Math.cos(this.heading);
        const forwardAlongTrack = sinH * rb.tx + cosH * rb.tz;
        const targetHeading = forwardAlongTrack >= 0
          ? Math.atan2(rb.tx, rb.tz)
          : Math.atan2(-rb.tx, -rb.tz);
        const err = wrapAngle(targetHeading - this.heading);
        this.heading = wrapAngle(this.heading + clamp(err, -0.8, 0.8) * damp(4.5, dt));
      }
    }
  }

  _applyWorldBounds() {
    const b = this.bound;
    if (this.x > b) { this.x = b; this._applyImpulse(-1, 0, 0.3, 0); }
    else if (this.x < -b) { this.x = -b; this._applyImpulse(1, 0, 0.3, 0); }
    if (this.z > b) { this.z = b; this._applyImpulse(0, -1, 0.3, 0); }
    else if (this.z < -b) { this.z = -b; this._applyImpulse(0, 1, 0.3, 0); }
  }
}
