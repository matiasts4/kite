import type * as THREE_NS from 'three';
import { evaluatePodFrontZ, evaluatePodHeightAtX } from './kitePodGeometry';
import type { ProceduralTexturePack, ThreeModule } from './studioProceduralTextures';
import type { CloverPodSockets } from './studioSockets';
import type { StudioBot3DConfig } from './types';

export function buildHat(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  sockets: CloverPodSockets,
  faceted: boolean,
  envMap: THREE_NS.Texture,
  textures: ProceduralTexturePack,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[]
): void {
  const hat = config.accessories.hat;
  if (hat === 'none') return;

  if (hat === 'beanie') {
    // Cozy ribbed ochre knit beanie nestled naturally in CLOVER-POD's top center saddle dip
    const knitMat = new THREE.MeshPhysicalMaterial({
      color: 0xc67e28,
      roughness: 0.92,
      metalness: 0.0,
      sheen: 0.36,
      sheenRoughness: 0.82,
      sheenColor: new THREE.Color(0xf6c56f),
      bumpMap: textures.knitBump,
      bumpScale: 0.042,
      flatShading: faceted,
      envMap,
      envMapIntensity: 0.3,
    });
    const cuffMat = new THREE.MeshPhysicalMaterial({
      color: 0xa1621c,
      roughness: 0.94,
      sheen: 0.28,
      sheenColor: new THREE.Color(0xeab354),
      bumpMap: textures.knitBump,
      bumpScale: 0.048,
      flatShading: faceted,
      envMap,
      envMapIntensity: 0.25,
    });
    materials.push(knitMat, cuffMat);

    const r = sockets.hatWidthRadius * 0.96;
    const domeGeo = new THREE.SphereGeometry(
      r,
      faceted ? 12 : 34,
      faceted ? 8 : 22,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.56
    );
    domeGeo.scale(1.04, 0.94, 0.86);

    // Saddle-contoured folded ribbed cuff hugging CLOVER-POD's upper dip smoothly
    const cuffPts: THREE_NS.Vector3[] = [];
    const cuffSteps = 36;
    for (let i = 0; i < cuffSteps; i += 1) {
      const a = (i / cuffSteps) * Math.PI * 2;
      const cx = Math.cos(a) * r * 1.01;
      const cz = Math.sin(a) * r * 0.84;
      const saddleLift = Math.pow(Math.abs(cx) / Math.max(0.01, r), 2) * 0.055;
      cuffPts.push(new THREE.Vector3(cx, 0.03 + saddleLift, cz));
    }
    const cuffCurve = new THREE.CatmullRomCurve3(cuffPts, true);
    const cuffGeo = new THREE.TubeGeometry(cuffCurve, faceted ? 16 : 40, 0.09, faceted ? 8 : 14, true);
    const tuftGeo = new THREE.SphereGeometry(0.068, 12, 10);
    geometries.push(domeGeo, cuffGeo, tuftGeo);

    const g = new THREE.Group();
    g.position.set(0, sockets.hatBaseY + 0.01, 0.0);
    g.rotation.x = -0.04;
    g.add(new THREE.Mesh(domeGeo, knitMat));
    g.add(new THREE.Mesh(cuffGeo, cuffMat));

    const pomGroup = new THREE.Group();
    pomGroup.position.set(0, r * 0.94 + 0.03, 0);
    const pomOffsets: Array<[number, number, number, number]> = [
      [0, 0.015, 0, 1.08],
      [0.056, 0.01, 0.032, 0.86],
      [-0.056, 0.012, 0.026, 0.86],
      [0.018, 0.042, -0.046, 0.82],
      [-0.034, -0.018, -0.046, 0.8],
      [0.038, -0.018, 0.046, 0.78],
    ];
    for (const [px, py, pz, sc] of pomOffsets) {
      const tuft = new THREE.Mesh(tuftGeo, knitMat);
      tuft.position.set(px, py, pz);
      tuft.scale.setScalar(sc);
      pomGroup.add(tuft);
    }
    g.add(pomGroup);
    target.add(g);
    return;
  }

  if (hat === 'cap') {
    const capMat = new THREE.MeshPhysicalMaterial({
      color: 0x1d4ed8,
      roughness: 0.78,
      metalness: 0.02,
      sheen: 0.25,
      bumpMap: textures.feltBump,
      bumpScale: 0.016,
      flatShading: faceted,
      envMap,
      envMapIntensity: 0.4,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x181c26,
      roughness: 0.52,
      metalness: 0.06,
      bumpMap: textures.feltBump,
      bumpScale: 0.012,
      flatShading: faceted,
    });
    materials.push(capMat, visorMat);

    const r = sockets.hatWidthRadius * 0.88;
    const domeGeo = new THREE.SphereGeometry(r, faceted ? 12 : 34, 18, 0, Math.PI * 2, 0, Math.PI * 0.54);
    domeGeo.scale(1.12, 0.72, 0.84);

    const brimGeo = new THREE.CylinderGeometry(
      r * 0.92,
      r * 0.98,
      0.055,
      faceted ? 12 : 32,
      1,
      false,
      -Math.PI * 0.36,
      Math.PI * 0.72
    );
    brimGeo.scale(1.1, 1, 1.26);
    const bPos = brimGeo.attributes.position;
    for (let i = 0; i < bPos.count; i += 1) {
      const bx = bPos.getX(i);
      const by = bPos.getY(i);
      const bz = bPos.getZ(i);
      bPos.setY(i, by - bx * bx * 0.07 + Math.max(0, bz) * 0.025);
    }
    bPos.needsUpdate = true;
    brimGeo.computeVertexNormals();

    const btnGeo = new THREE.SphereGeometry(0.052, 12, 10);
    geometries.push(domeGeo, brimGeo, btnGeo);

    const g = new THREE.Group();
    g.position.set(0, sockets.hatBaseY, 0.01);
    g.rotation.x = -0.06;
    g.add(new THREE.Mesh(domeGeo, capMat));
    const brim = new THREE.Mesh(brimGeo, visorMat);
    brim.position.set(0, 0.025, 0.28);
    brim.rotation.x = 0.14;
    const btn = new THREE.Mesh(btnGeo, visorMat);
    btn.position.y = r * 0.72 + 0.01;
    g.add(brim, btn);
    target.add(g);
    return;
  }

  if (hat === 'fedora') {
    const feltMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b2a22,
      roughness: 0.88,
      metalness: 0.02,
      sheen: 0.35,
      sheenColor: new THREE.Color(0x7c5c4b),
      bumpMap: textures.feltBump,
      bumpScale: 0.024,
      flatShading: faceted,
      envMap,
      envMapIntensity: 0.42,
    });
    const bandMat = new THREE.MeshStandardMaterial({
      color: 0x1c1411,
      roughness: 0.44,
      metalness: 0.12,
      bumpMap: textures.feltBump,
      bumpScale: 0.01,
    });
    const buckleMat = new THREE.MeshStandardMaterial({
      color: 0xd9a441,
      roughness: 0.22,
      metalness: 0.88,
      envMap,
      envMapIntensity: 1.6,
    });
    materials.push(feltMat, bandMat, buckleMat);

    const brimGeo = new THREE.CylinderGeometry(0.86, 0.90, 0.046, faceted ? 14 : 40, 2);
    brimGeo.scale(1.0, 1, 0.82);
    const brimPos = brimGeo.attributes.position;
    for (let i = 0; i < brimPos.count; i += 1) {
      const bx = brimPos.getX(i);
      const by = brimPos.getY(i);
      const bz = brimPos.getZ(i);
      const r = Math.hypot(bx, bz);
      if (r > 0.50) {
        const edge = (r - 0.50) / 0.44;
        brimPos.setY(i, by - bz * edge * 0.085 + Math.abs(bx) * edge * 0.02);
      }
    }
    brimPos.needsUpdate = true;
    brimGeo.computeVertexNormals();

    const crownGeo = new THREE.CylinderGeometry(0.42, 0.58, 0.41, faceted ? 12 : 36, 8);
    crownGeo.scale(1.02, 1, 0.82);
    const cPos = crownGeo.attributes.position;
    for (let i = 0; i < cPos.count; i += 1) {
      let cx = cPos.getX(i);
      let cy = cPos.getY(i);
      const cz = cPos.getZ(i);
      if (cy > 0.12) {
        const crease = Math.exp(-Math.pow(cx / 0.17, 2)) * 0.09 * ((cy - 0.12) / 0.09);
        cy -= Math.min(0.09, crease);
      }
      if (cz > 0.14 && cy > -0.04) {
        const pinch = Math.exp(-Math.pow((Math.abs(cx) - 0.26) / 0.17, 2)) * 0.048;
        cx -= Math.sign(cx) * pinch;
      }
      cPos.setXYZ(i, cx, cy, cz);
    }
    cPos.needsUpdate = true;
    crownGeo.computeVertexNormals();

    const bandGeo = new THREE.CylinderGeometry(0.56, 0.59, 0.095, faceted ? 12 : 34);
    bandGeo.scale(1.03, 1, 0.83);
    const buckleGeo = new THREE.BoxGeometry(0.095, 0.085, 0.036);
    geometries.push(brimGeo, crownGeo, bandGeo, buckleGeo);

    // Brim rests directly at sockets.hatBaseY (clears both upper CLOVER-POD lobes & headphone arch cleanly)
    const g = new THREE.Group();
    g.position.set(0, sockets.hatBaseY, 0.0);
    g.rotation.set(0.04, 0, -0.035);
    g.add(new THREE.Mesh(brimGeo, feltMat));
    const crown = new THREE.Mesh(crownGeo, feltMat);
    crown.position.y = 0.2;
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.y = 0.068;
    const buckle = new THREE.Mesh(buckleGeo, buckleMat);
    buckle.position.set(-0.49, 0.068, 0.24);
    buckle.rotation.y = -0.92;
    g.add(crown, band, buckle);
    target.add(g);
    return;
  }

  if (hat === 'crown') {
    const goldMat = new THREE.MeshPhysicalMaterial({
      color: 0xf5be36,
      roughness: 0.18,
      metalness: 0.94,
      clearcoat: 0.4,
      bumpMap: textures.brushedMetalBump,
      bumpScale: 0.008,
      envMap,
      envMapIntensity: 2.0,
      flatShading: faceted,
    });
    const velvetMat = new THREE.MeshStandardMaterial({
      color: 0x881337,
      roughness: 0.88,
      bumpMap: textures.feltBump,
      bumpScale: 0.014,
    });
    const gemMat = new THREE.MeshPhysicalMaterial({
      color: 0x38bdf8,
      emissive: 0x0369a1,
      emissiveIntensity: 0.4,
      roughness: 0.06,
      metalness: 0.1,
      clearcoat: 1.0,
      envMap,
      envMapIntensity: 2.2,
    });
    const rubyMat = new THREE.MeshPhysicalMaterial({
      color: 0xf43f5e,
      emissive: 0x881337,
      emissiveIntensity: 0.32,
      roughness: 0.08,
      metalness: 0.1,
      clearcoat: 1.0,
      envMap,
      envMapIntensity: 2.0,
    });
    materials.push(goldMat, velvetMat, gemMat, rubyMat);

    const bandH = 0.16;
    const baseGeo = new THREE.CylinderGeometry(0.39, 0.33, bandH, 30, 1, false);
    const rimGeo = new THREE.TorusGeometry(0.335, 0.025, 10, 30);
    const topTrimGeo = new THREE.TorusGeometry(0.39, 0.016, 8, 30);
    const cushionGeo = new THREE.SphereGeometry(0.30, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const spikeH = 0.165;
    const spikeGeo = new THREE.ConeGeometry(0.082, spikeH, 6);
    const pearlGeo = new THREE.SphereGeometry(0.032, 12, 10);
    const gemGeo = new THREE.OctahedronGeometry(0.042, 0);
    geometries.push(baseGeo, rimGeo, topTrimGeo, cushionGeo, spikeGeo, pearlGeo, gemGeo);

    const g = new THREE.Group();
    // Base rim sits cleanly above the saddle shoulders (no clipping into upper cushion lobes)
    g.position.set(0, sockets.hatBaseY + bandH * 0.5, 0.0);
    g.rotation.z = -0.025;
    g.add(new THREE.Mesh(baseGeo, goldMat));
    const rim = new THREE.Mesh(rimGeo, goldMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -bandH * 0.48;
    const topTrim = new THREE.Mesh(topTrimGeo, goldMat);
    topTrim.rotation.x = Math.PI / 2;
    topTrim.position.y = bandH * 0.48;
    const cushion = new THREE.Mesh(cushionGeo, velvetMat);
    cushion.position.y = 0.035;
    cushion.scale.set(1, 0.46, 1);
    g.add(rim, topTrim, cushion);

    // 5 cohesive flared points with pearls mathematically fused to each exact cone apex
    const spikeBaseR = 0.362;
    const spikeBaseY = bandH * 0.44;
    const flareTilt = 0.12;
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      const dirX = sinA * Math.sin(flareTilt);
      const dirY = Math.cos(flareTilt);
      const dirZ = cosA * Math.sin(flareTilt);

      const spike = new THREE.Mesh(spikeGeo, goldMat);
      spike.position.set(
        sinA * spikeBaseR + dirX * (spikeH * 0.5),
        spikeBaseY + dirY * (spikeH * 0.5),
        cosA * spikeBaseR + dirZ * (spikeH * 0.5)
      );
      spike.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(dirX, dirY, dirZ).normalize()
      );

      const pearl = new THREE.Mesh(pearlGeo, goldMat);
      pearl.position.set(
        sinA * spikeBaseR + dirX * (spikeH + 0.01),
        spikeBaseY + dirY * (spikeH + 0.01),
        cosA * spikeBaseR + dirZ * (spikeH + 0.01)
      );
      g.add(spike, pearl);
    }

    const frontGem = new THREE.Mesh(gemGeo, gemMat);
    frontGem.position.set(0, -0.005, 0.365);
    frontGem.scale.set(0.92, 1.15, 0.55);
    g.add(frontGem);
    for (const side of [-1, 1] as const) {
      const angle = side * 0.58;
      const sideGem = new THREE.Mesh(gemGeo, rubyMat);
      sideGem.position.set(Math.sin(angle) * 0.36, -0.005, Math.cos(angle) * 0.36);
      sideGem.rotation.y = angle;
      sideGem.scale.set(0.68, 0.85, 0.48);
      g.add(sideGem);
    }
    target.add(g);
    return;
  }

  if (hat === 'antlers') {
    const antlerMat = new THREE.MeshStandardMaterial({
      color: 0x855331,
      roughness: 0.72,
      metalness: 0.04,
      bumpMap: textures.feltBump,
      bumpScale: 0.018,
      flatShading: faceted,
    });
    materials.push(antlerMat);

    const tipCapMainGeo = new THREE.SphereGeometry(0.036, 10, 8);
    const tipCapBranchGeo = new THREE.SphereGeometry(0.025, 10, 8);
    geometries.push(tipCapMainGeo, tipCapBranchGeo);

    for (const side of [-1, 1] as const) {
      const baseX = side * 0.46;
      const baseY = evaluatePodHeightAtX(baseX) + sockets.materialOffset - 0.03;
      const mainEnd = new THREE.Vector3(baseX + side * 0.28, baseY + 0.40, 0.03);
      const branchAEnd = new THREE.Vector3(baseX + side * 0.02, baseY + 0.36, 0.09);
      const branchBEnd = new THREE.Vector3(baseX + side * 0.34, baseY + 0.31, 0.08);
      const mainCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(baseX, baseY, -0.02),
        new THREE.Vector3(baseX + side * 0.16, baseY + 0.22, -0.03),
        mainEnd,
      ]);
      const branchA = new THREE.CatmullRomCurve3([
        new THREE.Vector3(baseX + side * 0.11, baseY + 0.17, -0.02),
        branchAEnd,
      ]);
      const branchB = new THREE.CatmullRomCurve3([
        new THREE.Vector3(baseX + side * 0.20, baseY + 0.28, 0.0),
        branchBEnd,
      ]);
      const g1 = new THREE.TubeGeometry(mainCurve, 14, 0.036, 10, false);
      const g2 = new THREE.TubeGeometry(branchA, 8, 0.026, 8, false);
      const g3 = new THREE.TubeGeometry(branchB, 8, 0.023, 8, false);
      geometries.push(g1, g2, g3);
      const cap1 = new THREE.Mesh(tipCapMainGeo, antlerMat);
      cap1.position.copy(mainEnd);
      const cap2 = new THREE.Mesh(tipCapBranchGeo, antlerMat);
      cap2.position.copy(branchAEnd);
      const cap3 = new THREE.Mesh(tipCapBranchGeo, antlerMat);
      cap3.position.copy(branchBEnd);
      target.add(
        new THREE.Mesh(g1, antlerMat),
        new THREE.Mesh(g2, antlerMat),
        new THREE.Mesh(g3, antlerMat),
        cap1,
        cap2,
        cap3
      );
    }
    return;
  }

  if (hat === 'headband') {
    const bandMat = new THREE.MeshPhysicalMaterial({
      color: 0x0ea5e9,
      roughness: 0.42,
      metalness: 0.1,
      bumpMap: textures.knitBump,
      bumpScale: 0.015,
      envMap,
      envMapIntensity: 0.7,
    });
    const badgeMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      roughness: 0.18,
      metalness: 0.9,
      bumpMap: textures.brushedMetalBump,
      bumpScale: 0.01,
      envMap,
      envMapIntensity: 1.8,
    });
    materials.push(bandMat, badgeMat);

    // Contoured ribbon around the upper brow above the eyes, clearing both lobes & material pile
    const bandY = 0.44;
    const rx = sockets.cheekMaxX + sockets.materialOffset + 0.04;
    const rz = evaluatePodFrontZ(0, bandY) + sockets.materialOffset + 0.045;
    const pts: THREE_NS.Vector3[] = [];
    const steps = 36;
    for (let i = 0; i < steps; i += 1) {
      const a = (i / steps) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * rx, bandY, Math.sin(a) * rz));
    }
    const ringCurve = new THREE.CatmullRomCurve3(pts, true);
    const ringGeo = new THREE.TubeGeometry(ringCurve, 40, 0.058, 12, true);
    const badgeGeo = new THREE.BoxGeometry(0.28, 0.105, 0.04);
    geometries.push(ringGeo, badgeGeo);

    const ring = new THREE.Mesh(ringGeo, bandMat);
    const badge = new THREE.Mesh(badgeGeo, badgeMat);
    badge.position.set(0, bandY, rz + 0.04);
    target.add(ring, badge);
  }
}
