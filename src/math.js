// Small, dependency-free math helpers shared by physics, camera and world code.

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const lerp = (a, b, t) => a + (b - a) * t;

/** Wrap an angle in radians into the range (-PI, PI]. */
export function wrapAngle(angle) {
  let a = (angle + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

/** Interpolate between two angles along the shortest arc. */
export const lerpAngle = (a, b, t) => a + wrapAngle(b - a) * t;

/**
 * Frame-rate independent smoothing factor.
 * `current += (target - current) * damp(rate, dt)` behaves the same at 30, 60 or 144 FPS.
 */
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

/** Reduce |value| by `amount` without ever crossing zero (used for friction/brakes). */
export function approachZero(value, amount) {
  if (value > 0) return Math.max(0, value - amount);
  if (value < 0) return Math.min(0, value + amount);
  return 0;
}

/** Move `value` toward `target` by at most `maxDelta`. */
export function moveToward(value, target, maxDelta) {
  if (Math.abs(target - value) <= maxDelta) return target;
  return value + Math.sign(target - value) * maxDelta;
}

/** Small deterministic PRNG so the world layout is identical on every load. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
