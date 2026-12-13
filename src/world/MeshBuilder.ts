import * as THREE from 'three';

// Geometry accumulator used by all procedural modelling code. UVs are in
// metres unless stated otherwise, so tiling PBR materials line up everywhere.

type Vec3 = [number, number, number];
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();

export class MeshBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  extra: Record<string, { size: number; data: number[] }> = {};
  /** Current vertex colour (linear). */
  color: Vec3 = [1, 1, 1];
  /** Current values for extra attributes. */
  attr: Record<string, number[]> = {};
  /** Optional transform applied to emitted vertices. */
  matrix: THREE.Matrix4 | null = null;
  private normalMatrix = new THREE.Matrix3();

  constructor(extra: Record<string, number> = {}) {
    for (const [k, size] of Object.entries(extra)) {
      this.extra[k] = { size, data: [] };
      this.attr[k] = new Array(size).fill(0);
    }
  }

  get vertexCount() {
    return this.pos.length / 3;
  }

  setColor(c: THREE.Color | Vec3) {
    if (Array.isArray(c)) this.color = [c[0], c[1], c[2]];
    else this.color = [c.r, c.g, c.b];
    return this;
  }

  setMatrix(m: THREE.Matrix4 | null) {
    this.matrix = m;
    if (m) this.normalMatrix.getNormalMatrix(m);
    return this;
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number) {
    if (this.matrix) {
      _v.set(x, y, z).applyMatrix4(this.matrix);
      _n.set(nx, ny, nz).applyMatrix3(this.normalMatrix).normalize();
      x = _v.x;
      y = _v.y;
      z = _v.z;
      nx = _n.x;
      ny = _n.y;
      nz = _n.z;
    }
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(this.color[0], this.color[1], this.color[2]);
    for (const k in this.extra) {
      const e = this.extra[k];
      const a = this.attr[k];
      for (let i = 0; i < e.size; i++) e.data.push(a[i]);
    }
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number) {
    this.idx.push(a, b, c);
  }

  /** Quad from four corners (counter-clockwise when viewed from the front). */
  quad(p: Vec3[], n: Vec3 | null, uvs: [number, number][]) {
    let nn = n;
    if (!nn) {
      const e1 = new THREE.Vector3(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]);
      const e2 = new THREE.Vector3(p[3][0] - p[0][0], p[3][1] - p[0][1], p[3][2] - p[0][2]);
      const c = e1.cross(e2).normalize();
      nn = [c.x, c.y, c.z];
    }
    const i0 = this.vertex(p[0][0], p[0][1], p[0][2], nn[0], nn[1], nn[2], uvs[0][0], uvs[0][1]);
    const i1 = this.vertex(p[1][0], p[1][1], p[1][2], nn[0], nn[1], nn[2], uvs[1][0], uvs[1][1]);
    const i2 = this.vertex(p[2][0], p[2][1], p[2][2], nn[0], nn[1], nn[2], uvs[2][0], uvs[2][1]);
    const i3 = this.vertex(p[3][0], p[3][1], p[3][2], nn[0], nn[1], nn[2], uvs[3][0], uvs[3][1]);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }

  /**
   * Vertical wall from (x0,z0) to (x1,z1). The outward normal is (dz, 0, -dx):
   * for a polygon wound clockwise on a north-up map the walls face outward.
   * u runs from p0 to p1 (metres, offset u0), v is height above y0 plus v0.
   * Tangent along +u is cross(N, up).
   */
  wall(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, u0 = 0, v0 = 0) {
    const dx = x1 - x0,
      dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return 0;
    const nx = dz / len,
      nz = -dx / len;
    const h = y1 - y0;
    this.quad(
      [
        [x0, y0, z0],
        [x0, y1, z0],
        [x1, y1, z1],
        [x1, y0, z1],
      ],
      [nx, 0, nz],
      [
        [u0, v0],
        [u0, v0 + h],
        [u0 + len, v0 + h],
        [u0 + len, v0],
      ],
    );
    return len;
  }

  /** Horizontal rectangle (top face if up=true). */
  hrect(x0: number, z0: number, x1: number, z1: number, y: number, up = true) {
    if (up)
      this.quad(
        [
          [x0, y, z1],
          [x1, y, z1],
          [x1, y, z0],
          [x0, y, z0],
        ],
        [0, 1, 0],
        [
          [x0, -z1],
          [x1, -z1],
          [x1, -z0],
          [x0, -z0],
        ],
      );
    else
      this.quad(
        [
          [x0, y, z0],
          [x1, y, z0],
          [x1, y, z1],
          [x0, y, z1],
        ],
        [0, -1, 0],
        [
          [x0, z0],
          [x1, z0],
          [x1, z1],
          [x0, z1],
        ],
      );
  }

  /** Axis-aligned box (in local space, transformed by matrix if set). */
  box(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, opts: { top?: boolean; bottom?: boolean; sides?: boolean } = {}) {
    const x0 = cx - sx / 2,
      x1 = cx + sx / 2,
      z0 = cz - sz / 2,
      z1 = cz + sz / 2,
      y1 = y0 + sy;
    if (opts.sides !== false) {
      this.wall(x0, z0, x1, z0, y0, y1); // north face (-z)
      this.wall(x1, z0, x1, z1, y0, y1); // east face
      this.wall(x1, z1, x0, z1, y0, y1); // south face
      this.wall(x0, z1, x0, z0, y0, y1); // west face
    }
    if (opts.top !== false) this.hrect(x0, z0, x1, z1, y1, true);
    if (opts.bottom) this.hrect(x0, z0, x1, z1, y0, false);
  }

  /** Extrude a closed 2D polygon (x,z, counter-clockwise seen from above with +Z down... auto) */
  prism(pts: [number, number][], y0: number, y1: number, opts: { top?: boolean; bottom?: boolean; uStart?: number } = {}) {
    // ensure orientation so that walls face outward
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i],
        b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    const p = area > 0 ? pts : [...pts].reverse();
    // With +Z pointing "down" on the map, positive shoelace area = clockwise on
    // screen; our wall() normal (dz,-dx) points outward for that winding.
    let u = opts.uStart ?? 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[i],
        b = p[(i + 1) % p.length];
      const l = this.wall(a[0], a[1], b[0], b[1], y0, y1, u, 0);
      u += l;
    }
    if (opts.top !== false) this.cap(p, y1, true);
    if (opts.bottom) this.cap(p, y0, false);
    return u;
  }

  /** Triangulated horizontal cap of a polygon. */
  cap(pts: [number, number][], y: number, up = true) {
    const v2 = pts.map((p) => new THREE.Vector2(p[0], p[1]));
    const tris = THREE.ShapeUtils.triangulateShape(v2, []);
    const base = this.vertexCount;
    for (const p of pts) this.vertex(p[0], y, p[1], 0, up ? 1 : -1, 0, p[0], -p[1]);
    for (const t of tris) {
      // make sure the triangle faces the right way
      const a = pts[t[0]],
        b = pts[t[1]],
        c = pts[t[2]];
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const faceUp = cr < 0; // +Z down => negative cross = counter-clockwise from above
      if (faceUp === up) this.idx.push(base + t[0], base + t[1], base + t[2]);
      else this.idx.push(base + t[0], base + t[2], base + t[1]);
    }
  }

  /** Cylinder / cone along Y. */
  cylinder(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg = 12, caps = true) {
    const base = this.vertexCount;
    const slope = (r0 - r1) / h;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const c = Math.cos(a),
        s = Math.sin(a);
      const n = new THREE.Vector3(c, slope, s).normalize();
      this.vertex(cx + c * r0, y0, cz + s * r0, n.x, n.y, n.z, (i / seg) * Math.PI * 2 * r0, 0);
      this.vertex(cx + c * r1, y0 + h, cz + s * r1, n.x, n.y, n.z, (i / seg) * Math.PI * 2 * r0, h);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      this.idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    if (caps && r1 > 0.001) {
      const c0 = this.vertex(cx, y0 + h, cz, 0, 1, 0, 0, 0);
      const ring: number[] = [];
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        ring.push(this.vertex(cx + Math.cos(a) * r1, y0 + h, cz + Math.sin(a) * r1, 0, 1, 0, Math.cos(a) * r1, Math.sin(a) * r1));
      }
      for (let i = 0; i < seg; i++) this.idx.push(c0, ring[i + 1], ring[i]);
    }
  }

  /** Sphere (for small props). */
  sphere(cx: number, cy: number, cz: number, r: number, wSeg = 10, hSeg = 7, sy = 1) {
    const base = this.vertexCount;
    for (let j = 0; j <= hSeg; j++) {
      const t = (j / hSeg) * Math.PI;
      for (let i = 0; i <= wSeg; i++) {
        const a = (i / wSeg) * Math.PI * 2;
        const nx = Math.sin(t) * Math.cos(a),
          ny = Math.cos(t),
          nz = Math.sin(t) * Math.sin(a);
        this.vertex(cx + nx * r, cy + ny * r * sy, cz + nz * r, nx, ny / sy, nz, (i / wSeg) * r * 6.28, (j / hSeg) * r * 3.14);
      }
    }
    for (let j = 0; j < hSeg; j++)
      for (let i = 0; i < wSeg; i++) {
        const a = base + j * (wSeg + 1) + i;
        const b = a + wSeg + 1;
        this.idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
  }

  /** Tube along a list of points with per-point radius. */
  tube(points: THREE.Vector3[], radii: number[], seg = 8, vScale = 1) {
    const base = this.vertexCount;
    let up = new THREE.Vector3(0, 0, 1);
    let len = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const t = new THREE.Vector3()
        .subVectors(points[Math.min(i + 1, points.length - 1)], points[Math.max(i - 1, 0)])
        .normalize();
      if (Math.abs(t.dot(up)) > 0.95) up = new THREE.Vector3(1, 0, 0);
      const b1 = new THREE.Vector3().crossVectors(t, up).normalize();
      const b2 = new THREE.Vector3().crossVectors(b1, t).normalize();
      if (i > 0) len += p.distanceTo(points[i - 1]);
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        const n = b1.clone().multiplyScalar(Math.cos(a)).add(b2.clone().multiplyScalar(Math.sin(a)));
        const r = radii[i];
        this.vertex(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r, n.x, n.y, n.z, k / seg, len * vScale);
      }
    }
    for (let i = 0; i < points.length - 1; i++)
      for (let k = 0; k < seg; k++) {
        const a = base + i * (seg + 1) + k;
        const b = a + seg + 1;
        this.idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
  }

  merge(other: MeshBuilder) {
    const base = this.vertexCount;
    this.pos.push(...other.pos);
    this.nrm.push(...other.nrm);
    this.uv.push(...other.uv);
    this.col.push(...other.col);
    for (const k in this.extra) {
      const src = other.extra[k];
      if (src) this.extra[k].data.push(...src.data);
      else for (let i = 0; i < other.vertexCount * this.extra[k].size; i++) this.extra[k].data.push(0);
    }
    for (const i of other.idx) this.idx.push(i + base);
  }

  isEmpty() {
    return this.idx.length === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    for (const k in this.extra) g.setAttribute(k, new THREE.Float32BufferAttribute(this.extra[k].data, this.extra[k].size));
    const vc = this.vertexCount;
    g.setIndex(vc > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export const srgb = (hex: number) => new THREE.Color(hex);
