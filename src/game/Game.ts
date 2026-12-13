import * as THREE from 'three';
import { BlobShadows } from './BlobShadows';
import { clamp } from '../core/math';
import type { Engine } from '../core/Engine';
import type { World } from '../world/World';
import { groundY } from '../world/Vegetation';
import { CameraRig } from './CameraRig';
import { Character, loadCharacterAssets, type CharacterAssets } from './Characters';
import { Input } from './Input';
import { Pedestrians } from './Pedestrians';
import { Player } from './Player';
import { Police, type Target } from './Police';
import { Traffic, type Obstacle } from './Traffic';
import { VehicleSystem, type Vehicle } from './Vehicles';

// Top-level gameplay state: owns the player, camera, vehicles and traffic,
// handles entering/leaving vehicles and routes input.

export class Game {
  input: Input;
  assets!: CharacterAssets;
  player!: Player;
  cam: CameraRig;
  vehicles: VehicleSystem;
  traffic!: Traffic;
  peds!: Pedestrians;
  police!: Police;
  private target: Target = { x: 0, z: 0, vx: 0, vz: 0, vehicle: null, speed: 0 };
  onBusted?: () => void;
  onMessage?: (text: string, kind?: string) => void;
  /** where the player is released after an arrest */
  readonly station = { x: -110.5, z: 196, yaw: 0 };
  vehicle: Vehicle | null = null;
  private obstacles: Obstacle[] = [];
  private focus = new THREE.Vector3();
  paused = false;
  /** UI hooks */
  onEnterVehicle?: (v: Vehicle) => void;
  onExitVehicle?: () => void;
  onHorn?: (v: Vehicle) => void;
  onImpact?: (speed: number, x: number, z: number) => void;
  hint = '';
  /** dev: fixed camera [x,y,z, targetX,targetY,targetZ] */
  debugCam: number[] | null = null;
  readonly blobs = new BlobShadows(160);

  constructor(
    readonly engine: Engine,
    readonly world: World,
  ) {
    this.input = new Input(engine.canvas);
    this.cam = new CameraRig(engine.camera, world.collision, world.plan);
    this.vehicles = new VehicleSystem(world.plan, world.collision, 40);
  }

  async load(progress: (f: number) => void) {
    this.assets = await loadCharacterAssets(progress);
    const char = new Character(this.assets, 'civilian', 7);
    this.player = new Player(char, this.world.plan, this.world.collision);
    this.engine.add(char.root);
    this.engine.add(this.vehicles.group);
    this.engine.add(this.blobs.mesh);
    this.traffic = new Traffic(this.world.plan, this.vehicles, this.world.signals, this.world.parkingStalls, this.engine.quality.traffic);
    this.engine.add(this.traffic.bulbs);
    this.traffic.onHonk = (v) => this.onHorn?.(v);
    const w = this.world;
    this.peds = new Pedestrians(w.plan, w.collision, this.assets, this.engine.quality.pedestrians, w.ground.serpentine, w.buildings.anchors.cafes);
    this.peds.vehicles = this.vehicles;
    this.engine.add(this.peds.group);
    this.peds.onHit = (_p, v, speed) => {
      if (v === this.vehicle) this.police.report('pedestrian', v.x, v.z);
      this.onPedHit?.(v, speed);
    };
    this.police = new Police(w.plan, w.collision, this.vehicles, this.traffic, this.assets);
    this.engine.add(this.police.group);
    this.police.onBusted = () => this.busted();
    this.vehicles.onImpact = (v, speed, o, x, z) => {
      const mine = v === this.vehicle || o === this.vehicle;
      if (!mine) return;
      this.cam.shake = Math.min(1, speed / 12);
      const other = v === this.vehicle ? o : v;
      if (other && other.type === 'police' && speed > 4) this.police.report('copcar', x, z);
      if (speed > 6) this.peds.scare(x, z, 20);
      this.onImpact?.(speed, x, z);
    };
  }

  /** Contact shadows under people and cars (the far ones cast no sun shadow). */
  private updateBlobs(night: number) {
    const b = this.blobs;
    const cam = this.engine.camera.position;
    const k = 1 - night * 0.35;
    b.begin();
    if (!this.vehicle) {
      const p = this.player.pos;
      b.add(p.x, p.y, p.z, 0.8, 0.8, 0, 0.32 * k);
    }
    for (const p of this.peds.peds) {
      if (!p.char.root.visible || p.state === 'down') continue;
      const d = Math.hypot(p.x - cam.x, p.z - cam.z);
      if (d > 110) continue;
      b.add(p.x, p.y, p.z, 0.85, 0.85, 0, (d < 22 ? 0.3 : 0.5) * k);
    }
    for (const o of this.police.officers) if (o.active) b.add(o.x, o.y, o.z, 0.85, 0.85, 0, 0.3 * k);
    for (const v of this.vehicles.vehicles) {
      const d = Math.hypot(v.x - cam.x, v.z - cam.z);
      if (d > 260 || v.inWater) continue;
      b.add(v.x, v.y, v.z, v.spec.W * 1.3, v.spec.L * 1.12, v.heading, (d < 60 ? 0.45 : 0.7) * k);
    }
    b.end();
  }

