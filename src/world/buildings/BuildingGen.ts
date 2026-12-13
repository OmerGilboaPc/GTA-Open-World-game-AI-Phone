import * as THREE from 'three';
import { RNG } from '../../core/math';
import { CURB_H, LAND, type Block, type CityPlan } from '../CityPlan';
import type { ChunkSet } from '../Chunks';
import type { CollisionWorld } from '../Collision';
import type { MaterialLib } from '../../render/Materials';
import type { TextureFactory } from '../../render/TextureFactory';
import { patchMaterial } from '../../render/Globals';
import { createFacadeMaterial, FACADE_ATTRS } from './FacadeMaterial';
import { SignAtlas } from './Signs';
import { Lot, newAnchors, type Anchors, type Ctx } from './Kit';
import { apartment, decoHotel, glassTower, house, mansion, mimoHotel, pavilion, shopBuilding } from './Archetypes';

// Distributes architecture over the city plan. Every zone has its own lot
// subdivision rules so streets read as distinct neighbourhoods.

export interface BuildingSet {
  anchors: Anchors;
  facadeUniforms: { uDayInt: { value: number } };
  signs: SignAtlas;
  /** Open parking areas (x, z, w, d, rot) for parked cars. */
  parking: { x: number; z: number; w: number; d: number; rot: number }[];
  /** Park areas for trees / paths. */
  parks: { x0: number; z0: number; x1: number; z1: number }[];
}

export function defineBuildingMaterials(chunks: ChunkSet, mats: MaterialLib, tf: TextureFactory, simpleFacade: boolean, propShadows: boolean) {
  const facade = createFacadeMaterial(mats.textures.stucco, simpleFacade);
  chunks.define('facade', { material: facade.material, castShadow: true, receiveShadow: true, extra: FACADE_ATTRS });
  chunks.define('trim', { material: mats.trim, castShadow: true, receiveShadow: true });
  // solar panels, skylights, yacht windows (vertex colour tints the glass)
  chunks.define('darkGlass', { material: patchMaterial(new THREE.MeshStandardMaterial({ color: 0x0b0f14, roughness: 0.04, metalness: 0.3, vertexColors: true })), castShadow: false, receiveShadow: true, maxDist: 700 });
  chunks.define('roof', { material: mats.roof, castShadow: false, receiveShadow: true, maxDist: 900 });
  chunks.define('terracotta', { material: mats.terracotta, castShadow: true, receiveShadow: true });
  chunks.define('metal', { material: mats.metal, castShadow: propShadows, receiveShadow: true, maxDist: 420 });
  // rooftop equipment: only drawn near the camera, never casts shadows
  chunks.define('roofKit', { material: mats.metal, castShadow: false, receiveShadow: true, maxDist: 260 });
  chunks.define('roofTrim', { material: mats.trim, castShadow: false, receiveShadow: true, maxDist: 320 });
  chunks.define('paint', { material: mats.paint, castShadow: propShadows, receiveShadow: true, maxDist: 420 });
  chunks.define('wood', { material: mats.wood, castShadow: propShadows, receiveShadow: true, maxDist: 500 });
  chunks.define('fabric', { material: mats.fabric, castShadow: propShadows, receiveShadow: true, maxDist: 500 });
  chunks.define('neon', { material: mats.neon, castShadow: false, receiveShadow: false });
  const glassRail = patchMaterial(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.38,
      roughness: 0.04,
      metalness: 0.1,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    { key: 'glassRail' },
  );
  // metal balustrades as one alpha-tested quad per run instead of hundreds of bars
  const railTex = tf.bake(
    'railing',
    /* glsl */ `vec4 bake(vec2 uv) {
      float bar = step(fract(uv.x * 8.0), 0.16);
      float rails = step(0.93, uv.y) + step(uv.y, 0.05) + step(abs(uv.y - 0.12), 0.02);
      float a = clamp(bar + rails, 0.0, 1.0);
      return vec4(vec3(1.0), a);
    }`,
    128,
    { srgb: true },
  );
  railTex.repeat.set(1, 1 / 0.82);
  const rail = patchMaterial(
    new THREE.MeshStandardMaterial({ map: railTex, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.45 }),
    { key: 'rail', wet: 'surface' },
  );
  chunks.define('rail', { material: rail, castShadow: true, receiveShadow: true, maxDist: 450 });
  chunks.define('glassRail', { material: glassRail, castShadow: false, receiveShadow: false, maxDist: 650, renderOrder: 5 });
  return facade.uniforms;
}

