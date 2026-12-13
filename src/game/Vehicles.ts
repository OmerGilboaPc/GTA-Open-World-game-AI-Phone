import * as THREE from 'three';
import { clamp, damp } from '../core/math';
import type { CityPlan } from '../world/CityPlan';
import { SEA_LEVEL } from '../world/CityPlan';
import type { CollisionWorld, Contact } from '../world/Collision';
import { groundY } from '../world/Vegetation';
import { CAR_SPECS, buildCarGeometry, buildWheelGeometry, createCarMaterial, type CarSpec, type CarType } from './CarModels';

// Vehicle dynamics: a planar bicycle model with saturating tyre forces
// (understeer, oversteer, handbrake slides), power-limited engine with
// aerodynamic drag, impulse-based collisions against the city and other
// cars, and suspension-like body motion for visuals.

const tmpContacts: Contact[] = [];
const GRAV = 9.81;

export interface Controls {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1..1 (positive = left)
  handbrake: boolean;
}

export class Vehicle {
  readonly spec: CarSpec;
  x = 0;
  z = 0;
  y = 0;
  heading = 0;
  u = 0; // forward speed
  v = 0; // lateral speed (+left)
  r = 0; // yaw rate
  steer = 0;
  wheelSpin = 0;
  pitch = 0;
  roll = 0;
  bodyPitch = 0;
  bodyRoll = 0;
  color = new THREE.Color();
  ctrl: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  headlights = 0;
  brakeLight = 0;
  siren = 0;
  sirenPhase = Math.random();
  /** who is driving: 'player' | 'ai' | null (parked) */
  driver: 'player' | 'ai' | null = null;
  ai: any = null;
  damage = 0;
  slip = 0;
  lastImpact = 0;
  id: number;
  visible = true;
  lod = 0;
  dist = 0;
  private static nextId = 1;
  private a: number;
  private b: number;
  private Iz: number;
  private power: number;
  private dragC: number;
  inWater = 0;
  private escHold = 0;
  /** AI traffic follows its lane exactly until something hits it. */
  kinematic = false;

  constructor(readonly type: CarType) {
    this.spec = CAR_SPECS[type];
    this.id = Vehicle.nextId++;
    const s = this.spec;
    this.a = s.wheelbase * 0.48;
    this.b = s.wheelbase * 0.52;
    this.Iz = (s.mass * (s.L * s.L + s.W * s.W)) / 12 * 1.15;
    this.power = s.engine * 13;
    this.dragC = this.power / Math.pow(s.topSpeed, 3);
  }

  get forwardX() {
    return Math.sin(this.heading);
  }
  get forwardZ() {
    return Math.cos(this.heading);
  }
  get speed() {
    return Math.hypot(this.u, this.v);
  }
  /** world velocity */
  get vx() {
    return Math.sin(this.heading) * this.u + Math.cos(this.heading) * this.v;
  }
  get vz() {
    return Math.cos(this.heading) * this.u - Math.sin(this.heading) * this.v;
  }
  setWorldVelocity(vx: number, vz: number) {
    const fx = Math.sin(this.heading),
      fz = Math.cos(this.heading);
    this.u = vx * fx + vz * fz;
    this.v = vx * fz - vz * fx;
  }

  place(x: number, z: number, heading: number, plan: CityPlan) {
    this.x = x;
    this.z = z;
    this.heading = heading;
    this.u = this.v = this.r = 0;
    this.y = groundY(plan, x, z);
  }

