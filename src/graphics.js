// graphics.js - sun, sky, clouds, soft shadows, volumetric height fog, bloom, GLB loading,
// and the Race-mode speed effects.
//
// Rendering order (each step feeds the next, this is the "EffectComposer" chain):
//   1. VolumetricFogPass  draws the whole 3D scene, then adds raymarched fog on top
//   2. UnrealBloomPass    soft glow around very bright things (sun, lights)
//   3. SpeedFxPass        NEW: fisheye bend, radial blur, speed lines (active at speed)
//   4. OutputPass         tone mapping + colour conversion for the screen
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SpeedFxPass } from './SpeedFxPass.js';

/* ---------- Sky + sun + clouds ---------- */
const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    gl_Position = p.xyww; // always at the far plane, centred on the camera
  }
`;

const skyFragment = /* glsl */ `
  uniform vec3 sunDir;
  uniform float time, coverage, sunDisc;
  varying vec3 vDir;

  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
               mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float day = smoothstep(-0.05, 0.35, sunDir.y);
    vec3 horizon = mix(vec3(0.9, 0.42, 0.18), vec3(0.55, 0.70, 0.90), day);
    vec3 zenith  = mix(vec3(0.07, 0.10, 0.28), vec3(0.09, 0.24, 0.60), day);
    vec3 sunCol  = mix(vec3(1.0, 0.45, 0.15), vec3(1.0, 0.93, 0.80), day);

    vec3 col = mix(horizon, zenith, sqrt(max(d.y, 0.0)));
    float s = max(dot(d, sunDir), 0.0);
    col += sunCol * (pow(s, 8.0) * 0.15 + pow(s, 250.0) * 0.5);
    col += sunCol * smoothstep(0.9994, 0.9997, s) * 20.0 * sunDisc;

    if (d.y > 0.0) {
      vec2 uv = d.xz / (d.y + 0.15) * 1.6 + time * vec2(0.012, 0.005);
      float n = fbm(uv);
      float c = smoothstep(1.0 - coverage, 1.25 - coverage, n) * smoothstep(0.0, 0.15, d.y);
      float lit = clamp(0.7 + (n - fbm(uv + sunDir.xz * 0.12)) * 3.0, 0.0, 1.0);
      col = mix(col, mix(horizon * 0.65, sunCol * 1.1, lit), c);
    }

    col = mix(col, vec3(0.18, 0.16, 0.14), smoothstep(0.0, 0.15, -d.y));
    gl_FragColor = vec4(col, 1.0);
  }
