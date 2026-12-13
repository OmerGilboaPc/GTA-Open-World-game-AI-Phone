import * as THREE from 'three';
import { RNG, clamp, smoothstep } from '../core/math';
import { G, patchMaterial } from '../render/Globals';
import type { TextureFactory } from '../render/TextureFactory';
import type { MaterialLib } from '../render/Materials';
import { MeshBuilder } from './MeshBuilder';
import { AVENUES, CURB_H, CityPlan, GRID_X1, LAND, STREETS, terrainHeight, shoreX } from './CityPlan';
import type { CollisionWorld } from './Collision';
import type { Anchors } from './buildings/Kit';

// Palms and broadleaf trees: procedurally modelled variants rendered with
// two BatchedMeshes (bark + foliage) so the whole forest costs two draw
// calls. Each instance swaps between a detailed and a light geometry by
// distance; fronds sway in the wind and glow when backlit by the sun.

const FOLIAGE_TEX = /* glsl */ `
float fh(float n) { return fract(sin(n * 127.1) * 43758.5453); }
vec4 frond(vec2 p) {
  float x = p.x - 0.5;
  float side = sign(x);
  float ax = abs(x) * 2.0;
  float v = p.y;
  float rach = smoothstep(0.022, 0.01, abs(x)) * step(0.0, v) * step(v, 0.985);
  float slope = 0.26;
  float vv = v - ax * slope;
  float N = 44.0;
  float id = floor(vv * N);
  float f = fract(vv * N);
  float h = fh(id * 1.7 + side * 31.0);
  float baseV = (id + 0.5) / N;
  float len = (0.25 + 0.75 * smoothstep(0.0, 0.3, baseV)) * (1.0 - 0.8 * smoothstep(0.7, 1.0, baseV));
  len *= 0.85 + 0.25 * h;
  float t = ax / max(len, 0.01);
  float w = 0.36 * (1.0 - pow(clamp(t, 0.0, 1.0), 1.6)) * smoothstep(0.0, 0.05, t);
  float d = abs(f - 0.5) * 2.0;
  float leaf = step(t, 1.0) * smoothstep(w + 0.06, w - 0.02, d) * step(0.07, h + 0.02) * step(0.01, baseV) * step(baseV, 0.99);
  float mid = smoothstep(0.12, 0.0, d);
  vec3 g = mix(vec3(0.16, 0.30, 0.07), vec3(0.28, 0.40, 0.10), h);
  g = mix(g, vec3(0.55, 0.50, 0.18), smoothstep(0.65, 1.0, t) * 0.55);
  g *= 0.8 + 0.3 * mid;
  g *= 0.85 + 0.25 * fract(sin(id * 3.1) * 151.0);
  vec3 rc = vec3(0.50, 0.46, 0.20);
  float a = max(leaf, rach);
  vec3 col = mix(g, rc, rach);
  return vec4(col, a);
}
vec4 cluster(vec2 p) {
  vec2 c = p - 0.5;
  float r = length(c);
  vec3 col = vec3(0.0);
  float a = 0.0;
  for (int i = 0; i < 46; i++) {
    float fi = float(i);
    vec2 pos = vec2(fh(fi * 3.3), fh(fi * 7.9)) - 0.5;
    pos *= 0.82 * sqrt(fh(fi * 1.1 + 4.0));
    float ang = fh(fi * 5.7) * 6.2831;
    vec2 q = p - 0.5 - pos;
    q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * q;
    float s = 0.07 + 0.05 * fh(fi * 2.3);
    float e = length(q / vec2(s, s * 0.52));
    float l = smoothstep(1.0, 0.86, e);
    if (l > a) {
      vec3 g = mix(vec3(0.10, 0.24, 0.06), vec3(0.25, 0.38, 0.10), fh(fi * 9.1));
      g *= 0.75 + 0.35 * (q.x / s * 0.5 + 0.5);
      g *= 1.0 - 0.35 * smoothstep(0.03, 0.0, abs(q.y));
      col = g;
      a = l;
    }
  }
  a *= smoothstep(0.5, 0.42, r);
  return vec4(col, a);
}
vec4 bake(vec2 uv) {
  if (uv.x < 0.5) return frond(vec2(clamp((uv.x - 0.01) / 0.48, 0.0, 1.0), uv.y));
  return cluster(vec2((uv.x - 0.5) * 2.0, uv.y));
}
`;