  private busted() {
    this.onMessage?.('BUSTED', 'busted');
    this.onBusted?.();
    if (this.vehicle) this.exit();
    this.police.reset();
    const s = this.station;
    this.player.spawn(s.x, s.z, s.yaw);
    this.cam.snap(this.player.pos.clone().add(_up), s.yaw + Math.PI);
  }
  onPedHit?: (v: Vehicle, speed: number) => void;

  /** Initial placement: Ocean Drive sidewalk, a car waiting at the curb. */
  start(spawn = { x: 109.5, z: 24, yaw: Math.PI }) {
    this.player.spawn(spawn.x, spawn.z, spawn.yaw);
    this.cam.snap(this.player.pos.clone().add(new THREE.Vector3(0, 1.45, 0)), spawn.yaw + Math.PI);
    // hero car parked at the curb just ahead
    const hero = this.vehicles.spawn('sports', 112.9, 16, 0, new THREE.Color(0x0e8f9a));
    hero.driver = null;
    this.traffic.loose.add(hero);
    this.engine.camera.position.set(spawn.x, 3, spawn.z + 5);
    this.engine.camera.updateMatrixWorld();
    this.traffic.populate(spawn.x, spawn.z, this.engine.camera, true);
    this.peds.populate(spawn.x, spawn.z, this.engine.camera, true);
  }

  private nearestEnterable(): Vehicle | null {
    const p = this.player.pos;
    return this.vehicles.nearest(p.x, p.z, 2.6, (v) => v.inWater < 0.6);
  }

  private enter(v: Vehicle) {
    const agent = this.traffic.agentOf(v);
    if (agent && !agent.crashed) {
      // the driver is thrown out and runs off
      this.peds.ejectDriver(v);
      this.police.report(v.type === 'police' ? 'copcar' : 'carjack', v.x, v.z);
    } else if (v.type === 'police') this.police.report('copcar', v.x, v.z);
    else if (v.driver === 'ai') this.police.report('carjack', v.x, v.z);
    if (this.police.units.some((u) => u.v === v)) this.police.units.splice(this.police.units.findIndex((u) => u.v === v), 1);
    this.traffic.release(v);
    v.driver = 'player';
    v.kinematic = false;
    v.ctrl.throttle = v.ctrl.brake = v.ctrl.steer = 0;
    v.ctrl.handbrake = false;
    this.vehicle = v;
    this.traffic.playerVehicle = v;
    this.player.inVehicle = v;
    this.player.char.setVisible(false);
    this.cam.mode = 'car';
    this.onEnterVehicle?.(v);
  }

  private exit() {
    const v = this.vehicle!;
    const s = v.spec;
    const fx = Math.sin(v.heading),
      fz = Math.cos(v.heading);
    const lx = Math.cos(v.heading),
      lz = -Math.sin(v.heading);
    // driver door on the left; fall back to the right side or the rear
    const spots = [
      [lx * (s.W / 2 + 0.55) + fx * 0.3, lz * (s.W / 2 + 0.55) + fz * 0.3],
      [-lx * (s.W / 2 + 0.55) + fx * 0.3, -lz * (s.W / 2 + 0.55) + fz * 0.3],
      [-fx * (s.L / 2 + 0.7), -fz * (s.L / 2 + 0.7)],
      [fx * (s.L / 2 + 0.7), fz * (s.L / 2 + 0.7)],
    ];
    let px = v.x + spots[0][0],
      pz = v.z + spots[0][1];
    for (const [ox, oz] of spots) {
      const x = v.x + ox,
        z = v.z + oz;
      if (this.world.collision.circleContacts(x, z, 0.35, groundY(this.world.plan, x, z) + 0.3, groundY(this.world.plan, x, z) + 1.7).length === 0 && this.vehicles.characterContacts(x, z, 0.35).length === 0) {
        px = x;
        pz = z;
        break;
      }
    }
    v.driver = null;
    v.ctrl.throttle = v.ctrl.brake = v.ctrl.steer = 0;
    v.ctrl.handbrake = false;
    v.siren = 0;
    this.traffic.loose.add(v);
    this.traffic.playerVehicle = null;
    this.vehicle = null;
    this.player.inVehicle = null;
    this.player.spawn(px, pz, v.heading);
    this.player.char.setVisible(true);
    this.cam.mode = 'foot';
    this.onExitVehicle?.();
  }