  step(dt: number, wet: number) {
    const s = this.spec;
    const c = this.ctrl;
    const m = s.mass;
    // steering: speed-sensitive max angle, smoothed
    const maxSteer = 0.6 / (1 + Math.abs(this.u) * 0.07);
    this.steer = damp(this.steer, c.steer * maxSteer, 9, dt);
    const absU = Math.abs(this.u);
    const L = s.wheelbase;
    let Fx = 0;
    // reverse only from (almost) standstill, or when already rolling backwards
    const reverse = c.brake > 0.1 && c.throttle < 0.1 && (this.u < -0.5 || this.speed < 1.0);
    if (reverse) {
      Fx = -c.brake * s.engine * 0.55 * (this.u > -8 ? 1 : 0);
    } else {
      const drive = c.throttle * Math.min(s.engine, this.power / Math.max(absU, 1));
      Fx += drive;
      if (c.brake > 0) Fx -= Math.sign(this.u) * c.brake * m * 9.5 * (absU > 0.3 ? 1 : absU / 0.3);
    }
    if (c.handbrake) Fx -= Math.sign(this.u) * m * 3.5 * Math.min(1, absU);
    if (this.driver === null) Fx -= Math.sign(this.u) * m * 6 * Math.min(1, absU * 2); // parking brake
    Fx -= this.dragC * this.u * absU + 14 * this.u * (m / 1500);
    if (this.inWater > 0) Fx -= this.u * m * 1.5 * this.inWater;

    const mu = s.grip * (1 - 0.25 * wet) * (this.inWater > 0 ? 0.3 : 1);
    const Cf = m * 55 * s.grip,
      Cr = m * 60 * s.grip;
    const Nf = (m * GRAV * this.b) / L,
      Nr = (m * GRAV * this.a) / L;
    const sgn = this.u >= 0 ? 1 : -1;
    const alphaF = Math.atan2(this.v + this.a * this.r, Math.max(absU, 0.5)) - this.steer * sgn;
    const alphaR = Math.atan2(this.v - this.b * this.r, Math.max(absU, 0.5));
    let Fyf = clamp(-Cf * alphaF, -mu * Nf, mu * Nf);
    const rearMu = mu * (c.handbrake ? 0.38 : 1) * (1 - 0.12 * clamp(Math.abs(Fx) / (m * 8), 0, 1));
    let Fyr = clamp(-Cr * alphaR, -rearMu * Nr, rearMu * Nr);
    if (absU < 0.5) {
      Fyf *= absU / 0.5;
      Fyr *= absU / 0.5;
    }
    const cs = Math.cos(this.steer),
      sn = Math.sin(this.steer);
    const du = (Fx - Fyf * sn) / m + this.v * this.r;
    const dv = (Fyf * cs + Fyr) / m - this.u * this.r;
    const dr = (this.a * Fyf * cs - this.b * Fyr) / this.Iz;
    this.u += du * dt;
    this.v += dv * dt;
    this.r += dr * dt;
    // stability assist (player-friendly): pull the yaw rate towards what the
    // steering asks for and bleed off lateral sliding, except while drifting
    if (c.handbrake) this.escHold = 0.7;
    else this.escHold = Math.max(0, this.escHold - dt);
    if (absU > 4 && this.inWater === 0) {
      const k = this.escHold > 0 ? 0.15 : 1;
      const rMax = (mu * GRAV * 1.05) / absU;
      const rWant = clamp((this.u * Math.tan(this.steer)) / L, -rMax, rMax);
      if (Math.abs(this.r) > Math.abs(rWant) || Math.sign(this.r) !== Math.sign(rWant)) this.r += (rWant - this.r) * Math.min(1, 3.2 * k * dt);
      this.v *= 1 - Math.min(1, 1.4 * k * dt);
    }
    // low speed: blend to kinematic steering, kill lateral creep
    if (absU < 3) {
      const k = 1 - absU / 3;
      const rKin = (this.u * Math.tan(this.steer)) / L;
      this.r = THREE.MathUtils.lerp(this.r, rKin, k * 0.5);
      this.v *= 1 - k * 0.5;
    }
    if (absU < 0.05 && c.throttle < 0.05 && !reverse) {
      this.u *= 0.9;
      this.r *= 0.9;
    }
    this.heading += this.r * dt;
    this.x += (Math.sin(this.heading) * this.u + Math.cos(this.heading) * this.v) * dt;
    this.z += (Math.cos(this.heading) * this.u - Math.sin(this.heading) * this.v) * dt;
    this.wheelSpin += (this.u / s.wheelR) * dt;
    this.slip = Math.max(Math.abs(alphaR) > 0.12 ? Math.min(1, (Math.abs(alphaR) - 0.12) * 3) * Math.min(1, absU / 6) : 0, c.handbrake && absU > 3 ? 0.8 : 0);
    // visual body motion from accelerations
    this.bodyPitch = damp(this.bodyPitch, clamp(-du * 0.006, -0.05, 0.05), 6, dt);
    this.bodyRoll = damp(this.bodyRoll, clamp((dv + this.u * this.r) * 0.0045, -0.06, 0.06), 6, dt);
    this.brakeLight = c.brake > 0.05 && this.u > 0.3 ? 1 : 0;
  }

