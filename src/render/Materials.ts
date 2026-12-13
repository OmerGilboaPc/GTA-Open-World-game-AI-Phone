import * as THREE from 'three';
import type { TextureFactory, PBRTextures } from './TextureFactory';
import { G, patchMaterial } from './Globals';

// Procedural PBR material library. Every surface is a GLSL function baked to
// albedo / normal / ORM textures on the GPU at load time.

const S_ASPHALT = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // aggregate stones
  vec3 v = sbVoronoiP(uv * 260.0, vec2(260.0), 0.9);
  float stone = smoothstep(0.42, 0.12, v.x);
  vec3 v2 = sbVoronoiP(uv * 90.0 + 3.1, vec2(90.0), 1.0);
  float big = smoothstep(0.3, 0.05, v2.x) * step(0.72, v2.z);
  float fine = sbVNoiseP(uv * 700.0, vec2(700.0));
  float patches = sbFbmP(uv * 3.0, vec2(3.0), 5);
  float tone = 0.085 + 0.03 * (patches - 0.5);
  vec3 binder = vec3(tone * 0.92, tone * 0.94, tone);
  vec3 stoneCol = mix(vec3(0.16, 0.155, 0.15), vec3(0.24, 0.22, 0.2), v.z) * (0.85 + 0.3 * fine);
  albedo = mix(binder, stoneCol, stone * 0.55 + big * 0.5);
  albedo *= 0.92 + 0.16 * fine;
  // sealed crack lines (tar snakes)
  vec3 cr = sbVoronoiP(uv * 5.0 + sbGFbmP(uv * 6.0, vec2(6.0), 3) * 0.25, vec2(5.0), 1.0);
  float crack = smoothstep(0.035, 0.0, cr.y - cr.x) * smoothstep(0.45, 0.65, sbFbmP(uv * 4.0 + 7.0, vec2(4.0), 3));
  albedo = mix(albedo, vec3(0.028, 0.028, 0.03), crack * 0.9);
  // oil / tyre stains
  float stain = smoothstep(0.6, 0.85, sbFbmP(uv * 6.0 + 13.0, vec2(6.0), 4));
  albedo *= 1.0 - stain * 0.35;
  height = stone * 0.6 + big * 0.5 + fine * 0.2 - crack * 0.4;
  rough = mix(0.9, 0.72, stone) - stain * 0.25 + crack * -0.2;
  ao = 1.0 - (1.0 - stone) * 0.25;
  metal = 0.0;
}`;

const S_SIDEWALK = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // 4x4 slabs of 1.5m in a 6m tile
  vec2 g = uv * 4.0;
  vec2 id = floor(g);
  vec2 f = fract(g);
  float e = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  float joint = smoothstep(0.012, 0.004, e);
  float h = sbHash12(mod(id, 4.0) + 11.0);
  float broom = sbVNoiseP(vec2(uv.x * 900.0, uv.y * 30.0), vec2(900.0, 30.0));
  float grain = sbVNoiseP(uv * 600.0, vec2(600.0));
  float blot = sbFbmP(uv * 5.0, vec2(5.0), 5);
  vec3 base = mix(vec3(0.52, 0.5, 0.47), vec3(0.62, 0.6, 0.56), h);
  base *= 0.9 + 0.12 * blot + 0.06 * grain;
  // dark gum / stains
  vec3 sp = sbVoronoiP(uv * 40.0, vec2(40.0), 1.0);
  float gum = smoothstep(0.08, 0.03, sp.x) * step(0.9, sp.z);
  float dirt = smoothstep(0.55, 0.8, sbFbmP(uv * 9.0 + 4.0, vec2(9.0), 4));
  albedo = base * (1.0 - 0.25 * dirt) * (1.0 - 0.5 * gum);
  albedo = mix(albedo, albedo * 0.45, joint);
  height = (1.0 - joint) * 0.6 + broom * 0.08 + grain * 0.05 - gum * 0.1 + h * 0.06;
  rough = 0.82 + 0.1 * grain - gum * 0.3;
  ao = 1.0 - joint * 0.5;
  metal = 0.0;
}`;

