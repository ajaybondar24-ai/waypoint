// Every map the game can load. To add one: write a `create...Map(context)` function that returns
//   { colliders, bound, spawn, getGroundHeight(x, z), update(dt, elapsed, cameraPosition), dispose() }
// and add an entry below. The menu lists this array automatically.
//
// `context` is { scene, renderer, camera, isMobile, preset } (see Game.js).
import { createCircuitMap } from './World.js';
import { createMountainMap } from './MountainMap.js';

export const MAPS = [
  {
    id: 'mountain-1km',
    name: '1km Mountain World',
    detail: 'Winding mountain road on an island, open sea to the horizon',
    create: createMountainMap,
  },
  {
    id: 'default-circuit',
    name: 'Default Circuit',
    detail: 'Flat ring road, cones, crates and buildings',
    create: createCircuitMap,
  },
];

export function buildMap(mapId, context) {
  const entry = MAPS.find((map) => map.id === mapId);
  if (!entry) throw new Error(`Unknown map: ${mapId}`);
  return entry.create(context);
}
