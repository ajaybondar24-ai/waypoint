// Mountain island map (1 km mountain core + beach + open sea to the horizon).
// Original procedural terrain / road / WorldLOD engine, extended with: detailed trees, bushes, rocks,
// GPU grass + flowers around the camera, seamless anti-tiling ground shaders (normal maps only near the
// car), painted ground shadows (only the car casts real shadows) and collidable trees, rocks and rails.
import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';

    // =========================================================================
    // 1. EMBEDDED WorldLOD.js (Core Optimization Engine — Preserved Verbatim)
    // =========================================================================
    const TIER_RANK = { none: -1, high: 0, medium: 1, low: 2, culled: 3 };
    const TAN_HALF_REF_FOV = Math.tan(THREE.MathUtils.degToRad(30));

    const LOD_QUALITY_PRESETS = {
      mobile: {
        distances: { high: 48, medium: 125, low: 290, cull: 420 },
        hysteresis: 0.08,
        frustumCulling: true,
        frustumPadding: 1.18,
        viewConeBias: 0.35,
        fovAware: true,
        vegetationMaxDistance: 68,
        vegetationFadeStart: 18,
        vegetationFrustumCulling: true,
        batchSize: 90,
        textureAnisotropyHigh: 4,
        textureAnisotropyLow: 1,
        disableShadowsBeyondHigh: true
      },
      balanced: {
        distances: { high: 75, medium: 185, low: 410, cull: 620 },
        hysteresis: 0.08,
        frustumCulling: true,
        frustumPadding: 1.22,
        viewConeBias: 0.25,
        fovAware: true,
        vegetationMaxDistance: 105,
        vegetationFadeStart: 28,
        vegetationFrustumCulling: true,
        batchSize: 160,
        textureAnisotropyHigh: 8,
        textureAnisotropyLow: 1,
        disableShadowsBeyondHigh: true
      },
      ultra: {
        distances: { high: 120, medium: 280, low: 580, cull: 850 },
        hysteresis: 0.06,
        frustumCulling: true,
        frustumPadding: 1.25,
        viewConeBias: 0.15,
        fovAware: true,
        vegetationMaxDistance: 155,
        vegetationFadeStart: 42,
        vegetationFrustumCulling: false,
        batchSize: 300,
        textureAnisotropyHigh: 16,
        textureAnisotropyLow: 2,
        disableShadowsBeyondHigh: false
      }
    };

    class ResourcePool {
      constructor() {
        this.billboardGeometry = new THREE.PlaneGeometry(1, 1);
        this.materialCache = new Map();
        this.ownedMaterials = new Set();
      }
      getSimplifiedMaterial(sourceMaterial, keySuffix = 'med') {
        if (!sourceMaterial) return null;
        const cacheKey = `${sourceMaterial.uuid}_${keySuffix}`;
        if (this.materialCache.has(cacheKey)) return this.materialCache.get(cacheKey);
        const simplified = new THREE.MeshLambertMaterial({
          color: sourceMaterial.color ? sourceMaterial.color.clone() : new THREE.Color(0xffffff),
          map: sourceMaterial.map || null,
          transparent: Boolean(sourceMaterial.transparent),
          opacity: sourceMaterial.opacity !== undefined ? sourceMaterial.opacity : 1.0,
          alphaTest: sourceMaterial.alphaTest || 0,
          side: sourceMaterial.side !== undefined ? sourceMaterial.side : THREE.FrontSide,
          vertexColors: Boolean(sourceMaterial.vertexColors)
        });
        this.materialCache.set(cacheKey, simplified);
        return simplified;
      }
      getStrippedMaterial(sourceMaterial) {
        if (!sourceMaterial) return null;
        const hasDetailMaps = Boolean(
          sourceMaterial.normalMap || sourceMaterial.roughnessMap ||
          sourceMaterial.bumpMap || sourceMaterial.aoMap ||
          sourceMaterial.displacementMap || sourceMaterial.clearcoatNormalMap
        );
        if (!hasDetailMaps) return null;
        const cacheKey = `${sourceMaterial.uuid}_stripped`;
        if (this.materialCache.has(cacheKey)) return this.materialCache.get(cacheKey);
        const stripped = sourceMaterial.clone();
        if ('normalMap' in stripped) stripped.normalMap = null;
        if ('roughnessMap' in stripped) stripped.roughnessMap = null;
        if ('bumpMap' in stripped) stripped.bumpMap = null;
        if ('aoMap' in stripped) stripped.aoMap = null;
        if ('displacementMap' in stripped) stripped.displacementMap = null;
        if ('clearcoatNormalMap' in stripped) stripped.clearcoatNormalMap = null;
        stripped.needsUpdate = true;
        this.materialCache.set(cacheKey, stripped);
        return stripped;
      }
      trackOwnedMaterial(mat) { if (mat) this.ownedMaterials.add(mat); return mat; }
      releaseOwnedMaterial(mat) {
        if (mat && this.ownedMaterials.has(mat)) { mat.dispose(); this.ownedMaterials.delete(mat); }
      }
      dispose() {
        this.billboardGeometry.dispose();
        for (const mat of this.materialCache.values()) mat.dispose();
        this.materialCache.clear();
        for (const mat of this.ownedMaterials) mat.dispose();
        this.ownedMaterials.clear();
      }
    }

    class WorldLOD {
      constructor({ scene, renderer, baselineCamera, optimizedCamera, preset = 'balanced', config = {} }) {
        if (!scene || !renderer || !baselineCamera || !optimizedCamera) {
          throw new Error('WorldLOD requires scene, renderer, baselineCamera (Camera A), and optimizedCamera (Camera B).');
        }
        this.scene = scene;
        this.renderer = renderer;
        this.cameraA = baselineCamera;
        this.cameraB = optimizedCamera;

        this._maxAnisotropy =
          renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function'
            ? renderer.capabilities.getMaxAnisotropy() : 1;

        const basePreset = LOD_QUALITY_PRESETS[preset] || LOD_QUALITY_PRESETS.balanced;
        this.config = {
          ...basePreset,
          ...config,
          distances: { ...basePreset.distances, ...(config.distances || {}) }
        };

        this.entities = [];
        this.entityMap = new Map();
        this.vegetationBatches = [];
        this.vegetationMap = new Map();
        this.billboards = [];
        this.pool = new ResourcePool();

        this._frustum = new THREE.Frustum();
        this._projScreenMatrix = new THREE.Matrix4();
        this._invMatrix = new THREE.Matrix4();
        this._camBPos = new THREE.Vector3();
        this._camBForward = new THREE.Vector3();
        this._camBQuat = new THREE.Quaternion();
        this._objWorldPos = new THREE.Vector3();
        this._localCamPos = new THREE.Vector3();
        this._toObjDir = new THREE.Vector3();
        this._sphere = new THREE.Sphere();
        this._tempBox = new THREE.Box3();
        this._tempVec = new THREE.Vector3();
        this._rendererSize = new THREE.Vector2();
        this._fovScale = 1.0;
        this._entityCursor = 0;
        this.baselineMode = 'lowDetail';

        this.stats = {
          totalEntities: 0, highCount: 0, mediumCount: 0, lowCount: 0, culledCount: 0,
          visibleVegetationInstances: 0, totalVegetationInstances: 0,
          entitiesEvaluatedThisFrame: 0, vegetationUpdatedThisFrame: 0, activeCamera: 'B'
        };
      }

      get baselineStaticLowDetail() { return this.baselineMode === 'lowDetail'; }
      set baselineStaticLowDetail(enabled) { this.baselineMode = enabled ? 'lowDetail' : 'sync'; }

      setQuality(presetOrConfig) {
        const incoming = typeof presetOrConfig === 'string'
          ? LOD_QUALITY_PRESETS[presetOrConfig] || {} : presetOrConfig;
        this.config = {
          ...this.config,
          ...incoming,
          distances: { ...this.config.distances, ...(incoming.distances || {}) }
        };
        const clampedAniso = Math.min(this.config.textureAnisotropyHigh, this._maxAnisotropy);
        for (let i = 0; i < this.entities.length; i++) {
          this._applyAnisotropyToEntry(this.entities[i], clampedAniso);
        }
        for (let i = 0; i < this.vegetationBatches.length; i++) {
          const b = this.vegetationBatches[i];
          b.fadeStart = this.config.vegetationFadeStart;
          b.maxDistance = this.config.vegetationMaxDistance;
          b.frustumCulling = this.config.vegetationFrustumCulling;
        }
        this.forceUpdateAll();
      }

      registerObject(root, levels = {}) {
        if (!root) return null;
        if (this.entityMap.has(root.uuid)) return this.entityMap.get(root.uuid);

        const high = levels.high || root;
        const medium = levels.medium || null;
        const low = levels.low || null;
        if (medium && medium !== root && medium.parent !== root) root.add(medium);
        if (low && low !== root && low.parent !== root) root.add(low);

        root.updateWorldMatrix(true, true);
        this._objWorldPos.setFromMatrixPosition(root.matrixWorld);

        let boundingRadius = levels.boundingRadius;
        const localCenterOffset = new THREE.Vector3();
        let cachedWorldCenter = null;

        this._tempBox.setFromObject(high);
        if (!this._tempBox.isEmpty()) {
          this._tempBox.getBoundingSphere(this._sphere);
          if (boundingRadius === undefined) boundingRadius = Math.max(0.5, this._sphere.radius);
          if (levels.staticPosition) {
            cachedWorldCenter = this._sphere.center.clone();
          } else {
            this._invMatrix.copy(root.matrixWorld).invert();
            localCenterOffset.copy(this._sphere.center).applyMatrix4(this._invMatrix);
          }
        } else {
          if (boundingRadius === undefined) boundingRadius = 2.0;
          if (levels.staticPosition) cachedWorldCenter = this._objWorldPos.clone();
        }

        const meshRecords = [];
        const materialSwapRecords = [];
        this._collectMeshAndMaterialRecords(
          high, meshRecords, levels.prioritizeTextures !== false ? materialSwapRecords : null
        );

        const entry = {
          id: root.uuid, root, high, medium, low, boundingRadius, localCenterOffset,
          cachedWorldPos: levels.staticPosition ? this._objWorldPos.clone() : null,
          cachedWorldCenter,
          distanceScale: levels.distanceScale || 1.0,
          isBillboard: Boolean(levels.isBillboard),
          staticPosition: Boolean(levels.staticPosition),
          meshRecords, materialSwapRecords,
          ownedBillboardMaterial: levels._ownedBillboardMaterial || null,
          currentTier: 'none', detailMaterialsActive: true, shadowsActive: true,
          _savedRootVis: true, _savedHighVis: true, _savedMedVis: false, _savedLowVis: false
        };

        const clampedAniso = Math.min(this.config.textureAnisotropyHigh, this._maxAnisotropy);
        this._applyAnisotropyToEntry(entry, clampedAniso);
        if (entry.isBillboard && low) this.billboards.push(entry);

        this.entities.push(entry);
        this.entityMap.set(root.uuid, entry);
        this.stats.totalEntities = this.entities.length;

        this._updateCameraBMatrices();
        this._evaluateEntity(entry);
        return entry;
      }

      registerInstancedVegetation(instancedMesh, options = {}) {
        if (!instancedMesh || !instancedMesh.isInstancedMesh) return null;
        if (this.vegetationMap.has(instancedMesh.uuid)) return this.vegetationMap.get(instancedMesh.uuid);

        const count = instancedMesh.count;
        const srcMatrices = instancedMesh.instanceMatrix.array;
        const baseMatrices = new Float32Array(count * 16);
        baseMatrices.set(srcMatrices.subarray(0, count * 16));

        let baseColors = null;
        if (instancedMesh.instanceColor) {
          baseColors = new Float32Array(count * 3);
          baseColors.set(instancedMesh.instanceColor.array.subarray(0, count * 3));
        }

        const positions = new Float32Array(count * 3);
        const deterministicHash = new Float32Array(count);

        instancedMesh.updateWorldMatrix(true, false);
        const worldMat = instancedMesh.matrixWorld;

        for (let i = 0; i < count; i++) {
          const mOffset = i * 16;
          this._tempVec.set(baseMatrices[mOffset + 12], baseMatrices[mOffset + 13], baseMatrices[mOffset + 14]);
          this._tempVec.applyMatrix4(worldMat);
          const pOffset = i * 3;
          positions[pOffset] = this._tempVec.x;
          positions[pOffset + 1] = this._tempVec.y;
          positions[pOffset + 2] = this._tempVec.z;
          deterministicHash[i] = (i * 0.61803398875) % 1;
        }

        const moveThresh = options.moveThreshold ?? 0.35;
        const batch = {
          mesh: instancedMesh, count, baseMatrices, baseColors, positions, deterministicHash,
          fadeStart: options.fadeStart ?? this.config.vegetationFadeStart,
          maxDistance: options.maxDistance ?? this.config.vegetationMaxDistance,
          minDensity: options.minDensity ?? 0.0,
          instanceRadius: options.instanceRadius ?? 1.2,
          frustumCulling: options.frustumCulling ?? this.config.vegetationFrustumCulling,
          updateIntervalMs: options.updateIntervalMs ?? 55,
          moveThresholdSq: moveThresh * moveThresh,
          lastUpdateTime: -Infinity,
          lastCamPos: new THREE.Vector3(Infinity, Infinity, Infinity),
          lastCamQuat: new THREE.Quaternion(0, 0, 0, 1),
          visibleCount: count
        };

        this.vegetationBatches.push(batch);
        this.vegetationMap.set(instancedMesh.uuid, batch);
        this.stats.totalVegetationInstances += count;
        this.stats.visibleVegetationInstances += count;

        this._updateCameraBMatrices();
        this._evaluateVegetationBatch(batch, performance.now(), true);
        return batch;
      }

      forceUpdateAll(now = performance.now()) {
        this._updateCameraBMatrices();
        for (let i = 0; i < this.entities.length; i++) this._evaluateEntity(this.entities[i]);
        this.stats.entitiesEvaluatedThisFrame = this.entities.length;
        let vegUpdated = 0;
        for (let i = 0; i < this.vegetationBatches.length; i++) {
          if (this._evaluateVegetationBatch(this.vegetationBatches[i], now, true)) vegUpdated++;
        }
        this.stats.vegetationUpdatedThisFrame = vegUpdated;
        this._orientBillboards();
      }

      update(timeMs = performance.now()) {
        this._updateCameraBMatrices();
        const total = this.entities.length;
        let evaluated = 0;
        if (total > 0) {
          const batchSize = Math.min(total, this.config.batchSize);
          for (let i = 0; i < batchSize; i++) {
            const entry = this.entities[this._entityCursor];
            this._evaluateEntity(entry);
            this._entityCursor = (this._entityCursor + 1) % total;
            evaluated++;
          }
        }
        this.stats.entitiesEvaluatedThisFrame = evaluated;

        let vegUpdated = 0;
        for (let i = 0; i < this.vegetationBatches.length; i++) {
          if (this._evaluateVegetationBatch(this.vegetationBatches[i], timeMs, false)) vegUpdated++;
        }
        this.stats.vegetationUpdatedThisFrame = vegUpdated;
        this._orientBillboards();
      }

      renderCamera(cameraId = 'B') {
        const isCameraA = cameraId === 'A' || cameraId === 'baseline';
        const activeCam = isCameraA ? this.cameraA : this.cameraB;
        this.stats.activeCamera = isCameraA ? 'A' : 'B';

        this.renderer.getSize(this._rendererSize);
        const width = this._rendererSize.x;
        const height = this._rendererSize.y;
        this.renderer.setScissorTest(false);
        this.renderer.setViewport(0, 0, width, height);
        this._updateAspect(activeCam, width, height);

        if (isCameraA && this.baselineMode !== 'sync') {
          this._renderWithBaselineOverride(activeCam, this.baselineMode);
        } else {
          this.renderer.render(this.scene, activeCam);
        }
      }

      renderSplitScreen(layout = 'horizontal') {
        this.renderer.getSize(this._rendererSize);
        const width = this._rendererSize.x;
        const height = this._rendererSize.y;

        const prevAutoClear = this.renderer.autoClear;
        this.renderer.autoClear = false;
        this.renderer.setScissorTest(true);
        this.renderer.clear();

        if (layout === 'vertical') {
          const halfH = Math.floor(height * 0.5);
          this._updateAspect(this.cameraA, width, halfH);
          this.renderer.setViewport(0, height - halfH, width, halfH);
          this.renderer.setScissor(0, height - halfH, width, halfH);
          this._renderCameraAPass();

          this._updateAspect(this.cameraB, width, height - halfH);
          this.renderer.setViewport(0, 0, width, height - halfH);
          this.renderer.setScissor(0, 0, width, height - halfH);
          this.renderer.render(this.scene, this.cameraB);
        } else {
          const halfW = Math.floor(width * 0.5);
          this._updateAspect(this.cameraA, halfW, height);
          this.renderer.setViewport(0, 0, halfW, height);
          this.renderer.setScissor(0, 0, halfW, height);
          this._renderCameraAPass();

          this._updateAspect(this.cameraB, width - halfW, height);
          this.renderer.setViewport(halfW, 0, width - halfW, height);
          this.renderer.setScissor(halfW, 0, width - halfW, height);
          this.renderer.render(this.scene, this.cameraB);
        }

        this.renderer.setScissorTest(false);
        this.renderer.setViewport(0, 0, width, height);
        this.renderer.autoClear = prevAutoClear;
      }

      _renderCameraAPass() {
        if (this.baselineMode !== 'sync') {
          this._renderWithBaselineOverride(this.cameraA, this.baselineMode);
        } else {
          this.renderer.render(this.scene, this.cameraA);
        }
      }

      _updateAspect(camera, w, h) {
        if (camera.isPerspectiveCamera) {
          const aspect = w / Math.max(1, h);
          if (Math.abs(camera.aspect - aspect) > 1e-4) {
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
          }
        }
      }

      _updateCameraBMatrices() {
        this.cameraB.updateMatrixWorld();
        this.cameraB.getWorldPosition(this._camBPos);
        this.cameraB.getWorldDirection(this._camBForward);
        this.cameraB.getWorldQuaternion(this._camBQuat);
        this._projScreenMatrix.multiplyMatrices(this.cameraB.projectionMatrix, this.cameraB.matrixWorldInverse);
        this._frustum.setFromProjectionMatrix(this._projScreenMatrix);
        if (this.config.fovAware && this.cameraB.isPerspectiveCamera) {
          this._fovScale = Math.tan(THREE.MathUtils.degToRad(this.cameraB.fov * 0.5)) / TAN_HALF_REF_FOV;
        } else {
          this._fovScale = 1.0;
        }
      }

      _evaluateEntity(entry) {
        const root = entry.root;
        if (entry.staticPosition && entry.cachedWorldPos) {
          this._objWorldPos.copy(entry.cachedWorldPos);
          this._sphere.center.copy(entry.cachedWorldCenter);
        } else {
          root.updateWorldMatrix(true, false);
          this._objWorldPos.setFromMatrixPosition(root.matrixWorld);
          this._sphere.center.copy(entry.localCenterOffset).applyMatrix4(root.matrixWorld);
        }

        const rawDist = this._camBPos.distanceTo(this._sphere.center);
        const scale = entry.distanceScale;
        const rank = TIER_RANK[entry.currentTier];
        const h = rank === -1 ? 0 : Math.min(0.45, Math.max(0, this.config.hysteresis || 0));

        const cullDist = this.config.distances.cull * scale;
        const cullBoundary = cullDist * (rank === 3 ? 1.0 - h : 1.0 + h);
        if (rawDist - entry.boundingRadius > cullBoundary) {
          this._applyEntityTier(entry, 'culled', false);
          return;
        }

        if (this.config.frustumCulling) {
          this._sphere.radius = entry.boundingRadius * this.config.frustumPadding;
          if (!this._frustum.intersectsSphere(this._sphere)) {
            this._applyEntityTier(entry, 'culled', false);
            return;
          }
        }

        let effectiveDist = rawDist;
        if (rawDist > 1e-3 && this.config.viewConeBias > 0) {
          this._toObjDir.subVectors(this._sphere.center, this._camBPos).divideScalar(rawDist);
          const alignment = this._camBForward.dot(this._toObjDir);
          const peripheralPenalty = Math.max(0, 1.0 - alignment) * this.config.viewConeBias;
          effectiveDist = rawDist * (1.0 + peripheralPenalty);
        }
        effectiveDist *= this._fovScale;

        const highBoundary = this.config.distances.high * scale * (rank <= 0 ? 1.0 + h : 1.0 - h);
        const medBoundary = this.config.distances.medium * scale * (rank <= 1 ? 1.0 + h : 1.0 - h);
        const lowBoundary = this.config.distances.low * scale * (rank <= 2 ? 1.0 + h : 1.0 - h);

        let targetTier;
        const withinHighZone = effectiveDist <= highBoundary;
        if (withinHighZone) {
          targetTier = 'high';
        } else if (effectiveDist <= medBoundary) {
          targetTier = entry.medium ? 'medium' : 'high';
        } else if (effectiveDist <= lowBoundary) {
          if (entry.low) targetTier = 'low';
          else if (entry.medium) targetTier = 'medium';
          else targetTier = 'high';
        } else {
          targetTier = entry.low ? 'low' : 'culled';
        }
        this._applyEntityTier(entry, targetTier, withinHighZone);
      }

      _applyEntityTier(entry, tier, enableHighDetail) {
        const prevTier = entry.currentTier;
        if (prevTier !== tier) {
          this._adjustTierCount(prevTier, -1);
          this._adjustTierCount(tier, 1);
          entry.currentTier = tier;
          if (tier === 'culled') { entry.root.visible = false; return; }
          entry.root.visible = true;
          const showHigh = tier === 'high';
          const showMed = tier === 'medium';
          const showLow = tier === 'low';
          if (entry.high && entry.high !== entry.root) entry.high.visible = showHigh;
          if (entry.medium) entry.medium.visible = showMed;
          if (entry.low) entry.low.visible = showLow;
        }
        if (tier === 'culled') return;
        if (tier === 'high' && entry.materialSwapRecords.length > 0) {
          this._setDetailMaterials(entry, enableHighDetail);
        }
        if (this.config.disableShadowsBeyondHigh) this._setShadows(entry, enableHighDetail);
      }

      _adjustTierCount(tier, delta) {
        if (tier === 'high') this.stats.highCount += delta;
        else if (tier === 'medium') this.stats.mediumCount += delta;
        else if (tier === 'low') this.stats.lowCount += delta;
        else if (tier === 'culled') this.stats.culledCount += delta;
      }

      _setDetailMaterials(entry, enableHighDetail) {
        if (entry.detailMaterialsActive === enableHighDetail) return;
        entry.detailMaterialsActive = enableHighDetail;
        for (let i = 0; i < entry.materialSwapRecords.length; i++) {
          const rec = entry.materialSwapRecords[i];
          rec.mesh.material = enableHighDetail ? rec.highMaterial : rec.lowMaterial;
        }
      }

      _setShadows(entry, enableShadows) {
        if (entry.shadowsActive === enableShadows) return;
        entry.shadowsActive = enableShadows;
        for (let i = 0; i < entry.meshRecords.length; i++) {
          const rec = entry.meshRecords[i];
          rec.mesh.castShadow = enableShadows ? rec.originalCastShadow : false;
        }
      }

      _applyAnisotropyToEntry(entry, targetAniso) {
        for (let i = 0; i < entry.meshRecords.length; i++) {
          const mats = entry.meshRecords[i].materials;
          for (let j = 0; j < mats.length; j++) {
            const map = mats[j] && mats[j].map;
            if (map && map.anisotropy !== targetAniso) {
              map.anisotropy = targetAniso;
              map.needsUpdate = true;
            }
          }
        }
      }

      _evaluateVegetationBatch(batch, now, force) {
        if (!force) {
          if (now - batch.lastUpdateTime < batch.updateIntervalMs) return false;
          const movedSq = batch.lastCamPos.distanceToSquared(this._camBPos);
          const rotated = batch.frustumCulling && Math.abs(batch.lastCamQuat.dot(this._camBQuat)) < 0.9995;
          if (movedSq < batch.moveThresholdSq && !rotated) return false;
        }
        batch.lastUpdateTime = now;
        batch.lastCamPos.copy(this._camBPos);
        batch.lastCamQuat.copy(this._camBQuat);

        const {
          mesh, count, baseMatrices, baseColors, positions, deterministicHash,
          fadeStart, maxDistance, minDensity, instanceRadius, frustumCulling
        } = batch;
        const camX = this._camBPos.x, camY = this._camBPos.y, camZ = this._camBPos.z;
        const fadeSpan = Math.max(0.001, maxDistance - fadeStart);
        const maxDistSq = maxDistance * maxDistance;
        const fadeStartSq = fadeStart * fadeStart;
        const paddedRadius = instanceRadius * this.config.frustumPadding;
        const dstMatrices = mesh.instanceMatrix.array;
        const dstColors = baseColors && mesh.instanceColor ? mesh.instanceColor.array : null;

        let visibleCount = 0;
        for (let i = 0; i < count; i++) {
          const idx3 = i * 3;
          const px = positions[idx3], py = positions[idx3 + 1], pz = positions[idx3 + 2];
          const dx = px - camX, dy = py - camY, dz = pz - camZ;
          const distSq = dx * dx + dy * dy + dz * dz;

          let keep = false;
          if (distSq <= fadeStartSq) keep = true;
          else if (distSq <= maxDistSq) {
            const dist = Math.sqrt(distSq);
            const t = (dist - fadeStart) / fadeSpan;
            const targetDensity = 1.0 - t * (1.0 - minDensity);
            keep = deterministicHash[i] <= targetDensity;
          } else if (minDensity > 0) {
            keep = deterministicHash[i] <= minDensity;
          }
          if (!keep) continue;

          if (frustumCulling) {
            this._sphere.center.set(px, py, pz);
            this._sphere.radius = paddedRadius;
            if (!this._frustum.intersectsSphere(this._sphere)) continue;
          }

          const src = i * 16, dst = visibleCount * 16;
          dstMatrices[dst]      = baseMatrices[src];      dstMatrices[dst + 1]  = baseMatrices[src + 1];
          dstMatrices[dst + 2]  = baseMatrices[src + 2];  dstMatrices[dst + 3]  = baseMatrices[src + 3];
          dstMatrices[dst + 4]  = baseMatrices[src + 4];  dstMatrices[dst + 5]  = baseMatrices[src + 5];
          dstMatrices[dst + 6]  = baseMatrices[src + 6];  dstMatrices[dst + 7]  = baseMatrices[src + 7];
          dstMatrices[dst + 8]  = baseMatrices[src + 8];  dstMatrices[dst + 9]  = baseMatrices[src + 9];
          dstMatrices[dst + 10] = baseMatrices[src + 10]; dstMatrices[dst + 11] = baseMatrices[src + 11];
          dstMatrices[dst + 12] = baseMatrices[src + 12]; dstMatrices[dst + 13] = baseMatrices[src + 13];
          dstMatrices[dst + 14] = baseMatrices[src + 14]; dstMatrices[dst + 15] = baseMatrices[src + 15];

          if (dstColors) {
            const cDst = visibleCount * 3;
            dstColors[cDst] = baseColors[idx3];
            dstColors[cDst + 1] = baseColors[idx3 + 1];
            dstColors[cDst + 2] = baseColors[idx3 + 2];
          }
          visibleCount++;
        }

        const prevVisible = batch.visibleCount;
        batch.visibleCount = visibleCount;
        this.stats.visibleVegetationInstances += visibleCount - prevVisible;
        mesh.count = visibleCount;

        if (visibleCount > 0) {
          if (typeof mesh.instanceMatrix.clearUpdateRanges === 'function') {
            mesh.instanceMatrix.clearUpdateRanges();
            mesh.instanceMatrix.addUpdateRange(0, visibleCount * 16);
          }
          mesh.instanceMatrix.needsUpdate = true;
          if (dstColors) {
            if (typeof mesh.instanceColor.clearUpdateRanges === 'function') {
              mesh.instanceColor.clearUpdateRanges();
              mesh.instanceColor.addUpdateRange(0, visibleCount * 3);
            }
            mesh.instanceColor.needsUpdate = true;
          }
        }
        return true;
      }

      _orientBillboards() {
        for (let i = 0; i < this.billboards.length; i++) {
          const entry = this.billboards[i];
          const bb = entry.low;
          if (!bb || !bb.visible || !entry.root.visible) continue;
          if (bb.parent) {
            if (!entry.staticPosition) bb.parent.updateWorldMatrix(true, false);
            this._invMatrix.copy(bb.parent.matrixWorld).invert();
            this._localCamPos.copy(this._camBPos).applyMatrix4(this._invMatrix);
            bb.rotation.y = Math.atan2(this._localCamPos.x - bb.position.x, this._localCamPos.z - bb.position.z);
          } else {
            bb.rotation.y = Math.atan2(this._camBPos.x - bb.position.x, this._camBPos.z - bb.position.z);
          }
        }
      }

      _renderWithBaselineOverride(camera, mode) {
        const isFull = mode === 'fullDetail';
        for (let i = 0; i < this.entities.length; i++) {
          const e = this.entities[i];
          e._savedRootVis = e.root.visible;
          e._savedHighVis = e.high ? e.high.visible : false;
          e._savedMedVis = e.medium ? e.medium.visible : false;
          e._savedLowVis = e.low ? e.low.visible : false;
          e.root.visible = true;
          if (isFull) {
            if (e.high && e.high !== e.root) e.high.visible = true;
            if (e.medium) e.medium.visible = false;
            if (e.low) e.low.visible = false;
          } else {
            if (e.low) {
              if (e.high && e.high !== e.root) e.high.visible = false;
              if (e.medium) e.medium.visible = false;
              e.low.visible = true;
            } else if (e.medium) {
              if (e.high && e.high !== e.root) e.high.visible = false;
              e.medium.visible = true;
            }
          }
        }
        this.renderer.render(this.scene, camera);
        for (let i = 0; i < this.entities.length; i++) {
          const e = this.entities[i];
          e.root.visible = e._savedRootVis;
          if (e.high && e.high !== e.root) e.high.visible = e._savedHighVis;
          if (e.medium) e.medium.visible = e._savedMedVis;
          if (e.low) e.low.visible = e._savedLowVis;
        }
      }

      _collectMeshAndMaterialRecords(object3D, outMeshRecords, outMaterialSwapRecords) {
        object3D.traverse((child) => {
          if (!child.isMesh || !child.material) return;
          const isArray = Array.isArray(child.material);
          const mats = isArray ? child.material : [child.material];
          outMeshRecords.push({ mesh: child, materials: mats, originalCastShadow: Boolean(child.castShadow) });
          if (!outMaterialSwapRecords) return;
          if (isArray) {
            let anyStripped = false;
            const lowArray = mats.map((m) => {
              const stripped = this.pool.getStrippedMaterial(m);
              if (stripped) anyStripped = true;
              return stripped || m;
            });
            if (anyStripped) outMaterialSwapRecords.push({ mesh: child, highMaterial: child.material, lowMaterial: lowArray });
          } else {
            const stripped = this.pool.getStrippedMaterial(child.material);
            if (stripped) outMaterialSwapRecords.push({ mesh: child, highMaterial: child.material, lowMaterial: stripped });
          }
        });
      }
    }

    // =========================================================================
    // 2. DETERMINISTIC PRNG, 2D/3D NOISE & LOADING HELPERS
    // =========================================================================
    function createRNG(seed) {
      let s = seed >>> 0;
      return function () {
        s = (s + 0x6D2B79F5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    function smoothstep01(t) { return t * t * (3 - 2 * t); }

    function hash2(x, y) {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
      return n - Math.floor(n);
    }

    function vnoise2(x, y) {
      const ix = Math.floor(x), iy = Math.floor(y);
      const fx = smoothstep01(x - ix), fy = smoothstep01(y - iy);
      const a = hash2(ix, iy), b = hash2(ix + 1, iy);
      const c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    }

    function fbm2(x, y, oct = 4) {
      let val = 0, amp = 0.5, freq = 1.0, norm = 0;
      for (let i = 0; i < oct; i++) {
        val += amp * vnoise2(x * freq, y * freq);
        norm += amp; amp *= 0.5; freq *= 2.03;
      }
      return val / norm;
    }

    function ridged2(x, y, oct = 4) {
      let val = 0, amp = 0.55, freq = 1.0, norm = 0;
      for (let i = 0; i < oct; i++) {
        const n = 1.0 - Math.abs(vnoise2(x * freq, y * freq) * 2.0 - 1.0);
        val += amp * n * n;
        norm += amp; amp *= 0.48; freq *= 2.08;
      }
      return val / norm;
    }

    function tileHash(ix, iy, p, seed) {
      const px = ((ix % p) + p) % p;
      const py = ((iy % p) + p) % p;
      let n = Math.imul(px, 374761393) + Math.imul(py, 668265263) + Math.imul(seed, 1442695041);
      n = (n ^ (n >>> 13)) >>> 0;
      n = Math.imul(n, 1274126177) >>> 0;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }

    function tileNoise(u, v, period, seed) {
      const x = u * period, y = v * period;
      const ix = Math.floor(x), iy = Math.floor(y);
      const fx = smoothstep01(x - ix), fy = smoothstep01(y - iy);
      const a = tileHash(ix, iy, period, seed);
      const b = tileHash(ix + 1, iy, period, seed);
      const c = tileHash(ix, iy + 1, period, seed);
      const d = tileHash(ix + 1, iy + 1, period, seed);
      return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
    }

    function tileFbm(u, v, basePeriod, oct, seed) {
      let sum = 0, amp = 0.5, norm = 0, p = basePeriod;
      for (let i = 0; i < oct; i++) {
        sum += amp * tileNoise(u, v, p, seed + i * 71);
        norm += amp; amp *= 0.5; p *= 2;
      }
      return sum / norm;
    }

    function hash3(x, y, z, seed) {
      let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647) + Math.imul(seed, 1274126177);
      n = (n ^ (n >>> 13)) >>> 0;
      n = Math.imul(n, 1274126177) >>> 0;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }

    function vnoise3(x, y, z, seed) {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      const fx = smoothstep01(x - ix), fy = smoothstep01(y - iy), fz = smoothstep01(z - iz);
      const n000 = hash3(ix, iy, iz, seed), n100 = hash3(ix + 1, iy, iz, seed);
      const n010 = hash3(ix, iy + 1, iz, seed), n110 = hash3(ix + 1, iy + 1, iz, seed);
      const n001 = hash3(ix, iy, iz + 1, seed), n101 = hash3(ix + 1, iy, iz + 1, seed);
      const n011 = hash3(ix, iy + 1, iz + 1, seed), n111 = hash3(ix + 1, iy + 1, iz + 1, seed);
      const nx00 = n000 + (n100 - n000) * fx, nx10 = n010 + (n110 - n010) * fx;
      const nx01 = n001 + (n101 - n001) * fx, nx11 = n011 + (n111 - n011) * fx;
      return (nx00 + (nx10 - nx00) * fy) + ((nx01 + (nx11 - nx01) * fy) - (nx00 + (nx10 - nx00) * fy)) * fz;
    }

    function fbm3(x, y, z, seed, oct = 3) {
      let val = 0, amp = 0.5, freq = 1.0, norm = 0;
      for (let i = 0; i < oct; i++) {
        val += amp * (vnoise3(x * freq, y * freq, z * freq, seed + i * 31) * 2 - 1);
        norm += amp; amp *= 0.5; freq *= 2.04;
      }
      return val / norm;
    }
    // =========================================================================
    // 3. MAP LAYOUT: 1 km mountain core + coast + open sea, ROAD LOOP (TRACED FROM REFERENCE IMAGE)
    // =========================================================================
    const CORE_SIZE = 1000.0;      // original mountain world (road + massifs live inside it)
    const MAP_SIZE = 2000.0;       // terrain mesh / baked grid: core + coast + shallow sea shelf
    const HALF_MAP = MAP_SIZE * 0.5;
    const PLAY_BOUND = 640.0;      // car stays inside this square (corners are low beaches just above the sea)
    const COAST_START = 560.0;     // land starts sloping down towards the shore (rounded-square metric)
    const COAST_END = 735.0;       // average shoreline position (wobbled by noise +-60 m)
    const SEA_LEVEL = 3.2;
    const ROAD_HALF_W = 3.6;       // Preserved from modular 100m road (7.2m two-lane asphalt)
    const SHOULDER_EXTRA = 1.65;   // Preserved shoulder verge width
    const TOTAL_HALF_W = ROAD_HALF_W + SHOULDER_EXTRA;
    const CROWN_HEIGHT = 0.065;
    const LAKE_LEVEL = 11.5;
    const LAKE_X = -355, LAKE_Z = 25;

    // 44 ordered closed-loop control points extracted directly from 1000110063.png,
    // scaled 1.18x to form a ~1,960m winding mountain circuit across the central 1km map
    const REF_LOOP_XZ = [
      [168.3, -245.5], [129.7, -235.3], [92.0, -215.1], [54.4, -193.5],
      [15.3, -175.2], [-25.7, -163.5], [-67.0, -162.4], [-107.0, -172.4],
      [-145.5, -183.3], [-181.6, -180.3], [-210.6, -157.8], [-227.5, -121.9],
      [-231.9, -80.8], [-229.6, -38.8], [-226.3, 3.2], [-218.7, 42.8],
      [-198.6, 72.5], [-165.4, 84.7], [-125.8, 83.0], [-87.9, 83.9],
      [-59.6, 101.5], [-44.8, 135.4], [-36.3, 175.2], [-20.4, 210.0],
      [9.5, 232.3], [48.6, 239.2], [87.4, 230.9], [117.6, 207.6],
      [137.2, 173.6], [152.0, 142.9], [166.4, 133.4], [182.7, 144.6],
      [204.9, 152.7], [230.0, 138.6], [246.7, 105.6], [249.2, 65.2],
      [242.7, 23.6], [234.5, -17.9], [227.5, -58.1], [224.3, -96.6],
      [228.7, -135.0], [233.9, -174.7], [227.3, -211.9], [203.7, -237.9]
    ];

    // Natural mountain elevation profile along the closed road loop:
    // Climbs high northern alpine pass (~58m), traverses western ridge (~36m),
    // descends to southern valley (~20m), and climbs back around the tight SE hairpin (~30-46m)
    function sampleRoadBaseElevation(x, z) {
      const northClimb = THREE.MathUtils.smoothstep(-z, -240, 290) * 34.0;
      const eastRidge  = THREE.MathUtils.smoothstep(x, -120, 310) * 14.0;
      const saddleDip  = Math.sin(x * 0.011 + 0.6) * Math.cos(z * 0.012 - 0.3) * 8.5;
      const microRoll  = (fbm2(x * 0.0042 + 4.1, z * 0.0042 + 7.2, 3) - 0.5) * 10.0;
      return 19.5 + northClimb + eastRidge + saddleDip + microRoll;
    }

    const LOOP_SCALE = 1.18;
    const rawRoadPts = REF_LOOP_XZ.map(([rx, rz]) => {
      const x = rx * LOOP_SCALE;
      const z = rz * LOOP_SCALE;
      return new THREE.Vector3(x, sampleRoadBaseElevation(x, z), z);
    });

    // Smooth elevation around loop twice so road grades remain smoothly driveable (~6-9% max)
    for (let pass = 0; pass < 3; pass++) {
      const ys = rawRoadPts.map((p) => p.y);
      for (let i = 0; i < rawRoadPts.length; i++) {
        const prev = ys[(i - 1 + ys.length) % ys.length];
        const next = ys[(i + 1) % ys.length];
        rawRoadPts[i].y = prev * 0.25 + ys[i] * 0.5 + next * 0.25;
      }
    }

    const roadCurve = new THREE.CatmullRomCurve3(rawRoadPts, true, 'centripetal', 0.5);
    const ROAD_TOTAL_LENGTH = roadCurve.getLength();
    const ROAD_SAMPLES = 720;
    const roadSamples = [];

    for (let i = 0; i < ROAD_SAMPLES; i++) {
      const u = i / ROAD_SAMPLES;
      const p = roadCurve.getPointAt(u);
      const t = roadCurve.getTangentAt(u).normalize();
      const right = new THREE.Vector3(-t.z, 0, t.x).normalize();
      roadSamples.push({ u, s: u * ROAD_TOTAL_LENGTH, p, t, right });
    }

    // Compute road horizontal curvature at each sample (for realistic banking & guardrails)
    for (let i = 0; i < ROAD_SAMPLES; i++) {
      const prev = roadSamples[(i - 2 + ROAD_SAMPLES) % ROAD_SAMPLES].t;
      const next = roadSamples[(i + 2) % ROAD_SAMPLES].t;
      const crossY = prev.z * next.x - prev.x * next.z; // signed turn rate
      roadSamples[i].curvature = crossY;
    }

    // Fast nearest-road query using coarse-to-fine search
    function queryNearestRoad(x, z) {
      let bestIdx = 0, bestD2 = Infinity;
      const step = 6;
      for (let i = 0; i < ROAD_SAMPLES; i += step) {
        const sp = roadSamples[i].p;
        const d2 = (x - sp.x) * (x - sp.x) + (z - sp.z) * (z - sp.z);
        if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
      }
      let refinedIdx = bestIdx;
      for (let o = -step; o <= step; o++) {
        const idx = (bestIdx + o + ROAD_SAMPLES) % ROAD_SAMPLES;
        const sp = roadSamples[idx].p;
        const d2 = (x - sp.x) * (x - sp.x) + (z - sp.z) * (z - sp.z);
        if (d2 < bestD2) { bestD2 = d2; refinedIdx = idx; }
      }
      const smp = roadSamples[refinedIdx];
      const dx = x - smp.p.x, dz = z - smp.p.z;
      const along = dx * smp.t.x + dz * smp.t.z;
      const lateral = dx * smp.right.x + dz * smp.right.z;
      const interpY = smp.p.y + along * smp.t.y;
      const tLen = Math.hypot(smp.t.x, smp.t.z) || 1;
      return {
        dist: Math.abs(lateral),
        signedLateral: lateral,
        roadY: interpY,
        tx: smp.t.x / tLen,
        tz: smp.t.z / tLen,
        rx: smp.right.x,
        rz: smp.right.z,
        s: smp.s + along,
        curvature: smp.curvature
      };
    }

    // =========================================================================
    // 4. REALISTIC MOUNTAIN TERRAIN HEIGHTFIELD + FAST 2D GRID CACHE
    // =========================================================================
    // Mountain massifs surrounding the loop & rising in the central interior basin
    const MASSIFS = [
      { x:   18, z:  -28, r: 165, h: 108, sharp: 1.35 }, // Central interior mountain peak
      { x: -395, z: -360, r: 270, h: 178, sharp: 1.45 }, // NW high alpine massif
      { x:  385, z: -375, r: 280, h: 186, sharp: 1.50 }, // NE dramatic summit ridge
      { x:  435, z:  165, r: 245, h: 162, sharp: 1.40 }, // SE cliff range behind hairpin
      { x: -375, z:  355, r: 275, h: 170, sharp: 1.38 }, // SW mountain formation
      { x:  135, z:  420, r: 230, h: 145, sharp: 1.30 }, // Southern barrier ridge
      { x:  -65, z: -425, r: 240, h: 158, sharp: 1.42 }, // Northern alpine wall
      { x: -125, z:  245, r: 120, h:  62, sharp: 1.25 }, // Mid-south foothill spur
      { x:  220, z:  -45, r: 110, h:  56, sharp: 1.25 }  // Eastern foothill shoulder
    ];

    function rawMountainHeight(x, z) {
      // Domain warp so ridges bend organically like real eroded mountain ranges
      const wx = x + (fbm2(x * 0.0028 + 3.1, z * 0.0028 + 8.4, 3) - 0.5) * 145.0;
      const wz = z + (fbm2(x * 0.0028 + 14.7, z * 0.0028 + 2.2, 3) - 0.5) * 145.0;

      const macroRidges = ridged2(wx * 0.0026 + 5.2, wz * 0.0026 + 1.9, 4);
      const secondaryRidges = ridged2(wx * 0.0068 + 11.4, wz * 0.0068 + 6.3, 3);
      const erosionDetail = fbm2(x * 0.018 + 2.7, z * 0.018 + 9.5, 3);

      let h = 14.0 + macroRidges * 46.0 + secondaryRidges * 22.0 + (erosionDetail - 0.5) * 12.0;

      // Sculpted mountain peaks with eroded flank ridges
      for (let i = 0; i < MASSIFS.length; i++) {
        const m = MASSIFS[i];
        const dx = (x - m.x) / m.r;
        const dz = (z - m.z) / m.r;
        const d2 = dx * dx + dz * dz;
        if (d2 < 1.35) {
          const d = Math.sqrt(d2);
          const falloff = Math.pow(Math.max(0.0, 1.0 - d / 1.16), m.sharp);
          const flankCarve = 0.68 + 0.48 * macroRidges + 0.22 * secondaryRidges;
          h += m.h * falloff * flankCarve;
        }
      }

      // Western alpine valley basin (echoing the left-flank valley in reference map)
      const lx = (x + 355) / 145, lz = (z - 25) / 195;
      const lakeD2 = lx * lx + lz * lz;
      if (lakeD2 < 1.5) {
        const dip = Math.pow(Math.max(0.0, 1.0 - lakeD2 / 1.5), 1.8);
        h = THREE.MathUtils.lerp(h, 4.5 + erosionDetail * 4.0, dip * 0.88);
      }

      // Subtle rocky crags at higher altitudes
      if (h > 65.0) {
        const cragFactor = THREE.MathUtils.smoothstep(h, 65.0, 145.0);
        h += (ridged2(x * 0.032, z * 0.032, 3) - 0.45) * 16.0 * cragFactor;
      }
      return h;
    }

    // ---- Island shaping: the 1 km mountain core keeps its character; beyond it the land relaxes into
    // a beach and then a shallow shelf that disappears under the sea.
    function coastMetric(x, z) {
      const ax = Math.abs(x) / 100, az = Math.abs(z) / 100;
      const a2 = ax * ax, b2 = az * az;
      return 100 * Math.pow(a2 * a2 * a2 + b2 * b2 * b2, 1 / 6);
    }

    function applyCoast(x, z, h, d) {
      if (d < COAST_START) return h;
      const wob = (fbm2(x * 0.0035 + 71.3, z * 0.0035 + 12.9, 3) - 0.5) * 120.0;
      const coastEnd = COAST_END + wob;
      const shore = SEA_LEVEL + 1.1 + (fbm2(x * 0.02 + 5.5, z * 0.02 + 1.1, 2) - 0.5) * 1.4;
      if (d <= coastEnd) {
        const t = smoothstep01(THREE.MathUtils.clamp((d - COAST_START) / (coastEnd - COAST_START), 0, 1));
        return THREE.MathUtils.lerp(h, shore, t);
      }
      const o = d - coastEnd;
      return shore - smoothstep01(Math.min(1, o / 90)) * 13.0 - o * 0.03;
    }

    // Bake a 401 x 401 terrain lookup grid (5m spacing across 2,000m) for ultra-fast sampling
    const GRID_N = 401;
    const GRID_CELL = MAP_SIZE / (GRID_N - 1);
    const gridHeight = new Float32Array(GRID_N * GRID_N);
    const gridRoadDist = new Float32Array(GRID_N * GRID_N);
    const gridSlope = new Float32Array(GRID_N * GRID_N);
    const ROAD_REACH = 350.0; // the road + its embankment never leave this square

    function bakeTerrainGrid() {
      for (let iz = 0; iz < GRID_N; iz++) {
        const z = -HALF_MAP + iz * GRID_CELL;
        for (let ix = 0; ix < GRID_N; ix++) {
          const x = -HALF_MAP + ix * GRID_CELL;
          const idx = iz * GRID_N + ix;
          const d = coastMetric(x, z);
          // Deep water far from land: the mountain function is irrelevant there
          const mH = applyCoast(x, z, d > COAST_END + 150.0 ? 0.0 : rawMountainHeight(x, z), d);

          let finalH = mH;
          let roadDist = 600.0;
          if (Math.abs(x) < ROAD_REACH && Math.abs(z) < ROAD_REACH) {
            const rq = queryNearestRoad(x, z);
            roadDist = rq.dist;
            // Blend mountain height smoothly into roadbed corridor:
            // - Inside TOTAL_HALF_W + 0.6m: sit slightly beneath roadbed so road surface sits cleanly on top
            // - 5.8m to 30m: smooth mountain cut-slope / embankment transition
            if (rq.dist < 44.0) {
              const roadSubY = rq.roadY - 0.14;
              // Uphill side gets a wider flat bench so mesh triangles can't cut across the road
              const flatW = TOTAL_HALF_W + (mH > rq.roadY ? 10.0 : 0.5);
              if (rq.dist <= flatW) {
                finalH = roadSubY;
              } else {
                const t = smoothstep01((rq.dist - flatW) / 27.5);
                // Slight natural roadside ditch / shoulder lip
                const ditch = Math.sin(Math.min(1.0, (rq.dist - TOTAL_HALF_W) / 4.0) * Math.PI) * -0.22;
                finalH = THREE.MathUtils.lerp(roadSubY, mH, t) + ditch * (1.0 - t);
              }
            }
          }
          gridHeight[idx] = finalH;
          gridRoadDist[idx] = roadDist;
        }
      }

      // Compute normalized slope [0..1] via central differences
      for (let iz = 0; iz < GRID_N; iz++) {
        const zm = Math.max(0, iz - 1), zp = Math.min(GRID_N - 1, iz + 1);
        for (let ix = 0; ix < GRID_N; ix++) {
          const xm = Math.max(0, ix - 1), xp = Math.min(GRID_N - 1, ix + 1);
          const dhx = (gridHeight[iz * GRID_N + xp] - gridHeight[iz * GRID_N + xm]) / (2 * GRID_CELL);
          const dhz = (gridHeight[zp * GRID_N + ix] - gridHeight[zm * GRID_N + ix]) / (2 * GRID_CELL);
          gridSlope[iz * GRID_N + ix] = Math.min(1.0, Math.hypot(dhx, dhz) * 1.05);
        }
      }
    }

    const _terrainOut = { y: 0, roadDist: 0, slope: 0 };
    function sampleTerrain(x, z, out = null) {
      const gx = THREE.MathUtils.clamp((x + HALF_MAP) / GRID_CELL, 0, GRID_N - 1.001);
      const gz = THREE.MathUtils.clamp((z + HALF_MAP) / GRID_CELL, 0, GRID_N - 1.001);
      const ix = Math.floor(gx), iz = Math.floor(gz);
      const fx = gx - ix, fz = gz - iz;

      const i00 = iz * GRID_N + ix;
      const i10 = i00 + 1;
      const i01 = i00 + GRID_N;
      const i11 = i01 + 1;

      const bilerp = (arr) =>
        (arr[i00] + (arr[i10] - arr[i00]) * fx) * (1 - fz) +
        (arr[i01] + (arr[i11] - arr[i01]) * fx) * fz;

      const r = out || { y: 0, roadDist: 0, slope: 0 };
      r.y = bilerp(gridHeight);
      r.roadDist = bilerp(gridRoadDist);
      r.slope = bilerp(gridSlope);
      return r;
    }

    // Allocation-free height lookup (used by shadow baking / placement loops)
    function terrainHeightFast(x, z) {
      const gx = THREE.MathUtils.clamp((x + HALF_MAP) / GRID_CELL, 0, GRID_N - 1.001);
      const gz = THREE.MathUtils.clamp((z + HALF_MAP) / GRID_CELL, 0, GRID_N - 1.001);
      const ix = Math.floor(gx), iz = Math.floor(gz);
      const fx = gx - ix, fz = gz - iz;
      const i = iz * GRID_N + ix;
      const a = gridHeight[i], b = gridHeight[i + 1], c = gridHeight[i + GRID_N], d = gridHeight[i + GRID_N + 1];
      return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
    }

    // Float texture holding (height, roadDist, slope) for the GPU: grass placement, water depth.
    function createFieldTexture() {
      const data = new Float32Array(GRID_N * GRID_N * 4);
      for (let i = 0; i < GRID_N * GRID_N; i++) {
        data[i * 4] = gridHeight[i];
        data[i * 4 + 1] = gridRoadDist[i];
        data[i * 4 + 2] = gridSlope[i];
      }
      const tex = new THREE.DataTexture(data, GRID_N, GRID_N, THREE.RGBAFormat, THREE.FloatType);
      tex.minFilter = THREE.NearestFilter;
      tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
      return tex;
    }

    function isInsideLake(x, z, margin = 1.0) {
      const lx = (x - LAKE_X) / (108 * margin), lz = (z - LAKE_Z) / (108 * 1.32 * margin);
      return lx * lx + lz * lz < 1.0;
    }

    // Land you can plant things on (not sea, not beach, not lake)
    function isDryLand(x, z, y, minAboveSea = 2.2) {
      if (y < SEA_LEVEL + minAboveSea) return false;
      if (isInsideLake(x, z, 1.18) && y < LAKE_LEVEL + 2.2) return false;
      return true;
    }

    // =========================================================================
    // 5. PACKED PROCEDURAL PBR SURFACE LIBRARY (256px/512px Mobile-Optimized)
    //    Matches the exact surface profiles of your uploaded PBR textures:
    //    asphalt, gravel_floor, grass_ground, forest_ground, rocky_ground, bark
    // =========================================================================
    function buildPackedSurface(type, maxAniso) {
      const W = 256, H = 256;
      const diffAO = new Uint8Array(W * H * 4);
      const norRough = new Uint8Array(W * H * 4);
      const hf = new Float32Array(W * H);

      const seeds = { asphalt: 11, gravel: 37, grass: 73, forest: 113, rocky: 157, sand: 191 };
      const seed = seeds[type] || 11;

      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const idx = y * W + x;
          const p4 = idx * 4;

          const c = tileFbm(u, v, 4, 4, seed);
          const f = tileFbm(u, v, 16, 3, seed + 301);
          const g = tileNoise(u, v, 64, seed + 709);
          let r = 100, gr = 100, b = 100, ao = 225, rough = 220, h = c * 0.5 + f * 0.3 + g * 0.2;

          if (type === 'asphalt') {
            const fleck = g > 0.92 ? 24 : (g < 0.08 ? -14 : 0);
            const bv = 52 + c * 22 + (f - 0.5) * 24 + fleck;
            r = bv; gr = bv + 1; b = bv + 4;
            ao = 210 + f * 40;
            rough = 198 + (0.5 - f) * 42 - fleck * 0.5;
            h = f * 0.6 + g * 0.4;
          } else if (type === 'gravel') {
            const pebble = tileNoise(u, v, 48, seed + 991);
            const warm = tileFbm(u, v, 6, 2, seed + 521);
            r = 122 + c * 36 + (pebble - 0.5) * 48 + warm * 14;
            gr = 104 + c * 30 + (pebble - 0.5) * 40 + warm * 8;
            b = 80 + c * 24 + (pebble - 0.5) * 34;
            ao = 170 + pebble * 80;
            rough = 212 + (1 - pebble) * 32;
            h = pebble * 0.55 + f * 0.30 + c * 0.15;
          } else if (type === 'grass') {
            const blade = tileNoise(u, v, 64, seed + 1103);
            const dry = tileFbm(u, v, 5, 3, seed + 1409);
            r = 68 + dry * 48 + (blade - 0.5) * 22;
            gr = 88 + c * 38 + (blade - 0.5) * 26 - dry * 10;
            b = 42 + dry * 18 + (f - 0.5) * 14;
            ao = 165 + f * 75;
            rough = 228 + (1 - blade) * 22;
            h = blade * 0.45 + f * 0.35 + c * 0.2;
          } else if (type === 'forest') {
            const twigs = tileNoise(u, v, 32, seed + 1801);
            r = 88 + c * 38 + (twigs - 0.5) * 34;
            gr = 70 + c * 28 + (twigs - 0.5) * 24;
            b = 50 + c * 18 + (f - 0.5) * 18;
            ao = 155 + f * 85;
            rough = 224 + (1 - f) * 24;
            h = c * 0.45 + twigs * 0.35 + g * 0.2;
          } else if (type === 'sand') {
            const ripple = tileNoise(u, v, 24, seed + 1301);
            const grain = tileNoise(u, v, 96, seed + 1709);
            r = 196 + c * 26 + (grain - 0.5) * 30 + ripple * 8;
            gr = 176 + c * 24 + (grain - 0.5) * 26 + ripple * 6;
            b = 132 + c * 20 + (grain - 0.5) * 22;
            ao = 190 + f * 55;
            rough = 232 + (1 - grain) * 16;
            h = ripple * 0.5 + grain * 0.3 + c * 0.2;
          } else {
            // Rocky mountain cliff / granite scree
            const strata = 0.5 + 0.5 * Math.sin((v * 8.0 + (c - 0.5) * 1.4) * Math.PI * 2);
            const crack = Math.abs(tileFbm(u, v, 8, 3, seed + 2207) - 0.5);
            const cMask = THREE.MathUtils.smoothstep(crack, 0.0, 0.075);
            const bv = 86 + c * 52 + strata * 22 + (g - 0.5) * 24;
            r = bv * 1.02 * (0.62 + 0.38 * cMask);
            gr = bv * 0.99 * (0.62 + 0.38 * cMask);
            b = bv * 0.96 * (0.62 + 0.38 * cMask);
            ao = (145 + c * 95) * (0.55 + 0.45 * cMask);
            rough = 196 + (1 - cMask) * 48;
            h = (c * 0.45 + strata * 0.25 + f * 0.3) * (0.6 + 0.4 * cMask);
          }

          hf[idx] = h;
          diffAO[p4]     = THREE.MathUtils.clamp(Math.round(r), 0, 255);
          diffAO[p4 + 1] = THREE.MathUtils.clamp(Math.round(gr), 0, 255);
          diffAO[p4 + 2] = THREE.MathUtils.clamp(Math.round(b), 0, 255);
          diffAO[p4 + 3] = THREE.MathUtils.clamp(Math.round(ao), 0, 255);
          norRough[p4 + 2] = THREE.MathUtils.clamp(Math.round(rough), 0, 255);
          norRough[p4 + 3] = 255;
        }
      }

      const nStrength = type === 'rocky' ? 4.4 : (type === 'asphalt' ? 2.4 : (type === 'sand' ? 1.4 : 3.2));
      for (let y = 0; y < H; y++) {
        const ym = (y - 1 + H) % H, yp = (y + 1) % H;
        for (let x = 0; x < W; x++) {
          const xm = (x - 1 + W) % W, xp = (x + 1) % W;
          const dx = (hf[y * W + xp] - hf[y * W + xm]) * nStrength;
          const dy = (hf[yp * W + x] - hf[ym * W + x]) * nStrength;
          const invL = 1.0 / Math.sqrt(dx * dx + dy * dy + 1.0);
          const p4 = (y * W + x) * 4;
          norRough[p4]     = Math.round((-dx * invL * 0.5 + 0.5) * 255);
          norRough[p4 + 1] = Math.round(( dy * invL * 0.5 + 0.5) * 255);
        }
      }

      const mkTex = (arr, srgb) => {
        const t = new THREE.DataTexture(arr, W, H, THREE.RGBAFormat);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.anisotropy = maxAniso;
        t.needsUpdate = true;
        return t;
      };
      // Average linear colour / luminance: used by the far terrain tier and to normalise near detail
      const toLin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      let sr = 0, sg = 0, sb = 0;
      for (let i = 0; i < W * H; i++) { sr += toLin(diffAO[i * 4]); sg += toLin(diffAO[i * 4 + 1]); sb += toLin(diffAO[i * 4 + 2]); }
      const n = W * H;
      const avg = new THREE.Vector3(sr / n * 0.92, sg / n * 0.92, sb / n * 0.92);
      const avgLum = (sr + sg + sb) / (3 * n);
      return { diffAO: mkTex(diffAO, true), norRough: mkTex(norRough, false), avg, avgLum };
    }

    function createBarkMaterial(kind, maxAniso) {
      const sz = 256;
      const colC = document.createElement('canvas');
      const norC = document.createElement('canvas');
      colC.width = norC.width = sz; colC.height = norC.height = sz;
      const cCtx = colC.getContext('2d'), nCtx = norC.getContext('2d');
      const cImg = cCtx.createImageData(sz, sz), nImg = nCtx.createImageData(sz, sz);
      const hf = new Float32Array(sz * sz);
      const seed = kind === 'birch' ? 911 : (kind === 'euc' ? 733 : 503);

      for (let y = 0; y < sz; y++) {
        const v = y / sz;
        for (let x = 0; x < sz; x++) {
          const u = x / sz;
          const idx = y * sz + x, p4 = idx * 4;
          const furrow = tileFbm(u * 2.5, v * 0.5, 6, 4, seed);
          const micro = tileNoise(u, v, 48, seed + 123);
          let r, g, b, h;
          if (kind === 'birch') {
            const lenticel = tileNoise(u * 0.5, v * 4.0, 12, seed + 311);
            const band = lenticel > 0.84 ? 0.35 : 1.0;
            const base = (182 + furrow * 42 + (micro - 0.5) * 18) * band;
            r = base; g = base * 0.97; b = base * 0.92;
            h = furrow * 0.5 + band * 0.3 + micro * 0.2;
          } else if (kind === 'euc') {
            const peel = tileFbm(u * 1.4, v * 0.4, 4, 3, seed + 409);
            r = 112 + peel * 54 + (micro - 0.5) * 18;
            g = 104 + peel * 48 + (micro - 0.5) * 16;
            b = 88  + peel * 40 + (micro - 0.5) * 14;
            h = furrow * 0.6 + peel * 0.4;
          } else {
            const base = 54 + furrow * 52 + (micro - 0.5) * 18;
            r = base * 1.12; g = base * 0.88; b = base * 0.68;
            h = furrow * 0.72 + micro * 0.28;
          }
          hf[idx] = h;
          cImg.data[p4] = Math.min(255, Math.max(0, r));
          cImg.data[p4 + 1] = Math.min(255, Math.max(0, g));
          cImg.data[p4 + 2] = Math.min(255, Math.max(0, b));
          cImg.data[p4 + 3] = 255;
        }
      }
      for (let y = 0; y < sz; y++) {
        const ym = (y - 1 + sz) % sz, yp = (y + 1) % sz;
        for (let x = 0; x < sz; x++) {
          const xm = (x - 1 + sz) % sz, xp = (x + 1) % sz;
          const dx = (hf[y * sz + xp] - hf[y * sz + xm]) * 3.8;
          const dy = (hf[yp * sz + x] - hf[ym * sz + x]) * 3.8;
          const invL = 1.0 / Math.sqrt(dx * dx + dy * dy + 1.0);
          const p4 = (y * sz + x) * 4;
          nImg.data[p4] = Math.round((-dx * invL * 0.5 + 0.5) * 255);
          nImg.data[p4 + 1] = Math.round((dy * invL * 0.5 + 0.5) * 255);
          nImg.data[p4 + 2] = Math.round((invL * 0.5 + 0.5) * 255);
          nImg.data[p4 + 3] = 255;
        }
      }
      cCtx.putImageData(cImg, 0, 0); nCtx.putImageData(nImg, 0, 0);
      const map = new THREE.CanvasTexture(colC);
      map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = maxAniso;
      const normalMap = new THREE.CanvasTexture(norC);
      normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping; normalMap.anisotropy = maxAniso;
      return new THREE.MeshStandardMaterial({
        map, normalMap, normalScale: new THREE.Vector2(1.1, 1.1),
        roughness: 0.92, metalness: 0.0, vertexColors: true
      });
    }

    // =========================================================================
    // 6. SHARED GLSL (NOISE, SEAMLESS ANTI-TILING SAMPLERS, PAINTED GROUND SHADOWS) + TERRAIN
    // =========================================================================
    // Anti-tiling: every texture is read through TWO lookups (a noise-warped one and a rotated /
    // re-scaled one) that are cross-faded by smooth world-space noise. There are no cell borders, so
    // there are no visible seams and the repeat pattern never lines up.
    const GLSL_LIB = /* glsl */ `
      #define AW_HALF ${HALF_MAP.toFixed(1)}
      #define AW_CELL ${GRID_CELL.toFixed(1)}
      #define AW_N ${GRID_N}
      #define AW_SEA ${SEA_LEVEL.toFixed(2)}
      #define AW_LAKE vec3(${LAKE_X.toFixed(1)}, ${LAKE_LEVEL.toFixed(2)}, ${LAKE_Z.toFixed(1)})

      float awHash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      vec2 awHash2(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }
      float awNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = awHash(i);
        float b = awHash(i + vec2(1.0, 0.0));
        float c = awHash(i + vec2(0.0, 1.0));
        float d = awHash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }
      float awFbm(vec2 p) {
        return 0.52 * awNoise(p) + 0.30 * awNoise(p * 2.05 + vec2(4.1, 1.9)) + 0.18 * awNoise(p * 4.17 + vec2(9.3, 6.4));
      }
      mat2 awRot(float a) {
        float c = cos(a), s = sin(a);
        return mat2(c, s, -s, c);
      }

      vec4 awTex(sampler2D t, vec2 uv, vec2 dx, vec2 dy) {
        vec2 wp = vec2(awNoise(uv * 0.17 + vec2(3.1, 1.7)), awNoise(uv * 0.17 + vec2(17.7, 9.3))) - 0.5;
        mat2 R = awRot(0.83);
        vec2 uvA = uv + wp * 1.6;
        vec2 uvB = R * uv * 0.57 + vec2(11.3, 7.9) - wp * 1.1;
        float m = smoothstep(0.30, 0.70, awNoise(uv * 0.09 + vec2(9.2, 4.4)));
        vec4 a = textureGrad(t, uvA, dx, dy);
        vec4 b = textureGrad(t, uvB, R * dx * 0.57, R * dy * 0.57);
        return mix(a, b, m);
      }
      // Cheap single lookup (distant ground): only the noise warp
      vec4 awTex1(sampler2D t, vec2 uv, vec2 dx, vec2 dy) {
        vec2 wp = vec2(awNoise(uv * 0.17 + vec2(3.1, 1.7)), awNoise(uv * 0.17 + vec2(17.7, 9.3))) - 0.5;
        return textureGrad(t, uv + wp * 1.6, dx, dy);
      }
      vec3 awUnpackN(vec2 rg) {
        vec2 xy = rg * 2.0 - 1.0;
        return vec3(xy, sqrt(max(0.001, 1.0 - clamp(dot(xy, xy), 0.0, 1.0))));
      }
      // xyz = tangent-space normal, w = roughness
      vec4 awNormRough(sampler2D t, vec2 uv, vec2 dx, vec2 dy) {
        vec2 wp = vec2(awNoise(uv * 0.17 + vec2(3.1, 1.7)), awNoise(uv * 0.17 + vec2(17.7, 9.3))) - 0.5;
        mat2 R = awRot(0.83);
        vec2 uvA = uv + wp * 1.6;
        vec2 uvB = R * uv * 0.57 + vec2(11.3, 7.9) - wp * 1.1;
        float m = smoothstep(0.30, 0.70, awNoise(uv * 0.09 + vec2(9.2, 4.4)));
        vec4 sA = textureGrad(t, uvA, dx, dy);
        vec4 sB = textureGrad(t, uvB, R * dx * 0.57, R * dy * 0.57);
        vec3 nA = awUnpackN(sA.rg);
        vec3 nB = awUnpackN(sB.rg);
        nB.xy = nB.xy * R;
        return vec4(normalize(mix(nA, nB, m)), mix(sA.b, sB.b, m));
      }

      // (height, roadDist, slope) at a world position - bilinear read of the baked terrain grid
      vec4 awFieldAt(sampler2D f, vec2 xz) {
        vec2 g = clamp((xz + vec2(AW_HALF)) / AW_CELL, vec2(0.0), vec2(float(AW_N) - 1.001));
        ivec2 i0 = ivec2(floor(g));
        vec2 fr = g - vec2(i0);
        vec4 a = texelFetch(f, i0, 0);
        vec4 b = texelFetch(f, i0 + ivec2(1, 0), 0);
        vec4 c = texelFetch(f, i0 + ivec2(0, 1), 0);
        vec4 d = texelFetch(f, i0 + ivec2(1, 1), 0);
        return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
      }

      // Meadow colour drift shared by the ground texture and the 3D grass blades
      vec3 awGrassTint(vec2 xz) {
        float patchN = awFbm(xz * 0.065 - vec2(5.4, 3.2));
        vec3 lush = vec3(0.26, 0.40, 0.16);
        vec3 dry = vec3(0.44, 0.43, 0.22);
        return mix(lush, dry, smoothstep(0.30, 0.78, patchN)) * 2.15;
      }

      // How much 3D grass / flowers may grow here (0..1). The ground texture covers everything else.
      float awGrassMask(vec2 xz, float y, float roadDist, float slope) {
        float cluster = smoothstep(0.30, 0.46, awFbm(xz * 0.055 + vec2(3.1, 7.4)));
        float rockish = smoothstep(0.30, 0.55, slope * 1.28);
        float alt = 1.0 - smoothstep(88.0, 112.0, y);
        float beach = smoothstep(AW_SEA + 2.2, AW_SEA + 4.0, y);
        float road = smoothstep(6.5, 11.5, roadDist);
        vec2 lk = (xz - AW_LAKE.xz) / vec2(130.0, 130.0 * 1.32);
        float lake = 1.0 - (1.0 - smoothstep(AW_LAKE.y, AW_LAKE.y + 1.8, y)) * (1.0 - smoothstep(0.9, 1.4, dot(lk, lk)));
        return (0.35 + 0.65 * cluster) * (1.0 - rockish) * alt * beach * road * lake;
      }
    `;

    const GLSL_SHADOW_PARS = /* glsl */ `
      uniform sampler2D uShadowTex;
      uniform vec3 uShadowInfo; // x,z = world origin of the painted shadow map, z = its size in metres
      float awGroundShade(vec2 xz) {
        vec2 uv = (xz - uShadowInfo.xy) / uShadowInfo.z;
        if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
        return texture2D(uShadowTex, uv).r;
      }
    `;

    // Uniforms every ground/prop material shares (one object, so one update reaches them all)
    function createSharedUniforms(shadowTex, shadowInfo, fieldTex, isMobile) {
      return {
        uShadowTex: { value: shadowTex },
        uShadowInfo: { value: shadowInfo },
        uField: { value: fieldTex },
        // Normal maps / micro detail fade in between these two camera distances (metres)
        uNearRange: { value: new THREE.Vector2(isMobile ? 16 : 22, isMobile ? 46 : 70) },
        uTime: { value: 0 }
      };
    }

    // Terrain material. `high`: full PBR (normal maps + fine detail ONLY near the camera, textured
    // everywhere else). `!high`: cheap Lambert for far tiers, still textured with the same grass/rock.
    function createTerrainMaterial(surfaces, shared, high) {
      const mat = high
        ? new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0.0 })
        : new THREE.MeshLambertMaterial({ color: 0xffffff });

      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uGrassDiffAO = { value: surfaces.grass.diffAO };
        shader.uniforms.uGrassNorRough = { value: surfaces.grass.norRough };
        shader.uniforms.uForestDiffAO = { value: surfaces.forest.diffAO };
        shader.uniforms.uGravelDiffAO = { value: surfaces.gravel.diffAO };
        shader.uniforms.uRockyDiffAO = { value: surfaces.rocky.diffAO };
        shader.uniforms.uRockyNorRough = { value: surfaces.rocky.norRough };
        shader.uniforms.uSandDiffAO = { value: surfaces.sand.diffAO };
        shader.uniforms.uAvgLum = { value: new THREE.Vector2(surfaces.grass.avgLum, surfaces.rocky.avgLum) };
        shader.uniforms.uAvgForest = { value: surfaces.forest.avg };
        shader.uniforms.uAvgGravel = { value: surfaces.gravel.avg };
        shader.uniforms.uAvgSand = { value: surfaces.sand.avg };
        shader.uniforms.uShadowTex = shared.uShadowTex;
        shader.uniforms.uShadowInfo = shared.uShadowInfo;
        shader.uniforms.uNearRange = shared.uNearRange;

        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `
            #include <common>
            attribute float aSlope;
            attribute float aRoadDist;
            varying vec3 vWPos;
            varying vec3 vWNormal;
            varying float vSlope;
            varying float vRoadDist;
          `)
          .replace('#include <worldpos_vertex>', `
            #include <worldpos_vertex>
            vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vWNormal = normalize(mat3(modelMatrix) * objectNormal);
            vSlope = aSlope;
            vRoadDist = aRoadDist;
          `);

        const biome = `
            vec2 xz = vWPos.xz;
            float camD = length(vWPos - cameraPosition);
            float nearW = 1.0 - smoothstep(uNearRange.x, uNearRange.y, camD);
            vec3 dPx = dFdx(vWPos);
            vec3 dPy = dFdy(vWPos);
            vec2 dXZx = dPx.xz;
            vec2 dXZy = dPy.xz;

            float macroN = awFbm(xz * 0.018 + vec2(2.3, 7.1));
            float fineN = awNoise(xz * 0.35);

            // Elevation & slope driven alpine biome weights. Noise in the slope test makes ragged,
            // natural cliff borders instead of smooth contour lines.
            float highAltRock = smoothstep(78.0, 128.0, vWPos.y);
            float rockW = clamp(smoothstep(0.30, 0.62, vSlope * 1.28 + (macroN - 0.48) * 0.45 + (fineN - 0.5) * 0.16) + highAltRock * 0.72, 0.0, 1.0);
            float roadShoulderW = (1.0 - smoothstep(4.8, 12.5, vRoadDist)) * (1.0 - rockW * 0.65);
            vec2 lk = vec2((vWPos.x - AW_LAKE.x) / 145.0, (vWPos.z - AW_LAKE.z) / 195.0);
            float lakeBankW = (1.0 - smoothstep(11.0, 15.5, vWPos.y)) * (1.0 - smoothstep(1.2, 1.9, dot(lk, lk)));
            float sandW = 1.0 - smoothstep(AW_SEA + 1.2, AW_SEA + 3.4, vWPos.y + (macroN - 0.5) * 1.8);
            float forestW = smoothstep(0.58, 0.76, awFbm(xz * 0.015 + vec2(7.3, 2.1))) * smoothstep(9.0, 22.0, vRoadDist);

            // Weights are applied one after another so they always add up to 1.
            float wRock = rockW;
            float wRem = 1.0 - wRock;
            float wSand = wRem * sandW; wRem -= wSand;
            float wGravel = wRem * clamp(roadShoulderW * 0.85 + lakeBankW * 0.72, 0.0, 1.0); wRem -= wGravel;
            float wForest = wRem * forestW; wRem -= wForest;
            float wGrass = wRem;

            vec3 triW = pow(abs(normalize(vWNormal)), vec3(4.0));
            triW /= (triW.x + triW.y + triW.z);
        `;

        const colourHigh = `
            vec3 gCol = vec3(0.0);
            float wSum = 0.0;

            if (wGrass > 0.01) {
              vec4 s = awTex(uGrassDiffAO, xz / 4.2, dXZx / 4.2, dXZy / 4.2);
              vec3 c = s.rgb * mix(0.72, 1.12, s.a);
              c = mix(c, c * awGrassTint(xz), 0.48);
              if (nearW > 0.02) {
                vec4 d = textureGrad(uGrassDiffAO, xz / 0.9, dXZx / 0.9, dXZy / 0.9);
                c *= mix(1.0, clamp(dot(d.rgb, vec3(0.3333)) / uAvgLum.x, 0.55, 1.6), nearW * 0.55);
              }
              gCol += c * wGrass; wSum += wGrass;
            }
            if (wForest > 0.01) {
              vec4 s = awTex(uForestDiffAO, xz / 4.6, dXZx / 4.6, dXZy / 4.6);
              gCol += s.rgb * mix(0.68, 1.10, s.a) * wForest; wSum += wForest;
            }
            if (wGravel > 0.01) {
              vec4 s = awTex(uGravelDiffAO, xz / 3.0, dXZx / 3.0, dXZy / 3.0);
              gCol += s.rgb * mix(0.72, 1.08, s.a) * mix(0.88, 1.10, fineN) * wGravel; wSum += wGravel;
            }
            if (wSand > 0.01) {
              vec4 s = awTex(uSandDiffAO, xz / 3.4, dXZx / 3.4, dXZy / 3.4);
              float wet = mix(0.55, 1.0, smoothstep(AW_SEA - 0.1, AW_SEA + 1.3, vWPos.y));
              gCol += s.rgb * mix(0.76, 1.1, s.a) * wet * wSand; wSum += wSand;
            }
            if (wRock > 0.01) {
              // Tri-planar so cliffs are not smeared. Side planes only where the surface is steep.
              vec4 sY = awTex(uRockyDiffAO, xz / 6.5, dXZx / 6.5, dXZy / 6.5);
              vec3 acc = sY.rgb * mix(0.62, 1.12, sY.a) * triW.y;
              float accW = triW.y;
              if (triW.x > 0.06) {
                vec4 s = awTex(uRockyDiffAO, vWPos.zy / 6.5, dPx.zy / 6.5, dPy.zy / 6.5);
                acc += s.rgb * mix(0.62, 1.12, s.a) * triW.x; accW += triW.x;
              }
              if (triW.z > 0.06) {
                vec4 s = awTex(uRockyDiffAO, vWPos.xy / 6.5, dPx.xy / 6.5, dPy.xy / 6.5);
                acc += s.rgb * mix(0.62, 1.12, s.a) * triW.z; accW += triW.z;
              }
              vec3 c = acc / accW;
              if (nearW > 0.02) {
                vec4 d = textureGrad(uRockyDiffAO, xz / 1.3, dXZx / 1.3, dXZy / 1.3);
                c *= mix(1.0, clamp(dot(d.rgb, vec3(0.3333)) / uAvgLum.y, 0.6, 1.5), nearW * 0.45);
              }
              c = mix(c, c * vec3(1.12, 1.10, 1.08), highAltRock * 0.55);
              gCol += c * wRock; wSum += wRock;
            }
            gCol /= max(wSum, 0.001);
        `;

        const colourFar = `
            vec3 gCol = vec3(0.0);
            float wSum = 0.0;
            if (wGrass > 0.01) {
              vec4 s = awTex1(uGrassDiffAO, xz / 4.2, dXZx / 4.2, dXZy / 4.2);
              vec3 c = s.rgb * mix(0.72, 1.12, s.a);
              gCol += mix(c, c * awGrassTint(xz), 0.48) * wGrass; wSum += wGrass;
            }
            gCol += uAvgForest * wForest + uAvgGravel * wGravel;
            if (wSand > 0.01) {
              float wet = mix(0.55, 1.0, smoothstep(AW_SEA - 0.1, AW_SEA + 1.3, vWPos.y));
              gCol += uAvgSand * wet * wSand;
            }
            wSum += wForest + wGravel + wSand;
            if (wRock > 0.01) {
              vec4 s = awTex1(uRockyDiffAO, xz / 6.5, dXZx / 6.5, dXZy / 6.5);
              vec3 c = s.rgb * mix(0.62, 1.12, s.a);
              gCol += mix(c, c * vec3(1.12, 1.10, 1.08), highAltRock * 0.55) * wRock; wSum += wRock;
            }
            gCol /= max(wSum, 0.001);
        `;

        const finish = `
            float under = 1.0 - smoothstep(AW_SEA - 5.0, AW_SEA + 0.2, vWPos.y);
            gCol = mix(gCol, gCol * vec3(0.55, 0.75, 0.80), under * 0.7);
            // Macro colour / moisture drift at several scales: nothing repeats at any distance
            gCol *= mix(0.84, 1.12, awFbm(xz * 0.008 + vec2(19.1, 4.7)));
            gCol *= mix(vec3(0.94, 1.0, 0.96), vec3(1.06, 1.0, 1.04), awNoise(xz * 0.0045 + vec2(1.3, 8.8)));
            float gShade = awGroundShade(xz);
            diffuseColor.rgb *= gCol;
        `;

        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `
            #include <common>
            uniform sampler2D uGrassDiffAO;
            uniform sampler2D uGrassNorRough;
            uniform sampler2D uForestDiffAO;
            uniform sampler2D uGravelDiffAO;
            uniform sampler2D uRockyDiffAO;
            uniform sampler2D uRockyNorRough;
            uniform sampler2D uSandDiffAO;
            uniform vec2 uAvgLum;
            uniform vec3 uAvgForest;
            uniform vec3 uAvgGravel;
            uniform vec3 uAvgSand;
            uniform vec2 uNearRange;
            varying vec3 vWPos;
            varying vec3 vWNormal;
            varying float vSlope;
            varying float vRoadDist;
            ${GLSL_SHADOW_PARS}
            ${GLSL_LIB}
          `)
          .replace('#include <map_fragment>', biome + (high ? colourHigh : colourFar) + finish)
          .replace('#include <lights_fragment_begin>', `
            #include <lights_fragment_begin>
            reflectedLight.directDiffuse *= gShade;
            reflectedLight.directSpecular *= gShade;
          `);

        if (high) {
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <roughnessmap_fragment>', `
              float roughnessFactor = roughness;
              vec3 bumpW = vec3(0.0);
              float rGround = 0.93;
              if (nearW > 0.01) {
                float rockWeight = wRock;
                if (rockWeight < 0.98) {
                  vec4 ng = awNormRough(uGrassNorRough, xz / 4.2, dXZx / 4.2, dXZy / 4.2);
                  bumpW += vec3(ng.x, 0.0, -ng.y) * (1.0 - rockWeight);
                  rGround = mix(rGround, ng.w, 0.6 * (1.0 - rockWeight));
                }
                if (rockWeight > 0.02) {
                  vec4 nY = awNormRough(uRockyNorRough, xz / 6.5, dXZx / 6.5, dXZy / 6.5);
                  vec3 b = vec3(nY.x, 0.0, -nY.y) * triW.y;
                  float r = nY.w * triW.y;
                  if (triW.x > 0.06) {
                    vec4 nX = awNormRough(uRockyNorRough, vWPos.zy / 6.5, dPx.zy / 6.5, dPy.zy / 6.5);
                    b += vec3(0.0, -nX.y, nX.x) * triW.x; r += nX.w * triW.x;
                  } else { r += nY.w * triW.x; }
                  if (triW.z > 0.06) {
                    vec4 nZ = awNormRough(uRockyNorRough, vWPos.xy / 6.5, dPx.xy / 6.5, dPy.xy / 6.5);
                    b += vec3(nZ.x, -nZ.y, 0.0) * triW.z; r += nZ.w * triW.z;
                  } else { r += nY.w * triW.z; }
                  bumpW += b * rockWeight * 1.25;
                  rGround = mix(rGround, clamp(r, 0.5, 1.0), rockWeight);
                }
              }
              roughnessFactor = clamp(rGround, 0.6, 0.98);
            `)
            .replace('#include <normal_fragment_maps>', `
              vec3 Nw = normalize(vWNormal + bumpW * nearW * 0.9);
              normal = normalize((viewMatrix * vec4(Nw, 0.0)).xyz);
            `);
        }
      };
      mat.customProgramCacheKey = () => (high ? 'mountain-terrain-high-v2' : 'mountain-terrain-far-v2');
      return mat;
    }

    // Build 16 x 16 modular chunked terrain (125m chunks over 2 km) with perimeter skirts.
    // Chunks that are deep under the sea are skipped entirely.
    function buildMountainTerrainChunks(scene, worldLOD, surfaces, shared, isMobile) {
      const terrainGroup = new THREE.Group();
      terrainGroup.name = 'MountainTerrain';
      scene.add(terrainGroup);

      const highMat = createTerrainMaterial(surfaces, shared, true);
      const farMat = createTerrainMaterial(surfaces, shared, false);

      const CHUNKS = 16;
      const chunkSize = MAP_SIZE / CHUNKS; // 125m
      const skirtDrop = 2.6;
      const tmp = { y: 0, roadDist: 0, slope: 0 };

      function buildChunkGeo(cx0, cz0, segs, withSkirt) {
        const g = new THREE.PlaneGeometry(chunkSize, chunkSize, segs, segs);
        g.deleteAttribute('uv');
        g.rotateX(-Math.PI / 2);
        const pos = g.attributes.position;
        const vCount = pos.count;
        const slopes = new Float32Array(vCount);
        const rDists = new Float32Array(vCount);
        const normals = new Float32Array(vCount * 3);

        const clearance = TOTAL_HALF_W + (chunkSize / segs) * 1.42; // one triangle diagonal
        const e = 3.0;
        for (let i = 0; i < vCount; i++) {
          const wx = cx0 + pos.getX(i), wz = cz0 + pos.getZ(i);
          sampleTerrain(wx, wz, tmp);
          let y = tmp.y;
          // The coarse grid can be off by a few metres near the road, so only run the exact query there
          if (tmp.roadDist < clearance + 6.0) {
            const rq = queryNearestRoad(wx, wz);
            if (rq.dist < clearance) y = Math.min(y, rq.roadY - 0.3);
          }
          pos.setY(i, y);
          slopes[i] = tmp.slope;
          rDists[i] = tmp.roadDist;

          // Normals from the shared height grid, so neighbouring chunks and LOD tiers shade identically
          const nx = terrainHeightFast(wx - e, wz) - terrainHeightFast(wx + e, wz);
          const nz = terrainHeightFast(wx, wz - e) - terrainHeightFast(wx, wz + e);
          const inv = 1.0 / Math.sqrt(nx * nx + 4 * e * e + nz * nz);
          normals[i * 3] = nx * inv; normals[i * 3 + 1] = 2 * e * inv; normals[i * 3 + 2] = nz * inv;
        }

        g.setAttribute('aSlope', new THREE.BufferAttribute(slopes, 1));
        g.setAttribute('aRoadDist', new THREE.BufferAttribute(rDists, 1));
        g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));

        if (!withSkirt) return g;

        // Downward perimeter skirt so adjacent LOD tiers never show hairline cracks
        const row = segs + 1;
        const edgeIndices = [];
        for (let i = 0; i < row; i++) edgeIndices.push(i);
        for (let i = 1; i < row; i++) edgeIndices.push(i * row + segs);
        for (let i = segs - 1; i >= 0; i--) edgeIndices.push(segs * row + i);
        for (let i = segs - 1; i >= 0; i--) edgeIndices.push(i * row);

        const sPos = [], sNor = [], sSlope = [], sRd = [], sIdx = [];
        for (let k = 0; k < edgeIndices.length; k++) {
          const vi = edgeIndices[k];
          const px = pos.getX(vi), py = pos.getY(vi), pz = pos.getZ(vi);
          sPos.push(px, py, pz, px, py - skirtDrop, pz);
          sNor.push(normals[vi * 3], normals[vi * 3 + 1], normals[vi * 3 + 2], normals[vi * 3], normals[vi * 3 + 1], normals[vi * 3 + 2]);
          sSlope.push(slopes[vi], slopes[vi]);
          sRd.push(rDists[vi], rDists[vi]);
          if (k < edgeIndices.length - 1) {
            const a = k * 2, b = a + 1, c = a + 2, d = a + 3;
            sIdx.push(a, b, c, b, d, c);
          }
        }
        const skirtGeo = new THREE.BufferGeometry();
        skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
        skirtGeo.setAttribute('normal', new THREE.Float32BufferAttribute(sNor, 3));
        skirtGeo.setAttribute('aSlope', new THREE.Float32BufferAttribute(sSlope, 1));
        skirtGeo.setAttribute('aRoadDist', new THREE.Float32BufferAttribute(sRd, 1));
        skirtGeo.setIndex(sIdx);

        const merged = BufferGeometryUtils.mergeGeometries([g, skirtGeo], false);
        g.dispose(); skirtGeo.dispose();
        return merged;
      }

      for (let gz = 0; gz < CHUNKS; gz++) {
        for (let gx = 0; gx < CHUNKS; gx++) {
          const cx0 = -HALF_MAP + (gx + 0.5) * chunkSize;
          const cz0 = -HALF_MAP + (gz + 0.5) * chunkSize;

          // Skip chunks that are entirely deep sea floor (the water plane hides them anyway)
          const hh = chunkSize * 0.5;
          const maxH = Math.max(
            terrainHeightFast(cx0, cz0), terrainHeightFast(cx0 - hh, cz0 - hh), terrainHeightFast(cx0 + hh, cz0 - hh),
            terrainHeightFast(cx0 - hh, cz0 + hh), terrainHeightFast(cx0 + hh, cz0 + hh)
          );
          if (maxH < SEA_LEVEL - 13.0) continue;

          const inner = coastMetric(cx0, cz0) < 640.0; // detailed core vs. coast & shallows
          const hiSeg = inner ? (isMobile ? 18 : 24) : (isMobile ? 8 : 12);
          const mdSeg = inner ? (isMobile ? 10 : 12) : 6;
          const loSeg = inner ? 6 : 4;

          const root = new THREE.Group();
          root.position.set(cx0, 0, cz0);

          const mHigh = new THREE.Mesh(buildChunkGeo(cx0, cz0, hiSeg, true), highMat);
          mHigh.receiveShadow = true; // only the car casts real shadows onto the ground
          const mMed = new THREE.Mesh(buildChunkGeo(cx0, cz0, mdSeg, true), farMat);
          const mLow = new THREE.Mesh(buildChunkGeo(cx0, cz0, loSeg, true), farMat);

          root.add(mHigh, mMed, mLow);
          terrainGroup.add(root);

          // Large distanceScale so mountain horizons stay solid across the whole island without popping out
          worldLOD.registerObject(root, {
            high: mHigh, medium: mMed, low: mLow,
            staticPosition: true,
            prioritizeTextures: false,
            distanceScale: isMobile ? 2.6 : 3.2
          });
        }
      }
      return terrainGroup;
    }

    // =========================================================================
    // 7. MODULAR 100m ROAD INTEGRATION ALONG THE CLOSED LOOP (~20 SECTIONS)
    //    Preserves mountain_road_100m_pbr proportions, PBR anti-tile shader,
    //    potholes, white markings & weathered W-beam steel guardrails!
    // =========================================================================
    function createCurvedRoadMaterial(surfaces, shared) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 1.0,
        metalness: 0.03,
        normalMap: surfaces.asphalt.norRough, // required: declares tbn & normalScale used below
        normalScale: new THREE.Vector2(0.85, 0.85)
      });

      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uAsphaltDiffAO   = { value: surfaces.asphalt.diffAO };
        shader.uniforms.uAsphaltNorRough = { value: surfaces.asphalt.norRough };
        shader.uniforms.uGravelDiffAO    = { value: surfaces.gravel.diffAO };
        shader.uniforms.uGravelNorRough  = { value: surfaces.gravel.norRough };
        shader.uniforms.uForestDiffAO    = { value: surfaces.forest.diffAO };
        shader.uniforms.uForestNorRough  = { value: surfaces.forest.norRough };
        shader.uniforms.uGrassDiffAO     = { value: surfaces.grass.diffAO };
        shader.uniforms.uRoadHalfW       = { value: ROAD_HALF_W };
        shader.uniforms.uShadowTex       = shared.uShadowTex;
        shader.uniforms.uShadowInfo      = shared.uShadowInfo;
        shader.uniforms.uNearRange       = shared.uNearRange;

        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `
            #include <common>
            attribute vec2 aRoadCoord;    // x = lateral offset (m), y = arc length s (m)
            attribute float aPotholeDepth;
            varying vec2 vRoadCoord;
            varying float vPotholeDepth;
            varying vec3 vRoadWPos;
          `)
          .replace('#include <worldpos_vertex>', `
            #include <worldpos_vertex>
            vRoadWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vRoadCoord = aRoadCoord;
            vPotholeDepth = aPotholeDepth;
          `);

        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `
            #include <common>
            uniform sampler2D uAsphaltDiffAO;
            uniform sampler2D uAsphaltNorRough;
            uniform sampler2D uGravelDiffAO;
            uniform sampler2D uGravelNorRough;
            uniform sampler2D uForestDiffAO;
            uniform sampler2D uForestNorRough;
            uniform sampler2D uGrassDiffAO;
            uniform float uRoadHalfW;
            uniform vec2 uNearRange;
            varying vec3 vRoadWPos;
            ${GLSL_SHADOW_PARS}
            ${GLSL_LIB}

            varying vec2 vRoadCoord;
            varying float vPotholeDepth;

            vec2 hash22R(vec2 p) {
              vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
              p3 += dot(p3, p3.yzx + 33.33);
              return fract((p3.xx + p3.yz) * p3.zy);
            }
            float vnR(vec2 p) {
              vec2 i = floor(p), f = fract(p);
              vec2 u = f * f * (3.0 - 2.0 * f);
              float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
              float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
              float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
              float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
              return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
            }
            float fbm3R(vec2 p) {
              return 0.5 * vnR(p) + 0.3 * vnR(p * 2.07 + vec2(1.7, 9.2)) + 0.2 * vnR(p * 4.13 + vec2(8.3, 2.8));
            }
            vec2 gRcDx;
            vec2 gRcDy;
            // Seamless two-tap anti-tiling lookups (see awTex) in road space
            vec4 sampleRoadAT(sampler2D tex, float scale) {
              return awTex(tex, vRoadCoord / scale, gRcDx / scale, gRcDy / scale);
            }
            vec3 sampleRoadATNorm(sampler2D tex, float scale, out float roughOut) {
              vec4 r = awNormRough(tex, vRoadCoord / scale, gRcDx / scale, gRcDy / scale);
              roughOut = r.w;
              return r.xyz;
            }
          `)
          .replace('#include <map_fragment>', `
            gRcDx = dFdx(vRoadCoord);
            gRcDy = dFdy(vRoadCoord);
            float gShade = awGroundShade(vRoadWPos.xz);
            vec2 rc = vRoadCoord;
            float ax = abs(rc.x);
            float macroN = fbm3R(rc * 0.14);
            float detailN = vnR(rc * 1.4);
            float edgeNoise = (macroN - 0.5) * 0.44 + (detailN - 0.5) * 0.15;
            float distFromAsphalt = (ax + edgeNoise) - uRoadHalfW;

            float shoulderBlend = smoothstep(-0.08, 0.24, distFromAsphalt);
            float vergeBlend    = smoothstep(0.68, 1.38, distFromAsphalt);

            vec3 surfaceCol = vec3(0.0);

            if (shoulderBlend < 0.995 || vPotholeDepth > 0.002) {
              vec4 aSample = sampleRoadAT(uAsphaltDiffAO, 2.2);
              vec3 asphaltCol = aSample.rgb * mix(0.84, 1.15, macroN) * mix(0.85, 1.05, aSample.a);

              // Longitudinal macro weather variation so 2km circuit never repeats
              asphaltCol *= mix(0.86, 1.12, vnR(vec2(rc.y * 0.025, rc.x * 0.12)));

              // Dual wheel-track wear darkening
              float t1 = exp(-pow((ax - 1.05) / 0.42, 2.0));
              float t2 = exp(-pow((ax - 2.45) / 0.42, 2.0));
              asphaltCol *= mix(1.0, 0.84, clamp(t1 + t2, 0.0, 1.0));

              // Cold-patch asphalt repairs
              vec2 pCell = floor(vec2(rc.x * 0.45, rc.y * 0.12));
              if (fract(sin(dot(pCell, vec2(41.3, 97.7))) * 43758.54) > 0.85 && ax < uRoadHalfW - 0.35) {
                vec2 lp = fract(vec2(rc.x * 0.45, rc.y * 0.12)) - 0.5;
                float warp = (detailN - 0.5) * 0.15;
                float pMask = 1.0 - smoothstep(0.24, 0.30, max(abs(lp.x) + warp, abs(lp.y) + warp));
                asphaltCol = mix(asphaltCol, asphaltCol * 0.62, pMask * 0.82);
              }

              // Tar-sealed fatigue cracks
              float crackZone = smoothstep(0.50, 0.74, vnR(rc * 0.11 + vec2(3.1, 7.4)));
              float ridge = abs(vnR(rc * 1.45 + detailN * 0.35) - 0.5);
              float crackLine = (1.0 - smoothstep(0.008, 0.025, ridge)) * crackZone;
              asphaltCol = mix(asphaltCol, vec3(0.035, 0.037, 0.042), crackLine * 0.82);

              // Conforming painted white edge lines & dashed center line directly in shader (zero z-fight!)
              float paintChip = vnR(rc * 7.5);
              float edgeLine = (1.0 - smoothstep(0.055, 0.078, abs(ax - 3.30))) * smoothstep(0.18, 0.42, paintChip);
              float dashPhase = fract(rc.y / 7.5);
              float centerDash = (1.0 - smoothstep(0.06, 0.082, ax)) * step(dashPhase, 0.40) * smoothstep(0.22, 0.45, paintChip);
              float marking = clamp(edgeLine + centerDash, 0.0, 1.0) * (1.0 - smoothstep(0.012, 0.032, vPotholeDepth));
              asphaltCol = mix(asphaltCol, vec3(0.84, 0.86, 0.84), marking * 0.88);

              surfaceCol = asphaltCol;
            }

            if (shoulderBlend > 0.005 || vPotholeDepth > 0.003) {
              vec4 gSample = sampleRoadAT(uGravelDiffAO, 1.9);
              vec3 gravelCol = gSample.rgb * mix(0.68, 1.08, gSample.a);
              vec4 fSample = sampleRoadAT(uForestDiffAO, 2.5);
              vec3 forestCol = fSample.rgb * mix(0.65, 1.08, fSample.a);

              if (vPotholeDepth > 0.003) {
                float phCore = smoothstep(0.025, 0.070, vPotholeDepth);
                float phRim  = smoothstep(0.004, 0.024, vPotholeDepth) * (1.0 - phCore);
                vec3 phInner = mix(gravelCol * 0.70, forestCol * 0.56, 0.45);
                surfaceCol = mix(surfaceCol, surfaceCol * 0.68 + gravelCol * 0.18, phRim * 0.85);
                surfaceCol = mix(surfaceCol, phInner, phCore * 0.94);
              }

              if (shoulderBlend > 0.005) {
                float dustEncroach = smoothstep(-0.55, 0.08, distFromAsphalt);
                vec3 roadEdge = mix(surfaceCol, mix(surfaceCol, gravelCol, 0.52), dustEncroach * 0.65);
                float stoneMix = smoothstep(0.32, 0.68, vnR(rc * 0.42 + vec2(11.2, 4.8)));
                vec3 shoulderMix = mix(gravelCol, forestCol, stoneMix * 0.62);
                if (vergeBlend > 0.005) {
                  vec4 grSample = sampleRoadAT(uGrassDiffAO, 2.8);
                  vec3 grassCol = grSample.rgb * mix(0.70, 1.08, grSample.a);
                  shoulderMix = mix(shoulderMix, grassCol, vergeBlend * 0.78);
                }
                surfaceCol = mix(roadEdge, shoulderMix, shoulderBlend);
              }
            }

            surfaceCol *= mix(1.0, 0.76, smoothstep(0.055, 0.090, vPotholeDepth));
            diffuseColor.rgb *= surfaceCol;
          `)
          .replace('#include <roughnessmap_fragment>', `
            float roughnessFactor = roughness;
            vec2 rcR = vRoadCoord;
            float axR = abs(rcR.x);
            float distR = (axR + (fbm3R(rcR * 0.14) - 0.5) * 0.44) - uRoadHalfW;
            float shBlendR = smoothstep(-0.08, 0.24, distR);

            float rAsphalt = 0.82, rGravel = 0.88;
            vec3 nAsphaltS = vec3(0.0, 0.0, 1.0);
            vec3 nGravelS  = vec3(0.0, 0.0, 1.0);
            float nearWR = 1.0 - smoothstep(uNearRange.x, uNearRange.y * 1.2, length(vViewPosition));
            if (shBlendR < 0.995 && nearWR > 0.01) {
              nAsphaltS = sampleRoadATNorm(uAsphaltNorRough, 2.2, rAsphalt);
              float t1R = exp(-pow((axR - 1.05) / 0.42, 2.0));
              float t2R = exp(-pow((axR - 2.45) / 0.42, 2.0));
              rAsphalt = clamp(rAsphalt - (t1R + t2R) * 0.12, 0.45, 0.98);
            }
            if ((shBlendR > 0.005 || vPotholeDepth > 0.02) && nearWR > 0.01) {
              nGravelS = sampleRoadATNorm(uGravelNorRough, 1.9, rGravel);
              rAsphalt = mix(rAsphalt, rGravel, smoothstep(0.025, 0.072, vPotholeDepth));
            }
            roughnessFactor *= mix(rAsphalt, rGravel, shBlendR);
          `)
          .replace('#include <normal_fragment_maps>', `
            vec3 mapN = normalize(mix(nAsphaltS, nGravelS, shBlendR));
            mapN.xy *= normalScale * nearWR;
            normal = normalize(tbn * mapN);
          `)
          .replace('#include <lights_fragment_begin>', `
            #include <lights_fragment_begin>
            reflectedLight.directDiffuse *= gShade;
            reflectedLight.directSpecular *= gShade;
          `);
      };
      mat.customProgramCacheKey = () => 'curved-mountain-road-v2';
      return mat;
    }

    function createGuardrailMaterials() {
      const sz = 128;
      const c = document.createElement('canvas'); c.width = c.height = sz;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#aeb6bf'; ctx.fillRect(0, 0, sz, sz);
      const rng = createRNG(404);
      for (let i = 0; i < 650; i++) {
        const v = 148 + Math.floor(rng() * 52);
        ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
        ctx.fillRect(rng() * sz, rng() * sz, 1 + rng() * 2.5, 1 + rng() * 2.5);
      }
      for (let i = 0; i < 32; i++) {
        ctx.fillStyle = 'rgba(116, 68, 38, 0.24)';
        ctx.beginPath(); ctx.arc(rng() * sz, rng() * sz, 1.5 + rng() * 4.5, 0, Math.PI * 2); ctx.fill();
      }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace;
      return {
        beam: new THREE.MeshStandardMaterial({ map: tex, color: 0xcbd2d9, metalness: 0.78, roughness: 0.45, side: THREE.DoubleSide }),
        post: new THREE.MeshStandardMaterial({ map: tex, color: 0x9aa3ad, metalness: 0.74, roughness: 0.56 }),
        reflector: new THREE.MeshBasicMaterial({ color: 0xffc83d })
      };
    }
    function buildModularRoadLoop(scene, worldLOD, surfaces, shared, isMobile) {
      const roadParent = new THREE.Group();
      roadParent.name = 'MountainRoadLoop';
      scene.add(roadParent);
      const railColliders = [];

      const NUM_SECTIONS = 20; // ~98m per modular section across the ~1,960m loop
      const sectionLen = ROAD_TOTAL_LENGTH / NUM_SECTIONS;

      const roadHighMat = createCurvedRoadMaterial(surfaces, shared);
      const roadMedMat  = new THREE.MeshLambertMaterial({ vertexColors: true });
      const roadLowMat  = new THREE.MeshLambertMaterial({ color: 0x3b3f46 });
      const railMats    = createGuardrailMaterials();

      // Deterministic potholes distributed organically along the 20 sections
      const rng = createRNG(9090);
      const potholes = [];
      for (let i = 0; i < 68; i++) {
        potholes.push({
          s: rng() * ROAD_TOTAL_LENGTH,
          lat: (rng() > 0.5 ? 1 : -1) * (0.9 + rng() * 2.0),
          rx: 0.34 + rng() * 0.34,
          rs: 0.48 + rng() * 0.48,
          depth: 0.048 + rng() * 0.044,
          seed: rng() * 25.0
        });
      }

      // Reusable W-beam guardrail profile from mountain_road_100m_pbr
      const wProfile = [
        [-0.015, 0.155], [0.038, 0.120], [0.042, 0.066], [-0.038, 0.020],
        [-0.038, -0.020], [0.042, -0.066], [0.038, -0.120], [-0.015, -0.155]
      ];
      const railOffset = ROAD_HALF_W + 0.42;
      const railHeight = 0.58;

      function sampleCrossOffset(lat, s, withPotholes) {
        const ax = Math.abs(lat);
        const normLane = Math.min(ax / ROAD_HALF_W, 1.0);
        let y = CROWN_HEIGHT * (1.0 - normLane * normLane);
        if (ax > ROAD_HALF_W) {
          const shDist = ax - ROAD_HALF_W;
          y -= Math.min(shDist * 0.055, 0.13);
        } else {
          const rut1 = Math.exp(-Math.pow((ax - 1.05) / 0.45, 2.0));
          const rut2 = Math.exp(-Math.pow((ax - 2.45) / 0.45, 2.0));
          y -= (rut1 + rut2) * 0.007;
        }
        let phDepth = 0.0;
        if (withPotholes && ax < ROAD_HALF_W - 0.15) {
          for (let i = 0; i < potholes.length; i++) {
            const p = potholes[i];
            let ds = s - p.s;
            if (ds > ROAD_TOTAL_LENGTH * 0.5) ds -= ROAD_TOTAL_LENGTH;
            if (ds < -ROAD_TOTAL_LENGTH * 0.5) ds += ROAD_TOTAL_LENGTH;
            if (Math.abs(ds) > p.rs * 1.4) continue;
            const dl = lat - p.lat;
            if (Math.abs(dl) > p.rx * 1.4) continue;
            const r2 = (dl / p.rx) ** 2 + (ds / p.rs) ** 2;
            if (r2 < 1.0) {
              const bowl = Math.pow(1.0 - r2, 1.4);
              phDepth = Math.max(phDepth, p.depth * bowl);
            }
          }
          y -= phDepth;
        }
        return { y, phDepth };
      }

      function buildRibbonGeometry(uStart, uEnd, segX, segZ, withPotholes, withVertexCol, origin) {
        const rows = segZ + 1, cols = segX + 1;
        const pos = new Float32Array(rows * cols * 3);
        const uv = new Float32Array(rows * cols * 2);
        const rCoord = new Float32Array(rows * cols * 2);
        const phArr = new Float32Array(rows * cols);
        const vCol = withVertexCol ? new Float32Array(rows * cols * 3) : null;
        const indices = [];

        for (let iz = 0; iz <= segZ; iz++) {
          const fz = iz / segZ;
          const uRaw = THREE.MathUtils.lerp(uStart, uEnd, fz);
          const u = ((uRaw % 1.0) + 1.0) % 1.0;
          const s = uRaw * ROAD_TOTAL_LENGTH;
          const pt = roadCurve.getPointAt(u);
          const tan = roadCurve.getTangentAt(u).normalize();
          const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();

          for (let ix = 0; ix <= segX; ix++) {
            const fx = ix / segX;
            const lat = (fx - 0.5) * 2.0 * TOTAL_HALF_W;
            const { y, phDepth } = sampleCrossOffset(lat, s, withPotholes);
            const wx = pt.x + right.x * lat;
            const wz = pt.z + right.z * lat;
            const wy = pt.y + y + 0.03;

            const vi = iz * cols + ix;
            pos[vi * 3]     = wx - origin.x;
            pos[vi * 3 + 1] = wy - origin.y;
            pos[vi * 3 + 2] = wz - origin.z;
            uv[vi * 2]      = fx;
            uv[vi * 2 + 1]  = s * 0.1;
            rCoord[vi * 2]  = lat;
            rCoord[vi * 2 + 1] = s;
            phArr[vi] = phDepth;

            if (withVertexCol) {
              const ax = Math.abs(lat);
              const isShoulder = ax > ROAD_HALF_W;
              const isLine = Math.abs(ax - 3.30) < 0.18;
              let cr = isShoulder ? 0.44 : 0.24;
              let cg = isShoulder ? 0.39 : 0.25;
              let cb = isShoulder ? 0.31 : 0.27;
              if (isLine) { cr = 0.78; cg = 0.80; cb = 0.78; }
              vCol[vi * 3] = cr; vCol[vi * 3 + 1] = cg; vCol[vi * 3 + 2] = cb;
            }
          }
        }

        for (let iz = 0; iz < segZ; iz++) {
          for (let ix = 0; ix < segX; ix++) {
            const a = iz * cols + ix;
            const b = a + 1;
            const c = a + cols;
            const d = c + 1;
            indices.push(a, b, c, b, d, c);
          }
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        geo.setAttribute('aRoadCoord', new THREE.BufferAttribute(rCoord, 2));
        geo.setAttribute('aPotholeDepth', new THREE.BufferAttribute(phArr, 1));
        if (withVertexCol) geo.setAttribute('color', new THREE.BufferAttribute(vCol, 3));
        geo.setIndex(indices);
        geo.computeVertexNormals();
        return geo;
      }

      // Build W-beam guardrail + I-beam posts along sides with steep downhill drop-offs
      function buildSectionGuardrails(uStart, uEnd, origin, highDetail) {
        const group = new THREE.Group();
        const beamGeos = [];
        const postGeos = [];
        const refGeos  = [];
        const segs = highDetail ? 36 : 16;

        [-1, 1].forEach((side) => {
          // Check whether this side of the section has a steep drop-off into a valley
          let dropScore = 0;
          for (let k = 0; k <= 6; k++) {
            const u = (((THREE.MathUtils.lerp(uStart, uEnd, k / 6)) % 1) + 1) % 1;
            const pt = roadCurve.getPointAt(u);
            const tan = roadCurve.getTangentAt(u).normalize();
            const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
            const outerT = sampleTerrain(pt.x + right.x * side * 12.0, pt.z + right.z * side * 12.0);
            if (outerT.y < pt.y - 1.4) dropScore++;
          }
          if (dropScore < 2) return; // Skip guardrail on uphill mountain rock cut-banks!

          // The guard rail is solid: a row of small circles (1 m apart) along the rail, same sides as the mesh
          if (highDetail) {
            const steps = Math.max(2, Math.round(((uEnd - uStart) * ROAD_TOTAL_LENGTH) / 1.0));
            for (let q = 0; q < steps; q++) {
              const uq = (((THREE.MathUtils.lerp(uStart, uEnd, q / steps)) % 1) + 1) % 1;
              const cp = roadCurve.getPointAt(uq);
              const ct = roadCurve.getTangentAt(uq).normalize();
              const lat = side * (railOffset + 0.08);
              railColliders.push({ type: 'circle', x: cp.x + (-ct.z) * lat, z: cp.z + ct.x * lat, r: 0.3 });
            }
          }

          const pCount = wProfile.length;
          const bPos = [], bUv = [], bIdx = [];

          for (let iz = 0; iz <= segs; iz++) {
            const fz = iz / segs;
            const uRaw = THREE.MathUtils.lerp(uStart, uEnd, fz);
            const u = ((uRaw % 1) + 1) % 1;
            const s = uRaw * ROAD_TOTAL_LENGTH;
            const pt = roadCurve.getPointAt(u);
            const tan = roadCurve.getTangentAt(u).normalize();
            const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();

            for (let ip = 0; ip < pCount; ip++) {
              const [px, py] = wProfile[ip];
              const lat = side * (railOffset - px);
              bPos.push(
                pt.x + right.x * lat - origin.x,
                pt.y + railHeight + py - origin.y,
                pt.z + right.z * lat - origin.z
              );
              bUv.push(s * 0.45, ip / (pCount - 1));
            }

            if (highDetail && iz % 2 === 0) {
              const pLat = side * (railOffset + 0.13);
              const postBox = new THREE.BoxGeometry(0.11, 0.82, 0.11);
              postBox.translate(
                pt.x + right.x * pLat - origin.x,
                pt.y + 0.34 - origin.y,
                pt.z + right.z * pLat - origin.z
              );
              postGeos.push(postBox);

              if (iz % 6 === 0) {
                const rBox = new THREE.BoxGeometry(0.06, 0.09, 0.06);
                rBox.translate(
                  pt.x + right.x * pLat - origin.x,
                  pt.y + 0.78 - origin.y,
                  pt.z + right.z * pLat - origin.z
                );
                refGeos.push(rBox);
              }
            }
          }

          for (let iz = 0; iz < segs; iz++) {
            for (let ip = 0; ip < pCount - 1; ip++) {
              const a = iz * pCount + ip;
              const b = (iz + 1) * pCount + ip;
              const c = (iz + 1) * pCount + ip + 1;
              const d = iz * pCount + ip + 1;
              if (side === 1) bIdx.push(a, b, d, b, c, d);
              else bIdx.push(a, d, b, b, d, c);
            }
          }

          const bg = new THREE.BufferGeometry();
          bg.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
          bg.setAttribute('uv', new THREE.Float32BufferAttribute(bUv, 2));
          bg.setIndex(bIdx);
          bg.computeVertexNormals();
          beamGeos.push(bg);
        });

        if (beamGeos.length > 0) {
          const mergedBeams = BufferGeometryUtils.mergeGeometries(beamGeos, false);
          beamGeos.forEach((g) => g.dispose());
          const bm = new THREE.Mesh(mergedBeams, railMats.beam);
          group.add(bm);
        }
        if (postGeos.length > 0) {
          const mergedPosts = BufferGeometryUtils.mergeGeometries(postGeos, false);
          postGeos.forEach((g) => g.dispose());
          const pm = new THREE.Mesh(mergedPosts, railMats.post);
          group.add(pm);
        }
        if (refGeos.length > 0) {
          const mergedRefs = BufferGeometryUtils.mergeGeometries(refGeos, false);
          refGeos.forEach((g) => g.dispose());
          group.add(new THREE.Mesh(mergedRefs, railMats.reflector));
        }
        return group;
      }

      for (let i = 0; i < NUM_SECTIONS; i++) {
        const uStart = i / NUM_SECTIONS;
        const uEnd   = (i + 1) / NUM_SECTIONS;
        const midU   = (uStart + uEnd) * 0.5;
        const origin = roadCurve.getPointAt(midU);

        const secRoot = new THREE.Group();
        secRoot.name = `RoadSection_${i}`;
        secRoot.position.copy(origin);

        // HIGH LOD: full anti-tile PBR road + potholes + markings + guardrails + posts
        const hiGroup = new THREE.Group();
        const hiMesh = new THREE.Mesh(
          buildRibbonGeometry(uStart, uEnd, isMobile ? 14 : 18, isMobile ? 42 : 58, true, false, origin),
          roadHighMat
        );
        hiMesh.receiveShadow = true;
        hiGroup.add(hiMesh, buildSectionGuardrails(uStart, uEnd, origin, true));

        // MEDIUM LOD: simplified geometry + vertex-colored Lambert road + simplified guardrail beam
        const medGroup = new THREE.Group();
        const medMesh = new THREE.Mesh(
          buildRibbonGeometry(uStart, uEnd, 8, 22, false, true, origin),
          roadMedMat
        );
        medGroup.add(medMesh, buildSectionGuardrails(uStart, uEnd, origin, false));

        // LOW LOD: ultra-lightweight road ribbon for distant overview / Camera A baseline
        const lowMesh = new THREE.Mesh(
          buildRibbonGeometry(uStart, uEnd, 3, 12, false, false, origin),
          roadLowMat
        );

        secRoot.add(hiGroup, medGroup, lowMesh);
        roadParent.add(secRoot);

        // High distanceScale keeps the full road loop intact with zero gaps
        worldLOD.registerObject(secRoot, {
          high: hiGroup, medium: medGroup, low: lowMesh,
          staticPosition: true,
          prioritizeTextures: false,
          distanceScale: 3.6
        });
      }
      return { group: roadParent, colliders: railColliders };
    }

    // =========================================================================
    // 8. TREES (4 SPECIES x 2 VARIANTS), BUSHES, ROCKS - detailed models, painted ground shadows
    // =========================================================================
    const _hsl = (h, s, l, a = 1) => `hsla(${h}, ${s}%, ${l}%, ${a})`;

    // Painted foliage card. Leaves are drawn back-to-front in three brightness passes so a single
    // alpha-tested quad already reads as a lit, layered clump of leaves.
    function createLeafCardTexture(kind) {
      const sz = 256;
      const c = document.createElement('canvas'); c.width = c.height = sz;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, sz, sz);
      const seeds = { pine: 333, oak: 111, birch: 555, euc: 222, bush: 444, bushFlower: 666, bushBerry: 777 };
      const rng = createRNG(seeds[kind] || 99);
      const cx = sz * 0.5, cy = sz * 0.5;
      ctx.lineCap = 'round';

      if (kind === 'pine') {
        // Drooping conifer fronds: a twig with paired needles that fan out and hang down
        for (let pass = 0; pass < 3; pass++) {
          const lumMul = [0.65, 0.95, 1.3][pass];
          for (let f = 0; f < 5; f++) {
            const dir = rng() > 0.5 ? 1 : -1;
            const sx = cx - dir * (10 + rng() * 30), sy = cy + (rng() - 0.5) * 70;
            const ang = (rng() - 0.5) * 0.9 + (dir > 0 ? 0 : Math.PI);
            const len = 70 + rng() * 40;
            ctx.strokeStyle = _hsl(30, 30, 18 * lumMul, 0.9); ctx.lineWidth = 1.8;
            ctx.beginPath(); ctx.moveTo(sx, sy);
            ctx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len + len * 0.12); ctx.stroke();
            for (let t = 0.08; t < 1.0; t += 0.035) {
              const px = sx + Math.cos(ang) * len * t, py = sy + Math.sin(ang) * len * t + len * 0.12 * t * t;
              const nl = (14 + 22 * Math.sin(Math.min(1, t * 1.15) * Math.PI) + rng() * 5) * (0.85 + 0.3 * rng());
              for (let s = -1; s <= 1; s += 2) {
                const na = ang + s * (1.0 + rng() * 0.35) + (s > 0 ? 0.55 : -0.2);
                ctx.strokeStyle = _hsl(112 + (rng() - 0.5) * 18, 38 + rng() * 8, (15 + rng() * 11) * lumMul);
                ctx.lineWidth = 1.5 + rng() * 0.6;
                ctx.beginPath(); ctx.moveTo(px, py);
                ctx.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl + nl * 0.45); ctx.stroke();
              }
            }
          }
        }
      } else {
        const P = {
          oak:        { hue: 96,  sat: 46, lum: 26, len: 24, wid: 14, count: 150, shape: 'oval' },
          birch:      { hue: 82,  sat: 52, lum: 33, len: 19, wid: 10, count: 190, shape: 'oval' },
          euc:        { hue: 128, sat: 26, lum: 31, len: 46, wid: 6,  count: 90,  shape: 'narrow' },
          bush:       { hue: 100, sat: 44, lum: 27, len: 20, wid: 11, count: 190, shape: 'oval' },
          bushFlower: { hue: 104, sat: 40, lum: 26, len: 20, wid: 11, count: 170, shape: 'oval' },
          bushBerry:  { hue: 108, sat: 38, lum: 25, len: 20, wid: 11, count: 170, shape: 'oval' }
        }[kind];
        const maxR = kind === 'euc' ? 84 : 96;
        for (let pass = 0; pass < 3; pass++) {
          const lumMul = [0.62, 0.92, 1.22][pass];
          for (let i = 0; i < P.count / 3; i++) {
            const a = rng() * Math.PI * 2;
            const r = maxR * Math.sqrt(rng()) * (0.8 + 0.2 * Math.sin(a * 3 + pass));
            const lx = cx + Math.cos(a) * r, ly = cy + Math.sin(a) * r;
            const rot = a + Math.PI * 0.5 + (rng() - 0.5) * 1.4;
            const len = P.len * (0.8 + rng() * 0.5), wid = P.wid * (0.8 + rng() * 0.45);
            ctx.save();
            ctx.translate(lx, ly); ctx.rotate(rot);
            const lum = (P.lum + (rng() - 0.5) * 8) * lumMul;
            const hue = P.hue + (rng() - 0.5) * 14;
            const g = ctx.createLinearGradient(0, 0, 0, -len);
            g.addColorStop(0, _hsl(hue, P.sat, lum * 0.72));
            g.addColorStop(1, _hsl(hue + 8, P.sat + 4, Math.min(62, lum * 1.3)));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(wid, -len * 0.5, 0, -len);
            ctx.quadraticCurveTo(-wid, -len * 0.5, 0, 0);
            ctx.fill();
            if (pass > 0) {
              ctx.strokeStyle = _hsl(hue, P.sat - 8, Math.min(70, lum * 1.55), 0.4);
              ctx.lineWidth = 0.8;
              ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -len * 0.88); ctx.stroke();
            }
            ctx.restore();
          }
        }
        // Blossoms / berries sprinkled over the top layer
        if (kind === 'bushFlower' || kind === 'bushBerry') {
          for (let i = 0; i < 46; i++) {
            const a = rng() * Math.PI * 2, r = 88 * Math.sqrt(rng());
            const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
            if (kind === 'bushFlower') {
              const col = i % 3 === 0 ? [330, 70, 82] : (i % 3 === 1 ? [345, 60, 76] : [52, 90, 80]);
              ctx.fillStyle = _hsl(col[0], col[1], col[2]);
              for (let p = 0; p < 5; p++) {
                const pa = (p / 5) * Math.PI * 2;
                ctx.beginPath(); ctx.arc(x + Math.cos(pa) * 3.4, y + Math.sin(pa) * 3.4, 2.7, 0, Math.PI * 2); ctx.fill();
              }
              ctx.fillStyle = _hsl(48, 95, 55); ctx.beginPath(); ctx.arc(x, y, 1.9, 0, Math.PI * 2); ctx.fill();
            } else {
              ctx.fillStyle = _hsl(i % 4 === 0 ? 22 : 355, 78, i % 4 === 0 ? 48 : 38);
              ctx.beginPath(); ctx.arc(x, y, 4.4, 0, Math.PI * 2); ctx.fill();
              ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.beginPath(); ctx.arc(x - 1.4, y - 1.4, 1.3, 0, Math.PI * 2); ctx.fill();
            }
          }
        }
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    }

    // Far-tier impostor: a painted tree silhouette with shaded crown
    function createTreeBillboardTexture(species) {
      const w = 160, h = 240;
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      const rng = createRNG(species.charCodeAt(0) * 97);
      const hBase = species === 'pine' ? 116 : (species === 'birch' ? 82 : (species === 'euc' ? 128 : 96));
      const sat = species === 'euc' ? 26 : 40;

      // Trunk
      const tg = ctx.createLinearGradient(w * 0.45, 0, w * 0.56, 0);
      if (species === 'birch') { tg.addColorStop(0, '#9a958a'); tg.addColorStop(1, '#d8d3c8'); }
      else { tg.addColorStop(0, '#30241a'); tg.addColorStop(1, '#5a4634'); }
      ctx.fillStyle = tg;
      ctx.fillRect(w * 0.46, h * 0.5, w * 0.075, h * 0.5);

      if (species === 'pine') {
        for (let t = 0; t < 7; t++) {
          const ty = h * (0.06 + t * 0.108);
          const tw = w * (0.12 + t * 0.062);
          const lum = 15 + t * 1.6;
          const g = ctx.createLinearGradient(w * 0.5 - tw, 0, w * 0.5 + tw, 0);
          g.addColorStop(0, _hsl(hBase, 36, lum * 0.8)); g.addColorStop(0.55, _hsl(hBase, 40, lum * 1.35)); g.addColorStop(1, _hsl(hBase, 36, lum * 0.7));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(w * 0.5, ty - 10);
          const n = 7;
          for (let i = 0; i <= n; i++) {
            const k = i / n;
            ctx.lineTo(w * 0.5 - tw + 2 * tw * k + (rng() - 0.5) * 3, ty + 34 + (i % 2) * 6);
          }
          ctx.closePath(); ctx.fill();
        }
      } else {
        const cxm = w * 0.5, cym = h * (species === 'euc' ? 0.30 : 0.36);
        const rx = w * (species === 'birch' ? 0.28 : 0.38), ry = h * (species === 'euc' ? 0.22 : 0.3);
        for (let i = 0; i < 90; i++) {
          const a = rng() * Math.PI * 2, r = Math.sqrt(rng());
          const px = cxm + Math.cos(a) * rx * r, py = cym + Math.sin(a) * ry * r;
          const rad = 9 + rng() * 14;
          const light = 0.5 + 0.5 * (-Math.sin(a) * r) * 0.9 + (rng() - 0.5) * 0.25;
          ctx.fillStyle = _hsl(hBase + (rng() - 0.5) * 12, sat, 17 + light * 24);
          ctx.beginPath(); ctx.arc(px, py, rad, 0, Math.PI * 2); ctx.fill();
        }
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 2;
      return tex;
    }

    // Camera-facing leaf-card material (ONLY individual foliage cards rotate to face the camera).
    // Extra per-card AO (aShade) and a per-tree hue drift so no two trees look identical.
    function createCameraFacingFoliageMat(texture) {
      const mat = new THREE.MeshLambertMaterial({ map: texture, alphaTest: 0.42, side: THREE.FrontSide });
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `
            #include <common>
            attribute vec3 aAnchor;
            attribute vec2 aLeafTransform;
            attribute vec3 aCrownNormal;
            attribute float aShade;
            varying float vLeafShade;
            varying vec3 vLeafTint;
          `)
          .replace('#include <beginnormal_vertex>', `
            vec3 objectNormal = normalize(aCrownNormal);
          `)
          .replace('#include <begin_vertex>', `
            vec3 transformed = vec3(0.0);
          `)
          .replace('#include <project_vertex>', `
            vec4 mvPosition = modelViewMatrix * vec4(aAnchor, 1.0);
            float cR = cos(aLeafTransform.y);
            float sR = sin(aLeafTransform.y);
            vec2 rotQ = vec2(position.x * cR - position.y * sR, position.x * sR + position.y * cR) * aLeafTransform.x;
            mvPosition.xy += rotQ;
            gl_Position = projectionMatrix * mvPosition;
            vLeafShade = aShade;
            float th = fract(sin(dot(modelMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
            vLeafTint = vec3(1.0 + (th - 0.5) * 0.24, 1.0 + (th - 0.5) * 0.05, 1.0 - (th - 0.5) * 0.22);
          `);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `
            #include <common>
            varying float vLeafShade;
            varying vec3 vLeafTint;
          `)
          .replace('#include <map_fragment>', `
            #include <map_fragment>
            diffuseColor.rgb *= vLeafTint * vLeafShade;
          `);
      };
      mat.customProgramCacheKey = () => 'tree-camera-facing-leaves-v2';
      return mat;
    }

    // ---- geometry helpers ------------------------------------------------------------------
    // Tapered, bent tube with (optionally) a vertex-colour AO ramp. Radial normals => smooth shading.
    function makeTube(points, radii, radSegs, shadeFn) {
      const rings = points.length;
      const pos = [], nor = [], uv = [], col = [], idx = [];
      const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), tmp = new THREE.Vector3();
      const prevN = new THREE.Vector3();
      const uRep = Math.max(1, Math.round(Math.max(...radii) * Math.PI * 2 / 0.9));
      let vAcc = 0;
      for (let i = 0; i < rings; i++) {
        const a = points[Math.max(0, i - 1)], b = points[Math.min(rings - 1, i + 1)];
        T.subVectors(b, a).normalize();
        if (i === 0) {
          tmp.set(Math.abs(T.y) > 0.9 ? 1 : 0, Math.abs(T.y) > 0.9 ? 0 : 1, 0);
          N.crossVectors(T, tmp).normalize();
        } else {
          N.copy(prevN).addScaledVector(T, -prevN.dot(T)).normalize();
        }
        prevN.copy(N);
        B.crossVectors(T, N);
        if (i > 0) vAcc += points[i].distanceTo(points[i - 1]) / 1.6;
        const shade = shadeFn ? shadeFn(points[i], i / (rings - 1)) : 1.0;
        for (let j = 0; j <= radSegs; j++) {
          const ang = (j / radSegs) * Math.PI * 2;
          const cs = Math.cos(ang), sn = Math.sin(ang);
          const dx = N.x * cs + B.x * sn, dy = N.y * cs + B.y * sn, dz = N.z * cs + B.z * sn;
          pos.push(points[i].x + dx * radii[i], points[i].y + dy * radii[i], points[i].z + dz * radii[i]);
          nor.push(dx, dy, dz);
          uv.push((j / radSegs) * uRep, vAcc);
          col.push(shade, shade, shade);
        }
      }
      const rowLen = radSegs + 1;
      for (let i = 0; i < rings - 1; i++) {
        for (let j = 0; j < radSegs; j++) {
          const a = i * rowLen + j, b = a + 1, c = a + rowLen, d = c + 1;
          idx.push(a, b, c, b, d, c);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      return g;
    }

    // Quad cards that always face the camera (see createCameraFacingFoliageMat)
    function buildCardGeometry(cards, crownCenter, boundRadius) {
      const q = cards.length;
      const pos = new Float32Array(q * 12), uv = new Float32Array(q * 8);
      const anc = new Float32Array(q * 12), trf = new Float32Array(q * 8);
      const cnr = new Float32Array(q * 12), shd = new Float32Array(q * 4);
      const idx = [];
      const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
      const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let i = 0; i < q; i++) {
        const c = cards[i];
        for (let k = 0; k < 4; k++) {
          const vi = i * 4 + k;
          pos[vi * 3] = corners[k][0]; pos[vi * 3 + 1] = corners[k][1];
          uv[vi * 2] = uvs[k][0]; uv[vi * 2 + 1] = uvs[k][1];
          anc[vi * 3] = c.pos.x; anc[vi * 3 + 1] = c.pos.y; anc[vi * 3 + 2] = c.pos.z;
          trf[vi * 2] = c.size; trf[vi * 2 + 1] = c.roll;
          cnr[vi * 3] = c.normal.x; cnr[vi * 3 + 1] = c.normal.y; cnr[vi * 3 + 2] = c.normal.z;
          shd[vi] = c.shade;
        }
        const b = i * 4;
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('aAnchor', new THREE.BufferAttribute(anc, 3));
      g.setAttribute('aLeafTransform', new THREE.BufferAttribute(trf, 2));
      g.setAttribute('aCrownNormal', new THREE.BufferAttribute(cnr, 3));
      g.setAttribute('aShade', new THREE.BufferAttribute(shd, 1));
      g.setIndex(idx);
      g.boundingSphere = new THREE.Sphere(crownCenter.clone(), boundRadius);
      return g;
    }

    const TREE_SPECS = {
      pine:  { height: 13.5, baseR: 0.34, crownR: 3.4 },
      oak:   { height: 10.5, baseR: 0.42, crownR: 4.4 },
      birch: { height: 11.2, baseR: 0.22, crownR: 2.7 },
      euc:   { height: 14.5, baseR: 0.30, crownR: 3.6 }
    };

    // One tree model. Returns shared geometry for the 3 LOD tiers + data for shadows/collision.
    function buildTreePrototype(species, variant, barkMats, leafMats, billboardMats) {
      const rng = createRNG(species.charCodeAt(0) * 131 + 17 + variant * 7919);
      const spec = TREE_SPECS[species];
      const isPine = species === 'pine', isBirch = species === 'birch', isEuc = species === 'euc';
      const height = spec.height * (variant === 0 ? 0.95 : 1.07);
      const baseR = spec.baseR * (variant === 0 ? 1.0 : 1.12);
      const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

      const trunkGeos = [];
      const cards = [];
      const trunkShade = (p, t) => THREE.MathUtils.lerp(0.58, 1.0, THREE.MathUtils.clamp(p.y / 3.5, 0, 1));
      const limbShade = () => 0.92;

      // Main trunk: slight S-curve, root flare at the base
      const lean = V3((rng() - 0.5) * 0.9, 0, (rng() - 0.5) * 0.9);
      const trunkTop = isPine ? height * 0.97 : (isEuc ? height * 0.9 : height * (isBirch ? 0.82 : 0.58));
      const nR = 8;
      const tPts = [], tRad = [];
      for (let i = 0; i < nR; i++) {
        const t = i / (nR - 1);
        const y = -0.4 + (trunkTop + 0.4) * t;
        const wobble = Math.sin(t * 5.0 + variant) * 0.12 * (isPine ? 0.4 : 1.0);
        tPts.push(V3(lean.x * t * t + wobble, y, lean.z * t * t + wobble * 0.7));
        let r = baseR * (1.0 - t * (isPine ? 0.86 : 0.7));
        if (i === 0) r = baseR * 1.6;           // buried root flare
        else if (i === 1) r = baseR * 1.28;     // visible flare at ground level
        tRad.push(Math.max(0.03, r));
      }
      trunkGeos.push(makeTube(tPts, tRad, 8, trunkShade));
      const trunkAt = (y) => {
        const t = THREE.MathUtils.clamp((y + 0.4) / (trunkTop + 0.4), 0, 1);
        return V3(lean.x * t * t, y, lean.z * t * t);
      };

      const crownCenter = V3(lean.x, height * (isPine ? 0.56 : (isEuc ? 0.76 : 0.72)), lean.z);
      const addCard = (p, size, rollRange, shade) => {
        const n = p.clone().sub(crownCenter);
        if (isPine) n.y *= 0.45;
        if (n.lengthSq() < 0.01) n.set(0, 1, 0);
        n.normalize();
        n.y = Math.max(0.12, n.y);
        cards.push({
          pos: p, size, normal: n.normalize(),
          roll: isPine ? (rng() - 0.5) * 0.7 : rng() * Math.PI * 2,
          shade
        });
      };

      if (isPine) {
        // Whorls of drooping branches with needle fronds; shorter and higher towards the top
        const whorls = 11;
        for (let w = 0; w < whorls; w++) {
          const t = w / (whorls - 1);
          const y = height * (0.24 + t * 0.72);
          const count = Math.round(THREE.MathUtils.lerp(6, 3, t));
          const len = THREE.MathUtils.lerp(3.5, 0.6, Math.pow(t, 0.85)) * (0.9 + rng() * 0.2);
          const off = rng() * 6.28;
          const root = trunkAt(y);
          for (let b = 0; b < count; b++) {
            const a = off + (b / count) * Math.PI * 2 + (rng() - 0.5) * 0.5;
            const dx = Math.cos(a), dz = Math.sin(a);
            const droop = 0.16 + 0.1 * (1 - t);
            const p1 = V3(root.x + dx * len * 0.5, y + 0.04, root.z + dz * len * 0.5);
            const p2 = V3(root.x + dx * len, y - len * droop, root.z + dz * len);
            if (t < 0.8) trunkGeos.push(makeTube([root.clone(), p1, p2], [0.075 * (1 - t * 0.5), 0.05, 0.014], 4, limbShade));
            const sz = (2.6 - t * 1.4) * (0.9 + rng() * 0.25);
            addCard(p2.clone().lerp(root, 0.22), sz, 0, 0.9 + rng() * 0.2);
            addCard(p1.clone().add(V3((rng() - 0.5) * 0.3, 0.1, (rng() - 0.5) * 0.3)), sz * 0.85, 0, 0.8 + rng() * 0.15);
          }
          addCard(V3(root.x + (rng() - 0.5) * 0.4, y + 0.2, root.z + (rng() - 0.5) * 0.4), (2.0 - t * 0.9), 0, 0.72);
        }
        addCard(V3(lean.x, height * 1.0, lean.z), 1.5, 0, 1.05);
      } else {
        // Broadleaf / eucalypt: main limbs spread from the trunk top, each with secondary twigs
        const limbs = isBirch ? 5 : (isEuc ? 4 : 5);
        const aBase = rng() * 6.28;
        for (let b = 0; b < limbs; b++) {
          const a = aBase + (b / limbs) * Math.PI * 2 + (rng() - 0.5) * 0.5;
          const y0 = trunkTop * (isBirch ? 0.45 + rng() * 0.4 : 0.82 + rng() * 0.18);
          const start = trunkAt(Math.min(y0, trunkTop));
          const reach = spec.crownR * (isBirch ? 0.55 : 0.8) * (0.85 + rng() * 0.3);
          const rise = height * (isBirch ? 0.28 : (isEuc ? 0.24 : 0.2)) * (0.7 + rng() * 0.5);
          const dx = Math.cos(a), dz = Math.sin(a);
          const mid = V3(start.x + dx * reach * 0.45, start.y + rise * 0.55, start.z + dz * reach * 0.45);
          const end = V3(start.x + dx * reach, start.y + rise, start.z + dz * reach);
          const r0 = baseR * (isBirch ? 0.34 : 0.5);
          trunkGeos.push(makeTube([start, mid, end], [r0, r0 * 0.62, r0 * 0.2], 5, limbShade));
          // secondary twigs
          const twigs = isBirch ? 3 : 4;
          for (let s = 0; s < twigs; s++) {
            const f = 0.35 + (s / twigs) * 0.6;
            const sp = mid.clone().lerp(end, f);
            const ta = a + (rng() - 0.5) * 2.2;
            const tl = reach * (0.3 + rng() * 0.25);
            const tp = V3(sp.x + Math.cos(ta) * tl, sp.y + 0.4 + rng() * (isEuc ? 0.4 : 0.9), sp.z + Math.sin(ta) * tl);
            trunkGeos.push(makeTube([sp, sp.clone().lerp(tp, 0.55).add(V3(0, 0.15, 0)), tp], [r0 * 0.3, r0 * 0.19, 0.03], 4, limbShade));
            const cs = (isBirch ? 2.1 : (isEuc ? 2.6 : 2.9)) * (0.85 + rng() * 0.4);
            addCard(tp, cs, 0, 0.82 + rng() * 0.3);
            addCard(tp.clone().lerp(sp, 0.45).add(V3((rng() - 0.5) * 0.8, -0.1 + rng() * 0.5, (rng() - 0.5) * 0.8)), cs * 0.9, 0, 0.7 + rng() * 0.25);
          }
          addCard(end.clone().add(V3(0, 0.5, 0)), (isBirch ? 2.4 : 3.2) * (0.9 + rng() * 0.3), 0, 0.95);
        }
        // Interior fill so the crown is dense but darker inside (cheap ambient occlusion)
        const fill = isBirch ? 7 : 11;
        for (let i = 0; i < fill; i++) {
          const a = rng() * 6.28, rr = spec.crownR * 0.65 * Math.sqrt(rng());
          const p = crownCenter.clone().add(V3(Math.cos(a) * rr, (rng() - 0.35) * spec.crownR * 0.8, Math.sin(a) * rr));
          addCard(p, (isBirch ? 2.2 : 3.0) * (0.85 + rng() * 0.3), 0, 0.5 + rng() * 0.2);
        }
        addCard(V3(lean.x * 0.8, trunkTop + height * 0.16, lean.z * 0.8), isBirch ? 2.3 : 3.1, 0, 1.1);
      }

      const hiTrunkGeo = BufferGeometryUtils.mergeGeometries(trunkGeos, false);
      trunkGeos.forEach((g) => g.dispose());

      // Medium tier: one cheap tube + half the cards
      const medTrunkGeo = makeTube(
        [V3(0, -0.3, 0), V3(lean.x * 0.25, trunkTop * 0.5, lean.z * 0.25), V3(lean.x, trunkTop, lean.z)],
        [baseR * 1.15, baseR * 0.6, baseR * 0.22], 4, null
      );
      const radius = height * 0.72;
      const hiLeafGeo = buildCardGeometry(cards, crownCenter, radius);
      const medLeafGeo = buildCardGeometry(cards.filter((_, i) => i % 2 === 0).map((c) => ({ ...c, size: c.size * 1.25 })), crownCenter, radius);

      const barkMat = isBirch ? barkMats.birch : (isEuc ? barkMats.euc : barkMats.brown);
      const bbGeo = new THREE.PlaneGeometry(height * 0.74, height * 1.1);
      bbGeo.translate(0, height * 0.52, 0);

      return {
        hiTrunkGeo, medTrunkGeo, hiLeafGeo, medLeafGeo, bbGeo,
        barkMat,
        leafMat: leafMats[species],
        bbMat: billboardMats[species],
        height, species, baseR, crownR: spec.crownR
      };
    }

    // =========================================================================
    // 9. BUSHES (3 KINDS) AND GEOLOGICAL ROCKS (6 TYPES)
    // =========================================================================
    function buildBushPrototype(kind, seed, leafMats) {
      const rng = createRNG(seed);
      const lobeGeos = [];
      const medGeos = [];
      const cards = [];
      const tint = { leafy: [0.30, 0.46, 0.20], flower: [0.28, 0.44, 0.22], berry: [0.27, 0.42, 0.19] }[kind];
      const lobes = 5 + Math.floor(rng() * 3);
      for (let i = 0; i < lobes; i++) {
        const a = (i / lobes) * Math.PI * 2 + rng() * 0.6;
        const rr = i === 0 ? 0 : 0.35 + rng() * 0.45;
        const r = (i === 0 ? 0.78 : 0.5) * (0.85 + rng() * 0.4);
        const cx = Math.cos(a) * rr, cz = Math.sin(a) * rr, cy = r * 0.62 + rng() * 0.2;
        for (const [detail, arr] of [[2, lobeGeos], [1, medGeos]]) {
          const g = new THREE.IcosahedronGeometry(r, detail);
          const p = g.attributes.position;
          const col = new Float32Array(p.count * 3);
          for (let v = 0; v < p.count; v++) {
            const x = p.getX(v), y = p.getY(v), z = p.getZ(v);
            const n = 1 + fbm3(x * 2.2 + cx, y * 2.2, z * 2.2 + cz, seed + 3, 2) * 0.22;
            p.setXYZ(v, x * n + cx, Math.max(-r * 0.25, y * n) * 0.82 + cy, z * n + cz);
            const h = THREE.MathUtils.clamp((y / r) * 0.5 + 0.5, 0, 1);
            const shade = THREE.MathUtils.lerp(0.4, 1.0, h) * (0.9 + 0.1 * fbm3(x * 4, y * 4, z * 4, seed, 2));
            col[v * 3] = tint[0] * shade; col[v * 3 + 1] = tint[1] * shade; col[v * 3 + 2] = tint[2] * shade;
          }
          g.setAttribute('color', new THREE.BufferAttribute(col, 3));
          g.deleteAttribute('uv');
          g.computeVertexNormals();
          arr.push(g);
        }
        // leaf cards on the lobe surface
        const cc = new THREE.Vector3(cx, cy, cz);
        for (let k = 0; k < 4; k++) {
          const d = new THREE.Vector3(rng() - 0.5, rng() * 0.9, rng() - 0.5).normalize();
          const pos = cc.clone().addScaledVector(d, r * 0.95);
          cards.push({ pos, size: 0.95 + rng() * 0.55, normal: d.clone().setY(Math.max(0.2, d.y)).normalize(), roll: rng() * 6.28, shade: 0.75 + rng() * 0.35 });
        }
      }
      // Merge only geometry that has identical attributes
      const hi = BufferGeometryUtils.mergeGeometries(lobeGeos, false);
      const med = BufferGeometryUtils.mergeGeometries(medGeos, false);
      lobeGeos.forEach((g) => g.dispose()); medGeos.forEach((g) => g.dispose());
      const cardGeo = buildCardGeometry(cards, new THREE.Vector3(0, 0.6, 0), 1.7);
      const leafMat = leafMats[kind];
      return { hi, med, cardGeo, leafMat, radius: 1.0 };
    }

    function createGeologicalRockGeo({ seed, radius, scaleVec, detail, planeCuts, cutStrength, ridgedAmp, mossTop, strata = 0, cracks = 0, columns = false }) {
      const rng = createRNG(seed);
      const base = new THREE.IcosahedronGeometry(1.0, detail);
      base.deleteAttribute('uv'); base.deleteAttribute('normal');
      const welded = BufferGeometryUtils.mergeVertices(base, 1e-4);
      base.dispose();

      const pos = welded.attributes.position;
      const vCount = pos.count;
      const planes = [];
      for (let i = 0; i < planeCuts; i++) {
        const theta = rng() * Math.PI * 2;
        const cosP = rng() * 2 - 1;
        const sinP = Math.sqrt(Math.max(0, 1 - cosP * cosP));
        planes.push({ nx: sinP * Math.cos(theta), ny: cosP, nz: sinP * Math.sin(theta), dist: 0.64 + rng() * 0.34 });
      }
      if (columns) {
        // Basalt: hexagon-ish vertical facets
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + rng() * 0.3;
          planes.push({ nx: Math.cos(a), ny: 0, nz: Math.sin(a), dist: 0.7 + rng() * 0.08 });
        }
      }

      const cavity = new Float32Array(vCount);
      for (let i = 0; i < vCount; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        for (let p = 0; p < planes.length; p++) {
          const pl = planes[p];
          const d = x * pl.nx + y * pl.ny + z * pl.nz;
          if (d > pl.dist) {
            const ex = (d - pl.dist) * cutStrength;
            x -= pl.nx * ex; y -= pl.ny * ex; z -= pl.nz * ex;
          }
        }
        const n = fbm3(x * 1.8 + 4.1, y * 1.8 + 7.2, z * 1.8 + 2.3, seed + 17, 3);
        const n2 = fbm3(x * 5.5 + 1.7, y * 5.5 + 3.3, z * 5.5 + 9.1, seed + 41, 2);
        let fac = (Math.hypot(x, y, z) + n * ridgedAmp + n2 * ridgedAmp * 0.28) / (Math.hypot(x, y, z) || 1);
        if (cracks > 0) {
          const cr = 1 - Math.abs(fbm3(x * 3.2 + 8.8, y * 3.2 + 2.2, z * 3.2 + 5.5, seed + 77, 2) * 2);
          const groove = THREE.MathUtils.smoothstep(cr, 0.82, 0.97);
          fac *= 1 - groove * cracks;
          cavity[i] = groove;
        }
        if (strata > 0) {
          // terraced ledges: layered rock steps
          const sy = y * 3.4;
          const stepY = Math.floor(sy) + THREE.MathUtils.smoothstep(sy - Math.floor(sy), 0.7, 1.0);
          y += (stepY / 3.4 - y) * strata;
        }
        x *= fac * scaleVec[0] * radius;
        y *= fac * scaleVec[1] * radius;
        z *= fac * scaleVec[2] * radius;
        pos.setXYZ(i, x, y, z);
        cavity[i] = Math.max(cavity[i], THREE.MathUtils.clamp(0.5 - n * 1.6, 0, 1) * 0.6);
      }

      welded.computeVertexNormals();
      const nor = welded.attributes.normal;
      const colors = new Float32Array(vCount * 3);
      let maxR = 0, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < vCount; i++) {
        const ny = nor.getY(i);
        const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
        maxR = Math.max(maxR, Math.hypot(px, pz));
        minY = Math.min(minY, py); maxY = Math.max(maxY, py);
        const topShade = THREE.MathUtils.lerp(0.66, 1.06, THREE.MathUtils.clamp(ny * 0.5 + 0.5, 0, 1)) * (1 - cavity[i] * 0.45);
        let cr = topShade, cg = topShade, cb = topShade;
        if (mossTop > 0) {
          const m = THREE.MathUtils.smoothstep(ny + (fbm3(px * 2, py * 2, pz * 2, seed, 2)) * 0.25, 0.42, 0.80) * mossTop;
          cr = THREE.MathUtils.lerp(cr, 0.34 * topShade, m);
          cg = THREE.MathUtils.lerp(cg, 0.52 * topShade, m);
          cb = THREE.MathUtils.lerp(cb, 0.22 * topShade, m);
        }
        // sparse lichen patches
        const lich = THREE.MathUtils.smoothstep(fbm3(px * 3.1 + 5, py * 3.1, pz * 3.1 + 2, seed + 9, 2), 0.35, 0.55);
        cr = THREE.MathUtils.lerp(cr, cr * 1.18, lich * 0.4); cg = THREE.MathUtils.lerp(cg, cg * 1.12, lich * 0.4); cb = THREE.MathUtils.lerp(cb, cb * 0.7, lich * 0.4);
        colors[i * 3] = cr; colors[i * 3 + 1] = cg; colors[i * 3 + 2] = cb;
      }
      welded.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      welded.userData.footRadius = maxR;
      welded.userData.height = maxY - minY;
      return welded;
    }

    // Rock material: world-space tri-planar mapping (no stretched UVs, matches the terrain's rock),
    // normal mapping only close to the camera.
    function createRockMaterial(surfaces, shared) {
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.02, vertexColors: true });
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uRockyDiffAO = { value: surfaces.rocky.diffAO };
        shader.uniforms.uRockyNorRough = { value: surfaces.rocky.norRough };
        shader.uniforms.uNearRange = shared.uNearRange;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `
            #include <common>
            varying vec3 vRockPos;
            varying vec3 vRockNrm;
          `)
          .replace('#include <worldpos_vertex>', `
            #include <worldpos_vertex>
            vRockPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vRockNrm = normalize(mat3(modelMatrix) * objectNormal);
          `);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `
            #include <common>
            uniform sampler2D uRockyDiffAO;
            uniform sampler2D uRockyNorRough;
            uniform vec2 uNearRange;
            varying vec3 vRockPos;
            varying vec3 vRockNrm;
            ${GLSL_LIB}
          `)
          .replace('#include <map_fragment>', `
            vec3 rN = normalize(vRockNrm);
            vec3 rW = pow(abs(rN), vec3(4.0));
            rW /= (rW.x + rW.y + rW.z);
            vec3 dPx = dFdx(vRockPos);
            vec3 dPy = dFdy(vRockPos);
            float rNear = 1.0 - smoothstep(uNearRange.x * 0.8, uNearRange.y * 0.9, length(vViewPosition));
            vec4 tY = awTex(uRockyDiffAO, vRockPos.xz / 3.2, dPx.xz / 3.2, dPy.xz / 3.2);
            vec3 rAcc = tY.rgb * mix(0.62, 1.12, tY.a) * rW.y;
            float rAccW = rW.y;
            if (rW.x > 0.06) { vec4 s = awTex(uRockyDiffAO, vRockPos.zy / 3.2, dPx.zy / 3.2, dPy.zy / 3.2); rAcc += s.rgb * mix(0.62, 1.12, s.a) * rW.x; rAccW += rW.x; }
            if (rW.z > 0.06) { vec4 s = awTex(uRockyDiffAO, vRockPos.xy / 3.2, dPx.xy / 3.2, dPy.xy / 3.2); rAcc += s.rgb * mix(0.62, 1.12, s.a) * rW.z; rAccW += rW.z; }
            diffuseColor.rgb *= (rAcc / rAccW) * 1.55;
          `)
          .replace('#include <normal_fragment_maps>', `
            if (rNear > 0.01) {
              vec3 bump = vec3(0.0);
              vec4 nY = awNormRough(uRockyNorRough, vRockPos.xz / 3.2, dPx.xz / 3.2, dPy.xz / 3.2);
              bump += vec3(nY.x, 0.0, -nY.y) * rW.y;
              if (rW.x > 0.06) { vec4 nX = awNormRough(uRockyNorRough, vRockPos.zy / 3.2, dPx.zy / 3.2, dPy.zy / 3.2); bump += vec3(0.0, -nX.y, nX.x) * rW.x; }
              if (rW.z > 0.06) { vec4 nZ = awNormRough(uRockyNorRough, vRockPos.xy / 3.2, dPx.xy / 3.2, dPy.xy / 3.2); bump += vec3(nZ.x, -nZ.y, 0.0) * rW.z; }
              vec3 Nw = normalize(rN + bump * 1.1 * rNear);
              normal = normalize((viewMatrix * vec4(Nw, 0.0)).xyz);
            }
          `);
      };
      mat.customProgramCacheKey = () => 'mountain-rock-triplanar-v1';
      return mat;
    }


    // =========================================================================
    // 10. GPU-PLACED GRASS + FLOWER FIELDS (ONLY AROUND THE CAMERA; FAR GROUND = TEXTURE)
    // =========================================================================
    // Nothing is stored per blade on the CPU. A fixed ring of instances is re-mapped by the vertex
    // shader onto the world cells around the camera (toroidal wrap), so as the car drives the grass
    // "scrolls" with zero CPU work. Height / slope / road distance come from the baked float field,
    // the same masks the ground texture uses, so real grass only grows where the ground is grassy.
    function createGrassBladeTexture() {
      const w = 256, h = 256;
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      const rng = createRNG(7701);
      const blades = 46;
      for (let i = 0; i < blades; i++) {
        const t = i / (blades - 1);
        const bx = 20 + t * (w - 40) + (rng() - 0.5) * 10;
        const centre = 1 - Math.abs(t - 0.5) * 1.3;
        const tipY = h * (0.06 + (1 - centre) * 0.3 + rng() * 0.16);
        const lean = (bx - w / 2) * 0.5 + (rng() - 0.5) * 50;
        const wd = 4.5 + rng() * 4.5;
        const hue = 88 + rng() * 34;
        const dry = rng() < 0.12;
        const g = ctx.createLinearGradient(bx, h, bx + lean, tipY);
        if (dry) {
          g.addColorStop(0, _hsl(48, 40, 22)); g.addColorStop(1, _hsl(50, 50, 52));
        } else {
          g.addColorStop(0, _hsl(hue + 8, 44, 12 + rng() * 5));
          g.addColorStop(0.5, _hsl(hue, 48, 27 + rng() * 6));
          g.addColorStop(1, _hsl(hue - 12, 56, 46 + rng() * 10));
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(bx - wd * 0.5, h);
        ctx.quadraticCurveTo(bx + lean * 0.3 - wd * 0.35, (h + tipY) * 0.55, bx + lean, tipY);
        ctx.quadraticCurveTo(bx + lean * 0.3 + wd * 0.35, (h + tipY) * 0.55, bx + wd * 0.5, h);
        ctx.closePath(); ctx.fill();
        // bright mid-rib
        ctx.strokeStyle = 'rgba(255,255,220,0.16)'; ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.moveTo(bx, h); ctx.quadraticCurveTo(bx + lean * 0.3, (h + tipY) * 0.55, bx + lean, tipY + 6); ctx.stroke();
      }
      // a few seed heads
      for (let i = 0; i < 4; i++) {
        const sx = 60 + rng() * 136, top = 20 + rng() * 40;
        ctx.strokeStyle = _hsl(60, 30, 40); ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.moveTo(sx, h); ctx.quadraticCurveTo(sx + (rng() - 0.5) * 20, h * 0.5, sx + (rng() - 0.5) * 24, top); ctx.stroke();
        ctx.fillStyle = _hsl(52, 45, 58);
        ctx.beginPath(); ctx.ellipse(sx + (rng() - 0.5) * 24, top, 2.6, 8, 0, 0, Math.PI * 2); ctx.fill();
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    }

    const FLOWER_FRAMES = 6;
    function createFlowerAtlas() {
      const fw = 96, fh = 192;
      const c = document.createElement('canvas'); c.width = fw * FLOWER_FRAMES; c.height = fh;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      const rng = createRNG(5150);
      const petals = (x, y, n, len, wid, hue, sat, lum, rot = 0) => {
        for (let i = 0; i < n; i++) {
          const a = rot + (i / n) * Math.PI * 2;
          ctx.save(); ctx.translate(x, y); ctx.rotate(a);
          const g = ctx.createLinearGradient(0, 0, 0, -len);
          g.addColorStop(0, _hsl(hue, sat, lum * 0.78)); g.addColorStop(1, _hsl(hue, sat, Math.min(96, lum * 1.12)));
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.ellipse(0, -len * 0.55, wid, len * 0.55, 0, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
      };
      for (let f = 0; f < FLOWER_FRAMES; f++) {
        const ox = f * fw, cx = ox + fw / 2;
        const headY = 34 + rng() * 6;
        // stem + two leaves
        ctx.strokeStyle = _hsl(105, 42, 26); ctx.lineWidth = 3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(cx, fh); ctx.quadraticCurveTo(cx + 5, fh * 0.55, cx, headY + 8); ctx.stroke();
        ctx.fillStyle = _hsl(108, 45, 30);
        for (const s of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(cx, fh - 26 - (s > 0 ? 18 : 0));
          ctx.quadraticCurveTo(cx + s * 24, fh - 54 - (s > 0 ? 18 : 0), cx + s * 30, fh - 74 - (s > 0 ? 18 : 0));
          ctx.quadraticCurveTo(cx + s * 12, fh - 46 - (s > 0 ? 18 : 0), cx, fh - 26 - (s > 0 ? 18 : 0)); ctx.fill();
        }
        if (f === 0) { // daisy
          petals(cx, headY, 14, 22, 3.6, 55, 12, 96);
          ctx.fillStyle = _hsl(46, 95, 52); ctx.beginPath(); ctx.arc(cx, headY, 6.5, 0, Math.PI * 2); ctx.fill();
        } else if (f === 1) { // poppy
          petals(cx, headY, 5, 21, 11, 4, 82, 46, 0.3);
          ctx.fillStyle = _hsl(300, 20, 12); ctx.beginPath(); ctx.arc(cx, headY, 4.8, 0, Math.PI * 2); ctx.fill();
        } else if (f === 2) { // cornflower
          petals(cx, headY, 11, 21, 3.4, 224, 70, 56);
          petals(cx, headY, 8, 11, 2.6, 232, 72, 36, 0.2);
        } else if (f === 3) { // buttercup
          petals(cx, headY, 5, 16, 8.2, 50, 96, 54, 0.2);
          ctx.fillStyle = _hsl(42, 90, 40); ctx.beginPath(); ctx.arc(cx, headY, 3.6, 0, Math.PI * 2); ctx.fill();
        } else if (f === 4) { // lavender spike
          ctx.strokeStyle = _hsl(105, 38, 28); ctx.lineWidth = 3;
          for (let i = 0; i < 17; i++) {
            const y = headY - 12 + i * 6.2;
            for (const s of [-1, 1]) {
              ctx.fillStyle = _hsl(268 + (i % 3) * 5, 55, 48 + (i % 4) * 4);
              ctx.beginPath(); ctx.ellipse(cx + s * 4.4, y, 4.4, 3.6, s * 0.5, 0, Math.PI * 2); ctx.fill();
            }
          }
        } else { // pink cosmos
          petals(cx, headY, 8, 23, 7, 330, 74, 70, 0.1);
          ctx.fillStyle = _hsl(48, 95, 55); ctx.beginPath(); ctx.arc(cx, headY, 4.4, 0, Math.PI * 2); ctx.fill();
        }
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    }

    // Crossed vertical quads (visible from every side) - positions only; the shader does the rest
    function createCrossedQuadGeometry(width, height, quads) {
      const pos = [], uv = [], idx = [];
      for (let q = 0; q < quads; q++) {
        const a = (q / quads) * Math.PI;
        const dx = Math.cos(a) * width * 0.5, dz = Math.sin(a) * width * 0.5;
        const b = q * 4;
        pos.push(-dx, 0, -dz, dx, 0, dz, dx, height, dz, -dx, height, -dz);
        uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      return g;
    }

    // kind: 'grass' | 'flower'
    function createVegetationField(kind, shared, texture, cfg) {
      const { radius, cell, perCell, width, height, quads } = cfg;
      const W = Math.ceil((radius * 2) / cell);
      const geo = createCrossedQuadGeometry(width, height, quads);
      const instanceGeo = new THREE.InstancedBufferGeometry();
      instanceGeo.index = geo.index;
      instanceGeo.setAttribute('position', geo.attributes.position);
      instanceGeo.setAttribute('uv', geo.attributes.uv);
      instanceGeo.instanceCount = W * W * perCell;
      instanceGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

      const mat = new THREE.MeshLambertMaterial({
        map: texture, alphaTest: kind === 'grass' ? 0.42 : 0.5, side: THREE.DoubleSide
      });
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uField = shared.uField;
        shader.uniforms.uTime = shared.uTime;
        shader.uniforms.uShadowTex = shared.uShadowTex;
        shader.uniforms.uShadowInfo = shared.uShadowInfo;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `
            #include <common>
            #define AW_W ${W}
            #define AW_K ${perCell}
            #define AW_RADIUS ${radius.toFixed(1)}
            #define AW_CELLSIZE ${cell.toFixed(3)}
            #define AW_FRAMES ${FLOWER_FRAMES}
            #define AW_IS_FLOWER ${kind === 'flower' ? 1 : 0}
            uniform sampler2D uField;
            uniform float uTime;
            varying vec3 vGrassTint;
            varying float vGShade;
            ${GLSL_SHADOW_PARS}
            ${GLSL_LIB}
          `)
          .replace('#include <beginnormal_vertex>', `
            vec3 objectNormal = vec3(0.0, 1.0, 0.0);
          `)
          .replace('#include <project_vertex>', `
            int cellIdx = gl_InstanceID / AW_K;
            int kIdx = gl_InstanceID - cellIdx * AW_K;
            int cxi = cellIdx - (cellIdx / AW_W) * AW_W;
            int czi = cellIdx / AW_W;
            vec2 camCell = floor(cameraPosition.xz / AW_CELLSIZE);
            vec2 org = camCell - float(AW_W / 2);
            vec2 wcell = org + mod(vec2(float(cxi), float(czi)) - org, float(AW_W));
            vec2 h2 = awHash2(wcell + float(kIdx) * 37.17 + 0.31);
            vec2 gxz = (wcell + h2) * AW_CELLSIZE;

            float dist = length(gxz - cameraPosition.xz);
            float fade = 1.0 - smoothstep(AW_RADIUS * 0.55, AW_RADIUS, dist);
            vec4 fld = awFieldAt(uField, gxz);
            float mask = awGrassMask(gxz, fld.x, fld.y, fld.z);
            float rnd = awHash(wcell * 1.37 + float(kIdx) * 5.71 + 11.3);

            #if AW_IS_FLOWER
              float patchN = awFbm(gxz * 0.045 + vec2(31.7, 8.3));
              float zone = smoothstep(0.50, 0.64, patchN);
              mask *= zone * 0.9 + 0.025;
            #endif
            float keep = step(rnd, mask) * step(0.001, fade);

            float rs = awHash(wcell * 1.71 + float(kIdx) * 3.3 + 9.1);
            float rr = awHash(wcell * 2.31 + float(kIdx) * 7.9 + 2.2);
            float sc = mix(0.7, 1.35, rs) * fade * keep;
            float widthScale = mix(0.85, 1.25, awHash(wcell + float(kIdx) * 1.9 + 4.4));
            float ang = rr * 6.2832;
            float cA = cos(ang), sA = sin(ang);
            vec3 lp = position;
            vec3 rp = vec3(lp.x * cA + lp.z * sA, lp.y, -lp.x * sA + lp.z * cA);

            float sway = sin(uTime * 1.6 + gxz.x * 0.55 + gxz.y * 0.43) * 0.6 + sin(uTime * 2.9 + gxz.x * 1.3) * 0.25;
            float bend = lp.y * lp.y * ${kind === 'grass' ? '0.22' : '0.12'};
            rp.x += sway * bend;
            rp.z += sway * bend * 0.6;

            vec3 worldPos = vec3(gxz.x, fld.x - 0.04, gxz.y) + vec3(rp.x * sc * widthScale, rp.y * sc, rp.z * sc * widthScale);
            vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
            gl_Position = projectionMatrix * mvPosition;

            vGShade = awGroundShade(gxz);
            #if AW_IS_FLOWER
              float style = floor(clamp((awFbm(gxz * 0.02 + vec2(5.1, 12.2)) - 0.28) * 2.6, 0.0, 0.999) * float(AW_FRAMES));
              if (rr > 0.72) style = floor(rs * float(AW_FRAMES));
              vMapUv.x = (style + uv.x) / float(AW_FRAMES);
              vGrassTint = vec3(mix(0.85, 1.1, rs));
            #else
              vGrassTint = mix(vec3(1.0), awGrassTint(gxz) * 1.3, 0.5) * mix(0.82, 1.12, rs);
            #endif
          `);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `
            #include <common>
            varying vec3 vGrassTint;
            varying float vGShade;
          `)
          .replace('#include <map_fragment>', `
            #include <map_fragment>
            diffuseColor.rgb *= vGrassTint;
            ${kind === 'grass' ? 'diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 0.55, vMapUv.y));' : ''}
          `)
          .replace('#include <normal_fragment_begin>', `
            #include <normal_fragment_begin>
            normal = normalize(vNormal);
          `)
          .replace('#include <lights_fragment_begin>', `
            #include <lights_fragment_begin>
            reflectedLight.directDiffuse *= vGShade;
          `);
      };
      mat.customProgramCacheKey = () => `mountain-field-${kind}-${W}-${perCell}-v1`;

      const mesh = new THREE.Mesh(instanceGeo, mat);
      mesh.frustumCulled = false;
      mesh.name = `MountainField_${kind}`;
      geo.dispose();
      return mesh;
    }


    // =========================================================================
    // 11. WATER - one shader for the sea and the alpine lake. The sea plane is huge and fades into the
    //     horizon haze, so the water seems to reach the horizon.
    // =========================================================================
    function createWaterMaterial(shared, sunDir, { level, fadeStart, fadeEnd }) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
        uniforms: {
          uField: shared.uField,
          uTime: shared.uTime,
          uLevel: { value: level },
          uFade: { value: new THREE.Vector2(fadeStart, fadeEnd) },
          uSunDir: { value: sunDir.clone() },
          uDeep: { value: new THREE.Color(0x0b3550) },
          uShallow: { value: new THREE.Color(0x2f93a0) },
          uHorizon: { value: new THREE.Color(0xa7bdd2) },
          uZenith: { value: new THREE.Color(0x5f8fc4) }
        },
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform sampler2D uField;
          uniform float uTime;
          uniform float uLevel;
          uniform vec2 uFade;
          uniform vec3 uSunDir;
          uniform vec3 uDeep;
          uniform vec3 uShallow;
          uniform vec3 uHorizon;
          uniform vec3 uZenith;
          varying vec3 vWorld;
          ${GLSL_LIB}

          float wave(vec2 p, float t) {
            return awNoise(p * 0.42 + vec2(t * 0.35, t * 0.21)) * 0.6
                 + awNoise(p * 1.10 + vec2(-t * 0.50, t * 0.40)) * 0.3
                 + awNoise(p * 2.70 + vec2(t * 0.90, -t * 0.70)) * 0.1;
          }

          void main() {
            vec3 toCam = cameraPosition - vWorld;
            float camDist = length(toCam);
            vec3 V = toCam / camDist;
            float distXZ = length(toCam.xz);

            float ground = awFieldAt(uField, vWorld.xz).x;
            float depth = uLevel - ground;
            if (depth < -0.25) discard;
            // outside the baked terrain everything is deep sea
            if (abs(vWorld.x) > AW_HALF || abs(vWorld.z) > AW_HALF) depth = 40.0;

            // Animated normals; flatten with distance so the far sea is calm and cheap
            float calm = 1.0 - smoothstep(80.0, 900.0, camDist);
            vec2 p = vWorld.xz;
            float w0 = wave(p, uTime);
            float e = 0.18;
            float dx = wave(p + vec2(e, 0.0), uTime) - w0;
            float dz = wave(p + vec2(0.0, e), uTime) - w0;
            vec3 N = normalize(vec3(-dx * 2.4 * calm, 1.0, -dz * 2.4 * calm));

            float cosV = max(dot(N, V), 0.0);
            float fres = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
            vec3 R = reflect(-V, N);
            vec3 sky = mix(uHorizon, uZenith, pow(clamp(R.y, 0.0, 1.0), 0.55));

            float sunAmt = max(dot(R, normalize(uSunDir)), 0.0);
            vec3 sunCol = vec3(1.0, 0.93, 0.78);
            vec3 spec = sunCol * (pow(sunAmt, 700.0) * 3.0 + pow(sunAmt, 36.0) * 0.18) * calm;

            float dMix = smoothstep(0.0, 14.0, depth);
            vec3 body = mix(uShallow, uDeep, dMix) * (0.5 + 0.5 * clamp(uSunDir.y + 0.2, 0.0, 1.0));
            vec3 col = mix(body, sky, clamp(fres * 0.9, 0.0, 1.0));
            col += spec;

            // Shore: breaking foam line + soft edge
            float wob = (awNoise(p * 0.8 + uTime * 0.3) - 0.5) * 0.5;
            float foamBand = 1.0 - smoothstep(0.0, 0.9, depth + wob);
            float foamLines = 0.5 + 0.5 * sin((depth + wob) * 7.0 - uTime * 1.4);
            float foam = clamp(foamBand * (0.55 + 0.45 * foamLines) + (1.0 - smoothstep(0.0, 0.18, depth)) * 0.6, 0.0, 1.0);
            col = mix(col, vec3(0.93, 0.97, 0.98), foam * 0.8);

            // Horizon: far water melts into the haze colour of the sky
            float haze = smoothstep(500.0, 4200.0, distXZ);
            col = mix(col, uHorizon, haze);

            float alpha = clamp(smoothstep(0.0, 0.5, depth) * 0.5 + smoothstep(0.3, 7.0, depth) * 0.5, 0.0, 1.0);
            alpha = max(alpha, foam * 0.85);
            alpha *= 1.0 - smoothstep(uFade.x, uFade.y, distXZ);
            gl_FragColor = vec4(col, alpha);
          }
        `
      });
      return mat;
    }

    function buildWater(scene, shared, sunDir) {
      const group = new THREE.Group();
      group.name = 'MountainWater';

      const seaGeo = new THREE.PlaneGeometry(11600, 11600, 1, 1);
      seaGeo.rotateX(-Math.PI / 2);
      const seaMat = createWaterMaterial(shared, sunDir, { level: SEA_LEVEL, fadeStart: 4300, fadeEnd: 4950 });
      const sea = new THREE.Mesh(seaGeo, seaMat);
      sea.position.y = SEA_LEVEL;
      sea.frustumCulled = false;
      sea.renderOrder = 2;
      group.add(sea);

      // Alpine tarn in the western valley
      const lakeGeo = new THREE.CircleGeometry(150, 48);
      lakeGeo.rotateX(-Math.PI / 2);
      const lakeMat = createWaterMaterial(shared, sunDir, { level: LAKE_LEVEL, fadeStart: 1e5, fadeEnd: 2e5 });
      const lake = new THREE.Mesh(lakeGeo, lakeMat);
      lake.position.set(LAKE_X, LAKE_LEVEL, LAKE_Z);
      lake.scale.set(1.0, 1.0, 1.32);
      lake.renderOrder = 2;
      group.add(lake);

      scene.add(group);
      return group;
    }


    // =========================================================================
    // 12. PAINTED GROUND SHADOWS - trees, rocks, bushes and mountains are baked into one small
    //     texture ONCE. Only the car casts a real (shadow-map) shadow.
    // =========================================================================
    function createGroundShadow(sunDir, isMobile) {
      const AREA = 1300.0;                 // metres covered, centred on the island
      const RES = isMobile ? 640 : 1024;   // 2.0 m / 1.27 m per texel
      const texel = AREA / RES;
      const ox = -AREA / 2, oz = -AREA / 2;
      const buf = new Float32Array(RES * RES).fill(1.0); // 1 = fully lit, 0 = fully shadowed

      const sunH = Math.hypot(sunDir.x, sunDir.z) || 1e-3;
      const awayX = -sunDir.x / sunH, awayZ = -sunDir.z / sunH; // shadows fall away from the sun
      const elev = Math.asin(THREE.MathUtils.clamp(sunDir.y, 0.2, 0.98));
      const tanE = Math.tan(elev), sinE = Math.sin(elev);

      // Soft elliptical stamp. `along` is the extent in the shadow direction, `across` the width.
      function stamp(cx, cz, along, across, opacity) {
        const R = Math.max(along, across);
        const i0 = Math.max(0, Math.floor((cx - R - ox) / texel)), i1 = Math.min(RES - 1, Math.ceil((cx + R - ox) / texel));
        const j0 = Math.max(0, Math.floor((cz - R - oz) / texel)), j1 = Math.min(RES - 1, Math.ceil((cz + R - oz) / texel));
        for (let j = j0; j <= j1; j++) {
          const wz = oz + (j + 0.5) * texel - cz;
          for (let i = i0; i <= i1; i++) {
            const wx = ox + (i + 0.5) * texel - cx;
            const a = (wx * awayX + wz * awayZ) / along;
            const c = (-wx * awayZ + wz * awayX) / across;
            const e = a * a + c * c;
            if (e >= 1) continue;
            const f = Math.min(1, (1 - e) * 2.2);
            buf[j * RES + i] *= 1 - opacity * f * f * (3 - 2 * f);
          }
        }
      }
      const texture = new THREE.DataTexture(new Uint8Array(RES * RES).fill(255), RES, RES, THREE.RedFormat, THREE.UnsignedByteType);
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.unpackAlignment = 1;
      texture.needsUpdate = true;

      // A disc `h` metres above the ground, radius r: lands offset along the shadow direction
      const disc = (x, z, h, r, opacity) => stamp(x + awayX * h / tanE, z + awayZ * h / tanE, r / sinE, r, opacity);

      return {
        stamp,
        stampTree(species, x, z, height, crownR) {
          disc(x, z, 0, 1.3, 0.34); // contact shade at the roots
          if (species === 'pine') {
            for (let k = 0; k < 5; k++) {
              const t = k / 4;
              disc(x, z, height * (0.28 + 0.66 * t), crownR * (1 - 0.82 * t) * 0.9, 0.34);
            }
          } else {
            disc(x, z, height * 0.5, crownR * 0.75, 0.3);
            disc(x, z, height * 0.72, crownR * 1.0, 0.36);
            disc(x, z, height * 0.9, crownR * 0.7, 0.28);
          }
        },
        stampRock(x, z, footR, h) {
          disc(x, z, 0, footR * 1.15, 0.38);
          disc(x, z, h * 0.6, footR * 0.85, 0.4);
        },
        stampBush(x, z, r) { disc(x, z, 0.3, r * 1.1, 0.34); },

        // Mountain shadows: march each texel towards the sun across the baked height grid
        finalize() {
          const HR = 320;
          const hill = new Float32Array(HR * HR);
          const cellH = AREA / HR;
          const tx = sunDir.x / sunH, tz = sunDir.z / sunH;
          const tanS = sunDir.y / sunH;
          for (let j = 0; j < HR; j++) {
            const z = oz + (j + 0.5) * cellH;
            for (let i = 0; i < HR; i++) {
              const x = ox + (i + 0.5) * cellH;
              const y0 = terrainHeightFast(x, z);
              let occ = 0;
              for (let t = 6; t < 380; t += 4 + t * 0.1) {
                const over = terrainHeightFast(x + tx * t, z + tz * t) - (y0 + t * tanS);
                if (over > 0) {
                  occ = Math.max(occ, Math.min(1, over / (3 + t * 0.06)));
                  if (occ >= 1) break;
                }
              }
              hill[j * HR + i] = occ;
            }
          }
          const u8 = new Uint8Array(RES * RES);
          for (let j = 0; j < RES; j++) {
            const fy = Math.min(HR - 1.001, (j + 0.5) * HR / RES - 0.5), j0 = Math.max(0, Math.floor(fy)), ty = Math.max(0, fy - j0);
            for (let i = 0; i < RES; i++) {
              const fx = Math.min(HR - 1.001, (i + 0.5) * HR / RES - 0.5), i0 = Math.max(0, Math.floor(fx)), txf = Math.max(0, fx - i0);
              const a = hill[j0 * HR + i0], b = hill[j0 * HR + i0 + 1];
              const c = hill[(j0 + 1) * HR + i0], d = hill[(j0 + 1) * HR + i0 + 1];
              const occ = (a + (b - a) * txf) * (1 - ty) + (c + (d - c) * txf) * ty;
              const v = buf[j * RES + i] * (1 - 0.62 * occ);
              u8[j * RES + i] = Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
            }
          }
          texture.image.data.set(u8);
          texture.needsUpdate = true;
        },
        texture,
        info: new THREE.Vector3(ox, oz, AREA)
      };
    }


    // =========================================================================
    // 13. POPULATE FORESTS, BUSHES & BOULDERS (WORLDLOD MANAGED, COLLIDABLE, SHADOWS PAINTED)
    // =========================================================================
    function populateEnvironmentProps(scene, worldLOD, surfaces, shared, shadow, maxAniso, isMobile) {
      const propsGroup = new THREE.Group();
      propsGroup.name = 'EnvironmentProps';
      scene.add(propsGroup);
      const colliders = [];

      const barkMats = {
        brown: createBarkMaterial('brown', maxAniso),
        birch: createBarkMaterial('birch', maxAniso),
        euc:   createBarkMaterial('euc', maxAniso)
      };
      const medBarkMats = {
        pine: new THREE.MeshLambertMaterial({ color: 0x4b3b2c }),
        oak: new THREE.MeshLambertMaterial({ color: 0x4b3b2c }),
        birch: new THREE.MeshLambertMaterial({ color: 0xc5bfb3 }),
        euc: new THREE.MeshLambertMaterial({ color: 0x8c8068 })
      };

      const speciesList = ['pine', 'oak', 'birch', 'euc'];
      const leafMats = {};
      const bbMats = {};
      speciesList.forEach((sp) => {
        leafMats[sp] = createCameraFacingFoliageMat(createLeafCardTexture(sp));
        bbMats[sp] = new THREE.MeshBasicMaterial({
          map: createTreeBillboardTexture(sp),
          transparent: true, alphaTest: 0.42, side: THREE.DoubleSide
        });
      });

      const prototypes = {};
      speciesList.forEach((sp) => {
        prototypes[sp] = [0, 1].map((v) => buildTreePrototype(sp, v, barkMats, leafMats, bbMats));
      });

      const rng = createRNG(8842);
      const scatterSpan = PLAY_BOUND * 2 - 60;

      // --- trees ------------------------------------------------------------------------
      const treeTarget = isMobile ? 420 : 640;
      const placedTrees = [];
      const spacingGrid = new Map();
      const SP_CELL = 8;
      const tooClose = (x, z) => {
        const gx = Math.floor(x / SP_CELL), gz = Math.floor(z / SP_CELL);
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const list = spacingGrid.get((gx + dx) + ',' + (gz + dz));
            if (!list) continue;
            for (const o of list) if ((o.x - x) ** 2 + (o.z - z) ** 2 < 52.0) return true;
          }
        }
        return false;
      };
      const tmp = { y: 0, roadDist: 0, slope: 0 };

      let attempts = 0;
      while (placedTrees.length < treeTarget && attempts < treeTarget * 14) {
        attempts++;
        let wx, wz;
        if (placedTrees.length < treeTarget * 0.55) {
          // placed along the scenic road corridors & hillsides
          const u = rng();
          const pt = roadCurve.getPointAt(u);
          const tan = roadCurve.getTangentAt(u).normalize();
          const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
          const d = TOTAL_HALF_W + 4.5 + Math.pow(rng(), 1.3) * 82.0;
          const side = rng() > 0.5 ? 1 : -1;
          wx = pt.x + right.x * side * d;
          wz = pt.z + right.z * side * d;
        } else {
          // scattered across the whole drivable island
          wx = (rng() - 0.5) * scatterSpan;
          wz = (rng() - 0.5) * scatterSpan;
        }

        if (Math.abs(wx) > PLAY_BOUND - 12 || Math.abs(wz) > PLAY_BOUND - 12) continue;
        sampleTerrain(wx, wz, tmp);
        if (tmp.roadDist < TOTAL_HALF_W + 3.8) continue;
        if (tmp.slope > 0.54 || tmp.y > 118.0 || !isDryLand(wx, wz, tmp.y, 3.2)) continue;

        // Forest grove noise & spacing check to prevent repetitive grid placement
        const grove = fbm2(wx * 0.015 + 7.3, wz * 0.015 + 2.1, 2);
        if (grove < 0.34) continue;
        if (tooClose(wx, wz)) continue;

        let sp = 'pine';
        if (tmp.y < 68.0) {
          const r = rng();
          sp = r < 0.44 ? 'pine' : (r < 0.72 ? 'oak' : (r < 0.88 ? 'birch' : 'euc'));
        } else if (rng() > 0.82) {
          sp = 'birch';
        }

        const proto = prototypes[sp][rng() < 0.5 ? 0 : 1];
        const scale = 0.78 + rng() * 0.54;
        const root = new THREE.Group();
        root.position.set(wx, tmp.y - 0.15, wz);
        root.rotation.y = rng() * Math.PI * 2;
        root.scale.setScalar(scale);

        // HIGH LOD: PBR trunk + branches + camera-facing foliage cards
        const hiG = new THREE.Group();
        hiG.add(new THREE.Mesh(proto.hiTrunkGeo, proto.barkMat), new THREE.Mesh(proto.hiLeafGeo, proto.leafMat));
        // MEDIUM LOD: simplified trunk + half the foliage
        const medG = new THREE.Group();
        medG.add(new THREE.Mesh(proto.medTrunkGeo, medBarkMats[sp]), new THREE.Mesh(proto.medLeafGeo, proto.leafMat));
        // LOW LOD: painted billboard impostor
        const lowBB = new THREE.Mesh(proto.bbGeo, proto.bbMat);

        root.add(hiG, medG, lowBB);
        propsGroup.add(root);

        worldLOD.registerObject(root, {
          high: hiG, medium: medG, low: lowBB,
          isBillboard: true,
          staticPosition: true,
          boundingRadius: proto.height * scale * 0.58,
          distanceScale: 1.0
        });

        placedTrees.push({ x: wx, z: wz });
        const key = Math.floor(wx / SP_CELL) + ',' + Math.floor(wz / SP_CELL);
        if (!spacingGrid.has(key)) spacingGrid.set(key, []);
        spacingGrid.get(key).push({ x: wx, z: wz });

        // The trunk is solid
        colliders.push({ type: 'circle', x: wx, z: wz, r: proto.baseR * scale * 1.2 + 0.06 });
        shadow.stampTree(sp, wx, wz, proto.height * scale, proto.crownR * scale);
      }

      // --- bushes -----------------------------------------------------------------------
      const bushLeafMats = {
        leafy: createCameraFacingFoliageMat(createLeafCardTexture('bush')),
        flower: createCameraFacingFoliageMat(createLeafCardTexture('bushFlower')),
        berry: createCameraFacingFoliageMat(createLeafCardTexture('bushBerry'))
      };
      const bushProtos = {};
      ['leafy', 'flower', 'berry'].forEach((k, i) => {
        bushProtos[k] = [0, 1].map((v) => buildBushPrototype(k, 900 + i * 61 + v * 17, bushLeafMats));
      });
      const bushSolid = new THREE.MeshLambertMaterial({ vertexColors: true });
      const bushCount = isMobile ? 170 : 280;
      let bushesPlaced = 0, bushAttempts = 0;

      while (bushesPlaced < bushCount && bushAttempts < bushCount * 10) {
        bushAttempts++;
        let wx, wz;
        if (rng() < 0.65) {
          const u = rng();
          const pt = roadCurve.getPointAt(u);
          const tan = roadCurve.getTangentAt(u).normalize();
          const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
          const side = rng() > 0.5 ? 1 : -1;
          const d = TOTAL_HALF_W + 1.8 + rng() * 20.0;
          wx = pt.x + right.x * side * d; wz = pt.z + right.z * side * d;
        } else {
          wx = (rng() - 0.5) * scatterSpan; wz = (rng() - 0.5) * scatterSpan;
          if (fbm2(wx * 0.02 + 3.3, wz * 0.02 + 8.1, 2) < 0.42) continue;
        }
        if (Math.abs(wx) > PLAY_BOUND - 10 || Math.abs(wz) > PLAY_BOUND - 10) continue;
        sampleTerrain(wx, wz, tmp);
        if (tmp.roadDist < TOTAL_HALF_W + 1.2 || tmp.slope > 0.58 || !isDryLand(wx, wz, tmp.y, 2.4)) continue;

        const kr = rng();
        const kind = kr < 0.58 ? 'leafy' : (kr < 0.84 ? 'flower' : 'berry');
        const proto = bushProtos[kind][rng() < 0.5 ? 0 : 1];
        const s = 0.8 + rng() * 0.7;

        const root = new THREE.Group();
        root.position.set(wx, tmp.y - 0.1, wz);
        root.scale.set(s * (0.9 + rng() * 0.3), s * (0.7 + rng() * 0.4), s * (0.9 + rng() * 0.3));
        root.rotation.y = rng() * Math.PI * 2;
        const hi = new THREE.Group();
        hi.add(new THREE.Mesh(proto.hi, bushSolid), new THREE.Mesh(proto.cardGeo, proto.leafMat));
        const med = new THREE.Mesh(proto.med, bushSolid);
        root.add(hi, med);
        propsGroup.add(root);
        worldLOD.registerObject(root, {
          high: hi, medium: med, low: null,
          staticPosition: true, distanceScale: 0.75, boundingRadius: 1.6 * s
        });
        shadow.stampBush(wx, wz, 0.9 * s);
        bushesPlaced++;
      }

      // --- rocks (6 geological types) ---------------------------------------------------
      const rockHiMat = createRockMaterial(surfaces, shared);
      const rockMedMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0xb3ada3 });
      const rockDefs = [
        { seed: 1011, radius: 1.6, scaleVec: [1.3, 0.9, 1.1], planeCuts: 9, cutStrength: 0.72, ridgedAmp: 0.16, mossTop: 0.25, cracks: 0.3 },
        { seed: 2049, radius: 1.8, scaleVec: [1.1, 1.4, 0.8], planeCuts: 11, cutStrength: 0.84, ridgedAmp: 0.20, mossTop: 0.10, strata: 0.55, cracks: 0.18 },
        { seed: 3087, radius: 1.5, scaleVec: [1.35, 0.85, 1.15], planeCuts: 8, cutStrength: 0.66, ridgedAmp: 0.14, mossTop: 0.88, cracks: 0.12 },
        { seed: 4123, radius: 1.4, scaleVec: [0.95, 1.3, 0.95], planeCuts: 4, cutStrength: 0.82, ridgedAmp: 0.09, mossTop: 0.0, columns: true },
        { seed: 5171, radius: 1.7, scaleVec: [1.6, 0.55, 1.2], planeCuts: 7, cutStrength: 0.6, ridgedAmp: 0.12, mossTop: 0.15, strata: 0.5 },
        { seed: 6203, radius: 1.3, scaleVec: [1.2, 0.75, 1.0], planeCuts: 3, cutStrength: 0.5, ridgedAmp: 0.10, mossTop: 0.3, cracks: 0.1 }
      ];
      const rockGeosHi = rockDefs.map((d) => createGeologicalRockGeo({ ...d, detail: isMobile ? 3 : 4 }));
      const rockGeosMed = rockDefs.map((d) => createGeologicalRockGeo({ ...d, detail: 2, cracks: 0, strata: d.strata ? d.strata * 0.7 : 0 }));

      const rockCount = isMobile ? 150 : 250;
      let rocksPlaced = 0, rockAttempts = 0;
      while (rocksPlaced < rockCount && rockAttempts < rockCount * 8) {
        rockAttempts++;
        let wx, wz;
        if (rng() < 0.62) {
          const u = rng();
          const pt = roadCurve.getPointAt(u);
          const tan = roadCurve.getTangentAt(u).normalize();
          const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
          const side = rng() > 0.5 ? 1 : -1;
          const d = TOTAL_HALF_W + 2.2 + rng() * 38.0;
          wx = pt.x + right.x * side * d; wz = pt.z + right.z * side * d;
        } else {
          wx = (rng() - 0.5) * scatterSpan; wz = (rng() - 0.5) * scatterSpan;
        }
        if (Math.abs(wx) > PLAY_BOUND - 8 || Math.abs(wz) > PLAY_BOUND - 8) continue;
        sampleTerrain(wx, wz, tmp);
        if (tmp.roadDist < TOTAL_HALF_W + 1.8) continue;
        if (tmp.y < SEA_LEVEL + 0.8 || (isInsideLake(wx, wz, 1.1) && tmp.y < LAKE_LEVEL + 0.5)) continue;

        const vIdx = Math.floor(rng() * rockDefs.length);
        const sc = (tmp.slope > 0.42 ? 1.4 : 0.75) + rng() * 2.1;
        const sx = sc * (0.85 + rng() * 0.4), sy = sc * (0.75 + rng() * 0.45), sz = sc * (0.85 + rng() * 0.4);
        const root = new THREE.Group();
        root.position.set(wx, tmp.y - sc * 0.35, wz);
        root.rotation.set((rng() - 0.5) * 0.3, rng() * Math.PI * 2, (rng() - 0.5) * 0.3);
        root.scale.set(sx, sy, sz);

        const hi = new THREE.Mesh(rockGeosHi[vIdx], rockHiMat);
        const med = new THREE.Mesh(rockGeosMed[vIdx], rockMedMat);
        root.add(hi, med);
        propsGroup.add(root);
        worldLOD.registerObject(root, {
          high: hi, medium: med, low: null,
          staticPosition: true,
          distanceScale: sc > 2.0 ? 1.55 : 1.05
        });

        const foot = rockGeosHi[vIdx].userData.footRadius * (sx + sz) * 0.5;
        const visH = rockGeosHi[vIdx].userData.height * sy;
        if (foot * 0.78 > 0.55 && visH > 0.7) {
          colliders.push({ type: 'circle', x: wx, z: wz, r: foot * 0.78 });
        }
        shadow.stampRock(wx, wz, foot, visH);
        rocksPlaced++;
      }

      return { group: propsGroup, colliders };
    }

    function findSunDirection(scene) {
      let found = null;
      scene.traverse((o) => {
        if (o.isDirectionalLight && o.castShadow && o.visible !== false && o.target) {
          const d = o.position.clone().sub(o.target.position);
          if (d.lengthSq() > 1) found = d.normalize();
        }
      });
      // Same default the graphics module uses: elevation 35 deg, azimuth 135 deg
      return found || new THREE.Vector3(0.5792, 0.5736, -0.5792).normalize();
    }

