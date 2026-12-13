import * as THREE from 'three';
import { RNG, damp, dampAngle } from '../core/math';
import type { CityPlan, Intersection } from '../world/CityPlan';
import { AVENUES, CURB_H, GRID_X1, LAND, STREETS } from '../world/CityPlan';
import type { CollisionWorld, Contact } from '../world/Collision';
import { groundY } from '../world/Vegetation';
import { Character, type CharacterAssets } from './Characters';
import { signalState, type Obstacle } from './Traffic';
import type { Vehicle, VehicleSystem } from './Vehicles';

// Pedestrians: a walk graph over the sidewalks (block loops, crosswalks, the
// Ocean Drive promenade and the serpentine beach walk), a pooled crowd of
// skinned characters with distance LOD, signal-aware street crossing,
// flee reactions and knock-downs when hit by cars.

interface PLink {
  to: PNode;
  cross?: { inter: Intersection | null; axis: 'ns' | 'ew' };
}
interface PNode {
  id: number;
  x: number;
  z: number;
  links: PLink[];
}

export class WalkGraph {
  readonly nodes: PNode[] = [];
  private corner = new Map<string, PNode>();

  constructor(
    private plan: CityPlan,
    serpentine: [number, number][],
  ) {
    const grid = plan.blocks.filter((b) => b.col >= -1 && b.row >= 0 && b.row < 99);
    for (const b of grid) {
      const d = b.sidewalk * 0.55;
      const c = [
        this.node(b.x0 + d, b.z0 + d),
        this.node(b.x1 - d, b.z0 + d),
        this.node(b.x1 - d, b.z1 - d),
        this.node(b.x0 + d, b.z1 - d),
      ];
      for (let i = 0; i < 4; i++) this.link(c[i], c[(i + 1) % 4]);
      ['nw', 'ne', 'se', 'sw'].forEach((k, i) => this.corner.set(`${b.col},${b.row},${k}`, c[i]));
    }
    const get = (col: number, row: number, k: string) => this.corner.get(`${col},${row},${k}`);
    const interAt = (x: number, z: number) => {
      let best: Intersection | null = null,
        bd = 30;
      for (const I of plan.intersections) {
        const dd = Math.hypot(I.x - x, I.z - z);
        if (dd < bd) {
          bd = dd;
          best = I;
        }
      }
      return best;
    };
    // crosswalks between neighbouring blocks
    for (const b of grid) {
      const pairs: [string, number, number, string, 'ns' | 'ew'][] = [
        // across the avenue to the east (walking along x crosses a ns road)
        ['ne', b.col + 1, b.row, 'nw', 'ns'],
        ['se', b.col + 1, b.row, 'sw', 'ns'],
        // across the street to the south
        ['sw', b.col, b.row + 1, 'nw', 'ew'],
        ['se', b.col, b.row + 1, 'ne', 'ew'],
      ];
      for (const [k, c2, r2, k2, axis] of pairs) {
        const a = get(b.col, b.row, k),
          o = get(c2, r2, k2);
        if (!a || !o) continue;
        const I = interAt((a.x + o.x) / 2, (a.z + o.z) / 2);
        this.link(a, o, { inter: I, axis });
      }
    }
    // Ocean Drive park-side sidewalk, linked to the deco blocks
    const px = GRID_X1 + 7 + 2.4;
    const promenade: PNode[] = [];
    const zs: number[] = [LAND.z0 + 4];
    for (const s of STREETS) zs.push(s.z - 8.0, s.z + 8.0);
    zs.push(LAND.z1 - 4);
    zs.sort((a, b) => a - b);
    for (const z of zs) promenade.push(this.node(px, z));
    for (let i = 0; i < promenade.length - 1; i++) this.link(promenade[i], promenade[i + 1]);
    for (const b of grid.filter((g) => g.col === 3)) {
      for (const k of ['ne', 'se']) {
        const a = get(b.col, b.row, k)!;
        let best = promenade[0];
        for (const p of promenade) if (Math.abs(p.z - a.z) < Math.abs(best.z - a.z)) best = p;
        const I = interAt(AVENUES[AVENUES.length - 1].x, a.z);
        const q = this.node(px, a.z);
        this.link(q, best);
        this.link(a, q, { inter: I && Math.abs(I.z - a.z) < 12 ? I : null, axis: 'ns' });
      }
    }
    // serpentine beach walk
    const serp: PNode[] = [];
    for (let i = 0; i < serpentine.length; i += 4) serp.push(this.node(serpentine[i][0], serpentine[i][1]));
    for (let i = 0; i < serp.length - 1; i++) this.link(serp[i], serp[i + 1]);
    for (const p of promenade) {
      let best = serp[0];
      for (const s of serp) if (Math.abs(s.z - p.z) < Math.abs(best.z - p.z)) best = s;
      if (Math.abs(best.z - p.z) < 8) this.link(p, best);
    }
  }

