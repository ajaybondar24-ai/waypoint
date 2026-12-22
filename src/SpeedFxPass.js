// SpeedFxPass.js - the permanent dynamic-driving screen effects.
//
// It is one full-screen shader pass that plugs into the existing EffectComposer in graphics.js.
// In ONE pass it does four things, all scaled by a single "intensity" number (0..1):
//
//   1. Fisheye-style bend  - the centre of the picture zooms a little while the edges squeeze,
//                            like a wide-angle lens. (This is on top of the wider camera FOV.)
//   2. Radial blur         - the edges of the picture smear towards the centre, which reads as
//                            motion blur and "streaking" scenery. The centre stays sharp.
//   3. Speed lines         - thin bright streaks that rush outwards near the edges.
//   4. Vignette            - the corners darken slightly to focus on the road ahead.
//
// Cost control:
//   * When the intensity is (almost) zero the pass switches itself OFF.
//   * The blur uses only a handful of texture reads (fewer on phones, see `taps`).

import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;   // the picture rendered so far
  uniform float uIntensity;     // 0..1 overall strength (comes from the camera's "speed feel")
  uniform float uTime;
  uniform float uAspect;        // screen width / height
  uniform float uDistortion;    // max strength of the fisheye bend
  uniform float uBlur;          // max strength of the radial blur
  uniform float uLines;         // max brightness of the speed lines
  uniform float uVignette;      // max darkening of the corners
  varying vec2 vUv;

  float hash11(float n) { return fract(sin(n * 127.1) * 43758.5453); }

  void main() {
    // The point everything rushes away from: just below the middle, near the horizon.
    vec2 centre = vec2(0.5, 0.47);
    vec2 dv = vUv - centre;
    vec2 da = vec2(dv.x * uAspect, dv.y);   // aspect-corrected so the effect is circular
    float r2 = dot(da, da);

    // Distance (squared) from the centre to the farthest corner. Used to normalise radii.
    vec2 farCorner = vec2(max(centre.x, 1.0 - centre.x) * uAspect, max(centre.y, 1.0 - centre.y));
    float rMax2 = dot(farCorner, farCorner);
    float rn = sqrt(r2 / rMax2);            // 0 at the centre ... 1 at the farthest corner

    // 1. Fisheye bend. The scale is 1 at the farthest corner, so we never sample outside the
    //    picture; closer to the centre it is below 1, which magnifies the middle.
    float k = uDistortion * uIntensity;
    float bend = (1.0 + k * r2) / (1.0 + k * rMax2);
    vec2 uv = centre + dv * bend;

    // 2. Radial blur: average a few samples along the line towards the centre.
    //    No blur in the middle, strongest at the edges.
    float blurAmount = uBlur * uIntensity * smoothstep(0.2, 1.0, rn);
    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    vec3 col = vec3(0.0);
    for (int i = 0; i < TAPS; i++) {
      float t = (float(i) + jitter) / float(TAPS);
      vec2 suv = centre + (uv - centre) * (1.0 - blurAmount * t);
      col += texture2D(tDiffuse, suv).rgb;
    }
    col /= float(TAPS);

    // 3. Speed lines. The screen is cut into thin wedges around the centre. Some wedges get a
    //    streak that travels outwards over time.
    float angle = atan(da.y, da.x);
    float slots = 56.0;
    float a = (angle / 6.2831853 + 0.5) * slots;
    float slot = floor(a);
    float within = fract(a);
    float h1 = hash11(slot + 1.0);
    float h2 = hash11(slot + 71.0);
    float h3 = hash11(slot + 313.0);
    float wedge = 1.0 - smoothstep(0.0, mix(0.05, 0.12, h2), abs(within - 0.5));
    float head = fract(h2 * 9.0 + uTime * (0.7 + h1 * 0.9));   // position of the streak's bright tip
    float tail = 0.12 + 0.2 * h3;                               // how long the streak is
    float streak = smoothstep(head - tail, head, rn) * (1.0 - smoothstep(head, head + 0.03, rn));
    float used = step(0.5, h1);                                 // only about half the wedges are used
    float nearEdge = smoothstep(0.45, 0.8, rn);                 // keep the middle of the screen clear
    col += vec3(0.82, 0.9, 1.0) * wedge * streak * used * nearEdge * uLines * uIntensity;

    // 4. Vignette.
    col *= 1.0 - uVignette * uIntensity * smoothstep(0.5, 1.05, rn);

    gl_FragColor = vec4(col, 1.0);
  }
`;

export class SpeedFxPass extends Pass {
  /**
   * @param {{taps?: number}} [options] taps = number of blur samples (5 for phones, 8 for desktop)
   */
  constructor({ taps = 6 } = {}) {
    super();

    this.material = new THREE.ShaderMaterial({
      defines: { TAPS: Math.max(2, Math.round(taps)) },
      uniforms: {
        tDiffuse: { value: null },
        uIntensity: { value: 0 },
        uTime: { value: 0 },
        uAspect: { value: 1 },
        uDistortion: { value: 0.12 },
        uBlur: { value: 0.05 },
        uLines: { value: 0.3 },
        uVignette: { value: 0.22 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);

    // Off until something asks for it (see setIntensity).
    this.enabled = false;
  }

  /** Overall strength 0..1. At ~0 the whole pass is skipped by the EffectComposer (free). */
  setIntensity(value) {
    const v = Math.max(0, Math.min(1, value || 0));
    this.material.uniforms.uIntensity.value = v;
    this.enabled = v > 0.01;
  }

  /** Maximum strength of each effect, see SPEED_FX in config.js. Any key may be left out. */
  setParams({ distortion, blur, lines, vignette } = {}) {
    const u = this.material.uniforms;
    if (distortion !== undefined) u.uDistortion.value = distortion;
    if (blur !== undefined) u.uBlur.value = blur;
    if (lines !== undefined) u.uLines.value = lines;
    if (vignette !== undefined) u.uVignette.value = vignette;
  }

  /** Called by the EffectComposer whenever the screen size changes. */
  setSize(width, height) {
    this.material.uniforms.uAspect.value = width / Math.max(1, height);
  }

  render(renderer, writeBuffer, readBuffer, deltaTime) {
    const u = this.material.uniforms;
    u.tDiffuse.value = readBuffer.texture;
    u.uTime.value += deltaTime || 0;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}