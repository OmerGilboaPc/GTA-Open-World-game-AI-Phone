import * as THREE from 'three';
import { RNG, clamp, damp, dampAngle, wrapAngle } from '../core/math';
import type { CityPlan, Intersection } from '../world/CityPlan';
import type { CollisionWorld } from '../world/Collision';
import { groundY } from '../world/Vegetation';
import { Character, type CharacterAssets } from './Characters';
import type { Traffic } from './Traffic';
import type { Vehicle, VehicleSystem } from './Vehicles';

// Wanted level and police response. Crimes raise the heat; patrol cars and
// dispatched units chase the player through the street grid (routing over
// intersections, direct pursuit with line of sight), officers get out and
// chase on foot, and the player is busted when cornered. Losing the police
// long enough clears the stars.

export type Crime = 'pedestrian' | 'carjack' | 'copcar' | 'officer' | 'theft';

interface Unit {
  v: Vehicle;
  route: Intersection[];
  routeTimer: number;
  stuckT: number;
  reverseT: number;
  sawPlayer: number;
  officer: Officer | null;
  leaving: boolean;
}

interface Officer {
  char: Character;
  x: number;
  z: number;
  y: number;
  yaw: number;
  unit: Unit;
  active: boolean;
  speed: number;
}

export interface Target {
  x: number;
  z: number;
  vx: number;
  vz: number;
  vehicle: Vehicle | null;
  speed: number;
}

export class Police {
  level = 0;
  /** seconds since a unit last had eyes on the player */
  private unseen = 0;
  private crimeCooldown = 0;
  readonly units: Unit[] = [];
  readonly officers: Officer[] = [];
  private adj = new Map<Intersection, Intersection[]>();
  private rng = new RNG(911);
  private spawnTimer = 0;
  bustedT = 0;
  searching = false;
  /** last known position of the suspect */
  lastX = 0;
  lastZ = 0;
  private informed = 0;
  readonly group = new THREE.Group();
  onBusted?: () => void;
  onLevel?: (level: number) => void;

  constructor(
    private plan: CityPlan,
    private col: CollisionWorld,
    private vs: VehicleSystem,
    private traffic: Traffic,
    assets: CharacterAssets,
  ) {
    for (const r of plan.roads) {
      const xs = plan.intersections.filter((i) => (r.dir === 'ns' ? i.ns === r : i.ew === r)).sort((a, b) => (r.dir === 'ns' ? a.z - b.z : a.x - b.x));
      for (let i = 0; i < xs.length - 1; i++) {
        this.adjOf(xs[i]).push(xs[i + 1]);
        this.adjOf(xs[i + 1]).push(xs[i]);
      }
    }
    for (let i = 0; i < 4; i++) {
      const ch = new Character(assets, 'officer', 500 + i);
      ch.setVisible(false);
      this.group.add(ch.root);
      this.officers.push({ char: ch, x: 0, z: 0, y: 0, yaw: 0, unit: null as any, active: false, speed: 0 });
    }
  }

  private adjOf(i: Intersection) {
    let a = this.adj.get(i);
    if (!a) this.adj.set(i, (a = []));
    return a;
  }

  private nearestInter(x: number, z: number): Intersection {
    let best = this.plan.intersections[0],
      bd = Infinity;
    for (const I of this.plan.intersections) {
      const d = (I.x - x) ** 2 + (I.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = I;
      }
    }
    return best;
  }

  /** Route from a vehicle on the street grid: try both ends of its block. */
  private routeFrom(v: Vehicle, goal: Intersection): Intersection[] {
    const r = this.plan.roadAt(v.x, v.z);
    const starts: Intersection[] = [];
    if (r) {
      const along = r.dir === 'ns' ? v.z : v.x;
      const xs = this.plan.intersections.filter((i) => (r.dir === 'ns' ? i.ns === r : i.ew === r));
      let lo: Intersection | null = null,
        hi: Intersection | null = null;
      for (const I of xs) {
        const a = r.dir === 'ns' ? I.z : I.x;
        if (a <= along && (!lo || a > (r.dir === 'ns' ? lo.z : lo.x))) lo = I;
        if (a >= along && (!hi || a < (r.dir === 'ns' ? hi.z : hi.x))) hi = I;
      }
      if (lo) starts.push(lo);
      if (hi && hi !== lo) starts.push(hi);
    }
    if (!starts.length) starts.push(this.nearestInter(v.x, v.z));
    let best: Intersection[] = [],
      bestCost = Infinity;
    const fx = Math.sin(v.heading),
      fz = Math.cos(v.heading);
    for (const st of starts) {
      const path = this.route(st, goal);
      let cost = Math.hypot(st.x - v.x, st.z - v.z);
      for (let i = 1; i < path.length; i++) cost += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
      // turning around is expensive
      if ((st.x - v.x) * fx + (st.z - v.z) * fz < 0 && v.speed > 3) cost += 40;
      if (cost < bestCost) {
        bestCost = cost;
        best = path;
      }
    }
    return best;
  }

