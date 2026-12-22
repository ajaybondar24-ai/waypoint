// FinishLine.js - 3D Start/Finish gantry and road-hugging checkered strip for Time Attack races.
import * as THREE from 'three';

function createCheckeredRoadTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');

  // Subtle asphalt edge framing with crisp white border lines
  ctx.fillStyle = '#14171c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const borderH = 14;
  ctx.fillStyle = '#f2f5f8';
  ctx.fillRect(0, 0, canvas.width, borderH);
  ctx.fillRect(0, canvas.height - borderH, canvas.width, borderH);

  const cols = 16;
  const rows = 3;
  const cellW = canvas.width / cols;
  const innerY = borderH + 6;
  const innerH = canvas.height - (borderH + 6) * 2;
  const cellH = innerH / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#f4f7fa' : '#111419';
      ctx.fillRect(c * cellW, innerY + r * cellH, Math.ceil(cellW), Math.ceil(cellH));
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createBannerTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');

  // Dark matte racing gantry panel
  ctx.fillStyle = '#0e131a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Top and bottom crisp accent bars
  ctx.fillStyle = '#f2f5f8';
  ctx.fillRect(0, 0, canvas.width, 10);
  ctx.fillRect(0, canvas.height - 10, canvas.width, 10);

  // Checkered side panels
  const sideW = 192;
  const sq = 24;
  for (let y = 10; y < canvas.height - 10; y += sq) {
    for (let x = 0; x < sideW; x += sq) {
      const even = (Math.floor(x / sq) + Math.floor((y - 10) / sq)) % 2 === 0;
      ctx.fillStyle = even ? '#f2f5f8' : '#11161d';
      ctx.fillRect(x, y, sq, Math.min(sq, canvas.height - 10 - y));
      ctx.fillRect(canvas.width - sideW + x, y, sq, Math.min(sq, canvas.height - 10 - y));
    }
  }

  // Thin divider lines framing the center text
  ctx.fillStyle = '#e63946';
  ctx.fillRect(sideW, 10, 8, canvas.height - 20);
  ctx.fillRect(canvas.width - sideW - 8, 10, 8, canvas.height - 20);

  // Center text
  ctx.fillStyle = '#f2f5f8';
  ctx.font = '700 84px Bahnschrift, "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('FINISH', canvas.width / 2, canvas.height / 2 + 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createPillarStripeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1b212a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // High-visibility white & red diagonal racing bands near the lower half
  ctx.fillStyle = '#f2f5f8';
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#f2f5f8' : '#d93845';
    ctx.fillRect(0, 128 + i * 20, canvas.width, 14);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a 3D Start/Finish line (road-hugging checkered strip + overhead gantry arch).
 * Expects `raceTrack = { roadHalfWidth, crownHeight, finish: { x, y, z, tx, tz, slope, rx, rz } }`.
 */
export function createFinishLine(raceTrack) {
  const { finish, roadHalfWidth = 3.6, crownHeight = 0.065 } = raceTrack;
  const group = new THREE.Group();
  group.name = 'RaceFinishLine';

  // Position at road centerline and orient +Z along the horizontal forward tangent (tx, tz).
  group.position.set(finish.x, finish.y, finish.z);
  group.rotation.y = Math.atan2(finish.tx, finish.tz);

  const geometries = [];
  const materials = [];
  const textures = [];

  const trackGeo = (g) => { geometries.push(g); return g; };
  const trackMat = (m) => { materials.push(m); return m; };
  const trackTex = (t) => { textures.push(t); return t; };

  // 1. Road-hugging checkered strip (matches road crown & longitudinal slope)
  const stripWidth = roadHalfWidth * 2.0;
  const stripDepth = 2.6;
  const stripGeo = trackGeo(new THREE.PlaneGeometry(stripWidth, stripDepth, 16, 2));
  stripGeo.rotateX(-Math.PI / 2);

  const pos = stripGeo.attributes.position;
  const slope = finish.slope || 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const norm = Math.min(1, Math.abs(x) / roadHalfWidth);
    const crown = crownHeight * (1 - norm * norm);
    const y = crown + z * slope + 0.04;
    pos.setY(i, y);
  }
  stripGeo.computeVertexNormals();

  const roadTex = trackTex(createCheckeredRoadTexture());
  const stripMat = trackMat(new THREE.MeshStandardMaterial({
    map: roadTex,
    roughness: 0.72,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  }));
  const stripMesh = new THREE.Mesh(stripGeo, stripMat);
  stripMesh.receiveShadow = true;
  group.add(stripMesh);

  // 2. Overhead gantry towers (placed outside road asphalt so cars stay clear)
  const towerX = roadHalfWidth + 1.35;
  const clearanceH = 5.4;
  const footingDepth = 2.6;
  const pillarH = clearanceH + footingDepth;
  const pillarTex = trackTex(createPillarStripeTexture());
  const steelMat = trackMat(new THREE.MeshStandardMaterial({
    color: 0x222933,
    roughness: 0.45,
    metalness: 0.55,
  }));
  const pillarMat = trackMat(new THREE.MeshStandardMaterial({
    map: pillarTex,
    roughness: 0.5,
    metalness: 0.35,
  }));
  const beaconMat = trackMat(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xff3b4e,
    emissiveIntensity: 1.4,
    roughness: 0.2,
  }));

  const pillarGeo = trackGeo(new THREE.BoxGeometry(0.42, pillarH, 0.42));
  const baseGeo = trackGeo(new THREE.BoxGeometry(0.86, 0.55, 0.86));
  const beaconGeo = trackGeo(new THREE.SphereGeometry(0.18, 12, 10));

  for (const side of [-1, 1]) {
    const x = side * towerX;
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    pillar.position.set(x, clearanceH - pillarH / 2, 0);
    group.add(pillar);

    const base = new THREE.Mesh(baseGeo, steelMat);
    base.position.set(x, 0.15, 0);
    group.add(base);

    const beacon = new THREE.Mesh(beaconGeo, beaconMat);
    beacon.position.set(x, clearanceH + 0.82, 0);
    group.add(beacon);
  }

  // 3. Overhead horizontal beam + double-sided FINISH banner
  const spanW = towerX * 2 + 0.44;
  const beamGeo = trackGeo(new THREE.BoxGeometry(spanW, 0.32, 0.46));
  const topBeam = new THREE.Mesh(beamGeo, steelMat);
  topBeam.position.set(0, clearanceH + 0.55, 0);
  group.add(topBeam);

  const botBeam = new THREE.Mesh(beamGeo, steelMat);
  botBeam.position.set(0, clearanceH - 0.55, 0);
  group.add(botBeam);

  const bannerTex = trackTex(createBannerTexture());
  const bannerW = towerX * 2 - 0.5;
  const bannerH = 1.18;
  const bannerGeo = trackGeo(new THREE.BoxGeometry(bannerW, bannerH, 0.18));
  const bannerFaceMat = trackMat(new THREE.MeshStandardMaterial({
    map: bannerTex,
    emissiveMap: bannerTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.28,
    roughness: 0.42,
    metalness: 0.12,
  }));
  const banner = new THREE.Mesh(bannerGeo, [
    steelMat,
    steelMat,
    steelMat,
    steelMat,
    bannerFaceMat,
    bannerFaceMat,
  ]);
  banner.position.set(0, clearanceH, 0);
  group.add(banner);

  return {
    group,
    setVisible(visible) {
      group.visible = !!visible;
    },
    dispose() {
      group.removeFromParent();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
