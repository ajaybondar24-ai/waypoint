# WAYPOINT

A browser-based 3D driving game built with Three.js and custom vehicle physics. No heavy frameworks—just vanilla JS and `three`.

<p align="left">
  <a href="https://ajaybondar24-ai.github.io/waypoint/">
    <img src="https://img.shields.io/badge/▶_PLAY_WAYPOINT-000000?style=for-the-badge" alt="Play Waypoint" />
  </a>
</p>

## Controls

| Action | Keyboard | Touch (Slider HUD) |
| --- | --- | --- |
| Drive | `W` / `↑` | Gas pedal |
| Brake / Reverse | `S` / `↓` | Brake pedal |
| Steer | `A` `D` / `←` `→` | Steering rack |
| Handbrake (drift) | `Space` | Handbrake button |
| Reset car | `R` | Reset button |
| Camera | Drag / Scroll | Drag on screen |

## Run it locally

```bash
npm install
npm run dev      # http://localhost:5173 (works on phones on the same Wi-Fi too)
npm run build    # static build in dist/
npm test         # headless physics tests
