import * as THREE from 'three';
import { RNG, clamp, damp, wrapAngle } from '../core/math';
import { G, patchMaterial } from '../render/Globals';
import type { CityPlan, Intersection, Road } from '../world/CityPlan';
import { laneOffsets, type ParkingStall, type SignalHead } from '../world/RoadFurniture';
import type { CarType } from './CarModels';
import type { Vehicle, VehicleSystem } from './Vehicles';

// Road network + traffic AI. Lanes run between stop bars; connectors are
// curves through intersections. AI cars are kinematic lane followers driven by
// the Intelligent Driver Model, obeying signals, yielding at unsignalled
// junctions and on left turns, and braking for anything in their path. When
// something hits them they are handed to the rigid-body simulation.

const HALF_PI = Math.PI / 2;
const hKey = (h: number) => ((Math.round(h / HALF_PI) % 4) + 4) % 4;

export interface Lane {
  id: number;
  road: Road;
  heading: number;
  idx: number;
  fx: number;
  fz: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  len: number;
  startI: Intersection;
  endI: Intersection;
  speed: number;
  out: Conn[];
}

export interface Conn {
  from: Lane;
  to: Lane;
  turn: 'S' | 'L' | 'R';
  pts: number[];
  cum: number[];
  len: number;
  vmax: number;
}

type Piece = { kind: 'lane'; lane: Lane } | { kind: 'conn'; conn: Conn };

export class RoadGraph {
  readonly lanes: Lane[] = [];
  readonly conns: Conn[] = [];

  constructor(readonly plan: CityPlan) {
    const starts = new Map<string, Lane[]>();
    let id = 0;
    for (const r of plan.roads) {
      const xs = plan.intersections.filter((i) => (r.dir === 'ns' ? i.ns === r : i.ew === r)).sort((a, b) => (r.dir === 'ns' ? a.z - b.z : a.x - b.x));
      const at = (I: Intersection) => (r.dir === 'ns' ? I.z : I.x);
      const cw = (I: Intersection) => (r.dir === 'ns' ? I.ew.width : I.ns.width);
      const offs = laneOffsets(r);
      for (let k = 0; k < xs.length - 1; k++) {
        for (const dir of [1, -1]) {
          const heading = r.dir === 'ns' ? (dir > 0 ? 0 : Math.PI) : dir > 0 ? HALF_PI : -HALF_PI;
          const rx = -Math.cos(heading),
            rz = Math.sin(heading);
          const sI = dir > 0 ? xs[k] : xs[k + 1],
            eI = dir > 0 ? xs[k + 1] : xs[k];
          const s0 = at(sI) + (dir * cw(sI)) / 2,
            s1 = at(eI) - dir * (cw(eI) / 2 + 4.4);
          offs.forEach((o, idx) => {
            const P = (s: number): [number, number] => (r.dir === 'ns' ? [r.c + rx * o, s] : [s, r.c + rz * o]);
            const [x0, z0] = P(s0),
              [x1, z1] = P(s1);
            const lane: Lane = {
              id: id++,
              road: r,
              heading,
              idx,
              fx: Math.round(Math.sin(heading)),
              fz: Math.round(Math.cos(heading)),
              x0,
              z0,
              x1,
              z1,
              len: Math.abs(s1 - s0),
              startI: sI,
              endI: eI,
              speed: r.speed,
              out: [],
            };
            this.lanes.push(lane);
            const key = `${sI.id}|${hKey(heading)}`;
            let arr = starts.get(key);
            if (!arr) starts.set(key, (arr = []));
            arr[idx] = lane;
          });
        }
      }
    }
    for (const L of this.lanes) {
      const k = hKey(L.heading);
      const S = starts.get(`${L.endI.id}|${k}`);
      const Lt = starts.get(`${L.endI.id}|${(k + 1) % 4}`);
      const Rt = starts.get(`${L.endI.id}|${(k + 3) % 4}`);
      const multi = L.road.lanes > 1;
      const last = L.road.lanes - 1;
      if (S) this.connect(L, S[Math.min(L.idx, S.length - 1)], 'S');
      if (Lt && (!multi || L.idx === 0)) this.connect(L, Lt[0], 'L');
      if (Rt && (!multi || L.idx === last)) this.connect(L, Rt[Rt.length - 1], 'R');
    }
  }

