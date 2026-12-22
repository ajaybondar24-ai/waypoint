// Default Circuit: a flat checkered field with a ring road, an asphalt pad, cones, crates,
// buildings and trees. Props are InstancedMeshes (one draw call per kind) and register simple
// collision shapes for the physics.

import * as THREE from 'three';
import { mulberry32 } from './math.js';
import { disposeObject } from './dispose.js';

export const WORLD = {
  groundSize: 4000,
  bound: 1900, // invisible wall, far beyond the fog distance
  ringInner: 64,
  ringOuter: 80,
  padRadius: 40,
};

/** Build the circuit inside `scene` and return the map interface used by Game.js. */
export function createCircuitMap({ scene, preset }) {
  const rng = mulberry32(1337);
  const colliders = [];
  const dummy = new THREE.Object3D();

  const root = new THREE.Group();
  root.name = 'DefaultCircuit';
  scene.add(root);

  root.add(createGround());
  createRoad(root);

  const props = new THREE.Group();
  root.add(props);
  addCones(props, colliders, dummy);
  addCrates(props, colliders, dummy);
  const buildingBoxes = addBuildings(props, colliders, dummy, rng);
  addTrees(props, colliders, dummy, rng, buildingBoxes, preset.treeCount);

  const ringMid = (WORLD.ringInner + WORLD.ringOuter) / 2;
  return {
    colliders,
    bound: WORLD.bound,
    spawn: { x: ringMid, z: 0, heading: 0 }, // on the ring road, facing along it
    getGroundHeight: () => 0,
    update() {},
    dispose: () => disposeObject(root),
  };
}

// --- Ground ----------------------------------------------------------------

function createGroundTexture() {
  // 2x2 checker of two greens with a little noise. The pattern gives a strong sense of speed.
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  const noise = mulberry32(7);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const light = (x < size / 2) === (y < size / 2);
      const base = light ? [104, 150, 78] : [92, 136, 68];
      const n = (noise() - 0.5) * 12;
      const i = (y * size + x) * 4;
      image.data[i] = base[0] + n;
      image.data[i + 1] = base[1] + n;
      image.data[i + 2] = base[2] + n;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(WORLD.groundSize / 8, WORLD.groundSize / 8); // one 2x2 checker tile = 8 m
  texture.anisotropy = 4;
  return texture;
}

function createGround() {
  const geometry = new THREE.PlaneGeometry(WORLD.groundSize, WORLD.groundSize);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ map: createGroundTexture() }));
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

// --- Road ------------------------------------------------------------------

function flatMaterial(color, offset) {
  // polygonOffset pulls road paint towards the camera so it never z-fights with the surface below.
  return new THREE.MeshLambertMaterial({
    color,
    polygonOffset: true,
    polygonOffsetFactor: -offset,
    polygonOffsetUnits: -offset,
  });
}

