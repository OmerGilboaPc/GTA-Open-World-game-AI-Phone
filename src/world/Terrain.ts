import * as THREE from 'three';
import { BEACH_X0, LAND, SEA_LEVEL, WORLD, terrainHeight } from './CityPlan';
import { G, patchMaterial } from '../render/Globals';
import type { MaterialLib } from '../render/Materials';

// Beach + shallow sea floor mesh and a heightmap texture used by the ocean
// shader for depth-based colour, transparency and shoreline foam.

export const HEIGHTMAP_RES = 1024;

export function buildHeightmap(): THREE.DataTexture {
  const n = HEIGHTMAP_RES;
  const data = new Uint16Array(n * n);
  for (let j = 0; j < n; j++) {
    const z = WORLD.z0 + ((j + 0.5) / n) * (WORLD.z1 - WORLD.z0);
    for (let i = 0; i < n; i++) {
      const x = WORLD.x0 + ((i + 0.5) / n) * (WORLD.x1 - WORLD.x0);
      let h = terrainHeight(x, z);
      // land plateau is solid (no water) - mark well above sea level
      if (x >= LAND.x0 && x <= BEACH_X0 && z >= LAND.z0 && z <= LAND.z1) h = 1.0;
      data[j * n + i] = THREE.DataUtils.toHalfFloat(h);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const CAUSTICS = /* glsl */ `
float sbCaustic(vec2 p, float t) {
  vec2 q = p * 0.55;
  float c = 0.0;
  for (int i = 0; i < 3; i++) {
    q += vec2(sin(q.y * 1.7 + t * 0.8 + float(i)), cos(q.x * 1.4 - t * 0.65 + float(i) * 1.3)) * 0.55;
    c += abs(sin(q.x * 1.1 + q.y * 0.9));
  }
  c /= 3.0;
  return pow(clamp(1.0 - c, 0.0, 1.0), 5.0) * 3.0;
}
`;

export function buildTerrain(mats: MaterialLib): THREE.Group {
  const group = new THREE.Group();
  group.name = 'terrain';

  // sand material: wet band at the waterline, caustics + tint below water
  const sand = mats.sand;
  sand.userData.sbPatched = false;
  patchMaterial(sand, {
    wet: 'ground',
    key: 'sand',
    custom: (s) => {
      s.uniforms.uSunColorT = G.uSunColor;
      s.uniforms.uNightT = G.uNight;
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform vec3 uSunColorT;\nuniform float uNightT;\n${CAUSTICS}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float sbH = vFogWorldPos.y;
          float sbRun = ${SEA_LEVEL.toFixed(2)} + 0.12 + 0.18 * (0.5 + 0.5 * sin(uTime * 0.55 + vFogWorldPos.z * 0.045)) ;
          float sandWet = smoothstep(sbRun + 0.45, sbRun, sbH);
          diffuseColor.rgb *= mix(1.0, 0.58, sandWet);
          float sbDepth = ${SEA_LEVEL.toFixed(2)} - sbH;
          vec3 sbUnder = vec3(0.0);
          if (sbDepth > 0.0) {
            diffuseColor.rgb *= mix(vec3(1.0), vec3(0.55, 0.85, 0.8), clamp(sbDepth * 0.25, 0.0, 1.0));
            float sbC = sbCaustic(vFogWorldPos.xz, uTime);
            sbUnder = uSunColorT * sbC * 0.35 * exp(-sbDepth * 0.35) * smoothstep(0.0, 0.3, sbDepth);
          }
          `,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.22, sandWet);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += sbUnder * diffuseColor.rgb;');
    },
  });

  // beach heightfield in strips (for culling)
  const x0 = BEACH_X0 - 4,
    x1 = 470;
  const z0 = LAND.z0 - 80,
    z1 = LAND.z1 + 80;
  const dx = 2.5,
    dz = 3;
  const nx = Math.ceil((x1 - x0) / dx);
  const stripZ = 120;
  for (let sz = z0; sz < z1; sz += stripZ) {
    const ez = Math.min(sz + stripZ, z1);
    const nz = Math.ceil((ez - sz) / dz);
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j <= nz; j++) {
      const z = sz + ((ez - sz) * j) / nz;
      for (let i = 0; i <= nx; i++) {
        // denser near the dry beach, sparser offshore
        const t = i / nx;
        const x = x0 + (x1 - x0) * Math.pow(t, 1.6);
        const h = terrainHeight(x, z);
        pos.push(x, h, z);
        uv.push(x, -z);
      }
    }
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i;
        const b = a + nx + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, sand);
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    group.add(m);
  }

  // deep sea floor plane for the bay & channels
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD.x1 - WORLD.x0, WORLD.z1 - WORLD.z0, 1, 1).rotateX(-Math.PI / 2),
    patchMaterial(new THREE.MeshStandardMaterial({ color: 0x55503f, roughness: 1 })),
  );
  floor.position.set((WORLD.x0 + WORLD.x1) / 2, SEA_LEVEL - 4.2, (WORLD.z0 + WORLD.z1) / 2);
  floor.matrixAutoUpdate = false;
  floor.updateMatrix();
  group.add(floor);
  return group;
}
