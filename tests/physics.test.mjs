// Headless tests for the vehicle physics. Run with:  npm test   (or: node tests/physics.test.mjs)
// No browser and no three.js needed: VehiclePhysics is pure JavaScript.

import assert from 'node:assert/strict';
import { VehiclePhysics } from '../src/VehiclePhysics.js';
import { CAR_CONFIG, FIXED_STEP } from '../src/config.js';

const NONE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const input = (patch) => ({ ...NONE, ...patch });

function makeCar(world = {}) {
  return new VehiclePhysics(CAR_CONFIG, world);
}

/** Run `seconds` of simulation with a constant input (or an input function of time). */
function run(car, seconds, inp, dt = FIXED_STEP) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    car.step(dt, typeof inp === 'function' ? inp(i * dt) : inp);
  }
}

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

console.log('Vehicle physics tests');

test('accelerates forward (+Z) from rest, no sideways drift', () => {
  const car = makeCar();
  run(car, 1, input({ throttle: 1 }));
  const v1 = car.vF;
  run(car, 3, input({ throttle: 1 }));
  assert.ok(v1 > 5, `speed after 1s should exceed 5 m/s, got ${v1.toFixed(2)}`);
  assert.ok(car.vF > v1, 'keeps accelerating');
  assert.ok(car.z > 20, `moved forward along +Z, z=${car.z.toFixed(1)}`);
  assert.ok(Math.abs(car.x) < 1e-6, 'driving straight stays straight');
  assert.equal(car.gear, 'D');
  // 0-100 km/h should be arcade-quick but not instant.
  const c2 = makeCar();
  let t = 0;
  while (c2.speedKmh < 100 && t < 20) { c2.step(FIXED_STEP, input({ throttle: 1 })); t += FIXED_STEP; }
  assert.ok(t > 2.5 && t < 6, `0-100 km/h took ${t.toFixed(2)}s`);
});

test('reaches a top speed close to maxSpeed and never exceeds it', () => {
  const car = makeCar();
  let peak = 0;
  for (let i = 0; i < 60 / FIXED_STEP; i++) {
    car.step(FIXED_STEP, input({ throttle: 1 }));
    peak = Math.max(peak, car.vF);
  }
  assert.ok(peak <= CAR_CONFIG.maxSpeed + 1e-9, `peak ${peak}`);
  assert.ok(peak > CAR_CONFIG.maxSpeed * 0.9, `top speed ${(peak * 3.6).toFixed(0)} km/h is too low`);
});

test('has momentum: coasting slows down gradually, not instantly', () => {
  const car = makeCar();
  car.vF = 30;
  run(car, 1, NONE);
  assert.ok(car.vF < 30, 'drag/engine braking slows the car');
  assert.ok(car.vF > 26, `lost too much speed in 1s: ${car.vF.toFixed(2)}`);
  run(car, 60, NONE);
  assert.equal(car.vF, 0, 'eventually comes to rest');
  assert.equal(car.gear, 'N');
});

test('brakes to a stop in a sensible distance without going backwards', () => {
  const car = makeCar();
  car.vF = 30;
  const z0 = car.z;
  let minV = Infinity;
  for (let i = 0; i < 4 / FIXED_STEP; i++) {
    car.step(FIXED_STEP, input({ brake: 1, throttle: 0 }));
    // Only look before the reverse gear kicks in: until first stop.
    if (car.vF <= 0.3) break;
    minV = Math.min(minV, car.vF);
  }
  const dist = car.z - z0;
  assert.ok(dist > 15 && dist < 30, `stopping distance from 108 km/h: ${dist.toFixed(1)} m`);
});

test('holding brake after stopping engages reverse (gear R) up to maxReverseSpeed', () => {
  const car = makeCar();
  run(car, 3, input({ brake: 1 }));
  assert.ok(car.vF < -3, `should be reversing, vF=${car.vF.toFixed(2)}`);
  assert.ok(car.z < 0, 'moved backwards along -Z');
  assert.equal(car.gear, 'R');
  run(car, 10, input({ brake: 1 }));
  assert.ok(car.vF >= -CAR_CONFIG.maxReverseSpeed - 1e-9, 'reverse speed capped');
  assert.ok(car.vF < -CAR_CONFIG.maxReverseSpeed * 0.85, `reverse top speed ${car.vF.toFixed(2)}`);
});