function flatMesh(geometry, material, y) {
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function createRoad(parent) {
  const { ringInner, ringOuter, padRadius } = WORLD;
  const ringMid = (ringInner + ringOuter) / 2;

  parent.add(flatMesh(new THREE.RingGeometry(ringInner, ringOuter, 128), flatMaterial(0x3b3f45, 1), 0.02));
  parent.add(flatMesh(new THREE.CircleGeometry(padRadius, 64), flatMaterial(0x474c53, 1), 0.015));

  const paint = flatMaterial(0xe8e8e8, 2);
  parent.add(flatMesh(new THREE.RingGeometry(ringInner + 0.4, ringInner + 0.8, 128), paint, 0.03));
  parent.add(flatMesh(new THREE.RingGeometry(ringOuter - 0.8, ringOuter - 0.4, 128), paint, 0.03));
  parent.add(flatMesh(new THREE.RingGeometry(padRadius - 0.8, padRadius - 0.4, 64), paint, 0.03));

  // Dashed centre line: one InstancedMesh, 72 dashes.
  const dashCount = 72;
  const dashGeometry = new THREE.PlaneGeometry(0.5, 3);
  dashGeometry.rotateX(-Math.PI / 2); // lies flat, long side along Z
  const dashes = new THREE.InstancedMesh(dashGeometry, flatMaterial(0xf2c94c, 2), dashCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashCount; i++) {
    const angle = (i / dashCount) * Math.PI * 2;
    dummy.position.set(Math.cos(angle) * ringMid, 0.035, Math.sin(angle) * ringMid);
    dummy.rotation.set(0, -angle, 0); // rotate the dash so its long side follows the road tangent
    dummy.updateMatrix();
    dashes.setMatrixAt(i, dummy.matrix);
  }
  dashes.receiveShadow = true;
  dashes.matrixAutoUpdate = false;
  parent.add(dashes);
}

// --- Props -----------------------------------------------------------------

function finishInstanced(mesh, group, castShadow = true) {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  group.add(mesh);
}

/** A straight slalom of traffic cones across the asphalt pad. */
function addCones(group, colliders, dummy) {
  const geometry = new THREE.ConeGeometry(0.3, 0.8, 10);
  geometry.translate(0, 0.4, 0);
  const count = 13;
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial({ color: 0xff6a1f }), count);
  for (let i = 0; i < count; i++) {
    const x = -36 + i * 6;
    const z = 0;
    dummy.position.set(x, 0, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    colliders.push({ type: 'circle', x, z, r: 0.3 });
  }
  finishInstanced(mesh, group);
}

/** A few crates for a sense of scale next to the pad. */
function addCrates(group, colliders, dummy) {
  const crates = [
    { x: -12, z: -24, s: 1.6 }, { x: -10.2, z: -24, s: 1.6 }, { x: -11.1, z: -24, s: 1.2, y: 1.6 },
    { x: 14, z: 26, s: 2.0 }, { x: 14, z: 28.2, s: 2.0 }, { x: 20, z: -20, s: 1.6 },
  ];
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial({ color: 0xb98550 }), crates.length);
  crates.forEach((c, i) => {
    dummy.position.set(c.x, c.y ?? 0, c.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(c.s, c.s, c.s);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (!c.y) {
      const h = c.s / 2;
      colliders.push({ type: 'box', minX: c.x - h, maxX: c.x + h, minZ: c.z - h, maxZ: c.z + h });
    }
  });
  finishInstanced(mesh, group);
}

/** Box buildings scattered outside the ring road. Returns their footprints (for tree placement). */
function addBuildings(group, colliders, dummy, rng) {
  const palette = [0xc9c2b8, 0xa9b4c2, 0xd8cfc0, 0x9aa7a0, 0xbfa99a, 0x8f9bb0].map((c) => new THREE.Color(c));
  const target = 22;
  const boxes = [];
  const sizes = [];

  for (let attempt = 0; attempt < 600 && boxes.length < target; attempt++) {
    const angle = rng() * Math.PI * 2;
    const radius = 110 + rng() * 120;
    const w = 10 + rng() * 16;
    const d = 10 + rng() * 16;
    const h = 8 + rng() * 26;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const box = { minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2 };
    const clear = boxes.every((b) => box.minX - 6 > b.maxX || box.maxX + 6 < b.minX || box.minZ - 6 > b.maxZ || box.maxZ + 6 < b.minZ);
    if (!clear) continue;
    boxes.push(box);
    sizes.push({ x, z, w, d, h });
  }

  const geometry = new THREE.BoxGeometry(1, 1, 1);
  geometry.translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial({ color: 0xffffff }), sizes.length);
  sizes.forEach((s, i) => {
    dummy.position.set(s.x, 0, s.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(s.w, s.h, s.d);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, palette[i % palette.length]);
    colliders.push({ type: 'box', ...boxes[i] });
  });
  finishInstanced(mesh, group);
  return boxes;
}

/** Trees: trunk + crown instanced meshes, scattered between the pad/ring and far outside it. */
function addTrees(group, colliders, dummy, rng, buildingBoxes, count) {
  const placed = [];
  for (let attempt = 0; attempt < 800 && placed.length < count; attempt++) {
    const infield = rng() < 0.3;
    const radius = infield ? 48 + rng() * 10 : 90 + rng() * 230;
    const angle = rng() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const inBuilding = buildingBoxes.some((b) => x > b.minX - 3 && x < b.maxX + 3 && z > b.minZ - 3 && z < b.maxZ + 3);
    if (inBuilding) continue;
    placed.push({ x, z, s: 0.8 + rng() * 0.7 });
  }

  const trunkGeometry = new THREE.CylinderGeometry(0.25, 0.35, 2.2, 6);
  trunkGeometry.translate(0, 1.1, 0);
  const crownGeometry = new THREE.ConeGeometry(1.6, 4.5, 7);
  crownGeometry.translate(0, 2.2 + 2.25, 0);

  const trunks = new THREE.InstancedMesh(trunkGeometry, new THREE.MeshLambertMaterial({ color: 0x6b4a2f }), placed.length);
  const crowns = new THREE.InstancedMesh(crownGeometry, new THREE.MeshLambertMaterial({ color: 0x2f7d3a }), placed.length);

  placed.forEach((t, i) => {
    dummy.position.set(t.x, 0, t.z);
    dummy.rotation.set(0, i * 1.7, 0);
    dummy.scale.set(t.s, t.s, t.s);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    crowns.setMatrixAt(i, dummy.matrix);
    colliders.push({ type: 'circle', x: t.x, z: t.z, r: 0.4 * t.s });
  });
  finishInstanced(trunks, group);
  finishInstanced(crowns, group);
}