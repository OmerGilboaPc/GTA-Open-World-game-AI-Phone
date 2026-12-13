import * as THREE from 'three';
import { MeshBuilder } from '../MeshBuilder';
import type { ChunkSet } from '../Chunks';
import type { CollisionWorld } from '../Collision';
import type { SignAtlas, SignEntry } from './Signs';
import { RNG } from '../../core/math';

// Building kit: local-frame helpers shared by all architectural archetypes.
// Local frame of a lot: origin at the front-centre on the ground, local -Z
// faces the street, +X runs along the street, the building extends to +Z.

export type P2 = [number, number];

export interface Facade {
  style: number;
  seed: number;
  floorH: number;
  bayW: number;
  winW: number;
  winH: number;
  groundH: number;
  topH: number;
  frame: number;
  glass: number;
  lit: number;
  blinds: number;
}

export interface Anchors {
  palms: { x: number; z: number; kind: number; h: number }[];
  cafes: { x: number; z: number; rot: number }[];
  pools: { x: number; z: number; w: number; d: number; rot: number; y?: number }[];
  docks: { x: number; z: number; rot: number; len: number }[];
  entrances: { x: number; z: number }[];
  acUnits: { x: number; y: number; z: number; rot: number }[];
  lights: { x: number; y: number; z: number; color: THREE.Color; r: number }[];
  hedges: { x: number; z: number; w: number; d: number; h: number; rot: number }[];
  trees: { x: number; z: number; s: number }[];
  loungers: { x: number; z: number; rot: number; y: number }[];
  /** pedestrian plazas: paving bands, fountain, planters (palms are separate anchors) */
  plazas: { x0: number; z0: number; x1: number; z1: number; fx: number; fz: number; planters: [number, number, number, number][] }[];
  /** park footpaths (straight segments) and paved circles; vegetation keeps clear of them */
  paths: { ax: number; az: number; bx: number; bz: number; w: number }[];
  circles: { x: number; z: number; r: number; fountain: boolean }[];
}

export function newAnchors(): Anchors {
  return { palms: [], cafes: [], pools: [], docks: [], entrances: [], acUnits: [], lights: [], hedges: [], trees: [], loungers: [], plazas: [], paths: [], circles: [] };
}

export interface Ctx {
  chunks: ChunkSet;
  col: CollisionWorld;
  signs: SignAtlas;
  rng: RNG;
  anchors: Anchors;
}

export const PASTELS = [
  0xf4b6c2, 0xb8e6d0, 0xcdb8e6, 0xb5d8eb, 0xf4e3a1, 0xf6c9a8, 0xf2efe8, 0x9fded8, 0xf29e8e, 0xa8e0c8, 0xf7d6e0, 0xe8f0f2,
];
export const ACCENTS = [0x2a9d8f, 0xe5577e, 0x3d6fb6, 0xf29b38, 0x58b368, 0xe9c46a, 0x7b5ea7, 0xffffff, 0x1d8fa8];
export const NEONS = [0xff3d9a, 0x3df2ff, 0xffd23d, 0xb05cff, 0x4dff8a, 0xff6a3d, 0xffffff];
export const WHITES = [0xf3f1ec, 0xe9e6df, 0xf6f3ea, 0xdedad2];

export const col = (hex: number) => new THREE.Color(hex);

/** A lot placed in the world; supplies the transform for local geometry. */
export class Lot {
  readonly m = new THREE.Matrix4();
  readonly theta: number;
  constructor(
    readonly ox: number,
    readonly oy: number,
    readonly oz: number,
    /** world facing direction (towards the street) */
    readonly fx: number,
    readonly fz: number,
    readonly W: number,
    readonly D: number,
  ) {
    this.theta = Math.atan2(-fx, -fz);
    this.m.makeRotationY(this.theta).setPosition(ox, oy, oz);
  }
  /** local (x, z) -> world (x, z) */
  toWorld(x: number, z: number): P2 {
    const c = Math.cos(this.theta),
      s = Math.sin(this.theta);
    return [this.ox + x * c + z * s, this.oz - x * s + z * c];
  }
  get center(): P2 {
    return this.toWorld(0, this.D / 2);
  }
  /** Builder for a material in this lot's chunk, with the lot transform applied. */
  b(ctx: Ctx, mat: string): MeshBuilder {
    const [cx, cz] = this.center;
    const b = ctx.chunks.get(mat, cx, cz);
    b.setMatrix(this.m);
    return b;
  }
  /** Register a collision box given in local coordinates. */
  collide(ctx: Ctx, x0: number, z0: number, x1: number, z1: number, y1 = 200, tag = 'building') {
    const [cx, cz] = this.toWorld((x0 + x1) / 2, (z0 + z1) / 2);
    return ctx.col.addBox(cx, cz, Math.abs(x1 - x0) / 2, Math.abs(z1 - z0) / 2, -this.theta, -1, this.oy + y1, tag);
  }
}