  /** Circles (local z offsets) approximating the body footprint. */
  circles(): { x: number; z: number; r: number }[] {
    const s = this.spec;
    const rr = s.W * 0.5;
    const off = s.L / 2 - rr;
    const fx = Math.sin(this.heading),
      fz = Math.cos(this.heading);
    return [
      { x: this.x + fx * off, z: this.z + fz * off, r: rr },
      { x: this.x, z: this.z, r: rr },
      { x: this.x - fx * off, z: this.z - fz * off, r: rr },
    ];
  }

  /** Apply an impulse j (world, along n) at point (px,pz). */
  applyImpulse(px: number, pz: number, jx: number, jz: number) {
    const m = this.spec.mass;
    const vx = this.vx + jx / m,
      vz = this.vz + jz / m;
    const rx = px - this.x,
      rz = pz - this.z;
    // torque about y: r x j (y component = rz*jx - rx*jz)
    this.r += (rz * jx - rx * jz) / this.Iz;
    this.setWorldVelocity(vx, vz);
  }

  pointVel(px: number, pz: number): [number, number] {
    const rx = px - this.x,
      rz = pz - this.z;
    return [this.vx + this.r * rz, this.vz - this.r * rx];
  }

  get invMass() {
    return 1 / this.spec.mass;
  }
  get invI() {
    return 1 / this.Iz;
  }

  updateAttitude(plan: CityPlan, dt: number) {
    const s = this.spec;
    const fx = Math.sin(this.heading),
      fz = Math.cos(this.heading);
    const lx = Math.cos(this.heading),
      lz = -Math.sin(this.heading);
    const hb = s.wheelbase / 2,
      ht = s.track / 2;
    const gf = (groundY(plan, this.x + fx * hb + lx * ht, this.z + fz * hb + lz * ht) + groundY(plan, this.x + fx * hb - lx * ht, this.z + fz * hb - lz * ht)) / 2;
    const gr = (groundY(plan, this.x - fx * hb + lx * ht, this.z - fz * hb + lz * ht) + groundY(plan, this.x - fx * hb - lx * ht, this.z - fz * hb - lz * ht)) / 2;
    const gl = (groundY(plan, this.x + lx * ht, this.z + lz * ht) + groundY(plan, this.x + lx * ht * 0.2, this.z + lz * ht * 0.2)) / 2;
    const gri = (groundY(plan, this.x - lx * ht, this.z - lz * ht) + groundY(plan, this.x - lx * ht * 0.2, this.z - lz * ht * 0.2)) / 2;
    let gy = (gf + gr) / 2;
    const water = SEA_LEVEL - 0.25;
    this.inWater = gy < water ? clamp((water - gy) / 0.8, 0, 1) : 0;
    if (this.inWater > 0) gy = Math.max(gy, SEA_LEVEL - 0.9);
    this.y = damp(this.y, gy, 14, dt);
    this.pitch = damp(this.pitch, Math.atan2(gf - gr, s.wheelbase), 10, dt);
    this.roll = damp(this.roll, Math.atan2(gl - gri, s.track), 10, dt);
  }
}

// ---------------------------------------------------------------------------
// Rendering & world interaction for all vehicles
// ---------------------------------------------------------------------------

const TYPES: CarType[] = ['sedan', 'suv', 'sports', 'taxi', 'police', 'compact'];
const KEYS = Object.fromEntries(TYPES.map((t) => [t, [`${t}0`, `${t}1`]])) as Record<CarType, [string, string]>;
const _proj = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _m4 = new THREE.Matrix4();
const _wm = new THREE.Matrix4();
const _spin = new THREE.Matrix4();
const _full = new THREE.Matrix4();
const _wscale = new THREE.Vector3();