/** Split a run of `len` metres into widths between min and max with gaps. */
function splitRun(rng: RNG, len: number, min: number, max: number, gap: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  let t = 0;
  while (len - t >= min) {
    let w = rng.range(min, max);
    const rest = len - t - w;
    if (rest < min + gap[1]) w = len - t; // absorb remainder
    if (w > max * 1.35) {
      // split the remainder in two
      const h = w / 2 - gap[0] / 2;
      out.push([t, h]);
      out.push([t + h + gap[0], h]);
      break;
    }
    out.push([t, w]);
    t += w + rng.range(gap[0], gap[1]);
  }
  return out;
}

export function generateBuildings(plan: CityPlan, chunks: ChunkSet, col: CollisionWorld, signs: SignAtlas, seed = 1234): Omit<BuildingSet, 'facadeUniforms' | 'signs'> {
  const rng = new RNG(seed);
  const ctx: Ctx = { chunks, col, signs, rng, anchors: newAnchors() };
  const parking: BuildingSet['parking'] = [];
  const parks: BuildingSet['parks'] = [];
  const y = CURB_H + 0.005;
  let hotelIdx = 0;

  const inner = (b: Block) => ({ x0: b.x0 + b.sidewalk, x1: b.x1 - b.sidewalk, z0: b.z0 + b.sidewalk, z1: b.z1 - b.sidewalk });

  for (const b of plan.blocks) {
    const I = inner(b);
    const bw = I.x1 - I.x0,
      bd = I.z1 - I.z0;
    switch (b.zone) {
      case 'deco': {
        // east half: Art Deco hotels on Ocean Drive; west half: MiMo resorts on Collins
        const dDeco = Math.min(44, bw * 0.47);
        for (const [s, w] of splitRun(rng, bd, 17, 30, [0.8, 2.2])) {
          const lot = new Lot(I.x1, y, I.z0 + s + w / 2, 1, 0, w, dDeco);
          decoHotel(ctx, lot, hotelIdx++);
        }
        const dMimo = bw - dDeco - 3.5;
        for (const [s, w] of splitRun(rng, bd, 36, 50, [3, 6])) {
          const lot = new Lot(I.x0, y, I.z0 + s + w / 2, -1, 0, w, dMimo);
          mimoHotel(ctx, lot, hotelIdx++);
        }
        break;
      }
      case 'towers': {
        // Collins side towers, Washington side shops + apartments
        const dT = bw * 0.55;
        for (const [s, w] of splitRun(rng, bd, 44, 52, [4, 7])) {
          const lot = new Lot(I.x1, y, I.z0 + s + w / 2, 1, 0, w, dT);
          if (rng.chance(0.8)) glassTower(ctx, lot, { minFloors: 18, maxFloors: 46 });
          else mimoHotel(ctx, lot, hotelIdx++);
        }
        const dS = bw - dT - 4;
        for (const [s, w] of splitRun(rng, bd, 12, 22, [0, 0.6])) {
          const lot = new Lot(I.x0, y, I.z0 + s + w / 2, -1, 0, w, rng.range(dS * 0.5, dS));
          if (rng.chance(0.75)) shopBuilding(ctx, lot);
          else apartment(ctx, lot);
        }
        break;
      }
      case 'commercial': {
        const dC = 34;
        for (const [s, w] of splitRun(rng, bd, 30, 46, [2, 5])) {
          const lot = new Lot(I.x1, y, I.z0 + s + w / 2, 1, 0, w, dC);
          if (rng.chance(0.55)) mimoHotel(ctx, lot, hotelIdx++);
          else apartment(ctx, lot);
        }
        const dS = 26;
        for (const [s, w] of splitRun(rng, bd, 10, 20, [0, 0.5])) {
          const lot = new Lot(I.x0, y, I.z0 + s + w / 2, -1, 0, w, dS);
          shopBuilding(ctx, lot);
        }
        // surface parking between the rows
        const px0 = I.x0 + dS + 2,
          px1 = I.x1 - dC - 2;
        if (px1 - px0 > 12) parking.push({ x: (px0 + px1) / 2, z: (I.z0 + I.z1) / 2, w: px1 - px0, d: bd - 6, rot: 0 });
        break;
      }
      case 'plaza': {
        if (b.col < 0) {
          // north promenade: pavilions on the bay end
          for (let x = I.x0 + 40; x < I.x1 - 60; x += 140) {
            const lot = new Lot(x, y, I.z1, 0, 1, 22, 14);
            pavilion(ctx, lot);
          }
          for (let x = I.x0 + 6; x < I.x1 - 4; x += 11) ctx.anchors.palms.push({ x, z: I.z1 - 3, kind: 0, h: rng.range(9, 14) });
          parks.push(I);
          break;
        }
        // Lincoln Road mall: two rows of shops with storefronts on both sides,
        // one row facing Lincoln Rd, the other 17th St, and a pedestrian plaza
        // between their back frontages.
        const dS = 24,
          dN = 26;
        for (const [s, w] of splitRun(rng, bw, 10, 18, [0, 0.4])) {
          const lot = new Lot(I.x0 + s + w / 2, y, I.z1, 0, 1, w, dS);
          shopBuilding(ctx, lot, true);
        }
        for (const [s, w] of splitRun(rng, bw, 12, 20, [0, 0.6])) {
          const lot = new Lot(I.x0 + s + w / 2, y, I.z0, 0, -1, w, dN);
          shopBuilding(ctx, lot, true);
        }
        const pz0 = I.z0 + dN,
          pz1 = I.z1 - dS;
        const pcz = (pz0 + pz1) / 2;
        const pcx = (I.x0 + I.x1) / 2 - 8;
        // glass café pavilion at the east end
        const pav = new Lot(I.x1 - 17, y, pcz + 6, 0, 1, 16, 12);
        pavilion(ctx, pav);
        // raised planters with date palms along the central axis
        const planters: [number, number, number, number][] = [];
        for (let x = I.x0 + 10; x < I.x1 - 30; x += 16) {
          if (Math.abs(x - pcx) < 10) continue;
          planters.push([x, pcz, 7, 2.6]);
          ctx.anchors.palms.push({ x: x - 1.9, z: pcz, kind: 2, h: rng.range(5, 7) });
          ctx.anchors.palms.push({ x: x + 1.9, z: pcz, kind: 2, h: rng.range(5, 7) });
        }
        // shade trees in grates in front of the shops
        for (let x = I.x0 + 7; x < I.x1 - 4; x += 15) {
          ctx.anchors.trees.push({ x, z: pz0 + 6.5, s: rng.range(0.8, 1.0) });
          ctx.anchors.trees.push({ x: x + 7, z: pz1 - 6.5, s: rng.range(0.8, 1.0) });
        }
        ctx.anchors.plazas.push({ x0: I.x0 + 0.5, z0: pz0, x1: I.x1 - 0.5, z1: pz1, fx: pcx, fz: pcz, planters });
        break;
      }
      case 'residential': {
        // walk-ups facing the cross streets (north and south edges)
        const d = Math.min(40, bd / 2 - 3);
        for (const side of [-1, 1]) {
          for (const [s, w] of splitRun(rng, bw, 16, 28, [1.5, 4])) {
            const lot = side < 0 ? new Lot(I.x0 + s + w / 2, y, I.z0, 0, -1, w, d) : new Lot(I.x0 + s + w / 2, y, I.z1, 0, 1, w, d);
            if (rng.chance(0.12)) house(ctx, lot);
            else apartment(ctx, lot);
          }
        }
        // shared back gardens between the rows: resident parking at one end,
        // a pool deck, shade trees, palms and hedged property lines
        const gr = new RNG(b.id * 7919 + 13);
        const gz0 = I.z0 + d + 1.5,
          gz1 = I.z1 - d - 1.5;
        if (gz1 - gz0 > 9) {
          const gcz = (gz0 + gz1) / 2,
            gd = gz1 - gz0;
          let gx0 = I.x0 + 2,
            gx1 = I.x1 - 2;
          const nMod = gr.chance(0.65) ? gr.int(1, 2) : 0;
          if (nMod > 0) {
            const pw = nMod * 17 + 2;
            const west = gr.chance(0.5);
            const px = west ? gx0 + pw / 2 : gx1 - pw / 2;
            parking.push({ x: px, z: gcz, w: pw, d: gd, rot: 0 });
            if (west) gx0 += pw + 1.5;
            else gx1 -= pw + 1.5;
            ctx.anchors.hedges.push({ x: west ? gx0 - 0.9 : gx1 + 0.9, z: gcz, w: 0.9, d: gd - 3, h: 1.3, rot: 0 });
          }
          // property hedges along the backs of the buildings
          for (const hz of [gz0 + 0.6, gz1 - 0.6]) ctx.anchors.hedges.push({ x: (gx0 + gx1) / 2, z: hz, w: gx1 - gx0 - 2, d: 0.8, h: 1.5, rot: 0 });
          const poolW = gr.range(9, 14),
            poolD = Math.min(5, gd - 9);
          const poolX = gr.range(gx0 + poolW / 2 + 4, Math.max(gx0 + poolW / 2 + 4, gx1 - poolW / 2 - 4));
          const poolZ = gcz + 1.2;
          if (gx1 - gx0 > poolW + 8 && poolD >= 3) {
            ctx.anchors.pools.push({ x: poolX, z: poolZ, w: poolW, d: poolD, rot: 0 });
            ctx.anchors.palms.push({ x: poolX - poolW / 2 - 2.2, z: poolZ + 1, kind: 0, h: gr.range(8, 11) });
            ctx.anchors.palms.push({ x: poolX + poolW / 2 + 2.2, z: poolZ - 1.5, kind: 0, h: gr.range(9, 12) });
          }
          for (let x = gx0 + 3; x < gx1 - 2; x += gr.range(7, 11)) {
            if (Math.abs(x - poolX) < poolW / 2 + 4) continue;
            const z = gr.chance(0.5) ? gz0 + gr.range(3, 5) : gz1 - gr.range(3, 5);
            if (gr.chance(0.75)) ctx.anchors.trees.push({ x, z, s: gr.range(0.75, 1.15) });
            else ctx.anchors.palms.push({ x, z, kind: gr.chance(0.5) ? 2 : 0, h: gr.range(6, 10) });
          }
        }
        break;
      }
      case 'park': {
        parks.push(I);
        const lot = new Lot((I.x0 + I.x1) / 2, y, I.z1 - 4, 0, 1, 16, 10);
        pavilion(ctx, lot);
        // diagonal footpaths meeting at a fountain circle, plus a spur to the pavilion
        const pcx = (I.x0 + I.x1) / 2,
          pcz = (I.z0 + I.z1) / 2 - 4;
        const w = 3.2;
        for (const [ax, az] of [
          [I.x0 + 0.5, I.z0 + 0.5],
          [I.x1 - 0.5, I.z0 + 0.5],
          [I.x0 + 0.5, I.z1 - 0.5],
          [I.x1 - 0.5, I.z1 - 0.5],
        ])
          ctx.anchors.paths.push({ ax, az, bx: pcx, bz: pcz, w });
        ctx.anchors.paths.push({ ax: pcx, az: pcz, bx: pcx, bz: I.z1 - 13, w });
        ctx.anchors.paths.push({ ax: I.x0 + 0.5, az: pcz, bx: I.x1 - 0.5, bz: pcz, w: 2.4 });
        ctx.anchors.circles.push({ x: pcx, z: pcz, r: 10, fountain: true });
        break;
      }
      case 'houses': {
        const d = bd / 2 - 0.5;
        for (const side of [-1, 1]) {
          for (const [s, w] of splitRun(rng, bw, 24, 32, [0, 0])) {
            const lot = side < 0 ? new Lot(I.x0 + s + w / 2, y, I.z0, 0, -1, w, d) : new Lot(I.x0 + s + w / 2, y, I.z1, 0, 1, w, d);
            house(ctx, lot);
          }
        }
        break;
      }
      case 'waterfront': {
        // mansions facing Bayshore Drive, gardens and docks on the bay
        const d = I.x1 - (LAND.x0 + 1);
        for (const [s, w] of splitRun(rng, bd, 30, 42, [0, 0])) {
          const lot = new Lot(I.x1, y, I.z0 + s + w / 2, 1, 0, w, d);
          mansion(ctx, lot);
        }
        break;
      }
      case 'south': {
        // marina park: restaurants, palms, docks along the channel
        parks.push(I);
        for (let x = I.x0 + 60; x < I.x1 - 40; x += 120) {
          const lot = new Lot(x, y, I.z0 + 4, 0, -1, 24, 16);
          pavilion(ctx, lot);
        }
        for (let x = I.x0 + 20; x < I.x1 - 10; x += 26) ctx.anchors.docks.push({ x, z: LAND.z1, rot: 0, len: rng.range(26, 40) });
        for (let x = I.x0 + 5; x < I.x1 - 5; x += 10) ctx.anchors.palms.push({ x: x + rng.range(-2, 2), z: I.z1 - 4, kind: 0, h: rng.range(9, 15) });
        break;
      }
    }
  }
  return { anchors: ctx.anchors, parking, parks };
}