  private node(x: number, z: number): PNode {
    const n: PNode = { id: this.nodes.length, x, z, links: [] };
    this.nodes.push(n);
    return n;
  }
  private link(a: PNode, b: PNode, cross?: PLink['cross']) {
    a.links.push({ to: b, cross });
    b.links.push({ to: a, cross });
  }

  nearest(x: number, z: number): PNode {
    let best = this.nodes[0],
      bd = Infinity;
    for (const n of this.nodes) {
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    return best;
  }
}

type PedState = 'walk' | 'wait' | 'idle' | 'flee' | 'down' | 'chat';

export class Ped {
  x = 0;
  z = 0;
  y = 0;
  yaw = 0;
  vx = 0;
  vz = 0;
  vy = 0;
  speed = 1.3;
  baseSpeed: number;
  state: PedState = 'walk';
  timer = 0;
  from!: PNode;
  link!: PLink;
  offset: number;
  fleeX = 0;
  fleeZ = 0;
  active = false;
  tilt = 0;
  spin = 0;
  animAcc = 0;
  fixed: { x: number; z: number; yaw: number } | null = null;
  constructor(
    readonly char: Character,
    rng: RNG,
  ) {
    this.baseSpeed = rng.range(1.1, 1.55);
    this.offset = rng.range(-0.7, 0.7);
  }
}

const contacts: Contact[] = [];

export class Pedestrians {
  readonly graph: WalkGraph;
  readonly peds: Ped[] = [];
  readonly group = new THREE.Group();
  private rng = new RNG(31337);
  private spawnTimer = 0;
  private frame = 0;
  /** called when a vehicle knocks someone down */
  onHit?: (p: Ped, v: Vehicle, speed: number) => void;
  /** cafés where idle locals hang out */
  private hangouts: { x: number; z: number; rot: number }[] = [];
  vehicles: VehicleSystem | null = null;
  traffic: { agents: { v: Vehicle; speed: number }[] } | null = null;

  constructor(
    private plan: CityPlan,
    private col: CollisionWorld,
    assets: CharacterAssets,
    count: number,
    serpentine: [number, number][],
    cafes: { x: number; z: number; rot: number }[],
  ) {
    this.graph = new WalkGraph(plan, serpentine);
    this.group.name = 'pedestrians';
    this.hangouts = cafes;
    for (let i = 0; i < count; i++) {
      const ch = new Character(assets, 'civilian', 100 + i * 17);
      ch.setVisible(false);
      this.group.add(ch.root);
      this.peds.push(new Ped(ch, this.rng));
    }
  }

  private place(p: Ped, node: PNode) {
    p.from = node;
    p.link = node.links[Math.floor(this.rng.next() * node.links.length)];
    const t = this.rng.next();
    p.x = node.x + (p.link.to.x - node.x) * t;
    p.z = node.z + (p.link.to.z - node.z) * t;
    if (p.link.cross) {
      // never spawn in the road
      p.x = node.x;
      p.z = node.z;
      p.link = node.links.find((l) => !l.cross) ?? p.link;
    }
    p.y = groundY(this.plan, p.x, p.z);
    p.state = 'walk';
    p.speed = p.baseSpeed;
    p.tilt = 0;
    p.fixed = null;
    p.active = true;
    p.char.root.rotation.set(0, 0, 0);
    p.char.setVisible(true);
  }