  private connect(from: Lane, to: Lane, turn: 'S' | 'L' | 'R') {
    const pts: number[] = [];
    if (turn === 'S') {
      pts.push(from.x1, from.z1, to.x0, to.z0);
    } else {
      const cx = Math.abs(from.fx) < 0.5 ? from.x1 : to.x0;
      const cz = Math.abs(from.fx) < 0.5 ? to.z0 : from.z1;
      const n = 12;
      for (let i = 0; i <= n; i++) {
        const t = i / n,
          u = 1 - t;
        pts.push(u * u * from.x1 + 2 * u * t * cx + t * t * to.x0, u * u * from.z1 + 2 * u * t * cz + t * t * to.z0);
      }
    }
    const cum = [0];
    for (let i = 2; i < pts.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
    let vmax = Math.min(from.speed, to.speed);
    for (let i = 2; i < pts.length - 2; i += 2) {
      const a0 = Math.atan2(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
      const a1 = Math.atan2(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
      const da = Math.abs(wrapAngle(a1 - a0));
      const ds = (cum[i / 2] - cum[i / 2 - 1] + cum[i / 2 + 1] - cum[i / 2]) / 2;
      if (da > 1e-3) vmax = Math.min(vmax, Math.sqrt(3.4 * (ds / da)));
    }
    const c: Conn = { from, to, turn, pts, cum, len: cum[cum.length - 1], vmax: Math.max(3.5, vmax) };
    from.out.push(c);
    this.conns.push(c);
  }

  /** Position and heading at distance s along a piece. */
  sample(p: Piece, s: number, out: { x: number; z: number; h: number }) {
    if (p.kind === 'lane') {
      const L = p.lane;
      const t = clamp(s / L.len, 0, 1);
      out.x = L.x0 + (L.x1 - L.x0) * t;
      out.z = L.z0 + (L.z1 - L.z0) * t;
      out.h = L.heading;
      return out;
    }
    const c = p.conn;
    const cum = c.cum;
    s = clamp(s, 0, c.len);
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const seg = cum[i] - cum[i - 1];
    const t = seg > 1e-6 ? (s - cum[i - 1]) / seg : 0;
    const ax = c.pts[(i - 1) * 2],
      az = c.pts[(i - 1) * 2 + 1],
      bx = c.pts[i * 2],
      bz = c.pts[i * 2 + 1];
    out.x = ax + (bx - ax) * t;
    out.z = az + (bz - az) * t;
    // heading blended between neighbouring segments for smooth yaw
    const h0 = Math.atan2(bx - ax, bz - az);
    let h1 = h0;
    if (t > 0.5 && i < cum.length - 1) h1 = Math.atan2(c.pts[i * 2 + 2] - bx, c.pts[i * 2 + 3] - bz);
    else if (t <= 0.5 && i > 1) h1 = Math.atan2(ax - c.pts[(i - 2) * 2], az - c.pts[(i - 2) * 2 + 1]);
    const w = t > 0.5 ? (t - 0.5) * 0.5 : (0.5 - t) * 0.5;
    out.h = h0 + wrapAngle(h1 - h0) * w;
    return out;
  }

  /** Closest lane to (x,z) whose heading roughly matches. */
  nearestLane(x: number, z: number, heading: number | null, maxDist = 4): { lane: Lane; s: number; d: number } | null {
    let best: { lane: Lane; s: number; d: number } | null = null;
    for (const L of this.lanes) {
      if (heading !== null && Math.abs(wrapAngle(L.heading - heading)) > 0.7) continue;
      const s = clamp((x - L.x0) * L.fx + (z - L.z0) * L.fz, 0, L.len);
      const px = L.x0 + L.fx * s,
        pz = L.z0 + L.fz * s;
      const d = Math.hypot(x - px, z - pz);
      if (d < maxDist && (!best || d < best.d)) best = { lane: L, s, d };
    }
    return best;
  }
}

// ---------------------------------------------------------------------------

const SIG_CYCLE = 36;
/** 0 green, 1 amber, 2 red for an axis at a signalised intersection. */
export function signalState(I: Intersection, axis: 'ns' | 'ew', time: number): 0 | 1 | 2 {
  const t = (((time + I.id * 7.37) % SIG_CYCLE) + SIG_CYCLE) % SIG_CYCLE;
  if (axis === 'ns') return t < 15 ? 0 : t < 18 ? 1 : 2;
  return t >= 19.5 && t < 31.5 ? 0 : t >= 31.5 && t < 34.5 ? 1 : 2;
}

export interface Obstacle {
  x: number;
  z: number;
  r: number;
  vx?: number;
  vz?: number;
}

export class Agent {
  piece: Piece;
  s: number;
  speed: number;
  accel = 0;
  next: Conn | null = null;
  committed = false;
  crashed = false;
  crashT = 0;
  waitT = 0;
  arriveT = -1;
  blockedBy: 'player' | 'other' | null = null;
  honkT = 0;
  readonly temper: number;
  constructor(
    readonly v: Vehicle,
    lane: Lane,
    s: number,
    speed: number,
    rng: RNG,
  ) {
    this.piece = { kind: 'lane', lane };
    this.s = s;
    this.speed = speed;
    this.temper = rng.range(0.86, 1.08);
  }
  get lane(): Lane {
    return this.piece.kind === 'lane' ? this.piece.lane : this.piece.conn.to;
  }
}

const PAINTS = [0xf2f2ef, 0xe9e9e6, 0x111214, 0x1b1d22, 0x9ea3a8, 0x6c7176, 0x2a3f63, 0x7a1d22, 0xc9c1ad, 0x43b0ad, 0xe57f6b, 0x3a5c49, 0xd8d2c4, 0x264f7a, 0xb03a2e, 0xf0c9b4];
const TYPE_W: [CarType, number][] = [
  ['sedan', 0.32],
  ['compact', 0.2],
  ['suv', 0.2],
  ['taxi', 0.12],
  ['sports', 0.11],
  ['police', 0.05],
];

export class Traffic {
  readonly graph: RoadGraph;
  readonly agents: Agent[] = [];
  private byVehicle = new Map<Vehicle, Agent>();
  private occ = new Map<number, Set<Agent>>();
  private rng = new RNG(777);
  time = 0;
  maxAgents: number;
  maxParked = 36;
  private spawnTimer = 0;
  private parked = new Map<ParkingStall, Vehicle>();
  private taken = new Set<ParkingStall>();
  /** Cars left in the world by the player or crashes (despawn when far away). */
  readonly loose = new Set<Vehicle>();
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  readonly bulbs: THREE.InstancedMesh;
  private bulbTimer = 0;
  private tmp = { x: 0, z: 0, h: 0 };
  onHonk?: (v: Vehicle) => void;
  playerVehicle: Vehicle | null = null;

  constructor(
    plan: CityPlan,
    private vs: VehicleSystem,
    private heads: SignalHead[],
    private stalls: ParkingStall[],
    maxAgents: number,
  ) {
    this.graph = new RoadGraph(plan);
    this.maxAgents = maxAgents;
    for (const I of plan.intersections) this.occ.set(I.id, new Set());
    // signal lenses
    const mat = patchMaterial(new THREE.MeshBasicMaterial({ color: 0xffffff }), { noShadows: true, key: 'bulb' });
    const geo = new THREE.CircleGeometry(0.125, 14);
    this.bulbs = new THREE.InstancedMesh(geo, mat, Math.max(1, heads.length * 3));
    this.bulbs.frustumCulled = false;
    const q = new THREE.Quaternion();
    const m = new THREE.Matrix4();
    let i = 0;
    for (const h of heads) {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), h.rot);
      for (const p of h.lenses) {
        m.compose(p, q, new THREE.Vector3(1, 1, 1));
        this.bulbs.setMatrixAt(i, m);
        this.bulbs.setColorAt(i, new THREE.Color(0, 0, 0));
        i++;
      }
    }
    this.bulbs.count = i;
    this.bulbs.name = 'signalLenses';
    vs.onWake = (v) => {
      const a = this.byVehicle.get(v);
      if (a) this.crash(a);
    };
  }

  agentOf(v: Vehicle) {
    return this.byVehicle.get(v) ?? null;
  }

  private pickType(): CarType {
    let r = this.rng.next();
    for (const [t, w] of TYPE_W) {
      if ((r -= w) <= 0) return t;
    }
    return 'sedan';
  }

  private paint(type: CarType, out: THREE.Color) {
    if (type === 'taxi') return out.setHex(0xf2b705);
    if (type === 'police') return out.setHex(0xf4f4f2);
    return out.setHex(this.rng.pick(PAINTS));
  }

  private crash(a: Agent) {
    if (a.crashed) return;
    a.crashed = true;
    a.crashT = 0;
    this.leaveIntersection(a);
    a.v.driver = null;
    a.v.brakeLight = 0;
  }

  private leaveIntersection(a: Agent) {
    if (a.piece.kind === 'conn') this.occ.get(a.piece.conn.from.endI.id)!.delete(a);
  }

  /** Remove an AI driver (player hijacks the car, or despawn). */
  release(v: Vehicle) {
    const a = this.byVehicle.get(v);
    if (a) {
      this.leaveIntersection(a);
      this.byVehicle.delete(v);
      this.agents.splice(this.agents.indexOf(a), 1);
      v.kinematic = false;
    }
    for (const [st, pv] of this.parked)
      if (pv === v) {
        this.parked.delete(st);
        this.taken.add(st);
      }
    this.loose.delete(v);
  }

  private despawn(a: Agent) {
    this.release(a.v);
    this.vs.remove(a.v);
  }

  private chooseNext(lane: Lane): Conn | null {
    const out = lane.out;
    if (!out.length) return null;
    let tot = 0;
    for (const c of out) tot += c.turn === 'S' ? 0.6 : 0.22;
    let r = this.rng.next() * tot;
    for (const c of out) {
      r -= c.turn === 'S' ? 0.6 : 0.22;
      if (r <= 0) return c;
    }
    return out[0];
  }

  spawnAgent(lane: Lane, s: number, speed: number, type?: CarType): Agent {
    const t = type ?? this.pickType();
    const col = this.paint(t, new THREE.Color());
    const p = this.graph.sample({ kind: 'lane', lane }, s, this.tmp);
    const v = this.vs.spawn(t, p.x, p.z, p.h, col);
    v.driver = 'ai';
    v.kinematic = true;
    v.u = speed;
    const a = new Agent(v, lane, s, speed, this.rng);
    a.next = this.chooseNext(lane);
    v.ai = a;
    this.agents.push(a);
    this.byVehicle.set(v, a);
    return a;
  }

  private clearAt(x: number, z: number, r: number) {
    for (const v of this.vs.vehicles) if (Math.hypot(v.x - x, v.z - z) < r) return false;
    return true;
  }

  private inView(x: number, z: number) {
    return this.frustum.containsPoint(_v.set(x, 1, z));
  }

  /** Keep a living traffic population around the focus point. */
  populate(fx: number, fz: number, camera: THREE.Camera, initial = false) {
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    // despawn far agents
    for (let i = this.agents.length - 1; i >= 0; i--) {
      const a = this.agents[i];
      const d = Math.hypot(a.v.x - fx, a.v.z - fz);
      if (d > 340 || (d > 170 && !this.inView(a.v.x, a.v.z)) || (a.crashed && d > 120 && !this.inView(a.v.x, a.v.z))) this.despawn(a);
    }
    for (const v of [...this.loose]) {
      const d = Math.hypot(v.x - fx, v.z - fz);
      if (v !== this.playerVehicle && d > 260 && !this.inView(v.x, v.z)) {
        this.loose.delete(v);
        this.vs.remove(v);
      }
    }
    // spawn agents
    let tries = initial ? 400 : 12;
    const lanes = this.graph.lanes;
    while (this.agents.filter((a) => !a.crashed).length < this.maxAgents && tries-- > 0) {
      const L = lanes[Math.floor(this.rng.next() * lanes.length)];
      const s = this.rng.range(4, Math.max(4.5, L.len - 8));
      const x = L.x0 + L.fx * s,
        z = L.z0 + L.fz * s;
      const d = Math.hypot(x - fx, z - fz);
      if (d > 230 || d < (initial ? 12 : 60)) continue;
      if (!initial && d < 160 && this.inView(x, z)) continue;
      if (!this.clearAt(x, z, 11)) continue;
      this.spawnAgent(L, s, L.speed * this.rng.range(0.5, 0.9));
    }
    // parked cars
    const near: [ParkingStall, number][] = [];
    for (const st of this.stalls) {
      if (this.taken.has(st)) continue;
      const d = Math.hypot(st.x - fx, st.z - fz);
      const pv = this.parked.get(st);
      if (pv) {
        if (d > 200 && !this.inView(st.x, st.z)) {
          this.parked.delete(st);
          this.vs.remove(pv);
        } else if (pv.driver !== null || Math.hypot(pv.x - st.x, pv.z - st.z) > 1.5) {
          // moved or stolen: no longer a parked car
          this.parked.delete(st);
          this.taken.add(st);
          if (pv.driver === null) this.loose.add(pv);
        }
      } else if (d < 150) near.push([st, d]);
    }
    near.sort((a, b) => a[1] - b[1]);
    for (const [st, d] of near) {
      if (this.parked.size >= this.maxParked) break;
      if (!initial && d > 40 && this.inView(st.x, st.z) && d < 120) continue;
      if (!initial && d < 40) continue;
      if (!this.clearAt(st.x, st.z, 3.5)) continue;
      const t: CarType = this.rng.chance(0.1) ? 'sports' : this.rng.chance(0.3) ? 'suv' : this.rng.chance(0.35) ? 'compact' : 'sedan';
      const v = this.vs.spawn(t, st.x, st.z, st.heading, this.paint(t, new THREE.Color()));
      v.driver = null;
      this.parked.set(st, v);
    }
  }

  private canEnter(a: Agent, dStop: number): boolean {
    const L = a.lane;
    const I = L.endI;
    const c = a.next;
    if (!c) return false;
    const axis: 'ns' | 'ew' = L.road.dir;
    if (I.signal) {
      const st = signalState(I, axis, this.time);
      if (st === 2) return false;
      if (st === 1) {
        const stopDist = (a.speed * a.speed) / (2 * 4.5);
        if (stopDist < dStop - 0.5) return false;
      }
    } else {
      // unsignalled: first come, first served against the cross axis
      if (a.speed > 6.5 && dStop > 3) return true; // re-evaluated as we slow down
      for (const o of this.occ.get(I.id)!) if (o.lane.road.dir !== axis && o.piece.kind === 'conn' && o.piece.conn.from.road.dir !== axis) return false;
      if (a.waitT < 10)
        for (const o of this.agents) {
          if (o === a || o.crashed || o.piece.kind !== 'lane' || o.piece.lane.endI !== I) continue;
          if (o.piece.lane.road.dir === axis) continue;
          if (o.arriveT >= 0 && (a.arriveT < 0 || o.arriveT < a.arriveT) && o.piece.lane.len - o.s < 4) return false;
        }
    }
    // box still occupied by cross traffic (clearing after the light changed)
    for (const o of this.occ.get(I.id)!) {
      if (o.piece.kind !== 'conn') continue;
      const oc = o.piece.conn;
      if (oc.from.road.dir !== axis && oc.turn !== 'R') return false;
    }
    if (c.turn === 'L' && a.waitT < 14) {
      // yield to oncoming traffic going straight or right
      const opp = wrapAngle(L.heading + Math.PI);
      for (const o of this.agents) {
        if (o === a || o.crashed) continue;
        if (Math.abs(wrapAngle(o.lane.heading - opp)) > 0.3 && !(o.piece.kind === 'conn' && Math.abs(wrapAngle(o.piece.conn.from.heading - opp)) < 0.3)) continue;
        if (o.piece.kind === 'conn') {
          if (o.piece.conn.from.endI === I && o.piece.conn.turn !== 'L') return false;
        } else if (o.piece.lane.endI === I && o.next && o.next.turn !== 'L') {
          const od = o.piece.lane.len - o.s;
          const oGo = !I.signal || signalState(I, axis, this.time) !== 2;
          if (oGo && od < 32 && (o.speed > 1.5 || od < 6)) return false;
        }
      }
    }
    return true;
  }

  private findLeader(a: Agent, obstacles: Obstacle[], look: number): { gap: number; vel: number; player: boolean } | null {
    const v = a.v;
    const fx = Math.sin(v.heading),
      fz = Math.cos(v.heading);
    const rx = -fz,
      rz = fx;
    const halfL = v.spec.L / 2;
    let best: { gap: number; vel: number; player: boolean } | null = null;
    for (const o of this.vs.vehicles) {
      if (o === v) continue;
      const dx = o.x - v.x,
        dz = o.z - v.z;
      const along = dx * fx + dz * fz;
      if (along <= 0 || along > look + 6) continue;
      const lat = Math.abs(dx * rx + dz * rz);
      const rel = Math.abs(Math.sin(o.heading - v.heading));
      const oHalfW = o.spec.W * 0.5 * (1 - rel) + o.spec.L * 0.5 * rel;
      if (lat > 0.95 + oHalfW) continue;
      const oHalfL = o.spec.L * 0.5 * (1 - rel) + o.spec.W * 0.5 * rel;
      const gap = along - halfL - oHalfL;
      if (!best || gap < best.gap) best = { gap, vel: o.vx * fx + o.vz * fz, player: o.driver === 'player' };
    }
    for (const o of obstacles) {
      const dx = o.x - v.x,
        dz = o.z - v.z;
      const along = dx * fx + dz * fz;
      if (along <= 0 || along > look) continue;
      const lat = Math.abs(dx * rx + dz * rz);
      if (lat > 1.05 + o.r) continue;
      const gap = along - halfL - o.r - 0.8;
      if (!best || gap < best.gap) best = { gap, vel: 0, player: true };
    }
    return best;
  }

  update(dt: number, obstacles: Obstacle[], camera: THREE.Camera, focus: { x: number; z: number }) {
    this.time += dt;
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 0.5;
      this.populate(focus.x, focus.z, camera);
    }
    for (const a of [...this.agents]) this.drive(a, dt, obstacles);
    this.bulbTimer -= dt;
    if (this.bulbTimer <= 0) {
      this.bulbTimer = 0.1;
      this.updateBulbs();
    }
  }

