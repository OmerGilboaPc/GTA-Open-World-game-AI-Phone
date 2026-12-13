import * as THREE from 'three';
import { G, patchMaterial } from '../render/Globals';
import type { TextureFactory } from '../render/TextureFactory';
import { SEA_LEVEL, WORLD } from './CityPlan';

// Ocean & bay: camera-centred radial grid with Gerstner swell, two layers of
// baked wave normals, depth-aware turquoise-to-navy absorption, sun glitter,
// subsurface glow on crests, shoreline foam bands and whitecaps. Lit by the
// standard PBR pipeline so reflections come from the live sky probe.

const WAVES = /* glsl */ `
uniform sampler2D uHeight;
uniform vec4 uWorldRect; // x0, z0, sizeX, sizeZ
uniform float uSea;
uniform float uWaveScale;
float sbTerrain(vec2 xz) {
  vec2 uv = (xz - uWorldRect.xy) / uWorldRect.zw;
  return texture2D(uHeight, uv).r;
}
void sbWave(vec2 p, vec2 d, float wl, float amp, float q, float t, inout vec3 disp, inout vec3 nrm) {
  float k = 6.28318 / wl;
  float c = sqrt(9.8 / k);
  d = normalize(d);
  float f = k * (dot(d, p) - c * t);
  float co = cos(f), si = sin(f);
  disp.x += q * amp * d.x * co;
  disp.z += q * amp * d.y * co;
  disp.y += amp * si;
  nrm.x -= d.x * k * amp * co;
  nrm.z -= d.y * k * amp * co;
  nrm.y -= q * k * amp * si;
}
vec3 sbOcean(vec2 p, float t, float scale, out vec3 nrm) {
  vec3 disp = vec3(0.0);
  nrm = vec3(0.0, 1.0, 0.0);
  sbWave(p, vec2(-1.0, 0.22), 38.0, 0.30 * scale, 0.55, t, disp, nrm);
  sbWave(p, vec2(-0.9, -0.38), 21.0, 0.17 * scale, 0.6, t, disp, nrm);
  sbWave(p, vec2(-0.65, 0.62), 12.5, 0.09 * scale, 0.6, t, disp, nrm);
  sbWave(p, vec2(-1.0, -0.08), 7.3, 0.05 * scale, 0.5, t, disp, nrm);
  sbWave(p, vec2(-0.35, 0.94), 4.4, 0.025 * scale, 0.4, t, disp, nrm);
  nrm = normalize(nrm);
  return disp;
}
float sbGroups(vec2 p, float t) {
  // slow interference pattern: sets of larger waves roll in with calmer gaps
  float a = sin(dot(p, vec2(0.0061, 0.0023)) + t * 0.11) * sin(dot(p, vec2(-0.0027, 0.0083)) - t * 0.07);
  return 0.62 + 0.38 * a + 0.2 * sin(dot(p, vec2(0.0019, -0.0041)) + 1.7);
}
float sbWaveScale(vec2 p, float depth) {
  float bay = smoothstep(60.0, 220.0, p.x) * 0.85 + 0.15;
  return bay * smoothstep(0.1, 5.0, depth) * uWaveScale * sbGroups(p, uTime);
}
`;

export class Ocean {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: Record<string, THREE.IUniform>;
  waveScale = 1;