  private updateCamera(dt: number) {
    if (this.vehicle) {
      const v = this.vehicle;
      this.cam.update(dt, _t.set(v.x, v.y + 1.25, v.z), { heading: v.heading, speed: v.speed, vehicleLen: v.spec.L });
    } else {
      this.cam.update(dt, _t.copy(this.player.pos).add(_up), {});
    }
    if (this.debugCam) {
      const d = this.debugCam;
      this.engine.camera.position.set(d[0], d[1], d[2]);
      this.engine.camera.lookAt(d[3], d[4], d[5]);
    }
  }

  update(dt: number) {
    const input = this.input;
    input.update();
    if (this.paused) {
      this.updateCamera(0);
      this.vehicles.render(this.engine.camera, clamp(this.engine.env.night * 2.5 - 0.5, 0, 1));
      input.endFrame();
      return;
    }
    if (input.look.x || input.look.y) this.cam.look(input.look.x, input.look.y);

    const night = this.engine.env.night;
    if (this.vehicle) {
      const v = this.vehicle;
      const c = v.ctrl;
      const gas = Math.max(input.isHeld('gas') ? 1 : 0, input.keyThrottle, input.move.y > 0.3 && !input.isHeld('brake') ? (input.move.y - 0.3) / 0.7 : 0);
      const brk = Math.max(input.isHeld('brake') ? 1 : 0, input.keyBrake, input.move.y < -0.4 ? (-input.move.y - 0.4) / 0.6 : 0);
      c.throttle = gas;
      c.brake = brk;
      c.handbrake = input.isHeld('handbrake') || input.isHeld('jump');
      // progressive steering: finer control near the centre
      const sx = input.move.x;
      c.steer = -Math.sign(sx) * Math.pow(Math.abs(sx), 1.35);
      v.headlights = night > 0.35 ? 1 : 0;
      if (input.wasPressed('horn')) this.onHorn?.(v);
      if (input.wasPressed('action') && v.speed < 9) this.exit();
      this.hint = '';
    } else {
      this.player.update(dt, input, this.cam.yaw, (x, z, r) => this.vehicles.characterContacts(x, z, r));
      // shoulder-check pedestrians
      for (const p of this.peds.peds) {
        if (!p.active || p.state === 'down') continue;
        const dx = this.player.pos.x - p.x,
          dz = this.player.pos.z - p.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.62 && d > 1e-3) {
          this.player.pos.x += (dx / d) * (0.62 - d) * 0.5;
          this.player.pos.z += (dz / d) * (0.62 - d) * 0.5;
        }
      }
      const near = this.nearestEnterable();
      this.hint = near ? 'enter' : '';
      if (near && input.wasPressed('action')) this.enter(near);
    }

    // obstacles for AI drivers: the player on foot
    this.obstacles.length = 0;
    if (!this.vehicle) this.obstacles.push({ x: this.player.pos.x, z: this.player.pos.z, r: 0.45 });
    this.peds.obstacles(this.obstacles);

    const wet = this.engine.env.rain > 0 ? clamp(this.engine.env.rain * 1.5, 0, 1) : 0;
    this.vehicles.simulate(dt, wet);
    const fpos = this.vehicle ? this.focus.set(this.vehicle.x, this.vehicle.y, this.vehicle.z) : this.focus.copy(this.player.pos);
    this.traffic.update(dt, this.obstacles, this.engine.camera, fpos);
    this.peds.update(dt, this.engine.camera, fpos, { x: this.player.pos.x, z: this.player.pos.z, vehicle: this.vehicle });
    const T = this.target;
    if (this.vehicle) {
      T.x = this.vehicle.x;
      T.z = this.vehicle.z;
      T.vx = this.vehicle.vx;
      T.vz = this.vehicle.vz;
      T.speed = this.vehicle.speed;
    } else {
      T.x = this.player.pos.x;
      T.z = this.player.pos.z;
      T.vx = this.player.vel.x;
      T.vz = this.player.vel.z;
      T.speed = this.player.speed;
    }
    T.vehicle = this.vehicle;
    this.police.update(dt, T, this.engine.camera);

    this.updateCamera(dt);
    this.player.char.update(dt);
    this.vehicles.render(this.engine.camera, clamp(night * 2.5 - 0.5, 0, 1));
    this.updateBlobs(night);
    input.endFrame();
  }
}

const _t = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1.45, 0);