  /** Recycle pedestrians that are far away into spots near the focus. */
  populate(fx: number, fz: number, camera: THREE.Camera, initial = false) {
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _fr.setFromProjectionMatrix(_m);
    const nodes = this.graph.nodes;
    let cafesUsed = 0;
    for (const p of this.peds) {
      const d = Math.hypot(p.x - fx, p.z - fz);
      const visible = _fr.containsPoint(_v.set(p.x, p.y + 1, p.z));
      if (p.active && (d < 140 || (visible && d < 170))) {
        if (p.fixed) cafesUsed++;
        continue;
      }
      // respawn
      p.active = false;
      p.char.setVisible(false);
      // some locals linger at cafés
      if (cafesUsed < this.peds.length * 0.2 && this.rng.chance(0.4)) {
        const near = this.hangouts.filter((c) => {
          const dd = Math.hypot(c.x - fx, c.z - fz);
          return dd > (initial ? 8 : 45) && dd < 110 && (initial || !_fr.containsPoint(_v.set(c.x, 1, c.z)) || dd > 70);
        });
        if (near.length) {
          const c = near[Math.floor(this.rng.next() * near.length)];
          const a = this.rng.range(0, Math.PI * 2);
          const x = c.x + Math.cos(a) * 1.6,
            z = c.z + Math.sin(a) * 1.6;
          if (this.col.circleContacts(x, z, 0.3, CURB_H + 0.3, CURB_H + 1.6, contacts).length === 0) {
            p.x = x;
            p.z = z;
            p.y = groundY(this.plan, x, z);
            p.yaw = Math.atan2(c.x - x, c.z - z);
            p.fixed = { x, z, yaw: p.yaw };
            p.state = 'chat';
            p.timer = this.rng.range(2, 8);
            p.active = true;
            p.tilt = 0;
            p.char.root.rotation.set(0, 0, 0);
            p.char.setVisible(true);
            cafesUsed++;
            continue;
          }
        }
      }
      for (let tries = 0; tries < 30; tries++) {
        const n = nodes[Math.floor(this.rng.next() * nodes.length)];
        const dd = Math.hypot(n.x - fx, n.z - fz);
        if (dd > 125 || dd < (initial ? 6 : 40)) continue;
        if (!initial && dd < 90 && _fr.containsPoint(_v.set(n.x, 1, n.z))) continue;
        this.place(p, n);
        break;
      }
    }
  }

  /** A driver pulled from their car: reuse the nearest-to-useless ped. */
  ejectDriver(v: Vehicle) {
    let p = this.peds.find((q) => !q.active);
    if (!p) {
      let far = -1;
      for (const q of this.peds) {
        const d = Math.hypot(q.x - v.x, q.z - v.z);
        if (d > far) {
          far = d;
          p = q;
        }
      }
    }
    if (!p) return;
    const lx = Math.cos(v.heading),
      lz = -Math.sin(v.heading);
    p.x = v.x + lx * (v.spec.W / 2 + 0.5);
    p.z = v.z + lz * (v.spec.W / 2 + 0.5);
    p.y = groundY(this.plan, p.x, p.z);
    p.active = true;
    p.fixed = null;
    p.tilt = 0;
    p.char.root.rotation.set(0, 0, 0);
    p.char.setVisible(true);
    const n = this.graph.nearest(p.x, p.z);
    p.from = n;
    p.link = n.links[0];
    this.flee(p, v.x, v.z);
    p.timer = 7;
  }

  /** Make pedestrians near (x,z) run away from it. */
  scare(x: number, z: number, radius: number) {
    for (const p of this.peds) {
      if (!p.active || p.state === 'down') continue;
      if (Math.hypot(p.x - x, p.z - z) < radius) this.flee(p, x, z);
    }
  }

  private flee(p: Ped, x: number, z: number) {
    p.state = 'flee';
    p.fleeX = x;
    p.fleeZ = z;
    p.timer = this.rng.range(4, 8);
    p.fixed = null;
  }

  obstacles(out: Obstacle[]) {
    for (const p of this.peds) if (p.active && p.state !== 'down') out.push({ x: p.x, z: p.z, r: 0.35 });
    return out;
  }

  private crossingClear(p: Ped, link: PLink): boolean {
    const c = link.cross!;
    if (c.inter && c.inter.signal) {
      // the road being crossed must be held at red
      return signalState(c.inter, c.axis, this.time) === 2 && signalState(c.inter, c.axis, this.time + 4) === 2;
    }
    if (!this.vehicles) return true;
    const mx = (p.from.x + link.to.x) / 2,
      mz = (p.from.z + link.to.z) / 2;
    for (const v of this.vehicles.vehicles) {
      if (v.speed < 1) continue;
      const dx = mx - v.x,
        dz = mz - v.z;
      const d = Math.hypot(dx, dz);
      if (d < 30 && (dx * v.vx + dz * v.vz) / Math.max(d, 1e-3) > 0.3) return false;
    }
    return true;
  }

  time = 0;