  constructor(textures: TextureFactory, heightmap: THREE.Texture) {
    const waveNormals = textures.bake(
      'waveNormals',
      /* glsl */ `
      vec4 bake(vec2 uv) {
        vec2 g = vec2(0.0);
        for (int i = 0; i < 28; i++) {
          float fi = float(i);
          vec2 h = sbHash22(vec2(fi * 3.7, fi * 1.3 + 2.0));
          float ang = h.x * 6.2831;
          float mag = 1.0 + floor(pow(h.y, 1.5) * 14.0);
          vec2 kv = floor(vec2(cos(ang), sin(ang)) * mag + 0.5);
          if (kv == vec2(0.0)) kv = vec2(1.0, 0.0);
          float amp = 1.0 / pow(length(kv), 1.25);
          float ph = sbHash12(vec2(fi, 9.0)) * 6.2831;
          float f = 6.2831 * dot(kv, uv) + ph;
          g += kv * 6.2831 * amp * cos(f);
        }
        vec3 n = normalize(vec3(-g * 0.06, 1.0));
        return vec4(n * 0.5 + 0.5, 1.0);
      }`,
      512,
      { srgb: false },
    );
    const foamTex = textures.bake(
      'foam',
      /* glsl */ `
      vec4 bake(vec2 uv) {
        vec3 v = sbVoronoiP(uv * 18.0, vec2(18.0), 1.0);
        float cells = smoothstep(0.0, 0.35, v.y - v.x);
        float n = sbFbmP(uv * 12.0, vec2(12.0), 5);
        float foam = (1.0 - cells) * 0.7 + n * 0.5;
        float bub = smoothstep(0.55, 0.9, sbVNoiseP(uv * 90.0, vec2(90.0)));
        return vec4(foam, n, bub, 1.0);
      }`,
      512,
      { srgb: false },
    );

    this.uniforms = {
      uHeight: { value: heightmap },
      uWorldRect: { value: new THREE.Vector4(WORLD.x0, WORLD.z0, WORLD.x1 - WORLD.x0, WORLD.z1 - WORLD.z0) },
      uSea: { value: SEA_LEVEL },
      uWaveScale: { value: 1 },
      uWaveNormals: { value: waveNormals },
      uFoamTex: { value: foamTex },
      uTime: G.uTime,
      uRain: G.uRain,
      uSunDirW: G.uSunDir,
      uSunColorW: G.uSunColor,
      uNightW: G.uNight,
    };

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.05,
      metalness: 0.0,
      transparent: true,
      depthWrite: true,
      envMapIntensity: 1.0,
    });
    this.material = mat;
    const U = this.uniforms;
    patchMaterial(mat, {
      key: 'ocean',
      noShadows: false,
      custom: (s) => {
        Object.assign(s.uniforms, U);
        s.vertexShader = s.vertexShader
          .replace('#include <common>', `#include <common>\nuniform float uTime;\n${WAVES}\nvarying float vWaveH;\nvarying float vDepthV;`)
          .replace(
            '#include <beginnormal_vertex>',
            `vec3 sbWp = (modelMatrix * vec4(position, 1.0)).xyz;
             float sbDepth = uSea - sbTerrain(sbWp.xz);
             vec3 sbN;
             vec3 sbDisp = sbOcean(sbWp.xz, uTime, sbWaveScale(sbWp.xz, sbDepth), sbN);
             vWaveH = sbDisp.y;
             vDepthV = sbDepth;
             vec3 objectNormal = sbN;
             #ifdef USE_TANGENT
               vec3 objectTangent = vec3( tangent.xyz );
             #endif`,
          )
          .replace('#include <begin_vertex>', 'vec3 transformed = position + sbDisp;');
        s.fragmentShader = s.fragmentShader
          .replace(
            '#include <envmap_physical_pars_fragment>',
            THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
              'reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );',
              `reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );
               reflectVec.y = abs(reflectVec.y) * 0.92 + 0.03;
               reflectVec = normalize(reflectVec);`,
            ),
          )
          .replace(
            '#include <common>',
            `#include <common>
             uniform sampler2D uHeight;
             uniform vec4 uWorldRect;
             uniform float uSea;
             uniform sampler2D uWaveNormals;
             uniform sampler2D uFoamTex;
             uniform float uTime;
             uniform float uRain;
             uniform vec3 uSunDirW;
             uniform vec3 uSunColorW;
             uniform float uNightW;
             varying float vWaveH;
             varying float vDepthV;
             float sbTerrainF(vec2 xz) { return texture2D(uHeight, (xz - uWorldRect.xy) / uWorldRect.zw).r; }`,
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
             vec3 sbW = vFogWorldPos;
             float sbDepth = uSea - sbTerrainF(sbW.xz);
             float sbDist = length(sbW - cameraPosition);
             vec3 sbV = normalize(cameraPosition - sbW);
             // detail normals (world space)
             // three octaves at unrelated scales and rotations so no tile repeats,
             // with a large-scale breeze mask varying the chop
             vec2 uv1 = sbW.xz * 0.031 + vec2(uTime * 0.010, uTime * 0.004);
             vec2 uv2 = mat2(0.80, -0.60, 0.60, 0.80) * sbW.xz * 0.093 + vec2(-uTime * 0.017, uTime * 0.012);
             vec2 uv3 = mat2(0.28, 0.96, -0.96, 0.28) * sbW.xz * 0.29 + vec2(uTime * 0.028, -uTime * 0.02);
             vec3 n1 = texture2D(uWaveNormals, uv1).xzy * 2.0 - 1.0;
             vec3 n2 = texture2D(uWaveNormals, uv2).xzy * 2.0 - 1.0;
             vec3 n3 = texture2D(uWaveNormals, uv3).xzy * 2.0 - 1.0;
             n2.xz = mat2(0.80, 0.60, -0.60, 0.80) * n2.xz;
             n3.xz = mat2(0.28, -0.96, 0.96, 0.28) * n3.xz;
             float breeze = texture2D(uFoamTex, sbW.xz * 0.0023 + vec2(uTime * 0.0015, 0.0)).g;
             breeze = 0.55 + 0.9 * smoothstep(0.25, 0.75, breeze);
             float detailFade = 1.0 - smoothstep(60.0, 900.0, sbDist);
             vec2 sbSlope = (n1.xz * 0.8 + n2.xz * 0.6 + n3.xz * 0.35 * detailFade) * mix(0.35, 1.0, detailFade) * breeze;
             // the bay and the marina channel are sheltered: gentler chop
             sbSlope *= mix(0.5, 1.0, smoothstep(40.0, 200.0, sbW.x));
             sbSlope *= 1.0 + uRain * 0.6;
             // absorption colour by depth (Miami turquoise shallows -> navy deep)
             // water scatters little light: bright turquoise only where white
             // sand shows through the shallows, deep green-blue beyond
             float dk = 1.0 - exp(-max(sbDepth, 0.0) * 0.2);
             vec3 shallow = vec3(0.05, 0.42, 0.40);
             vec3 mid = vec3(0.012, 0.15, 0.19);
             vec3 deep = vec3(0.004, 0.035, 0.075);
             vec3 waterCol = mix(shallow, mid, smoothstep(0.05, 0.55, dk));
             waterCol = mix(waterCol, deep, smoothstep(0.45, 0.97, dk));
             waterCol *= mix(1.0, 0.55, uRain);
             // foam: shoreline bands + crests + sandbar breakers
             vec4 ft = texture2D(uFoamTex, sbW.xz * 0.06 + vec2(uTime * 0.01, 0.0));
             vec4 ft2 = texture2D(uFoamTex, sbW.xz * 0.15 - vec2(0.0, uTime * 0.015));
             float shoreBand = sin(sbDepth * 5.5 - uTime * 1.7 + ft.g * 3.0);
             // swash edge, thin foam lines rolling in, and breakers over the sandbar
             float swash = smoothstep(0.3, 0.0, sbDepth);
             float lines = smoothstep(0.6, 0.97, shoreBand) * smoothstep(1.0, 0.12, sbDepth);
             float bar = smoothstep(0.08, 0.32, vWaveH) * smoothstep(2.3, 1.3, sbDepth) * smoothstep(0.5, 1.0, sbDepth);
             float shore = swash * 0.85 + lines * 0.75 + bar * 0.7;
             // whitecaps: only on the tallest crests, in scattered patches
             float capMask = smoothstep(0.58, 0.8, texture2D(uFoamTex, sbW.xz * 0.0085 + vec2(-uTime * 0.004, uTime * 0.002)).g);
             float crest = smoothstep(0.26, 0.5, vWaveH) * 0.55 * capMask * smoothstep(3.0, 9.0, sbDepth) * smoothstep(120.0, 220.0, sbW.x);
             float foam = clamp((shore + crest) * (ft.r * 0.8 + ft2.r * 0.5) * 1.3, 0.0, 1.0);
             foam *= smoothstep(-0.05, 0.05, sbDepth);
             // opacity: deeper water is opaque, shallows show the sand
             float fres = pow(1.0 - max(dot(sbV, vec3(0.0, 1.0, 0.0)), 0.0), 5.0);
             float alpha = clamp(1.0 - exp(-max(sbDepth, 0.0) * 0.85) + fres * 0.5, 0.0, 1.0);
             alpha = max(alpha, foam);
             alpha *= smoothstep(-0.08, 0.06, sbDepth + vWaveH * 0.5);
             diffuseColor.rgb = mix(waterCol, vec3(0.92, 0.95, 0.96), foam);
             diffuseColor.a = alpha;
             float sbFoam = foam;
             // subsurface glow through crests when looking towards the sun
             float sss = pow(max(dot(-sbV, uSunDirW), 0.0), 3.0) * smoothstep(-0.1, 0.35, vWaveH);
             vec3 sbEmis = vec3(0.05, 0.4, 0.35) * sss * uSunColorW * 0.35 * (1.0 - foam);
             `,
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
             roughnessFactor = mix(0.035, 0.16, smoothstep(40.0, 1500.0, sbDist)) + uRain * 0.08;
             roughnessFactor = mix(roughnessFactor, 0.8, sbFoam);`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
             {
               vec3 nW = normalize(vec3(-sbSlope.x, 1.0, -sbSlope.y));
               vec3 nV = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
               // blend detail with geometric wave normal (already in 'normal')
               vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
               normal = normalize(normal + (nV - upV));
             }`,
          )
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += sbEmis;');
      },
    });

    // radial grid: dense near the camera, reaching the horizon
    const seg = 160,
      rings = 90,
      R = 5500;
    const pos: number[] = [0, 0, 0];
    const idx: number[] = [];
    for (let r = 1; r <= rings; r++) {
      const t = r / rings;
      const rad = 1.0 + R * Math.pow(t, 3.2);
      for (let s = 0; s < seg; s++) {
        const a = (s / seg) * Math.PI * 2;
        pos.push(Math.cos(a) * rad, 0, Math.sin(a) * rad);
      }
    }
    for (let s = 0; s < seg; s++) idx.push(0, 1 + ((s + 1) % seg), 1 + s);
    for (let r = 1; r < rings; r++) {
      const a0 = 1 + (r - 1) * seg,
        b0 = 1 + r * seg;
      for (let s = 0; s < seg; s++) {
        const s1 = (s + 1) % seg;
        idx.push(a0 + s, a0 + s1, b0 + s, a0 + s1, b0 + s1, b0 + s);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 10;
    this.mesh.position.y = SEA_LEVEL;
    this.mesh.name = 'ocean';
  }

  update(camera: THREE.Camera) {
    const snap = 2;
    this.mesh.position.x = Math.round(camera.position.x / snap) * snap;
    this.mesh.position.z = Math.round(camera.position.z / snap) * snap;
    this.uniforms.uWaveScale.value = this.waveScale;
  }
}

/** CPU evaluation of the swell height (for floating objects / boats). */
export function oceanHeight(x: number, z: number, t: number, depth: number, scale = 1) {
  const waves: [number, number, number, number][] = [
    [-1.0, 0.22, 38.0, 0.3],
    [-0.9, -0.38, 21.0, 0.17],
    [-0.65, 0.62, 12.5, 0.09],
    [-1.0, -0.08, 7.3, 0.05],
  ];
  const bay = Math.min(Math.max((x - 60) / 160, 0), 1) * 0.85 + 0.15;
  const groups =
    0.62 + 0.38 * Math.sin(x * 0.0061 + z * 0.0023 + t * 0.11) * Math.sin(-x * 0.0027 + z * 0.0083 - t * 0.07) + 0.2 * Math.sin(x * 0.0019 - z * 0.0041 + 1.7);
  const s = bay * Math.min(Math.max((depth - 0.1) / 4.9, 0), 1) * scale * groups;
  let y = 0;
  for (const [dx, dz, wl, a] of waves) {
    const l = Math.hypot(dx, dz);
    const k = 6.28318 / wl;
    const c = Math.sqrt(9.8 / k);
    y += a * s * Math.sin(k * ((dx / l) * x + (dz / l) * z - c * t));
  }
  return SEA_LEVEL + y;
}