test('throttle while rolling backwards brakes first, then drives forward', () => {
  const car = makeCar();
  car.vF = -8;
  run(car, 0.2, input({ throttle: 1 }));
  assert.ok(car.vF > -8 + 3, 'strong deceleration of the reverse motion');
  run(car, 3, input({ throttle: 1 }));
  assert.ok(car.vF > 5, 'then accelerates forward');
});

test('steers left and right with gradual (not instant) rotation', () => {
  const left = makeCar();
  left.vF = 15;
  run(left, 0.05, input({ steer: 1 }));
  assert.ok(left.heading > 0, 'left input increases heading');
  assert.ok(left.heading < 0.02, `rotation must build up gradually: ${left.heading}`);
  run(left, 1.5, input({ steer: 1 }));
  assert.ok(left.heading > 0.5, `after 1.5 s heading=${left.heading.toFixed(2)}`);
  assert.ok(left.x > 0, 'car moved to the left (+X)');

  const right = makeCar();
  right.vF = 15;
  run(right, 1.55, input({ steer: -1 })); // same duration as the left car above (0.05 + 1.5 s)
  assert.ok(right.heading < -0.5, 'right input decreases heading');
  assert.ok(right.x < 0, 'car moved to the right (-X)');
  assert.ok(Math.abs(left.heading + right.heading) < 1e-9, 'left/right are symmetric');
});

test('steering is less sensitive at speed than at low speed', () => {
  const slow = makeCar();
  slow.vF = 5;
  run(slow, 1, input({ steer: 1 }));
  const fast = makeCar();
  fast.vF = 40;
  run(fast, 1, input({ steer: 1 }));
  assert.ok(slow.steerAngle > fast.steerAngle * 3, `steer angle slow=${slow.steerAngle.toFixed(3)} fast=${fast.steerAngle.toFixed(3)}`);
  assert.ok(Math.abs(fast.steerAngle) >= CAR_CONFIG.minSteerAngle - 1e-9, 'never fully locked out');
});

test('steering wheel returns to centre gradually when released', () => {
  const car = makeCar();
  car.vF = 15;
  run(car, 1, input({ steer: 1 }));
  const peak = car.steerAngle;
  assert.ok(peak > 0.1);
  run(car, 0.05, NONE);
  assert.ok(car.steerAngle > 0 && car.steerAngle < peak, 'starts returning but not instantly');
  run(car, 1.5, NONE);
  assert.ok(Math.abs(car.steerAngle) < 1e-9, 'fully centred afterwards');
});

test('cannot rotate while standing still', () => {
  const car = makeCar();
  run(car, 2, input({ steer: 1 }));
  assert.equal(car.heading, 0);
  assert.equal(car.x, 0);
  assert.equal(car.z, 0);
});

test('reversing with steering swings the nose the opposite way', () => {
  const car = makeCar();
  car.vF = -4;
  run(car, 1, input({ steer: 1, brake: 1 }));
  assert.ok(car.heading < 0, `heading=${car.heading}`);
});

test('inertia: car keeps travelling when steering at speed (slip builds, then grips)', () => {
  const car = makeCar();
  car.vF = 25;
  let maxSlip = 0;
  for (let i = 0; i < 1 / FIXED_STEP; i++) {
    car.step(FIXED_STEP, input({ steer: 1 }));
    maxSlip = Math.max(maxSlip, Math.abs(car.vL));
  }
  assert.ok(maxSlip > 0.3, `there should be some sideways slip while cornering, got ${maxSlip.toFixed(2)}`);
  assert.ok(car.speed > 20, 'speed is largely preserved through the corner');
});

test('handbrake: slows the car, but less than the foot brake, and unlocks the rear (drift)', () => {
  const coast = makeCar(); coast.vF = 25; run(coast, 1, NONE);
  const hand = makeCar(); hand.vF = 25; run(hand, 1, input({ handbrake: true }));
  const foot = makeCar(); foot.vF = 25; run(foot, 1, input({ brake: 1 }));
  assert.ok(hand.vF < coast.vF - 5, 'handbrake slows more than coasting');
  assert.ok(hand.vF > foot.vF + 4, 'but less than the full brake');

  const grip = makeCar(); grip.vF = 25;
  const drift = makeCar(); drift.vF = 25;
  let gripSlip = 0; let driftSlip = 0;
  for (let i = 0; i < 1 / FIXED_STEP; i++) {
    grip.step(FIXED_STEP, input({ steer: 1 }));
    drift.step(FIXED_STEP, input({ steer: 1, handbrake: true }));
    gripSlip = Math.max(gripSlip, grip.slipAngleDeg);
    driftSlip = Math.max(driftSlip, drift.slipAngleDeg);
  }
  assert.ok(driftSlip > gripSlip * 1.8, `slip angle with handbrake ${driftSlip.toFixed(1)} deg vs ${gripSlip.toFixed(1)} deg`);
  assert.ok(driftSlip > 10, `handbrake turn should visibly drift (${driftSlip.toFixed(1)} deg)`);
});

