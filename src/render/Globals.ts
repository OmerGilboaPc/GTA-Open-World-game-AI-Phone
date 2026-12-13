import * as THREE from 'three';
import { GLSL_EQUIRECT, GLSL_NOISE } from './glsl';

// Global shader uniforms shared (by reference) between every patched material.
export const G = {
  uTime: { value: 0 },
  uWetness: { value: 0 },
  uRain: { value: 0 },
  uSkyTex: { value: null as THREE.Texture | null },
  /** x: density, y: height falloff, z: base height, w: max opacity */
  uFogParams: { value: new THREE.Vector4(0.0016, 0.03, 0, 0.98) },
  uFogTint: { value: new THREE.Color(1, 1, 1) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uSunFogColor: { value: new THREE.Color(0, 0, 0) },
  /** 0 = full day, 1 = full night. */
  uNight: { value: 0 },
  /** Strength of artificial lighting (windows, neon, street lights). */
  uCityLights: { value: 0 },
  uLightning: { value: 0 },
};

// ---------------------------------------------------------------------------
// Global fog override: physically-motivated exponential height fog whose colour
// is sampled from the sky LUT, so distant geometry dissolves exactly into the
// sky gradient (including the warm glow around the setting sun).
// ---------------------------------------------------------------------------

const FOG_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vFogWorldPos;
#endif
`;

const FOG_VERTEX = /* glsl */ `
#ifdef USE_FOG
  {
    vec4 sbFogWP = vec4( transformed, 1.0 );
    #ifdef USE_BATCHING
      sbFogWP = batchingMatrix * sbFogWP;
    #endif
    #ifdef USE_INSTANCING
      sbFogWP = instanceMatrix * sbFogWP;
    #endif
    vFogWorldPos = ( modelMatrix * sbFogWP ).xyz;
  }
#endif
`;

const FOG_PARS_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying vec3 vFogWorldPos;
  uniform sampler2D uSkyTex;
  uniform vec4 uFogParams;
  uniform vec3 uFogTint;
  uniform vec3 uSunDir;
  uniform vec3 uSunFogColor;
  ${GLSL_EQUIRECT}
  vec3 sbFogColor(vec3 rd) {
    vec3 hd = normalize(vec3(rd.x, max(rd.y, 0.0) * 0.6 + 0.015, rd.z));
    vec3 c = texture2D(uSkyTex, sbDirToEquirect(hd)).rgb * uFogTint;
    float sd = max(dot(rd, uSunDir), 0.0);
    c += uSunFogColor * (pow(sd, 10.0) * 0.6 + pow(sd, 48.0) * 1.2);
    return c;
  }
  float sbFogFactor(vec3 wp) {
    vec3 d = wp - cameraPosition;
    float dist = length(d);
    vec3 rd = d / max(dist, 1e-4);
    float a = uFogParams.x;
    float b = uFogParams.y;
    float h0 = max(cameraPosition.y - uFogParams.z, -10.0);
    float amt;
    float ry = rd.y * dist * b;
    if (abs(ry) > 1e-3) amt = a * exp(-h0 * b) * dist * (1.0 - exp(-ry)) / ry;
    else amt = a * exp(-h0 * b) * dist;
    return min(1.0 - exp(-max(amt, 0.0)), uFogParams.w);
  }
#endif
`;

const FOG_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
  {
    vec3 sbRd = normalize(vFogWorldPos - cameraPosition);
    float sbF = sbFogFactor(vFogWorldPos);
    #ifdef SB_FOG_ADDITIVE
      gl_FragColor.rgb *= 1.0 - sbF;
    #else
      gl_FragColor.rgb = mix(gl_FragColor.rgb, sbFogColor(sbRd), sbF);
    #endif
  }
#endif
`;

let chunksInstalled = false;
export function installShaderChunks() {
  if (chunksInstalled) return;
  chunksInstalled = true;
  THREE.ShaderChunk.fog_pars_vertex = FOG_PARS_VERTEX;
  THREE.ShaderChunk.fog_vertex = FOG_VERTEX;
  THREE.ShaderChunk.fog_pars_fragment = FOG_PARS_FRAGMENT;
  THREE.ShaderChunk.fog_fragment = FOG_FRAGMENT;
}

// ---------------------------------------------------------------------------
// Material patching: global uniforms, wet-weather response, CSM hook chaining
// and optional per-material shader customisation.
// ---------------------------------------------------------------------------

export type WetMode = 'none' | 'surface' | 'ground';

export interface PatchOptions {
  wet?: WetMode;
  /** Extra hook run after the global patch. */
  custom?: (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => void;
  /** Must change whenever the custom hook generates different code. */
  key?: string;
  /** Skip CSM shadow setup (e.g. unlit or shadow-less materials). */
  noShadows?: boolean;
  /** Fog blends towards black instead of sky (additive effects). */
  additiveFog?: boolean;
}

type ShadowSetup = (mat: THREE.Material) => void;
let shadowSetup: ShadowSetup | null = null;
const patched = new Set<THREE.Material>();

export function setShadowSetup(fn: ShadowSetup | null) {
  shadowSetup = fn;
}

export function allPatchedMaterials() {
  return patched;
}

const WET_PARS = /* glsl */ `
uniform float uWetness;
uniform float uRain;
uniform float uTime;
${GLSL_NOISE}
`;

const WET_FRAGMENT = /* glsl */ `
#if defined(SB_WET) && defined(USE_FOG)
{
  vec3 sbUpV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float sbUp = clamp(dot(normal, sbUpV), 0.0, 1.0);
  float sbWet = uWetness * mix(0.45, 1.0, sbUp);
  #if SB_WET == 2
    // Puddles collect in low-frequency noise basins on horizontal ground.
    vec2 sbP = vFogWorldPos.xz;
    float sbN = sbFbm(sbP * 0.11, 3) * 0.75 + sbVNoise(sbP * 0.9) * 0.25;
    float sbPuddle = smoothstep(0.62 - uWetness * 0.22, 0.66 - uWetness * 0.2, sbN) * sbUp * smoothstep(0.25, 0.7, uWetness);
    // Rain ripples: expanding rings in a jittered grid.
    if (uRain > 0.01 && sbPuddle > 0.01) {
      vec2 sbG = sbP * 2.2;
      vec2 sbI = floor(sbG);
      vec2 sbF = fract(sbG) - 0.5;
      float sbH = sbHash12(sbI);
      float sbT = fract(uTime * 1.3 + sbH);
      vec2 sbO = (sbHash22(sbI) - 0.5) * 0.5;
      float sbR = length(sbF - sbO);
      float sbRing = sin((sbR - sbT * 0.45) * 60.0) * smoothstep(0.45, 0.0, sbR) * (1.0 - sbT) * step(sbR, sbT * 0.45 + 0.02);
      vec2 sbDir = normalize(sbF - sbO + 1e-4);
      vec3 sbRipN = normalize(vec3(sbDir.x * sbRing * 0.35, 1.0, sbDir.y * sbRing * 0.35));
      vec3 sbRipV = normalize((viewMatrix * vec4(sbRipN, 0.0)).xyz);
      normal = normalize(mix(normal, sbRipV, sbPuddle * uRain));
    }
    normal = normalize(mix(normal, sbUpV, sbPuddle * 0.85));
    sbWet = max(sbWet, sbPuddle);
    roughnessFactor = mix(roughnessFactor, 0.03, sbPuddle);
  #endif
  diffuseColor.rgb *= mix(1.0, 0.55, sbWet * (1.0 - metalnessFactor));
  roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.25 + 0.04, sbWet);
}
#endif
`;

export function patchMaterial<T extends THREE.Material>(mat: T, opts: PatchOptions = {}): T {
  if (mat.userData.sbPatched) return mat;
  mat.userData.sbPatched = true;
  mat.userData.sbOpts = opts;
  patched.add(mat);
  const lit = (mat as any).isMeshStandardMaterial || (mat as any).isMeshPhongMaterial || (mat as any).isMeshLambertMaterial;
  applyPatch(mat, lit && !opts.noShadows);
  return mat;
}

function applyPatch(mat: THREE.Material, withShadows: boolean) {
  const opts: PatchOptions = mat.userData.sbOpts ?? {};
  delete (mat as any).onBeforeCompile;
  if (withShadows && shadowSetup) shadowSetup(mat);
  const csmHook = mat.onBeforeCompile;
  const wet = opts.wet ?? 'none';
  const isStd = (mat as any).isMeshStandardMaterial;
  mat.defines = mat.defines ?? {};
  if (wet !== 'none' && isStd) (mat.defines as any).SB_WET = wet === 'ground' ? 2 : 1;
  if (opts.additiveFog) (mat.defines as any).SB_FOG_ADDITIVE = 1;
  mat.onBeforeCompile = (shader, renderer) => {
    if (csmHook && csmHook !== THREE.Material.prototype.onBeforeCompile) csmHook.call(mat, shader, renderer);
    shader.uniforms.uSkyTex = G.uSkyTex;
    shader.uniforms.uFogParams = G.uFogParams;
    shader.uniforms.uFogTint = G.uFogTint;
    shader.uniforms.uSunDir = G.uSunDir;
    shader.uniforms.uSunFogColor = G.uSunFogColor;
    if (isStd && wet !== 'none') {
      shader.uniforms.uWetness = G.uWetness;
      shader.uniforms.uRain = G.uRain;
      shader.uniforms.uTime = G.uTime;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + WET_PARS)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + WET_FRAGMENT);
    }
    opts.custom?.(shader, renderer);
  };
  const key = `sb|${wet}|${opts.key ?? ''}|${opts.additiveFog ? 1 : 0}|${withShadows ? (mat.defines as any).CSM_CASCADES ?? 's' : 'n'}`;
  mat.customProgramCacheKey = () => key;
  mat.needsUpdate = true;
}

/** Re-run shadow setup on every material (after CSM is rebuilt). */
export function repatchAll() {
  for (const m of patched) {
    const lit = (m as any).isMeshStandardMaterial || (m as any).isMeshPhongMaterial || (m as any).isMeshLambertMaterial;
    const opts: PatchOptions = m.userData.sbOpts ?? {};
    if (m.defines) {
      delete (m.defines as any).USE_CSM;
      delete (m.defines as any).CSM_CASCADES;
      delete (m.defines as any).CSM_FADE;
    }
    applyPatch(m, lit && !opts.noShadows);
  }
}

/** Patch every material in an object tree that has not been patched yet. */
export function patchObject(obj: THREE.Object3D, opts: PatchOptions = {}) {
  obj.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    if (Array.isArray(m)) m.forEach((mm) => patchMaterial(mm, opts));
    else patchMaterial(m, opts);
  });
}
