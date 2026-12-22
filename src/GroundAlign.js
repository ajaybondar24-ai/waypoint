// GroundAlign.js - puts the visible car ON the ground and tilts it to match the slope.
//
// Why this file exists:
//   The physics knows the ground height (pose.y), but the car models used to place themselves
//   at height 0. On the flat default map that is fine. On the hilly maps (Highland Loop,
//   Alpine Ridge) the ground is often 10-50 metres above 0, so the car was buried underground
//   and could not be seen.
//
// This runs once per frame, AFTER carModel.update(), and works for every kind of car
// (.glb models and the code-built ones like Carita), so no car file needs to know about hills.
//
// What it does:
//   1. Moves the car up to the ground height under it.
//   2. Reads the ground height under the front, back, left and right of the car and tilts the
//      car (pitch and roll) so all four wheels follow the slope. The tilt is smoothed so the
//      car does not twitch over small bumps.
//
// It assumes the car's nose points along +Z in its own model space, which is how all of the
// cars in this project are built (their yawOffset is 0).

import { clamp, damp } from './math.js';

const HALF_WHEELBASE = 1.35; // metres from the car's centre to the front / rear wheels
const HALF_TRACK = 0.93; // metres from the car's centre to the left / right wheels
const TILT_RATE = 14; // 1/s, how quickly the tilt follows the ground (higher = stiffer)
const MAX_TILT = 0.6; // radians (~34 degrees), safety limit

export class GroundAlign {
  constructor() {
    this.pitch = 0; // nose up (+) / nose down (-), radians
    this.roll = 0; // left side up (+) / down (-), radians
    this._ready = false;
  }

  /** Forget the smoothed tilt, so the next apply() snaps straight to the ground's slope. */
  reset() {
    this._ready = false;
  }

  /**
   * @param {THREE.Object3D} group  the car's root group (carModel.group)
   * @param {{x:number,y:number,z:number,heading:number}} pose  where the car is
   * @param {(x:number, z:number) => number} getGroundHeight  the map's ground height function
   * @param {number} dt  seconds since last frame (0 = snap)
   */
  apply(group, pose, getGroundHeight, dt = 0) {
    // 1. Height: stand on the ground.
    group.position.y = pose.y ?? 0;

    // 2. Slope: sample the ground ahead/behind and left/right of the car.
    //    forward = (sin h, cos h) and left = (cos h, -sin h) in (x, z), matching the physics.
    const sinH = Math.sin(pose.heading);
    const cosH = Math.cos(pose.heading);
    const fx = sinH * HALF_WHEELBASE;
    const fz = cosH * HALF_WHEELBASE;
    const lx = cosH * HALF_TRACK;
    const lz = -sinH * HALF_TRACK;

    const front = getGroundHeight(pose.x + fx, pose.z + fz);
    const back = getGroundHeight(pose.x - fx, pose.z - fz);
    const left = getGroundHeight(pose.x + lx, pose.z + lz);
    const right = getGroundHeight(pose.x - lx, pose.z - lz);

    const targetPitch = clamp(Math.atan2(front - back, HALF_WHEELBASE * 2), -MAX_TILT, MAX_TILT);
    const targetRoll = clamp(Math.atan2(left - right, HALF_TRACK * 2), -MAX_TILT, MAX_TILT);

    if (!this._ready || dt <= 0) {
      this.pitch = targetPitch;
      this.roll = targetRoll;
      this._ready = true;
    } else {
      const k = damp(TILT_RATE, dt);
      this.pitch += (targetPitch - this.pitch) * k;
      this.roll += (targetRoll - this.roll) * k;
    }

    // Order 'YXZ' = first turn to the heading, then pitch, then roll. The car model only ever
    // sets rotation.y (the heading), so the pitch and roll we set here are kept.
    // Rotating about X by a positive angle lowers the nose, so uphill needs a NEGATIVE value.
    group.rotation.order = 'YXZ';
    group.rotation.x = -this.pitch;
    group.rotation.z = this.roll;
  }
}