const S_PAVERS = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // herringbone-ish basket weave of 20x10cm clay pavers in a 2.4m tile
  vec2 p = uv * 12.0;
  vec2 cell = floor(p);
  vec2 f = fract(p);
  float alt = mod(cell.x + cell.y, 2.0);
  vec2 q = alt > 0.5 ? f.yx : f;
  float sub = floor(q.y * 2.0);
  vec2 bf = vec2(q.x, fract(q.y * 2.0));
  float e = min(min(bf.x, 1.0 - bf.x) * 1.0, min(bf.y, 1.0 - bf.y) * 0.5);
  float joint = smoothstep(0.03, 0.012, e);
  float h = sbHash12(mod(cell, 12.0) * 2.0 + sub + 1.0);
  vec3 c1 = vec3(0.47, 0.25, 0.16), c2 = vec3(0.6, 0.38, 0.24), c3 = vec3(0.55, 0.45, 0.35);
  vec3 base = h < 0.5 ? mix(c1, c2, h * 2.0) : mix(c2, c3, (h - 0.5) * 2.0);
  float grain = sbVNoiseP(uv * 500.0, vec2(500.0));
  float wear = sbFbmP(uv * 4.0, vec2(4.0), 4);
  base *= 0.85 + 0.2 * grain;
  base = mix(base, vec3(0.42, 0.38, 0.34), smoothstep(0.5, 0.75, wear) * 0.5);
  albedo = mix(base, vec3(0.3, 0.28, 0.25), joint);
  float bevel = smoothstep(0.0, 0.08, e);
  height = bevel * 0.8 + grain * 0.1;
  rough = 0.78 + grain * 0.12;
  ao = 1.0 - joint * 0.6;
  metal = 0.0;
}`;

const S_SAND = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  vec2 w = vec2(sbGFbmP(uv * 3.0, vec2(3.0), 4), sbGFbmP(uv * 3.0 + 5.2, vec2(3.0), 4));
  // wind ripples only in patches; most of a busy beach is trampled and lumpy
  float rip = sin((uv.x * 6.2831 * 28.0) + (uv.y * 6.2831 * 6.0) + w.x * 9.0);
  rip = pow(rip * 0.5 + 0.5, 1.6);
  float ripMask = smoothstep(0.5, 0.78, sbFbmP(uv * 2.0 + 7.3, vec2(2.0), 4));
  float grain = sbVNoiseP(uv * 900.0, vec2(900.0));
  float grain2 = sbVNoiseP(uv * 400.0 + 3.0, vec2(400.0));
  float big = sbFbmP(uv * 4.0, vec2(4.0), 5);
  float lumps = sbFbmP(uv * 14.0 + 2.1, vec2(14.0), 4);
  // trampled: soft scuffs where people walked
  vec3 fp = sbVoronoiP(uv * 9.0 + w * 0.6, vec2(9.0), 1.0);
  float dimple = smoothstep(0.5, 0.1, fp.x) * step(0.72, fp.z) * 0.5;
  vec3 base = mix(vec3(0.56, 0.47, 0.35), vec3(0.70, 0.62, 0.49), big);
  base *= 0.9 + 0.12 * grain + 0.04 * rip * ripMask;
  // shell fragments and dark grains
  vec3 sh = sbVoronoiP(uv * 120.0, vec2(120.0), 1.0);
  float shell = smoothstep(0.12, 0.05, sh.x) * step(0.93, sh.z);
  float dark = step(0.86, grain2) * 0.3;
  albedo = base * (1.0 - dark * 0.4) * (1.0 - dimple * 0.06) + shell * vec3(0.25, 0.22, 0.2);
  height = rip * ripMask * 0.22 + big * 0.4 + lumps * 0.45 + grain * 0.15 - dimple * 0.25 + shell * 0.2;
  rough = 0.92 - shell * 0.3;
  ao = (0.92 + 0.08 * rip * ripMask) * (1.0 - dimple * 0.15);
  metal = 0.0;
}`;

const S_GRASS = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // St. Augustine lawn seen from above: dense broad blades with clumping
  float clumps = sbFbmP(uv * 6.0, vec2(6.0), 5);
  vec3 v = sbVoronoiP(uv * 140.0, vec2(140.0), 1.0);
  // blade noise kept under the bake resolution (higher frequencies alias into
  // a visible chevron moire at distance)
  float blade = sbVNoiseP(vec2(uv.x * 320.0, uv.y * 110.0) + v.z * 10.0, vec2(320.0, 110.0));
  float blade2 = sbVNoiseP(vec2(uv.x * 110.0, uv.y * 320.0) + 7.0, vec2(110.0, 320.0));
  float b = max(blade, blade2);
  vec3 dark = vec3(0.045, 0.09, 0.025);
  vec3 lite = vec3(0.16, 0.26, 0.06);
  vec3 dry = vec3(0.32, 0.3, 0.14);
  vec3 c = mix(dark, lite, b * 0.8 + 0.2 * v.z);
  // dry patches come from world-space noise in the material (a baked patch
  // repeats every tile and reads as a pattern)
  c = mix(c, dry, smoothstep(0.7, 0.95, clumps) * 0.15);
  c *= 0.9 + 0.2 * clumps;
  albedo = c;
  height = b * 0.8 + clumps * 0.3;
  rough = 0.85;
  ao = 0.6 + 0.4 * b;
  metal = 0.0;
}`;

const S_STUCCO = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  float n1 = sbFbmP(uv * 24.0, vec2(24.0), 5);
  float n2 = sbVNoiseP(uv * 220.0, vec2(220.0));
  float n3 = sbFbmP(uv * 3.0, vec2(3.0), 4);
  // trowel swirls
  float sw = sbGFbmP(uv * 8.0, vec2(8.0), 4);
  float l = 0.84 + 0.08 * (n3 - 0.5) + 0.05 * (n1 - 0.5) + 0.03 * n2;
  albedo = vec3(l);
  height = n1 * 0.5 + n2 * 0.35 + sw * 0.25;
  rough = 0.88 + 0.08 * n2;
  ao = 1.0;
  metal = 0.0;
}`;

