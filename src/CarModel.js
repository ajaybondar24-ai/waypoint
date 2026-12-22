// Visual car: supports a loaded .glb model with a safe fallback car.
// Local axes: +Z = nose, +X = left side, +Y = up. Origin = ground level, centre of the car.
//
// What changed in this version (bug fixes):
//   * WHEELS NOW SPIN ON EVERY .glb. Before, wheels only spun if the model had nodes named
//     "Wheel_FL", "Wheel_FL_Rolling", etc. Models downloaded from Sketchfab (car.glb, car1.glb)
//     name their wheels differently ("WHEELS_11.001", ...), so nothing was found and nothing
//     turned. Now, if the exact names are missing, we look for any node with "wheel" in its
//     name, work out which corner each one is in, and build proper spin/steer pivots around
//     the middle of each wheel.
//   * THE CAR NOW SITS ON THE GROUND. Some models have their origin in the middle of the car,
//     so half the car (and the wheels) were below the road. After loading, the lowest point of
//     the wheels is moved to y = 0.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clamp } from './math.js';

const FRONT_WHEEL_RADIUS = 0.34;
const REAR_WHEEL_RADIUS = 0.355;
const FALLBACK_WHEEL_RADIUS = 0.34;
const FALLBACK_WHEEL_WIDTH = 0.26;
const AXLE_FRONT = 1.35;
const AXLE_REAR = -1.35;
const TRACK_HALF = 0.93;

const PITCH_PER_ACCEL = 0.005;
const ROLL_PER_ACCEL = 0.004;
const MAX_TILT = 0.12;

// Exact node names we look for first (used by carnotthis.glb and the code-built cars).
// "steerName" is the node that turns left/right, "rollName" is the node that spins.
const WHEEL_SPECS = [
  { steerName: 'Wheel_FL', rollName: 'Wheel_FL_Rolling', radius: FRONT_WHEEL_RADIUS, isFront: true },
  { steerName: 'Wheel_FR', rollName: 'Wheel_FR_Rolling', radius: FRONT_WHEEL_RADIUS, isFront: true },
  { steerName: 'Wheel_RL', rollName: 'Wheel_RL_Rolling', radius: REAR_WHEEL_RADIUS, isFront: false },
  { steerName: 'Wheel_RR', rollName: 'Wheel_RR_Rolling', radius: REAR_WHEEL_RADIUS, isFront: false },
];

// Fallback wheel search: any node whose name contains one of these words.
const WHEEL_NAME_PATTERN = /wheel|tyre|tire/i;
// A real car wheel has a radius between these sizes (metres). Anything else is not a wheel.
const MIN_WHEEL_RADIUS = 0.15;
const MAX_WHEEL_RADIUS = 0.8;

export class CarModel {
  constructor(options = {}) {
    this.glbUrl = options.glbUrl ?? './car.glb';
    this.glbScale = options.glbScale ?? 1;
    this.glbYawOffset = options.glbYawOffset ?? 0;
    this.onLoaded = options.onLoaded ?? null;
    this.onError = options.onError ?? null;
    this.enhance = options.enhance ?? null;

    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);

    this.frontPivots = [];
    this.spinners = [];
    this._glbWheels = [];
    this._spin = 0;
    this._glbRoot = null;
    this._glbTailMaterials = [];
    this._glbHeadMaterials = [];
    this._glbBodyMaterials = [];
    this._geometries = new Set();
    this._materials = new Set();
    this._textures = new Set();

    this._buildFallbackCar();