  private route(from: Intersection, to: Intersection): Intersection[] {
    const prev = new Map<Intersection, Intersection | null>([[from, null]]);
    const q = [from];
    while (q.length) {
      const c = q.shift()!;
      if (c === to) break;
      for (const n of this.adj.get(c) ?? [])
        if (!prev.has(n)) {
          prev.set(n, c);
          q.push(n);
        }
    }
    const out: Intersection[] = [];
    let c: Intersection | null | undefined = to;
    while (c) {
      out.unshift(c);
      c = prev.get(c);
    }
    return out;
  }

  /** A crime was committed at (x,z). */
  report(crime: Crime, x: number, z: number) {
    if (this.crimeCooldown > 0 && crime !== 'officer') return;
    // witnessed by police?
    const copNear = this.vs.vehicles.some((v) => v.type === 'police' && Math.hypot(v.x - x, v.z - z) < 70) || this.units.length > 0;
    const severity = crime === 'officer' ? 2 : crime === 'copcar' ? 1 : 1;
    const chance = copNear ? 1 : crime === 'pedestrian' ? 0.55 : crime === 'carjack' ? 0.4 : 0.25;
    if (this.rng.next() > chance && this.level === 0) return;
    this.crimeCooldown = 4;
    this.setLevel(Math.min(5, Math.max(this.level + severity, 1)));
    this.unseen = 0;
    this.lastX = x;
    this.lastZ = z;
    this.informed = 6;
    // nearby patrol cars join the pursuit
    for (const v of this.vs.vehicles) {
      if (v.type !== 'police' || this.units.some((u) => u.v === v)) continue;
      if (v.driver === 'player') continue;
      if (Math.hypot(v.x - x, v.z - z) < 120) this.enlist(v);
    }
  }

  setLevel(l: number) {
    if (l === this.level) return;
    this.level = l;
    this.onLevel?.(l);
    if (l === 0) {
      this.searching = false;
      for (const u of this.units) u.leaving = true;
    }
  }

  private enlist(v: Vehicle): Unit {
    this.traffic.release(v);
    v.kinematic = false;
    v.driver = 'ai';
    v.siren = 1;
    const u: Unit = { v, route: [], routeTimer: 0, stuckT: 0, reverseT: 0, sawPlayer: 0, officer: null, leaving: false };
    v.ai = u;
    this.units.push(u);
    return u;
  }

  private spawnUnit(t: Target, camera: THREE.Camera) {
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _fr.setFromProjectionMatrix(_m);
    const lanes = this.traffic.graph.lanes;
    for (let tries = 0; tries < 40; tries++) {
      const L = lanes[Math.floor(this.rng.next() * lanes.length)];
      const s = this.rng.range(3, Math.max(3.5, L.len - 5));
      const x = L.x0 + L.fx * s,
        z = L.z0 + L.fz * s;
      const d = Math.hypot(x - t.x, z - t.z);
      if (d < 70 || d > 170) continue;
      if (d < 130 && _fr.containsPoint(_v.set(x, 1, z))) continue;
      if (this.vs.vehicles.some((o) => Math.hypot(o.x - x, o.z - z) < 8)) continue;
      const v = this.vs.spawn('police', x, z, L.heading, new THREE.Color(0xf4f4f2));
      v.u = 8;
      this.enlist(v);
      return;
    }
  }

  private hasLOS(x: number, z: number, tx: number, tz: number) {
    const dx = tx - x,
      dz = tz - z;
    const d = Math.hypot(dx, dz);
    if (d < 1) return true;
    const hit = this.col.raycast(x, z, dx / d, dz / d, d, 1.2, 'tree');
    return !hit.c;
  }

