// Central tuning file. Everything a designer might want to tweak lives here.
// Units: metres, seconds, radians (unless a name says otherwise).

/** Physics runs at a fixed rate; rendering interpolates between steps. */
export const FIXED_STEP = 1 / 120;
/** Safety cap so a slow frame cannot trigger a "spiral of death" of catch-up steps. */
export const MAX_STEPS_PER_FRAME = 6;

export const CAR_CONFIG = {
  wheelbase: 2.7,

  // --- Longitudinal ---------------------------------------------------------
  maxSpeed: 50, // m/s (180 km/h). Soft cap: drag makes the real top speed slightly lower.
  maxReverseSpeed: 12, // m/s (~43 km/h)
  engineAccel: 9.0, // m/s^2 at standstill; tapers off towards maxSpeed
  reverseAccel: 5.0, // m/s^2
  brakeDecel: 22.0, // m/s^2 (~2.2 g, arcade-grippy brakes)
  handbrakeDecel: 10.0, // m/s^2, weaker than the foot brake
  handbrakeDriveCut: 0.3, // engine power multiplier while handbrake is held
  coastDecel: 1.2, // engine braking when no pedal is pressed
  rollingResistance: 0.3, // m/s^2 constant
  aeroDrag: 0.0004, // a = k * v^2

  // --- Steering -------------------------------------------------------------
  maxSteerAngle: 0.56, // rad (~32 deg) full lock at low speed
  minSteerAngle: 0.02, // rad, never lock out steering completely at top speed
  steerGripFactor: 1.15, // >1 lets the car slightly exceed the grip limit (mild understeer)
  steerRate: 2.6, // rad/s the wheels turn towards the input
  steerReturnRate: 2.8, // rad/s self-centering when the input is released
  yawResponse: 9, // 1/s, how quickly the body's rotation catches up (rotational inertia)

  // --- Tyre grip ------------------------------------------------------------
  lateralGrip: 22, // m/s^2 maximum sideways acceleration the tyres can produce
  gripRate: 8, // 1/s, how quickly sideways slip is removed (tyre stiffness)
  handbrakeGripScale: 0.3, // rear grip multiplier while handbrake is held
  handbrakeYawBoost: 1.35, // extra rotation while the rear is unlocked

  // --- Collisions (car approximated by three circles along its length) ------
  collisionRadius: 0.95,
  collisionOffsets: [1.25, 0, -1.25],
  restitution: 0.2,
  collisionFriction: 0.15,
  collisionSpin: 0.06,
};

export const CAMERA_CONFIG = {
  distance: 7.2, // metres behind the car
  height: 3.0, // metres above the ground
  lookAhead: 3.0, // aim slightly in front of the car
  lookHeight: 1.0,
  yawFollowRate: 4.5, // 1/s, how fast the camera swings round behind the car
  distanceRate: 3.0, // 1/s smoothing of speed-based pull-back
  speedPullback: 0.06, // extra metres of distance per m/s
  baseFov: 62,
  speedFovBoost: 14, // (old value) extra degrees at top speed. the permanent camera profile controls this.
  fovRate: 2.0,
  portraitFovBoost: 12, // widen the view on tall phone screens
  orbitSensitivity: 0.005, // rad per pixel
  orbitPitchMin: -0.15,
  orbitPitchMax: 0.9,
  orbitReturnDelay: 1.2, // seconds before the free-look offset eases back
  orbitReturnRate: 2.5,
  zoomMin: 0.6,
  zoomMax: 2.2,
  minHeight: 0.6,

  // Safety limits for the widening "fisheye" field of view (used by the dynamic camera profile).
  // A very wide screen (like a 20:9 phone in landscape) would look absurd at 100+ degrees
  // of VERTICAL fov, so we also cap the HORIZONTAL fov. The smaller of the two limits wins.
  maxVerticalFov: 105, // degrees
  maxHorizontalFov: 125, // degrees
};

// Picked automatically (phones: medium, desktop: high) or forced with ?q=low|medium|high.
// shadowExtent is the width in metres of the area around the car that gets sharp shadows.
export const QUALITY = {
  low: { shadowExtent: 38, treeCount: 30 },
  medium: { shadowExtent: 38, treeCount: 55 },
  high: { shadowExtent: 52, treeCount: 70 },
};

// Maximum strength of each screen effect (reached when a mode's fx strength is 1).
// Used by src/SpeedFxPass.js. Lower a number if an effect feels too strong.
export const SPEED_FX = {
  distortion: 0.12, // fisheye-style bend: the middle of the screen zooms, the edges squeeze
  blur: 0.05, // radial blur at the screen edges (motion blur / streaking environment)
  lines: 0.3, // brightness of the thin speed lines near the edges
  vignette: 0.22, // darkening of the screen corners
};

// The one camera behaviour the game uses: how quickly the camera follows, pulls back, widens its
// field of view and shakes. `fx` controls how quickly the screen effects (SPEED_FX) fade in.
export const CAMERA_PROFILE = {
  camera: {
    yawFollowRate: 6.5, yawErrorBoost: 1.0, distanceRate: 4.0, verticalRate: 9.0,
    speedSmoothing: 4.0, driftRate: 6.0, driftSwing: 1.25, impactShake: 1.0, speedShake: 0.03,
    bank: 0.025, pullback: 1.0, distanceScale: 0.92, heightScale: 0.86,
    lookAheadScale: 1.2, lookAheadSpeed: 5,
    fovBoost: 34, fovStart: 0.2, fovCurve: 1.35, fovRate: 3.2, fovMaxRate: 40,
  },
  fx: { start: 0.3, max: 1.0, rate: 2.5 },
};