const S_ROOF = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  vec3 v = sbVoronoiP(uv * 300.0, vec2(300.0), 1.0);
  float gravel = smoothstep(0.5, 0.1, v.x);
  float blot = sbFbmP(uv * 5.0, vec2(5.0), 5);
  // membrane seams
  float seam = smoothstep(0.006, 0.0, abs(fract(uv.y * 6.0) - 0.5) - 0.495);
  vec3 c = mix(vec3(0.42, 0.41, 0.4), vec3(0.6, 0.58, 0.56), v.z) * (0.85 + 0.25 * blot);
  albedo = c * (0.9 + 0.1 * gravel) * (1.0 - seam * 0.2);
  height = gravel * 0.6 + blot * 0.3 + seam * 0.3;
  rough = 0.9;
  ao = 0.85 + 0.15 * gravel;
  metal = 0.0;
}`;

const S_TERRACOTTA = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // Spanish barrel tiles: 8 columns, 5 courses per 2m tile
  vec2 p = vec2(uv.x * 8.0, uv.y * 5.0);
  float col = floor(p.x);
  float row = floor(p.y + 0.5 * mod(col, 2.0) * 0.0);
  vec2 f = fract(p);
  float barrel = sin(f.x * 3.14159);
  float course = smoothstep(0.0, 0.12, f.y) * (1.0 - smoothstep(0.88, 1.0, f.y) * 0.5);
  float h = sbHash12(vec2(mod(col, 8.0), mod(row, 5.0)) + 2.0);
  vec3 c = mix(vec3(0.5, 0.2, 0.1), vec3(0.72, 0.38, 0.2), h);
  float weather = sbFbmP(uv * 4.0, vec2(4.0), 5);
  c = mix(c, vec3(0.32, 0.27, 0.22), smoothstep(0.55, 0.85, weather) * 0.6);
  c *= 0.75 + 0.35 * barrel;
  albedo = c * (0.85 + 0.15 * course);
  height = barrel * 0.8 + course * 0.4;
  rough = 0.72 + 0.15 * weather;
  ao = 0.55 + 0.45 * barrel;
  metal = 0.0;
}`;

const S_WOOD = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // weathered deck planks, 20 per 3m tile, running along v
  float px = uv.x * 20.0;
  float id = floor(px);
  float f = fract(px);
  float gap = smoothstep(0.04, 0.0, min(f, 1.0 - f));
  float h = sbHash12(vec2(id, 3.0));
  float off = h * 10.0;
  float grain = sbVNoiseP(vec2(px * 6.0, uv.y * 3.0 + off), vec2(120.0, 3.0));
  float grain2 = sbVNoiseP(vec2(px * 30.0, uv.y * 40.0 + off), vec2(600.0, 40.0));
  // plank ends
  float endL = fract(uv.y * 1.0 + h);
  float endJ = smoothstep(0.006, 0.0, min(endL, 1.0 - endL));
  vec3 c = mix(vec3(0.36, 0.3, 0.24), vec3(0.55, 0.5, 0.44), h * 0.6 + grain * 0.4);
  c *= 0.85 + 0.2 * grain2;
  albedo = mix(c, vec3(0.06), max(gap, endJ));
  height = (1.0 - max(gap, endJ)) * 0.7 + grain2 * 0.15 + grain * 0.1;
  rough = 0.8;
  ao = 1.0 - gap * 0.7;
  metal = 0.0;
}`;

const S_BARK = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  // palm trunk: leaf-scar rings (u around trunk, v along length; tile 1m)
  float rings = uv.y * 9.0 + sbGNoiseP(uv * vec2(4.0, 2.0), vec2(4.0, 2.0)) * 0.25;
  float r = fract(rings);
  float ring = smoothstep(0.0, 0.1, r) * smoothstep(1.0, 0.75, r);
  float fib = sbVNoiseP(vec2(uv.x * 80.0, uv.y * 12.0), vec2(80.0, 12.0));
  float spots = sbFbmP(uv * vec2(6.0, 3.0), vec2(6.0, 3.0), 4);
  vec3 c = mix(vec3(0.27, 0.24, 0.2), vec3(0.5, 0.46, 0.4), ring * 0.7 + spots * 0.3);
  c *= 0.85 + 0.2 * fib;
  albedo = c;
  height = ring * 0.8 + fib * 0.25;
  rough = 0.9;
  ao = 0.6 + 0.4 * ring;
  metal = 0.0;
}`;