export function setFacade(b: MeshBuilder, f: Facade, color: THREE.Color) {
  b.setColor(color);
  b.attr.aFacadeA = [f.style, f.seed, f.floorH, f.bayW];
  b.attr.aFacadeB = [f.winW, f.winH, f.groundH, f.topH];
  b.attr.aFacadeC = [f.frame, f.glass, f.lit, f.blinds];
}

/** Rectangle with optional per-corner radius, clockwise on a north-up map. */
export function rectPoly(x0: number, z0: number, x1: number, z1: number, radii: [number, number, number, number] = [0, 0, 0, 0], seg = 7): P2[] {
  const pts: P2[] = [];
  const corners: [number, number, number, number][] = [
    [x0, z0, radii[0], Math.PI],
    [x1, z0, radii[1], -Math.PI / 2],
    [x1, z1, radii[2], 0],
    [x0, z1, radii[3], Math.PI / 2],
  ];
  const sx = [1, -1, -1, 1],
    sz = [1, 1, -1, -1];
  corners.forEach(([x, z, r, a0], i) => {
    if (r <= 0.01) {
      pts.push([x, z]);
      return;
    }
    const cx = x + sx[i] * r,
      cz = z + sz[i] * r;
    for (let k = 0; k <= seg; k++) {
      const a = a0 + (k / seg) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  });
  return pts;
}

/** Inset a convex-ish polygon by d (positive shrinks). */
export function insetPoly(pts: P2[], d: number): P2[] {
  const n = pts.length;
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n],
      c = pts[i],
      q = pts[(i + 1) % n];
    const e1 = norm2([c[0] - p[0], c[1] - p[1]]);
    const e2 = norm2([q[0] - c[0], q[1] - c[1]]);
    // outward normals (dz, -dx)
    const n1: P2 = [e1[1], -e1[0]],
      n2: P2 = [e2[1], -e2[0]];
    const nb = norm2([n1[0] + n2[0], n1[1] + n2[1]]);
    const cosh = Math.max(0.3, nb[0] * n1[0] + nb[1] * n1[1]);
    out.push([c[0] - (nb[0] * d) / cosh, c[1] - (nb[1] * d) / cosh]);
  }
  return out;
}

function norm2(v: P2): P2 {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
}

/**
 * Facade walls around a polygon. Straight sides restart u at 0 with a bay
 * width that fits an integer number of bays; arc segments continue u so
 * ribbon windows wrap smoothly around rounded corners. Vertex normals are
 * smoothed across shallow angles.
 */
export function facadeLoop(
  b: MeshBuilder,
  pts: P2[],
  y0: number,
  y1: number,
  vBase: number,
  facadeFor: (side: number, nx: number, nz: number) => { f: Facade; c: THREE.Color },
) {
  const n = pts.length;
  const edgeN: P2[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      q = pts[(i + 1) % n];
    const e = norm2([q[0] - a[0], q[1] - a[1]]);
    edgeN.push([e[1], -e[0]]);
  }
  let u = 0;
  let side = -1;
  let lastF: { f: Facade; c: THREE.Color } | null = null;
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      q = pts[(i + 1) % n];
    const len = Math.hypot(q[0] - a[0], q[1] - a[1]);
    if (len < 1e-3) continue;
    const isSide = len > 2.2;
    const en = edgeN[i];
    if (isSide || !lastF) {
      side++;
      const spec = facadeFor(side, en[0], en[1]);
      const f = { ...spec.f };
      if (isSide && f.style !== 3) f.bayW = len / Math.max(1, Math.round(len / f.bayW));
      lastF = { f, c: spec.c };
      if (isSide) u = 0;
    }
    setFacade(b, lastF.f, lastF.c);
    // smoothed normals at both ends
    const prevN = edgeN[(i - 1 + n) % n],
      nextN = edgeN[(i + 1) % n];
    const smooth = (o: P2): P2 => (en[0] * o[0] + en[1] * o[1] > 0.85 ? norm2([en[0] + o[0], en[1] + o[1]]) : en);
    const n0 = smooth(prevN),
      n1 = smooth(nextN);
    const h = y1 - y0;
    const base = b.vertexCount;
    b.vertex(a[0], y0, a[1], n0[0], 0, n0[1], u, vBase);
    b.vertex(a[0], y1, a[1], n0[0], 0, n0[1], u, vBase + h);
    b.vertex(q[0], y1, q[1], n1[0], 0, n1[1], u + len, vBase + h);
    b.vertex(q[0], y0, q[1], n1[0], 0, n1[1], u + len, vBase);
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    u += len;
  }
}

