import * as THREE from 'three';
import { CityPlan, CURB_H, LAND, GRID_X1, SEA_LEVEL, type Block, type Road } from './CityPlan';
import { ChunkSet } from './Chunks';
import { MeshBuilder } from './MeshBuilder';

// Streets, curbs, sidewalks, lots, lane markings and seawalls.

export type P2 = [number, number];

/** Rounded rectangle outline, clockwise on a north-up map (positive shoelace). */
export function roundedRect(x0: number, z0: number, x1: number, z1: number, r: number, seg = 6): P2[] {
  r = Math.max(0.001, Math.min(r, (x1 - x0) / 2 - 0.01, (z1 - z0) / 2 - 0.01));
  const pts: P2[] = [];
  const corner = (cx: number, cz: number, a0: number) => {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  };
  // angles measured with +Z = +sin; going clockwise on map (north-up) means
  // increasing angle in (x,z) space.
  corner(x0 + r, z0 + r, Math.PI); // top-left
  corner(x1 - r, z0 + r, -Math.PI / 2); // top-right
  corner(x1 - r, z1 - r, 0); // bottom-right
  corner(x0 + r, z1 - r, Math.PI / 2); // bottom-left
  return pts;
}

/** Quad strip between two closed outlines with equal vertex counts (planar, facing up). */
function ringStrip(b: MeshBuilder, outer: P2[], inner: P2[], y: number) {
  const n = outer.length;
  const base = b.vertexCount;
  for (let i = 0; i < n; i++) {
    b.vertex(outer[i][0], y, outer[i][1], 0, 1, 0, outer[i][0], -outer[i][1]);
    b.vertex(inner[i][0], y, inner[i][1], 0, 1, 0, inner[i][0], -inner[i][1]);
  }
  for (let i = 0; i < n; i++) {
    const a = base + i * 2,
      c = base + ((i + 1) % n) * 2;
    // outer[i], inner[i], outer[i+1], inner[i+1] -- orientation: clockwise outline
    b.idx.push(a, a + 1, c, a + 1, c + 1, c);
  }
}

const WHITE: [number, number, number] = [0.8, 0.8, 0.78];
const YELLOW: [number, number, number] = [0.85, 0.55, 0.06];

export class GroundBuilder {
  constructor(
    private plan: CityPlan,
    private chunks: ChunkSet,
  ) {}

  build() {
    this.asphalt();
    for (const b of this.plan.blocks) this.block(b);
    this.parkStrip();
    this.markings();
    this.seawalls();
  }

  private asphalt() {
    const step = 60;
    for (let x = LAND.x0; x < GRID_X1 + 7; x += step)
      for (let z = LAND.z0; z < LAND.z1; z += step) {
        const x1 = Math.min(x + step, GRID_X1 + 7);
        const z1 = Math.min(z + step, LAND.z1);
        this.chunks.get('asphalt', (x + x1) / 2, (z + z1) / 2).hrect(x, z, x1, z1, 0);
      }
  }