const S_CONCRETE = /* glsl */ `
void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
  float n = sbFbmP(uv * 6.0, vec2(6.0), 6);
  float p = sbVNoiseP(uv * 400.0, vec2(400.0));
  vec3 vo = sbVoronoiP(uv * 60.0, vec2(60.0), 1.0);
  float pit = smoothstep(0.08, 0.02, vo.x) * step(0.8, vo.z);
  albedo = vec3(0.55, 0.54, 0.52) * (0.85 + 0.2 * n + 0.06 * p) * (1.0 - pit * 0.4);
  height = n * 0.4 + p * 0.2 - pit * 0.5;
  rough = 0.85;
  ao = 1.0 - pit * 0.5;
  metal = 0.0;
}`;

export interface MaterialLib {
  textures: Record<string, PBRTextures>;
  asphalt: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  pavers: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  sand: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  terracotta: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  bark: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  paint: THREE.MeshStandardMaterial;
  fabric: THREE.MeshStandardMaterial;
  darkGlass: THREE.MeshStandardMaterial;
  plastic: THREE.MeshStandardMaterial;
  neon: THREE.MeshBasicMaterial;
  lamp: THREE.MeshBasicMaterial;
  markings: THREE.MeshStandardMaterial;
}

function tile(set: PBRTextures, metres: number) {
  for (const t of [set.map, set.normalMap, set.orm]) t.repeat.set(1 / metres, 1 / metres);
  return set;
}

/** Unlit HDR emissive material whose strength follows the city-lights level. */
export function makeEmissiveMaterial(dayLevel = 0.15, nightLevel = 1, params: THREE.MeshBasicMaterialParameters = {}) {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, ...params });
  patchMaterial(m, {
    key: `emis${dayLevel}_${nightLevel}`,
    noShadows: true,
    custom: (s) => {
      s.uniforms.uCityLights = G.uCityLights;
      s.fragmentShader = s.fragmentShader
        .replace('void main() {', `uniform float uCityLights;\nvoid main() {`)
        .replace(
          '#include <opaque_fragment>',
          `outgoingLight *= mix(${dayLevel.toFixed(3)}, ${nightLevel.toFixed(3)}, uCityLights);\n#include <opaque_fragment>`,
        );
    },
  });
  return m;
}