`;

/* ---------- Volumetric fog (raymarched) ---------- */
class VolumetricFogPass extends Pass {
  constructor(scene, camera, { steps, samples }) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(1, 1),
      samples,
    });

    this.material = new THREE.ShaderMaterial({
      defines: { STEPS: steps },
      uniforms: {
        tColor: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        projInv: { value: new THREE.Matrix4() },
        camWorld: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() },
        sunDir: { value: new THREE.Vector3() },
        sunColor: { value: new THREE.Color() },
        fogColor: { value: new THREE.Color() },
        density: { value: 0.015 },
        baseHeight: { value: 0 },
        falloff: { value: 0.15 },
        maxDist: { value: 150 },
        time: { value: 0 },
        // How much the horizon of the SKY is blended into the fog colour (0 = not at all).
        skyHaze: { value: 0.5 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor, tDepth;
        uniform mat4 projInv, camWorld;
        uniform vec3 camPos, sunDir, sunColor, fogColor;
        uniform float density, baseHeight, falloff, maxDist, time, skyHaze;
        varying vec2 vUv;

        float hash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }
        float noise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
                mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }

        void main() {
          vec4 baseColor = texture2D(tColor, vUv);
          float depth = texture2D(tDepth, vUv).x;
          vec4 view = projInv * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
          vec3 world = (camWorld * vec4(view.xyz / view.w, 1.0)).xyz;

          vec3 ray = world - camPos;
          float len = length(ray);
          vec3 dir = ray / max(len, 0.0001);

          // SKY PIXELS (depth is exactly 1.0 where nothing was drawn but the background).
          // Before, the fog was raymarched through the sky too, which washed sky.png out into a
          // flat pale blue. Now the sky image is left alone, except for a soft haze band right
          // at the horizon so distant hills blend into it.
          if (depth > 0.99999) {
            float haze = skyHaze * (1.0 - smoothstep(0.0, 0.3, dir.y));
            gl_FragColor = vec4(mix(baseColor.rgb, fogColor, haze), 1.0);
            return;
          }
          float stepLen = min(len, maxDist) / float(STEPS);
          float jitter = hash(vec3(gl_FragCoord.xy, 1.0));

          float g = 0.6;
          float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * dot(dir, sunDir), 1.5);
          vec3 light = fogColor + sunColor * phase * 0.12;

          float trans = 1.0;
          vec3 scatter = vec3(0.0);
          for (int i = 0; i < STEPS; i++) {
            vec3 p = camPos + dir * stepLen * (float(i) + jitter);
            float h = exp(-max(p.y - baseHeight, 0.0) * falloff);
            float wisps = 0.4 + 1.2 * noise(p * 0.09 + vec3(time * 0.15, 0.0, time * 0.08));
            float st = exp(-density * h * wisps * stepLen);
            scatter += trans * (1.0 - st) * light;
            trans *= st;
          }
          gl_FragColor = vec4(baseColor.rgb * trans + scatter, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(w, h) { this.target.setSize(w, h); }

  render(renderer, writeBuffer) {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);

    const u = this.material.uniforms;
    u.projInv.value.copy(this.camera.projectionMatrixInverse);
    u.camWorld.value.copy(this.camera.matrixWorld);
    this.camera.getWorldPosition(u.camPos.value);

    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.material?.dispose();
    this.quad?.dispose();
  }
}

/* ---------- Main setup ---------- */
export function setupGraphics(renderer, scene, camera, options = {}) {
  const mobile = window.matchMedia('(pointer: coarse)').matches;
  const o = {
    sunElevation: 35,
    sunAzimuth: 135,
    sunIntensity: 3,
    cloudCoverage: 0.5,
    fogDensity: 0.015,
    fogHeight: 0,
    fogFalloff: 0.15,
    shadowArea: 52,
    replaceLights: true,
    ...options,
  };

  const pixelRatio = Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  if (o.replaceLights) {
    scene.traverse((obj) => {
      if (obj.isAmbientLight || obj.isHemisphereLight || obj.isDirectionalLight) obj.visible = false;
    });
  }
  scene.fog = null;
  scene.background = null;

  const sun = new THREE.DirectionalLight(0xffffff, o.sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(mobile ? 1024 : 4096);
  const half = o.shadowArea / 2;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 250 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 2.5;
  // The sun's target is a plain Object3D. maps.js clears "everything that is not a light or the
  // sky" when you change map, and it used to delete this target, which broke the shadows.
  // The 'persistent' flag tells maps.js to leave it alone.
  sun.target.userData.persistent = true;
  scene.add(sun, sun.target);

  const sunDir = new THREE.Vector3();
  const skyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      sunDir: { value: sunDir },
      time: { value: 0 },
      coverage: { value: o.cloudCoverage },
      sunDisc: { value: 1 },
    },
    vertexShader: skyVertex,
    fragmentShader: skyFragment,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const skyGeometry = new THREE.SphereGeometry(1, 32, 16);
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.userData.isSky = true;
  sky.userData.persistent = true;
  scene.add(sky);

  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  const fog = new VolumetricFogPass(scene, camera, {
    steps: mobile ? 12 : 32,
    samples: mobile ? 0 : 4,
  });
  const bloomPass = new UnrealBloomPass(size.clone(), 0.25, 0.4, 1.2);
  // Race-mode effects (fisheye bend, radial blur, speed lines). Fewer blur taps on phones.
  // It switches itself off when its strength is ~0, so the pass is skipped when inactive.
  const speedFx = new SpeedFxPass({ taps: mobile ? 5 : 8 });
  const outputPass = new OutputPass();

  composer.addPass(fog);
  composer.addPass(bloomPass);
  composer.addPass(speedFx);
  composer.addPass(outputPass);

  const fu = fog.material.uniforms;
  fu.density.value = o.fogDensity;
  fu.baseHeight.value = o.fogHeight;
  fu.falloff.value = o.fogFalloff;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(skyGeometry, skyMaterial));
  let envTarget = null;
  let lastSunKey = '';
  let imageSky = false;

  function setSun(elevation, azimuth, forceEnv = false) {
    sunDir.setFromSphericalCoords(
      1,
      THREE.MathUtils.degToRad(90 - elevation),
      THREE.MathUtils.degToRad(azimuth),
    );
    const day = THREE.MathUtils.smoothstep(sunDir.y, -0.05, 0.35);
    sun.color.set(0xff8a3d).lerp(new THREE.Color(0xfff1dc), day);
    sun.intensity = o.sunIntensity * THREE.MathUtils.smoothstep(sunDir.y, -0.05, 0.1);

    fu.sunDir.value.copy(sunDir);
    fu.sunColor.value.copy(sun.color);
    fu.fogColor.value.set(0x8a6a5c).lerp(new THREE.Color(0x9db4cc), day);

    const sunKey = `${elevation.toFixed(1)}:${azimuth.toFixed(1)}`;
    if (!imageSky && (forceEnv || sunKey !== lastSunKey)) {
      lastSunKey = sunKey;
      skyMaterial.uniforms.sunDisc.value = 0;
      envTarget?.dispose();
      envTarget = pmrem.fromScene(envScene);
      skyMaterial.uniforms.sunDisc.value = 1;
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.8;
    }
  }
  setSun(o.sunElevation, o.sunAzimuth, true);

  // Call after an image sky has set scene.background and scene.environment.
  function useImageSky() {
    imageSky = true;
    sky.visible = false;
    envTarget?.dispose();
    envTarget = null;
  }

  /** Strength of the Race-mode screen effects, 0..1. Game.js calls this every frame. */
  function setSpeedFx(amount) {
    speedFx.setIntensity(amount);
  }

  /** Maximum strength of each effect (see SPEED_FX in config.js). */
  function setSpeedFxParams(params) {
    speedFx.setParams(params);
  }

  const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);

  function enhance(root) {
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    root.traverse((obj) => {
      if (!obj.isMesh || obj.userData.isSky) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const key of ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'aoMap', 'emissiveMap']) {
          const tex = mat[key];
          if (tex) {
            tex.anisotropy = anisotropy;
            tex.needsUpdate = true;
          }
        }
      }
    });
    return root;
  }

  async function loadModel(url) {
    const gltf = await loader.loadAsync(url);
    enhance(gltf.scene);
    return gltf;
  }

  const lightRot = new THREE.Matrix4();
  const lightRotInv = new THREE.Matrix4();
  const focusPoint = new THREE.Vector3();
  const origin = new THREE.Vector3();

  function render(delta = 0.016, focus = camera.position) {
    skyMaterial.uniforms.time.value += delta;
    fu.time.value += delta;

    lightRot.lookAt(sunDir, origin, THREE.Object3D.DEFAULT_UP);
    lightRotInv.copy(lightRot).invert();
    const texel = o.shadowArea / sun.shadow.mapSize.x;
    focusPoint.copy(focus).applyMatrix4(lightRotInv);
    focusPoint.x = Math.round(focusPoint.x / texel) * texel;
    focusPoint.y = Math.round(focusPoint.y / texel) * texel;
    focusPoint.applyMatrix4(lightRot);

    sun.target.position.copy(focusPoint);
    sun.position.copy(focusPoint).addScaledVector(sunDir, 100);

    composer.render(delta);
  }

  function setSize(width, height) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    const pr = renderer.getPixelRatio();
    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    bloomPass.setSize(w * pr, h * pr);
  }

  function dispose() {
    fog.dispose();
    bloomPass.dispose();
    speedFx.dispose();
    outputPass.dispose();
    composer.dispose();
    skyGeometry.dispose();
    skyMaterial.dispose();
    envTarget?.dispose();
    pmrem.dispose();
    draco.dispose();
  }

  return { render, setSize, setSun, useImageSky, setSpeedFx, setSpeedFxParams, loadModel, enhance, dispose, sun, fog };
}