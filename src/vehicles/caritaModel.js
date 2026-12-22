// /src/vehicles/caritaModel.js
// Self-contained procedural Three.js vehicle.
// Local axes: +Z = front, +X = left, +Y = up.
// The root group is positioned at the physics ground height.

import * as THREE from 'three';

// Wheel dimensions in metres.
const FRONT_WHEEL_RADIUS = 0.34;
const REAR_WHEEL_RADIUS = 0.355;
const FRONT_WHEEL_WIDTH = 0.25;
const REAR_WHEEL_WIDTH = 0.30;

const AXLE_FRONT = 1.35;
const AXLE_REAR = -1.35;
const TRACK_HALF = 0.92;

// Visual body movement.
const PITCH_PER_ACCEL = 0.005;
const ROLL_PER_ACCEL = 0.004;
const MAX_TILT = 0.12;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// Carita is constructed procedurally instead of loaded from a GLB.
export class CaritaModel {
  /**
   * @param {{
   *   textureDir?: string,
   *   scale?: number,
   *   yawOffset?: number,
   *   onLoaded?: () => void
   * }} [options]
   */
  constructor(options = {}) {
    this.textureDir = (options.textureDir ?? '/caritaModel').replace(/\/+$/, '');
    this.scale = options.scale ?? 1;
    this.yawOffset = options.yawOffset ?? 0;
    this.onLoaded = options.onLoaded ?? null;

    // Root group follows the physics pose.
    this.group = new THREE.Group();
    this.group.name = 'CaritaModel_Root';

    // Body tilts slightly while the wheels remain independently animated.
    this.body = new THREE.Group();
    this.body.name = 'Carita_Body';
    this.group.add(this.body);

    // Wheel animation references.
    this.frontPivots = [];
    this.spinners = [];
    this._wheels = [];

    // Track GPU resources for cleanup.
    this._geometries = new Set();
    this._materials = new Set();
    this._textures = new Set();

    this._lightingMode = 'day';

    // Build the vehicle before loading optional textures.
    this._buildMaterials();
    this._buildBody();
    this._buildWheels();

    this.group.scale.setScalar(this.scale);
    this.group.rotation.y = this.yawOffset;

    this._loadTexturesFromFolder();
  }

  // Register geometry for disposal.
  _trackGeo(geo) {
    this._geometries.add(geo);
    return geo;
  }

  // Register materials for disposal.
  _trackMat(mat) {
    this._materials.add(mat);
    return mat;
  }