  update(dt: number, t: Target, camera: THREE.Camera) {
    this.crimeCooldown = Math.max(0, this.crimeCooldown - dt);
    const wanted = this.level > 0;
    if (wanted) {
      // reinforcements
      const want = Math.min(6, this.level + 1);
      this.spawnTimer -= dt;
      if (this.units.filter((u) => !u.leaving).length < want && this.spawnTimer <= 0) {
        this.spawnTimer = 3.5;
        this.spawnUnit(t, camera);
      }
    }
    let seen = false;
    let closest = Infinity;
    for (const u of [...this.units]) {
      const v = u.v;
      const d = Math.hypot(v.x - t.x, v.z - t.z);
      if (u.leaving || !wanted) {
        // drive off and despawn when out of sight
        v.siren = 0;
        v.ctrl.throttle = 0.4;
        v.ctrl.brake = 0;
        v.ctrl.steer = 0;
        if (d > 160) this.dismiss(u);
        continue;
      }
      if (v.driver !== 'ai') {
        // the player stole it
        this.units.splice(this.units.indexOf(u), 1);
        continue;
      }
      const los = d < 140 && this.hasLOS(v.x, v.z, t.x, t.z);
      if (los) {
        u.sawPlayer = 0;
        seen = true;
      } else u.sawPlayer += dt;
      closest = Math.min(closest, d);
      this.drive(u, dt, t, los, d);
    }
    if (wanted) {
      // dispatch keeps units informed for a while after each crime
      this.informed -= dt;
      if (this.informed > 0 || seen || closest < 35) {
        this.lastX = t.x;
        this.lastZ = t.z;
      }
      const outside = Math.hypot(t.x - this.lastX, t.z - this.lastZ) > 45 + this.level * 25;
      if (seen || closest < 35) this.unseen = 0;
      else if (outside) this.unseen += dt;
      this.searching = this.unseen > 0.5;
      if (this.unseen > 8 + this.level * 3) this.setLevel(0);
    }
    this.updateOfficers(dt, t);
    // busted: cornered and (nearly) stopped
    let corner = false;
    if (wanted) {
      for (const u of this.units) {
        const d = Math.hypot(u.v.x - t.x, u.v.z - t.z);
        if (t.vehicle ? d < 7.5 && t.speed < 1.5 && u.v.speed < 3 : false) corner = true;
      }
      for (const o of this.officers) if (o.active && Math.hypot(o.x - t.x, o.z - t.z) < 1.6 && t.speed < 2.5) corner = true;
    }
    this.bustedT = corner ? this.bustedT + dt : Math.max(0, this.bustedT - dt * 2);
    if (this.bustedT > (t.vehicle ? 3.5 : 1.8)) {
      this.bustedT = 0;
      this.onBusted?.();
    }
  }

  private dismiss(u: Unit) {
    if (u.officer) {
      u.officer.active = false;
      u.officer.char.setVisible(false);
    }
    this.units.splice(this.units.indexOf(u), 1);
    this.vs.remove(u.v);
  }

  /** Remove every unit at once (after being busted). */
  reset() {
    for (const u of [...this.units]) this.dismiss(u);
    this.level = 0;
    this.unseen = 0;
    this.searching = false;
    this.bustedT = 0;
    this.onLevel?.(0);
  }