  update(dt: number, camera: THREE.Camera, focus: { x: number; z: number }, player: { x: number; z: number; vehicle: Vehicle | null }) {
    this.time += dt;
    this.frame++;
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.7;
      this.populate(focus.x, focus.z, camera);
    }
    const cam = camera.position;
    const vs = this.vehicles?.vehicles ?? [];
    for (const p of this.peds) {
      if (!p.active) continue;
      this.think(p, dt, player);
      // knock-downs: moving cars hitting the pedestrian
      if (p.state !== 'down')
        for (const v of vs) {
          if (v.speed < 3.2) continue;
          const dx = p.x - v.x,
            dz = p.z - v.z;
          if (dx * dx + dz * dz > 12) continue;
          const fx = Math.sin(v.heading),
            fz = Math.cos(v.heading);
          const lz = dx * fx + dz * fz,
            lx = dx * fz - dz * fx;
          if (Math.abs(lz) < v.spec.L / 2 + 0.3 && Math.abs(lx) < v.spec.W / 2 + 0.3) {
            this.knock(p, v);
            break;
          }
        }
      // visuals + LOD
      const d = Math.hypot(p.x - cam.x, p.z - cam.z);
      const ch = p.char;
      ch.root.position.set(p.x, p.y, p.z);
      ch.root.rotation.y = p.yaw;
      if (p.state === 'down') {
        ch.root.rotation.x = p.tilt;
        ch.root.rotation.z = p.spin;
      } else if (ch.root.rotation.x !== 0) {
        ch.root.rotation.x = 0;
        ch.root.rotation.z = 0;
      }
      if (d > 135) {
        ch.setVisible(false);
        continue;
      }
      ch.setVisible(true);
      ch.setLod(d < 24 ? 0 : 1);
      ch.setShadow(d < 22);
      p.animAcc += dt;
      const every = d < 45 ? 1 : d < 90 ? 2 : 4;
      if (this.frame % every === p.char.root.id % every) {
        if (p.state !== 'down') ch.update(p.animAcc);
        p.animAcc = 0;
      }
    }
  }

  private knock(p: Ped, v: Vehicle) {
    const sp = v.speed;
    p.state = 'down';
    p.fixed = null;
    p.timer = this.rng.range(4, 7);
    p.vx = v.vx * 0.75 + (p.x - v.x) * 0.8;
    p.vz = v.vz * 0.75 + (p.z - v.z) * 0.8;
    p.vy = Math.min(7, 1.5 + sp * 0.25);
    p.spin = this.rng.range(-0.6, 0.6);
    p.char.locomotion(0);
    // the car loses a little speed
    v.setWorldVelocity(v.vx * 0.9, v.vz * 0.9);
    this.onHit?.(p, v, sp);
    this.scare(p.x, p.z, 18);
  }

  private think(p: Ped, dt: number, player: { x: number; z: number; vehicle: Vehicle | null }) {
    const ch = p.char;
    if (p.state === 'down') {
      // ballistic tumble, then lie still, then get up and run
      p.vy -= 18 * dt;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.y += p.vy * dt;
      const g = groundY(this.plan, p.x, p.z);
      if (p.y <= g) {
        p.y = g;
        p.vy = 0;
        p.vx *= Math.max(0, 1 - 6 * dt);
        p.vz *= Math.max(0, 1 - 6 * dt);
      }
      this.resolve(p);
      p.tilt = damp(p.tilt, -Math.PI / 2, 7, dt);
      p.timer -= dt;
      if (p.timer <= 0) {
        p.tilt = 0;
        p.spin = 0;
        p.y = groundY(this.plan, p.x, p.z);
        this.flee(p, p.x - p.vx, p.z - p.vz);
        this.reattach(p);
        p.state = 'flee';
      }
      return;
    }
    // threat: the player's car bearing down fast
    if (player.vehicle && p.state !== 'flee') {
      const v = player.vehicle;
      const dx = p.x - v.x,
        dz = p.z - v.z;
      const d = Math.hypot(dx, dz);
      if (d < 14 && v.speed > 7 && (dx * v.vx + dz * v.vz) / Math.max(d, 1e-3) > v.speed * 0.6) this.flee(p, v.x, v.z);
    }
    let tx = 0,
      tz = 0,
      want = 0;
    if (p.state === 'chat') {
      p.timer -= dt;
      if (p.timer <= 0) {
        p.timer = this.rng.range(3, 9);
        ch.play(this.rng.chance(0.5) ? 'agree' : this.rng.chance(0.5) ? 'headShake' : 'idle', 0.4);
      }
      if (p.fixed) p.yaw = dampAngle(p.yaw, p.fixed.yaw, 3, dt);
      return;
    }
    if (p.state === 'flee') {
      p.timer -= dt;
      const ax = p.x - p.fleeX,
        az = p.z - p.fleeZ;
      const al = Math.hypot(ax, az) || 1;
      tx = ax / al;
      tz = az / al;
      want = 5.2;
      if (p.timer <= 0) {
        p.state = 'walk';
        this.reattach(p);
      }
    } else if (p.state === 'wait' || p.state === 'idle') {
      p.timer -= dt;
      if (p.state === 'wait' && p.link.cross && this.crossingClear(p, p.link)) p.state = 'walk';
      else if (p.state === 'idle' && p.timer <= 0) p.state = 'walk';
      else if (p.state === 'wait' && p.timer <= -25) this.pickNext(p, true);
    } else {
      // walk along the current link
      const to = p.link.to;
      const lx = to.x - p.from.x,
        lz = to.z - p.from.z;
      const ll = Math.hypot(lx, lz) || 1;
      const nx = -lz / ll,
        nz = lx / ll;
      const gx = to.x + nx * p.offset,
        gz = to.z + nz * p.offset;
      const ex = gx - p.x,
        ez = gz - p.z;
      const el = Math.hypot(ex, ez);
      if (el < 0.6) {
        this.pickNext(p, false);
      } else {
        tx = ex / el;
        tz = ez / el;
        want = p.link.cross ? p.baseSpeed * 1.25 : p.baseSpeed;
      }
    }
    // separation from other peds and the player
    if (want > 0) {
      const sep = this.separation(p, player);
      tx += sep[0];
      tz += sep[1];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
    }
    p.speed = damp(p.speed, want, 6, dt);
    p.vx = tx * p.speed;
    p.vz = tz * p.speed;
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    this.resolve(p);
    p.y = damp(p.y, groundY(this.plan, p.x, p.z), 14, dt);
    if (p.speed > 0.2) p.yaw = dampAngle(p.yaw, Math.atan2(p.vx, p.vz), 8, dt);
    ch.locomotion(p.speed);
  }

