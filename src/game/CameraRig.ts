import * as THREE from 'three';
import { clamp, damp, dampAngle } from '../core/math';
import type { CollisionWorld } from '../world/Collision';
import type { CityPlan } from '../world/CityPlan';
import { groundY } from '../world/Vegetation';

// Orbit follow camera with touch/mouse look, collision pull-in, automatic
// re-centring behind vehicles and speed-dependent FOV.

export class CameraRig {
  yaw = 0;
  pitch = 0.22;
  dist = 4.2;
  private curDist = 4.2;
  private target = new THREE.Vector3();
  private smoothTarget = new THREE.Vector3();
  private lookIdle = 0;
  private fov = 62;
  shake = 0;
  mode: 'foot' | 'car' = 'foot';
  sensitivity = 0.0042;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private col: CollisionWorld,
    private plan: CityPlan,
  ) {}

  snap(target: THREE.Vector3, yaw: number) {
    this.target.copy(target);
    this.smoothTarget.copy(target);
    this.yaw = yaw;
    this.curDist = this.dist;
  }

  look(dx: number, dy: number) {
    if (Math.abs(dx) + Math.abs(dy) > 0.5) this.lookIdle = 0;
    this.yaw -= dx * this.sensitivity;
    this.pitch = clamp(this.pitch + dy * this.sensitivity * 0.8, -0.35, 1.2);
  }

  update(dt: number, target: THREE.Vector3, opts: { heading?: number; speed?: number; vehicleLen?: number } = {}) {
    this.lookIdle += dt;
    const inCar = this.mode === 'car';
    const speed = opts.speed ?? 0;
    this.dist = inCar ? 5.2 + (opts.vehicleLen ?? 4.5) * 0.55 + Math.min(speed, 40) * 0.03 : 4.0;
    // vehicles: drift back behind the car when the player is not looking around
    if (inCar && opts.heading !== undefined && this.lookIdle > 1.2 && speed > 2) {
      const behind = opts.heading + Math.PI;
      this.yaw = dampAngle(this.yaw, behind, 2.2 * Math.min(1, speed / 10), dt);
      this.pitch = damp(this.pitch, 0.18, 1.5, dt);
    }
    this.target.copy(target);
    this.smoothTarget.x = damp(this.smoothTarget.x, target.x, inCar ? 18 : 22, dt);
    this.smoothTarget.z = damp(this.smoothTarget.z, target.z, inCar ? 18 : 22, dt);
    this.smoothTarget.y = damp(this.smoothTarget.y, target.y, 10, dt);
    const t = this.smoothTarget;

    // collision: shorten the boom when something is between camera and target
    const dirX = Math.sin(this.yaw) * Math.cos(this.pitch),
      dirY = Math.sin(this.pitch),
      dirZ = Math.cos(this.yaw) * Math.cos(this.pitch);
    const hl = Math.hypot(dirX, dirZ);
    let want = this.dist;
    if (hl > 1e-3) {
      const hit = this.col.raycast(t.x, t.z, dirX / hl, dirZ / hl, this.dist * hl + 0.4, t.y + dirY * this.dist * 0.5, 'tree');
      if (hit.c) want = Math.max(0.8, (hit.t - 0.35) / hl);
    }
    this.curDist = want < this.curDist ? want : damp(this.curDist, want, 3, dt);
    const cx = t.x + dirX * this.curDist,
      cz = t.z + dirZ * this.curDist;
    let cy = t.y + dirY * this.curDist;
    const g = groundY(this.plan, cx, cz);
    cy = Math.max(cy, g + 0.35, -0.2);
    this.camera.position.set(cx, cy, cz);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 2);
      const s = this.shake * 0.08;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
    }
    this.camera.lookAt(t.x, t.y + (inCar ? 0.2 : 0), t.z);
    const fov = inCar ? 62 + Math.min(speed, 45) * 0.2 : 60;
    this.fov = damp(this.fov, fov, 3, dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }
}