/** Plain (non-facade material) walls around a polygon. */
export function plainLoop(b: MeshBuilder, pts: P2[], y0: number, y1: number) {
  let u = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      q = pts[(i + 1) % pts.length];
    u += b.wall(a[0], a[1], q[0], q[1], y0, y1, u, y0);
  }
}

/** Thin slab following a polygon outline (ledges, eyebrows, balconies). */
export function slab(b: MeshBuilder, pts: P2[], y: number, thick: number) {
  plainLoop(b, pts, y, y + thick);
  b.cap(pts, y + thick, true);
  b.cap(pts, y, false);
}

/** Outward offset strip along an open polyline (eyebrow ledge around a facade). */
export function ledgeAlong(b: MeshBuilder, line: P2[], y: number, depth: number, thick: number) {
  // build a closed polygon: line + offset line reversed
  const out: P2[] = [];
  const n = line.length;
  const nrm: P2[] = [];
  for (let i = 0; i < n; i++) {
    const p = line[Math.max(i - 1, 0)],
      q = line[Math.min(i + 1, n - 1)];
    const e = norm2([q[0] - p[0], q[1] - p[1]]);
    nrm.push([e[1], -e[0]]);
  }
  for (let i = 0; i < n; i++) out.push([line[i][0] + nrm[i][0] * depth, line[i][1] + nrm[i][1] * depth]);
  const poly: P2[] = [...line.map((p) => [p[0], p[1]] as P2)].concat(out.reverse());
  // poly is wound: along line then back along the offset - orientation depends on line direction
  slab(b, ensureClockwise(poly), y, thick);
}

export function ensureClockwise(p: P2[]): P2[] {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const u = p[i],
      v = p[(i + 1) % p.length];
    a += u[0] * v[1] - v[0] * u[1];
  }
  return a > 0 ? p : [...p].reverse();
}

/** Neon tube (thin square tube) between two local points. */
export function neonTube(b: MeshBuilder, a: THREE.Vector3, c: THREE.Vector3, r = 0.045) {
  b.tube([a, c], [r, r], 4, 1);
}

/** A sign quad facing local -Z (towards the street) at depth z. */
export function signQuad(b: MeshBuilder, e: SignEntry, cx: number, cy: number, z: number, h: number, maxW = Infinity) {
  let w = h * e.aspect;
  if (w > maxW) {
    h *= maxW / w;
    w = maxW;
  }
  b.setColor([1, 1, 1]);
  b.quad(
    [
      [cx - w / 2, cy - h / 2, z],
      [cx - w / 2, cy + h / 2, z],
      [cx + w / 2, cy + h / 2, z],
      [cx + w / 2, cy - h / 2, z],
    ],
    [0, 0, -1],
    [
      [e.u1, e.v0],
      [e.u1, e.v1],
      [e.u0, e.v1],
      [e.u0, e.v0],
    ],
  );
  return w;
}

/** Vertical blade sign quad (double sided via material), perpendicular to the facade. */
export function bladeQuad(b: MeshBuilder, e: SignEntry, x: number, y0: number, z: number, h: number, flip = false) {
  const w = h * e.aspect;
  b.setColor([1, 1, 1]);
  if (flip) {
    b.quad(
      [
        [x, y0, z + w / 2],
        [x, y0, z - w / 2],
        [x, y0 + h, z - w / 2],
        [x, y0 + h, z + w / 2],
      ],
      [1, 0, 0],
      [
        [e.u0, e.v0],
        [e.u1, e.v0],
        [e.u1, e.v1],
        [e.u0, e.v1],
      ],
    );
    return;
  }
  b.quad(
    [
      [x, y0, z - w / 2],
      [x, y0, z + w / 2],
      [x, y0 + h, z + w / 2],
      [x, y0 + h, z - w / 2],
    ],
    [-1, 0, 0],
    [
      [e.u0, e.v0],
      [e.u1, e.v0],
      [e.u1, e.v1],
      [e.u0, e.v1],
    ],
  );
}