type Kind = 'coconut' | 'royal' | 'date' | 'tree';

interface Variant {
  kind: Kind;
  height: number;
  bark: [number, number]; // geometry ids [lod0, lod1]
  leaf: [number, number];
}

interface Instance {
  x: number;
  y: number;
  z: number;
  variant: number;
  barkId: number;
  leafId: number;
  lod: number;
}

const UP = new THREE.Vector3(0, 1, 0);

function frondUV(fu: number, fv: number): [number, number] {
  return [0.01 + 0.48 * fu, 0.02 + 0.96 * fv];
}

/** One arching frond: V-folded ribbon along a drooping spine. */
function addFrond(
  b: MeshBuilder,
  base: THREE.Vector3,
  az: number,
  elev: number,
  len: number,
  width: number,
  droop: number,
  segs: number,
  tint: THREE.Color,
  rng: RNG,
) {
  const fold = 0.42 + rng.range(-0.1, 0.15);
  const p = base.clone();
  const twist = rng.range(-0.25, 0.25);
  const rows: number[][] = [];
  const dirH = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
  const step = len / segs;
  for (let j = 0; j <= segs; j++) {
    const s = j / segs;
    const e = elev - droop * Math.pow(s, 1.4);
    const T = dirH.clone().multiplyScalar(Math.cos(e)).addScaledVector(UP, Math.sin(e)).normalize();
    const B = new THREE.Vector3().crossVectors(T, UP).normalize();
    const N = new THREE.Vector3().crossVectors(B, T).normalize();
    // twist the frond slightly around its spine
    const tw = twist * s;
    const Bt = B.clone().multiplyScalar(Math.cos(tw)).addScaledVector(N, Math.sin(tw));
    const Nt = new THREE.Vector3().crossVectors(Bt, T).normalize();
    const w = width * Math.pow(Math.sin(Math.PI * Math.min(1, s * 0.92 + 0.04)), 0.7);
    const fc = Math.cos(fold),
      fs = Math.sin(fold);
    const L = p.clone().addScaledVector(Bt, -w * fc).addScaledVector(Nt, -w * fs);
    const R = p.clone().addScaledVector(Bt, w * fc).addScaledVector(Nt, -w * fs);
    // soft canopy normals: frond normal blended with radial-out and up
    const n = Nt.clone().multiplyScalar(0.7).addScaledVector(dirH, 0.45).addScaledVector(UP, 0.35).normalize();
    // inner parts of the crown are darker (ambient occlusion)
    const ao = 0.55 + 0.45 * smoothstep(0, 0.45, s);
    b.setColor([tint.r * ao, tint.g * ao, tint.b * ao]);
    const row: number[] = [];
    const [u0, v0] = frondUV(0, s),
      [u1] = frondUV(0.5, s),
      [u2] = frondUV(1, s);
    row.push(b.vertex(L.x, L.y, L.z, n.x, n.y, n.z, u0, v0));
    row.push(b.vertex(p.x, p.y, p.z, n.x, n.y, n.z, u1, v0));
    row.push(b.vertex(R.x, R.y, R.z, n.x, n.y, n.z, u2, v0));
    rows.push(row);
    p.addScaledVector(T, step);
  }
  for (let j = 0; j < segs; j++) {
    const a = rows[j],
      c = rows[j + 1];
    b.idx.push(a[0], c[0], c[1], a[0], c[1], a[1]);
    b.idx.push(a[1], c[1], c[2], a[1], c[2], a[2]);
  }
}

