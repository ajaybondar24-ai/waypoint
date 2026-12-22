import { CAR_CONFIG } from './config.js';
// GLB car: put the file in public/ and give the entry a url.
// JS car: put the file in src/vehicles/, import it, and give the entry a Model.
import { CaritaModel } from './vehicles/caritaModel.js';

export const CARS = [
  {
    id: 'carnotthis',
    name: 'Bugatti Veyron 16.4',
    url: './carnotthis.glb',
    scale: 1,
    yawOffset: 0,
    thumbnail: null,
    specs: {
      maxSpeed: CAR_CONFIG.maxSpeed,          // 50 m/s (180 km/h)
      engineAccel: CAR_CONFIG.engineAccel,    // 9.0 m/s²
      lateralGrip: CAR_CONFIG.lateralGrip,    // 22 m/s²
      brakeDecel: CAR_CONFIG.brakeDecel,      // 22 m/s²
    },
  },
  {
    id: 'carita',
    name: 'Carita',
    Model: CaritaModel,
    scale: 1,
    yawOffset: 0,
    thumbnail: null,
    // Mid-range / everyday car: lower top speed and gentler acceleration & grip.
    specs: {
      maxSpeed: 36,       // ~130 km/h
      engineAccel: 5.2,   // m/s²
      lateralGrip: 17.5,  // m/s²
      brakeDecel: 18.0,   // m/s²
    },
  },
];