  // Central material palette for the whole vehicle.
  _buildMaterials() {
    this.paintMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9e4f2,
        metalness: 0.65,
        roughness: 0.22,
      }),
    );

    this.secondaryPaintMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x161920,
        metalness: 0.55,
        roughness: 0.25,
      }),
    );

    this.carbonMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1b1e24,
        metalness: 0.35,
        roughness: 0.5,
      }),
    );

    this.chromeMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd8e0ea,
        metalness: 0.92,
        roughness: 0.14,
      }),
    );

    this.glassMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x121d29,
        metalness: 0.25,
        roughness: 0.08,
        transparent: true,
        opacity: 0.86,
      }),
    );

    this.headlightMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf4f8ff,
        emissive: 0xcbe2ff,
        emissiveIntensity: 1.5,
        roughness: 0.15,
      }),
    );

    this.tailMaterial = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8a1118,
        emissive: 0xb70909,
        emissiveIntensity: 1.4,
        roughness: 0.2,
      }),
    );

    this.tireMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x14161a,
        metalness: 0.05,
        roughness: 0.82,
      }),
    );

    this.rimMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xcfd6e0,
        metalness: 0.9,
        roughness: 0.18,
      }),
    );

    this.discMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6c7582,
        metalness: 0.85,
        roughness: 0.34,
      }),
    );

    this.caliperMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc8232c,
        metalness: 0.48,
        roughness: 0.28,
      }),
    );
  }

  // Helper for creating a named mesh and registering its geometry.
  _addMesh(
    parent,
    geo,
    mat,
    x,
    y,
    z,
    rx = 0,
    ry = 0,
    rz = 0,
    name = '',
  ) {
    const mesh = new THREE.Mesh(this._trackGeo(geo), mat);

    if (name) mesh.name = name;

    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);

    mesh.castShadow = true;
    mesh.receiveShadow = true;

    parent.add(mesh);

    return mesh;
  }

  // Build chassis, cabin, panels, lights, skirts and rear wing.
  _buildBody() {
    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.92, 0.48, 4.34),
      this.paintMat,
      0, 0.54, 0,
      0, 0, 0,
      'Sculpted_Body_Shell',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.76, 0.08, 4.18),
      this.carbonMat,
      0, 0.26, 0,
      0, 0, 0,
      'Underbody_FloorPan',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.84, 0.20, 1.46),
      this.paintMat,
      0, 0.72, 1.36,
      0.06, 0, 0,
      'Hood_Panel',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.10, 0.22, 1.25),
      this.secondaryPaintMat,
      0, 0.75, 1.44,
      0.06, 0, 0,
      'Hood_Accent',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.94, 0.16, 0.22),
      this.carbonMat,
      0, 0.32, 2.16,
      0, 0, 0,
      'Front_Lip',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.84, 0.22, 1.38),
      this.paintMat,
      0, 0.74, -1.42,
      -0.06, 0, 0,
      'Rear_Deck',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.06, 0.24, 1.26),
      this.secondaryPaintMat,
      0, 0.77, -1.44,
      -0.05, 0, 0,
      'Rear_Deck_Accent',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.94, 0.20, 0.24),
      this.carbonMat,
      0, 0.33, -2.16,
      0, 0, 0,
      'Rear_Diffuser',
    );

    // Cabin and roof.
    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.58, 0.40, 1.92),
      this.glassMat,
      0, 1.02, -0.14,
      0, 0, 0,
      'Cabin_Glass',
    );

    this._addMesh(
      this.body,
      new THREE.BoxGeometry(1.48, 0.07, 1.32),
      this.paintMat,
      0, 1.24, -0.22,
      0, 0, 0,
      'Roof_Canopy_Panel',
    );

    // Active rear wing: its angle and height can change with speed/braking.
    this.rearWing = new THREE.Group();
    this.rearWing.name = 'RearWing_Active';
    this.rearWing.position.set(0, 0.88, -1.96);

    this._addMesh(
      this.rearWing,
      new THREE.BoxGeometry(1.42, 0.05, 0.24),
      this.carbonMat,
      0, 0.06, 0,
      -0.08, 0, 0,
      'RearWing_Airfoil',
    );

    this.body.add(this.rearWing);

    // Side-specific details, mirrors and lights.
    for (const side of [-1, 1]) {
      const tag = side === 1 ? 'L' : 'R';

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.08, 0.10, 2.40),
        this.carbonMat,
        side * 0.96, 0.30, 0,
        0, 0, 0,
        `Side_Skirt_${tag}`,
      );

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.10, 0.28, 0.92),
        this.paintMat,
        side * 0.95, 0.56, AXLE_FRONT,
        0, 0, 0,
        `Fender_Front_${tag}`,
      );

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.12, 0.30, 0.96),
        this.paintMat,
        side * 0.95, 0.58, AXLE_REAR,
        0, 0, 0,
        `Fender_Rear_${tag}`,
      );

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.18, 0.08, 0.12),
        this.paintMat,
        side * 0.94, 0.80, 0.52,
        0, 0, 0,
        `Mirror_${tag}`,
      );

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.42, 0.11, 0.07),
        this.headlightMat,
        side * 0.66, 0.67, 2.16,
        0, 0, 0,
        `Headlight_${tag}`,
      );

      this._addMesh(
        this.body,
        new THREE.BoxGeometry(0.50, 0.12, 0.07),
        this.tailMaterial,
        side * 0.64, 0.74, -2.16,
        0, 0, 0,
        `Taillight_${tag}`,
      );

      this._addMesh(
        this.rearWing,
        new THREE.BoxGeometry(0.04, 0.14, 0.22),
        this.carbonMat,
        side * 0.70, 0.04, 0,
        0, 0, 0,
        `RearWing_Strut_${tag}`,
      );
    }
  }

  // Each wheel has an outer steering pivot and an inner spinning group.
  _createWheelAssembly(name, z, side, radius, width, steered) {
    const steerPivot = new THREE.Group();
    steerPivot.name = name;
    steerPivot.position.set(side * TRACK_HALF, radius, z);

    const rollGroup = new THREE.Group();
    rollGroup.name = `${name}_Rolling`;

    // Tyre.
    this._addMesh(
      rollGroup,
      new THREE.CylinderGeometry(radius, radius, width, 28),
      this.tireMat,
      0, 0, 0,
      0, 0, Math.PI / 2,
      `${name}_Tire`,
    );

    // Rim.
    this._addMesh(
      rollGroup,
      new THREE.CylinderGeometry(
        radius * 0.64,
        radius * 0.64,
        width + 0.015,
        18,
      ),
      this.rimMat,
      0, 0, 0,
      0, 0, Math.PI / 2,
      `${name}_Rim`,
    );

    // Six simple spokes around the wheel hub.
    const spokeCount = 6;

    for (let i = 0; i < spokeCount; i++) {
      const angle = (i * Math.PI) / spokeCount;

      this._addMesh(
        rollGroup,
        new THREE.BoxGeometry(
          width + 0.03,
          radius * 1.18,
          radius * 0.11,
        ),
        this.rimMat,
        0, 0, 0,
        angle, 0, 0,
        `${name}_Spoke_${i}`,
      );
    }

    // Hub and brake disc.
    this._addMesh(
      rollGroup,
      new THREE.CylinderGeometry(
        radius * 0.18,
        radius * 0.18,
        width + 0.04,
        14,
      ),
      this.caliperMat,
      0, 0, 0,
      0, 0, Math.PI / 2,
      `${name}_Hub`,
    );

    this._addMesh(
      rollGroup,
      new THREE.CylinderGeometry(
        radius * 0.48,
        radius * 0.48,
        width * 0.35,
        18,
      ),
      this.discMat,
      0, 0, 0,
      0, 0, Math.PI / 2,
      `${name}_BrakeDisc`,
    );

    // Brake caliper stays attached to the steering pivot, not the spinner.
    this._addMesh(
      steerPivot,
      new THREE.BoxGeometry(
        width * 0.55,
        radius * 0.34,
        radius * 0.42,
      ),
      this.caliperMat,
      0,
      0.04,
      steered ? -radius * 0.42 : radius * 0.42,
      0, 0, 0,
      `${name}_BrakeCaliper`,
    );

    steerPivot.add(rollGroup);
    this.group.add(steerPivot);

    if (steered) {
      this.frontPivots.push(steerPivot);
    }

    this.spinners.push(rollGroup);

    this._wheels.push({
      steerPivot,
      rollGroup,
      radius,
      spin: 0,
      steered,
    });
  }

  // Place the four wheels at their front/rear axle and left/right positions.
  _buildWheels() {
    this._createWheelAssembly(
      'Wheel_FL',
      AXLE_FRONT,
      1,
      FRONT_WHEEL_RADIUS,
      FRONT_WHEEL_WIDTH,
      true,
    );

    this._createWheelAssembly(
      'Wheel_FR',
      AXLE_FRONT,
      -1,
      FRONT_WHEEL_RADIUS,
      FRONT_WHEEL_WIDTH,
      true,
    );

    this._createWheelAssembly(
      'Wheel_RL',
      AXLE_REAR,
      1,
      REAR_WHEEL_RADIUS,
      REAR_WHEEL_WIDTH,
      false,
    );

    this._createWheelAssembly(
      'Wheel_RR',
      AXLE_REAR,
      -1,
      REAR_WHEEL_RADIUS,
      REAR_WHEEL_WIDTH,
      false,
    );
  }

  // Optional texture loading. Missing textures do not prevent the car from working.
  _loadTexturesFromFolder() {
    const loader = new THREE.TextureLoader();

    const candidates = [
      {
        file: 'carita.png',
        targetMat: this.paintMat,
        prop: 'map',
        srgb: true,
        tintWhite: true,
      },
      {
        file: 'paint.png',
        targetMat: this.paintMat,
        prop: 'map',
        srgb: true,
        tintWhite: true,
      },
      {
        file: 'roughness.png',
        targetMat: this.paintMat,
        prop: 'roughnessMap',
        srgb: false,
        tintWhite: false,
      },
      {
        file: 'normal.png',
        targetMat: this.paintMat,
        prop: 'normalMap',
        srgb: false,
        tintWhite: false,
      },
    ];

    let pending = candidates.length;
    let notified = false;

    // Notify the car menu once every requested texture has loaded or failed.
    const finishOne = () => {
      pending--;

      if (
        pending <= 0 &&
        !notified &&
        typeof this.onLoaded === 'function'
      ) {
        notified = true;
        this.onLoaded();
      }
    };

    for (const item of candidates) {
      const url = `${this.textureDir}/${item.file}`;

      loader.load(
        url,

        (texture) => {
          texture.colorSpace = item.srgb
            ? THREE.SRGBColorSpace
            : THREE.NoColorSpace;

          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          texture.needsUpdate = true;

          this._textures.add(texture);

          // Only the first successfully loaded paint texture is assigned.
          if (!item.targetMat[item.prop]) {
            item.targetMat[item.prop] = texture;

            if (item.tintWhite) {
              item.targetMat.color.setHex(0xffffff);
            }

            item.targetMat.needsUpdate = true;
          }

          finishOne();
        },

        undefined,

        () => {
          // A missing texture is optional, so continue instead of failing the car.
          finishOne();
        },
      );
    }
  }

  // Set the lighting environment used by the headlights.
  setLightingMode(mode = 'day') {
    this._lightingMode = mode;
  }

  // Update the vehicle's position, animation and light states.
  update(pose, physics, input, dt) {
    // Follow the height returned by VehiclePhysics on hilly terrain.
    this.group.position.set(
      pose.x,
      pose.y ?? 0,
      pose.z,
    );

    this.group.rotation.y = pose.heading + this.yawOffset;

    const lonAccel = physics?.lonAccel || 0;
    const latAccel = physics?.latAccel || 0;
    const steerAngle = physics?.steerAngle || 0;
    const vF = physics?.vF || 0;
    const speed = physics?.speed || Math.abs(vF);
    const slipDeg = physics?.slipAngleDeg || 0;

    // Visual body movement; the physics position remains unchanged.
    this.body.rotation.x = clamp(
      -lonAccel * PITCH_PER_ACCEL,
      -MAX_TILT,
      MAX_TILT,
    );

    this.body.rotation.z = clamp(
      latAccel * ROLL_PER_ACCEL,
      -MAX_TILT,
      MAX_TILT,
    );

    // Update each wheel's steering angle and rolling rotation.
    for (const wheel of this._wheels) {
      if (wheel.steered) {
        wheel.steerPivot.rotation.y = steerAngle;
      }

      wheel.spin =
        (wheel.spin + (vF * dt) / wheel.radius) %
        (Math.PI * 2);

      wheel.rollGroup.rotation.x = wheel.spin;
    }

    // Determine when brake/reverse lights should activate.
    const braking =
      ((input?.brake || 0) > 0 && vF > 0.5) ||
      Boolean(physics?.handbrakeOn || input?.handbrake);

    const reversing =
      vF < -0.2 ||
      physics?.gear === 'R';

    // Adjust rear-wing height and angle at speed or under braking.
    if (this.rearWing) {
      const aeroLift = clamp((speed - 14) / 36, 0, 1) * 0.08;

      this.rearWing.position.y =
        0.88 +
        aeroLift +
        (braking && speed > 10 ? 0.04 : 0);

      this.rearWing.rotation.x =
        braking && speed > 10
          ? -0.24
          : -aeroLift * 0.6;
    }

    // Brake and reverse lighting.
    this.tailMaterial.color.setHex(
      braking ? 0xff2a2a :
      reversing ? 0xff8844 :
      0x8a1118,
    );

    this.tailMaterial.emissive.setHex(
      braking ? 0xff1e28 :
      reversing ? 0xff6a2b :
      0xb70909,
    );

    this.tailMaterial.emissiveIntensity =
      braking ? 3.2 :
      reversing ? 2.4 :
      1.4;

    // Headlights become brighter in night and dusk lighting.
    const nightOrDusk =
      this._lightingMode === 'night' ||
      this._lightingMode === 'dusk';

    this.headlightMat.emissiveIntensity =
      nightOrDusk ? 2.6 : 1.5;

    // Only control roughness dynamically when no roughness map is assigned.
    if (!this.paintMat.roughnessMap) {
      this.paintMat.roughness = slipDeg > 12 ? 0.16 : 0.22;
    }
  }

  // Dispose GPU resources created by this procedural vehicle.
  dispose() {
    for (const geometry of this._geometries) {
      geometry.dispose();
    }

    for (const material of this._materials) {
      material.dispose();
    }

    for (const texture of this._textures) {
      texture.dispose();
    }

    this._geometries.clear();
    this._materials.clear();
    this._textures.clear();
  }
}