  private updateBulbs() {
    const night = G.uCityLights.value;
    const k = 1 + night * 0.6;
    let i = 0;
    for (const h of this.heads) {
      const st = signalState(h.inter, h.axis, this.time);
      for (let j = 0; j < 3; j++) {
        const on = (j === 0 && st === 2) || (j === 1 && st === 1) || (j === 2 && st === 0);
        if (j === 0) on ? _c.setRGB(7 * k, 0.35 * k, 0.12 * k) : _c.setRGB(0.09, 0.012, 0.01);
        else if (j === 1) on ? _c.setRGB(7 * k, 2.9 * k, 0.15 * k) : _c.setRGB(0.09, 0.05, 0.008);
        else on ? _c.setRGB(0.3 * k, 6 * k, 3.2 * k) : _c.setRGB(0.006, 0.06, 0.04);
        this.bulbs.setColorAt(i++, _c);
      }
    }
    if (this.bulbs.instanceColor) this.bulbs.instanceColor.needsUpdate = true;
  }

  private drive(a: Agent, dt: number, obstacles: Obstacle[]) {
    const v = a.v;
    if (a.crashed) {
      a.crashT += dt;
      if (a.crashT > 5 && v.speed < 0.3 && v.damage < 1.2) this.tryRecover(a);
      return;
    }
    const A = 1.9,
      B = 3.2,
      T = 1.15;
    let v0: number;
    let dStop = Infinity;
    if (a.piece.kind === 'lane') {
      v0 = a.piece.lane.speed * a.temper;
      dStop = a.piece.lane.len - a.s;
    } else v0 = a.piece.conn.vmax * a.temper;
    v0 = Math.max(v0, 1);
    const sp = a.speed;
    let acc = A * (1 - Math.pow(sp / v0, 4));
    // vehicle / obstacle ahead
    const look = Math.max(14, sp * 3 + 10);
    const lead = this.findLeader(a, obstacles, look);
    a.blockedBy = null;
    if (lead) {
      const dv = sp - lead.vel;
      const sStar = 2.2 + Math.max(0, sp * T + (sp * dv) / (2 * Math.sqrt(A * B)));
      const g = Math.max(lead.gap, 0.05);
      acc = Math.min(acc, A * (1 - Math.pow(sp / v0, 4) - Math.pow(sStar / g, 2)));
      if (lead.gap < 4 && sp < 0.5) a.blockedBy = lead.player ? 'player' : 'other';
    }
    // intersection ahead
    if (a.piece.kind === 'lane') {
      if (!a.next) a.next = this.chooseNext(a.piece.lane);
      const c = a.next;
      if (c && sp > c.vmax) {
        const allowed = Math.sqrt(c.vmax * c.vmax + 2 * 2.6 * Math.max(dStop, 0));
        if (sp > allowed) acc = Math.min(acc, -(sp * sp - c.vmax * c.vmax) / (2 * Math.max(dStop, 1)));
      }
      if (!a.committed && dStop < 40) {
        if (dStop < 3.5 && sp < 0.6 && a.arriveT < 0) a.arriveT = this.time;
        if (this.canEnter(a, dStop)) {
          if (dStop < 12 || (a.lane.endI.signal && dStop < 40)) a.committed = dStop < 12;
        } else {
          const g = Math.max(dStop - v.spec.L / 2 - 0.4, 0.02);
          const sStar = 0.4 + sp * T + (sp * sp) / (2 * Math.sqrt(A * B));
          acc = Math.min(acc, A * (1 - Math.pow(sp / v0, 4) - Math.pow(sStar / g, 2)));
          if (g < 0.3) acc = Math.min(acc, -sp / Math.max(dt, 1e-3));
        }
      }
      if (!a.lane.endI.signal && dStop < 18 && !a.committed) acc = Math.min(acc, (Math.pow(Math.max(5.5, dStop * 0.55), 2) - sp * sp) / (2 * Math.max(dStop, 1)));
    }
    acc = clamp(acc, -9, A);
    a.accel = acc;
    let ns = sp + acc * dt;
    if (ns < 0) ns = 0;
    a.speed = ns;
    if (ns < 0.3) a.waitT += dt;
    else {
      a.waitT = 0;
      a.arriveT = -1;
    }
    a.s += ns * dt;
    // advance pieces
    for (let guard = 0; guard < 3; guard++) {
      if (a.piece.kind === 'lane') {
        const L = a.piece.lane;
        if (a.s < L.len) break;
        const c = a.next;
        if (!c || !(a.committed || this.canEnter(a, 0))) {
          a.s = L.len;
          a.speed = 0;
          break;
        }
        a.s -= L.len;
        a.piece = { kind: 'conn', conn: c };
        this.occ.get(L.endI.id)!.add(a);
        a.committed = false;
        a.arriveT = -1;
      } else {
        const c = a.piece.conn;
        if (a.s < c.len) break;
        a.s -= c.len;
        this.occ.get(c.from.endI.id)!.delete(a);
        a.piece = { kind: 'lane', lane: c.to };
        a.next = this.chooseNext(c.to);
      }
    }
    // write vehicle state
    const p = this.graph.sample(a.piece, a.s, this.tmp);
    const dh = wrapAngle(p.h - v.heading);
    v.x = p.x;
    v.z = p.z;
    v.heading += dh;
    v.u = a.speed;
    v.v = 0;
    v.r = dt > 0 ? dh / dt : 0;
    v.steer = damp(v.steer, Math.atan((v.r * v.spec.wheelbase) / Math.max(a.speed, 0.5)), 10, dt);
    v.wheelSpin += (a.speed / v.spec.wheelR) * dt;
    v.brakeLight = acc < -0.9 || a.speed < 0.25 ? 1 : 0;
    v.bodyPitch = damp(v.bodyPitch, clamp(-acc * 0.006, -0.04, 0.04), 5, dt);
    // impatience
    if (a.blockedBy === 'player' && a.waitT > 2.5) {
      a.honkT -= dt;
      if (a.honkT <= 0) {
        a.honkT = 2 + this.rng.next() * 3;
        this.onHonk?.(v);
      }
    }
  }

  private tryRecover(a: Agent) {
    const v = a.v;
    const n = this.graph.nearestLane(v.x, v.z, v.heading, 2.2);
    if (!n || n.s > n.lane.len - 2) {
      if (a.crashT > 25) {
        // give up: it becomes an abandoned car
        this.release(v);
        this.loose.add(v);
      }
      return;
    }
    a.crashed = false;
    a.piece = { kind: 'lane', lane: n.lane };
    a.s = n.s;
    a.speed = 0;
    a.next = this.chooseNext(n.lane);
    a.committed = false;
    v.kinematic = true;
    v.driver = 'ai';
    v.u = v.v = v.r = 0;
  }
}

const _v = new THREE.Vector3();
const _c = new THREE.Color();