/** Trunk as a tube along a gently leaning curve. Returns the top point. */
function addTrunk(
  b: MeshBuilder,
  h: number,
  lean: number,
  leanAz: number,
  radius: (t: number) => number,
  segs: number,
  sides: number,
  color: (t: number) => [number, number, number],
): THREE.Vector3 {
  const pts: THREE.Vector3[] = [];
  const dx = Math.cos(leanAz),
    dz = Math.sin(leanAz);
  for (let j = 0; j <= segs; j++) {
    const t = j / segs;
    const off = lean * Math.pow(t, 1.7) * h;
    pts.push(new THREE.Vector3(dx * off, t * h, dz * off));
  }
  const base = b.vertexCount;
  for (let j = 0; j <= segs; j++) {
    const t = j / segs;
    const p = pts[j];
    const tan = pts[Math.min(j + 1, segs)].clone().sub(pts[Math.max(j - 1, 0)]).normalize();
    const bx = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(0, 0, 1)).normalize();
    const by = new THREE.Vector3().crossVectors(bx, tan).normalize();
    const r = radius(t);
    b.setColor(color(t));
    const circ = Math.PI * 2 * r;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const n = bx.clone().multiplyScalar(Math.cos(a)).addScaledVector(by, Math.sin(a));
      b.vertex(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r, n.x, n.y, n.z, (k / sides) * Math.max(circ, 0.6), p.y);
    }
  }
  for (let j = 0; j < segs; j++)
    for (let k = 0; k < sides; k++) {
      const a = base + j * (sides + 1) + k;
      const c = a + sides + 1;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  return pts[segs];
}

function buildPalm(kind: Kind, seed: number, lod: number): { bark: THREE.BufferGeometry; leaf: THREE.BufferGeometry; height: number } {
  const rng = new RNG(seed);
  const bark = new MeshBuilder();
  const leaf = new MeshBuilder();
  const hi = lod === 0;
  let h: number;
  let top: THREE.Vector3;
  if (kind === 'royal') {
    h = rng.range(13, 16);
    const trunkH = h - 2.2;
    top = addTrunk(
      bark,
      trunkH,
      rng.range(0, 0.015),
      rng.range(0, 6.28),
      (t) => 0.3 * (1 + 0.7 * Math.exp(-t * 18)) * (1 + 0.18 * Math.exp(-Math.pow((t - 0.55) / 0.2, 2))) * (1 - 0.2 * t),
      hi ? 12 : 4,
      hi ? 9 : 5,
      () => [1.75, 1.72, 1.65],
    );
    // green crownshaft
    const cs = new MeshBuilder();
    addTrunk(cs, 2.3, 0, 0, (t) => 0.27 * (1.05 - 0.2 * t), hi ? 4 : 1, hi ? 9 : 5, () => [0.75, 1.25, 0.55]);
    const m = new THREE.Matrix4().makeTranslation(top.x, top.y - 0.15, top.z);
    cs.pos = cs.pos.map((v, i) => v + (i % 3 === 0 ? m.elements[12] : i % 3 === 1 ? m.elements[13] : m.elements[14]));
    bark.merge(cs);
    top = top.clone().add(new THREE.Vector3(0, 2.1, 0));
  } else if (kind === 'date') {
    h = rng.range(7, 9);
    const trunkH = h - 2.5;
    top = addTrunk(bark, trunkH, rng.range(0, 0.04), rng.range(0, 6.28), (t) => 0.42 * (1 + 0.25 * Math.exp(-t * 10)) * (1 - 0.1 * t), hi ? 8 : 3, hi ? 8 : 5, () => [1.05, 0.95, 0.85]);
  } else {
    h = rng.range(10, 13);
    const trunkH = h - 1.5;
    top = addTrunk(
      bark,
      trunkH,
      rng.range(0.05, 0.16),
      rng.range(0, 6.28),
      (t) => 0.21 * (1 + 0.8 * Math.exp(-t * 16)) * (1 - 0.25 * t),
      hi ? 14 : 5,
      hi ? 8 : 5,
      (t) => {
        const k = 1.25 - 0.2 * t;
        return [k, k * 0.96, k * 0.9];
      },
    );
  }

  // crown "boot" (base of the fronds)
  if (kind !== 'royal') {
    const boot = new MeshBuilder();
    addTrunk(boot, kind === 'date' ? 1.2 : 0.7, 0, 0, (t) => (kind === 'date' ? 0.5 : 0.28) * (1 - 0.5 * t), hi ? 3 : 1, hi ? 8 : 5, () => [0.85, 0.7, 0.45]);
    boot.pos = boot.pos.map((v, i) => v + (i % 3 === 0 ? top.x : i % 3 === 1 ? top.y - 0.2 : top.z));
    bark.merge(boot);
  }
  if (kind === 'coconut' && hi) {
    // coconuts under the crown
    bark.setColor([0.9, 0.85, 0.35]);
    const n = rng.int(3, 7);
    for (let i = 0; i < n; i++) {
      const a = rng.range(0, 6.28);
      bark.sphere(top.x + Math.cos(a) * 0.28, top.y - 0.1 + rng.range(-0.2, 0.15), top.z + Math.sin(a) * 0.28, 0.14, 7, 5);
    }
  }

  // fronds
  const nF = kind === 'date' ? (hi ? 26 : 14) : kind === 'royal' ? (hi ? 14 : 9) : hi ? 17 : 10;
  const segs = hi ? (kind === 'date' ? 5 : 8) : 3;
  const crown = top.clone().add(new THREE.Vector3(0, kind === 'date' ? 0.9 : 0.35, 0));
  const golden = 2.39996;
  const a0 = rng.range(0, 6.28);
  for (let i = 0; i < nF; i++) {
    const t = i / (nF - 1); // 0 = youngest (top), 1 = oldest (bottom)
    const az = a0 + i * golden + rng.range(-0.15, 0.15);
    let elev: number, len: number, width: number, droop: number;
    if (kind === 'royal') {
      elev = THREE.MathUtils.lerp(1.25, 0.05, t);
      len = rng.range(3.8, 4.8);
      width = 0.62;
      droop = rng.range(1.2, 1.7);
    } else if (kind === 'date') {
      elev = THREE.MathUtils.lerp(1.3, -0.45, t);
      len = rng.range(2.6, 3.2);
      width = 0.45;
      droop = rng.range(0.25, 0.5);
    } else {
      elev = THREE.MathUtils.lerp(1.0, -0.55, t);
      len = rng.range(3.9, 4.9) * (1 - 0.15 * Math.max(0, 0.15 - t));
      width = 0.72;
      droop = rng.range(0.95, 1.35);
    }
    // older fronds are yellower; a few dead brown ones on coconut palms
    const tint = new THREE.Color().setRGB(1, 1, 1).lerp(new THREE.Color(1.35, 1.1, 0.6), t * t * 0.6);
    if (kind === 'coconut' && t > 0.8 && rng.chance(0.25)) tint.setRGB(1.9, 1.25, 0.6);
    tint.multiplyScalar(0.92 + rng.range(0, 0.16));
    addFrond(leaf, crown, az, elev, len, width, droop, segs, tint, rng);
  }
  return { bark: bark.build(), leaf: leaf.build(), height: h };
}

