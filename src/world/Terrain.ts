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
// caustics: two drifting cellular layers; light gathers along cell borders
vec2 sbCH(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}
float sbCVor(vec2 p, float t) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = 0.5 + 0.42 * sin(t + 6.2831 * sbCH(i + g));
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  return sqrt(d2) - sqrt(d1);
}
float sbCaustic(vec2 p, float t) {
  vec2 w = vec2(sin(p.y * 0.31 + t * 0.4), cos(p.x * 0.27 - t * 0.35)) * 0.6;
  float a = sbCVor(p * 0.62 + w, t * 0.9);
  float b = sbCVor(p * 1.07 - w * 0.7 + 3.1, t * 1.1 + 2.0);
  float c = pow(1.0 - smoothstep(0.0, 0.32, a), 3.0) + 0.6 * pow(1.0 - smoothstep(0.0, 0.26, b), 3.0);
  return c * 1.5;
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
            diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.82, 0.78), clamp(sbDepth * 0.3, 0.0, 1.0)) * exp(-sbDepth * 0.22);
            float sbC = sbCaustic(vFogWorldPos.xz, uTime);
            sbUnder = uSunColorT * sbC * 0.26 * exp(-sbDepth * 0.35) * smoothstep(0.0, 0.3, sbDepth);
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
