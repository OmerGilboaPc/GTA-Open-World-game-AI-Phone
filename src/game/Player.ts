import * as THREE from 'three';
import { clamp, damp, dampAngle } from '../core/math';
import type { CityPlan } from '../world/CityPlan';
import { SEA_LEVEL, terrainHeight } from '../world/CityPlan';
import type { CollisionWorld, Contact } from '../world/Collision';
import { groundY } from '../world/Vegetation';
import type { Character } from './Characters';
import type { Input } from './Input';

// Third-person character controller: camera-relative movement, analogue
// walk/run from the stick, sprint, jump, curb stepping and 2.5D collision.

const contacts: Contact[] = [];

export class Player {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  vy = 0;
  yaw = 0;
  grounded = true;
  radius = 0.33;
  /** set while driving */
  inVehicle: unknown = null;
  stamina = 1;

  constructor(
    readonly char: Character,
    private plan: CityPlan,
    private col: CollisionWorld,
  ) {}

  spawn(x: number, z: number, yaw: number) {
    this.pos.set(x, groundY(this.plan, x, z), z);
    this.yaw = yaw;
    this.vel.set(0, 0, 0);
    this.vy = 0;
    this.sync();
  }

  update(dt: number, input: Input, camYaw: number, extraColliders?: (x: number, z: number, r: number) => Contact[]) {
    if (this.inVehicle) return;
    const mx = input.move.x,
      my = input.move.y;
    const mag = Math.min(1, Math.hypot(mx, my));
    const fx = -Math.sin(camYaw),
      fz = -Math.cos(camYaw);
    const rx = Math.cos(camYaw),
      rz = -Math.sin(camYaw);
    let wx = rx * mx + fx * my,
      wz = rz * mx + fz * my;
    const wl = Math.hypot(wx, wz);
    if (wl > 1e-4) {
      wx /= wl;
      wz /= wl;
    }
    const sprint = input.isHeld('sprint') && this.stamina > 0.05;
    let speed = 0;
    if (mag > 0.05) {
      if (mag < 0.62) speed = THREE.MathUtils.lerp(0.6, 1.9, mag / 0.62);
      else speed = sprint ? 7.2 : 5.0;
    }
    this.stamina = clamp(this.stamina + (sprint && speed > 6 ? -dt * 0.12 : dt * 0.2), 0, 1);
    const tx = wx * speed,
      tz = wz * speed;
    const accel = this.grounded ? (speed > 0 ? 14 : 18) : 3;
    // move towards the target velocity at a fixed acceleration
    const ax = tx - this.vel.x,
      az = tz - this.vel.z;
    const al = Math.hypot(ax, az);
    const maxDv = accel * dt;
    if (al > maxDv) {
      this.vel.x += (ax / al) * maxDv;
      this.vel.z += (az / al) * maxDv;
    } else {
      this.vel.x = tx;
      this.vel.z = tz;
    }

    // jump & gravity
    if (this.grounded && input.wasPressed('jump')) {
      this.vy = 5.2;
      this.grounded = false;
    }
    this.vy -= 18 * dt;

    let nx = this.pos.x + this.vel.x * dt;
    let nz = this.pos.z + this.vel.z * dt;
    // keep out of deep water
    const depth = SEA_LEVEL - terrainHeight(nx, nz);
    if (depth > 1.1 && groundY(this.plan, nx, nz) < SEA_LEVEL) {
      nx = this.pos.x;
      nz = this.pos.z;
      this.vel.x *= 0.2;
      this.vel.z *= 0.2;
    }
    // collisions (static world + dynamic objects)
    for (let it = 0; it < 3; it++) {
      const cs = this.col.circleContacts(nx, nz, this.radius, this.pos.y + 0.35, this.pos.y + 1.7, contacts);
      const extra = extraColliders ? extraColliders(nx, nz, this.radius) : [];
      if (!cs.length && !extra.length) break;
      for (const c of [...cs, ...extra]) {
        nx += c.nx * c.depth;
        nz += c.nz * c.depth;
        // remove velocity into the wall
        const vn = this.vel.x * c.nx + this.vel.z * c.nz;
        if (vn < 0) {
          this.vel.x -= vn * c.nx;
          this.vel.z -= vn * c.nz;
        }
      }
    }
    this.pos.x = nx;
    this.pos.z = nz;
    const gy = Math.max(groundY(this.plan, nx, nz), SEA_LEVEL - 1.2);
    this.pos.y += this.vy * dt;
    if (this.pos.y <= gy + 0.02) {
      // land / step up curbs smoothly
      if (gy - this.pos.y < 0.5) {
        this.pos.y = this.grounded ? damp(this.pos.y, gy, 25, dt) : gy;
        if (Math.abs(this.pos.y - gy) < 0.01) this.pos.y = gy;
        this.vy = 0;
        this.grounded = true;
      }
    } else if (this.pos.y > gy + 0.25) {
      this.grounded = false;
    } else if (this.grounded) {
      // walking down a curb: stick to the ground
      this.pos.y = damp(this.pos.y, gy, 20, dt);
      this.vy = 0;
    }

    const hs = Math.hypot(this.vel.x, this.vel.z);
    if (hs > 0.3) this.yaw = dampAngle(this.yaw, Math.atan2(this.vel.x, this.vel.z), 12, dt);
    this.char.locomotion(this.grounded ? hs : Math.max(hs, 3));
    this.sync();
  }

  sync() {
    this.char.root.position.copy(this.pos);
    this.char.root.rotation.y = this.yaw;
  }

  get speed() {
    return Math.hypot(this.vel.x, this.vel.z);
  }
}
