// 2.5D collision world: static oriented boxes and circles on the ground plane
// with vertical extents, stored in a uniform spatial hash. Used by the
// character controller, vehicle physics and AI raycasts.

export interface BoxCollider {
  kind: 'box';
  id: number;
  x: number;
  z: number;
  hx: number;
  hz: number;
  /** rotation around Y (radians) */
  rot: number;
  cos: number;
  sin: number;
  y0: number;
  y1: number;
  /** soft colliders can be knocked over by vehicles (props) */
  tag?: string;
  ref?: any;
}

export interface CircleCollider {
  kind: 'circle';
  id: number;
  x: number;
  z: number;
  r: number;
  y0: number;
  y1: number;
  tag?: string;
  ref?: any;
}

export type Collider = BoxCollider | CircleCollider;

export interface Contact {
  /** push-out normal (x,z) pointing away from the collider */
  nx: number;
  nz: number;
  depth: number;
  collider: Collider;
}

export class CollisionWorld {
  private cell = 16;
  private grid = new Map<number, Collider[]>();
  private nextId = 1;
  private stamp = 0;
  private marks = new Map<number, number>();
  readonly all: Collider[] = [];

  private key(ix: number, iz: number) {
    return (ix + 4096) * 8192 + (iz + 4096);
  }

  private insert(c: Collider, minX: number, minZ: number, maxX: number, maxZ: number) {
    const s = this.cell;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const k = this.key(ix, iz);
        let arr = this.grid.get(k);
        if (!arr) this.grid.set(k, (arr = []));
        arr.push(c);
      }
    this.all.push(c);
  }

  addBox(x: number, z: number, hx: number, hz: number, rot = 0, y0 = -1, y1 = 100, tag?: string, ref?: any): BoxCollider {
    const c: BoxCollider = { kind: 'box', id: this.nextId++, x, z, hx, hz, rot, cos: Math.cos(rot), sin: Math.sin(rot), y0, y1, tag, ref };
    const ex = Math.abs(c.cos) * hx + Math.abs(c.sin) * hz;
    const ez = Math.abs(c.sin) * hx + Math.abs(c.cos) * hz;
    this.insert(c, x - ex, z - ez, x + ex, z + ez);
    return c;
  }

  addCircle(x: number, z: number, r: number, y0 = -1, y1 = 100, tag?: string, ref?: any): CircleCollider {
    const c: CircleCollider = { kind: 'circle', id: this.nextId++, x, z, r, y0, y1, tag, ref };
    this.insert(c, x - r, z - r, x + r, z + r);
    return c;
  }

  remove(c: Collider) {
    for (const arr of this.grid.values()) {
      const i = arr.indexOf(c);
      if (i >= 0) arr.splice(i, 1);
    }
    const i = this.all.indexOf(c);
    if (i >= 0) this.all.splice(i, 1);
  }

  /** Colliders whose cells overlap the query rectangle (deduplicated). */
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: Collider[] = []): Collider[] {
    out.length = 0;
    const s = this.cell;
    this.stamp++;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const arr = this.grid.get(this.key(ix, iz));
        if (!arr) continue;
        for (const c of arr) {
          if (this.marks.get(c.id) === this.stamp) continue;
          this.marks.set(c.id, this.stamp);
          out.push(c);
        }
      }
    return out;
  }

  /** Circle (x,z,r) at height range [y0,y1] against the world. */
  circleContacts(x: number, z: number, r: number, y0: number, y1: number, out: Contact[] = []): Contact[] {
    out.length = 0;
    const cs = this.query(x - r, z - r, x + r, z + r, tmp);
    for (const c of cs) {
      if (y1 < c.y0 || y0 > c.y1) continue;
      if (c.kind === 'circle') {
        const dx = x - c.x,
          dz = z - c.z;
        const d = Math.hypot(dx, dz);
        const pen = r + c.r - d;
        if (pen > 0) out.push({ nx: d > 1e-5 ? dx / d : 1, nz: d > 1e-5 ? dz / d : 0, depth: pen, collider: c });
      } else {
        // point in box local space
        const dx = x - c.x,
          dz = z - c.z;
        const lx = dx * c.cos + dz * c.sin;
        const lz = -dx * c.sin + dz * c.cos;
        const qx = Math.max(-c.hx, Math.min(c.hx, lx));
        const qz = Math.max(-c.hz, Math.min(c.hz, lz));
        let ox = lx - qx,
          oz = lz - qz;
        let d = Math.hypot(ox, oz);
        let nlx: number, nlz: number, pen: number;
        if (d > 1e-6) {
          if (d >= r) continue;
          nlx = ox / d;
          nlz = oz / d;
          pen = r - d;
        } else {
          // centre inside the box: push out along the smallest axis
          const px = c.hx - Math.abs(lx),
            pz = c.hz - Math.abs(lz);
          if (px < pz) {
            nlx = Math.sign(lx) || 1;
            nlz = 0;
            pen = px + r;
          } else {
            nlx = 0;
            nlz = Math.sign(lz) || 1;
            pen = pz + r;
          }
        }
        // back to world
        const nx = nlx * c.cos - nlz * c.sin;
        const nz = nlx * c.sin + nlz * c.cos;
        out.push({ nx, nz, depth: pen, collider: c });
      }
    }
    return out;
  }

  /** Ray (2D) against colliders; returns distance to first hit or Infinity. */
  raycast(x: number, z: number, dx: number, dz: number, maxDist: number, y = 1, ignoreTag?: string): { t: number; c: Collider | null } {
    const ex = x + dx * maxDist,
      ez = z + dz * maxDist;
    const cs = this.query(Math.min(x, ex), Math.min(z, ez), Math.max(x, ex), Math.max(z, ez), tmp);
    let best = maxDist;
    let hit: Collider | null = null;
    for (const c of cs) {
      if (y < c.y0 || y > c.y1) continue;
      if (ignoreTag && c.tag === ignoreTag) continue;
      let t = Infinity;
      if (c.kind === 'circle') {
        const ox = x - c.x,
          oz = z - c.z;
        const b = ox * dx + oz * dz;
        const cc = ox * ox + oz * oz - c.r * c.r;
        const disc = b * b - cc;
        if (disc >= 0) {
          const s = -b - Math.sqrt(disc);
          if (s >= 0) t = s;
        }
      } else {
        const ox = x - c.x,
          oz = z - c.z;
        const lx = ox * c.cos + oz * c.sin;
        const lz = -ox * c.sin + oz * c.cos;
        const ldx = dx * c.cos + dz * c.sin;
        const ldz = -dx * c.sin + dz * c.cos;
        let tmin = -Infinity,
          tmax = Infinity;
        for (const [o, d, h] of [
          [lx, ldx, c.hx],
          [lz, ldz, c.hz],
        ]) {
          if (Math.abs(d) < 1e-8) {
            if (o < -h || o > h) {
              tmin = Infinity;
              break;
            }
          } else {
            let t1 = (-h - o) / d,
              t2 = (h - o) / d;
            if (t1 > t2) [t1, t2] = [t2, t1];
            tmin = Math.max(tmin, t1);
            tmax = Math.min(tmax, t2);
          }
        }
        if (tmin <= tmax && tmax >= 0) t = Math.max(tmin, 0);
      }
      if (t < best) {
        best = t;
        hit = c;
      }
    }
    return { t: hit ? best : Infinity, c: hit };
  }
}

const tmp: Collider[] = [];