export function buildMaterials(tf: TextureFactory, size: number): MaterialLib {
  const tx = {
    asphalt: tile(tf.bakePBR('asphalt', S_ASPHALT, size * 2, 1.2), 7),
    sidewalk: tile(tf.bakePBR('sidewalk', S_SIDEWALK, size, 1.0), 6),
    pavers: tile(tf.bakePBR('pavers', S_PAVERS, size * 2, 1.5), 2.4),
    sand: tile(tf.bakePBR('sand', S_SAND, size * 2, 0.7), 7),
    grass: tile(tf.bakePBR('grass', S_GRASS, size, 1.4), 3.5),
    stucco: tile(tf.bakePBR('stucco', S_STUCCO, size, 0.5), 4),
    roof: tile(tf.bakePBR('roof', S_ROOF, size, 1.0), 6),
    terracotta: tile(tf.bakePBR('terracotta', S_TERRACOTTA, size, 2.5), 2),
    wood: tile(tf.bakePBR('wood', S_WOOD, size, 1.2), 3),
    bark: tile(tf.bakePBR('bark', S_BARK, size / 2, 2.0), 1),
    concrete: tile(tf.bakePBR('concrete', S_CONCRETE, size, 0.8), 5),
  };

  const asphalt = patchMaterial(tf.standard(tx.asphalt, { color: 0xffffff }), { wet: 'ground' });
  const sidewalk = patchMaterial(tf.standard(tx.sidewalk), { wet: 'ground' });
  const pavers = patchMaterial(tf.standard(tx.pavers), { wet: 'ground' });
  const concrete = patchMaterial(tf.standard(tx.concrete, { vertexColors: true }), { wet: 'surface' });
  // lawn: a second rotated/scaled sample blended by world noise hides the
  // 3.5 m tile repeat; macro patches of dry and lush turf add large-scale variation
  const grass = patchMaterial(tf.standard(tx.grass), {
    wet: 'surface',
    key: 'lawn',
    custom: (s) => {
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          float sbLawnN(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
            float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
            float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
            float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            vec2 wp = vFogWorldPos.xz;
            vec2 ruv = mat2(0.8, -0.6, 0.6, 0.8) * vMapUv * 0.47 + vec2(0.31, 0.77);
            vec3 t2 = texture2D(map, ruv).rgb * diffuse;
            float m = 0.25 + 0.5 * smoothstep(0.25, 0.75, sbLawnN(wp * 0.11));
            diffuseColor.rgb = mix(diffuseColor.rgb, t2, m);
            float macro = sbLawnN(wp * 0.031) * 0.4 + sbLawnN(wp * 0.12 + 3.7) * 0.35 + sbLawnN(wp * 0.37 + 1.3) * 0.25;
            macro = smoothstep(0.15, 0.85, macro);
            float dry = smoothstep(0.5, 0.82, sbLawnN(wp * 0.024 + 9.1)) * (0.6 + 0.4 * sbLawnN(wp * 0.2));
            diffuseColor.rgb *= vec3(0.86, 0.9, 0.92) * (0.6 + 0.65 * macro);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.45, 1.2, 0.55), dry * 0.6);
          }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          // the clump normals repeat every tile: fade them out with distance
          normal = normalize(mix(normal, nonPerturbedNormal, smoothstep(12.0, 45.0, length(vViewPosition))));`,
        );
    },
  });
  const trim = patchMaterial(tf.standard(tx.stucco, { vertexColors: true }), { wet: 'surface' });
  const roof = patchMaterial(tf.standard(tx.roof, { vertexColors: true }), { wet: 'surface' });
  const terracotta = patchMaterial(tf.standard(tx.terracotta, { vertexColors: true }), { wet: 'surface' });
  const wood = patchMaterial(tf.standard(tx.wood, { vertexColors: true }), { wet: 'surface' });
  const bark = patchMaterial(tf.standard(tx.bark, { vertexColors: true }), { wet: 'surface' });
  const sand = tf.standard(tx.sand);
  const metal = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.9, roughness: 0.32 }), { wet: 'surface' });
  const paint = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.0, roughness: 0.45 }), { wet: 'surface' });
  // awning / umbrella canvas: sunlight shines through, so the shaded underside
  // glows with the fabric colour instead of going black
  const fabric = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.85, side: THREE.DoubleSide }), {
    wet: 'surface',
    key: 'fabric',
    custom: (s) => {
      s.uniforms.uSunColorF = G.uSunColor;
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uSunColorF;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            vec3 sbNW = inverseTransformDirection(normal, viewMatrix);
            float sbBack = smoothstep(0.05, -0.35, dot(sbNW, uSunDir));
            totalEmissiveRadiance += diffuseColor.rgb * uSunColorF * sbBack * 0.22;
          }`,
        );
    },
  });
  const plastic = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.4 }), { wet: 'surface' });
  const darkGlass = patchMaterial(new THREE.MeshStandardMaterial({ color: 0x0a0d10, metalness: 0.2, roughness: 0.05 }));
  const markings = patchMaterial(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    {
      wet: 'ground',
      key: 'markings',
      custom: (s) => {
        s.fragmentShader = s.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            vec2 mp = vFogWorldPos.xz;
            float wear = sbFbm(mp * 1.7, 4) * 0.7 + sbVNoise(mp * 23.0) * 0.3;
            float keep = smoothstep(0.28, 0.5, wear);
            diffuseColor.rgb = mix(vec3(0.075, 0.075, 0.08), diffuseColor.rgb, 0.35 + 0.65 * keep);
          }`,
        );
      },
    },
  );
  const neon = makeEmissiveMaterial(0.12, 1.0);
  const lamp = makeEmissiveMaterial(0.05, 1.0);

  return {
    textures: tx,
    asphalt,
    sidewalk,
    pavers,
    concrete,
    sand,
    grass,
    trim,
    roof,
    terracotta,
    wood,
    bark,
    metal,
    paint,
    fabric,
    darkGlass,
    plastic,
    neon,
    lamp,
    markings,
  };
}
