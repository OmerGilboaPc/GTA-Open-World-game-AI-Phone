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

export type Progress = (p: number, msg: string) => Promise<void>;

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Owns the static city: plan, ground, buildings, terrain, water. */
export class World {
  readonly plan = new CityPlan();
  readonly chunks = new ChunkSet(120, 'city');
  readonly collision = new CollisionWorld();
  mats!: MaterialLib;
  ocean!: Ocean;
  heightmap!: THREE.DataTexture;
  buildings!: BuildingSet;
  terrain!: THREE.Group;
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
    new GroundBuilder(this.plan, this.chunks).build();

    await progress(0.4, 'Raising the skyline');
    const simple = e.quality.tier === 'low';
    this.facadeUniforms = defineBuildingMaterials(this.chunks, this.mats, simple);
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

    await progress(0.75, 'Assembling the district');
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
    this.visTimer -= dt;
    if (this.visTimer <= 0) {
      this.visTimer = 0.25;
      this.chunks.updateVisibility(cam.position, this.engine.quality.drawDistance / 1400);
    }
  }

  stats() {
    return this.chunks.stats();
  }
}
