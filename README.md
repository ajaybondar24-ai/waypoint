# WAYPOINT

Waypoint is a browser-based 3D driving game built with Three.js and custom vehicle physics.
No frameworks, one runtime dependency (`three`).

## Run

```bash
npm install
npm run dev        # http://localhost:5173  (also reachable from a phone on the same Wi-Fi)
npm run build      # static build in dist/ (relative paths, works from any sub-folder)
npm test           # headless physics tests (no browser needed)
```

Quality is picked automatically (phones: `medium`, desktop: `high`). Override with
`?q=low`, `?q=medium` or `?q=high` (shadow area and tree count).

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Accelerate | W / Arrow Up | Slider HUD gas pedal |
| Brake, then reverse | S / Arrow Down | Slider HUD brake pedal |
| Steer | A D / Arrow Left Right | Slider HUD steering rack |
| Handbrake | Space | Slider HUD handbrake |
| Reset car | R | Slider HUD reset |
| Look around / zoom | drag / mouse wheel | drag on the scene |

## Structure

| File | Responsibility |
| --- | --- |
| `main.js` | Entry point |
| `src/Game.js` | Game loop (fixed physics step + interpolated rendering), wires modules together |
| `src/VehiclePhysics.js` | Pure-JS vehicle model, no DOM or three.js (unit-tested) |
| `src/InputManager.js` | Keyboard, Slider HUD input, drag/wheel, stuck-key protection |
| `src/ChaseCamera.js` | Smooth third-person camera, free-look, speed FOV |
| `src/maps.js` | List of maps (Mountain World, Rolling Hills, Default Circuit) and how to add one |
| `src/MountainMap.js`, `src/HillsMap.js`, `src/World.js` | The three map generators |
| `src/CarModel.js`, `src/cars.js` | Car visuals and the car list |
| `src/Hud.js`, `src/slider-hud.*` | Integrated Slider HUD (the minimap area is an empty frame for now) |
| `src/WaypointMenu.js`, `src/waypoint-menu.css` | Menu pages in the HUD style, with gear / rack / clamp animations |
| `src/config.js` | **All tuning values** (car handling, camera, quality presets) |

## Menu and HUD

The Waypoint menu opens at launch. BEGIN requests fullscreen and enters the landscape navigation flow. Free Roam leads to map selection, then car selection, then gameplay. HUD 01 (Slider) is the default integrated HUD. Graphics, sound, and alternate HUD options are currently placeholders.

To add a map, write a `create...Map(context)` function and add an entry to `MAPS` in `src/maps.js`; the menu lists it automatically. The HUD minimap has an empty `#minimap-content` group in `slider-hud.svg` ready for map drawings.

Car specifications are sourced from the shared `CAR_CONFIG`; individual per-model performance tuning is not defined yet.

## How the driving model works

- Physics runs at a fixed 120 Hz; the renderer interpolates, so motion is smooth at 30–144 FPS.
- The car stores its velocity in its own frame (forward speed + sideways slip). When the body turns,
  the velocity keeps its direction, so turning creates slip that the tyres must remove: this is the
  inertia you feel in corners.
- Steering uses a bicycle model (`yaw = speed * tan(steer) / wheelbase`). Maximum steering angle is
  derived from the available tyre grip, so steering automatically gets lighter at speed.
- Tyre grip saturates at `lateralGrip` (m/s²). The handbrake cuts rear grip, which produces drifts.
- Engine power fades towards top speed; brakes never reverse the car; S at a standstill engages reverse.

To change the feel, start with `lateralGrip`, `gripRate`, `engineAccel`, `brakeDecel` and
`maxSteerAngle` in `src/config.js`.
