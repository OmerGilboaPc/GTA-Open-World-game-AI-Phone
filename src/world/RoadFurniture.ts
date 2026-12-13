import * as THREE from 'three';
import { RNG } from '../core/math';
import { CURB_H, type CityPlan, type Intersection, type Road } from './CityPlan';
import type { ChunkSet } from './Chunks';
import type { CollisionWorld } from './Collision';
import type { MeshBuilder } from './MeshBuilder';

// Traffic signals (mast arms with hanging heads), surface parking lots and
// the parking stalls used to place parked cars. The signal lenses themselves
// are dynamic and rendered by the traffic system from `SignalHead` data.

const c3 = (hex: number): [number, number, number] => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
const V3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Lateral offsets (to the right of the centre line) of the travel lanes. */
export function laneOffsets(r: Road): number[] {
  if (r.lanes >= 2) return [2.05, 5.8];
  return [r.parking ? 1.9 : 2.0];
}

export interface Approach {
  inter: Intersection;
  road: Road;
  /** heading of vehicles on this approach (forward = (sin h, cos h)) */
  heading: number;
  axis: 'ns' | 'ew';
}

/** All approaches into an intersection that exist in the road network. */
export function approaches(I: Intersection): Approach[] {
  const out: Approach[] = [];
  const ns = I.ns,
    ew = I.ew;
  if (ns.from < I.z - 1) out.push({ inter: I, road: ns, heading: 0, axis: 'ns' }); // southbound from north
  if (ns.to > I.z + 1) out.push({ inter: I, road: ns, heading: Math.PI, axis: 'ns' }); // northbound
  if (ew.from < I.x - 1) out.push({ inter: I, road: ew, heading: Math.PI / 2, axis: 'ew' }); // eastbound
  if (ew.to > I.x + 1) out.push({ inter: I, road: ew, heading: -Math.PI / 2, axis: 'ew' }); // westbound
  return out;
}

export interface SignalHead {
  inter: Intersection;
  axis: 'ns' | 'ew';
  /** lens centres: red, amber, green */
  lenses: THREE.Vector3[];
  /** facing yaw (local +Z faces approaching drivers) */
  rot: number;
}

export interface ParkingStall {
  x: number;
  z: number;
  heading: number;
}

function frame(b: MeshBuilder, x: number, y: number, z: number, rot: number) {
  b.setMatrix(new THREE.Matrix4().makeRotationY(rot).setPosition(x, y, z));
}

export function buildSignals(plan: CityPlan, chunks: ChunkSet, col: CollisionWorld): SignalHead[] {
  const heads: SignalHead[] = [];
  for (const I of plan.intersections) {
    if (!I.signal) continue;
    for (const a of approaches(I)) {
      const fx = Math.sin(a.heading),
        fz = Math.cos(a.heading);
      const rx = -Math.cos(a.heading),
        rz = Math.sin(a.heading);
      const own = a.road.width;
      const cross = a.axis === 'ns' ? I.ew.width : I.ns.width;
      const fOff = cross / 2 + 1.6;
      const rOff = own / 2 + 1.0;
      const px = I.x + fx * fOff + rx * rOff,
        pz = I.z + fz * fOff + rz * rOff;
      const rot = Math.atan2(-fx, -fz); // local +Z -> -f, local +X -> right
      const offs = laneOffsets(a.road);
      const headX = offs.map((o) => o - rOff);
      const armEnd = Math.min(...headX) - 0.7;

      const m = chunks.get('metal', px, pz);
      frame(m, px, CURB_H, pz, rot);
      m.setColor(c3(0x8a8f94));
      m.cylinder(0, 0, 0, 0.26, 0.24, 0.45, 10, true);
      m.cylinder(0, 0.45, 0, 0.17, 0.12, 6.9, 10, true);
      m.tube([V3(0, 6.75, 0), V3(armEnd * 0.5, 6.66, 0), V3(armEnd, 6.52, 0)], [0.12, 0.095, 0.07], 8, 1);
      m.tube([V3(0, 5.75, 0), V3(-0.9, 6.25, 0), V3(-1.9, 6.68, 0)], [0.045, 0.04, 0.04], 5, 1);
      m.setMatrix(null);
      col.addCircle(px, pz, 0.22, -1, 7, 'pole');

      const p = chunks.get('paint', px, pz);
      frame(p, px, CURB_H, pz, rot);
      const housing = (hx: number, hy: number, hz: number, plate: boolean) => {
        if (plate) {
          p.setColor(c3(0xd7a91c));
          p.box(hx, hy - 0.7, hz - 0.17, 0.66, 1.4, 0.035);
        }
        p.setColor(c3(0x15171a));
        p.box(hx, hy - 0.55, hz, 0.38, 1.1, 0.3);
        for (let k = 0; k < 3; k++) {
          const ly = hy + 0.33 - k * 0.36;
          // visor (open at the bottom)
          p.box(hx, ly + 0.13, hz + 0.24, 0.3, 0.03, 0.18, { bottom: true });
          p.box(hx - 0.145, ly - 0.14, hz + 0.24, 0.02, 0.27, 0.18);
          p.box(hx + 0.145, ly - 0.14, hz + 0.24, 0.02, 0.27, 0.18);
        }
      };
      const lensesFor = (hx: number, hy: number, hz: number) => {
        const out: THREE.Vector3[] = [];
        for (let k = 0; k < 3; k++) {
          const ly = hy + 0.33 - k * 0.36;
          // local -> world: x along right, z along -f
          const lx = hx,
            lz = hz + 0.155;
          out.push(new THREE.Vector3(px + rx * lx - fx * lz, CURB_H + ly, pz + rz * lx - fz * lz));
        }
        return out;
      };
      for (const hx of headX) {
        housing(hx, 5.55, 0, true);
        p.setColor(c3(0x55595e));
        p.box(hx, 6.1, 0, 0.06, 0.45, 0.06);
        heads.push({ inter: I, axis: a.axis, lenses: lensesFor(hx, 5.55, 0), rot });
      }
      // secondary head on the pole
      housing(0, 3.35, 0.36, false);
      p.setColor(c3(0x55595e));
      p.box(0, 2.95, 0.12, 0.08, 0.08, 0.26);
      heads.push({ inter: I, axis: a.axis, lenses: lensesFor(0, 3.35, 0.36), rot });
      p.setMatrix(null);
    }
  }
  return heads;
}