function buildTree(seed: number, lod: number) {
  const rng = new RNG(seed);
  const bark = new MeshBuilder();
  const leaf = new MeshBuilder();
  const hi = lod === 0;
  const h = rng.range(6.5, 9);
  const trunkH = rng.range(1.8, 2.6);
  const top = addTrunk(bark, trunkH, rng.range(0, 0.06), rng.range(0, 6.28), (t) => 0.28 * (1 + 0.5 * Math.exp(-t * 8)) * (1 - 0.25 * t), hi ? 4 : 2, hi ? 7 : 5, () => [0.8, 0.75, 0.7]);
  const cc = new THREE.Vector3(top.x, trunkH + (h - trunkH) * 0.55, top.z);
  const rx = rng.range(2.8, 3.8),
    ry = (h - trunkH) * 0.5,
    rz = rng.range(2.8, 3.8);
  // limbs
  const nL = hi ? rng.int(3, 5) : 2;
  for (let i = 0; i < nL; i++) {
    const a = (i / nL) * 6.28 + rng.range(-0.4, 0.4);
    const end = new THREE.Vector3(cc.x + Math.cos(a) * rx * 0.6, cc.y + rng.range(-0.2, 0.8) * ry, cc.z + Math.sin(a) * rz * 0.6);
    bark.setColor([0.8, 0.75, 0.7]);
    const mid = top.clone().lerp(end, 0.5).add(new THREE.Vector3(0, 0.4, 0));
    bark.tube([top.clone().add(new THREE.Vector3(0, -0.2, 0)), mid, end], [0.18, 0.12, 0.05], hi ? 6 : 4, 1);
  }
  // canopy cards
  const nC = hi ? 40 : 16;
  const size = hi ? 2.3 : 3.2;
  for (let i = 0; i < nC; i++) {
    // points distributed over the ellipsoid (denser near the surface)
    const u = rng.range(-1, 1),
      th = rng.range(0, 6.28);
    const sr = Math.sqrt(1 - u * u);
    const dir = new THREE.Vector3(sr * Math.cos(th), u * 0.9 + 0.1, sr * Math.sin(th)).normalize();
    const rr = Math.pow(rng.range(0.55, 1.0), 0.6);
    const c = new THREE.Vector3(cc.x + dir.x * rx * rr, cc.y + dir.y * ry * rr, cc.z + dir.z * rz * rr);
    // card orientation: roughly facing outward, random roll
    const n = dir.clone();
    const t1 = new THREE.Vector3().crossVectors(n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
    const t2 = new THREE.Vector3().crossVectors(n, t1).normalize();
    const roll = rng.range(0, 6.28);
    const ax = t1.clone().multiplyScalar(Math.cos(roll)).addScaledVector(t2, Math.sin(roll)).multiplyScalar(size / 2);
    const ay = t1.clone().multiplyScalar(-Math.sin(roll)).addScaledVector(t2, Math.cos(roll)).multiplyScalar(size / 2);
    const sn = n.clone().multiplyScalar(0.8).addScaledVector(UP, 0.4).normalize();
    const ao = 0.6 + 0.4 * clamp(dir.y * 0.5 + 0.5, 0, 1) * rr;
    leaf.setColor([ao, ao, ao]);
    const v0 = leaf.vertex(c.x - ax.x - ay.x, c.y - ax.y - ay.y, c.z - ax.z - ay.z, sn.x, sn.y, sn.z, 0.51, 0.01);
    const v1 = leaf.vertex(c.x + ax.x - ay.x, c.y + ax.y - ay.y, c.z + ax.z - ay.z, sn.x, sn.y, sn.z, 0.99, 0.01);
    const v2 = leaf.vertex(c.x + ax.x + ay.x, c.y + ax.y + ay.y, c.z + ax.z + ay.z, sn.x, sn.y, sn.z, 0.99, 0.99);
    const v3 = leaf.vertex(c.x - ax.x + ay.x, c.y - ax.y + ay.y, c.z - ax.z + ay.z, sn.x, sn.y, sn.z, 0.51, 0.99);
    leaf.idx.push(v0, v1, v2, v0, v2, v3);
  }
  return { bark: bark.build(), leaf: leaf.build(), height: h };
}

/** Wind sway (vertex): bends with height, fronds flutter towards the tips. */
const WIND_VERTEX = /* glsl */ `
  {
    vec2 sbIp = vec2(0.0);
    #ifdef USE_BATCHING
      sbIp = batchingMatrix[3].xz;
    #endif
    float sbPh = dot(sbIp, vec2(0.071, 0.113));
    float sbHt = max(transformed.y, 0.0);
    float sbBend = sbHt * sbHt * 0.0016 * uWindStr;
    float sbGust = sin(uTime * 0.9 + sbPh) * 0.6 + sin(uTime * 2.1 + sbPh * 1.7) * 0.25 + 0.35;
    transformed.x += sbBend * sbGust;
    transformed.z += sbBend * 0.4 * sin(uTime * 1.3 + sbPh * 2.3);
    #ifdef SB_LEAF
      float sbTip = uv.x < 0.5 ? smoothstep(0.0, 1.0, (uv.y - 0.02) / 0.96) : 0.35;
      float sbFl = sin(uTime * 4.7 + sbPh * 3.0 + transformed.x * 1.3 + transformed.z * 1.1) * 0.07 + sin(uTime * 7.3 + transformed.y * 2.0) * 0.03;
      transformed.y += sbFl * sbTip * (0.6 + uWindStr);
      transformed.x += sbFl * sbTip * 0.6 * uWindStr;
    #endif
  }
`;

export class Vegetation {
  readonly group = new THREE.Group();
  private barkMesh!: THREE.BatchedMesh;
  private leafMesh!: THREE.BatchedMesh;
  private variants: Variant[] = [];
  private instances: Instance[] = [];
  readonly windStr = { value: 0.6 };
  private timer = 0;
  private lod0Dist = 110;
  private maxDist = 1400;

  constructor(
    private tf: TextureFactory,
    private mats: MaterialLib,
  ) {
    this.group.name = 'vegetation';
  }

  private makeMaterials() {
    const tex = this.tf.bake('foliage', FOLIAGE_TEX, 1024, { srgb: true, wrap: THREE.ClampToEdgeWrapping });
    const wind = this.windStr;
    const leafMat = new THREE.MeshStandardMaterial({
      map: tex,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      roughness: 0.62,
      metalness: 0,
    });
    patchMaterial(leafMat, {
      wet: 'surface',
      key: 'leaf',
      custom: (s) => {
        s.uniforms.uWindStr = wind;
        s.uniforms.uTime = G.uTime;
        s.uniforms.uSunColorV = G.uSunColor;
        s.defines = s.defines ?? {};
        (s.defines as any).SB_LEAF = 1;
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uWindStr;\nuniform float uTime;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_VERTEX}`);
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uSunColorV;')
          .replace(
            '#include <alphatest_fragment>',
            `{
               // keep alpha-tested foliage from thinning out in the distance
               vec2 sbDx = dFdx(vMapUv * 1024.0), sbDy = dFdy(vMapUv * 1024.0);
               float sbLod = 0.5 * log2(max(dot(sbDx, sbDx), dot(sbDy, sbDy)));
               diffuseColor.a *= 1.0 + max(sbLod, 0.0) * 0.3;
             }
             #include <alphatest_fragment>`,
          )
          .replace(
            '#include <emissivemap_fragment>',
            `#include <emissivemap_fragment>
             {
               // translucency: leaves glow when the sun is behind them
               vec3 sbV = normalize(vFogWorldPos - cameraPosition);
               float sbBack = pow(max(dot(sbV, uSunDir), 0.0), 4.0);
               totalEmissiveRadiance += diffuseColor.rgb * uSunColorV * (0.12 + sbBack * 1.6) * 0.55;
             }`,
          );
      },
    });
    const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: 0.5, side: THREE.DoubleSide });
    depthMat.onBeforeCompile = (s) => {
      s.uniforms.uWindStr = wind;
      s.uniforms.uTime = G.uTime;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uWindStr;\nuniform float uTime;\n#define SB_LEAF 1')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_VERTEX}`);
    };

    const barkMat = this.tf.standard(this.mats.textures.bark, { vertexColors: true });
    patchMaterial(barkMat, {
      wet: 'surface',
      key: 'palmbark',
      custom: (s) => {
        s.uniforms.uWindStr = wind;
        s.uniforms.uTime = G.uTime;
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uWindStr;\nuniform float uTime;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WIND_VERTEX}`);
      },
    });
    return { leafMat, barkMat, depthMat };
  }

  build(plan: CityPlan, anchors: Anchors, collision: CollisionWorld, parks: { x0: number; z0: number; x1: number; z1: number }[], serpentine: [number, number][]) {
    const { leafMat, barkMat, depthMat } = this.makeMaterials();
    const rng = new RNG(777);

    // ---- placements ----
    type P = { x: number; z: number; kind: Kind; h: number };
    const list: P[] = [];
    const kindOf = (k: number): Kind => (k === 1 ? 'royal' : k === 2 ? 'date' : 'coconut');
    for (const p of anchors.palms) list.push({ x: p.x, z: p.z, kind: kindOf(p.kind), h: p.h });
    for (const t of anchors.trees) list.push({ x: t.x, z: t.z, kind: 'tree', h: 7.5 * t.s });

    // Lummus-park style palm grove along Ocean Drive
    const x0 = GRID_X1 + 7;
    const nearPath = (x: number, z: number) => {
      for (let i = 0; i < serpentine.length; i += 1) {
        const [px, pz] = serpentine[i];
        if (Math.abs(pz - z) < 3 && Math.abs(px - x) < 3.4) return true;
      }
      return false;
    };
    for (let z = LAND.z0 + 8; z < LAND.z1 - 6; z += rng.range(7, 12)) {
      for (const bx of [x0 + 3.2, x0 + 13.5, x0 + 23]) {
        const x = bx + rng.range(-1.5, 1.5);
        if (nearPath(x, z) || rng.chance(0.22)) continue;
        list.push({ x, z: z + rng.range(-2, 2), kind: rng.chance(0.85) ? 'coconut' : 'date', h: rng.range(8.5, 13.5) });
      }
    }
    // beach palms near the dunes
    for (let z = LAND.z0 + 20; z < LAND.z1 - 20; z += rng.range(18, 40)) {
      const n = rng.int(1, 3);
      const cx = 156 + rng.range(0, 12);
      for (let i = 0; i < n; i++) {
        const x = cx + rng.range(-3, 3);
        if (x > shoreX(z) - 30) continue;
        list.push({ x, z: z + rng.range(-3, 3), kind: 'coconut', h: rng.range(8, 12.5) });
      }
    }
    // avenue palms: royal palms on Collins, coconut palms on Washington
    for (const av of AVENUES) {
      if (av.name === 'Ocean Dr') continue;
      const kind: Kind = av.name === 'Collins Ave' ? 'royal' : av.name === 'Washington Ave' ? 'coconut' : 'tree';
      for (const side of [-1, 1]) {
        const x = av.x + side * (av.width / 2 + 1.6);
        for (let z = STREETS[0].z + 14; z < STREETS[STREETS.length - 1].z - 10; z += kind === 'tree' ? 16 : 13) {
          // keep clear of intersections
          if (STREETS.some((s) => Math.abs(s.z - z) < 13)) continue;
          if (kind === 'tree' && rng.chance(0.35)) continue;
          list.push({ x: x + rng.range(-0.2, 0.2), z: z + rng.range(-1, 1), kind, h: kind === 'royal' ? rng.range(13, 16) : rng.range(8, 12) });
        }
      }
    }
    // cross-street shade trees in residential columns
    for (const s of STREETS) {
      for (const side of [-1, 1]) {
        const z = s.z + side * (5.5 + 1.5);
        for (let x = AVENUES[0].x + 14; x < AVENUES[2].x - 14; x += rng.range(14, 20)) {
          if (AVENUES.some((a) => Math.abs(a.x - x) < 14)) continue;
          if (rng.chance(0.3)) continue;
          list.push({ x, z, kind: rng.chance(0.75) ? 'tree' : 'coconut', h: rng.range(7, 10) });
        }
      }
    }
    // parks: groves of trees and palms
    const onPath = (x: number, z: number) => {
      for (const p of anchors.paths) {
        const dx = p.bx - p.ax,
          dz = p.bz - p.az;
        const t = Math.max(0, Math.min(1, ((x - p.ax) * dx + (z - p.az) * dz) / (dx * dx + dz * dz)));
        if (Math.hypot(x - p.ax - dx * t, z - p.az - dz * t) < p.w / 2 + 2.2) return true;
      }
      return anchors.circles.some((c) => Math.hypot(x - c.x, z - c.z) < c.r + 2.5);
    };
    for (const pk of parks) {
      const area = (pk.x1 - pk.x0) * (pk.z1 - pk.z0);
      const n = Math.floor(area / 260);
      for (let i = 0; i < n; i++) {
        const x = rng.range(pk.x0 + 3, pk.x1 - 3),
          z = rng.range(pk.z0 + 3, pk.z1 - 3);
        if (onPath(x, z)) continue;
        list.push({ x, z, kind: rng.chance(0.55) ? 'tree' : rng.pick(['coconut', 'royal', 'date'] as Kind[]), h: rng.range(7, 13) });
      }
    }

    // ---- variants ----
    const kinds: { kind: Kind; n: number }[] = [
      { kind: 'coconut', n: 4 },
      { kind: 'royal', n: 2 },
      { kind: 'date', n: 2 },
      { kind: 'tree', n: 3 },
    ];
    const geos: { kind: Kind; lod: { bark: THREE.BufferGeometry; leaf: THREE.BufferGeometry }[]; height: number }[] = [];
    let seed = 11;
    for (const k of kinds)
      for (let i = 0; i < k.n; i++) {
        seed += 17;
        const l0 = k.kind === 'tree' ? buildTree(seed, 0) : buildPalm(k.kind, seed, 0);
        const l1 = k.kind === 'tree' ? buildTree(seed, 1) : buildPalm(k.kind, seed, 1);
        geos.push({ kind: k.kind, lod: [l0, l1], height: l0.height });
      }
    const count = (sel: 'bark' | 'leaf', what: 'v' | 'i') =>
      geos.reduce((acc, g) => acc + g.lod.reduce((a, l) => a + (what === 'v' ? l[sel].attributes.position.count : l[sel].index!.count), 0), 0);
    const maxInst = list.length + 8;
    this.barkMesh = new THREE.BatchedMesh(maxInst, count('bark', 'v'), count('bark', 'i'), barkMat);
    this.leafMesh = new THREE.BatchedMesh(maxInst, count('leaf', 'v'), count('leaf', 'i'), leafMat);
    this.leafMesh.customDepthMaterial = depthMat;
    for (const m of [this.barkMesh, this.leafMesh]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.sortObjects = false;
      m.frustumCulled = false;
      this.group.add(m);
    }
    for (const g of geos) {
      const v: Variant = {
        kind: g.kind,
        height: g.height,
        bark: [this.barkMesh.addGeometry(g.lod[0].bark), this.barkMesh.addGeometry(g.lod[1].bark)],
        leaf: [this.leafMesh.addGeometry(g.lod[0].leaf), this.leafMesh.addGeometry(g.lod[1].leaf)],
      };
      this.variants.push(v);
      for (const l of g.lod) {
        l.bark.dispose();
        l.leaf.dispose();
      }
    }

    // ---- instances ----
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const placed: { x: number; z: number }[] = [];
    for (const p of list) {
      // avoid trunks colliding with each other
      if (placed.some((o) => Math.abs(o.x - p.x) < 2.2 && Math.abs(o.z - p.z) < 2.2)) continue;
      placed.push(p);
      const candidates = this.variants.map((v, i) => ({ v, i })).filter((c) => c.v.kind === p.kind);
      const c = candidates[Math.floor(rng.next() * candidates.length)];
      const y = groundY(plan, p.x, p.z);
      const s = clamp(p.h / c.v.height, 0.6, 1.4);
      q.setFromAxisAngle(UP, rng.range(0, Math.PI * 2));
      m4.compose(new THREE.Vector3(p.x, y - 0.05, p.z), q, new THREE.Vector3(s, s, s));
      const barkId = this.barkMesh.addInstance(c.v.bark[1]);
      const leafId = this.leafMesh.addInstance(c.v.leaf[1]);
      this.barkMesh.setMatrixAt(barkId, m4);
      this.leafMesh.setMatrixAt(leafId, m4);
      this.instances.push({ x: p.x, y, z: p.z, variant: c.i, barkId, leafId, lod: 1 });
      collision.addCircle(p.x, p.z, p.kind === 'tree' ? 0.35 : p.kind === 'date' ? 0.45 : 0.28, y - 1, y + 6, 'tree');
    }
    return this.group;
  }

  get count() {
    return this.instances.length;
  }

  update(dt: number, cam: THREE.Vector3, windStr: number, distMul = 1) {
    this.windStr.value = windStr;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.2;
    const l0 = this.lod0Dist * Math.sqrt(distMul);
    const l0s = l0 * l0;
    const maxS = (this.maxDist * distMul) ** 2;
    for (const it of this.instances) {
      const dx = it.x - cam.x,
        dz = it.z - cam.z;
      const d2 = dx * dx + dz * dz;
      const vis = d2 < maxS;
      this.barkMesh.setVisibleAt(it.barkId, vis);
      this.leafMesh.setVisibleAt(it.leafId, vis);
      if (!vis) continue;
      const lod = d2 < l0s ? 0 : 1;
      if (lod !== it.lod) {
        it.lod = lod;
        const v = this.variants[it.variant];
        this.barkMesh.setGeometryIdAt(it.barkId, v.bark[lod]);
        this.leafMesh.setGeometryIdAt(it.leafId, v.leaf[lod]);
      }
    }
  }
}

/** Height of walkable ground at (x, z): lots & park strip sit on the curb. */
export function groundY(plan: CityPlan, x: number, z: number) {
  if (x > 148) return terrainHeight(x, z);
  if (z < LAND.z0 || z > LAND.z1 || x < LAND.x0) return terrainHeight(x, z);
  if (x >= GRID_X1 + 7) return CURB_H;
  if (plan.blockAt(x, z)) return CURB_H;
  return 0;
}