test('handbrake holds a stationary car even with the throttle down', () => {
  const car = makeCar();
  run(car, 2, input({ throttle: 1, handbrake: true }));
  assert.ok(car.speed < 0.5, `speed ${car.speed.toFixed(2)}`);
});

test('collision with a wall stops the car and keeps it outside the obstacle', () => {
  const wall = { type: 'box', minX: -10, maxX: 10, minZ: 40, maxZ: 42 };
  const car = makeCar({ colliders: [wall] });
  let maxImpact = 0;
  for (let i = 0; i < 6 / FIXED_STEP; i++) {
    car.step(FIXED_STEP, input({ throttle: 1 }));
    maxImpact = Math.max(maxImpact, car.impact);
  }
  assert.ok(maxImpact > 5, `should register an impact, got ${maxImpact.toFixed(1)}`);
  assert.ok(car.z + 1.25 + CAR_CONFIG.collisionRadius <= wall.minZ + 0.05, `penetrated wall: z=${car.z.toFixed(2)}`);
  assert.ok(car.vF < 3, 'does not keep driving through the wall');
});

test('circle obstacles (trees/cones) deflect and block the car', () => {
  const tree = { type: 'circle', x: 0, z: 30, r: 0.5 };
  const car = makeCar({ colliders: [tree] });
  run(car, 6, input({ throttle: 1 }));
  const gap = Math.hypot(car.x - tree.x, car.z + 1.25 - tree.z);
  assert.ok(gap >= tree.r + CAR_CONFIG.collisionRadius - 0.05, `overlap with tree, gap=${gap.toFixed(2)}`);
});

test('world boundary keeps the car inside the playable area', () => {
  const car = makeCar({ bound: 50 });
  run(car, 8, input({ throttle: 1 }));
  assert.ok(car.z <= 50 + 1e-9, `z=${car.z}`);
});

test('reset restores the spawn pose and removes all motion', () => {
  const spawn = { x: 72, z: 0, heading: 0 };
  const car = makeCar({ spawn });
  run(car, 3, input({ throttle: 1, steer: 1 }));
  assert.ok(car.speed > 5);
  car.reset();
  assert.equal(car.x, 72);
  assert.equal(car.z, 0);
  assert.equal(car.heading, 0);
  assert.equal(car.speed, 0);
  assert.equal(car.steerAngle, 0);
  assert.equal(car.yawRate, 0);
  assert.equal(car.gear, 'N');
  const out = {};
  car.getRenderState(0.5, out);
  assert.equal(out.x, 72, 'no interpolation glitch across the teleport');
  run(car, 1, input({ throttle: 1 }));
  assert.ok(car.vF > 5, 'drives normally after reset');
});

test('frame-rate independence: 60 Hz and 240 Hz steps agree', () => {
  const script = (t) => input({ throttle: t < 4 ? 1 : 0, steer: t > 1.5 && t < 3 ? 1 : 0, brake: t > 5 ? 1 : 0 });
  const a = makeCar(); run(a, 7, script, 1 / 60);
  const b = makeCar(); run(b, 7, script, 1 / 240);
  assert.ok(Math.abs(a.vF - b.vF) < 0.6, `speed ${a.vF.toFixed(2)} vs ${b.vF.toFixed(2)}`);
  assert.ok(Math.abs(a.x - b.x) < 3 && Math.abs(a.z - b.z) < 3, `pos (${a.x.toFixed(1)},${a.z.toFixed(1)}) vs (${b.x.toFixed(1)},${b.z.toFixed(1)})`);
  assert.ok(Math.abs(a.heading - b.heading) < 0.08, `heading ${a.heading.toFixed(3)} vs ${b.heading.toFixed(3)}`);
});

test('render interpolation: pose moves smoothly between physics steps', () => {
  const car = makeCar();
  car.vF = 20;
  car.step(FIXED_STEP, input({ throttle: 1 }));
  const start = {}; const mid = {}; const end = {};
  car.getRenderState(0, start); car.getRenderState(0.5, mid); car.getRenderState(1, end);
  assert.ok(start.z < mid.z && mid.z < end.z);
  assert.ok(Math.abs(end.z - car.z) < 1e-12);
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