  private separation(p: Ped, player: { x: number; z: number; vehicle: Vehicle | null }): [number, number] {
    let sx = 0,
      sz = 0;
    for (const o of this.peds) {
      if (o === p || !o.active) continue;
      const dx = p.x - o.x,
        dz = p.z - o.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 1.6 || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      sx += (dx / d) * (1.3 - d);
      sz += (dz / d) * (1.3 - d);
    }
    if (!player.vehicle) {
      const dx = p.x - player.x,
        dz = p.z - player.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.6 && d > 1e-3) {
        sx += (dx / d) * (1.8 - d) * 1.5;
        sz += (dz / d) * (1.8 - d) * 1.5;
      }
    }
    return [sx, sz];
  }

  private resolve(p: Ped) {
    const cs = this.col.circleContacts(p.x, p.z, 0.3, p.y + 0.3, p.y + 1.6, contacts);
    for (const c of cs) {
      p.x += c.nx * c.depth;
      p.z += c.nz * c.depth;
    }
    if (this.vehicles) {
      for (const c of this.vehicles.characterContacts(p.x, p.z, 0.3)) {
        p.x += c.nx * c.depth;
        p.z += c.nz * c.depth;
      }
    }
  }

  private pickNext(p: Ped, forceSide: boolean) {
    const node = p.link.to;
    const back = p.from;
    p.from = node;
    let opts = node.links.filter((l) => l.to !== back);
    if (forceSide) opts = opts.filter((l) => !l.cross);
    if (!opts.length) opts = node.links;
    // prefer staying on the sidewalk; cross sometimes
    const side = opts.filter((l) => !l.cross);
    const cross = opts.filter((l) => l.cross);
    let next: PLink;
    if (cross.length && (this.rng.chance(0.35) || !side.length)) next = cross[Math.floor(this.rng.next() * cross.length)];
    else next = side.length ? side[Math.floor(this.rng.next() * side.length)] : opts[0];
    p.link = next;
    if (next.cross && !this.crossingClear(p, next)) {
      p.state = 'wait';
      p.timer = 0;
      p.speed = 0;
    } else if (!next.cross && this.rng.chance(0.06)) {
      p.state = 'idle';
      p.timer = this.rng.range(2, 6);
    }
  }

  private reattach(p: Ped) {
    const n = this.graph.nearest(p.x, p.z);
    p.from = n;
    p.link = n.links.find((l) => !l.cross) ?? n.links[0];
    // walk to the nearest node first
    p.from = { id: -1, x: p.x, z: p.z, links: [] };
    p.link = { to: n };
  }
}

const _m = new THREE.Matrix4();
const _fr = new THREE.Frustum();
const _v = new THREE.Vector3();