  private drive(u: Unit, dt: number, t: Target, los: boolean, d: number) {
    const v = u.v;
    const c = v.ctrl;
    v.siren = 1;
    let gx: number, gz: number;
    let desired: number;
    if (los && d < 90) {
      // direct pursuit with a little lead
      const lead = clamp(d / 30, 0, 1.2);
      gx = t.x + t.vx * lead;
      gz = t.z + t.vz * lead;
      this.lastX = t.x;
      this.lastZ = t.z;
      desired = d < 14 ? Math.max(t.speed + 4, 9) : 34;
      u.route = [];
    } else {
      u.routeTimer -= dt;
      if (u.routeTimer <= 0 || !u.route.length) {
        u.routeTimer = 2;
        u.route = this.routeFrom(v, this.nearestInter(this.lastX, this.lastZ));
      }
      // drop waypoints we have reached
      while (u.route.length > 1 && Math.hypot(u.route[0].x - v.x, u.route[0].z - v.z) < 9) u.route.shift();
      const w = u.route[0];
      if (!w || (u.route.length === 1 && Math.hypot(w.x - v.x, w.z - v.z) < 9)) {
        gx = this.lastX;
        gz = this.lastZ;
      } else {
        gx = w.x;
        gz = w.z;
      }
      desired = 30;
      if (u.route.length > 1) {
        // slow for the turn at the next waypoint
        const a0 = Math.atan2(gx - v.x, gz - v.z);
        const a1 = Math.atan2(u.route[1].x - gx, u.route[1].z - gz);
        const turn = Math.abs(wrapAngle(a1 - a0));
        const dw = Math.hypot(gx - v.x, gz - v.z);
        if (turn > 0.6) desired = Math.min(desired, 9 + dw * 0.45);
      }
    }
    const ang = wrapAngle(Math.atan2(gx - v.x, gz - v.z) - v.heading);
    if (u.reverseT > 0) {
      u.reverseT -= dt;
      c.throttle = 0;
      c.brake = 1;
      c.steer = -Math.sign(ang);
      c.handbrake = false;
      return;
    }
    c.steer = clamp(ang * 2.4, -1, 1);
    const sp = v.speed;
    const corner = Math.cos(clamp(ang, -1.4, 1.4));
    const target = desired * (0.35 + 0.65 * Math.max(0, corner));
    c.throttle = sp < target ? clamp((target - sp) / 4 + 0.35, 0, 1) : 0;
    c.brake = sp > target + 4 ? clamp((sp - target) / 8, 0.2, 1) : 0;
    c.handbrake = Math.abs(ang) > 1.1 && sp > 12;
    // suspect stopped: box them in instead of circling
    if (los && d < 9 && t.speed < 3) {
      c.throttle = 0;
      c.brake = sp > 0.5 ? 1 : 0;
      c.handbrake = false;
    }
    // stuck against something: back up
    if (c.throttle > 0.3 && sp < 1.2) u.stuckT += dt;
    else u.stuckT = Math.max(0, u.stuckT - dt);
    if (u.stuckT > 1.6 || (Math.abs(ang) > 2.2 && sp < 4 && d > 10)) {
      u.stuckT = 0;
      u.reverseT = 1.7;
    }
    // officer bails out when the suspect is on foot nearby
    if (!t.vehicle && d < 16 && sp < 2 && !u.officer) {
      const o = this.officers.find((x) => !x.active);
      if (o) {
        o.active = true;
        o.unit = u;
        const lx = Math.cos(v.heading),
          lz = -Math.sin(v.heading);
        o.x = v.x + lx * 1.4;
        o.z = v.z + lz * 1.4;
        o.y = groundY(this.plan, o.x, o.z);
        o.yaw = v.heading;
        o.char.setVisible(true);
        u.officer = o;
      }
    }
    if (u.officer) {
      c.throttle = 0;
      c.brake = 1;
      c.steer = 0;
    }
  }

  private updateOfficers(dt: number, t: Target) {
    for (const o of this.officers) {
      if (!o.active) continue;
      const u = o.unit;
      const ch = o.char;
      const back = !this.units.includes(u) || u.leaving || this.level === 0 || t.vehicle;
      const gx = back ? u.v.x : t.x,
        gz = back ? u.v.z : t.z;
      const dx = gx - o.x,
        dz = gz - o.z;
      const d = Math.hypot(dx, dz);
      if (back && d < 2) {
        o.active = false;
        ch.setVisible(false);
        u.officer = null;
        continue;
      }
      const want = d > 1.2 ? (d > 5 ? 5.6 : 3) : 0;
      o.speed = damp(o.speed, want, 6, dt);
      if (d > 0.01) {
        o.x += (dx / d) * o.speed * dt;
        o.z += (dz / d) * o.speed * dt;
        o.yaw = dampAngle(o.yaw, Math.atan2(dx, dz), 8, dt);
      }
      for (const c of this.col.circleContacts(o.x, o.z, 0.3, o.y + 0.3, o.y + 1.6)) {
        o.x += c.nx * c.depth;
        o.z += c.nz * c.depth;
      }
      for (const c of this.vs.characterContacts(o.x, o.z, 0.3)) {
        o.x += c.nx * c.depth;
        o.z += c.nz * c.depth;
      }
      o.y = damp(o.y, groundY(this.plan, o.x, o.z), 14, dt);
      ch.root.position.set(o.x, o.y, o.z);
      ch.root.rotation.y = o.yaw;
      ch.locomotion(o.speed);
      ch.update(dt);
    }
  }
}

const _m = new THREE.Matrix4();
const _fr = new THREE.Frustum();
const _v = new THREE.Vector3();
