import * as THREE from 'three';

export class SkyEnvironment {
  // renderer must be the THREE.WebGLRenderer itself.
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    this.texture = null;
    this.target = null;
  }

  async load(url = '/sky.png') {
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = THREE.SRGBColorSpace;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const target = pmrem.fromEquirectangular(texture);
    pmrem.dispose();

    this.dispose();
    this.texture = texture;
    this.target = target;
    this.apply();
  }

  apply() {
    if (!this.target) return false;
    this.scene.background = this.texture;
    this.scene.environment = this.target.texture;
    return true;
  }

  dispose() {
    if (this.texture && this.scene.background === this.texture) {
      this.scene.background = null;
    }
    if (this.target && this.scene.environment === this.target.texture) {
      this.scene.environment = null;
    }
    this.texture?.dispose();
    this.target?.dispose();
    this.texture = null;
    this.target = null;
  }
}