    if (this.glbUrl) {
      this._loadGlb(this.glbUrl);
    } else {
      this._activateFallback();
    }
  }

  _trackGeo(geo) {
    this._geometries.add(geo);
    return geo;
  }

  _trackMat(mat) {
    this._materials.add(mat);
    return mat;
  }

  _buildFallbackCar() {
    this._fallbackGroup = new THREE.Group();
    this._fallbackBody = new THREE.Group();
    this._fallbackGroup.add(this._fallbackBody);
    this.group.add(this._fallbackGroup);

    const paint = this._trackMat(new THREE.MeshLambertMaterial({ color: 0xd7263d }));
    const trim = this._trackMat(new THREE.MeshLambertMaterial({ color: 0x1b1d22 }));
    const glass = this._trackMat(new THREE.MeshLambertMaterial({ color: 0x1c2a36 }));
    this.fallbackHeadlightMat = this._trackMat(new THREE.MeshBasicMaterial({ color: 0xfff6d0 }));
    this.tailMaterial = this._trackMat(new THREE.MeshBasicMaterial({ color: 0x6e0f14 }));

    this._addBox(this._fallbackBody, paint, 1.9, 0.55, 4.3, 0, 0.555, 0);
    this._addBox(this._fallbackBody, glass, 1.64, 0.42, 2.2, 0, 1.07, -0.2);
    this._addBox(this._fallbackBody, paint, 1.56, 0.07, 1.6, 0, 1.315, -0.2);
    this._addBox(this._fallbackBody, trim, 1.92, 0.18, 0.15, 0, 0.33, 2.17);
    this._addBox(this._fallbackBody, trim, 1.92, 0.18, 0.15, 0, 0.33, -2.17);
    for (const side of [-1, 1]) {
      this._addBox(this._fallbackBody, this.fallbackHeadlightMat, 0.4, 0.16, 0.06, side * 0.65, 0.68, 2.16);
      this._addBox(this._fallbackBody, this.tailMaterial, 0.45, 0.14, 0.06, side * 0.66, 0.7, -2.16);
    }

    this._addWheel(AXLE_FRONT, 1, true);
    this._addWheel(AXLE_FRONT, -1, true);
    this._addWheel(AXLE_REAR, 1, false);
    this._addWheel(AXLE_REAR, -1, false);

    this._fallbackGroup.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this._activateFallback();
  }

  _activateFallback() {
    this._usingFallback = true;
    if (this._fallbackGroup) this._fallbackGroup.visible = true;
    if (this._glbRoot) this._glbRoot.visible = false;
  }

  _addBox(parent, material, w, h, d, x, y, z) {
    const geo = this._trackGeo(new THREE.BoxGeometry(w, h, d));
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  _addWheel(z, side, steered) {
    const tireMat = this._tireMat ?? (this._tireMat = this._trackMat(new THREE.MeshLambertMaterial({ color: 0x141414 })));
    const rimMat = this._rimMat ?? (this._rimMat = this._trackMat(new THREE.MeshLambertMaterial({ color: 0xb9bec7 })));
    const spokeMat = this._spokeMat ?? (this._spokeMat = this._trackMat(new THREE.MeshLambertMaterial({ color: 0x3a3d44 })));

    const tire = new THREE.Mesh(
      this._trackGeo(new THREE.CylinderGeometry(FALLBACK_WHEEL_RADIUS, FALLBACK_WHEEL_RADIUS, FALLBACK_WHEEL_WIDTH, 16)),
      tireMat,
    );
    tire.rotation.z = Math.PI / 2;

    const rim = new THREE.Mesh(
      this._trackGeo(new THREE.CylinderGeometry(FALLBACK_WHEEL_RADIUS * 0.6, FALLBACK_WHEEL_RADIUS * 0.6, FALLBACK_WHEEL_WIDTH + 0.02, 10)),
      rimMat,
    );
    rim.rotation.z = Math.PI / 2;

    const spoke = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(FALLBACK_WHEEL_WIDTH + 0.04, FALLBACK_WHEEL_RADIUS * 0.28, FALLBACK_WHEEL_RADIUS * 1.1)),
      spokeMat,
    );

    const spinner = new THREE.Group();
    spinner.add(tire, rim, spoke);
    const pivot = new THREE.Group();
    pivot.position.set(side * TRACK_HALF, FALLBACK_WHEEL_RADIUS, z);
    pivot.add(spinner);
    this._fallbackGroup.add(pivot);

    this.spinners.push(spinner);
    if (steered) this.frontPivots.push(pivot);
  }

  // ---------------------------------------------------------------------------------------
  // Finding and rigging the wheels of a loaded .glb
  // ---------------------------------------------------------------------------------------

  /**
   * Measures a node using the real positions of its vertices (not rough boxes).
   * Returns its centre and lowest point in the car's own space, and its size in metres.
   * Right after loading, the car sits at the origin untransformed, so this is exact.
   */
  _measure(node) {
    const box = new THREE.Box3().setFromObject(node, true); // true = exact, use real vertices
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    const lowest = box.min.clone();
    this.body.worldToLocal(centre);
    this.body.worldToLocal(lowest);
    return { centre, size, minY: lowest.y };
  }

  /** A wheel's radius is half of its tallest side. (Its width, along the axle, is thinner.) */
  _wheelRadius(size) {
    return Math.max(size.y, size.z) / 2;
  }

  /**
   * Way 1: look for the exact node names (Wheel_FL + Wheel_FL_Rolling, ...).
   * These nodes are already centred on the wheel, so we can rotate them where they are.
   */
  _findNamedWheels(root) {
    const found = [];
    for (const spec of WHEEL_SPECS) {
      const steerNode = root.getObjectByName(spec.steerName);
      const rollNode = root.getObjectByName(spec.rollName);
      if (!steerNode || !rollNode || steerNode === rollNode) continue;

      const m = this._measure(rollNode);
      let radius = this._wheelRadius(m.size);
      if (!(radius >= MIN_WHEEL_RADIUS && radius <= MAX_WHEEL_RADIUS)) radius = spec.radius;

      found.push({
        steerNode: spec.isFront ? steerNode : null,
        rollNode,
        isFront: spec.isFront,
        generic: false,
        centre: m.centre,
        minY: m.minY,
        radius,
      });
    }
    return found;
  }

  /**
   * Way 2 (for models like car.glb): any node with "wheel" / "tyre" / "tire" in its name.
   * We take the 4 lowest wheel-shaped ones, then decide front or rear from where they are.
   * Returns [] if it cannot find a sensible set of 4 wheels (two at the front, two at the back).
   */
  _findGenericWheels(root) {
    const candidates = [];
    root.traverse((node) => {
      if (node === root || !WHEEL_NAME_PATTERN.test(node.name || '')) return;
      // Keep only the top-most match, so "Wheel_FL" is used and not its child "Wheel_FL_Tire".
      for (const c of candidates) {
        let p = node.parent;
        while (p) {
          if (p === c) return;
          p = p.parent;
        }
      }
      candidates.push(node);
    });

    const wheels = [];
    for (const node of candidates) {
      const m = this._measure(node);
      const radius = this._wheelRadius(m.size);
      const thinnerThanTall = m.size.x < Math.max(m.size.y, m.size.z) * 1.2; // a wheel is a disc
      if (radius < MIN_WHEEL_RADIUS || radius > MAX_WHEEL_RADIUS || !thinnerThanTall) continue;
      wheels.push({ node, centre: m.centre, minY: m.minY, radius });
    }

    // If something else (a steering wheel, say) also matched, wheels are the lowest ones.
    wheels.sort((a, b) => a.centre.y - b.centre.y);
    const four = wheels.slice(0, 4);
    if (four.length !== 4) return [];

    // Front = the two with the larger Z (the nose points along +Z).
    const midZ = four.reduce((sum, w) => sum + w.centre.z, 0) / 4;
    const result = four.map((w) => ({
      steerNode: null, // filled in once the pivots exist
      rollNode: w.node,
      isFront: w.centre.z > midZ,
      generic: true,
      centre: w.centre,
      minY: w.minY,
      radius: w.radius,
    }));
    const frontCount = result.filter((w) => w.isFront).length;
    return frontCount === 2 ? result : [];
  }

  /**
   * Finds the four wheels, sits the car on the ground, and prepares everything that
   * update() needs to steer and spin them. Never throws: worst case the wheels stay still.
   */
  _bindGlbWheels(root) {
    this._glbWheels = [];
    this.frontPivots = [];
    this.spinners = [];

    // Make sure every matrix is current before we measure anything.
    this.group.updateMatrixWorld(true);

    // 1. Find the wheels: exact names first, then the generic search.
    let wheels = this._findNamedWheels(root);
    if (wheels.length < 4) {
      const generic = this._findGenericWheels(root);
      if (generic.length === 4) wheels = generic; // otherwise keep whatever the named search found
    }
    if (wheels.length < 4) {
      console.warn(`CarModel: found ${wheels.length} of 4 wheels in the model, so some wheels will not spin.`);
    }

    // 2. Ground the car: move the whole model so the bottom of the wheels touches y = 0.
    //    (With no wheels we use the lowest point of the whole model instead.)
    const lowest = wheels.length
      ? Math.min(...wheels.map((w) => w.minY))
      : this._measure(root).minY;
    if (Number.isFinite(lowest) && Math.abs(lowest) > 1e-3) {
      root.position.y -= lowest;
      for (const w of wheels) {
        w.centre.y -= lowest;
        w.minY -= lowest;
      }
      this.group.updateMatrixWorld(true);
    }

    // 3. Build what update() drives: for each wheel a "steer" node and a "roll" node.
    for (const w of wheels) {
      let steerNode = w.steerNode;
      let rollNode = w.rollNode;

      if (w.generic) {
        // The wheel's own pivot point is usually NOT at the wheel's centre (in car.glb it is
        // far away), so rotating the wheel node itself would swing it around in a big circle.
        // Instead we make two empty nodes exactly at the wheel's centre:
        //   steer (turns left/right)  ->  roll (spins)  ->  the wheel
        // and move the wheel into them. attach() keeps the wheel exactly where it was.
        const steer = new THREE.Group();
        steer.name = `${w.rollNode.name}_SteerPivot`;
        steer.position.copy(w.centre);
        const roll = new THREE.Group();
        roll.name = `${w.rollNode.name}_RollPivot`;
        steer.add(roll);
        this.body.add(steer);
        roll.attach(w.rollNode);

        steerNode = w.isFront ? steer : null;
        rollNode = roll;
      }

      this._glbWheels.push({ steerNode, rollNode, radius: w.radius, spin: 0 });
      if (steerNode) this.frontPivots.push(steerNode);
      this.spinners.push(rollNode);
    }
  }

  _loadGlb(url) {
    const loader = new GLTFLoader();
    loader.load(
      url,
      (gltf) => {
        const root = gltf.scene;
        root.scale.setScalar(this.glbScale);
        root.rotation.y = this.glbYawOffset;
        if (typeof this.enhance === 'function') this.enhance(root);

        this._glbTailMaterials = [];
        this._glbHeadMaterials = [];
        this._glbBodyMaterials = [];

        const seenMats = new Set();
        root.traverse((o) => {
          if (o.geometry) this._geometries.add(o.geometry);
          if (!o.isMesh) return;
          o.castShadow = true;
          o.receiveShadow = true;

          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            if (!m) continue;
            this._materials.add(m);
            for (const value of Object.values(m)) {
              if (value?.isTexture) this._textures.add(value);
            }
            if (seenMats.has(m)) continue;
            seenMats.add(m);

            const label = `${o.name || ''} ${m.name || ''}`;
            if (/taillight|tail|brake|stop/i.test(label)) {
              this._glbTailMaterials.push(m);
            } else if (/headlight|head_light|headlamp/i.test(label)) {
              this._glbHeadMaterials.push(m);
            } else if (/paint_primary|paint_secondary|body/i.test(m.name || '')) {
              this._glbBodyMaterials.push(m);
            }
          }
        });

        // The model must be inside the car group BEFORE we measure it and rig the wheels.
        this.body.add(root);
        this._glbRoot = root;
        this._usingFallback = false;

        try {
          this._bindGlbWheels(root);
        } catch (error) {
          // A rigging problem must never stop the car from loading: it just won't have spinning wheels.
          console.warn('CarModel: wheel setup failed, the car will load without spinning wheels.', error);
          this._glbWheels = [];
        }

        if (this._fallbackGroup) {
          this._fallbackGroup.visible = false;
        }

        if (typeof this.onLoaded === 'function') this.onLoaded();
      },
      undefined,
      (err) => {
        console.warn(`Could not load GLB model "${url}", keeping fallback car:`, err);
        this._activateFallback();
        if (typeof this.onError === 'function') this.onError(err);
      },
    );
  }

  setLightingMode(mode = 'day') {
    this._lightingMode = mode;
  }

  _updateLightingAndMaterials(physics, input) {
    const braking = (input.brake > 0 && physics.vF > 0.5) || physics.handbrakeOn;
    const reversing = physics.vF < -0.2 || physics.gear === 'R';
    const drifting = physics.slipAngleDeg > 12;
    const nightOrDusk = this._lightingMode === 'night' || this._lightingMode === 'dusk';

    if (this.tailMaterial) {
      this.tailMaterial.color.setHex(braking ? 0xff2a2a : reversing ? 0xff8844 : 0x6e0f14);
    }
    if (this.fallbackHeadlightMat) {
      this.fallbackHeadlightMat.color.setHex(nightOrDusk || physics.speed > 2 ? 0xffffff : 0xfff6d0);
    }

    for (const mat of this._glbTailMaterials) {
      if (mat.emissive) {
        mat.emissive.setHex(braking ? 0xff1e28 : reversing ? 0xff6a2b : 0xb70909);
      }
      if ('emissiveIntensity' in mat) {
        mat.emissiveIntensity = braking ? 3.2 : reversing ? 2.4 : 1.5;
      }
    }

    for (const mat of this._glbHeadMaterials) {
      if (mat.emissive) {
        mat.emissive.setHex(nightOrDusk ? 0xdbeaff : 0xb5d2ff);
      }
      if ('emissiveIntensity' in mat) {
        mat.emissiveIntensity = nightOrDusk ? 2.6 : 1.4;
      }
    }

    for (const mat of this._glbBodyMaterials) {
      if ('roughness' in mat) {
        mat.roughness = drifting ? 0.16 : 0.2;
      }
    }
  }

  update(pose, physics, input, dt) {
    // pose.y is the ground height. (GroundAlign.js also tilts the car to the slope afterwards.)
    this.group.position.set(pose.x, pose.y ?? 0, pose.z);
    this.group.rotation.y = pose.heading;

    this.body.rotation.x = clamp(-physics.lonAccel * PITCH_PER_ACCEL, -MAX_TILT, MAX_TILT);
    this.body.rotation.z = clamp(physics.latAccel * ROLL_PER_ACCEL, -MAX_TILT, MAX_TILT);

    if (!this._usingFallback && this._glbWheels.length > 0) {
      for (const w of this._glbWheels) {
        // Steering: front wheels turn about the vertical axis.
        if (w.steerNode) w.steerNode.rotation.y = physics.steerAngle;
        // Rolling: distance travelled / radius = angle turned. Spin about the axle (X axis).
        if (w.rollNode) {
          w.spin = (w.spin + (physics.vF * dt) / w.radius) % (Math.PI * 2);
          w.rollNode.rotation.x = w.spin;
        }
      }
    } else {
      for (const pivot of this.frontPivots) pivot.rotation.y = physics.steerAngle;
      this._spin = (this._spin + (physics.vF * dt) / FALLBACK_WHEEL_RADIUS) % (Math.PI * 2);
      for (const spinner of this.spinners) spinner.rotation.x = this._spin;
    }

    this._updateLightingAndMaterials(physics, input);
  }

  dispose() {
    for (const geo of this._geometries) geo.dispose();
    for (const mat of this._materials) mat.dispose();
    for (const tex of this._textures) {
      tex.dispose();
      tex.source?.data?.close?.(); // frees the decoded ImageBitmap
    }
    this._geometries.clear();
    this._materials.clear();
    this._textures.clear();
  }
}