export class VehicleSystem {
  readonly vehicles: Vehicle[] = [];
  readonly group = new THREE.Group();
  private bodies = new Map<string, THREE.InstancedMesh>();
  private wheels: THREE.InstancedMesh[] = [];
  private material: THREE.MeshPhysicalMaterial;
  private bodyMats = new Map<CarType, THREE.MeshPhysicalMaterial>();
  private maxPerType = 48;
  private lights = new Map<string, THREE.InstancedBufferAttribute>();
  private frustum = new THREE.Frustum();
  private counts = new Map<string, number>();
  onImpact?: (v: Vehicle, speed: number, other: Vehicle | null, x: number, z: number) => void;

  constructor(
    private plan: CityPlan,
    private col: CollisionWorld,
    maxVehicles = 48,
  ) {
    this.group.name = 'vehicles';
    this.maxPerType = maxVehicles;
    this.material = createCarMaterial();
    for (const t of TYPES) {
      const bodyMat = createCarMaterial(CAR_SPECS[t]);
      this.bodyMats.set(t, bodyMat);
      for (const lod of [0, 1]) {
        const geo = buildCarGeometry(CAR_SPECS[t], lod);
        const lightsAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.maxPerType * 4), 4);
        lightsAttr.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('iLights', lightsAttr);
        const mesh = new THREE.InstancedMesh(geo, bodyMat, this.maxPerType);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
        mesh.count = 0;
        // distant cars rely on blob shadows (saves a shadow pass per type)
        mesh.castShadow = lod === 0;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        this.group.add(mesh);
        this.bodies.set(`${t}${lod}`, mesh);
        this.lights.set(`${t}${lod}`, lightsAttr);
      }
    }
    for (const lod of [0, 1]) {
      const wm = new THREE.InstancedMesh(buildWheelGeometry(lod), this.material, this.maxPerType * 4 * (lod === 0 ? 1 : 2));
      wm.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      wm.count = 0;
      wm.castShadow = lod === 0;
      wm.receiveShadow = true;
      wm.frustumCulled = false;
      this.group.add(wm);
      this.wheels.push(wm);
    }
  }

  spawn(type: CarType, x: number, z: number, heading: number, color: THREE.Color): Vehicle {
    const v = new Vehicle(type);
    v.place(x, z, heading, this.plan);
    v.color.copy(color);
    this.vehicles.push(v);
    return v;
  }

  remove(v: Vehicle) {
    const i = this.vehicles.indexOf(v);
    if (i >= 0) this.vehicles.splice(i, 1);
  }

  countType(type: CarType) {
    let n = 0;
    for (const v of this.vehicles) if (v.type === type) n++;
    return n;
  }

  /** Physics for all vehicles (fixed substeps). */
  simulate(dt: number, wet: number) {
    const sub = dt > 1 / 45 ? 3 : 2;
    const h = dt / sub;
    for (let k = 0; k < sub; k++) {
      for (const v of this.vehicles) {
        if (v.kinematic) continue;
        if (v.driver === null && v.speed < 0.05 && Math.abs(v.r) < 0.01) continue; // parked & still
        v.step(h, wet);
        this.worldCollide(v);
      }
      this.carCollide();
    }
    for (const v of this.vehicles) v.updateAttitude(this.plan, dt);
  }

  private worldCollide(v: Vehicle) {
    for (const c of v.circles()) {
      const cs = this.col.circleContacts(c.x, c.z, c.r, v.y + 0.3, v.y + 1.4, tmpContacts);
      for (const ct of cs) {
        // positional correction
        v.x += ct.nx * ct.depth;
        v.z += ct.nz * ct.depth;
        const px = c.x - ct.nx * c.r,
          pz = c.z - ct.nz * c.r;
        const [pvx, pvz] = v.pointVel(px, pz);
        const vn = pvx * ct.nx + pvz * ct.nz;
        if (vn < 0) {
          const rx = px - v.x,
            rz = pz - v.z;
          const rn = rz * ct.nx - rx * ct.nz;
          const e = 0.25;
          const j = (-(1 + e) * vn) / (v.invMass + rn * rn * v.invI);
          v.applyImpulse(px, pz, ct.nx * j, ct.nz * j);
          // tangential friction
          const tx = -ct.nz,
            tz = ct.nx;
          const [qvx, qvz] = v.pointVel(px, pz);
          const vt = qvx * tx + qvz * tz;
          const jt = clamp((-vt * 0.3) / (v.invMass + rn * rn * v.invI), -j * 0.5, j * 0.5);
          v.applyImpulse(px, pz, tx * jt, tz * jt);
          if (-vn > 2.5) {
            v.damage += -vn * 0.01;
            if (performance.now() - v.lastImpact > 250) {
              v.lastImpact = performance.now();
              this.onImpact?.(v, -vn, null, px, pz);
            }
          }
        }
      }
    }
  }

  private carCollide() {
    const vs = this.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const A = vs[i];
      for (let j = i + 1; j < vs.length; j++) {
        const B = vs[j];
        if (A.kinematic && B.kinematic) continue;
        const dx = B.x - A.x,
          dz = B.z - A.z;
        const reach = (A.spec.L + B.spec.L) / 2 + 0.2;
        if (dx * dx + dz * dz > reach * reach) continue;
        for (const ca of A.circles())
          for (const cb of B.circles()) {
            const ex = cb.x - ca.x,
              ez = cb.z - ca.z;
            const d = Math.hypot(ex, ez);
            const pen = ca.r + cb.r - d;
            if (pen <= 0 || d < 1e-4) continue;
            if (A.kinematic) this.wake(A);
            if (B.kinematic) this.wake(B);
            const nx = ex / d,
              nz = ez / d; // from A to B
            const wA = A.invMass / (A.invMass + B.invMass);
            A.x -= nx * pen * wA;
            A.z -= nz * pen * wA;
            B.x += nx * pen * (1 - wA);
            B.z += nz * pen * (1 - wA);
            const px = ca.x + nx * ca.r,
              pz = ca.z + nz * ca.r;
            const [avx, avz] = A.pointVel(px, pz);
            const [bvx, bvz] = B.pointVel(px, pz);
            const vrel = (bvx - avx) * nx + (bvz - avz) * nz;
            if (vrel >= 0) continue;
            const rAx = px - A.x,
              rAz = pz - A.z,
              rBx = px - B.x,
              rBz = pz - B.z;
            const rnA = rAz * nx - rAx * nz,
              rnB = rBz * nx - rBx * nz;
            const e = 0.2;
            const jm = (-(1 + e) * vrel) / (A.invMass + B.invMass + rnA * rnA * A.invI + rnB * rnB * B.invI);
            A.applyImpulse(px, pz, -nx * jm, -nz * jm);
            B.applyImpulse(px, pz, nx * jm, nz * jm);
            if (-vrel > 2 && performance.now() - A.lastImpact > 250) {
              A.lastImpact = B.lastImpact = performance.now();
              this.onImpact?.(A, -vrel, B, px, pz);
            }
          }
      }
    }
  }

  /** Hand a kinematic (lane-following) car over to the physics. */
  wake(v: Vehicle) {
    v.kinematic = false;
    v.ctrl.throttle = 0;
    v.ctrl.brake = 0;
    v.ctrl.steer = 0;
    this.onWake?.(v);
  }
  onWake?: (v: Vehicle) => void;

  /** Contacts against vehicles for a character circle. */
  characterContacts(x: number, z: number, r: number, out: Contact[] = []): Contact[] {
    out.length = 0;
    for (const v of this.vehicles) {
      const dx = x - v.x,
        dz = z - v.z;
      if (dx * dx + dz * dz > 36) continue;
      // OBB test in vehicle space
      const fx = Math.sin(v.heading),
        fz = Math.cos(v.heading);
      const lz = dx * fx + dz * fz;
      const lx = dx * fz - dz * fx;
      const hz = v.spec.L / 2,
        hx = v.spec.W / 2;
      const qx = clamp(lx, -hx, hx),
        qz = clamp(lz, -hz, hz);
      let ox = lx - qx,
        oz = lz - qz;
      let d = Math.hypot(ox, oz);
      let nlx: number, nlz: number, pen: number;
      if (d > 1e-5) {
        if (d >= r) continue;
        nlx = ox / d;
        nlz = oz / d;
        pen = r - d;
      } else {
        const px = hx - Math.abs(lx),
          pz = hz - Math.abs(lz);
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
      // local -> world (lx along (fz,-fx), lz along (fx,fz))
      const nx = nlx * fz + nlz * fx,
        nz = -nlx * fx + nlz * fz;
      out.push({ nx, nz, depth: pen, collider: { kind: 'circle', id: -v.id, x: v.x, z: v.z, r: 0, y0: 0, y1: 2, tag: 'vehicle', ref: v } });
    }
    return out;
  }

  /** Upload instance transforms. */
  render(camera: THREE.Camera, nightLights: number) {
    _proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(_proj);
    for (const k of this.bodies.keys()) this.counts.set(k, 0);
    let w0 = 0,
      w1 = 0;
    const cam = camera.position;
    for (const v of this.vehicles) {
      v.dist = Math.hypot(v.x - cam.x, v.z - cam.z);
      _sphere.center.set(v.x, v.y + 0.8, v.z);
      _sphere.radius = v.spec.L * 0.6;
      if (!v.visible || v.dist > 700 || !this.frustum.intersectsSphere(_sphere)) continue;
      const lod = v.dist < 60 ? 0 : 1;
      v.lod = lod;
      const key = KEYS[v.type][lod];
      const mesh = this.bodies.get(key)!;
      const i = this.counts.get(key)!;
      if (i >= this.maxPerType) continue;
      this.counts.set(key, i + 1);
      _e.set(-v.pitch + v.bodyPitch, v.heading, v.roll + v.bodyRoll, 'YXZ');
      _q.setFromEuler(_e);
      _pos.set(v.x, v.y, v.z);
      _m4.compose(_pos, _q, _one);
      mesh.setMatrixAt(i, _m4);
      mesh.setColorAt(i, v.color);
      const la = this.lights.get(key)!;
      la.setXYZW(i, Math.max(v.headlights, v.driver ? nightLights : 0), v.brakeLight, v.siren, v.sirenPhase);
      if (v.dist > 250) continue;
      // wheels
      const s = v.spec;
      const wmesh = this.wheels[lod];
      const cap = wmesh.instanceMatrix.count;
      for (let w = 0; w < 4; w++) {
        const wi = lod === 0 ? w0 : w1;
        if (wi >= cap) break;
        const front = w < 2;
        const side = w % 2 === 0 ? 1 : -1;
        _wm.makeRotationY((front ? v.steer : 0) + (side < 0 ? Math.PI : 0));
        _spin.makeRotationX(side < 0 ? -v.wheelSpin : v.wheelSpin);
        _wm.multiply(_spin);
        _wscale.set(0.24, s.wheelR, s.wheelR);
        _wm.scale(_wscale);
        _wm.setPosition((side * s.track) / 2, s.wheelR, front ? s.wheelbase / 2 : -s.wheelbase / 2);
        _full.multiplyMatrices(_m4, _wm);
        wmesh.setMatrixAt(wi, _full);
        if (lod === 0) w0++;
        else w1++;
      }
    }
    for (const [k, mesh] of this.bodies) {
      mesh.count = this.counts.get(k)!;
      mesh.visible = mesh.count > 0;
      if (mesh.count) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor!.needsUpdate = true;
        this.lights.get(k)!.needsUpdate = true;
      }
    }
    this.wheels[0].count = w0;
    this.wheels[1].count = w1;
    this.wheels[0].visible = w0 > 0;
    this.wheels[1].visible = w1 > 0;
    this.wheels[0].instanceMatrix.needsUpdate = w0 > 0;
    this.wheels[1].instanceMatrix.needsUpdate = w1 > 0;
  }

  nearest(x: number, z: number, maxDist: number, filter?: (v: Vehicle) => boolean): Vehicle | null {
    let best: Vehicle | null = null;
    let bd = maxDist;
    for (const v of this.vehicles) {
      if (filter && !filter(v)) continue;
      const d = Math.hypot(v.x - x, v.z - z) - v.spec.L * 0.3;
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    return best;
  }
}
