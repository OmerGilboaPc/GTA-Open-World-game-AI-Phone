import * as THREE from 'three';
import { RNG } from '../core/math';
import { G, patchMaterial } from '../render/Globals';
import type { MaterialLib } from '../render/Materials';
import type { TextureFactory } from '../render/TextureFactory';
import { AVENUES, CURB_H, CityPlan, LAND, SEA_LEVEL, STREETS, STREET_W, shoreX, terrainHeight } from './CityPlan';
import type { ChunkSet } from './Chunks';
import type { CollisionWorld } from './Collision';
import { MeshBuilder } from './MeshBuilder';
import type { Anchors } from './buildings/Kit';

// Street furniture and set dressing, merged into the chunked static geometry:
// street lights (with additive light pools for night), lifeguard towers,
// beach umbrellas and loungers, café sets, pools, AC units, hedges, docks
// and moored yachts.

const V3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const c3 = (hex: number): [number, number, number] => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};

/** Local frame helper: position + yaw for a prop. */
function frame(b: MeshBuilder, x: number, y: number, z: number, rot: number) {
  const m = new THREE.Matrix4().makeRotationY(rot).setPosition(x, y, z);
  b.setMatrix(m);
  return m;
}

export function definePropMaterials(chunks: ChunkSet, mats: MaterialLib, tf: TextureFactory) {
  mats.paint.side = THREE.DoubleSide;

  // hedges: trimmed ficus with a leafy baked texture
  const hedgeTex = tf.bakePBR(
    'hedge',
    /* glsl */ `
    void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal) {
      vec3 v = sbVoronoiP(uv * 26.0, vec2(26.0), 1.0);
      float leaf = smoothstep(0.0, 0.35, v.y - v.x);
      float n = sbFbmP(uv * 6.0, vec2(6.0), 4);
      vec3 g = mix(vec3(0.05, 0.14, 0.03), vec3(0.16, 0.30, 0.07), v.z * 0.7 + n * 0.3);
      albedo = g * (0.45 + 0.75 * leaf);
      height = leaf * 0.8 + n * 0.2;
      rough = 0.7;
      ao = 0.45 + 0.55 * leaf;
      metal = 0.0;
    }`,
    512,
    2.0,
  );
  for (const t of [hedgeTex.map, hedgeTex.normalMap, hedgeTex.orm]) t.repeat.set(1 / 1.6, 1 / 1.6);
  chunks.define('hedge', { material: patchMaterial(tf.standard(hedgeTex, { vertexColors: true }), { wet: 'surface' }), castShadow: true, receiveShadow: true, maxDist: 600 });

  // pool water: bright turquoise with animated ripples and caustic shimmer
  const waveN = tf.cache.get('waveNormals') ?? null;
  const water = new THREE.MeshStandardMaterial({ color: 0x1fb5c4, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.88 });
  patchMaterial(water, {
    key: 'poolwater',
    custom: (s) => {
      s.uniforms.uWaveN = { value: waveN };
      s.uniforms.uTimeP = G.uTime;
      s.uniforms.uSunColorP = G.uSunColor;
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uWaveN;\nuniform float uTimeP;\nuniform vec3 uSunColorP;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
           {
             vec2 wp = vFogWorldPos.xz;
             vec3 n1 = texture2D(uWaveN, wp * 0.21 + vec2(uTimeP * 0.02, uTimeP * 0.013)).xzy * 2.0 - 1.0;
             vec3 n2 = texture2D(uWaveN, wp * 0.33 - vec2(uTimeP * 0.017, -uTimeP * 0.021)).xzy * 2.0 - 1.0;
             vec2 sl = (n1.xz + n2.xz) * 0.18;
             vec3 nW = normalize(vec3(-sl.x, 1.0, -sl.y));
             normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
           }`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           {
             vec2 q = vFogWorldPos.xz * 1.6;
             float c = 0.0;
             for (int i = 0; i < 3; i++) {
               q += vec2(sin(q.y * 1.7 + uTimeP * 1.2 + float(i)), cos(q.x * 1.4 - uTimeP * 0.9 + float(i) * 1.3)) * 0.5;
               c += abs(sin(q.x + q.y));
             }
             c = pow(clamp(1.0 - c / 3.0, 0.0, 1.0), 4.0) * 2.0;
             totalEmissiveRadiance += vec3(0.4, 0.9, 0.95) * uSunColorP * c * 0.12 + vec3(0.05, 0.35, 0.45) * uCityLightsP * 0.9;
           }`,
        )
        .replace('#include <common>', '#include <common>\nuniform float uCityLightsP;');
      s.uniforms.uCityLightsP = G.uCityLights;
    },
  });
  chunks.define('water', { material: water, castShadow: false, receiveShadow: true, maxDist: 320, renderOrder: 4 });

  // additive light pools under street lights (night only)
  const poolTex = tf.bake(
    'lightPool',
    /* glsl */ `vec4 bake(vec2 uv) { float r = length(uv - 0.5) * 2.0; float a = pow(clamp(1.0 - r, 0.0, 1.0), 2.2); return vec4(a, a, a, 1.0); }`,
    128,
    { srgb: false, wrap: THREE.ClampToEdgeWrapping },
  );
  const pool = new THREE.MeshBasicMaterial({ map: poolTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  patchMaterial(pool, {
    key: 'lightpool',
    noShadows: true,
    additiveFog: true,
    custom: (s) => {
      s.uniforms.uCityLightsL = G.uCityLights;
      s.fragmentShader = s.fragmentShader
        .replace('void main() {', 'uniform float uCityLightsL;\nvoid main() {')
        .replace('#include <opaque_fragment>', 'outgoingLight *= smoothstep(0.2, 0.9, uCityLightsL);\n#include <opaque_fragment>');
    },
  });
  chunks.define('lightPool', { material: pool, castShadow: false, receiveShadow: false, maxDist: 500, renderOrder: 6 });
}

export class PropBuilder {
  private rng = new RNG(4242);
  /** Street light positions (for the night lighting manager). */
  readonly streetLights: { x: number; y: number; z: number }[] = [];

  constructor(
    private plan: CityPlan,
    private chunks: ChunkSet,
    private col: CollisionWorld,
  ) {}

  private b(mat: string, x: number, z: number) {
    return this.chunks.get(mat, x, z);
  }

  build(anchors: Anchors, serpentine: [number, number][]) {
    this.streetLightsAlongRoads();
    this.oceanDrivePark(serpentine);
    this.beach();
    for (const c of anchors.cafes) this.cafeSet(c.x, c.z, c.rot);
    for (const p of anchors.pools) this.pool(p.x, p.y ?? CURB_H, p.z, p.w, p.d, p.rot);
    for (const l of anchors.loungers) this.lounger(l.x, l.y, l.z, l.rot, c3(0xf4f4f0));
    for (const a of anchors.acUnits) this.acUnit(a.x, a.y, a.z, a.rot);
    for (const h of anchors.hedges) this.hedge(h.x, h.z, h.w, h.d, h.h, h.rot);
    for (const d of anchors.docks) this.dock(d.x, d.z, d.rot, d.len);
    for (const p of anchors.plazas) this.plaza(p);
    this.parkPaths(anchors);
    this.marina();
  }

  // ------------------------------------------------------------------
  // Street lights
  // ------------------------------------------------------------------
  private streetLightsAlongRoads() {
    const r = this.rng;
    for (const av of AVENUES) {
      const deco = av.name === 'Ocean Dr';
      for (const side of [-1, 1]) {
        if (deco && side > 0) continue; // park side handled separately
        const x = av.x + side * (av.width / 2 + 0.7);
        for (let z = STREETS[0].z + 18; z < STREETS[STREETS.length - 1].z - 10; z += deco ? 22 : 34) {
          if (STREETS.some((s) => Math.abs(s.z - z) < 15)) continue;
          if (deco) this.decoLamp(x, CURB_H, z);
          else this.cobraLight(x, CURB_H, z, side > 0 ? Math.PI : 0, av.width / 2 - 1);
        }
      }
    }
    for (const s of STREETS) {
      for (const side of [-1, 1]) {
        const z = s.z + side * (STREET_W / 2 + 0.7);
        for (let x = AVENUES[0].x + 22; x < AVENUES[AVENUES.length - 1].x - 12; x += 38 + r.range(-3, 3)) {
          if (AVENUES.some((a) => Math.abs(a.x - x) < 16)) continue;
          const lincoln = s.name === 'Lincoln Rd';
          if (lincoln) this.decoLamp(x, CURB_H, z);
          else this.cobraLight(x, CURB_H, z, side > 0 ? Math.PI / 2 : -Math.PI / 2, STREET_W / 2 - 1);
        }
      }
    }
  }

  /** Tall cobra-head light; rot points the arm towards the road (local +X). */
  private cobraLight(x: number, y: number, z: number, rot: number, reach: number) {
    const m = this.b('metal', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0x8d9196));
    m.cylinder(0, 0, 0, 0.2, 0.2, 0.5, 8, true);
    m.cylinder(0, 0.5, 0, 0.12, 0.075, 8.4, 8, false);
    const arm = Math.min(3.2, reach);
    m.tube([V3(0, 8.6, 0), V3(arm * 0.35, 9.15, 0), V3(arm, 9.25, 0)], [0.06, 0.05, 0.045], 5, 1);
    m.setColor(c3(0x6d7176));
    m.box(arm + 0.25, 9.05, 0, 0.8, 0.22, 0.34);
    m.setMatrix(null);
    const l = this.b('neon', x, z);
    frame(l, x, y, z, rot);
    l.setColor([4.2, 3.4, 2.4]);
    l.hrect(arm - 0.1, -0.13, arm + 0.55, 0.13, 9.04, false);
    l.setMatrix(null);
    const cs = Math.cos(rot),
      sn = Math.sin(rot);
    // arm tip world position
    const lx = x + cs * arm,
      lz = z - sn * arm;
    this.lightPool(lx, lz, 10, [0.9, 0.62, 0.34]);
    this.streetLights.push({ x: lx, y: y + 9, z: lz });
    this.col.addCircle(x, z, 0.2, -1, 9, 'pole');
  }

  /** Short decorative lamp post with a glowing globe (Ocean Dr, Lincoln Rd). */
  private decoLamp(x: number, y: number, z: number) {
    const m = this.b('paint', x, z);
    frame(m, x, y, z, 0);
    m.setColor(c3(0x1d2b2a));
    m.cylinder(0, 0, 0, 0.22, 0.16, 0.6, 8, true);
    m.cylinder(0, 0.6, 0, 0.07, 0.055, 3.3, 8, false);
    m.cylinder(0, 3.85, 0, 0.12, 0.18, 0.15, 8, true);
    m.setMatrix(null);
    const l = this.b('neon', x, z);
    l.setColor([3.6, 3.1, 2.4]);
    l.sphere(x, y + 4.25, z, 0.27, 10, 7);
    this.lightPool(x, z, 7, [0.85, 0.65, 0.42]);
    this.streetLights.push({ x, y: y + 4.2, z });
    this.col.addCircle(x, z, 0.18, -1, 4.5, 'pole');
  }

  private lightPool(x: number, z: number, r: number, color: [number, number, number]) {
    const b = this.b('lightPool', x, z);
    b.setColor(color);
    const y = Math.max(0, terrainYApprox(this.plan, x, z)) + 0.03;
    b.quad(
      [
        [x - r, y, z + r],
        [x + r, y, z + r],
        [x + r, y, z - r],
        [x - r, y, z - r],
      ],
      [0, 1, 0],
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    );
  }

  // ------------------------------------------------------------------
  // Ocean Drive park strip: benches & bins along the serpentine walk
  // ------------------------------------------------------------------
  private oceanDrivePark(serp: [number, number][]) {
    const r = this.rng;
    for (let i = 6; i < serp.length - 6; i += 9) {
      const [x, z] = serp[i];
      const [x2, z2] = serp[i + 1];
      const dir = Math.atan2(x2 - x, z2 - z);
      const side = i % 2 === 0 ? 1 : -1;
      const nx = Math.cos(dir) * side,
        nz = -Math.sin(dir) * side;
      this.bench(x + nx * 2.9, CURB_H, z + nz * 2.9, dir + (side > 0 ? -Math.PI / 2 : Math.PI / 2));
      if (r.chance(0.35)) this.bin(x - nx * 2.8, CURB_H, z - nz * 2.8);
      if (i % 18 === 0) {
        this.decoLamp(x - nx * 3.2, CURB_H, z - nz * 3.2);
      }
    }
  }

  private bench(x: number, y: number, z: number, rot: number) {
    const w = this.b('wood', x, z);
    frame(w, x, y, z, rot);
    w.setColor(c3(0xb08a62));
    for (let k = 0; k < 4; k++) w.box(0, 0.45, -0.2 + k * 0.13, 1.8, 0.04, 0.1);
    for (let k = 0; k < 3; k++) {
      const yy = 0.6 + k * 0.13;
      w.box(0, yy, 0.27 + k * 0.03, 1.8, 0.1, 0.035);
    }
    w.setMatrix(null);
    const m = this.b('metal', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0x222527));
    for (const sx of [-0.75, 0.75]) {
      m.box(sx, 0, -0.18, 0.06, 0.45, 0.06);
      m.box(sx, 0, 0.22, 0.06, 0.95, 0.06);
      m.box(sx, 0.4, 0.02, 0.06, 0.05, 0.5);
    }
    m.setMatrix(null);
    this.col.addCircle(x, z, 0.6, -1, 1, 'bench');
  }

  private bin(x: number, y: number, z: number) {
    const p = this.b('paint', x, z);
    p.setColor(c3(0x1f3b2d));
    p.cylinder(x, y, z, 0.3, 0.32, 0.95, 10, true);
    p.setColor(c3(0x15161a));
    p.cylinder(x, y + 0.95, z, 0.33, 0.2, 0.12, 10, true);
    this.col.addCircle(x, z, 0.32, -1, 1.1, 'bin');
  }

  // ------------------------------------------------------------------
  // Beach: lifeguard towers, umbrella fields, volleyball nets
  // ------------------------------------------------------------------
  private beach() {
    const r = this.rng;
    const colors = [0xf2a6c1, 0x7fd6e8, 0xf4d35e, 0xa0e3b2, 0xf28c6b, 0xc8a8ef, 0xffffff];
    let k = 0;
    for (let z = LAND.z0 + 60; z < LAND.z1 - 50; z += 150 + r.range(-15, 15)) {
      const x = shoreX(z) - 34 + r.range(-4, 4);
      this.lifeguardTower(x, z, -Math.PI / 2 + r.range(-0.25, 0.25), colors[k % colors.length], colors[(k + 3) % colors.length]);
      k++;
    }
    // umbrella fields in front of the hotels
    const fabrics = [0x1b6f8a, 0xf7f7f2, 0xe35d6a, 0x203a63, 0xf2c14e, 0x2a9d8f];
    for (let z0 = LAND.z0 + 40; z0 < LAND.z1 - 60; z0 += 110) {
      if (r.chance(0.3)) continue;
      const len = r.range(40, 70);
      const fc = c3(r.pick(fabrics));
      for (let z = z0; z < z0 + len; z += 5.2) {
        const sx = shoreX(z);
        for (let row = 0; row < 2; row++) {
          const x = sx - 52 + row * 7 + r.range(-0.3, 0.3);
          this.umbrella(x, terrainHeight(x, z), z, fc, true);
          this.lounger(x - 0.9, terrainHeight(x - 0.9, z - 1.1), z - 1.1, -Math.PI / 2, c3(0xf4f4f0));
          this.lounger(x - 0.9, terrainHeight(x - 0.9, z + 1.1), z + 1.1, -Math.PI / 2, c3(0xf4f4f0));
        }
      }
    }
  }

  private lifeguardTower(x: number, z: number, rot: number, body: number, roof: number) {
    const y = terrainHeight(x, z);
    const t = this.b('paint', x, z);
    frame(t, x, y, z, rot);
    // stilts
    t.setColor(c3(0xeeeeea));
    for (const sx of [-1.2, 1.2]) for (const sz of [-1.2, 1.2]) t.box(sx, -0.5, sz, 0.18, 2.9, 0.18);
    // deck
    t.setColor(c3(0xd8d4cc));
    t.box(0, 2.4, 0.4, 3.4, 0.16, 4.0);
    // hut
    t.setColor(c3(body));
    t.box(0, 2.56, 0, 2.6, 2.3, 2.6);
    // windows (dark bands)
    t.setColor(c3(0x20262c));
    t.box(0, 3.55, -1.31, 2.0, 0.8, 0.04);
    t.box(-1.31, 3.55, 0, 0.04, 0.8, 1.8);
    t.box(1.31, 3.55, 0, 0.04, 0.8, 1.8);
    // roof: rounded / pitched band
    t.setColor(c3(roof));
    t.box(0, 4.86, 0, 3.1, 0.22, 3.1);
    t.cylinder(0, 5.08, 0, 1.2, 0.2, 0.7, 10, true);
    // railing
    t.setColor(c3(0xffffff));
    t.box(0, 3.35, 2.38, 3.3, 0.06, 0.06);
    for (const sx of [-1.6, -0.5, 0.5, 1.6]) t.box(sx, 2.56, 2.38, 0.06, 0.8, 0.06);
    // ramp down to the sand
    t.setColor(c3(0xd8d4cc));
    t.quad(
      [
        [-0.6, 0.05, 7.4],
        [0.6, 0.05, 7.4],
        [0.6, 2.56, 2.4],
        [-0.6, 2.56, 2.4],
      ],
      null,
      [
        [0, 0],
        [1.2, 0],
        [1.2, 5.6],
        [0, 5.6],
      ],
    );
    t.setMatrix(null);
    // flag
    const f = this.b('fabric', x, z);
    frame(f, x, y, z, rot);
    f.setColor(c3(0xd62828));
    f.quad(
      [
        [1.4, 6.3, -1.4],
        [1.4, 7.0, -1.4],
        [1.4, 7.0, -2.4],
        [1.4, 6.3, -2.4],
      ],
      [1, 0, 0],
      [
        [0, 0],
        [0, 1],
        [1, 1],
        [1, 0],
      ],
    );
    f.setMatrix(null);
    const m = this.b('metal', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0xcfd2d6));
    m.cylinder(1.4, 4.8, -1.4, 0.03, 0.03, 2.3, 5, false);
    m.setMatrix(null);
    this.col.addBox(x, z, 1.7, 2.2, -rot, y - 1, y + 5.5, 'tower');
  }

  private umbrella(x: number, y: number, z: number, color: [number, number, number], beach: boolean) {
    const m = this.b('metal', x, z);
    m.setColor(c3(0xe8e8e4));
    m.cylinder(x, y - 0.3, z, 0.025, 0.025, 2.6, 5, false);
    const f = this.b('fabric', x, z);
    f.setColor(color);
    const R = beach ? 1.25 : 1.4,
      top = y + 2.3,
      h = 0.45;
    const seg = 8;
    const base = f.vertexCount;
    f.vertex(x, top + h, z, 0, 1, 0, 0, 0);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const n = V3(Math.cos(a) * h, R, Math.sin(a) * h).normalize();
      f.vertex(x + Math.cos(a) * R, top, z + Math.sin(a) * R, n.x, n.y, n.z, a * R, R);
    }
    for (let i = 0; i < seg; i++) f.idx.push(base, base + 2 + i, base + 1 + i);
    // valance
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2,
        a1 = ((i + 1) / seg) * Math.PI * 2;
      f.quad(
        [
          [x + Math.cos(a0) * R, top, z + Math.sin(a0) * R],
          [x + Math.cos(a1) * R, top, z + Math.sin(a1) * R],
          [x + Math.cos(a1) * R, top - 0.16, z + Math.sin(a1) * R],
          [x + Math.cos(a0) * R, top - 0.16, z + Math.sin(a0) * R],
        ],
        null,
        [
          [0, 0],
          [1, 0],
          [1, 0.2],
          [0, 0.2],
        ],
      );
    }
  }

  lounger(x: number, y: number, z: number, rot: number, color: [number, number, number]) {
    const p = this.b('paint', x, z);
    frame(p, x, y, z, rot);
    p.setColor(color);
    p.box(0, 0.28, 0, 1.3, 0.08, 0.62);
    // backrest
    p.quad(
      [
        [0.65, 0.36, -0.31],
        [0.65, 0.36, 0.31],
        [1.1, 0.95, 0.31],
        [1.1, 0.95, -0.31],
      ],
      null,
      [
        [0, 0],
        [0.6, 0],
        [0.6, 0.7],
        [0, 0.7],
      ],
    );
    for (const sx of [-0.55, 0.5]) for (const sz of [-0.26, 0.26]) p.box(sx, 0, sz, 0.05, 0.28, 0.05);
    p.setMatrix(null);
  }

  private cafeSet(x: number, z: number, rot: number) {
    const r = this.rng;
    const y = CURB_H + 0.18;
    const m = this.b('metal', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0x1e1f22));
    m.cylinder(0, 0, 0, 0.22, 0.04, 0.05, 8, true);
    m.cylinder(0, 0.05, 0, 0.035, 0.035, 0.68, 6, false);
    m.setColor(c3(0xe9e6df));
    m.cylinder(0, 0.72, 0, 0.36, 0.36, 0.03, 12, true);
    const nChairs = r.int(2, 4);
    for (let i = 0; i < nChairs; i++) {
      const a = (i / nChairs) * Math.PI * 2 + r.range(-0.3, 0.3);
      const cx = Math.cos(a) * 0.62,
        cz = Math.sin(a) * 0.62;
      m.setColor(c3(0x2a2b2e));
      for (const [lx, lz] of [
        [-0.17, -0.17],
        [0.17, -0.17],
        [-0.17, 0.17],
        [0.17, 0.17],
      ])
        m.box(cx + lx, 0, cz + lz, 0.025, 0.45, 0.025);
      m.setColor(c3(0xb07a4a));
      m.box(cx, 0.45, cz, 0.42, 0.035, 0.42);
      // backrest on the far side from the table
      const bx = cx + Math.cos(a) * 0.2,
        bz = cz + Math.sin(a) * 0.2;
      m.setColor(c3(0x2a2b2e));
      m.box(bx, 0.48, bz, Math.abs(Math.sin(a)) * 0.38 + 0.03, 0.42, Math.abs(Math.cos(a)) * 0.38 + 0.03);
    }
    m.setMatrix(null);
    this.col.addCircle(x, z, 0.85, -1, 1.1, 'cafe');
  }

  // ------------------------------------------------------------------
  // Pedestrian plaza (Lincoln Road mall): paving bands, a tiered fountain,
  // raised planters with benches, lamps, café clusters under umbrellas and
  // shade sails in front of the storefronts.
  // ------------------------------------------------------------------
  private plaza(p: Anchors['plazas'][number]) {
    const r = this.rng;
    const y = CURB_H;
    const cz = (p.z0 + p.z1) / 2;
    // light concrete bands across the clay pavers, plus two lengthwise ones
    // framing the central axis
    for (let x = p.x0 + 3; x < p.x1 - 2; x += 6.5) this.b('sidewalk', x, cz).hrect(x - 0.6, p.z0 + 0.2, x + 0.6, p.z1 - 0.2, y + 0.018);
    for (const dz of [-6.2, 6.2]) this.b('sidewalk', p.fx, cz + dz).hrect(p.x0 + 0.2, cz + dz - 0.45, p.x1 - 0.2, cz + dz + 0.45, y + 0.016);
    this.fountain(p.fx, y, p.fz);
    for (const [x, z, w, d] of p.planters) {
      this.planter(x, y, z, w, d);
      for (const bx of [-1.8, 1.8]) {
        this.bench(x + bx, y, z - d / 2 - 0.75, 0);
        this.bench(x + bx, y, z + d / 2 + 0.75, Math.PI);
      }
      if (x + 8 < p.x1 - 28 && Math.abs(x + 8 - p.fx) > 7) this.decoLamp(x + 8, y, z);
    }
    for (const dx of [-7.5, 7.5]) {
      this.decoLamp(p.fx + dx, y, p.fz - 5);
      this.decoLamp(p.fx + dx, y, p.fz + 5);
    }
    // café clusters in front of the shops (between the street trees)
    const umb = [0xefe6d2, 0x2f4f3e, 0x22364a, 0xb5523b, 0xd8c7a3];
    let k = 0;
    for (const side of [-1, 1]) {
      const zc = side < 0 ? p.z0 + 4.4 : p.z1 - 4.4;
      const off = side < 0 ? 14.5 : 7;
      for (let x = p.x0 + off; x < p.x1 - 6; x += 15, k++) {
        const color = c3(umb[k % umb.length]);
        if (k % 3 === 1) {
          this.shadeSail(x, zc, 8.6, 5.2, color);
          for (const dx of [-2.2, 0, 2.2]) this.cafeSet(x + dx, zc + r.range(-0.5, 0.5), r.range(0, 6));
        } else {
          for (const dx of [-1.7, 1.7]) {
            this.cafeSet(x + dx, zc, r.range(0, 6));
            this.umbrella(x + dx, y + 0.18, zc, color, false);
          }
        }
      }
      // bins at the plaza ends
      this.bin(p.x0 + 2, y, zc + side * -3);
      this.bin(p.x1 - 2, y, zc + side * -3);
    }
  }

  /** Park footpaths (pavers), paved circles with fountains, benches and lamps. */
  private parkPaths(anchors: Anchors) {
    const y = CURB_H + 0.012;
    const strip = (mat: string, ax: number, az: number, bx: number, bz: number, w: number, yy: number) => {
      const dx = bx - ax,
        dz = bz - az;
      const L = Math.hypot(dx, dz);
      const nx = (-dz / L) * (w / 2),
        nz = (dx / L) * (w / 2);
      // split long paths so each piece lands in its own chunk
      const n = Math.max(1, Math.ceil(L / 40));
      for (let i = 0; i < n; i++) {
        const t0 = i / n,
          t1 = (i + 1) / n;
        const x0 = ax + dx * t0,
          z0 = az + dz * t0,
          x1 = ax + dx * t1,
          z1 = az + dz * t1;
        const b = this.b(mat, (x0 + x1) / 2, (z0 + z1) / 2);
        const P: [number, number, number][] = [
          [x0 - nx, yy, z0 - nz],
          [x1 - nx, yy, z1 - nz],
          [x1 + nx, yy, z1 + nz],
          [x0 + nx, yy, z0 + nz],
        ];
        // keep the quad facing up whatever the direction
        const cross = (P[1][0] - P[0][0]) * (P[3][2] - P[0][2]) - (P[1][2] - P[0][2]) * (P[3][0] - P[0][0]);
        if (cross > 0) P.reverse();
        b.quad(P, [0, 1, 0], P.map((q) => [q[0], -q[2]] as [number, number]));
      }
    };
    for (const p of anchors.paths) {
      // concrete edging + paver surface
      strip('sidewalk', p.ax, p.az, p.bx, p.bz, p.w + 0.5, y);
      strip('pavers', p.ax, p.az, p.bx, p.bz, p.w, y + 0.006);
      // benches facing the path, lamps on alternate sides
      const L = Math.hypot(p.bx - p.ax, p.bz - p.az);
      const ux = (p.bx - p.ax) / L,
        uz = (p.bz - p.az) / L;
      const rot = Math.atan2(ux, uz);
      let k = 0;
      for (let t = 9; t < L - 12; t += 13, k++) {
        const side = k % 2 === 0 ? 1 : -1;
        const off = p.w / 2 + 1.0;
        const x = p.ax + ux * t + -uz * off * side,
          z = p.az + uz * t + ux * off * side;
        if (anchors.circles.some((c) => Math.hypot(x - c.x, z - c.z) < c.r + 2)) continue;
        if (k % 3 === 2) this.decoLamp(x, CURB_H, z);
        else this.bench(x, CURB_H, z, rot + (side > 0 ? -Math.PI / 2 : Math.PI / 2));
      }
    }
    for (const c of anchors.circles) {
      const seg = 40;
      for (const [mat, r, yy] of [
        ['sidewalk', c.r + 0.3, y + 0.008],
        ['pavers', c.r, y + 0.014],
      ] as [string, number, number][]) {
        const b = this.b(mat, c.x, c.z);
        const base = b.vertexCount;
        b.vertex(c.x, yy, c.z, 0, 1, 0, c.x, -c.z);
        for (let i = 0; i <= seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          const px = c.x + Math.cos(a) * r,
            pz = c.z + Math.sin(a) * r;
          b.vertex(px, yy, pz, 0, 1, 0, px, -pz);
        }
        for (let i = 0; i < seg; i++) b.idx.push(base, base + 2 + i, base + 1 + i);
      }
      if (c.fountain) this.fountain(c.x, CURB_H, c.z);
      // ring of benches facing the fountain
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const x = c.x + Math.cos(a) * (c.r - 1.2),
          z = c.z + Math.sin(a) * (c.r - 1.2);
        this.bench(x, CURB_H, z, Math.atan2(Math.cos(a), Math.sin(a)));
      }
    }
  }

  /** Tiered stone fountain with a turquoise basin. */
  private fountain(x: number, y: number, z: number) {
    const R = 4.2,
      rim = 0.4,
      hW = 0.55,
      seg = 28;
    const t = this.b('trim', x, z);
    const stone = c3(0xe4ddcf);
    t.setColor(stone);
    t.cylinder(x, y, z, R, R, hW, seg, false);
    this.annulus(t, x, z, R - rim, R, y + hW, seg);
    this.innerWall(t, x, z, R - rim, y + 0.05, y + hW, seg);
    t.setColor(c3(0x5fa6b0));
    t.cylinder(x, y + 0.02, z, R - rim, R - rim, 0.03, seg, true);
    // pedestal, upper bowl and finial
    t.setColor(stone);
    t.cylinder(x, y, z, 0.75, 0.5, 1.5, 14, false);
    t.cylinder(x, y + 1.5, z, 0.45, 1.65, 0.38, 20, false);
    this.annulus(t, x, z, 1.45, 1.65, y + 1.88, 20);
    this.innerWall(t, x, z, 1.45, y + 1.7, y + 1.88, 20);
    t.cylinder(x, y + 1.88, z, 0.22, 0.16, 0.9, 10, true);
    t.sphere(x, y + 2.85, z, 0.2, 10, 7);
    const w = this.b('water', x, z);
    w.setColor([1, 1, 1]);
    w.cylinder(x, y + hW - 0.14, z, R - rim, R - rim, 0.001, seg, true);
    w.cylinder(x, y + 1.8, z, 1.45, 1.45, 0.001, 20, true);
    this.col.addCircle(x, z, R, -1, y + hW + 0.1, 'fountain');
  }

  private annulus(b: MeshBuilder, cx: number, cz: number, r0: number, r1: number, y: number, seg: number) {
    const base = b.vertexCount;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const c = Math.cos(a),
        s = Math.sin(a);
      b.vertex(cx + c * r0, y, cz + s * r0, 0, 1, 0, c * r0, s * r0);
      b.vertex(cx + c * r1, y, cz + s * r1, 0, 1, 0, c * r1, s * r1);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      b.idx.push(a, a + 3, a + 1, a, a + 2, a + 3);
    }
  }

  /** Inward-facing cylinder wall (basin sides). */
  private innerWall(b: MeshBuilder, cx: number, cz: number, r: number, y0: number, y1: number, seg: number) {
    const base = b.vertexCount;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const c = Math.cos(a),
        s = Math.sin(a);
      b.vertex(cx + c * r, y0, cz + s * r, -c, 0, -s, a * r, 0);
      b.vertex(cx + c * r, y1, cz + s * r, -c, 0, -s, a * r, y1 - y0);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      b.idx.push(a, a + 3, a + 1, a, a + 2, a + 3);
    }
  }

  /** Raised stone planter filled with clipped greenery. */
  private planter(x: number, y: number, z: number, w: number, d: number) {
    const t = this.b('trim', x, z);
    t.setColor(c3(0xd9d2c3));
    t.box(x, y, z, w, 0.55, d);
    t.setColor(c3(0xe9e3d6));
    t.box(x, y + 0.55, z, w + 0.24, 0.08, d + 0.24);
    const h = this.b('hedge', x, z);
    h.setColor([1, 1, 1]);
    h.box(x, y + 0.63, z, w - 0.3, 0.35, d - 0.3);
    this.col.addBox(x, z, w / 2 + 0.12, d / 2 + 0.12, 0, -1, y + 0.65, 'planter');
  }

  /** Hypar shade sail on four poles (alternating high/low corners). */
  private shadeSail(x: number, z: number, w: number, d: number, color: [number, number, number]) {
    const y = CURB_H;
    const hw = w / 2,
      hd = d / 2;
    const corners: [number, number, number][] = [
      [x - hw, y + 4.6, z - hd],
      [x + hw, y + 3.5, z - hd],
      [x + hw, y + 4.6, z + hd],
      [x - hw, y + 3.5, z + hd],
    ];
    const m = this.b('metal', x, z);
    m.setColor(c3(0xcfd2d4));
    for (const [cx, cy, cz] of corners) {
      const ox = Math.sign(cx - x) * 0.35,
        oz = Math.sign(cz - z) * 0.35;
      m.cylinder(cx + ox, y, cz + oz, 0.07, 0.06, cy - y + 0.25, 8, true);
      this.col.addCircle(cx + ox, cz + oz, 0.1, -1, cy + 0.3, 'pole');
    }
    const f = this.b('fabric', x, z);
    f.setColor(color);
    const N = 6;
    const base = f.vertexCount;
    const P = (u: number, v: number) => {
      const [a, b, c, e] = corners;
      const px = (1 - v) * ((1 - u) * a[0] + u * b[0]) + v * ((1 - u) * e[0] + u * c[0]);
      const pz = (1 - v) * ((1 - u) * a[2] + u * b[2]) + v * ((1 - u) * e[2] + u * c[2]);
      const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.22;
      const py = (1 - v) * ((1 - u) * a[1] + u * b[1]) + v * ((1 - u) * e[1] + u * c[1]) - sag;
      // pull the edges in (catenary cut) so the sail reads as tensioned fabric
      const ex = Math.sin(v * Math.PI) * 0.35 * (u < 0.5 ? 1 : -1) * Math.abs(1 - 2 * u) ** 6;
      const ez = Math.sin(u * Math.PI) * 0.35 * (v < 0.5 ? 1 : -1) * Math.abs(1 - 2 * v) ** 6;
      return V3(px + ex, py, pz + ez);
    };
    for (let j = 0; j <= N; j++)
      for (let i = 0; i <= N; i++) {
        const u = i / N,
          v = j / N;
        const q = P(u, v);
        const du = P(Math.min(1, u + 0.01), v).sub(P(Math.max(0, u - 0.01), v));
        const dv = P(u, Math.min(1, v + 0.01)).sub(P(u, Math.max(0, v - 0.01)));
        const n = dv.cross(du).normalize();
        if (n.y < 0) n.negate();
        f.vertex(q.x, q.y, q.z, n.x, n.y, n.z, u * w, v * d);
      }
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const a = base + j * (N + 1) + i;
        f.idx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2);
      }
  }

  // ------------------------------------------------------------------
  // Pools, AC units, hedges
  // ------------------------------------------------------------------
  private pool(x: number, y: number, z: number, w: number, d: number, rot: number) {
    // Built on top of whatever surface is below (lawn, deck, roof), so the
    // basin is shallow geometry with a raised coping rather than a hole.
    const t = this.b('trim', x, z);
    frame(t, x, y, z, rot);
    const hw = w / 2,
      hd = d / 2;
    const yb = 0.1,
      yc = 0.26;
    // coping
    t.setColor(c3(0xf1efe8));
    t.box(0, yb - 0.08, -hd - 0.25, w + 1.0, yc - yb + 0.08, 0.5);
    t.box(0, yb - 0.08, hd + 0.25, w + 1.0, yc - yb + 0.08, 0.5);
    t.box(-hw - 0.25, yb - 0.08, 0, 0.5, yc - yb + 0.08, d);
    t.box(hw + 0.25, yb - 0.08, 0, 0.5, yc - yb + 0.08, d);
    // tiled basin: inward-facing walls + floor with a darker lane line
    t.setColor(c3(0x8fd0da));
    t.wall(-hw, -hd, -hw, hd, yb, yc);
    t.wall(-hw, hd, hw, hd, yb, yc);
    t.wall(hw, hd, hw, -hd, yb, yc);
    t.wall(hw, -hd, -hw, -hd, yb, yc);
    t.hrect(-hw, -hd, hw, hd, yb, true);
    t.setColor(c3(0x1d5f86));
    t.hrect(-hw + 0.8, -0.12, hw - 0.8, 0.12, yb + 0.004, true);
    t.setMatrix(null);
    const wt = this.b('water', x, z);
    frame(wt, x, y, z, rot);
    wt.setColor([1, 1, 1]);
    wt.hrect(-hw, -hd, hw, hd, yc - 0.05, true);
    wt.setMatrix(null);
    // loungers along one side
    for (let lx = -hw + 0.8; lx < hw - 0.5; lx += 1.6) {
      const c = Math.cos(rot),
        s = Math.sin(rot);
      const ox = lx,
        oz = -hd - 1.6;
      this.lounger(x + ox * c + oz * s, y, z - ox * s + oz * c, rot + Math.PI / 2, c3(0xf7f7f2));
    }
  }

  private acUnit(x: number, y: number, z: number, rot: number) {
    const m = this.b('roofKit', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0xb9bcbf));
    m.box(0, 0, 0, 1.1, 0.85, 0.9);
    m.setColor(c3(0x2c2f33));
    m.cylinder(0, 0.85, 0, 0.32, 0.32, 0.02, 10, true);
    m.setMatrix(null);
  }

  private hedge(x: number, z: number, w: number, d: number, h: number, rot: number) {
    const b = this.b('hedge', x, z);
    frame(b, x, CURB_H, z, rot);
    b.setColor([1, 1, 1]);
    b.box(0, 0, 0, w, h, d);
    b.setMatrix(null);
    this.col.addBox(x, z, w / 2, d / 2, -rot, -1, CURB_H + h, 'hedge');
  }

  // ------------------------------------------------------------------
  // Docks, yachts and the south marina
  // ------------------------------------------------------------------
  private dock(x: number, z: number, rot: number, len: number) {
    const r = this.rng;
    const y = SEA_LEVEL + 1.15;
    const w = this.b('wood', x, z);
    frame(w, x, y, z, rot);
    w.setColor(c3(0x9a7a58));
    w.box(0, 0, len / 2, 2.4, 0.18, len);
    w.setColor(c3(0x5e4a36));
    for (let s = 1; s < len; s += 3) for (const sx of [-1.15, 1.15]) w.cylinder(sx, -2.5, s, 0.14, 0.14, 3.1, 6, true);
    w.setMatrix(null);
    const c = Math.cos(rot),
      s = Math.sin(rot);
    // walkable dock collider is a floor, not a wall - skip; boats are obstacles
    if (r.chance(0.75)) {
      const L = r.range(13, 24);
      const side = r.chance(0.5) ? 1 : -1;
      const ox = side * (1.2 + 2.6 * (L / 18)),
        oz = len * 0.5;
      const bx = x + ox * c + oz * s,
        bz = z - ox * s + oz * c;
      this.yacht(bx, bz, rot + (r.chance(0.5) ? 0 : Math.PI), L);
    }
  }

  private marina() {
    // finger piers along the south channel are created from dock anchors;
    // a few boats anchored in the bay add life to the water
    const r = this.rng;
    for (let i = 0; i < 8; i++) {
      const x = LAND.x0 - r.range(60, 260),
        z = r.range(LAND.z0 + 50, LAND.z1 - 50);
      this.yacht(x, z, r.range(0, 6.28), r.range(12, 30));
    }
  }

  /** Lofted motor-yacht hull with a stepped superstructure. Local +Z = bow. */
  yacht(x: number, z: number, rot: number, L: number) {
    const r = this.rng;
    const y = SEA_LEVEL - 0.05;
    const B = L * 0.27; // beam
    const fb = Math.max(1.4, L * 0.09); // freeboard
    const hull = this.b('paint', x, z);
    frame(hull, x, y, z, rot);
    const stations = 12;
    const sec: [number, number][][] = [];
    for (let i = 0; i <= stations; i++) {
      const t = i / stations; // 0 stern -> 1 bow
      const zz = -L / 2 + t * L;
      const wHalf = (B / 2) * (t < 0.55 ? 1 - 0.08 * (1 - t / 0.55) : Math.sqrt(Math.max(0, 1 - Math.pow((t - 0.55) / 0.45, 2))));
      const sheer = fb + Math.pow(t, 2.5) * 0.8;
      const keel = -0.9 + Math.pow(t, 3) * 0.9;
      // half section points from deck edge down to keel (starboard side)
      sec.push([
        [wHalf, sheer],
        [wHalf * 0.98, 0.35],
        [wHalf * 0.75, -0.35],
        [0.02, keel],
      ]);
      void zz;
    }
    const white = c3(0xf7f7f5);
    const stripe = c3(0x1b2a3a);
    // build skin for both sides
    for (const side of [1, -1]) {
      for (let i = 0; i < stations; i++) {
        const z0 = -L / 2 + (i / stations) * L,
          z1 = -L / 2 + ((i + 1) / stations) * L;
        for (let k = 0; k < 3; k++) {
          const a0 = sec[i][k],
            a1 = sec[i][k + 1],
            b0 = sec[i + 1][k],
            b1 = sec[i + 1][k + 1];
          hull.setColor(k === 0 ? white : k === 1 ? stripe : c3(0x2a3b4c));
          const pts: [number, number, number][] = [
            [a0[0] * side, a0[1], z0],
            [b0[0] * side, b0[1], z1],
            [b1[0] * side, b1[1], z1],
            [a1[0] * side, a1[1], z0],
          ];
          if (side < 0) pts.reverse();
          hull.quad(pts, null, [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ]);
        }
      }
    }
    // transom
    hull.setColor(white);
    const s0 = sec[0];
    hull.quad(
      [
        [-s0[0][0], s0[0][1], -L / 2],
        [s0[0][0], s0[0][1], -L / 2],
        [s0[2][0], s0[2][1], -L / 2],
        [-s0[2][0], s0[2][1], -L / 2],
      ],
      [0, 0, -1],
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
    );
    hull.setMatrix(null);
    // deck
    const deck = this.b('wood', x, z);
    frame(deck, x, y, z, rot);
    deck.setColor(c3(0xc9a77c));
    const deckPts: [number, number][] = [];
    for (let i = 0; i <= stations; i++) deckPts.push([sec[i][0][0] - 0.05, -L / 2 + (i / stations) * L]);
    for (let i = stations; i >= 0; i--) deckPts.push([-sec[i][0][0] + 0.05, -L / 2 + (i / stations) * L]);
    deck.cap(deckPts, fb + 0.02, true);
    deck.setMatrix(null);
    // superstructure: two raked, tapered decks with wraparound glass
    const sup = this.b('paint', x, z);
    frame(sup, x, y, z, rot);
    const g = this.b('darkGlass', x, z);
    frame(g, x, y, z, rot);
    g.setColor([1, 1, 1]);
    const plan = (hw: number, z0: number, len: number, rake: number): [number, number][] => {
      // stern corners -> sides -> tapered, rounded front (plan view, local +Z = bow)
      const pts: [number, number][] = [];
      const zf = z0 + len - rake;
      pts.push([hw, z0], [hw, z0 + len * 0.55]);
      for (let i = 1; i <= 5; i++) {
        const t = i / 6;
        const a = t * Math.PI * 0.5;
        pts.push([hw * Math.cos(a) * (1 - 0.25 * t), z0 + len * 0.55 + (zf - z0 - len * 0.55) * Math.sin(a)]);
      }
      pts.push([0, zf + 0.001]);
      for (let i = pts.length - 2; i >= 0; i--) pts.push([-pts[i][0], pts[i][1]]);
      return pts;
    };
    const level = (hw: number, z0: number, len: number, y0: number, h: number, rake: number, glass: [number, number]) => {
      const bot = plan(hw, z0, len, 0);
      const top = plan(hw * 0.94, z0 + 0.1, len - 0.1, y0 > 0 ? rake : rake);
      const n = bot.length;
      // walls: loft bottom outline to the raked top outline
      sup.setColor(white);
      for (let i = 0; i < n - 1; i++) {
        const [ax, az] = bot[i],
          [bx, bz] = bot[i + 1],
          [cx, cz] = top[i + 1],
          [dx, dz] = top[i];
        sup.quad(
          [
            [bx, y0, bz],
            [ax, y0, az],
            [dx, y0 + h, dz],
            [cx, y0 + h, cz],
          ],
          null,
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ],
        );
        // glass band set just proud of the wall
        const [g0, g1] = glass;
        const lerp = (p: [number, number], q: [number, number], t: number): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        const A0 = lerp(bot[i], top[i], g0),
          B0 = lerp(bot[i + 1], top[i + 1], g0),
          A1 = lerp(bot[i], top[i], g1),
          B1 = lerp(bot[i + 1], top[i + 1], g1);
        const push = (p: [number, number]): [number, number] => {
          const l = Math.hypot(p[0], p[1] - (z0 + len * 0.4)) || 1;
          return [p[0] + (p[0] / l) * 0.03, p[1] + ((p[1] - (z0 + len * 0.4)) / l) * 0.03];
        };
        const [pa0, pb0, pa1, pb1] = [push(A0), push(B0), push(A1), push(B1)];
        g.quad(
          [
            [pb0[0], y0 + h * g0, pb0[1]],
            [pa0[0], y0 + h * g0, pa0[1]],
            [pa1[0], y0 + h * g1, pa1[1]],
            [pb1[0], y0 + h * g1, pb1[1]],
          ],
          null,
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ],
        );
      }
      sup.setColor(white);
      sup.cap(top, y0 + h, true);
    };
    const cw = B * 0.36,
      cl = L * 0.5;
    const z1s = -L * 0.32;
    level(cw, z1s, cl, fb, 1.9, 1.4, [0.35, 0.85]);
    level(cw * 0.86, z1s + 0.3, cl * 0.62, fb + 1.9, 1.5, 1.0, [0.3, 0.85]);
    // hardtop on slim posts over the flybridge, swim platform, bow rail
    const htZ0 = z1s - 0.2,
      htL = cl * 0.62 + 0.8;
    sup.setColor(white);
    sup.box(0, fb + 3.4 + 1.05, htZ0 + htL / 2, cw * 2.0, 0.12, htL);
    sup.setMatrix(null);
    const m = this.b('metal', x, z);
    frame(m, x, y, z, rot);
    m.setColor(c3(0xd0d3d6));
    for (const sx of [-cw * 0.9, cw * 0.9]) m.cylinder(sx, fb + 3.4, htZ0 + 0.3, 0.05, 0.05, 1.05, 5, false);
    if (L > 18) m.cylinder(0, fb + 4.57, htZ0 + htL * 0.4, 0.05, 0.035, 1.6, 5, false);
    // bow rail: posts + top tube along the foredeck edge
    const railPts: THREE.Vector3[] = [];
    for (let i = Math.floor(stations * 0.55); i <= stations; i++) {
      const t = i / stations;
      railPts.push(V3(sec[i][0][0] - 0.12, sec[i][0][1] + 0.75, -L / 2 + t * L - (i === stations ? 0.3 : 0)));
    }
    for (let i = railPts.length - 1; i >= 0; i--) railPts.push(V3(-railPts[i].x, railPts[i].y, railPts[i].z));
    m.tube(railPts, railPts.map(() => 0.025), 4, 1);
    for (const p of railPts) if (Math.round(p.z * 2) % 2 === 0) m.cylinder(p.x, p.y - 0.75, p.z, 0.02, 0.02, 0.75, 4, false);
    m.setMatrix(null);
    g.setMatrix(null);
    const deck2 = this.b('wood', x, z);
    frame(deck2, x, y, z, rot);
    deck2.setColor(c3(0xc9a77c));
    deck2.box(0, 0.25, -L / 2 - 0.7, sec[0][1][0] * 1.7, 0.12, 1.4);
    deck2.setMatrix(null);
    this.col.addBox(x, z, B / 2, L / 2, -rot, y - 2, y + fb + 4, 'boat');
    void r;
  }
}

/** Approximate ground height for decals (roads 0, lots at curb height). */
function terrainYApprox(plan: CityPlan, x: number, z: number) {
  if (x > 148) return terrainHeight(x, z);
  if (plan.blockAt(x, z)) return CURB_H;
  if (x > AVENUES[AVENUES.length - 1].x + 7) return CURB_H;
  return 0;
}
