import * as THREE from 'three';
import type { Engine } from '../core/Engine';
import { G } from '../render/Globals';
import { buildMaterials, type MaterialLib } from '../render/Materials';
import { CityPlan } from './CityPlan';
import { ChunkSet } from './Chunks';
import { CollisionWorld } from './Collision';
import { GroundBuilder, groundMaterials } from './Ground';
import { buildHeightmap, buildTerrain } from './Terrain';
import { Ocean } from './Ocean';
import { SignAtlas } from './buildings/Signs';
import { defineBuildingMaterials, generateBuildings, type BuildingSet } from './buildings/BuildingGen';
import { Vegetation } from './Vegetation';
import { PropBuilder, definePropMaterials } from './Props';
import { buildParking, buildSignals, type ParkingStall, type SignalHead } from './RoadFurniture';

export type Progress = (p: number, msg: string) => Promise<void>;

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Owns the static city: plan, ground, buildings, terrain, water. */
export class World {
  readonly plan = new CityPlan();
  readonly chunks = new ChunkSet(240, 'city');
  private hiddenMats = new Set<string>();
  readonly collision = new CollisionWorld();
  mats!: MaterialLib;
  ocean!: Ocean;
  heightmap!: THREE.DataTexture;
  buildings!: BuildingSet;
  terrain!: THREE.Group;
  vegetation!: Vegetation;
  props!: PropBuilder;
  ground!: GroundBuilder;
  signals: SignalHead[] = [];
  parkingStalls: ParkingStall[] = [];
  private facadeUniforms!: { uDayInt: { value: number } };
  private visTimer = 0;

  constructor(private engine: Engine) {}

  async build(progress: Progress = async () => {}) {
    const e = this.engine;
    await progress(0.05, 'Baking surfaces');
    this.mats = buildMaterials(e.textures, e.quality.textureSize);
    await tick();

    await progress(0.25, 'Laying streets');
    groundMaterials(this.chunks, this.mats);
    this.ground = new GroundBuilder(this.plan, this.chunks);
    this.ground.build();

    await progress(0.4, 'Raising the skyline');
    const simple = e.quality.tier === 'low';
    this.facadeUniforms = defineBuildingMaterials(this.chunks, this.mats, e.textures, simple, e.quality.tier === 'high' || e.quality.tier === 'ultra');
    const signs = new SignAtlas(e.quality.tier === 'low' ? 1024 : 2048);
    this.chunks.define('signs', { material: signs.material, castShadow: false, receiveShadow: true, maxDist: 700 });
    const gen = generateBuildings(this.plan, this.chunks, this.collision, signs);
    this.buildings = { ...gen, signs, facadeUniforms: this.facadeUniforms };
    await tick();

    await progress(0.6, 'Shaping the shoreline');
    this.heightmap = buildHeightmap();
    this.terrain = buildTerrain(this.mats);
    e.add(this.terrain);
    this.ocean = new Ocean(e.textures, this.heightmap);
    e.add(this.ocean.mesh);
    await tick();

    await progress(0.7, 'Planting palms');
    this.vegetation = new Vegetation(e.textures, this.mats);
    e.add(this.vegetation.build(this.plan, this.buildings.anchors, this.collision, this.buildings.parks, this.ground.serpentine));
    await tick();

    await progress(0.76, 'Dressing the streets');
    definePropMaterials(this.chunks, this.mats, e.textures);
    this.props = new PropBuilder(this.plan, this.chunks, this.collision);
    this.props.build(this.buildings.anchors, this.ground.serpentine);
    this.signals = buildSignals(this.plan, this.chunks, this.collision);
    this.parkingStalls = buildParking(this.plan, this.chunks, this.buildings.parking);
    await tick();

    await progress(0.82, 'Assembling the district');
    const group = this.chunks.finalize();
    e.add(group);
    await tick();
  }

  update(dt: number) {
    const cam = this.engine.camera;
    this.ocean.update(cam);
    const env = this.engine.env;
    // daylight reaching building interiors (for interior-mapped windows)
    this.facadeUniforms.uDayInt.value = THREE.MathUtils.lerp(0.035, 1.0, 1 - G.uNight.value) * (1 - env.overcast * 0.45);
    const wind = 0.45 + env.rain * 0.9 + (env.weather === 'storm' ? 0.6 : 0);
    this.vegetation.update(dt, cam.position, wind, this.engine.quality.drawDistance / 1400);
    this.visTimer -= dt;
    if (this.visTimer <= 0) {
      this.visTimer = 0.25;
      // light pools only exist once the street lights are on
      this.hiddenMats.clear();
      if (G.uCityLights.value < 0.02) this.hiddenMats.add('lightPool');
      this.chunks.updateVisibility(cam.position, this.engine.quality.drawDistance / 1400, this.hiddenMats);
    }
  }

  stats() {
    return this.chunks.stats();
  }
}