  private block(bl: Block) {
    const cx = (bl.x0 + bl.x1) / 2,
      cz = (bl.z0 + bl.z1) / 2;
    const isEdge = bl.zone === 'waterfront' || bl.zone === 'south' || (bl.zone === 'plaza' && bl.col < 0);
    const r = isEdge ? 0.5 : 5;
    const seg = 6;
    const outer = roundedRect(bl.x0, bl.z0, bl.x1, bl.z1, r, seg);
    const curbW = 0.3;
    const curbIn = roundedRect(bl.x0 + curbW, bl.z0 + curbW, bl.x1 - curbW, bl.z1 - curbW, r - curbW, seg);
    const sw = bl.sidewalk;
    const inner = roundedRect(bl.x0 + sw, bl.z0 + sw, bl.x1 - sw, bl.z1 - sw, Math.max(0.5, r - sw), seg);

    // curb face + top band
    const curb = this.chunks.get('curb', cx, cz);
    curb.setColor([0.78, 0.77, 0.74]);
    let u = 0;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i],
        b = outer[(i + 1) % outer.length];
      u += curb.wall(a[0], a[1], b[0], b[1], -0.02, CURB_H, u, 0);
    }
    ringStrip(curb, outer, curbIn, CURB_H);

    const swMat = bl.zone === 'deco' || bl.zone === 'plaza' ? 'pavers' : 'sidewalk';
    ringStrip(this.chunks.get(swMat, cx, cz), curbIn, inner, CURB_H);

    const lotMat =
      bl.zone === 'houses' || bl.zone === 'park' || bl.zone === 'residential' || bl.zone === 'waterfront' || bl.zone === 'south'
        ? 'grass'
        : bl.zone === 'plaza'
          ? 'pavers'
          : 'sidewalk';
    this.chunks.get(lotMat, cx, cz).cap(inner, CURB_H + 0.005, true);
  }

  /** Lummus-park style strip between Ocean Dr and the beach. */
  private parkStrip() {
    const x0 = GRID_X1 + 7,
      x1 = 150;
    for (let z = LAND.z0; z < LAND.z1; z += 60) {
      const z1 = Math.min(z + 60, LAND.z1);
      const cz = (z + z1) / 2;
      const curb = this.chunks.get('curb', x0, cz);
      curb.setColor([0.78, 0.77, 0.74]);
      curb.wall(x0, z1, x0, z, -0.02, CURB_H);
      curb.hrect(x0, z, x0 + 0.3, z1, CURB_H);
      this.chunks.get('sidewalk', x0 + 2, cz).hrect(x0 + 0.3, z, x0 + 4.5, z1, CURB_H);
      this.chunks.get('grass', (x0 + x1) / 2, cz).hrect(x0 + 4.5, z, x1, z1, CURB_H);
    }
    // serpentine beach walk
    const path = this.chunks;
    const pts: P2[] = [];
    for (let z = LAND.z0 + 5; z <= LAND.z1 - 5; z += 3) pts.push([139 + Math.sin(z * 0.018) * 5.5 + Math.sin(z * 0.051) * 1.2, z]);
    const w = 2.2;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i],
        b = pts[i + 1];
      const dx = b[0] - a[0],
        dz = b[1] - a[1];
      const l = Math.hypot(dx, dz);
      const nx = -dz / l,
        nz = dx / l;
      const mb = path.get('pavers', a[0], a[1]);
      const y = CURB_H + 0.02;
      mb.quad(
        [
          [a[0] - nx * w, y, a[1] - nz * w],
          [a[0] + nx * w, y, a[1] + nz * w],
          [b[0] + nx * w, y, b[1] + nz * w],
          [b[0] - nx * w, y, b[1] - nz * w],
        ],
        [0, 1, 0],
        [
          [a[0] - nx * w, -(a[1] - nz * w)],
          [a[0] + nx * w, -(a[1] + nz * w)],
          [b[0] + nx * w, -(b[1] + nz * w)],
          [b[0] - nx * w, -(b[1] - nz * w)],
        ],
      );
    }
    this.serpentine = pts;
  }
  serpentine: P2[] = [];

  private line(x0: number, z0: number, x1: number, z1: number, width: number, color: [number, number, number]) {
    const dx = x1 - x0,
      dz = z1 - z0;
    const l = Math.hypot(dx, dz);
    if (l < 0.01) return;
    const nx = (-dz / l) * (width / 2),
      nz = (dx / l) * (width / 2);
    const b = this.chunks.get('markings', (x0 + x1) / 2, (z0 + z1) / 2);
    b.setColor(color);
    const y = 0.008;
    b.quad(
      [
        [x0 - nx, y, z0 - nz],
        [x0 + nx, y, z0 + nz],
        [x1 + nx, y, z1 + nz],
        [x1 - nx, y, z1 - nz],
      ],
      [0, 1, 0],
      [
        [0, 0],
        [width, 0],
        [width, l],
        [0, l],
      ],
    );
  }

  private dashed(x0: number, z0: number, x1: number, z1: number, width: number, color: [number, number, number], on = 3, off = 6) {
    const l = Math.hypot(x1 - x0, z1 - z0);
    const ux = (x1 - x0) / l,
      uz = (z1 - z0) / l;
    for (let s = 1; s + on < l; s += on + off) this.line(x0 + ux * s, z0 + uz * s, x0 + ux * (s + on), z0 + uz * (s + on), width, color);
  }

  /** Map from a road-local frame (along, across) to world x,z. */
  private toWorld(r: Road, along: number, across: number): P2 {
    return r.dir === 'ns' ? [r.c + across, along] : [along, r.c + across];
  }

  private markings() {
    const plan = this.plan;
    for (const r of plan.roads) {
      // positions of crossing roads along this road
      const crossings = plan.intersections
        .filter((i) => (r.dir === 'ns' ? i.ns === r : i.ew === r))
        .map((i) => ({ at: r.dir === 'ns' ? i.z : i.x, w: r.dir === 'ns' ? i.ew.width : i.ns.width }))
        .sort((a, b) => a.at - b.at);
      for (let k = 0; k < crossings.length - 1; k++) {
        const a = crossings[k],
          b = crossings[k + 1];
        const s0 = a.at + a.w / 2,
          s1 = b.at - b.w / 2;
        this.segmentMarkings(r, s0, s1);
      }
      for (const c of crossings) this.crosswalks(r, c.at, c.w, crossings);
    }
  }

  private segmentMarkings(r: Road, s0: number, s1: number) {
    const cw = 4.2; // keep clear of crosswalk zone
    const a = s0 + cw,
      b = s1 - cw;
    if (b <= a) return;
    const L = (along: number, across: number) => this.toWorld(r, along, across);
    const line = (across: number, w: number, col: [number, number, number]) => {
      const p = L(a, across),
        q = L(b, across);
      this.line(p[0], p[1], q[0], q[1], w, col);
    };
    const dash = (across: number) => {
      const p = L(a, across),
        q = L(b, across);
      this.dashed(p[0], p[1], q[0], q[1], 0.12, WHITE);
    };
    const half = r.width / 2;
    if (r.lanes === 1) {
      line(-0.13, 0.11, YELLOW);
      line(0.13, 0.11, YELLOW);
      const edge = r.parking ? 3.6 : half - 1.6;
      line(-edge, 0.12, WHITE);
      line(edge, 0.12, WHITE);
      if (r.parking) {
        // parking stall ticks
        for (let s = a + 3; s < b - 1; s += 6.2)
          for (const side of [-1, 1]) {
            const p = L(s, side * edge),
              q = L(s, side * (half - 0.4));
            this.line(p[0], p[1], q[0], q[1], 0.1, WHITE);
          }
      }
    } else {
      line(-0.16, 0.11, YELLOW);
      line(0.16, 0.11, YELLOW);
      dash(-3.95);
      dash(3.95);
      line(-7.7, 0.12, WHITE);
      line(7.7, 0.12, WHITE);
    }
  }

  private crosswalks(r: Road, at: number, crossW: number, all: { at: number }[]) {
    const half = r.width / 2;
    for (const side of [-1, 1]) {
      // only paint if the road continues on that side
      const exists = all.some((c) => (side < 0 ? c.at < at - 1 : c.at > at + 1)) ;
      if (!exists) continue;
      const edge = at + side * (crossW / 2);
      const near = edge + side * 0.8,
        far = edge + side * 3.8;
      // continental stripes running along the road
      for (let x = -half + 0.9; x < half - 0.6; x += 1.15) {
        const p = this.toWorld(r, near, x + 0.27),
          q = this.toWorld(r, far, x + 0.27);
        this.line(p[0], p[1], q[0], q[1], 0.55, WHITE);
      }
      // stop bar across the approach lanes (right-hand traffic)
      const sb = edge + side * 4.4;
      // vehicles approaching this intersection from `side` travel towards -side;
      // their lanes are on their right.
      const ns = r.dir === 'ns';
      // travelling direction along the road: -side. For ns roads moving -z (north) lanes are at +x.
      const dirSign = -side;
      const rightAcross = ns ? -dirSign : dirSign;
      const p = this.toWorld(r, sb, rightAcross > 0 ? 0.3 : -0.3),
        q = this.toWorld(r, sb, rightAcross > 0 ? half - 0.6 : -(half - 0.6));
      this.line(p[0], p[1], q[0], q[1], 0.45, WHITE);
    }
  }

  private seawalls() {
    const top = CURB_H,
      bot = SEA_LEVEL - 3;
    const edges: [number, number, number, number][] = [
      // clockwise outline of the land (excluding the beach side)
      [LAND.x0, LAND.z1, LAND.x0, LAND.z0], // west, facing west
      [LAND.x0, LAND.z0, 150, LAND.z0], // north, facing north
      [150, LAND.z1, LAND.x0, LAND.z1], // south, facing south
    ];
    for (const [x0, z0, x1, z1] of edges) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const n = Math.ceil(len / 60);
      for (let i = 0; i < n; i++) {
        const t0 = i / n,
          t1 = (i + 1) / n;
        const ax = x0 + (x1 - x0) * t0,
          az = z0 + (z1 - z0) * t0;
        const bx = x0 + (x1 - x0) * t1,
          bz = z0 + (z1 - z0) * t1;
        const b = this.chunks.get('curb', (ax + bx) / 2, (az + bz) / 2);
        b.setColor([0.62, 0.6, 0.56]);
        b.wall(ax, az, bx, bz, bot, top + 0.45, t0 * len, 0);
        // cap of the parapet
        const dx = (bx - ax) / len,
          dz = (bz - az) / len;
        const nx = dz,
          nz = -dx; // outward
        const y = top + 0.45;
        b.quad(
          [
            [ax, y, az],
            [ax - nx * 0.4, y, az - nz * 0.4],
            [bx - nx * 0.4, y, bz - nz * 0.4],
            [bx, y, bz],
          ],
          [0, 1, 0],
          [
            [0, 0],
            [0.4, 0],
            [0.4, len / n],
            [0, len / n],
          ],
        );
        b.wall(bx - nx * 0.4, bz - nz * 0.4, ax - nx * 0.4, az - nz * 0.4, top, y, 0, 0);
      }
    }
  }
}

export function groundMaterials(chunks: ChunkSet, mats: {
  asphalt: THREE.Material;
  sidewalk: THREE.Material;
  pavers: THREE.Material;
  grass: THREE.Material;
  concrete: THREE.Material;
  markings: THREE.Material;
}) {
  chunks.define('asphalt', { material: mats.asphalt, receiveShadow: true });
  chunks.define('sidewalk', { material: mats.sidewalk, receiveShadow: true });
  chunks.define('pavers', { material: mats.pavers, receiveShadow: true });
  chunks.define('grass', { material: mats.grass, receiveShadow: true });
  chunks.define('curb', { material: mats.concrete, receiveShadow: true, castShadow: false });
  chunks.define('markings', { material: mats.markings, receiveShadow: true, maxDist: 260 });
}