/** Surface parking lots plus the curbside stalls of roads with parking. */
export function buildParking(
  plan: CityPlan,
  chunks: ChunkSet,
  lots: { x: number; z: number; w: number; d: number; rot: number }[],
): ParkingStall[] {
  const stalls: ParkingStall[] = [];
  const rng = new RNG(9191);
  const y = CURB_H + 0.025;
  const white: [number, number, number] = [0.86, 0.86, 0.82];
  for (const L of lots) {
    const x0 = L.x - L.w / 2,
      x1 = L.x + L.w / 2,
      z0 = L.z - L.d / 2,
      z1 = L.z + L.d / 2;
    const a = chunks.get('asphalt', L.x, L.z);
    a.setColor([0.92, 0.92, 0.92]);
    a.hrect(x0, z0, x1, z1, y);
    const MW = 17;
    const n = Math.floor((L.w - 2) / MW);
    if (n < 1) continue;
    const start = x0 + 1 + (L.w - 2 - n * MW) / 2;
    const mk = chunks.get('markings', L.x, L.z);
    mk.setColor(white);
    const line = (ax: number, az: number, bx: number, bz: number, w: number) => {
      const dx = bx - ax,
        dz = bz - az;
      const l = Math.hypot(dx, dz);
      const nx = (-dz / l) * (w / 2),
        nz = (dx / l) * (w / 2);
      const yy = y + 0.006;
      mk.quad(
        [
          [ax - nx, yy, az - nz],
          [ax + nx, yy, az + nz],
          [bx + nx, yy, bz + nz],
          [bx - nx, yy, bz - nz],
        ],
        [0, 1, 0],
        [
          [0, 0],
          [w, 0],
          [w, l],
          [0, l],
        ],
      );
    };
    for (let m = 0; m < n; m++) {
      const mx = start + m * MW;
      for (const [cx, nose] of [
        [mx + 2.6, -1],
        [mx + MW - 2.6, 1],
      ] as const) {
        const sx0 = cx - 2.5,
          sx1 = cx + 2.5;
        for (let z = z0 + 3; z + 2.7 < z1 - 3; z += 2.7) {
          line(sx0, z, sx1, z, 0.1);
          const zc = z + 1.35;
          if (rng.chance(0.62)) {
            const fwd = rng.chance(0.8);
            // nose towards the module edge (away from the aisle)
            const h = (nose < 0) === fwd ? -Math.PI / 2 : Math.PI / 2;
            stalls.push({ x: cx + rng.range(-0.15, 0.15), z: zc + rng.range(-0.1, 0.1), heading: h + rng.range(-0.04, 0.04) });
          }
        }
      }
    }
  }
  // curbside parallel parking
  for (const r of plan.roads) {
    if (!r.parking) continue;
    const crossings = plan.intersections
      .filter((i) => (r.dir === 'ns' ? i.ns === r : i.ew === r))
      .map((i) => ({ at: r.dir === 'ns' ? i.z : i.x, w: r.dir === 'ns' ? i.ew.width : i.ns.width }))
      .sort((p, q) => p.at - q.at);
    const half = r.width / 2;
    for (let k = 0; k < crossings.length - 1; k++) {
      const s0 = crossings[k].at + crossings[k].w / 2 + 4.2,
        s1 = crossings[k + 1].at - crossings[k + 1].w / 2 - 4.2;
      for (let s = s0 + 3 + 3.1; s < s1 - 1 - 3.1; s += 6.2)
        for (const side of [-1, 1]) {
          if (!rng.chance(0.55)) continue;
          const across = side * (3.6 + (half - 0.4)) * 0.5;
          // right-hand traffic: east side (x>c) faces north, west faces south
          const heading = r.dir === 'ns' ? (side > 0 ? Math.PI : 0) : side > 0 ? Math.PI / 2 : -Math.PI / 2;
          const x = r.dir === 'ns' ? r.c + across : s,
            z = r.dir === 'ns' ? s : r.c + across;
          stalls.push({ x, z, heading: heading + rng.range(-0.02, 0.02) });
        }
    }
  }
  return stalls;
}