/** Build the mountain island: 1 km mountain core + beach + open sea that reaches the horizon. */
export function createMountainMap({ scene, renderer, camera, isMobile = false }) {
  if (!scene || !renderer || !camera) throw new Error('Mountain map requires the existing scene, renderer and chase camera.');

  const mapRoot = new THREE.Group();
  mapRoot.name = 'WaypointMountainMap';
  scene.add(mapRoot);

  // See far across the sea: the horizon water plane needs a longer view distance than the other maps
  const previousFar = camera.far;
  if (camera.far < 5300) { camera.far = 5300; camera.updateProjectionMatrix(); }

  // The original WorldLOD uses Camera B for all visibility/LOD decisions. Waypoint's
  // chase camera is supplied for both legacy camera slots; no overview camera is created.
  const worldLOD = new WorldLOD({
    scene, renderer, baselineCamera: camera, optimizedCamera: camera, preset: 'ultra'
  });
  worldLOD.baselineMode = 'sync';

  bakeTerrainGrid();
  const fieldTex = createFieldTexture();
  const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), isMobile ? 2 : 4);
  const surfaces = {
    asphalt: buildPackedSurface('asphalt', maxAniso),
    gravel: buildPackedSurface('gravel', maxAniso),
    grass: buildPackedSurface('grass', maxAniso),
    forest: buildPackedSurface('forest', maxAniso),
    rocky: buildPackedSurface('rocky', maxAniso),
    sand: buildPackedSurface('sand', maxAniso)
  };

  const sunDir = findSunDirection(scene);
  const shadow = createGroundShadow(sunDir, isMobile);
  const shared = createSharedUniforms(shadow.texture, shadow.info, fieldTex, isMobile);

  buildMountainTerrainChunks(mapRoot, worldLOD, surfaces, shared, isMobile);
  const road = buildModularRoadLoop(mapRoot, worldLOD, surfaces, shared, isMobile);
  const props = populateEnvironmentProps(mapRoot, worldLOD, surfaces, shared, shadow, maxAniso, isMobile);
  shadow.finalize();

  // Real 3D grass and flowers only exist around the camera; everywhere else the ground texture is grass.
  const grassField = createVegetationField('grass', shared, createGrassBladeTexture(), isMobile
    ? { radius: 26, cell: 1.3, perCell: 2, width: 0.95, height: 0.62, quads: 2 }
    : { radius: 36, cell: 1.1, perCell: 3, width: 0.95, height: 0.62, quads: 3 });
  const flowerField = createVegetationField('flower', shared, createFlowerAtlas(), isMobile
    ? { radius: 18, cell: 1.1, perCell: 1, width: 0.42, height: 0.62, quads: 2 }
    : { radius: 26, cell: 0.85, perCell: 1, width: 0.42, height: 0.62, quads: 2 });
  mapRoot.add(grassField, flowerField);

  buildWater(mapRoot, shared, sunDir);

  // Spawn on the road at its original start point, in the same left-hand lane used by
  // the source map's game camera. The road bed is slightly below the road surface.
  const start = roadCurve.getPointAt(0);
  const tangent = roadCurve.getTangentAt(0).normalize();
  const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
  const laneOffset = -1.75;
  const spawn = {
    x: start.x + right.x * laneOffset,
    z: start.z + right.z * laneOffset,
    heading: Math.atan2(tangent.x, tangent.z)
  };

  // Time-attack start/finish metadata: car launches 6 m behind the finish gantry facing forward.
  const flatLen = Math.hypot(tangent.x, tangent.z) || 1;
  const flatTx = tangent.x / flatLen;
  const flatTz = tangent.z / flatLen;
  const raceStartU = ((1 - 6 / ROAD_TOTAL_LENGTH) % 1 + 1) % 1;
  const raceStartPt = roadCurve.getPointAt(raceStartU);
  const raceStartTan = roadCurve.getTangentAt(raceStartU).normalize();
  const raceStartRight = new THREE.Vector3(-raceStartTan.z, 0, raceStartTan.x).normalize();
  const raceTrack = {
    length: ROAD_TOTAL_LENGTH,
    roadHalfWidth: ROAD_HALF_W,
    crownHeight: CROWN_HEIGHT,
    raceSpawn: {
      x: raceStartPt.x + raceStartRight.x * laneOffset,
      z: raceStartPt.z + raceStartRight.z * laneOffset,
      heading: Math.atan2(raceStartTan.x, raceStartTan.z)
    },
    finish: {
      x: start.x,
      y: start.y,
      z: start.z,
      tx: flatTx,
      tz: flatTz,
      slope: tangent.y / flatLen,
      rx: right.x,
      rz: right.z
    },
    maxRaceLateral: ROAD_HALF_W + 5.5,
    getRoadBoundary(x, z) {
      return queryNearestRoad(x, z);
    },
    getProgress(x, z) {
      const rd = queryNearestRoad(x, z);
      const s = ((rd.s % ROAD_TOTAL_LENGTH) + ROAD_TOTAL_LENGTH) % ROAD_TOTAL_LENGTH;
      return { u: s / ROAD_TOTAL_LENGTH, s, dist: rd.dist, signedLateral: rd.signedLateral };
    }
  };

  const getGroundHeight = (x, z) => {
    const rd = queryNearestRoad(x, z);
    if (rd.dist <= ROAD_HALF_W) {
      const crown = CROWN_HEIGHT * (1 - Math.min(1, Math.abs(rd.signedLateral) / ROAD_HALF_W));
      return rd.roadY + crown;
    }
    return sampleTerrain(x, z, _terrainOut).y;
  };

  worldLOD.forceUpdateAll(performance.now());

  let disposed = false;
  return {
    id: 'mountain-1km',
    name: 'Mountain Island',
    isTerrain: true,
    colliders: [...road.colliders, ...props.colliders],
    bound: PLAY_BOUND,
    spawn,
    raceTrack,
    getGroundHeight,
    update(dt, elapsed) {
      if (disposed) return;
      shared.uTime.value = elapsed > 0 ? elapsed : performance.now() * 0.001;
      worldLOD.update(performance.now());
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      scene.remove(mapRoot);
      if (camera.far !== previousFar) { camera.far = previousFar; camera.updateProjectionMatrix(); }
      const geometries = new Set();
      const materials = new Set();
      const textures = new Set([shadow.texture, fieldTex]);
      for (const s of Object.values(surfaces)) { textures.add(s.diffAO); textures.add(s.norRough); }
      mapRoot.traverse((obj) => {
        if (obj.geometry) geometries.add(obj.geometry);
        const list = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (const mat of list) {
          materials.add(mat);
          for (const value of Object.values(mat)) {
            if (value && value.isTexture) textures.add(value);
          }
        }
      });
      for (const geo of geometries) geo.dispose();
      for (const tex of textures) tex.dispose();
      for (const mat of materials) mat.dispose();
      worldLOD.pool.dispose();
    }
  };
}
